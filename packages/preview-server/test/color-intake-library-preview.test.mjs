// ライブラリ参照の素材にもプレビューの色の取り込みを通す（Station 10-c / preview-server 側）。
//
// 順序は書き出し（render-cut）と同じ「実体の解決 → 分類 → 派生物 → 差し替え」。
// プレビューは `sources[].path` を変えず `proxy` に派生物を入れる（timeline は原本 path のまま）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

async function sha256File(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

async function listTree(root) {
  const entries = [];
  const walk = async (directory, prefix) => {
    for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
      entries.push(relative);
      if (entry.isDirectory()) await walk(join(directory, entry.name), relative);
    }
  };
  await walk(root, "");
  return entries;
}

async function makeLibraryProject() {
  const root = await mkdtemp(join(tmpdir(), "akari-preview-color-library-"));
  const projectRoot = join(root, "project");
  const home = join(root, "home");
  const library = join(home, "assets", "video", "intro");
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await mkdir(library, { recursive: true });
  // color_range だけ tv で matrix / transfer / primaries が無い H.264（サイドカー対象）。
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-x264-params", "colorprim=bt709",
    join(library, "S3.mp4"),
  ]);
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "prores_ks", "-profile:v", "2", "-pix_fmt", "yuv422p10le",
    "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
    join(library, "S5.mov"),
  ]);
  await writeFile(
    join(projectRoot, ".akari", "asset-references.json"),
    '{"version":0,"references":[{"category":"video","id":"intro"}]}\n',
    "utf8",
  );
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "s3", path: "assets/video/intro/S3.mp4" },
      { id: "s5", path: "assets/video/intro/S5.mov" },
    ],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: ["s3", "s5"].map((id, index) => ({
        id: `cut-${index + 1}`,
        at: index * 30,
        duration: 30,
        source: { kind: "media", src: id, in: 0, out: 1 },
      })),
    }],
  };
  return { root, projectRoot, home, library, edit, env: { ...process.env, AKARI_HOME: home } };
}

test("preview: ライブラリ参照のタグなし H.264 と ProRes を project 側の派生物へ差し替える", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const fixture = await makeLibraryProject();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const before = await listTree(fixture.library);
  const beforeHash = await sha256File(join(fixture.library, "S3.mp4"));

  const intake = await applyPreviewColorIntake(fixture.edit, {
    projectRoot: fixture.projectRoot,
    env: fixture.env,
  });
  assert.equal(intake.warnings.length, 0, JSON.stringify(intake.warnings));
  const byId = new Map(intake.edit.sources.map(entry => [entry.id, entry]));
  // path は宣言のまま（timeline の clips[].src を壊さない）、proxy に project 側の派生物を入れる。
  assert.equal(byId.get("s3").path, "assets/video/intro/S3.mp4");
  assert.match(byId.get("s3").proxy, /^\.akari\/cache\/media\/S3\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.equal(byId.get("s5").path, "assets/video/intro/S5.mov");
  assert.match(byId.get("s5").proxy, /^\.akari\/cache\/media\/S5\.[0-9a-f]{12}\.color-proxy\.mp4$/u);
  assert.equal(fixture.edit.sources[0].proxy, undefined, "渡された edit を書き換えない");

  const byScope = new Map(intake.results.map(result => [result.id, result]));
  assert.equal(byScope.get("s3").scope, "library");
  assert.equal(byScope.get("s3").originalPath, "assets/video/intro/S3.mp4");
  assert.ok((await readFile(join(fixture.projectRoot, byId.get("s5").proxy))).length > 0);
  assert.deepEqual(await listTree(fixture.library), before, "ライブラリ root にファイルを増やさない");
  assert.equal(await sha256File(join(fixture.library, "S3.mp4")), beforeHash);
});

test("preview: プロジェクト外を指す source と外へ出るシンボリックリンクは取り込まない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const root = await mkdtemp(join(tmpdir(), "akari-preview-color-rejected-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectRoot = join(root, "project");
  const outside = join(root, "outside");
  await mkdir(join(projectRoot, "assets"), { recursive: true });
  await mkdir(outside, { recursive: true });
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-x264-params", "colorprim=bt709",
    join(outside, "S3.mp4"),
  ]);
  await symlink(join(outside, "S3.mp4"), join(projectRoot, "assets", "link.mp4"));
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "outside", path: "../outside/S3.mp4" },
      { id: "symlink", path: "assets/link.mp4" },
    ],
    tracks: [{
      id: "visual",
      lane: "visual",
      items: [
        { id: "cut-1", at: 0, duration: 30, source: { kind: "media", src: "outside", in: 0, out: 1 } },
        { id: "cut-2", at: 30, duration: 30, source: { kind: "media", src: "symlink", in: 0, out: 1 } },
      ],
    }],
  };
  const intake = await applyPreviewColorIntake(edit, { projectRoot });
  assert.equal(intake.warnings.length, 2, JSON.stringify(intake.warnings));
  assert.match(intake.warnings[0], /source outside.*拒否/u);
  assert.match(intake.warnings[1], /source symlink.*拒否/u);
  for (const source of intake.edit.sources) {
    assert.equal(source.proxy, undefined);
  }
  assert.equal(intake.edit.sources[0].path, "../outside/S3.mp4");
  assert.equal(intake.edit.sources[1].path, "assets/link.mp4");
  await assert.rejects(stat(join(projectRoot, ".akari", "cache")), { code: "ENOENT" });
});
