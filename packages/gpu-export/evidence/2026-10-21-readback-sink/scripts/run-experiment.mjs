// GPU 読み戻し出口（sink: readback）の実機実験。
//
//   ① osr png  ② gpu png  ③ auto png  ④ osr prores422  ⑤ gpu prores422  ⑥ gpu prores422 再走
//   ⑦ captureFramesWithGpu（13 コマ）
//
// 各走の前に fixture を生成し直す（render-cut は書き出し後に edit.json の sources[] へ出力を
// 追記するため）。出力は fixture-work/outputs/<name>/ へ移し、receipt を receipts/<name>.json に
// 残す。比較は scripts/compare.mjs が行う。
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, "..");
const ROOT = join(EVIDENCE, "..", "..", "..", "..");
const SOURCE_PROJECT = join(ROOT, "packages", "gpu-export", "test", "fixtures", "virtual-clock", "project");
const MAKE_PROJECT = join(ROOT, "packages", "gpu-export", "test", "fixtures", "virtual-clock", "scripts", "make-project.mjs");
const RENDER_CUT = join(ROOT, "packages", "render-cut", "bin", "render-cut.mjs");
const EDIT_LINT = join(ROOT, "packages", "edit-lint", "bin", "edit-lint.mjs");
const WORK = join(EVIDENCE, "fixture-work");
const PROJECT = join(WORK, "project");
const OUTPUTS = join(WORK, "outputs");
const CAPTURE = join(WORK, "capture");
const RECEIPTS = join(EVIDENCE, "receipts");
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;
const DURATION = 9;
const FRAMES = [0, 30, 60, 90, 120, 150, 180, 210, 239, 240, 255, 269];
const FRAME_COUNT = DURATION * FPS;
// 部分再走（r1 の png 2 走など）: `node run-experiment.mjs gpu-png capture`。引数なしは全走。
const ONLY = new Set(process.argv.slice(2));
const selected = (name) => ONLY.size === 0 || ONLY.has(name);
const HOME = homedir();

// receipt を保存する時点で作業ツリーの絶対パス・ホームを伏せる（公開リポにマシン固有パスを残さない）。
// ROOT は HOME の下にあるので、先に ROOT → <public>、次に HOME → <home>。
function scrubReceipt(value) {
  if (typeof value === "string") {
    return value.split(ROOT).join("<public>").split(HOME).join("<home>");
  }
  if (Array.isArray(value)) return value.map(scrubReceipt);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrubReceipt(entry)]));
  }
  return value;
}

const RUNS = [
  { name: "osr-png", engine: "osr", codec: "png", ext: "png" },
  { name: "gpu-png", engine: "gpu", codec: "png", ext: "png" },
  { name: "auto-png", engine: "auto", codec: "png", ext: "png" },
  { name: "osr-prores", engine: "osr", codec: "prores422", ext: "mov" },
  { name: "gpu-prores", engine: "gpu", codec: "prores422", ext: "mov" },
  { name: "gpu-prores-2", engine: "gpu", codec: "prores422", ext: "mov" },
];

for (const directory of [WORK, OUTPUTS, RECEIPTS]) mkdirSync(directory, { recursive: true });

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT,
    encoding: "buffer",
    maxBuffer: 1024 * 1024 * 1024,
    env: {
      ...process.env,
      AKARI_OSR_ELECTRON: undefined,
      AKARI_EXPORT_ALLOW_DESKTOP: undefined,
      AKARI_FORCE_GPU: undefined,
    },
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status}):\n`
      + `${result.stdout?.toString("utf8")?.slice(-3000)}\n${result.stderr?.toString("utf8")?.slice(-3000)}`);
  }
  return result.stdout;
}

function prepare() {
  rmSync(PROJECT, { recursive: true, force: true });
  run(process.execPath, [MAKE_PROJECT, "--out", PROJECT]);
  const lint = run(process.execPath, [EDIT_LINT, PROJECT]).toString("utf8");
  if (!lint.includes("PASS:")) throw new Error(`edit-lint did not pass:\n${lint.slice(-3000)}`);
}

function exportRun(definition) {
  prepare();
  const relativeOut = `exports/${definition.name}${definition.codec === "png" ? "" : ".mov"}`;
  const loadAtStart = loadavg().map((value) => Number(value.toFixed(3)));
  process.stderr.write(`exporting ${definition.name} (${definition.engine} ${definition.codec})...\n`);
  const started = Date.now();
  run(process.execPath, [
    RENDER_CUT, PROJECT,
    "--engine", definition.engine,
    "--codec", definition.codec,
    "--out", relativeOut,
  ]);
  const seconds = Number(((Date.now() - started) / 1000).toFixed(3));
  const loadAtEnd = loadavg().map((value) => Number(value.toFixed(3)));
  const outputDirectory = join(OUTPUTS, definition.name);
  rmSync(outputDirectory, { recursive: true, force: true });
  mkdirSync(outputDirectory, { recursive: true });
  if (definition.codec === "png") {
    cpSync(join(PROJECT, relativeOut), join(outputDirectory, "final"), { recursive: true });
  } else {
    cpSync(join(PROJECT, relativeOut), join(outputDirectory, `final.${definition.ext}`));
  }
  // readback / OSR の video-only run.json は --out の親（exports/）に置かれる。
  if (existsSync(join(PROJECT, "exports", "run.json"))) {
    cpSync(join(PROJECT, "exports", "run.json"), join(outputDirectory, "run.json"));
  }
  const state = JSON.parse(readFileSync(join(PROJECT, ".akari", "render.json"), "utf8"));
  writeFileSync(join(RECEIPTS, `${definition.name}.json`), `${JSON.stringify(scrubReceipt(state), null, 2)}\n`);
  return {
    name: definition.name,
    engine: definition.engine,
    codec: definition.codec,
    seconds,
    msPerFrame: Number(((seconds * 1000) / FRAME_COUNT).toFixed(3)),
    loadAtStart,
    loadAtEnd,
    engineResolved: state.provenance?.engine ?? null,
    sink: state.provenance?.sink ?? null,
    gpuSink: state.provenance?.gpu?.gpu?.sink ?? null,
  };
}

const loadBefore = loadavg().map((value) => Number(value.toFixed(3)));
// 部分再走では前回の他走の数値を残す（runs.json を 2 走だけで上書きしない）。
const RUNS_PATH = join(EVIDENCE, "runs.json");
const previousRuns = existsSync(RUNS_PATH)
  ? JSON.parse(readFileSync(RUNS_PATH, "utf8"))?.runs ?? {}
  : {};
const runs = { ...previousRuns };
for (const definition of RUNS) {
  if (selected(definition.name)) runs[definition.name] = exportRun(definition);
}

// ⑦ capture: 同じ fixture から全コマを PNG で取る（bit 一致は 270/270）。
if (selected("capture")) {
  prepare();
  const { loadAndBuildGpuPage } = await import(join(ROOT, "packages", "gpu-export", "src", "page-builder.mjs"));
  const { captureFramesWithGpu } = await import(join(ROOT, "packages", "gpu-export", "src", "index.mjs"));
  const built = await loadAndBuildGpuPage({ projectRoot: PROJECT, duration: DURATION });
  if (!built.eligibility.eligible) throw new Error(`GPU eligibility failed: ${JSON.stringify(built.eligibility.summary)}`);
  rmSync(CAPTURE, { recursive: true, force: true });
  const captureStarted = Date.now();
  const capture = await captureFramesWithGpu({
    projectRoot: PROJECT,
    outputDirectory: CAPTURE,
    frameNumbers: Array.from({ length: FRAME_COUNT }, (_, index) => index),
    fps: FPS,
    width: WIDTH,
    height: HEIGHT,
    duration: DURATION,
    frames: FRAME_COUNT,
    eligibility: built.eligibility,
  });
  const captureSeconds = Number(((Date.now() - captureStarted) / 1000).toFixed(3));
  writeFileSync(join(RECEIPTS, "capture.json"), `${JSON.stringify(scrubReceipt(capture.receipt), null, 2)}\n`);
  runs.capture = {
    name: "capture",
    engine: "gpu",
    codec: "png",
    operation: "capture",
    seconds: captureSeconds,
    msPerFrame: Number(((captureSeconds * 1000) / FRAME_COUNT).toFixed(3)),
    frames: FRAME_COUNT,
    frameNumbers: FRAMES,
  };
}
const loadAfter = loadavg().map((value) => Number(value.toFixed(3)));

const result = {
  task: "2026-10-21-gpu-readback-sink",
  generatedAt: new Date().toISOString(),
  environment: {
    platform: process.platform,
    node: process.version,
    electron: (() => {
      try {
        return JSON.parse(readFileSync(join(ROOT, "node_modules", "electron", "package.json"), "utf8")).version;
      } catch {
        return null;
      }
    })(),
    ffmpeg: run("ffmpeg", ["-version"]).toString("utf8").split("\n")[0] ?? null,
    loadBefore,
    loadAfter,
  },
  fixture: {
    source: "packages/gpu-export/test/fixtures/virtual-clock",
    width: WIDTH,
    height: HEIGHT,
    fps: FPS,
    duration_seconds: DURATION,
    frames: FRAME_COUNT,
    sampleFrames: FRAMES,
  },
  runs,
};
writeFileSync(join(EVIDENCE, "runs.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(result.runs, null, 2)}\n`);
