// 実機検証の素材（S3 タグなし H.264 / S5 ProRes 422）を **一時の素材ライブラリ root** に置き、
// その実体を `sources[]` から library 参照で指す小 project を作る（Station 10-c）。
//
// 符号化・8 色パッチ・小 project の中身は 10-b（2026-10-22-intake-color-tag）の prepare.mjs と同じ。
// 違いは 1 点だけ: project の中に素材を置かず、`<library>/video/intro/` に実体を置いて
// `.akari/asset-references.json`（video/intro）で束縛する。project の `assets/` は空のまま。
//
//   AKARI_HOME=<work>/home AKARI_LIBRARY_ROOT=<work>/library \
//     node packages/media-bin/evidence/2026-10-22-library-color-intake/scripts/prepare.mjs
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = resolve(HERE, "..");
const WORK = join(EVIDENCE, "fixture-work");
const FIXTURES = join(WORK, "fixtures");
const LIBRARY = join(WORK, "library");
const HOME = join(WORK, "home");
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;
const DURATION = 4;
const PATCH_SIZE = 360;
const MARGIN_X = 120;
const MARGIN_Y = 120;

const PATCHES = [
  { id: "p0-white", rgb: [235, 235, 235] },
  { id: "p1-black", rgb: [16, 16, 16] },
  { id: "p2-red", rgb: [220, 60, 60] },
  { id: "p3-green", rgb: [60, 200, 80] },
  { id: "p4-blue", rgb: [60, 90, 220] },
  { id: "p5-cyan", rgb: [60, 200, 220] },
  { id: "p6-magenta", rgb: [220, 60, 200] },
  { id: "p7-yellow", rgb: [220, 200, 60] },
].map((patch, index) => {
  const column = index % 4;
  const row = Math.floor(index / 4);
  const x = MARGIN_X + column * (PATCH_SIZE + 60);
  const y = MARGIN_Y + row * (PATCH_SIZE + 60) + (row === 1 ? 60 : 0);
  return { ...patch, x, y, sampleX: x + Math.round((PATCH_SIZE - 16) / 2), sampleY: y + Math.round((PATCH_SIZE - 16) / 2) };
});

function run(command, args, label) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 300_000, maxBuffer: 32 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(`${label} failed: ${result.error?.message ?? result.stderr ?? `exit ${result.status}`}`);
  }
  return result;
}

function sha256File(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

// ライブラリ root の「ファイル一覧 + 各ファイルの sha256 + root の mtime」。③ の前後比較に使う。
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
  walk(LIBRARY, "");
  return files;
}

mkdirSync(FIXTURES, { recursive: true });
mkdirSync(join(LIBRARY, "video", "intro"), { recursive: true });
mkdirSync(join(HOME, "assets"), { recursive: true });

const master = join(FIXTURES, "master.png");
const draw = PATCHES.map((patch) => {
  const hex = `0x${patch.rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  return `drawbox=x=${patch.x}:y=${patch.y}:w=${PATCH_SIZE}:h=${PATCH_SIZE}:c=${hex}:t=fill`;
}).join(",");
run("ffmpeg", [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", `color=c=black:s=${WIDTH}x${HEIGHT}:r=1`,
  "-vf", draw, "-frames:v", "1", master,
], "master.png");

const base = [
  "-hide_banner", "-loglevel", "warning", "-y",
  "-loop", "1", "-framerate", String(FPS), "-i", master,
  "-t", String(DURATION), "-an",
];
run("ffmpeg", [
  ...base,
  "-vf", "format=yuv420p",
  "-c:v", "libx264", "-preset", "veryfast", "-crf", "12",
  "-g", "15", "-keyint_min", "15", "-sc_threshold", "0", "-pix_fmt", "yuv420p",
  join(LIBRARY, "video", "intro", "S3.mp4"),
], "S3.mp4");
run("ffmpeg", [
  ...base,
  "-vf", "scale=in_range=pc:in_color_matrix=bt709:out_range=tv:out_color_matrix=bt709,format=yuv422p10le",
  "-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le",
  "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
  join(LIBRARY, "video", "intro", "S5.mov"),
], "S5.mov");

for (const id of ["S3", "S5"]) {
  const file = id === "S3" ? "S3.mp4" : "S5.mov";
  run("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-ss", "1", "-i", join(LIBRARY, "video", "intro", file), "-frames:v", "1", join(FIXTURES, `ref-${id}.png`),
  ], `ref-${id}.png`);
}

// project 側は `assets/video/intro/<file>` を宣言するだけ（実体は project に無い）。
for (const id of ["S3", "S5"]) {
  const file = id === "S3" ? "S3.mp4" : "S5.mov";
  const directory = join(WORK, "project", id);
  mkdirSync(join(directory, "assets", "video", "intro"), { recursive: true });
  mkdirSync(join(directory, ".akari"), { recursive: true });
  writeFileSync(join(directory, ".akari", "asset-references.json"), `${JSON.stringify({
    version: 0,
    references: [{ category: "video", id: "intro" }],
  }, null, 2)}\n`);
  const edit = {
    version: 2,
    output: { width: WIDTH, height: HEIGHT, fps: FPS },
    sources: [{ id: "main", path: `assets/video/intro/${file}`, proxy: null }],
    tracks: [{
      id: "base",
      lane: "visual",
      items: [{
        id: "cut",
        at: 0,
        duration: DURATION * FPS,
        source: { kind: "media", src: "main", in: 0, out: DURATION },
      }],
    }],
  };
  writeFileSync(join(directory, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`);
}

const snapshot = {
  libraryRoot: LIBRARY,
  akariHome: HOME,
  files: librarySnapshot(),
  originals: Object.fromEntries(["S3", "S5"].map((id) => {
    const file = join(LIBRARY, "video", "intro", id === "S3" ? "S3.mp4" : "S5.mov");
    return [id, { path: file, bytes: statSync(file).size, sha256: sha256File(file) }];
  })),
};
writeFileSync(join(WORK, "library-before.json"), `${JSON.stringify(snapshot, null, 2)}\n`);
writeFileSync(join(FIXTURES, "layout.json"), `${JSON.stringify({
  width: WIDTH, height: HEIGHT, fps: FPS, duration: DURATION, timeSeconds: 1, frame: 30, patches: PATCHES,
}, null, 2)}\n`);
console.log(JSON.stringify({ work: WORK, library: LIBRARY, home: HOME, snapshot }));
