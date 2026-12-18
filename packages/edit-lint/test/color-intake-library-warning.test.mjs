// ライブラリ参照の素材にも色の warning を出す（Station 10-c / edit-lint 側）。
//
// `--media` のときだけ ffprobe を呼び、実体を解決できたときだけ出す。解決できないときは
// 既存の参照切れ検査に任せ、色の warning は重ねない。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const cliPath = join(packageRoot, "bin", "edit-lint.mjs");

function commandExists(command) {
  const result = spawnSync(command, ["-version"], { stdio: "ignore" });
  return result.status === 0;
}

const hasMediaTools = commandExists("ffmpeg") && commandExists("ffprobe");

function runFfmpeg(args) {
  const result = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], {
    encoding: "utf8",
    timeout: 120_000,
  });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
}

// 素材ライブラリ root（`<home>/assets`）に S3（タグなし H.264）と S5（ProRes 422）を置き、
// それを `sources[]` から参照する project を作る。
async function makeLibraryProject({ references = true } = {}) {
  const root = await mkdtemp(join(tmpdir(), "edit-lint-color-library-"));
  const projectRoot = join(root, "project");
  const home = join(root, "home");
  const library = join(home, "assets", "video", "intro");
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await mkdir(library, { recursive: true });
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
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
    `${JSON.stringify({ version: 0, references: references ? [{ category: "video", id: "intro" }] : [] })}\n`,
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
      id: "v1",
      lane: "visual",
      items: [
        { id: "cut-1", at: 0, duration: 30, source: { kind: "media", src: "s3", in: 0, out: 1 } },
        { id: "cut-2", at: 30, duration: 30, source: { kind: "media", src: "s5", in: 0, out: 1 } },
      ],
    }],
  };
  await writeFile(join(projectRoot, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`, "utf8");
  return { root, projectRoot, home, edit };
}

function run(projectRoot, env) {
  return spawnSync(
    process.execPath,
    [cliPath, projectRoot, "--json", "--media", "--ffprobe", "ffprobe"],
    { encoding: "utf8", env: { ...env, AKARI_EXPORT_INTERMEDIATE: "auto" } },
  );
}

test("lint: ライブラリ参照のタグなし H.264 / ProRes にも色の warning を出す", {
  skip: !hasMediaTools && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const fixture = await makeLibraryProject();
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const executed = run(fixture.projectRoot, { ...process.env, AKARI_HOME: fixture.home });
  assert.equal(executed.status, 0, executed.stderr || executed.stdout);
  const findings = JSON.parse(executed.stdout).findings;
  const untagged = findings.filter(finding => finding.check === "media.color-untagged");
  assert.equal(untagged.length, 1, JSON.stringify(findings));
  assert.equal(untagged[0].severity, "warning");
  assert.equal(untagged[0].path, "edit.json#sources[0].path");
  assert.match(untagged[0].message, /s3/u);
  const linux = process.platform === "linux";
  const undecodable = findings.filter(finding => finding.check === (linux ? "media.export-intermediate" : "media.browser-undecodable"));
  assert.equal(undecodable.length, 1, JSON.stringify(findings));
  assert.equal(undecodable[0].path, "edit.json#sources[1].path");
  assert.match(undecodable[0].message, /s5/u);
});

test("lint: 解決できないライブラリ参照には色の warning を重ねない", {
  skip: !hasMediaTools && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const fixture = await makeLibraryProject({ references: false });
  t.after(() => rm(fixture.root, { recursive: true, force: true }));
  const executed = run(fixture.projectRoot, { ...process.env, AKARI_HOME: fixture.home });
  const findings = JSON.parse(executed.stdout).findings;
  assert.equal(findings.some(finding => finding.check.startsWith("media.color")), false, JSON.stringify(findings));
  assert.equal(findings.some(finding => finding.check === "media.browser-undecodable"), false);
});
