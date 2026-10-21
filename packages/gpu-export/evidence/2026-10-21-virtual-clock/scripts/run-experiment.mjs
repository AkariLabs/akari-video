// dom-isolated（仮想時計）fixture を auto 2 走 + OSR 1 走で書き出し、
// 13 コマの部品矩形 MAD・2 走の画素一致・receipt の isolated を compare.json に残す。
//
// render-cut は書き出し後に edit.json の sources[] へ出力を追記する（既知挙動）ので、
// 各走の前に fixture を生成し直し、入力 hash を揃える。
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, "..");
const ROOT = join(EVIDENCE, "..", "..", "..", "..");
const PROJECT = join(ROOT, "packages", "gpu-export", "test", "fixtures", "virtual-clock", "project");
const MAKE_PROJECT = join(ROOT, "packages", "gpu-export", "test", "fixtures", "virtual-clock", "scripts", "make-project.mjs");
const RENDER_CUT = join(ROOT, "packages", "render-cut", "bin", "render-cut.mjs");
const EDIT_LINT = join(ROOT, "packages", "edit-lint", "bin", "edit-lint.mjs");
const OUTPUTS = join(EVIDENCE, "fixture-work", "outputs");
const GPU_CAPTURE = join(EVIDENCE, "fixture-work", "gpu-capture");
const OSR_PNG = join(EVIDENCE, "fixture-work", "osr-png");
const RECEIPTS = join(EVIDENCE, "receipts");
const DIFFS = join(EVIDENCE, "diffs");
const SAMPLE = (startFrame) => Array.from({ length: 13 }, (_, index) => startFrame + index * 2);
const SCALE = 1;
const PARTS = [
  // 4 つの自走時計（受け入れ条件の対象）。1 部品ずつ 1 秒の時間窓に置き、13 コマずつ測る。
  { id: "clock-raf", frames: SAMPLE(0), x: (t) => 200 + t * 600, y: 400, width: 320, height: 320 },
  { id: "clock-timeout", frames: SAMPLE(30), x: 160, y: 120, width: 1600, height: 840 },
  { id: "clock-datenow", frames: SAMPLE(60), x: 160, y: 160, width: 1600, height: 460 },
  { id: "script-dom-rewrite", frames: SAMPLE(90), x: 200, y: 100, width: 1500, height: 800 },
  // Station 0 で NO-GO だった 2 部品と three 同居
  { id: "canvas-2d", frames: SAMPLE(120), x: 1240, y: 360, width: 560, height: 280 },
  { id: "canvas-webgl", frames: SAMPLE(150), x: 40, y: 680, width: 560, height: 280 },
  { id: "three-scene", frames: SAMPLE(0), x: 40, y: 40, width: 560, height: 280 },
  // r2: iframe 内に CSS アニメーション（@keyframes）を持つ断片。箱は 1 秒で 1400px 動く。
  // x は断片ローカル（240 コマ目 = 0 秒）で計算する。全体秒で計算すると窓の外へ飛ぶ。
  { id: "clock-css-mix", frames: SAMPLE(240), x: (t) => 200 + Math.max(0, t - 8) * 1400, y: 400, width: 240, height: 240 },
];
const FRAMES = [...new Set(PARTS.flatMap((part) => part.frames))].sort((left, right) => left - right);
const { loadAndBuildGpuPage } = await import(join(ROOT, "packages", "gpu-export", "src", "page-builder.mjs"));
const { captureFramesWithGpu } = await import(join(ROOT, "packages", "gpu-export", "src", "index.mjs"));
const THRESHOLD = 0.1;
const ORIGIN_X = 960;
const ORIGIN_Y = 540;

for (const directory of [OUTPUTS, RECEIPTS, DIFFS]) mkdirSync(directory, { recursive: true });
// 走り直しで古い差分 PNG を証拠として残さない（6 枚上限）。
for (const name of readdirSync(DIFFS)) {
  if (name.endsWith(".png")) rmSync(join(DIFFS, name));
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: ROOT, encoding: "buffer", maxBuffer: 1024 * 1024 * 1024,
    env: { ...process.env, AKARI_OSR_ELECTRON: undefined, AKARI_EXPORT_ALLOW_DESKTOP: undefined, AKARI_FORCE_GPU: undefined },
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status}):\n${result.stdout?.toString("utf8")?.slice(-3000)}\n${result.stderr?.toString("utf8")?.slice(-3000)}`);
  }
  return result.stdout;
}

function prepare() {
  run(process.execPath, [MAKE_PROJECT, "--verify"]);
  const lint = run(process.execPath, [EDIT_LINT, PROJECT]).toString("utf8");
  if (!lint.includes("PASS:")) throw new Error(`edit-lint did not pass:\n${lint.slice(-3000)}`);
}

function newestReceipt() {
  const directory = join(PROJECT, ".akari", "reports", "render-receipts");
  const files = readdirSync(directory).map((name) => ({ name, path: join(directory, name), mtime: statSync(join(directory, name)).mtimeMs }));
  files.sort((left, right) => right.mtime - left.mtime);
  return files[0].path;
}

function exportRun(name) {
  prepare();
  const output = `exports/${name}.mp4`;
  process.stderr.write(`exporting ${name}...\n`);
  const started = Date.now();
  run(process.execPath, [RENDER_CUT, PROJECT, "--out", output, "--engine", name.startsWith("osr") ? "osr" : "auto", "--no-audio"]);
  const seconds = Number(((Date.now() - started) / 1000).toFixed(3));
  copyFileSync(join(PROJECT, output), join(OUTPUTS, `${name}.mp4`));
  copyFileSync(newestReceipt(), join(RECEIPTS, `${name}.json`));
  return { seconds, loadAtStart: loadavg()[0] };
}

const loadBefore = loadavg().map((value) => Number(value.toFixed(3)));
const runTimings = {
  "auto-1": exportRun("auto-1"),
  "auto-2": exportRun("auto-2"),
  "osr-1": exportRun("osr-1"),
};
// パリティは符号化差を除くため lossless で測る。OSR は --codec png（engine は自動で osr）、
// GPU は capture（PNG）で同じフレームを取る。
prepare();
run(process.execPath, [RENDER_CUT, PROJECT, "--out", "exports/osr-png", "--engine", "osr", "--codec", "png"]);
rmSync(OSR_PNG, { recursive: true, force: true });
cpSync(join(PROJECT, "exports", "osr-png"), OSR_PNG, { recursive: true });
rmSync(GPU_CAPTURE, { recursive: true, force: true });
const built = await loadAndBuildGpuPage({ projectRoot: PROJECT, duration: 9 });
if (!built.eligibility.eligible) throw new Error(`GPU eligibility failed: ${JSON.stringify(built.eligibility.summary)}`);
await captureFramesWithGpu({
  projectRoot: PROJECT,
  outputDirectory: GPU_CAPTURE,
  // 仮想時計は「どのコマを取ったか」でタイマーの刻み方が変わる。OSR は全 270 コマを
  // シークするので、GPU capture も全 270 コマを同じ順で進めてから 13 コマを比べる。
  frameNumbers: Array.from({ length: 270 }, (_, index) => index),
  fps: 30,
  width: 1920,
  height: 1080,
  duration: 9,
  eligibility: built.eligibility,
});
prepare();
const gpuFramePaths = new Map(FRAMES.map((frame) => [frame, join(GPU_CAPTURE, `frame-${frame}.png`)]));
const osrFramePaths = new Map(FRAMES.map((frame) => [frame, join(OSR_PNG, `frame-${String(frame + 1).padStart(5, "0")}.png`)]));
for (const [frame, path] of [...gpuFramePaths, ...osrFramePaths]) {
  if (!existsSync(path)) throw new Error(`lossless frame is missing: frame ${frame}: ${path}`);
}

const paths = Object.fromEntries(["auto-1", "auto-2", "osr-1"].map((name) => [name, join(OUTPUTS, `${name}.mp4`)]));
const probe = JSON.parse(run("ffprobe", [
  "-v", "error", "-select_streams", "v:0",
  "-show_entries", "stream=width,height,r_frame_rate,nb_frames,pix_fmt",
  "-of", "json", paths["auto-1"],
]).toString("utf8")).streams[0];
const width = Number(probe.width);
const height = Number(probe.height);
const fps = probe.r_frame_rate;

function rawPngFrame(path) {
  const raw = run("ffmpeg", ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  if (raw.length !== width * height * 3) throw new Error(`${path}: expected ${width * height * 3} bytes, got ${raw.length}`);
  return raw;
}

function partRect(part, frame) {
  const seconds = frame / 30;
  const x = typeof part.x === "function" ? part.x(seconds) : part.x;
  return {
    left: Math.max(0, Math.round(x)),
    top: Math.max(0, Math.round(part.y)),
    right: Math.min(width, Math.round(x + part.width)),
    bottom: Math.min(height, Math.round(part.y + part.height)),
  };
}

function compareRect(left, right, rect) {
  let sum = 0;
  let count = 0;
  let over8 = 0;
  let maximum = 0;
  for (let y = rect.top; y < rect.bottom; y += 1) {
    for (let x = rect.left; x < rect.right; x += 1) {
      const at = (y * width + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        const difference = Math.abs(left[at + channel] - right[at + channel]);
        sum += difference;
        count += 1;
        if (difference > maximum) maximum = difference;
        if (difference > 8) over8 += 1;
      }
    }
  }
  return count === 0
    ? { mad: 0, maxChannelDifference: 0, over8Percent: 0, pixels: 0 }
    : {
      mad: Number((sum / count).toFixed(6)),
      maxChannelDifference: maximum,
      over8Percent: Number((over8 / count * 100).toFixed(6)),
      pixels: (rect.right - rect.left) * (rect.bottom - rect.top),
    };
}

function compareFrame(left, right) {
  return compareRect(left, right, { left: 0, top: 0, right: width, bottom: height });
}

const auto1 = FRAMES.map((frame) => ({ frame, data: rawPngFrame(gpuFramePaths.get(frame)) }));
const osr1 = FRAMES.map((frame) => ({ frame, data: rawPngFrame(osrFramePaths.get(frame)) }));

const rows = FRAMES.map((frame, index) => {
  const activeParts = PARTS.filter((part) => part.frames.includes(frame));
  return {
    frame,
    timeSeconds: Number((frame / 30).toFixed(6)),
    losslessFullFrame: compareFrame(auto1[index].data, osr1[index].data),
    parts: Object.fromEntries(activeParts.map((part) => [part.id, {
      rect: partRect(part, frame),
      ...compareRect(auto1[index].data, osr1[index].data, partRect(part, frame)),
    }])),
  };
});

// 参考値: 符号化済み mp4（GPU = WebCodecs / OSR = x264）同士の全画面 MAD。
// 受け入れ条件の判定には使わない（圧縮差を含むため、判定は可逆コマの矩形 MAD）。
function encodedFrames(file) {
  const filter = `select=${FRAMES.map((frame) => `eq(n\\,${frame})`).join("+")}`;
  const raw = run("ffmpeg", ["-v", "error", "-i", file, "-vf", filter, "-vsync", "0",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  const bytes = width * height * 3;
  if (raw.length !== FRAMES.length * bytes) {
    throw new Error(`${file}: expected ${FRAMES.length * bytes} raw bytes, got ${raw.length}`);
  }
  return FRAMES.map((frame, index) => ({ frame, data: raw.subarray(index * bytes, (index + 1) * bytes) }));
}
const encodedAuto = encodedFrames(paths["auto-1"]);
const encodedOsr = encodedFrames(paths["osr-1"]);
const encodedRows = FRAMES.map((frame, index) => ({
  frame,
  ...compareFrame(encodedAuto[index].data, encodedOsr[index].data),
}));
const encodedMaxMad = Math.max(...encodedRows.map((row) => row.mad));

const clockRows = rows.flatMap((row) => Object.entries(row.parts)
  .filter(([id]) => id.startsWith("clock") || id === "script-dom-rewrite")
  .map(([, part]) => part));
const rectMaxMad = Math.max(...clockRows.map((part) => part.mad));
const allRectMaxMad = Math.max(...rows.flatMap((row) => Object.values(row.parts)).map((part) => part.mad));

// --- 差分 PNG: 6 枚以内・各 100 KB 以下・行ストライドは「幅」・書き戻しを読んで一致を assert ---
// 自前で間引くときは行ストライドに幅を使う（高さを使うと並置が崩れる）。生 rgb24 を
// 作ってから PNG にし、同じサイズで decode し直して元の画素と byte 一致を確かめる。
const frameIndex = new Map(FRAMES.map((frame, index) => [frame, index]));
const clockPartIds = new Set(["clock-raf", "clock-timeout", "clock-datenow", "clock-css-mix", "script-dom-rewrite"]);

function cropScale(data, rect, targetWidth) {
  const sourceWidth = Math.max(1, rect.right - rect.left);
  const sourceHeight = Math.max(1, rect.bottom - rect.top);
  const pngWidth = Math.max(1, Math.min(targetWidth, sourceWidth));
  const pngHeight = Math.max(1, Math.round(sourceHeight * pngWidth / sourceWidth));
  const raw = Buffer.alloc(pngWidth * pngHeight * 3);
  for (let y = 0; y < pngHeight; y += 1) {
    const sourceY = Math.min(height - 1, rect.top + Math.min(sourceHeight - 1, Math.floor(y * sourceHeight / pngHeight)));
    for (let x = 0; x < pngWidth; x += 1) {
      const sourceX = Math.min(width - 1, rect.left + Math.min(sourceWidth - 1, Math.floor(x * sourceWidth / pngWidth)));
      const source = (sourceY * width + sourceX) * 3;
      const target = (y * pngWidth + x) * 3;
      raw[target] = data[source];
      raw[target + 1] = data[source + 1];
      raw[target + 2] = data[source + 2];
    }
  }
  return { width: pngWidth, height: pngHeight, raw };
}

function writePngWithReadback(scaled, path) {
  if (scaled.raw.length !== scaled.width * scaled.height * 3) {
    throw new Error(`diff buffer size mismatch: ${path}: ${scaled.raw.length}`);
  }
  run("ffmpeg", ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24",
    "-s", `${scaled.width}x${scaled.height}`, "-i", "-", "-frames:v", "1", path], { input: scaled.raw });
  const back = run("ffmpeg", ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  if (back.length !== scaled.raw.length) {
    throw new Error(`diff PNG readback size mismatch: ${path}: ${back.length} != ${scaled.raw.length}`);
  }
  for (let index = 0; index < scaled.raw.length; index += 1) {
    if (back[index] !== scaled.raw[index]) throw new Error(`diff PNG readback mismatch at byte ${index}: ${path}`);
  }
  const bytes = statSync(path).size;
  if (bytes > 100 * 1024) throw new Error(`diff PNG exceeds 100 KB: ${path}: ${bytes}`);
  return bytes;
}

const images = [];
function addImage(name, frame, partId, kind, scaled, extra = {}) {
  const bytes = writePngWithReadback(scaled, join(DIFFS, name));
  images.push({ frame, part: partId, kind, path: `diffs/${name}`, width: scaled.width, height: scaled.height, bytes, ...extra });
}

// 1) 部品矩形の差分 3 枚: 矩形 MAD の大きい (部品, コマ) から。生の |OSR - GPU| は MAD 0.0002
//    ではほぼ黒なので 255 倍して可視化する（増幅率は compare.json とファイル名に残す）。
const DIFF_GAIN = 255;
const ranked = rows.flatMap((row) => Object.entries(row.parts)
  .filter(([id]) => clockPartIds.has(id))
  .map(([id, part]) => ({ frame: row.frame, id, rect: part.rect, mad: part.mad })))
  .sort((left, right) => right.mad - left.mad || left.frame - right.frame);
for (const pick of ranked.slice(0, 3)) {
  const index = frameIndex.get(pick.frame);
  const gpuCrop = cropScale(auto1[index].data, pick.rect, 560);
  const osrCrop = cropScale(osr1[index].data, pick.rect, 560);
  const diff = Buffer.alloc(gpuCrop.raw.length);
  for (let at = 0; at < diff.length; at += 1) {
    diff[at] = Math.min(255, Math.abs(gpuCrop.raw[at] - osrCrop.raw[at]) * DIFF_GAIN);
  }
  addImage(`frame-${String(pick.frame).padStart(3, "0")}-${pick.id}-diff-x${DIFF_GAIN}.png`, pick.frame, pick.id, "diff",
    { width: gpuCrop.width, height: gpuCrop.height, raw: diff }, { mad: pick.mad, amplification: DIFF_GAIN });
}

// 2) OSR（左）と GPU（右）の並置 3 枚: 受け入れ条件の部品から 1 枚ずつ。矩形の外の文字が
//    切れにくいよう 80 px 広げ、左右の境目に 4 px の黒を挟む。
const SIDE_PADDING = 80;
const SIDE_GAP = 4;
for (const [id, frame] of [["clock-raf", 0], ["clock-css-mix", 252], ["script-dom-rewrite", 90]]) {
  const inner = partRect(PARTS.find((part) => part.id === id), frame);
  const rect = {
    left: Math.max(0, inner.left - SIDE_PADDING),
    top: Math.max(0, inner.top - SIDE_PADDING),
    right: Math.min(width, inner.right + SIDE_PADDING),
    bottom: Math.min(height, inner.bottom + SIDE_PADDING),
  };
  const index = frameIndex.get(frame);
  const gpuCrop = cropScale(auto1[index].data, rect, 480);
  const osrCrop = cropScale(osr1[index].data, rect, 480);
  const sideWidth = osrCrop.width + SIDE_GAP + gpuCrop.width;
  const sideHeight = Math.max(osrCrop.height, gpuCrop.height);
  const side = Buffer.alloc(sideWidth * sideHeight * 3);
  for (let y = 0; y < osrCrop.height; y += 1) {
    for (let x = 0; x < osrCrop.width; x += 1) {
      const source = (y * osrCrop.width + x) * 3;
      const left = (y * sideWidth + x) * 3;
      const right = (y * sideWidth + osrCrop.width + SIDE_GAP + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        side[left + channel] = osrCrop.raw[source + channel];
        side[right + channel] = gpuCrop.raw[source + channel];
      }
    }
  }
  addImage(`frame-${String(frame).padStart(3, "0")}-${id}-osr-vs-gpu.png`, frame, id, "osr-vs-gpu",
    { width: sideWidth, height: sideHeight, raw: side }, { order: ["osr", "gpu"] });
}
if (images.length > 6) throw new Error(`too many evidence PNGs: ${images.length}`);


function framemd5(file) {
  return run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:v:0", "-f", "framemd5", "-"]).toString("utf8");
}
const frameHashes1 = framemd5(paths["auto-1"]);
const frameHashes2 = framemd5(paths["auto-2"]);
const twoRunPixelsMatch = frameHashes1 === frameHashes2;

function sha256(file) { return createHash("sha256").update(readFileSync(file)).digest("hex"); }

function receipt(name) {
  const state = JSON.parse(readFileSync(join(RECEIPTS, `${name}.json`), "utf8"));
  const gpu = state.provenance?.gpu?.gpu ?? {};
  const entries = gpu.eligibility ?? [];
  const summary = { same: 0, three: 0, dom: 0, degraded: 0, unsupported: 0 };
  for (const entry of entries) {
    const bucket = entry.classification === "dom-isolated" ? "dom" : entry.classification;
    summary[bucket] = (summary[bucket] ?? 0) + 1;
  }
  return {
    engine: state.provenance?.engine ?? null,
    engineRequested: state.provenance?.engine_requested ?? null,
    gpuForced: state.gpu_forced === true,
    planned: state.provenance?.rasterizer?.planned ?? null,
    adopted: state.provenance?.rasterizer?.adopted ?? null,
    eligibility: { entries, summary },
    domLayer: gpu.domLayer ?? null,
    warnings: state.warnings ?? [],
  };
}

const result = {
  task: "2026-10-21-gpu-virtual-clock",
  fixture: {
    project: "packages/gpu-export/test/fixtures/virtual-clock/project",
    width,
    height,
    fps,
    frames: Number(probe.nb_frames),
    sampledFrames: FRAMES,
    sourceHashes: "regenerated before every run (make-project.mjs --verify)",
  },
  runs: {
    parity: { mode: "lossless-png", gpu: "fixture-work/gpu-capture/frame-<n>.png", osr: "fixture-work/osr-png/frame-<n+1>.png" },
    osr: { path: "fixture-work/outputs/osr-1.mp4", sha256: sha256(paths["osr-1"]), seconds: runTimings["osr-1"].seconds, receipt: receipt("osr-1") },
    auto1: { path: "fixture-work/outputs/auto-1.mp4", sha256: sha256(paths["auto-1"]), seconds: runTimings["auto-1"].seconds, receipt: receipt("auto-1") },
    auto2: { path: "fixture-work/outputs/auto-2.mp4", sha256: sha256(paths["auto-2"]), seconds: runTimings["auto-2"].seconds, receipt: receipt("auto-2") },
    twoRunPixelsMatch,
    twoRunFrameHashes: createHash("sha256").update(frameHashes1).digest("hex"),
    load: {
      before: loadBefore,
      atStart: Object.fromEntries(Object.entries(runTimings).map(([name, timing]) => [name, Number(timing.loadAtStart.toFixed(3))])),
      after: loadavg().map((value) => Number(value.toFixed(3))),
    },
  },
  comparison: {
    parts: PARTS.map((part) => part.id),
    frames: rows,
    clockRectMaxMad: rectMaxMad,
    allRectMaxMad,
    thresholdMad: THRESHOLD,
    pass: rectMaxMad <= THRESHOLD,
    // 判定は可逆コマ（GPU capture PNG vs OSR --codec png）。encodedFullFrame は参考値。
    encodedFullFrame: encodedRows,
    encodedFullFrameMaxMad: encodedMaxMad,
    images,
  },
};
writeFileSync(join(EVIDENCE, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
// force-eligibility.test.mjs は test/fixtures 配下を再帰走査して *.html を基準線に含める。
// edit-lint / render-cut は project/.akari/reports/*.html と exports/*.mp4 を残すので、証拠を
// コピーし終えた後に生成物だけ消す（断片と edit.json は make-project.mjs で再生成できる）。
rmSync(join(PROJECT, ".akari"), { recursive: true, force: true });
rmSync(join(PROJECT, "exports"), { recursive: true, force: true });
process.stdout.write(`${JSON.stringify({
  clockRectMaxMad: result.comparison.clockRectMaxMad,
  allRectMaxMad: result.comparison.allRectMaxMad,
  pass: result.comparison.pass,
  twoRunPixelsMatch,
  engine: result.runs.auto1.receipt.engine,
  degraded: result.runs.auto1.receipt.eligibility.summary.degraded,
  isolated: result.runs.auto1.receipt.domLayer?.isolated,
  encodedFullFrameMaxMad: result.comparison.encodedFullFrameMaxMad,
  seconds: Object.fromEntries(Object.entries(runTimings).map(([name, timing]) => [name, timing.seconds])),
  load: result.runs.load,
  images: images.map((image) => [image.path, image.bytes]),
}, null, 2)}\n`);
