// png 出口の worker プール実機実験（2026-10-22・Station 7-c）。
//
//   ① osr png  ② gpu png（既定 = プール）  ③ gpu png 再走
//   ④ gpu png（AKARI_PNG_ENCODE_WORKERS=0 = main 同期）  ⑤ capture 270 コマ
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
const FRAME_COUNT = DURATION * FPS;
const HOME = homedir();

function scrubReceipt(value) {
  if (typeof value === "string") return value.split(ROOT).join("<public>").split(HOME).join("<home>");
  if (Array.isArray(value)) return value.map(scrubReceipt);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, scrubReceipt(entry)]));
  }
  return value;
}

const RUNS = [
  { name: "osr-png", engine: "osr", codec: "png" },
  { name: "gpu-png", engine: "gpu", codec: "png" },
  { name: "gpu-png-2", engine: "gpu", codec: "png" },
  { name: "gpu-png-main", engine: "gpu", codec: "png", extraEnv: { AKARI_PNG_ENCODE_WORKERS: "0" } },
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
      ...(options.extraEnv ?? {}),
    },
    ...options,
  });
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (${result.status}):\n`
      + `${result.stdout?.toString("utf8")?.slice(-3000)}\n${result.stderr?.toString("utf8")?.slice(-3000)}`);
  }
  return result.stdout;
}

// make-project の既定は 10 秒（300 コマ）。Station 7 と同じ 9 秒（270 コマ）に揃えるため、
// 生成後に各トラックの item を 270 コマで切る（先頭 270 コマの中身は変えない）。
function clampToNineSeconds() {
  const editPath = join(PROJECT, "edit.json");
  const edit = JSON.parse(readFileSync(editPath, "utf8"));
  for (const track of edit.tracks ?? []) {
    if (!Array.isArray(track.items)) continue;
    track.items = track.items
      .filter((item) => Number(item.at) < FRAME_COUNT)
      .map((item) => ({ ...item, duration: Math.min(Number(item.duration), FRAME_COUNT - Number(item.at)) }));
  }
  writeFileSync(editPath, `${JSON.stringify(edit, null, 2)}\n`);
}

function prepare() {
  rmSync(PROJECT, { recursive: true, force: true });
  run(process.execPath, [MAKE_PROJECT, "--out", PROJECT]);
  clampToNineSeconds();
  const lint = run(process.execPath, [EDIT_LINT, PROJECT]).toString("utf8");
  if (!lint.includes("PASS:")) throw new Error(`edit-lint did not pass:\n${lint.slice(-3000)}`);
}

function exportRun(definition) {
  prepare();
  const relativeOut = "exports/final";
  const loadAtStart = loadavg().map((value) => Number(value.toFixed(3)));
  process.stderr.write(`exporting ${definition.name} (${definition.engine} ${definition.codec})...\n`);
  const started = Date.now();
  run(process.execPath, [
    RENDER_CUT, PROJECT,
    "--engine", definition.engine,
    "--codec", definition.codec,
    "--out", relativeOut,
  ], { extraEnv: definition.extraEnv });
  const seconds = Number(((Date.now() - started) / 1000).toFixed(3));
  const loadAtEnd = loadavg().map((value) => Number(value.toFixed(3)));
  const outputDirectory = join(OUTPUTS, definition.name);
  rmSync(outputDirectory, { recursive: true, force: true });
  mkdirSync(outputDirectory, { recursive: true });
  cpSync(join(PROJECT, relativeOut), join(outputDirectory, "final"), { recursive: true });
  const state = JSON.parse(readFileSync(join(PROJECT, ".akari", "render.json"), "utf8"));
  writeFileSync(join(RECEIPTS, `${definition.name}.json`), `${JSON.stringify(scrubReceipt(state), null, 2)}\n`);
  return {
    name: definition.name,
    engine: definition.engine,
    codec: definition.codec,
    env: definition.extraEnv ?? {},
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
const RUNS_PATH = join(EVIDENCE, "runs.json");
const previousRuns = existsSync(RUNS_PATH)
  ? JSON.parse(readFileSync(RUNS_PATH, "utf8"))?.runs ?? {}
  : {};
const runs = { ...previousRuns };
for (const definition of RUNS) runs[definition.name] = exportRun(definition);

// ⑤ capture: 同じ fixture から全 270 コマを PNG で取る。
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
};
const loadAfter = loadavg().map((value) => Number(value.toFixed(3)));

const result = {
  task: "2026-10-22-png-encode-workers",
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
  },
  runs,
};
writeFileSync(join(EVIDENCE, "runs.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(`${JSON.stringify(result.runs, null, 2)}\n`);
