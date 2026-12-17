import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { applyPreviewColorIntake } from "../src/preview-edit.mjs";

function commandExists(command) {
  const result = spawnSync(command, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

const hasFfmpeg = commandExists("ffmpeg") && commandExists("ffprobe");

function runFfmpeg(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

async function makeProject() {
  const root = await mkdtemp(join(tmpdir(), "akari-preview-color-intake-"));
  await mkdir(join(root, "assets"), { recursive: true });
  // color_range だけ tv で matrix / transfer / primaries が無い H.264（サイドカー対象）。
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-x264-params", "colorprim=bt709",
    join(root, "assets", "untagged.mp4"),
  ]);
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
    "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
    join(root, "assets", "tagged.mp4"),
  ]);
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
    join(root, "assets", "prores.mov"),
  ]);
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx265", "-preset", "ultrafast", "-pix_fmt", "yuv420p10le",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
    "-x265-params", "log-level=error",
    join(root, "assets", "hevc.mp4"),
  ]);
  return root;
}

function previewEdit() {
  return {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "u", path: "assets/untagged.mp4" },
      { id: "t", path: "assets/tagged.mp4" },
      { id: "p", path: "assets/prores.mov" },
      { id: "h", path: "assets/hevc.mp4" },
    ],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: ["u", "t", "p", "h"].map((id, index) => ({
        id: `cut-${index + 1}`,
        at: index * 30,
        duration: 30,
        source: { kind: "media", src: id, in: 0, out: 1 },
      })),
    }],
  };
}

test("preview: タグなし H.264 と ProRes の sources[].path を派生物へ差し替える", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await makeProject();
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = previewEdit();
  const intake = await applyPreviewColorIntake(source, { projectRoot: root });
  const byId = new Map(intake.edit.sources.map(entry => [entry.id, entry]));
  assert.equal(byId.get("u").path, "assets/untagged.mp4");
  assert.match(byId.get("u").proxy, /^\.akari\/cache\/media\/untagged\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.equal(byId.get("p").path, "assets/prores.mov");
  assert.match(byId.get("p").proxy, /^\.akari\/cache\/media\/prores\.[0-9a-f]{12}\.color-proxy\.mp4$/u);
  assert.equal(byId.get("t").path, "assets/tagged.mp4");
  assert.equal(byId.get("t").proxy, undefined);
  // HEVC は分岐点どおり元素材のまま frame-engine の codec プローブへ渡す（E1）。
  assert.equal(byId.get("h").path, "assets/hevc.mp4");
  assert.equal(byId.get("h").proxy, undefined);
  assert.equal(intake.results.find(entry => entry.id === "h").reason, "delegated-to-codec-probe");
  assert.equal(source.sources[0].path, "assets/untagged.mp4", "渡された edit を書き換えない");
  assert.equal(intake.warnings.length, 0);

  // 差し替え先はプロジェクト内に実在し、frame-engine の /media/ から読める相対パスである。
  const bytes = await readFile(join(root, byId.get("p").proxy));
  assert.ok(bytes.length > 0);
});
