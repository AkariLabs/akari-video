import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { copyFile, link, lstat, mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, normalize } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { applyColorIntakeToEdit } from "../../media-bin/src/color-intake.mjs";
import { prepareAlphaLayers } from "../../media-bin/src/alpha-intake.mjs";
import { packagedBinaryPath, vendorBinaryPath } from "../../media-bin/src/binary-manifest.mjs";
import { readRenderEdit } from "../src/internal-render.mjs";
import {
  applyColorIntakeDeclaredInputs,
  ensureOutputDoesNotReplaceInput,
  prepareRenderColorIntake,
  renderProject,
  runCli,
  writeColorIntakeRuntimeEdit,
} from "../src/render-cut.mjs";
import { enumerateDeclaredRenderInputs } from "../src/render-inputs.mjs";
import { generateFrozenCutFixture } from "./fixtures/capture-parity/generate.mjs";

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

async function makeProject({ untagged = false, tagged = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), "akari-render-color-intake-"));
  await mkdir(join(root, "assets"), { recursive: true });
  if (untagged) {
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      // color_range だけ tv で matrix / transfer / primaries が無い H.264（サイドカー対象）。
      "-x264-params", "colorprim=bt709",
      join(root, "assets", "untagged.mp4"),
    ]);
  }
  if (tagged) {
    runFfmpeg([
      "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=1",
      "-an", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
      "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
      "-x264-params", "colorprim=bt709:transfer=bt709:colormatrix=bt709",
      join(root, "assets", "tagged.mp4"),
    ]);
  }
  const edit = {
    version: 2,
    output: { width: 160, height: 90, fps: 30 },
    sources: [
      ...(untagged ? [{ id: "u", path: "assets/untagged.mp4" }] : []),
      ...(tagged ? [{ id: "t", path: "assets/tagged.mp4" }] : []),
    ],
    tracks: [{
      id: "v1",
      lane: "visual",
      items: (untagged ? ["u"] : tagged ? ["t"] : []).map((id, index) => ({
        id: `cut-${index + 1}`,
        at: 0,
        duration: 30,
        source: { kind: "media", src: id, in: 0, out: 1 },
      })),
    }],
  };
  await writeFile(join(root, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`, "utf8");
  return { root, edit };
}

test("prepare: 色の取り込みは sources[].path を差し替え、receipt 用の role を付ける", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const { root, edit } = await makeProject({ untagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const originalText = await readFile(join(root, "edit.json"), "utf8");
  const intake = await applyColorIntakeToEdit(edit, { projectRoot: root });
  const substituted = intake.edit.sources[0].path;
  assert.match(substituted, /^\.akari\/cache\/media\/untagged\.[0-9a-f]{12}\.tagged\.mp4$/u);
  assert.equal(intake.results[0].role, "media-tagged:u");
  assert.equal(intake.results[0].action, "tagged");
  assert.equal(intake.warnings.length, 0);
  // 元の edit.json は書き換えない。
  assert.equal(await readFile(join(root, "edit.json"), "utf8"), originalText);

  // renderProject が渡すのは cut へ射影した互換ビューなので、テストも同じ形にする。
  const inputEdit = {
    ...intake.edit,
    cuts: [{ id: "cut-1", src: "u", in: 0, out: 1 }],
  };
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit: inputEdit });
  assert.deepEqual(declaredInputs.map(input => input.role), ["edit", "source:u"]);
  applyColorIntakeDeclaredInputs(declaredInputs, intake, { projectRoot: root });
  assert.deepEqual(declaredInputs.map(input => input.role), ["edit", "media-tagged:u", "source:u"]);
  const derived = declaredInputs.find(input => input.role === "media-tagged:u");
  const original = declaredInputs.find(input => input.role === "source:u");
  assert.equal(derived.path, substituted);
  assert.equal(original.path, "assets/untagged.mp4");
  assert.equal(original.sha256, undefined, "snapshot 前は hash を持たない");
  assert.equal(basename(original.absolute_path), "untagged.mp4");
});

test("prepare: 既にタグ付きの素材は宣言済み入力も receipt も変えない（byte 不変）", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const intake = await applyColorIntakeToEdit(edit, { projectRoot: root });
  assert.equal(intake.edit.sources[0].path, "assets/tagged.mp4");
  assert.equal(intake.results[0].action, "none");
  assert.equal(intake.results[0].role, null);
  const inputEdit = {
    ...intake.edit,
    cuts: [{ id: "cut-1", src: "t", in: 0, out: 1 }],
  };
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit: inputEdit });
  const before = JSON.stringify(declaredInputs);
  applyColorIntakeDeclaredInputs(declaredInputs, intake, { projectRoot: root });
  assert.equal(JSON.stringify(declaredInputs), before);
});

test("prepare: 実行時 edit は差し替え後のパスを持ち、プロジェクトの edit.json は元のまま", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const { root, edit } = await makeProject({ untagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const originalText = await readFile(join(root, "edit.json"), "utf8");
  const intake = await applyColorIntakeToEdit(edit, { projectRoot: root });
  const runtimeDirectory = join(root, ".akari", "render-tmp", "test-run");
  await mkdir(runtimeDirectory, { recursive: true });
  const runtimePath = await writeColorIntakeRuntimeEdit(intake.edit, runtimeDirectory);
  const runtimeEdit = JSON.parse(await readFile(runtimePath, "utf8"));
  assert.match(runtimeEdit.sources[0].path, /\.tagged\.mp4$/u);
  assert.equal(runtimeEdit.tracks.length, 1);
  assert.equal(await readFile(join(root, "edit.json"), "utf8"), originalText);
  // 元ファイルと派生物は別実体で、元ファイルの sha256 は変わらない。
  const originalBytes = await readFile(join(root, "assets", "untagged.mp4"));
  const derivedBytes = await readFile(join(root, substitutedPath(runtimeEdit)));
  assert.notEqual(originalBytes.length, 0);
  assert.notDeepEqual(originalBytes, derivedBytes);
});

function substitutedPath(edit) {
  return edit.sources[0].path.split("/").join("/");
}

// E4: 色の取り込み後の edit だけを見ると、差し替え前の原本を見落とす。宣言済み入力
// （原本 + 派生物）の両方を出力の衝突検査に入れる。
test("ensureOutputDoesNotReplaceInput: 原本と派生物のどちらも --out にできない", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const { root, edit } = await makeProject({ untagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, "assets", "untagged.mp4");
  const before = await readFile(original);
  const intake = await applyColorIntakeToEdit(edit, { projectRoot: root, proxyPolicy: "never" });
  const declaredInputs = await enumerateDeclaredRenderInputs({
    projectRoot: root,
    edit: { cuts: [{ src: "u" }], sources: edit.sources, overlays: [] },
    editText: JSON.stringify(edit),
  });
  applyColorIntakeDeclaredInputs(declaredInputs, intake, { projectRoot: root });
  // render-cut が衝突検査に渡すのは互換ビュー（cuts / overlays）。sources[].path だけが
  // 派生物へ差し替わり、原本は declaredInputs に残っている状態を再現する。
  const compatibilityEdit = { cuts: [{ src: "u" }], sources: intake.edit.sources, overlays: [] };
  // 原本（差し替え前）を --out に指定しても拒否する。
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, compatibilityEdit, original, declaredInputs),
    /--out must not replace an input file/u,
  );
  // 派生物（サイドカー）も入力なので拒否する。
  const derivative = join(root, intake.edit.sources[0].path);
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, compatibilityEdit, derivative, declaredInputs),
    /--out must not replace an input file/u,
  );
  // 入力でない出力は通る。
  assert.doesNotThrow(() => ensureOutputDoesNotReplaceInput(
    root, compatibilityEdit, join(root, ".akari", "out", "final.mp4"), declaredInputs,
  ));
  assert.deepEqual(await readFile(original), before, "検査は原本を書き換えない");
});

// B8: レイヤーだけで使う素材は source:<id> を作らないため、差し替え前の原本が宣言済み入力から
// 抜け、--out に原本を指定すると上書き・削除できてしまう。投影先が layer でも原本を残す。
test("B8: layer だけで使う H.264 の原本も宣言済み入力に残り、--out に指定すると拒否される", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  timeout: 120_000,
}, async t => {
  const { root, edit } = await makeProject({ untagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const original = join(root, "assets", "untagged.mp4");
  const before = await readFile(original);
  const layerEdit = {
    ...edit,
    tracks: [{
      id: "v1",
      lane: "visual",
      items: [{
        id: "layer-1", at: 0, duration: 30, blend: "screen",
        source: { kind: "media", src: "u", in: 0, out: 1 },
      }],
    }],
  };
  const intake = await applyColorIntakeToEdit(layerEdit, { projectRoot: root, proxyPolicy: "never" });
  assert.equal(intake.results[0].action, "tagged");
  const compatibilityEdit = {
    cuts: [],
    sources: intake.edit.sources,
    overlays: [],
    layers: [{ id: "layer-1", src: intake.edit.sources[0].path }],
    audio: {},
  };
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit: compatibilityEdit });
  applyColorIntakeDeclaredInputs(declaredInputs, intake, { projectRoot: root });
  assert.ok(declaredInputs.some(input => input.role === "source:u" && input.path === "assets/untagged.mp4"),
    JSON.stringify(declaredInputs.map(input => [input.role, input.path])));
  assert.throws(
    () => ensureOutputDoesNotReplaceInput(root, compatibilityEdit, original, declaredInputs),
    /--out must not replace an input file/u,
  );
  assert.deepEqual(await readFile(original), before, "衝突検査は原本を残す");
});

// E3: 部品ベイクと色の取り込みが同時に起きても、GPU へ渡る edit と receipt が一致する。
// bake の土台（派生 edit / baseRuntimeEdit）は差し替え前の normalizedEdit ではなく、
// 取り込み後の renderEdit を使う。行の結線なのでソースで固定する。
test("part bake の土台は色の取り込み後の renderEdit を使う", async () => {
  const source = await readFile(new URL("../src/render-cut.mjs", import.meta.url), "utf8");
  const bakeCall = source.slice(source.indexOf("const backgroundBase = await buildOverlayOnlyRuntimeEdit"));
  assert.match(bakeCall, /normalizedEdit: renderEdit/u);
  assert.match(bakeCall, /baseRuntimeEdit: backgroundBase \?\? renderEdit/u);
  assert.doesNotMatch(bakeCall.slice(0, 1200), /normalizedEdit,\n\s+baseRuntimeEdit: backgroundBase \?\? normalizedEdit/u);
});

// 書き出しではプレビュー用 proxy を作らない。Linux は必要な素材に書き出し用中間ファイルを選ぶ。
test("render-cut の色の取り込みは proxy を作らない（proxyPolicy=never）", async () => {
  const source = await readFile(new URL("../src/render-cut.mjs", import.meta.url), "utf8");
  const call = source.slice(source.indexOf("applyColorIntakeToEdit(normalizedEdit"));
  assert.match(call.slice(0, 600), /proxyPolicy: "never"/u);
});

test("render-cut は prepareAlphaLayers へ宣言済み入力集合を渡して原本の上書きを防ぐ", async () => {
  const source = await readFile(new URL("../src/render-cut.mjs", import.meta.url), "utf8");
  const call = source.slice(source.indexOf("prepareAlphaLayers(edit"));
  assert.match(call.slice(0, 300), /declaredInputs/u);
});

test("Linux export records an actionable ffmpeg error in place of the previous success", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
}, async t => {
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  runFfmpeg([
    "-i", join(root, "assets", "tagged.mp4"), "-c:v", "prores_ks", "-pix_fmt", "yuv422p10le",
    join(root, "assets", "prores.mov"),
  ]);
  edit.sources[0] = { id: "t", path: "assets/prores.mov", proxy: "assets/tagged.mp4" };
  await writeFile(join(root, "edit.json"), JSON.stringify(edit));
  const statePath = join(root, ".akari", "render.json");
  const previous = { version: 1, phase: "verified", provenance: { color_intake: [{ cached: true }] },
    verify: { verdict: "pass" } };
  await mkdir(join(root, ".akari"), { recursive: true });
  await writeFile(statePath, JSON.stringify(previous));
  const options = {
    engine: "osr", force: true, platform: "linux",
    env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "auto", FFMPEG: join(root, "missing-ffmpeg") },
  };
  const io = { log() {}, error() {} };
  const expectedError = /prores\.mov.*prores.*libx264/iu;
  await assert.rejects(renderProject(root, options, io), expectedError);
  const state = JSON.parse(await readFile(statePath, "utf8"));
  assert.equal(state.phase, "error");
  assert.equal(state.verify.verdict, "fail");
  assert.equal(state.verify.findings[0].check, "render.execution");
  assert.match(state.verify.findings[0].message, expectedError);
  assert.equal(state.provenance?.color_intake, undefined);
  const report = await readFile(join(root, ".akari", "reports", "render-report.html"), "utf8");
  assert.match(report, expectedError);

  for (const [destination, makeLink] of [[statePath, symlink],
    [join(root, ".akari", "reports", "render-report.html"), link]]) {
    await t.test(`preserves the input linked from ${basename(destination)}`, async () => {
      const editPath = join(root, "edit.json");
      const editBytes = await readFile(editPath);
      await rm(destination);
      await makeLink(editPath, destination);
      const before = await lstat(destination);
      try {
        await assert.rejects(renderProject(root, options, io), expectedError);
        assert.deepEqual(await readFile(editPath), editBytes);
        assert.equal((await lstat(destination)).ino, before.ino);
      } finally {
        await rm(destination);
        await writeFile(editPath, editBytes);
      }
    });
  }
  await t.test("preserves the original error when the report destination is a directory", async () => {
    const destination = join(root, ".akari", "reports", "render-report.html");
    await mkdir(destination);
    await assert.rejects(renderProject(root, options, io), expectedError);
    assert.ok((await lstat(destination)).isDirectory());
    await rm(destination, { recursive: true });
  });

  // Capture supplies this callback and asks us to leave the last export state intact.
  await writeFile(statePath, JSON.stringify(previous));
  await assert.rejects(renderProject(root, {
    ...options, writeState: false, planOnly: true,
    onCaptureMediaPrepared() { assert.fail("capture should not proceed after intake fails"); },
  }, io), expectedError);
  assert.deepEqual(JSON.parse(await readFile(statePath, "utf8")), previous);
});

for (const variable of ["AKARI_FFMPEG_BIN", "FFMPEG_PATH", "AKARI_FFPROBE_BIN", null]) {
  test(`Linux export records a missing tool from ${variable ?? "PATH and bundled locations"}`, async t => {
    const { root, edit } = await makeProject();
    t.after(() => rm(root, { recursive: true, force: true }));
    edit.sources = [{ id: "input", path: "assets/source.mov" }];
    edit.tracks[0].items = [{
      id: "cut", at: 0, duration: 30, source: { kind: "media", src: "input", in: 0, out: 1 },
    }];
    await writeFile(join(root, "edit.json"), JSON.stringify(edit));
    await writeFile(join(root, "assets", "source.mov"), "intake fails before probing");
    await mkdir(join(root, ".akari"));
    const statePath = join(root, ".akari", "render.json");
    await writeFile(statePath, JSON.stringify({ phase: "verified", verify: { verdict: "pass" } }));

    const env = process.env;
    process.env = { ...env, AKARI_EXPORT_INTERMEDIATE: "auto" };
    t.after(() => { process.env = env; });
    for (const key of ["FFMPEG", "FFMPEG_PATH", "AKARI_FFMPEG_BIN", "AKARI_FFPROBE_BIN"]) delete process.env[key];
    process.env.FFPROBE = process.execPath; // Only the ffprobe lookup case needs to resolve ffprobe.
    if (variable) {
      process.env[variable] = join(root, "missing-binary");
      if (variable === "AKARI_FFPROBE_BIN") delete process.env.FFPROBE;
    } else {
      process.env.PATH = await mkdtemp(join(root, "empty-path-"));
      const bundled = [vendorBinaryPath("ffmpeg"), packagedBinaryPath("ffmpeg")];
      const existsSync = fs.existsSync;
      const mock = t.mock.method(fs, "existsSync", path => !bundled.includes(path) && existsSync(path));
      syncBuiltinESMExports();
      t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });
    }
    const errors = [];
    const expectedError = variable ? new RegExp(`${variable}.*missing-binary`, "u") : /ffmpeg が見つかりませんでした/u;
    const code = await runCli([root, "--engine", "osr", "--force"], { log() {}, error: message => errors.push(message) }, {
      renderProject: (input, options, io) => renderProject(input, { ...options, platform: "linux" }, io),
    });
    assert.equal(code, 2);
    assert.match(errors.join("\n"), expectedError);
    const state = JSON.parse(await readFile(statePath, "utf8"));
    assert.equal(state.phase, "error");
    assert.equal(state.verify.verdict, "fail");
    assert.equal(state.verify.findings[0].check, "render.execution");
    assert.match(state.verify.findings[0].message, expectedError);
    const report = await readFile(join(root, ".akari", "reports", "render-report.html"), "utf8");
    assert.match(report, expectedError);
  });
}

for (const variable of ["FFPROBE", "AKARI_FFPROBE_BIN"]) {
  test(`Linux export replaces previous diagnostics when ffprobe cannot start via ${variable}`, {
    skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  }, async t => {
    const { root } = await makeProject({ tagged: true });
    t.after(() => rm(root, { recursive: true, force: true }));
    const tool = join(root, "unstartable-ffprobe.exe");
    if (variable === "AKARI_FFPROBE_BIN") await writeFile(tool, "not executable", { mode: 0o644 });
    const spawnError = spawnSync(tool, ["-version"]).error;
    assert.ok(spawnError);
    const expectedError = new RegExp(`spawnSync .*unstartable-ffprobe\\.exe ${spawnError.code}`, "u");

    const statePath = join(root, ".akari", "render.json");
    const reportPath = join(root, ".akari", "reports", "render-report.html");
    const previous = JSON.stringify({ phase: "verified", verify: { verdict: "pass" } });
    await mkdir(join(root, ".akari", "reports"), { recursive: true });
    await writeFile(join(root, ".akari", "lint.json"), '{"verdict":"pass"}');
    await writeFile(statePath, previous);
    await writeFile(reportPath, "previous successful report");

    const env = process.env;
    process.env = { ...env, AKARI_EXPORT_INTERMEDIATE: "auto", FFMPEG: "ffmpeg" };
    t.after(() => { process.env = env; });
    delete process.env.FFPROBE;
    delete process.env.AKARI_FFPROBE_BIN;
    process.env[variable] = tool;
    const errors = [];
    const io = { log() {}, error: message => errors.push(message) };
    const deps = { renderProject: (input, options, sink) => renderProject(input, { ...options, platform: "linux" }, sink) };
    const code = await runCli([root], io, deps);
    assert.equal(code, 2);
    assert.match(errors.join("\n"), expectedError);
    const state = JSON.parse(await readFile(statePath, "utf8"));
    assert.equal(state.phase, "error");
    assert.equal(state.verify.verdict, "fail");
    assert.equal(state.verify.findings[0].check, "render.execution");
    assert.match(state.verify.findings[0].message, expectedError);
    assert.match(await readFile(reportPath, "utf8"), expectedError);
  });
}

test("Linux prepares single-cut ProRes 4444 and records alpha loss", { skip: !hasFfmpeg }, async t => {
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  edit.sources[0].path = "assets/alpha.mov";
  runFfmpeg([
    "-f", "lavfi", "-i", "color=c=red@0.5:s=160x90:r=10:d=1,format=yuva444p10le",
    "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le",
    join(root, edit.sources[0].path),
  ]);
  assert.equal(readRenderEdit(edit, join(root, ".akari", "render-tmp")).edit.cuts.length, 1);
  const intake = await prepareRenderColorIntake(edit, {
    projectRoot: root, platform: "linux", env: {},
  });
  const result = intake.results[0];
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.action, "intermediate", result.reason);
  assert.ok(result.conversion.pixelFormatChanges.includes("alpha"));
  const output = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=codec_name,pix_fmt,width,height", "-of", "json", result.outputPath], { encoding: "utf8" });
  assert.equal(output.status, 0, output.stderr);
  assert.deepEqual(JSON.parse(output.stdout).streams[0], {
    codec_name: "h264", width: 160, height: 90, pix_fmt: "yuv420p",
  });
  assert.ok(intake.warnings.some(warning => /alpha|アルファ/iu.test(warning)));
});

test("Linux always keeps overlapping transparent WebM in the alpha layer path", { skip: !hasFfmpeg }, async t => {
  const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
  if (!/\blibvpx-vp9\b/u.test(encoders.stdout ?? "")) return t.skip("ffmpeg has no libvpx-vp9 encoder");
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = "assets/top.webm";
  runFfmpeg([
    "-f", "lavfi", "-i", "color=c=red@0.5:s=160x90:r=10:d=1,format=yuva420p",
    "-c:v", "libvpx-vp9", "-threads", "1", "-pix_fmt", "yuva420p", join(root, path),
  ]);
  const probe = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=pix_fmt:stream_tags=alpha_mode", "-of", "json", join(root, path)], { encoding: "utf8" });
  assert.equal(probe.status, 0, probe.stderr);
  const video = JSON.parse(probe.stdout).streams[0];
  assert.equal(video.pix_fmt, "yuv420p");
  assert.equal(Object.entries(video.tags).find(([name]) => name.toLowerCase() === "alpha_mode")?.[1], "1");

  edit.sources.push({ id: "top", path });
  edit.tracks.push({ id: "v2", lane: "visual", items: [{
    id: "top-layer", at: 0, duration: 30, source: { kind: "media", src: "top", in: 0, out: 1 },
  }] });
  const tmp = join(root, ".akari", "render-tmp");
  assert.ok(readRenderEdit(edit, tmp).edit.layers.some(layer => layer.src === path));
  const options = {
    projectRoot: root, platform: "linux", env: { AKARI_EXPORT_INTERMEDIATE: "always" },
  };
  const intake = await prepareRenderColorIntake(edit, options);
  const result = intake.results.find(entry => entry.id === "top");
  assert.equal(result.ok, true, result.reason);
  assert.equal(result.action, "none");
  assert.equal(intake.edit.sources[1].path, path);
  const projected = readRenderEdit(intake.edit, tmp).edit;
  assert.ok(projected.layers.some(layer => layer.src === path));
  const alpha = await prepareAlphaLayers(projected, { projectRoot: root });
  const mask = alpha.layerResults.find(entry => entry.layer.id === "top-layer");
  assert.equal(mask?.intake?.ok, true, mask?.intake?.reason);
  assert.equal(mask.intake.alpha, true);
  assert.match(mask.layer.mask, /\.mask\.mp4$/u);

  edit.tracks[1].items.push({
    id: "top-cut", at: 30, duration: 30, source: { kind: "media", src: "top", in: 0, out: 1 },
  });
  assert.ok(readRenderEdit(edit, tmp).edit.cuts.some(cut => cut.src === "top"));
  await assert.rejects(prepareRenderColorIntake(edit, options), /top\.webm.*(?:alpha|アルファ)/iu);
});

test("Linux export identifies storage, permission, codec, color and dimension failures", async t => {
  const { root, edit } = await makeProject();
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = "assets/tagged.mp4";
  edit.sources.push({ id: "t", path });
  edit.tracks[0].items.push({
    id: "cut", at: 0, duration: 30, source: { kind: "media", src: "t", in: 0, out: 1 },
  });
  await writeFile(join(root, path), "fixture");
  for (const [detail, hint] of [
    ["No space left on device", /disk space|空き容量/iu],
    ["Permission denied", /write access|書き込み権限/iu],
    ["Unknown encoder 'libx264'", /libx264.*required|required.*libx264|libx264.*必要/iu],
    ['Unable to parse "colorspace" option value', /input color tags|色のタグ/iu],
    ["Invalid dimensions", /input dimensions|素材の寸法/iu],
  ]) {
    await t.test(detail, async () => {
      await assert.rejects(prepareRenderColorIntake(edit, {
        projectRoot: root, platform: "linux",
        env: { AKARI_EXPORT_INTERMEDIATE: "always", FFMPEG: "ffmpeg", FFPROBE: "ffprobe" },
        probeVideo: () => ({ codec_name: "h264", pix_fmt: "yuv420p", width: 160, height: 90, audioStreams: 0 }),
        runFfmpegImpl: () => { throw new Error(detail); },
      }), error => {
        assert.match(error.message, /tagged\.mp4/u);
        assert.match(error.message, hint);
        return true;
      });
    });
  }
});

const quietIo = { log() {}, error() {} };

async function makeAlphaProject(t, suffix, explicitMask = false) {
  const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" });
  if (!/\blibvpx-vp9\b/u.test(encoders.stdout ?? "")) {
    t.skip("ffmpeg has no libvpx-vp9 encoder");
    return null;
  }
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = `assets/${suffix ? `top.${suffix}.mp4` : "base.mp4"}`;
  await rename(join(root, "assets", "tagged.mp4"), join(root, source));
  await utimes(join(root, source), new Date(0), new Date(0));
  const top = explicitMask ? "assets/top.mov" : "assets/top.webm";
  runFfmpeg(explicitMask ? [
    "-f", "lavfi", "-i", "color=c=red@0.5:s=160x90:r=30:d=1,format=yuva444p10le",
    "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", join(root, top),
  ] : [
    "-f", "lavfi", "-i", "color=c=red@0.5:s=160x90:r=30:d=1,format=yuva420p",
    "-c:v", "libvpx-vp9", "-threads", "1", "-pix_fmt", "yuva420p", join(root, top),
  ]);
  edit.sources[0].path = source;
  edit.sources.push({ id: "top", path: top });
  edit.tracks.push({ id: "v2", lane: "visual", items: [{
    id: "top-layer", at: 0, duration: 30, ...(explicitMask ? { mask: "t" } : {}),
    source: { kind: "media", src: "top", in: 0, out: 1 },
  }] });
  await writeFile(join(root, "edit.json"), JSON.stringify(edit));
  return { root, source, edit };
}

const alphaRenderOptions = {
  platform: "linux", engine: "osr", env: { AKARI_EXPORT_INTERMEDIATE: "always" },
};

for (const [extension, encoder, mode, audio, partialColorTags = false] of [
  ["mov", "libx265", "auto", "aac"],
  ["mov", "libx264", "always", "aac"],
  ["webm", "libvpx-vp9", "always", "libopus"],
  ["mov", "libx264", "auto", "aac", true],
]) {
  test(`capture planning keeps the ${encoder} ${extension} above a frozen cut in ${mode}`, {
    skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  }, async t => {
    const encoders = spawnSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8" }).stdout ?? "";
    if (![encoder, audio].every(name => encoders.includes(` ${name} `))) {
      return t.skip(`ffmpeg needs ${encoder} and ${audio}`);
    }
    const root = await mkdtemp(join(tmpdir(), "akari-render-frozen-cut-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const edit = await generateFrozenCutFixture(root, { extension, encoder, audio, partialColorTags });
    const tmp = join(root, ".akari", "render-tmp");
    const projection = ({ cuts, layers }) => [cuts.map(cut => cut.id), layers.map(layer => layer.id)];
    const original = readRenderEdit(edit, tmp).edit;
    assert.deepEqual(projection(original), [["base-cut"], ["top-layer"]]);
    const env = { AKARI_EXPORT_INTERMEDIATE: mode };
    const options = { platform: "linux", env, engine: "osr", planOnly: true, force: true, writeState: false };
    // Plain plan-only skips media preparation, as capture did before it shared export intermediates.
    const planOnly = await renderProject(root, options, quietIo);
    assert.equal(planOnly.plan.predicted_duration_seconds, 2);
    let prepared;
    const captureOptions = {
      ...options,
      onCaptureMediaPrepared: value => { prepared = value; },
    };
    const capture = await renderProject(root, captureOptions, quietIo);
    assert.deepEqual(projection(prepared.edit), projection(original));
    const runtimeText = await readFile(prepared.editPath, "utf8");
    // Electron reads the serialized edit and projects it again.
    assert.deepEqual(projection(readRenderEdit(runtimeText, tmp).edit), projection(original));
    if (partialColorTags) {
      const originalEditPath = join(root, "edit.json");
      assert.equal(prepared.editPath, originalEditPath);
      assert.deepEqual(capture.plan, planOnly.plan);
      assert.equal(fs.existsSync(join(root, ".akari", "cache", "media")), false);

      // Normal export preparation still generates a tagged sidecar. Capture also ignores cached ones.
      const exportIntake = await prepareRenderColorIntake(edit, { projectRoot: root, platform: "linux", env });
      assert.match(exportIntake.edit.sources[1].path, /\.tagged\.mp4$/u);
      const captureWithCache = await renderProject(root, captureOptions, quietIo);
      assert.equal(prepared.editPath, originalEditPath);
      assert.deepEqual(captureWithCache.plan, planOnly.plan);
      return;
    }
    const { src } = prepared.edit.layers[0];
    assert.match(src, /\.export-intermediate\.mov$/u);
    const probe = spawnSync("ffprobe", [
      "-v", "error", "-show_entries", "format_tags=major_brand:stream=codec_name", "-of", "json", join(root, src),
    ], { encoding: "utf8" });
    assert.equal(probe.status, 0, probe.stderr);
    const { format, streams } = JSON.parse(probe.stdout);
    assert.equal(format.tags.major_brand, "qt  ");
    assert.deepEqual(streams.map(stream => stream.codec_name), ["h264", extension === "webm" ? "alac" : "aac"]);
    const restoreOriginalPaths = arg => prepared.edit.sources.reduce((value, source, index) =>
      value.replaceAll(normalize(source.path), normalize(edit.sources[index].path)), arg);
    const capturePlan = JSON.parse(JSON.stringify(capture.plan, (_key, value) =>
      typeof value === "string" ? restoreOriginalPaths(value) : value));
    assert.deepEqual(capturePlan, planOnly.plan);
  });
}

test("export preparation keeps an opaque MOV layer and its declared mask on every platform", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
}, async t => {
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const src = "assets/top.mov";
  const mask = "assets/top.mask.mp4";
  runFfmpeg(["-i", join(root, edit.sources[0].path), "-c", "copy", join(root, src)]);
  await copyFile(join(root, edit.sources[0].path), join(root, mask));
  edit.sources.push({ id: "top", path: src }, { id: "mask", path: mask });
  edit.tracks.push({ id: "v2", lane: "visual", items: [{
    id: "top-layer", at: 0, duration: 30, mask: "mask",
    source: { kind: "media", src: "top", in: 0, out: 1 },
  }] });
  await writeFile(join(root, "edit.json"), JSON.stringify(edit));
  const originalEdit = readRenderEdit(edit, join(root, ".akari", "render-tmp")).edit;
  const declaredInputs = await enumerateDeclaredRenderInputs({ projectRoot: root, edit: originalEdit });
  const originalMask = await readFile(join(root, mask));
  const options = {
    projectRoot: root, env: {}, originalEdit, declaredInputs, outputPath: join(root, "export.mp4"),
  };
  for (const platform of ["linux", "darwin", "win32"]) {
    await t.test(platform, async () => {
      const intake = await prepareRenderColorIntake(edit, { ...options, platform });
      assert.deepEqual(intake.edit.sources, edit.sources);
      assert.ok(intake.results.every(result => result.action === "none"), JSON.stringify(intake.results));
      const alpha = await prepareAlphaLayers(originalEdit, { projectRoot: root });
      assert.deepEqual(alpha.warnings, []);
      assert.equal(alpha.layerResults.find(result => result.layer.id === "top-layer").intake.alpha, false);
      const layer = alpha.edit.layers.find(value => value.id === "top-layer");
      assert.deepEqual([normalize(layer.src), normalize(layer.mask)], [normalize(src), normalize(mask)]);
      assert.deepEqual(await readFile(join(root, mask)), originalMask);
      assert.deepEqual((await readdir(join(root, "assets"))).sort(), ["tagged.mp4", "top.mask.mp4", "top.mov"]);
    });
  }
});

for (const [suffix, explicitMask] of [["color", false], ["mask", false], ["mask", true]]) {
  test(`render preserves the original beside the alpha layer (${explicitMask ? "explicit mask" : suffix})`, {
    skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
  }, async t => {
    const project = await makeAlphaProject(t, suffix, explicitMask);
    if (!project) return;
    const { root, source, edit } = project;
    await mkdir(join(root, ".akari"));
    await writeFile(join(root, ".akari", "lint.json"), '{"verdict":"pass"}');
    const digest = async () => createHash("sha256").update(await readFile(join(root, source))).digest("hex");
    const original = await digest();
    if (explicitMask) {
      const originalEdit = readRenderEdit(edit, join(root, ".akari", "render-tmp")).edit;
      await assert.rejects(prepareRenderColorIntake(edit, {
        ...alphaRenderOptions, projectRoot: root, originalEdit, outputPath: join(root, "assets", "top.color.mp4"),
      }), /--out must not replace an input file/u);
      assert.deepEqual((await readdir(join(root, "assets"))).sort(), ["top.mask.mp4", "top.mov"]);
    }
    const cli = fileURLToPath(new URL("../bin/render-cut.mjs", import.meta.url));
    const launcher = new URL("./fixtures/linux-export-electron.mjs", import.meta.url).href;
    const calls = join(root, "renderer-calls.jsonl");
    const result = spawnSync(process.execPath, ["--import", launcher, cli, root, "--engine", "osr",
      "--no-verify-blank", "--no-settle", "--out", "exports/final.mp4"], {
      encoding: "utf8",
      env: {
        ...process.env, AKARI_EXPORT_INTERMEDIATE: "always", AKARI_OSR_ELECTRON: process.execPath,
        AKARI_EXPORT_ALLOW_DESKTOP: "1", AKARI_EXPORT_SKIP_GUI_SESSION_CHECK: "1",
        ELECTRON_OVERRIDE_DIST_PATH: root, AKARI_TEST_ELECTRON_CALLS: calls, FFMPEG: "ffmpeg", FFPROBE: "ffprobe",
      },
      timeout: 30_000,
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.ok((await readFile(calls)).length > 0);
    const state = JSON.parse(await readFile(join(root, ".akari", "render.json"), "utf8"));
    assert.equal(state.verify.verdict, "pass");
    assert.ok((await readFile(join(root, "exports", "final.mp4"))).length > 0);
    assert.equal(await digest(), original);
    const assets = await readdir(join(root, "assets"));
    const cache = await readdir(join(root, ".akari", "cache", "media")).catch(error => {
      if (error.code !== "ENOENT") throw error;
      return [];
    });
    if (explicitMask) {
      assert.ok(assets.includes("top.color.mp4"));
      assert.ok(!cache.some(name => name.endsWith(".mask.mp4")));
    } else {
      assert.ok(cache.some(name => name.endsWith(`.${suffix}.mp4`)));
    }
  });
}

test("render performs no intake writes before lint passes", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
}, async t => {
  const project = await makeAlphaProject(t);
  if (!project) return;
  const { root } = project;
  await assert.rejects(renderProject(root, alphaRenderOptions, quietIo), /lint\.json.*not PASS/u);
  assert.deepEqual((await readdir(join(root, "assets"))).sort(), ["base.mp4", "top.webm"]);
  assert.deepEqual((await readdir(root)).sort(), ["assets", "edit.json"]);
});

test("layer-only and mask-only intermediates have explicit input roles and provenance", {
  skip: !hasFfmpeg && "ffmpeg/ffprobe are required",
}, async t => {
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const id of ["layer", "mask"]) {
    const path = `assets/${id}.mov`;
    runFfmpeg([
      "-f", "lavfi", "-i", `color=c=${id === "layer" ? "red" : "white"}:s=160x90:r=30:d=1`,
      "-c:v", "prores_ks", "-pix_fmt", "yuv422p10le", join(root, path),
    ]);
    edit.sources.push({ id, path });
  }
  edit.tracks.push({ id: "v2", lane: "visual", items: [{
    id: "top", at: 0, duration: 30, mask: "mask",
    source: { kind: "media", src: "layer", in: 0, out: 1 },
  }] });
  await writeFile(join(root, "edit.json"), JSON.stringify(edit));
  let prepared;
  const state = await renderProject(root, {
    ...alphaRenderOptions, env: {}, planOnly: true, force: true, writeState: false,
    onCaptureMediaPrepared: value => { prepared = value; },
  }, quietIo);
  const layer = prepared.edit.layers.find(value => value.id === "top");
  for (const [id, path] of [["layer", layer.src], ["mask", layer.mask]]) {
    const role = `media-intermediate:${id}`;
    const input = prepared.declaredInputs.find(value => value.role === role);
    assert.equal(input?.path, normalize(path));
    assert.ok(prepared.declaredInputs.some(value => value.role === `source:${id}` && value.path === join("assets", `${id}.mov`)));
    assert.ok(state.inputs[input.path]?.sha256);
    assert.ok(state.provenance.color_intake.some(value => value.role === role && value.path === input.path));
    assert.throws(() => ensureOutputDoesNotReplaceInput(root, prepared.edit, input.absolute_path,
      prepared.declaredInputs), /--out must not replace an input file/u);
  }
});
