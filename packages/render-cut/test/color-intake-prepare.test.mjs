import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { applyColorIntakeToEdit } from "../../media-bin/src/color-intake.mjs";
import {
  applyColorIntakeDeclaredInputs,
  ensureOutputDoesNotReplaceInput,
  prepareRenderColorIntake,
  renderProject,
  writeColorIntakeRuntimeEdit,
} from "../src/render-cut.mjs";
import { enumerateDeclaredRenderInputs } from "../src/render-inputs.mjs";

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
  assert.equal(original.absolute_path.endsWith("assets/untagged.mp4"), true);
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

// E1: 書き出しの経路は分岐点と同じ。非可逆 proxy に sources[].path を差し替えず、
// タグ付き H.264 / HEVC / ProRes は元素材のまま子プロセスへ渡す。
test("render-cut の色の取り込みは proxy を作らない（proxyPolicy=never）", async () => {
  const source = await readFile(new URL("../src/render-cut.mjs", import.meta.url), "utf8");
  const call = source.slice(source.indexOf("applyColorIntakeToEdit(normalizedEdit"));
  assert.match(call.slice(0, 600), /proxyPolicy: "never"/u);
});

test("Linux export fails with an actionable ffmpeg error before launching Electron", {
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
  await assert.rejects(renderProject(root, {
    engine: "osr", force: true, platform: "linux",
    env: { ...process.env, AKARI_EXPORT_INTERMEDIATE: "auto", FFMPEG: join(root, "missing-ffmpeg") },
  }, { log() {}, error() {} }), /prores\.mov.*prores.*libx264/iu);
});

test("Linux prepares single-cut ProRes 4444 and records alpha loss", { skip: !hasFfmpeg }, async t => {
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  edit.sources[0].path = "assets/alpha.mov";
  runFfmpeg([
    "-f", "lavfi", "-i", "color=c=red@0.5:s=160x90:r=10:d=1,format=yuva444p10le",
    "-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le",
    join(root, edit.sources[0].path),
  ]);
  const { readRenderEdit } = await import("../src/internal-render.mjs");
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
  const { readRenderEdit } = await import("../src/internal-render.mjs");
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
  const { prepareAlphaLayers } = await import("../../media-bin/src/alpha-intake.mjs");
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

test("Linux export identifies storage, permission, codec, color and dimension failures", { skip: !hasFfmpeg }, async t => {
  const { root, edit } = await makeProject({ tagged: true });
  t.after(() => rm(root, { recursive: true, force: true }));
  const fakeFfmpeg = join(root, "ffmpeg");
  for (const [detail, hint] of [
    ["No space left on device", /disk space|空き容量/iu],
    ["Permission denied", /write access|書き込み権限/iu],
    ["Unknown encoder 'libx264'", /libx264.*required|required.*libx264|libx264.*必要/iu],
    ['Unable to parse "colorspace" option value', /input color tags|色のタグ/iu],
    ["Invalid dimensions", /input dimensions|素材の寸法/iu],
  ]) {
    await t.test(detail, async () => {
      await writeFile(fakeFfmpeg, `#!/bin/sh
cat >&2 <<'DETAIL'
${detail}
DETAIL
exit 1
`);
      await chmod(fakeFfmpeg, 0o755);
      await assert.rejects(prepareRenderColorIntake(edit, {
        projectRoot: root, platform: "linux",
        env: { AKARI_EXPORT_INTERMEDIATE: "always", FFMPEG: fakeFfmpeg },
      }), error => {
        assert.match(error.message, /tagged\.mp4/u);
        assert.match(error.message, hint);
        return true;
      });
    });
  }
});
