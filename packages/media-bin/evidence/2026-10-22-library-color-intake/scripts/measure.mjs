// 実機の 1 コマを ffmpeg の参照コマと比べる（0-c / 10-b と同じパッチ中心 16x16 の平均 RGB）。
// あわせて ③（ライブラリ root のファイル一覧 + sha256 が前後で同一）と元ファイルの sha256 不変、
// receipt の scope / library_root を機械的に確認して compare.json に残す。
//
//   node packages/media-bin/evidence/2026-10-22-library-color-intake/scripts/measure.mjs
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = resolve(HERE, "..");
const REPO = resolve(EVIDENCE, "..", "..", "..", "..");
const WORK = join(EVIDENCE, "fixture-work");
const OUT = join(EVIDENCE, "out");
const PNG = join(EVIDENCE, "png");
const LAYOUT = JSON.parse(readFileSync(join(WORK, "fixtures", "layout.json"), "utf8"));
const BEFORE = JSON.parse(readFileSync(join(WORK, "library-before.json"), "utf8"));

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function librarySnapshot() {
  const files = [];
  const walk = (directory, prefix) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        files.push(`${relative}/`);
        walk(absolute, relative);
      } else {
        files.push(`${relative} ${sha256File(absolute)}`);
      }
    }
  };
  walk(BEFORE.libraryRoot, "");
  return files;
}

function rawRgb(file) {
  const result = spawnSync("ffmpeg", [
    "-v", "error", "-i", file,
    "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "pipe:1",
  ], { maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`decode failed for ${file}: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

function patchAverage(raw, patch) {
  const channels = [0, 0, 0];
  let count = 0;
  for (let y = patch.sampleY; y < patch.sampleY + 16; y += 1) {
    for (let x = patch.sampleX; x < patch.sampleX + 16; x += 1) {
      const offset = (y * LAYOUT.width + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) channels[channel] += raw[offset + channel];
      count += 1;
    }
  }
  return channels.map((value) => value / count);
}

function measure(file) {
  const raw = rawRgb(file);
  return Object.fromEntries(LAYOUT.patches.map((patch) => [patch.id, patchAverage(raw, patch)]));
}

function compare(reference, measured) {
  const perPatch = {};
  let total = 0;
  for (const patch of LAYOUT.patches) {
    const expected = reference[patch.id];
    const actual = measured[patch.id];
    const difference = expected.reduce((sum, value, index) => sum + Math.abs(value - actual[index]), 0) / 3;
    perPatch[patch.id] = {
      expected: expected.map((value) => Number(value.toFixed(2))),
      actual: actual.map((value) => Number(value.toFixed(2))),
      meanAbsDiff: Number(difference.toFixed(3)),
    };
    total += difference;
  }
  return { meanAbsDiff: Number((total / LAYOUT.patches.length).toFixed(3)), perPatch };
}

function extractFrame(video, destination) {
  mkdirSync(dirname(destination), { recursive: true });
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", "1", "-i", video, "-frames:v", "1", destination,
  ], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`frame extraction failed: ${result.stderr}`);
  return destination;
}

function receipt(project) {
  const directory = join(project, ".akari", "reports", "render-receipts");
  const files = readdirSync(directory).filter(name => name.endsWith(".json")).sort();
  if (files.length !== 1) throw new Error(`${project}: expected exactly 1 immutable receipt, got ${files.length}`);
  return { file: join(directory, files[0]), payload: JSON.parse(readFileSync(join(directory, files[0]), "utf8")) };
}

mkdirSync(OUT, { recursive: true });
mkdirSync(PNG, { recursive: true });

const afterFiles = librarySnapshot();
const result = {
  generatedAt: new Date().toISOString(),
  device: {
    electron: JSON.parse(readFileSync(join(REPO, "node_modules", "electron", "package.json"), "utf8")).version,
    node: process.version,
    ffmpeg: spawnSync("ffmpeg", ["-version"], { encoding: "utf8" }).stdout.split("\n")[0],
    loadAverage1m: spawnSync("sysctl", ["-n", "vm.loadavg"], { encoding: "utf8" }).stdout.trim(),
    libraryRootMode: (statSync(BEFORE.libraryRoot).mode & 0o777).toString(8),
  },
  library: {
    unchanged: JSON.stringify(afterFiles) === JSON.stringify(BEFORE.files),
    beforeFiles: BEFORE.files,
    afterFiles,
  },
  originals: {},
  assets: {},
  notes: {
    metric: "パッチ中心 16x16 の平均 RGB の |ΔR|+|ΔG|+|ΔB| / 3 を 8 パッチで平均（0-c と同じ）",
    intake: "intake-ffmpeg = project 側の派生物（タグ付きサイドカー / proxy）の ffmpeg decode",
    auto: "auto = --engine auto（Electron 39 の GPU / WebCodecs）で描いた出力の t=1.0 s の 1 コマ",
    libraryReadOnly: "ライブラリ root は chmod -R a-w で読み取り専用にして描いた（EACCES にならない = 書いていない）",
  },
};

for (const id of ["S3", "S5"]) {
  const project = join(WORK, "project", id);
  const originalFile = id === "S3" ? join(BEFORE.libraryRoot, "video", "intro", "S3.mp4") : join(BEFORE.libraryRoot, "video", "intro", "S5.mov");
  const originalBefore = BEFORE.originals[id];
  const originalAfter = { bytes: statSync(originalFile).size, sha256: sha256File(originalFile) };
  result.originals[id] = {
    path: `library/video/intro/${id === "S3" ? "S3.mp4" : "S5.mov"}`,
    before: originalBefore,
    after: originalAfter,
    unchanged: originalBefore.sha256 === originalAfter.sha256 && originalBefore.bytes === originalAfter.bytes,
  };

  const state = JSON.parse(readFileSync(join(project, ".akari", "render.json"), "utf8"));
  const intake = (state.provenance?.color_intake ?? [])[0];
  if (!intake) throw new Error(`${id}: render.json has no provenance.color_intake`);
  const receiptInfo = receipt(project);
  const receiptInput = receiptInfo.payload.inputs.find(input => input.role === `source:main`);
  const receiptIntake = (receiptInfo.payload.provenance?.color_intake ?? [])[0];
  const autoFile = join(project, "out", `${id}-auto.mp4`);
  if (!existsSync(autoFile)) throw new Error(`${id}: missing device output ${autoFile}`);

  const intakePath = join(project, intake.path);
  const intakeFrame = extractFrame(intakePath, join(OUT, `${id}-intake-ffmpeg.png`));
  const autoFrame = extractFrame(autoFile, join(PNG, `${id}-auto-frame31.png`));
  const original = measure(join(WORK, "fixtures", `ref-${id}.png`));
  const intakePixels = measure(intakeFrame);
  const autoPixels = measure(autoFrame);
  const master = measure(join(WORK, "fixtures", "master.png"));

  const asset = {
    declaredPath: `assets/video/intro/${id === "S3" ? "S3.mp4" : "S5.mov"}`,
    intake: {
      action: intake.action,
      role: intake.role,
      path: intake.path,
      input_sha256: intake.input_sha256,
      scope: intake.scope,
      library_root: intake.library_root,
      libraryRootMatches: intake.library_root === BEFORE.libraryRoot,
    },
    receipt: {
      file: receiptInfo.file,
      color_intake_scope: receiptIntake?.scope,
      color_intake_library_root: receiptIntake?.library_root,
      source_scope: receiptInput?.scope,
      source_sha256: receiptInput?.sha256,
      engine: receiptInfo.payload.provenance?.gpu?.provenance?.engine,
      verify: receiptInfo.payload.verify,
      output_ffprobe: receiptInfo.payload.output.ffprobe,
    },
    reference: { original, intake: intakePixels, master },
    routes: {
      auto: {
        file: `png/${id}-auto-frame31.png`,
        vsIntake: compare(intakePixels, autoPixels),
        vsOriginal: compare(original, autoPixels),
        vsMaster: compare(master, autoPixels),
      },
    },
    pngBytes: statSync(autoFrame).size,
  };
  result.assets[id] = asset;
  console.log(`${id}/auto: vsIntake=${asset.routes.auto.vsIntake.meanAbsDiff} vsOriginal=${asset.routes.auto.vsOriginal.meanAbsDiff}`);
}

const s3 = result.assets.S3.routes.auto.vsIntake.meanAbsDiff;
result.threshold = { metric: "S3 auto vsIntake meanAbsDiff", limit: 1.3, actual: s3, pass: s3 <= 1.3 };
result.checks = {
  s3WithinThreshold: result.threshold.pass,
  s5CompletedWithProxyScope: result.assets.S5.intake.role === "proxy:main"
    && result.assets.S5.intake.scope === "library"
    && result.assets.S5.receipt.source_scope === "library",
  libraryRootUnchanged: result.library.unchanged,
  originalsUnchanged: result.originals.S3.unchanged && result.originals.S5.unchanged,
  pngsWithinBudget: Object.values(result.assets).every(asset => asset.pngBytes <= 100 * 1024),
};
writeFileSync(join(EVIDENCE, "compare.json"),
  `${JSON.stringify(result, null, 2).replaceAll(WORK, "<fixture-work>").replaceAll(REPO, "<repo>")}\n`);

// receipt 2 本を絶対パス置換して evidence に残す（10-b と同じ作法）。
const receiptDirectory = join(EVIDENCE, "receipts");
mkdirSync(receiptDirectory, { recursive: true });
for (const id of ["S3", "S5"]) {
  const project = join(WORK, "project", id);
  const { file, payload } = receipt(project);
  const name = `${id}-render-receipt.json`;
  const text = `${JSON.stringify(payload, null, 2)}\n`
    .replaceAll(project, `<project-${id}>`)
    .replaceAll(WORK, "<fixture-work>")
    .replaceAll(REPO, "<repo>");
  writeFileSync(join(receiptDirectory, name), text);
}
console.log(JSON.stringify(result.checks, null, 2));
if (Object.values(result.checks).some(value => value !== true)) process.exitCode = 1;
