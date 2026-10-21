#!/usr/bin/env node
// DOM 層の能力マトリクス runner（開発者用・CI ではない）。
//
//   node packages/gpu-export/scripts/dom-capability-matrix.mjs \
//     --electron <electron dist dir|executable> [--electron ...]
//
// 各版で 3 つの fixture を GPU で 1 秒ずつ書き出し、次を測って
// packages/gpu-export/evidence/2026-10-21-dom-capability-probe/ に
// matrix.json / matrix.md / 版ごとの receipt / 0 度 backface の差分 PNG を残す。
//
//   static-dom      : 能力プローブ（gpu.domLayer.capabilities）と sentinel（css3d-static 相当）
//   css-anim-sweep  : sentinel（css-anim-sweep 相当）
//   backface-0deg   : 0 度で表が出るか（force: true で GPU を強制し、raw 1 コマを画素判定）
//
// 別版は launcher 注入（{ tier: 2, kind: "npm-electron", executable }）で使う。
// AKARI_OSR_ELECTRON / ELECTRON_OVERRIDE_DIST_PATH は使わない。
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  DOM_PROBE_COLORS,
  buildBackfaceDiffRgba,
  classifyBackfaceFrame,
  decodeProbePng,
  encodeProbeRegionPng,
} from "../src/dom-capability-probe.js";
import { exportWithGpu } from "../src/index.mjs";
import { loadAndBuildGpuPage } from "../src/page-builder.mjs";

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(SCRIPT_DIRECTORY, "..");
const FIXTURE_ROOT = join(PACKAGE_ROOT, "test", "fixtures", "dom-capability");
const EVIDENCE_ROOT = join(PACKAGE_ROOT, "evidence", "2026-10-21-dom-capability-probe");
const WORK_ROOT = join(EVIDENCE_ROOT, "fixture-work", "matrix");
const FIXTURES = ["static-dom", "css-anim-sweep", "backface-0deg"];
const BACKFACE_REGION = { x: 0, y: 0, width: 640, height: 360 };
const DIFF_LIMIT_BYTES = 100 * 1024;

const HELP = `Usage: dom-capability-matrix.mjs --electron <electron dist dir|executable> [--electron ...]

Each --electron accepts the unpacked Electron dist directory (the one that holds
the version file and Electron.app / electron) or the executable itself. Runs are
sequential (one Electron at a time) and write evidence under
packages/gpu-export/evidence/2026-10-21-dom-capability-probe/.`;

async function main() {
  const targets = parseArguments(process.argv.slice(2));
  if (targets.length === 0) {
    process.stderr.write(`${HELP}\n`);
    process.exitCode = 2;
    return;
  }
  await mkdir(EVIDENCE_ROOT, { recursive: true });
  const versions = [];
  for (const target of targets) {
    process.stdout.write(`\n== Electron ${target.version} (${target.executable})\n`);
    versions.push(await measureVersion(target));
  }
  // 既存の版の evidence を消してから書く（同じ版を再走したときの残骸を混ぜない）。
  for (const version of versions) {
    const path = join(EVIDENCE_ROOT, version.version);
    await rm(path, { recursive: true, force: true });
    await mkdir(path, { recursive: true });
    for (const [name, receipt] of Object.entries(version.receipts)) {
      if (!receipt) continue;
      await writeFile(join(path, `${name}-receipt.json`), `${JSON.stringify(sanitize(receipt), null, 2)}\n`);
    }
    if (version.backface0deg?.diffPng) await writeFile(join(path, "diff.png"), version.backface0deg.diffPng);
    version.sentinel = {
      "static-dom": version.receipts["static-dom"]?.gpu?.domLayer?.sentinel ?? null,
      "css-anim-sweep": version.receipts["css-anim-sweep"]?.gpu?.domLayer?.sentinel ?? null,
    };
    delete version.receipts;
    delete version.backface0deg?.diffPng;
  }
  const matrix = { generatedAt: new Date().toISOString(), versions };
  await writeFile(join(EVIDENCE_ROOT, "matrix.json"), `${JSON.stringify(sanitize(matrix), null, 2)}\n`);
  await writeFile(join(EVIDENCE_ROOT, "matrix.md"), renderMatrixMarkdown(versions));
  process.stdout.write(`\nwrote ${join(EVIDENCE_ROOT, "matrix.json")} and matrix.md\n`);
}

function parseArguments(argv) {
  const targets = [];
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--help" || value === "-h") {
      process.stdout.write(`${HELP}\n`);
      process.exit(0);
    }
    if (value !== "--electron") throw new Error(`unknown argument: ${value}`);
    const next = argv[index + 1];
    if (next === undefined) throw new Error("--electron requires a value");
    targets.push(next);
    index += 1;
  }
  return targets.map(resolveTarget);
}

function resolveTarget(value) {
  const path = resolve(value);
  const executable = looksLikeExecutable(path)
    ? path
    : process.platform === "darwin"
      ? join(path, "Electron.app", "Contents", "MacOS", "Electron")
      : join(path, "electron");
  const dist = looksLikeExecutable(path)
    ? process.platform === "darwin" ? resolve(dirname(path), "..", "..", "..") : dirname(path)
    : path;
  const version = readVersionSync(join(dist, "version"));
  if (version === null) throw new Error(`electron version file is missing: ${join(dist, "version")}`);
  return { executable, dist, version };
}

function looksLikeExecutable(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function readVersionSync(path) {
  try {
    return readFileSync(path, "utf8").trim() || null;
  } catch {
    return null;
  }
}

async function measureVersion(target) {
  const workRoot = join(WORK_ROOT, target.version);
  await rm(workRoot, { recursive: true, force: true });
  await mkdir(workRoot, { recursive: true });
  const launcher = { tier: 2, kind: "npm-electron", executable: target.executable };
  const receipts = {};
  const runs = {};
  const backface = {};
  const failures = {};
  for (const fixture of FIXTURES) {
    const projectRoot = join(workRoot, fixture);
    await cp(join(FIXTURE_ROOT, fixture), projectRoot, { recursive: true, filter: (path) => !path.includes("fixture-work") && !path.includes(".akari") });
    const out = join(projectRoot, "exports", "run.mp4");
    const built = await loadAndBuildGpuPage({ projectRoot, duration: 1 });
    const entry = built.eligibility.entries[0];
    process.stdout.write(`   ${fixture}: eligibility=${entry?.classification ?? "none"}`);
    let result;
    try {
      result = await exportWithGpu({
      projectRoot,
      out,
      audioSourcePath: null,
      fps: 30,
      width: 640,
      height: 360,
      duration: 1,
      frames: 30,
      eligibility: built.eligibility,
      // backface-0deg は eligibility 上 degraded なので、GPU が実際に何を描くかを強制して測る。
      force: fixture === "backface-0deg",
      verifyFrames: true,
      preview: "off",
      collectLuma: false,
      launcher,
        dumpFrames: fixture === "backface-0deg" ? [0] : [],
        progress: false,
      });
    } catch (error) {
      failures[fixture] = describeFailure(error);
      process.stdout.write(` -> FAILED: ${failures[fixture]}\n`);
      continue;
    }
    receipts[fixture] = result.receipt;
    runs[fixture] = result.run;
    process.stdout.write(` -> ${result.receipt.gpu?.domLayer?.sentinel?.matched ?? "?"}/30 sentinel\n`);
    if (fixture === "backface-0deg") {
      const rawPath = join(dirname(out), "raw", "frame-0.rgba");
      const raw = await readFile(rawPath);
      if (raw.length !== 640 * 360 * 4) throw new Error(`unexpected raw frame size: ${raw.length}`);
      const face = classifyBackfaceFrame(raw, { width: 640, height: 360, region: BACKFACE_REGION });
      const diff = buildBackfaceDiffRgba(raw, {
        width: 640,
        height: 360,
        region: BACKFACE_REGION,
        expected: DOM_PROBE_COLORS.front,
      });
      const encoded = encodeProbeRegionPng(diff.rgba, { width: 640, height: 360, region: BACKFACE_REGION });
      if (encoded.png.length > DIFF_LIMIT_BYTES) {
        throw new Error(`backface diff PNG is ${encoded.png.length} bytes (limit ${DIFF_LIMIT_BYTES})`);
      }
      // 読み戻し検査: 行ストライドが幅（RGB 3 バイト）と一致し、画素が書いた値と一致すること。
      const decoded = decodeProbePng(encoded.png);
      if (decoded.width !== encoded.width || decoded.height !== encoded.height) {
        throw new Error(`backface diff PNG read back as ${decoded.width}x${decoded.height}`);
      }
      for (let offset = 0, source = 0; offset < decoded.rgb.length; offset += 3, source += 4) {
        if (decoded.rgb[offset] !== diff.rgba[source]
          || decoded.rgb[offset + 1] !== diff.rgba[source + 1]
          || decoded.rgb[offset + 2] !== diff.rgba[source + 2]) {
          throw new Error(`backface diff PNG pixel mismatch at byte ${offset}`);
        }
      }
      backface[fixture] = {
        face,
        differingPixels: diff.differing,
        diffPng: encoded.png,
        diffPngBytes: encoded.png.length,
        readback: { width: decoded.width, height: decoded.height, strideBytes: decoded.width * 3, matched: true },
        rawFrameBytes: raw.length,
      };
    }
  }
  const productCapabilities = receipts["static-dom"]?.gpu?.domLayer?.capabilities ?? null;
  // 製品の起動スイッチでプローブが成立しない版（実測: 43.1.1 + --disable-frame-rate-limit で
  // GPU プロセスが落ち capturePage が返らない）は、能力だけを測る harness で補う。
  // 製品経路の失敗は failures に残し、probeSource で区別する。
  let harness = null;
  if (productCapabilities === null) {
    try {
      harness = await runProbeHarness(target, workRoot);
    } catch (error) {
      harness = { error: String(error?.message ?? error).split("\n")[0].slice(0, 500) };
    }
    process.stdout.write(`   probe harness: ${harness.capabilities ? "measured" : `FAILED (${harness.error})`}\n`);
  }
  const probe = runs["static-dom"]?.gpu?.domProbe ?? harness?.measurements ?? null;
  return {
    version: target.version,
    executable: target.executable,
    chromium: receipts["static-dom"]?.gpu?.chromium ?? harness?.capabilities?.chromium ?? null,
    receipts,
    failures,
    capabilities: productCapabilities ?? harness?.capabilities ?? null,
    probeSource: productCapabilities ? "product" : harness?.capabilities ? "probe-harness" : null,
    probe,
    probeHarness: harness === null ? null : {
      ...(harness.capabilities ? { capabilities: harness.capabilities } : {}),
      ...(harness.measurements ? { measurements: harness.measurements } : {}),
      launch: { switchesRemoved: ["disable-frame-rate-limit"], reason: harnessLaunchReason() },
      ...(harness.error ? { error: harness.error } : {}),
    },
    backface0deg: backface["backface-0deg"] ?? {
      status: "unavailable",
      reason: failures["backface-0deg"] ?? failures["static-dom"] ?? "backface fixture did not run",
    },
    timings: {
      staticDom: receipts["static-dom"]?.gpu?.timing ?? null,
      cssAnimSweep: receipts["css-anim-sweep"]?.gpu?.timing ?? null,
      backface0deg: receipts["backface-0deg"]?.gpu?.timing ?? null,
    },
  };
}

const PROBE_HARNESS_SOURCE = `import { app, BrowserWindow } from "electron";
import { pathToFileURL } from "node:url";
const modulePath = process.env.AKARI_PROBE_MODULE;
app.commandLine.appendSwitch("force-color-profile", "srgb");
app.commandLine.appendSwitch("force-device-scale-factor", "1");
app.commandLine.appendSwitch("enable-features", "CanvasDrawElement");
// 測定専用: 製品の --disable-frame-rate-limit は Electron 43.1.1 の GPU プロセスを落とし、
// capturePage が永久に返らない。版の能力だけを測るため、この 1 個を外して起動する。
app.commandLine.appendSwitch("disable-gpu-vsync");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.whenReady().then(async () => {
  const { runDomCapabilityProbe } = await import(pathToFileURL(modulePath).href);
  const win = new BrowserWindow({ show: false, width: 640, height: 360, useContentSize: true, webPreferences: { backgroundThrottling: false } });
  try {
    const result = await runDomCapabilityProbe({ window: win });
    process.stdout.write("AKARI_PROBE_JSON:" + JSON.stringify(result) + "\\n");
  } catch (error) {
    process.stderr.write(String(error && (error.stack || error.message) || error) + "\\n");
  }
  app.exit(0);
});
`;

function describeFailure(error) {
  const message = String(error?.message ?? error);
  const domLayer = message.split("\n").find((line) => line.includes("dom-layer-unavailable"));
  if (domLayer !== undefined) return domLayer.trim().slice(0, 400);
  const exit = message.split("\n")[0].trim();
  const lastError = [...message.split("\n")].reverse().find((line) => line.startsWith("Error:"));
  return `${exit}${lastError ? ` / ${lastError.trim()}` : ""}`.slice(0, 400);
}

function harnessLaunchReason() {
  return "--disable-frame-rate-limit を外した測定専用起動（GPU プロセスが exit_code=11 で落ち、capturePage が返らないため）";
}

async function runProbeHarness(target, workRoot) {
  const harnessPath = join(workRoot, "probe-harness.mjs");
  await writeFile(harnessPath, PROBE_HARNESS_SOURCE);
  const child = spawn(target.executable, [harnessPath], {
    env: { ...process.env, AKARI_PROBE_MODULE: join(PACKAGE_ROOT, "src", "dom-capability-probe.js") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const timer = setTimeout(() => child.kill("SIGKILL"), 90_000);
  const code = await new Promise((resolve) => child.once("close", resolve));
  clearTimeout(timer);
  const line = stdout.split("\n").find((value) => value.startsWith("AKARI_PROBE_JSON:"));
  if (line === undefined) {
    throw new Error(`probe harness failed (exit ${code}): ${(stderr || stdout).split("\n").slice(-3).join(" | ").slice(0, 400)}`);
  }
  return JSON.parse(line.slice("AKARI_PROBE_JSON:".length));
}

function sanitize(value) {
  const text = JSON.stringify(value, null, 2)
    .replaceAll(JSON.stringify(EVIDENCE_ROOT).slice(1, -1), "<public>/packages/gpu-export/evidence/2026-10-21-dom-capability-probe")
    .replaceAll(JSON.stringify(homedir()).slice(1, -1), "<home>");
  return JSON.parse(text);
}

function renderMatrixMarkdown(versions) {
  const cell = (value) => String(value).replaceAll("|", "\\|");
  const row = (label, valueOf) => `| ${cell(label)} | ${versions.map((version) => cell(valueOf(version))).join(" | ")} |`;
  const header = `| 項目 | ${versions.map((version) => `Electron ${version.version}`).join(" | ")} |`;
  const divider = `|---|${versions.map(() => "---").join("|")}|`;
  const capability = (version, key) => version.capabilities?.[key] ?? "—";
  const face = (version) => {
    const value = version.backface0deg?.face;
    return value ? `${value.face} (front ${value.frontPixels} / back ${value.backPixels} / ${value.totalPixels})` : "—";
  };
  const sentinel = (version, name) => {
    const value = version.sentinel?.[name];
    return value ? `${value.matched}/${value.requested} (mismatch ${value.mismatchCount})` : "—";
  };
  const lines = [
    "# DOM 層の能力マトリクス（Electron 版 × 項目）",
    "",
    "`node packages/gpu-export/scripts/dom-capability-matrix.mjs --electron <dist> ...` の実測。",
    "各版は順に 1 つずつ起動し、3 fixture を GPU で 1 秒ずつ書き出した。",
    "",
    header,
    divider,
    row("chromium", (version) => version.chromium ?? "—"),
    row("probe source", (version) => version.probeSource ?? "—"),
    row("drawElementImage", (version) => capability(version, "drawElementImage")),
    row("layoutAttribute（選択結果）", (version) => capability(version, "layoutAttribute")),
    row("probe: layoutsubtree coverage", (version) => version.probe?.layoutSubtreeCoverage ?? "—"),
    row("probe: drawable coverage", (version) => version.probe?.drawableCoverage ?? "—"),
    row("backfaceHidden", (version) => capability(version, "backfaceHidden")),
    row("probe: backface face", (version) => version.probe?.face ? `${version.probe.face.face} (front ${version.probe.face.frontPixels} / back ${version.probe.face.backPixels})` : "—"),
    row("video", (version) => capability(version, "video")),
    row("probe: video coverage", (version) => version.probe?.videoCoverage ?? "—"),
    row("requestPaint / settlePolicy", (version) => `${capability(version, "requestPaint")} / ${capability(version, "settlePolicy")}`),
    row("probeMs", (version) => capability(version, "probeMs")),
    row("sentinel css3d-static", (version) => sentinel(version, "static-dom")),
    row("sentinel css-anim-sweep", (version) => sentinel(version, "css-anim-sweep")),
    row("backface 0deg 矩形", face),
    row("0deg 差分 PNG", (version) => version.backface0deg?.diffPngBytes
      ? `${version.backface0deg.diffPngBytes} B (stride ${version.backface0deg.readback.strideBytes})`
      : "—"),
    "",
    ...(versions.some((version) => Object.keys(version.failures ?? {}).length > 0) ? [
      "## 製品経路で測れなかった版",
      "",
      ...versions.flatMap((version) => Object.entries(version.failures ?? {})
        .map(([fixture, reason]) => `- ${version.version} / ${fixture}: ${reason}`)),
      "",
      ...versions.filter((version) => version.probeSource === "probe-harness").map((version) =>
        `- ${version.version}: 製品スイッチ（--disable-frame-rate-limit）で GPU プロセスが落ち capturePage が返らないため、能力だけを ${harnessLaunchReason()} で測った（probe-harness）。`),
      "",
    ] : []),
    "差分 PNG は各版の `evidence/2026-10-21-dom-capability-probe/<version>/diff.png`。",
    "0deg の矩形判定は raw RGBA（dump frame）の全面 640x360 を、前面 #dc2626 / 背面 #16a34a・許容 24・面積 20% で分類した。",
    "",
  ];
  return `${lines.join("\n")}`;
}

main().catch((error) => {
  process.stderr.write(`${error?.stack ?? error}\n`);
  process.exitCode = 1;
});
