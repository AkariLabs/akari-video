import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/render-cut.mjs", import.meta.url));

test("render-cut の各出口は確定した出力先に配置し、実行用の置き場を片付ける", {
  skip: process.platform === "win32",
}, async (t) => {
  if (["ffmpeg", "ffprobe"].some((command) => spawnSync(command, ["-version"]).status !== 0)) {
    return t.skip("ffmpeg and ffprobe are required for the mux and verification stages");
  }
  const root = await mkdtemp(join(tmpdir(), "akari-render-output-placement-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const launcher = join(root, "launcher.mjs");
  await writeFile(launcher, `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const get = (flag) => process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined;
const out = get("--out");
const framesRequested = Number(get("--frames"));
const gpu = Boolean(get("--akari-main"));
const codec = get("--codec") ?? "h264";
const failed = gpu && process.env.FIXTURE_GPU_FALLBACK === "1";
if (!failed) {
  const png = codec === "png";
  if (png) mkdirSync(out, { recursive: true });
  const videoArgs = codec === "prores422" ? ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"]
    : png ? ["-threads", "1"] : ["-c:v", "libx264", "-pix_fmt", "yuv420p"];
  const encoded = spawnSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i",
    "testsrc2=size=" + get("--output-width") + "x" + get("--output-height") + ":rate=" + get("--fps"),
    "-frames:v", String(framesRequested), ...videoArgs, png ? join(out, "frame-%05d.png") : out],
    { stdio: "inherit" });
  if (encoded.status !== 0) process.exit(1);
  if (gpu && get("--preview-dir")) {
    const directory = get("--preview-dir");
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, "frame-00001.jpg"), "preview marker");
  }
}
writeFileSync(join(dirname(out), "run.json"), JSON.stringify({
  version: 1, status: failed ? "failed" : "completed", framesRequested,
  framesCompleted: failed ? 0 : framesRequested, gpu: {}, codec,
  ...(failed ? { reasonCode: "caption-measure-unstable", error: "fixture GPU failure" } : {}),
}));
process.exitCode = failed ? 1 : 0;
`, { mode: 0o755 });

  for (const [name, engine, codec, extension, fallback] of [
    ["gpu-mp4", "gpu", "h264", ".mp4", false],
    ["gpu-to-osr-mp4", "auto", "h264", ".mp4", true],
    ["gpu-png", "gpu", "png", "", false],
    ["osr-mov", "osr", "prores422", ".mov", false],
    ["osr-png", "osr", "png", "", false],
  ]) {
    await t.test(name, async () => {
      const project = join(root, name);
      await mkdir(join(project, ".akari"), { recursive: true });
      await mkdir(join(project, "exports", "staging"), { recursive: true });
      await symlink(join(project, "exports", "staging"), join(project, "shortcut"));
      await writeFile(join(project, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');
      await writeFile(join(project, "title.html"), '<div style="position:absolute;inset:0;background:#123456">title</div>\n');
      await writeFile(join(project, "edit.json"), JSON.stringify({
        version: 2, output: { width: 160, height: 90, fps: 10 }, sources: [],
        tracks: [{ id: "visual", lane: "visual", items: [
          { id: "title", at: 0, duration: 10, source: { kind: "html", path: "title.html" } },
        ] }],
      }));

      const filename = "deliverable" + extension;
      const expectedEngine = fallback ? "osr" : engine;
      const requestedOutput = "shortcut/../result/" + filename;
      const output = join(project, "exports", "result", filename);
      const result = spawnSync(process.execPath, [cli, project, "--engine", engine, "--codec", codec,
        "--encoder", "x264", "--no-verify-blank", "--no-settle", "--out", requestedOutput], {
        encoding: "utf8",
        env: {
          ...process.env, AKARI_EXPORT_ALLOW_DESKTOP: "1", AKARI_EXPORT_SKIP_GUI_SESSION_CHECK: "1",
          AKARI_OSR_ELECTRON: launcher, AKARI_FFMPEG_BIN: "ffmpeg", AKARI_FFPROBE_BIN: "ffprobe",
          FIXTURE_GPU_FALLBACK: fallback ? "1" : "0",
        },
      });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      const state = JSON.parse(await readFile(join(project, ".akari", "render.json"), "utf8"));
      assert.equal(state.verify.verdict, "pass");
      assert.equal(state.plan.output, "exports/result/" + filename);
      assert.equal(state.provenance.engine, expectedEngine);
      assert.deepEqual(await readdir(join(project, "exports", "result")), [filename]);
      assert.deepEqual(await readdir(join(project, ".akari", "render-tmp")), []);

      const run = JSON.parse(await readFile(join(project, ".akari", expectedEngine + "-run.json"), "utf8"));
      assert.equal(run.status, "completed");
      assert.equal(run.finalVerify.matched, true);
      if (expectedEngine === "gpu") {
        assert.equal(await readFile(join(project, ".akari/cache/export-preview/frame-00001.jpg"), "utf8"), "preview marker");
      }
      if (fallback) {
        assert.equal(state.provenance.engine_fallback.reason, "caption-measure-unstable");
        const failed = JSON.parse(await readFile(join(project, state.provenance.gpu_failure_run), "utf8"));
        assert.equal(failed.error, "fixture GPU failure");
      }
      if (codec === "png") {
        const names = await readdir(output);
        assert.equal(names.filter((name) => /^frame-\d{5}\.png$/u.test(name)).length, 10);
        assert.ok(names.includes("audio.wav"));
        assert.ok(names.includes(".akari-render-receipt.json"));
      } else {
        assert.ok((await readFile(output)).length > 0);
        const receipt = JSON.parse(await readFile(join(project, state.render_receipt.path), "utf8"));
        assert.equal(receipt.provenance.engine, expectedEngine);
      }
    });
  }

  await t.test("relative output above an aliased project uses the requested root", async () => {
    const project = join(root, "gpu-mp4");
    const work = join(root, "work");
    const alias = join(work, "current");
    await mkdir(work);
    await symlink(project, alias);
    const existing = join(root, "delivery", "movie.mp4");
    await mkdir(join(root, "delivery"));
    await writeFile(existing, "existing movie");
    const expected = join(await realpath(work), "delivery", "movie.mp4");
    const args = [cli, alias, "--engine", "gpu", "--codec", "h264", "--encoder", "x264",
      "--no-verify-blank", "--no-settle", "--out", "../delivery/movie.mp4"];
    const spawnOptions = {
      encoding: "utf8",
      env: {
        ...process.env, AKARI_EXPORT_ALLOW_DESKTOP: "1", AKARI_EXPORT_SKIP_GUI_SESSION_CHECK: "1",
        AKARI_OSR_ELECTRON: launcher, AKARI_FFMPEG_BIN: "ffmpeg", AKARI_FFPROBE_BIN: "ffprobe",
        FIXTURE_GPU_FALLBACK: "0",
      },
    };
    const plan = spawnSync(process.execPath, [...args, "--plan-only"], spawnOptions);
    assert.equal(plan.status, 0, plan.stdout + plan.stderr);
    assert.ok(plan.stdout.includes(`PLAN: ${expected} (`), plan.stdout);
    const result = spawnSync(process.execPath, args, spawnOptions);
    // The video is published before receipt validation, which requires a project-local output.
    assert.equal(result.status, 2, result.stdout + result.stderr);
    assert.match(result.stderr, /render output is not a regular contained project file/u);
    assert.ok((await readFile(expected)).length > 0);
    assert.equal(await readFile(existing, "utf8"), "existing movie");
  });
});
