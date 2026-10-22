// 実機 fixture（Station 5-d / 5-e 共通）: 内部 lab/gpu-coresidence の 10 部品を lavfi から作り、
// Station 5 の 11 個目 `video-part`（`<video autoplay muted loop>`）を足す。
//
//   node scripts/build-fixture.mjs --lab <internal>/lab/gpu-coresidence [--out <dir>]
//
// 内部 lab の build-project.mjs が assets を作るので、lab のパスが要る（再現手順は FINDINGS）。
// 出力は既定で `fixture-work/`（.gitignore 済み）。各走の前にこのスクリプトで作り直す。
import { spawnSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { COMPONENTS, FPS, DURATION, FRAMES } from "./shared/layout.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
let lab = null;
let out = join(ROOT, "fixture-work");
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--lab") lab = resolve(args[++index] ?? "");
  else if (args[index] === "--out") out = resolve(args[++index] ?? "");
  else throw new Error(`unknown argument: ${args[index]}`);
}
if (!lab) throw new Error("usage: build-fixture.mjs --lab <internal>/lab/gpu-coresidence [--out <dir>]");

const video = COMPONENTS.find((component) => component.id === "video-part");
if (!video) throw new Error("layout is missing video-part");

const built = spawnSync(process.execPath, [join(lab, "scripts", "build-project.mjs"), "--out", out], {
  stdio: "inherit", env: process.env,
});
if (built.status !== 0) throw new Error(`lab build-project failed (exit ${built.status})`);

await mkdir(join(out, "assets"), { recursive: true });
await mkdir(join(out, "overlays"), { recursive: true });
// 短い mp4（12 秒・30fps・タイムラインと同じ長さ）。`<video autoplay muted loop>` で置くが、
// 窓の時刻を絶対 seek するため、素材が窓より短いと duration 超えで末尾に固定され、
// OSR と bake で絵が食い違う（実測: 2 秒素材で矩形 MAD 9–11）。素材はタイムライン長に揃える。
const partMp4 = join(out, "assets", "part.mp4");
const encoded = spawnSync("ffmpeg", [
  "-hide_banner", "-loglevel", "error", "-y",
  "-f", "lavfi", "-i", `color=c=0x0f172a:s=640x360:r=30:d=${DURATION}`,
  "-f", "lavfi", "-i", `color=c=0x38bdf8:s=120x360:r=30:d=${DURATION}`,
  // 平坦な背景 + 動く縦帯。細かい模様（testsrc2）は matte の yuv420p 変換で
  // 高周波の色差が落ち、比較の床が 3.5 まで上がる（実測）。動きは帯で担保する。
  "-filter_complex", "[1:v]format=rgba[bar];[0:v][bar]overlay=x='mod(t*60\\,760)-120':y=0:shortest=1",
  "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-g", "30", "-bf", "0",
  partMp4,
], { stdio: "inherit", env: process.env });
if (encoded.status !== 0) throw new Error(`part.mp4 encode failed (exit ${encoded.status})`);

// overlay は対象部品の領域に置き、左上 12x12 のセンチネルを後ろに重ねる（lab の他部品と同じ作法）。
await writeFile(join(out, "overlays", "video-part.html"), `<div class="gc-root" style="position:absolute;inset:0">
  <div style="box-sizing:border-box;position:absolute;left:${video.x}px;top:${video.y}px;width:${video.width}px;height:${video.height}px;overflow:hidden">
    <video src="../assets/part.mp4" autoplay muted loop playsinline style="display:block;width:100%;height:100%;object-fit:cover"></video>
  </div>
  <div style="position:absolute;left:${video.x}px;top:${video.y}px;width:12px;height:12px;background:${video.color}"></div>
</div>
`);

const editPath = join(out, "edit.json");
const edit = JSON.parse(await readFile(editPath, "utf8"));
if (!edit.tracks.some((track) => track.id === `v-${video.id}`)) {
  edit.tracks.push({
    id: `v-${video.id}`,
    lane: "visual",
    items: [{
      id: video.id,
      at: Math.round(video.from * FPS),
      // 窓は [from, to) の半開区間。lab の他部品と同じく frameOf で丸める。
      duration: Math.round(video.to * FPS) - Math.round(video.from * FPS),
      source: { kind: "html", path: `overlays/${video.id}.html` },
    }],
  });
  await writeFile(editPath, `${JSON.stringify(edit, null, 2)}\n`);
}
await writeFile(join(out, "fixture-meta.json"), `${JSON.stringify({
  source: "internal lab/gpu-coresidence/project (10 parts) + video-part",
  fps: FPS, duration: DURATION, frames: FRAMES,
  parts: COMPONENTS.map((component) => component.id),
  videoPart: { x: video.x, y: video.y, width: video.width, height: video.height, from: video.from, to: video.to, asset: "assets/part.mp4" },
}, null, 2)}\n`);
process.stdout.write(`fixture built: ${out}\n`);
