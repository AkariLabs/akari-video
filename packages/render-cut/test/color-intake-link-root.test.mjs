// B14: プロジェクト root 自体がシンボリックリンクでも、相対パスの .mov / .webm レイヤーを
// resolver が実体へ解決し、alpha 取り込みのキャッシュ検査が誤拒否しないことを固定する。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { prepareAlphaLayers } from "../../media-bin/src/alpha-intake.mjs";
import { createDeclaredMediaResolver } from "../src/render-inputs.mjs";

function commandExists(command) {
  const result = spawnSync(command, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

const hasFfmpeg = commandExists("ffmpeg") && commandExists("ffprobe");

function generateAlphaMov(output) {
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=96x54:rate=12:duration=1",
    "-f", "lavfi", "-i", "nullsrc=size=96x54:rate=12:duration=1,geq=lum='if(gt(Y,2*N),255,0)'",
    "-filter_complex", "[0:v][1:v]alphamerge,format=yuva444p10le",
    "-an", "-c:v", "prores_ks", "-profile:v", "4", "-pix_fmt", "yuva444p10le", output,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

function generateOpaqueMov(output) {
  const result = spawnSync("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=96x54:rate=12:duration=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", output,
  ], { encoding: "utf8", timeout: 60_000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

test("B14: リンク経由 root の相対 .mov レイヤーが resolver を通って除外されない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 240_000,
}, async (t) => {
  const base = await mkdtemp(join(tmpdir(), "akari-render-alpha-link-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const projectRoot = join(base, "project");
  const linkedRoot = join(base, "link");
  await mkdir(join(projectRoot, "footage"), { recursive: true });
  await symlink(projectRoot, linkedRoot, "dir");
  generateAlphaMov(join(projectRoot, "footage", "person.mov"));
  generateOpaqueMov(join(projectRoot, "footage", "opaque.mov"));

  const prepared = await prepareAlphaLayers({ layers: [
    { id: "person", src: "footage/person.mov" },
    { id: "opaque", src: "footage/opaque.mov" },
  ] }, {
    projectRoot: linkedRoot,
    resolveInput: createDeclaredMediaResolver(linkedRoot),
  });

  assert.deepEqual(prepared.warnings, [], JSON.stringify(prepared.warnings));
  assert.equal(prepared.edit.layers.length, 2);
  const byId = new Map(prepared.edit.layers.map(layer => [layer.id, layer]));
  assert.equal(byId.get("person").src, "footage/person.color.mp4");
  assert.equal(byId.get("person").mask, "footage/person.mask.mp4");
  assert.equal(byId.get("opaque").src, "footage/opaque.mov");
  assert.ok((await stat(join(projectRoot, "footage", "person.color.mp4"))).isFile());
});
