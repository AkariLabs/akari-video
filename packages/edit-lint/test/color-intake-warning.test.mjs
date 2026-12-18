import assert from "node:assert/strict";
import childProcess, { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { lintProject } from "../src/edit-lint.mjs";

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

async function makeProject({ includeProxy = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "edit-lint-color-intake-"));
  await mkdir(join(root, "assets"), { recursive: true });
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
    "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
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
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      { id: "untagged", path: "assets/untagged.mp4" },
      { id: "tagged", path: "assets/tagged.mp4" },
      { id: "prores", path: "assets/prores.mov" },
      ...(includeProxy ? [{ id: "declared", path: "assets/untagged.mp4", proxy: "assets/tagged.mp4" }] : []),
    ],
    tracks: [{
      id: "v1",
      lane: "visual",
      items: [
        { id: "cut-1", at: 0, duration: 30, source: { kind: "media", src: "untagged", in: 0, out: 1 } },
        { id: "cut-2", at: 30, duration: 30, source: { kind: "media", src: "tagged", in: 0, out: 1 } },
        { id: "cut-3", at: 60, duration: 30, source: { kind: "media", src: "prores", in: 0, out: 1 } },
      ],
    }],
  };
  await writeFile(join(root, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`, "utf8");
  return root;
}

function run(project) {
  return spawnSync(process.execPath, [cliPath, project, "--json", "--media", "--ffprobe", "ffprobe"], {
    encoding: "utf8",
    env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "auto" },
  });
}

test("lint: タグなし H.264 は media.color-untagged、ProRes は media.browser-undecodable", {
  skip: !hasMediaTools && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const project = await makeProject();
  t.after(() => rm(project, { recursive: true, force: true }));
  const executed = run(project);
  assert.equal(executed.status, 0, executed.stderr || executed.stdout);
  const findings = JSON.parse(executed.stdout).findings;
  const untagged = findings.filter(finding => finding.check === "media.color-untagged");
  assert.equal(untagged.length, 1);
  assert.equal(untagged[0].severity, "warning");
  assert.equal(untagged[0].path, "edit.json#sources[0].path");
  assert.match(untagged[0].message, /BT\.709/u);
  const linux = process.platform === "linux";
  const undecodable = findings.filter(finding => finding.check === (linux ? "media.export-intermediate" : "media.browser-undecodable"));
  assert.equal(undecodable.length, 1);
  assert.equal(undecodable[0].severity, linux ? "info" : "warning");
  assert.equal(undecodable[0].path, "edit.json#sources[2].path");
  assert.match(undecodable[0].message, linux ? /4:2:0/u : /proxy/u);
  // 既にタグ付きの素材には出さない。
  assert.equal(findings.some(finding => finding.path === "edit.json#sources[1].path"
    && finding.check.startsWith("media.color")), false);
});

test("lint: 既存 proxy を宣言した素材は色の warning を重ねない", {
  skip: !hasMediaTools && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const project = await makeProject({ includeProxy: true });
  t.after(() => rm(project, { recursive: true, force: true }));
  const executed = run(project);
  assert.equal(executed.status, 0, executed.stderr || executed.stdout);
  const findings = JSON.parse(executed.stdout).findings;
  assert.equal(findings.some(finding => finding.path === "edit.json#sources[3].path"
    && finding.check.startsWith("media.color")), false);
  assert.equal(findings.filter(finding => finding.check === "media.color-untagged").length, 1);
});

test("lint: only Linux reports the export intermediate and its pixel format impact", {
  skip: !hasMediaTools && "ffmpeg/ffprobe are required",
}, async t => {
  const project = await makeProject();
  t.after(() => rm(project, { recursive: true, force: true }));
  for (const [platform, mode, media, expected] of [
    ["linux", "auto", false, 1], ["linux", "auto", true, 1],
    ["darwin", "auto", true, 0], ["win32", "auto", true, 0], ["linux", "never", false, 0],
  ]) {
    const result = await lintProject(project, {
      platform, env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: mode },
      media, ffprobeCommand: "ffprobe",
    });
    const findings = result.findings.filter(finding => finding.check === "media.export-intermediate");
    assert.equal(findings.length, expected, `${platform}/${mode}`);
    assert.equal(result.verdict, "pass");
    if (expected) {
      assert.equal(findings[0].path, "edit.json#sources[2].path");
      assert.match(findings[0].message, /prores.*(?:4:2:0|yuv420p)/iu);
      assert.notEqual(findings[0].severity, "error");
    }
  }
});

test("Linux forced export leaves the untagged H.264 sidecar advice to preview", {
  skip: !hasMediaTools && "ffmpeg/ffprobe are required",
}, async t => {
  const project = await makeProject();
  t.after(() => rm(project, { recursive: true, force: true }));
  const result = await lintProject(project, {
    platform: "linux", media: true, ffprobeCommand: "ffprobe",
    env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "always" },
  });
  const findings = result.findings.filter(finding => finding.path === "edit.json#sources[0].path");
  const message = findings.find(finding => finding.check === "media.color-untagged")?.message ?? "";
  assert.match(message, /preview|プレビュー/iu);
  assert.doesNotMatch(message, /render|書き出し/iu);
  assert.ok(findings.some(finding => finding.check === "media.export-intermediate"));
});

test("Linux export advisory skips rejected, missing and invalid paths", async t => {
  const dir = await mkdtemp(join(tmpdir(), "lint-export-paths-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = join(dir, "project");
  await mkdir(join(project, "folder"), { recursive: true });
  const outside = join(dir, "outside.mp4");
  await writeFile(outside, "fixture");
  await symlink(outside, join(project, "linked.mp4"));
  const ffprobeCommand = join(dir, "unavailable-ffprobe");
  const spawn = spawnSync;
  const mediaProbe = t.mock.method(childProcess, "spawnSync", (command, ...args) => {
    assert.notEqual(command, ffprobeCommand, "a rejected path reached ffprobe");
    return spawn(command, ...args);
  });
  syncBuiltinESMExports();
  t.after(() => { mediaProbe.mock.restore(); syncBuiltinESMExports(); });
  let calls = 0;
  for (const path of ["../outside.mp4", outside, "linked.mp4", "folder", "missing.mp4", "bad\0.mp4"]) {
    await t.test(JSON.stringify(path), async () => {
      await writeFile(join(project, "edit.json"), JSON.stringify({
        version: 2, output: { width: 96, height: 64, fps: 10 },
        sources: [{ id: "clip", path }],
        tracks: [{ id: "v", lane: "visual", items: [
          { id: "cut", at: 0, duration: 10, source: { kind: "media", src: "clip", in: 0, out: 1 } },
        ] }],
      }));
      for (const media of [false, true]) {
        const result = await lintProject(project, {
          platform: "linux", media, env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "always" },
          ffprobeCommand,
          exportAdvisorySpawnImpl: () => {
            calls += 1;
            return { status: 0, stdout: '{"streams":[{"codec_type":"video","codec_name":"hevc"}]}' };
          },
        });
        assert.equal(result.findings.some(finding => finding.check === "media.export-intermediate"), false);
        if (path === "bad\0.mp4") {
          assert.ok(result.findings.some(finding => finding.check === "references.files"));
        }
        assert.equal(calls, 0);
      }
    });
  }
});

test("Linux export advisory reports odd source dimensions with a remedy without failing lint", {
  skip: !hasMediaTools && "ffmpeg/ffprobe are required",
}, async t => {
  const root = await makeProject();
  t.after(() => rm(root, { recursive: true, force: true }));
  runFfmpeg([
    "-f", "lavfi", "-i", "testsrc=s=161x91:r=10:d=1", "-c:v", "prores_ks", "-pix_fmt", "yuv444p10le",
    join(root, "assets", "prores.mov"),
  ]);
  for (const media of [false, true]) {
    const result = await lintProject(root, {
      platform: "linux", media, env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "auto" },
    });
    assert.equal(result.verdict, "pass");
    const odd = result.findings.find(finding => finding.check === "media.export-intermediate-odd-dimensions");
    assert.match(odd?.message ?? "", /prores\.mov.*161.*91.*(?:even|偶数)/iu);
    assert.equal(odd.severity, "warning");
  }
});

test("Linux lint uses a bounded advisory probe and keeps the reference verdict when it times out", async t => {
  // Use a command that only the injected spawn can run. The advisory must not run a separate version probe.
  const probeCommand = join(tmpdir(), "injected-ffprobe");
  const previousProbe = process.env.AKARI_FFPROBE_BIN;
  process.env.AKARI_FFPROBE_BIN = probeCommand;
  t.after(() => {
    if (previousProbe === undefined) delete process.env.AKARI_FFPROBE_BIN;
    else process.env.AKARI_FFPROBE_BIN = previousProbe;
  });
  const project = await mkdtemp(join(tmpdir(), "lint-export-probe-"));
  t.after(() => rm(project, { recursive: true, force: true }));
  await writeFile(join(project, "odd.mov"), "fixture");
  await writeFile(join(project, "edit.json"), JSON.stringify({
    version: 2, output: { width: 160, height: 90, fps: 10 },
    sources: [{ id: "clip", path: "odd.mov" }],
    tracks: [{ id: "v", lane: "visual", items: [
      { id: "cut", at: 0, duration: 10, source: { kind: "media", src: "clip", in: 0, out: 1 } },
    ] }],
  }));
  let calls = 0;
  for (const timedOut of [false, true]) {
    const result = await lintProject(project, {
      platform: "linux", env: {},
      exportAdvisorySpawnImpl: (command, args, options) => {
        calls += 1;
        assert.equal(command, process.env.FFPROBE ?? probeCommand);
        assert.equal(options.timeout, 5000);
        assert.equal(options.killSignal, "SIGKILL");
        assert.ok(args.includes("v:0"));
        if (timedOut) return { error: Object.assign(new Error("ffprobe timed out"), { code: "ETIMEDOUT" }) };
        return { status: 0, stdout: JSON.stringify({ streams: [
          { codec_type: "video", codec_name: "prores", pix_fmt: "yuv444p10le", width: 161, height: 91 },
        ] }) };
      },
    });
    const odd = result.findings.find(finding => finding.check === "media.export-intermediate-odd-dimensions");
    assert.equal(result.verdict, "pass");
    if (timedOut) assert.equal(odd, undefined);
    else assert.match(odd?.message ?? "", /odd\.mov.*161.*91.*(?:even|偶数)/iu);
  }
  assert.equal(calls, 2);
});
