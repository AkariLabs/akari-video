import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";

import {
  BAKE_BLOCKING_CONDITIONS,
  buildBakeDerivedEdit,
  buildBakedRuntimeEdit,
  framesForWindow,
  preparePartBake,
  reevaluateAfterBake,
  selectBakeCandidates,
} from "../src/part-bake.mjs";
import { renderProject } from "../src/render-cut.mjs";
import { enumerateBakeRenderInputs } from "../src/render-inputs.mjs";
import { sha256File } from "../src/render-support.mjs";
import { PROGRESS_STAGES } from "../src/progress.mjs";
import { BAKE_DISABLED_REASON, BAKE_OPT_IN_ENV } from "../src/part-bake-select.mjs";

const BAKE_ENV = { [BAKE_OPT_IN_ENV]: "1" };

function entry(id, reason, conditions) {
  return {
    kind: "overlay",
    id,
    classification: "degraded",
    reason,
    conditions: conditions.map((condition) => ({ condition, kind: "dynamic" })),
  };
}

const edit = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [{ id: "src", path: "assets/src.mp4" }],
  tracks: [
    { id: "v", lane: "visual", items: [
      { id: "o1", at: 30, duration: 60, source: { kind: "html", path: "overlays/o1.html" } },
      { id: "o2", at: 90, duration: 30, source: { kind: "html", path: "overlays/o2.html" } },
    ] },
  ],
};

const overlays = [
  { id: "o1", start: 1, duration: 2, z: 3, opacity: 0.5, blend: "screen", html: "<div>one</div>" },
  { id: "o2", start: 3, duration: 1, z: 4, opacity: 1, blend: "normal", html: "<div>two</div>" },
];

test("bake selection accepts backface / media / embedded / script but rejects external URLs", () => {
  const eligibility = { eligible: false, entries: [entry("o1", "css-3d-backface-hidden", ["css-3d-backface-hidden"])] };
  const accepted = selectBakeCandidates({ eligibility, overlays, env: BAKE_ENV });
  assert.equal(accepted.candidates.length, 1);
  assert.deepEqual(accepted.candidates[0].entry.conditions, [{ condition: "css-3d-backface-hidden", kind: "dynamic" }]);

  for (const condition of BAKE_BLOCKING_CONDITIONS) {
    const rejected = selectBakeCandidates({ eligibility: { eligible: false, entries: [entry("o1", "x", [condition])] }, overlays, env: BAKE_ENV });
    assert.deepEqual(rejected.candidates, [], condition);
    assert.match(rejected.reason, /uses/u);
  }

  for (const condition of ["media-element", "embedded-context", "script-runtime", "css-3d-transform"]) {
    const result = selectBakeCandidates({ eligibility: { eligible: false, entries: [entry("o1", condition, [condition])] }, overlays, env: BAKE_ENV });
    assert.equal(result.candidates.length, 1, condition);
  }
});

test("bake selection falls back to OSR when an active output LUT coexists with a bake candidate", () => {
  const eligibility = { eligible: false, entries: [entry("o1", "css-3d-backface-hidden", ["css-3d-backface-hidden"])] };
  const withLook = (look) => ({
    ...edit,
    output: { ...edit.output, look },
  });
  const conflict = selectBakeCandidates({
    edit: withLook({ lut: "film-warm", intensity: 1 }),
    eligibility,
    overlays,
    env: BAKE_ENV,
  });
  assert.deepEqual(conflict.candidates, []);
  assert.equal(conflict.reasonCode, "bake-lut-conflict");
  assert.match(conflict.reason, /bake-lut-conflict/u);
  assert.deepEqual(conflict.excluded.map(({ id, reason }) => ({ id, reason })), [
    { id: "o1", reason: "bake-lut-conflict" },
  ]);
  // intensity 0 は LUT が実際に掛からないので従来どおり焼ける。
  const zero = selectBakeCandidates({
    edit: withLook({ lut: "film-warm", intensity: 0 }),
    eligibility,
    overlays,
    env: BAKE_ENV,
  });
  assert.equal(zero.candidates.length, 1);
  assert.equal(zero.reasonCode ?? null, null);
});

test("bake selection keeps whole OSR when an unsupported or non-overlay entry exists", () => {
  const unsupported = selectBakeCandidates({
    eligibility: { eligible: false, entries: [
      entry("o1", "x", ["css-3d-backface-hidden"]),
      { kind: "caption", id: "c1", classification: "unsupported", reason: "caption-style", conditions: [] },
    ] },
    overlays,
    env: BAKE_ENV,
  });
  assert.deepEqual(unsupported.candidates, []);
  assert.match(unsupported.reason, /caption:c1/u);

  const missing = selectBakeCandidates({ eligibility: { eligible: false, entries: [entry("gone", "x", [])] }, overlays, env: BAKE_ENV });
  assert.deepEqual(missing.candidates, []);
  assert.match(missing.reason, /not in the render edit/u);
});

test("derived bake edit contains only the overlay, keeps the absolute start, and spans the window", () => {
  const frames = framesForWindow(2, 30);
  assert.equal(frames, 60);
  const derived = buildBakeDerivedEdit({ edit, overlay: overlays[0], fps: 30, frames, startFrames: 30 });
  assert.equal(derived.version, 2);
  assert.equal(derived.tracks.length, 1);
  assert.equal(derived.tracks[0].items.length, 1);
  const item = derived.tracks[0].items[0];
  assert.equal(item.id, "o1");
  assert.equal(item.at, 30);
  assert.equal(item.duration, 60);
  assert.equal(item.opacity, undefined);
  assert.equal(item.blend, undefined);
  assert.deepEqual(item.source, { kind: "html", path: "overlays/o1.html" });
  assert.deepEqual(derived.sources, []);
  assert.equal(derived.output.background, undefined);
});

test("runtime edit replaces the overlay with a baked layer at the baked t / duration / z / opacity / blend", () => {
  const bakes = [{
    overlay: overlays[0], overlayId: "o1", src: ".akari/render-tmp/run/bake/o1.mov",
    fps: 30, startFrames: 30, durationFrames: 60, totalFrames: 90,
  }];
  const runtime = buildBakedRuntimeEdit({ edit, bakes });
  // 焼いた mov はタイムライン 0 から（開始 1 秒までは透明）なので、レイヤーも 0 から 3 秒。
  assert.deepEqual(runtime.layers, [{
    id: "bake-o1", kind: "baked", src: ".akari/render-tmp/run/bake/o1.mov",
    t: 0, duration: 3, z: 3, opacity: 0.5, blend: "screen",
  }]);
  // 元 item のトラック・兄弟位置のまま差し替える（E5。末尾のトラックへ移さない）。
  const original = runtime.edit.tracks.find((track) => track.id === "v");
  assert.deepEqual(original.items.map((item) => item.id), ["bake-o1", "o2"]);
  const item = original.items[0];
  assert.equal(item.at, 0);
  assert.equal(item.duration, 90);
  assert.equal(item.opacity, 0.5);
  assert.equal(item.blend, "screen");
  assert.deepEqual(item.source, { kind: "telop", preset: "part-bake", baked: ".akari/render-tmp/run/bake/o1.mov" });
});

test("runtime edit orders multiple baked layers by z and keeps other layers below them", () => {
  const bakes = [
    { overlay: overlays[1], overlayId: "o2", src: "bake/o2.mov", fps: 30, startFrames: 90, durationFrames: 30 },
    { overlay: overlays[0], overlayId: "o1", src: "bake/o1.mov", fps: 30, startFrames: 30, durationFrames: 60 },
  ];
  const runtime = buildBakedRuntimeEdit({ edit, bakes });
  assert.deepEqual(runtime.layers.map((layer) => layer.id), ["bake-o1", "bake-o2"]);
  const track = runtime.edit.tracks.find((entry) => entry.id === "v");
  assert.deepEqual(track.items.map((item) => item.id), ["bake-o1", "bake-o2"]);
  assert.equal(runtime.edit.tracks.length, edit.tracks.length, "トラックを増やさない");
});

// 正規化後の stem が同じになる別 ID（`panel` / `-panel`、`card 1` / `card-1`、
// 半角 `ｶｰﾄﾞ` / `カード`）でも、保存先（MOV・派生 edit）と実行時 edit の item / layer id が
// 衝突しないことを固定する。直す前は 3 組の後勝ちで MOV が上書きされ、両方の layer が
// 後の絵を参照していた（合流前レビュー r6 の P1）。
test("bake paths and runtime layers stay unique for IDs that normalize to the same stem", async (t) => {
  const pairs = [
    ["panel", "-panel"],
    ["card 1", "card-1"],
    ["ｶｰﾄﾞ", "カード"],
  ];
  const ids = pairs.flat();
  const scratch = join(import.meta.dirname, "fixtures", "part-bake", ".akari", `unique-${process.pid}-${Date.now()}`);
  const projectRoot = join(scratch, "project");
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await mkdir(projectRoot, { recursive: true });
  const fps = 30;
  const overlays = ids.map((id, index) => ({
    id,
    start: index * 2,
    duration: 1,
    z: index,
    opacity: 1,
    blend: "normal",
    html: `<div>${index}</div>`,
  }));
  const edit = {
    version: 2,
    output: { width: 320, height: 180, fps },
    sources: [],
    overlays,
    tracks: [{
      id: "v",
      lane: "visual",
      items: ids.map((id, index) => ({
        id,
        at: index * 2 * fps,
        duration: fps,
        source: { kind: "html", path: `overlays/${index}.html` },
      })),
    }],
  };
  const eligibility = {
    eligible: false,
    entries: ids.map((id) => entry(id, "css-3d-backface-hidden", ["css-3d-backface-hidden"])),
  };
  const requests = [];
  const bakeRunner = async (request) => {
    requests.push(request);
    await writeFile(request.out, `mov:${request.bake.overlayId}`);
    return { receipt: { provenance: { launcher_tier: 2 } } };
  };
  const temporaryDirectory = join(projectRoot, ".akari", "render-tmp", "unit");
  const result = await preparePartBake({
    engineRequested: "auto",
    eligibility,
    eligibilityEdit: edit,
    overlays,
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot,
    temporaryDirectory,
    fps,
    bakeCache: "off",
    env: BAKE_ENV,
    launcher: { tier: 2, executable: join(scratch, "electron") },
    bakeRunner,
  });

  assert.equal(result.reason, null);
  assert.equal(result.bakes.length, ids.length);
  // 保存先（MOV・派生 edit）がすべて別。名前は読める stem を残し、元 ID の短い hash が付く。
  assert.equal(new Set(requests.map((request) => request.out)).size, ids.length);
  assert.equal(new Set(requests.map((request) => request.editPath)).size, ids.length);
  assert.equal(new Set(result.bakes.map((bake) => bake.src)).size, ids.length);
  // item / layer の id もすべて別。`bake-<stem>` が同じでも uniqueItemId が一意にする。
  assert.equal(new Set(result.layers.map((layer) => layer.id)).size, ids.length);
  assert.equal(new Set(result.layers.map((layer) => layer.src)).size, ids.length);

  const runtime = JSON.parse(await readFile(result.runtimeEditPath, "utf8"));
  const replaced = runtime.tracks.flatMap((track) => track.items ?? [])
    .filter((item) => item?.source?.kind === "telop" && item.source.preset === "part-bake");
  assert.equal(replaced.length, ids.length);
  for (const bake of result.bakes) {
    assert.match(bake.src, /\/bake\/[^/]+-[0-9a-f]{8}\.mov$/u);
    assert.equal(await readFile(join(projectRoot, bake.src), "utf8"), `mov:${bake.overlayId}`);
    const layer = result.layers.find((candidate) => candidate.src === bake.src);
    assert.ok(layer, `${bake.overlayId} must have its own layer`);
    const item = replaced.find((candidate) => candidate.source.baked === bake.src);
    assert.ok(item, `${bake.overlayId} must reference its own MOV in the runtime edit`);
    assert.equal(item.id, layer.id);
    const request = requests.find((candidate) => candidate.bake.overlayId === bake.overlayId);
    const derived = JSON.parse(await readFile(request.editPath, "utf8"));
    assert.equal(derived.tracks[0].items[0].id, bake.overlayId);
  }
  for (const [left, right] of pairs) {
    const leftBake = result.bakes.find((bake) => bake.overlayId === left);
    const rightBake = result.bakes.find((bake) => bake.overlayId === right);
    assert.notEqual(leftBake.src, rightBake.src, `${left} / ${right} must not share a MOV`);
    const leftLayer = result.layers.find((layer) => layer.src === leftBake.src);
    const rightLayer = result.layers.find((layer) => layer.src === rightBake.src);
    assert.notEqual(leftLayer.id, rightLayer.id, `${left} / ${right} must not share a layer id`);
  }
});

test("bake declared inputs use role bake:<overlayId>", async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), "part-bake-inputs-"));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  await writeFile(join(projectRoot, "o1.mov"), "mov");
  const inputs = enumerateBakeRenderInputs(projectRoot, [{ overlayId: "o1", src: "o1.mov" }]);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].role, "bake:o1");
  assert.equal(inputs[0].path, "o1.mov");
});

test("progress vocabulary carries bake before prepare", () => {
  assert.deepEqual(PROGRESS_STAGES, ["bake", "prepare", "audio-cut", "render", "audio-mix", "verify"]);
});

// Electron を起こす統合 1 本（契約 §2・§14）。planOnly では焼けないので、
// backface 1 枚の小 fixture を --engine auto で最後まで通し、degraded が焼かれて
// GPU で終わること・receipt に bake が残ることを固定する。
// 一時出力は /tmp でなく fixture 側の .akari/ に置き、テスト後に消す。
function electronAvailable() {
  const require = createRequire(import.meta.url);
  try {
    return existsSync(require("electron"));
  } catch {
    return false;
  }
}

const FIXTURE_PROJECT = join(import.meta.dirname, "fixtures", "part-bake", "project");
// CI の SwiftShader 検収（AKARI_GPU_SOFT=1）ではハードウェア H.264 が無い（prefer-hardware が
// unsupported で GPU 経路が止まる）。renderProject は soft オプションを持たず、--codec は
// overlay-only 経路の buildOverlayOnlyGpuArguments が子へ渡さない（製品コードは本票で変えない）。
// そのため soft ではこの GPU 統合 1 本だけを理由つきで skip する。GPU 経路とベイクは
// gpu-export の Electron 3 本と osr-export の part-bake（soft 分岐あり）が担う。
const SOFT = process.env.AKARI_GPU_SOFT === "1";
const electronSkip = electronAvailable() ? false : "Electron is unavailable in this environment";
const skip = SOFT
  ? "SwiftShader にはハードウェア H.264 が無く、renderProject は soft 起動を子へ渡さない（FINDINGS 2026-10-22-gpu-ci-soft）"
  : electronSkip;

test("--engine auto bakes the degraded overlay, then hits the cache on the second run", {
  skip,
  timeout: 300_000,
}, async (t) => {
  const fixtureRoot = join(import.meta.dirname, "fixtures", "part-bake", ".akari");
  const scratch = join(fixtureRoot, `integration-${process.pid}-${Date.now()}`);
  const projectRoot = join(scratch, "project");
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await cp(FIXTURE_PROJECT, projectRoot, { recursive: true });
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await writeFile(join(projectRoot, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');

  const env = { ...process.env };
  delete env.AKARI_FORCE_GPU;
  delete env.AKARI_OSR_ELECTRON;
  delete env.AKARI_EXPORT_ALLOW_DESKTOP;
  env.AKARI_GPU_PART_BAKE = "1";
  env.AKARI_EXPORT_LINUX_DISPLAY = "none";
  const run = (name) => renderProject(projectRoot, {
    engine: "auto",
    out: `.akari/out/${name}.mp4`,
    writeState: false,
    progress: false,
    env,
  }, { log: () => {}, error: () => {} });

  const state = await run("part-bake-1");

  assert.equal(state.provenance.engine, "gpu");
  assert.equal(state.gpu_forced, undefined);
  const bakes = state.provenance.bake;
  assert.equal(Array.isArray(bakes), true);
  assert.equal(bakes.length, 1);
  assert.equal(bakes[0].overlayId, "backface");
  assert.match(bakes[0].src, /\.mov$/u);
  assert.match(bakes[0].sha256, /^[0-9a-f]{64}$/u);
  assert.equal(bakes[0].frames, 30);
  assert.equal(bakes[0].osrLauncherTier, 2);
  assert.ok(bakes[0].ms >= 0);
  assert.equal(bakes[0].cache, "miss");
  assert.match(bakes[0].cacheKey, /^[0-9a-f]{16}$/u);
  assert.ok(bakes[0].conditions.includes("css-3d-backface-hidden"));

  // GPU 側は焼き直した実行時 edit で再評価され、元の degraded は eligibilityBeforeBake に残る。
  const before = state.provenance.gpu?.eligibilityBeforeBake;
  assert.ok(Array.isArray(before));
  assert.ok(before.some((entry) => entry.kind === "overlay" && entry.id === "backface" && entry.classification === "degraded"));
  assert.equal(state.provenance.bake_failures, undefined);

  // receipt の宣言済み入力に role bake:<id> で mov の hash が入る。
  const receipt = JSON.parse(await readFile(join(projectRoot, state.render_receipt.path), "utf8"));
  const bakedInput = receipt.inputs.find((input) => input.role === "bake:backface");
  assert.ok(bakedInput, "receipt inputs must carry bake:backface");
  assert.equal(bakedInput.sha256, bakes[0].sha256);
  const receiptBake = receipt.provenance.bake.find((entry) => entry.overlayId === "backface");
  assert.ok(receiptBake);
  assert.equal(receiptBake.sha256, bakes[0].sha256);
  assert.equal(receiptBake.cache, "miss");
  assert.equal(receiptBake.cacheKey, bakes[0].cacheKey);
  assert.ok(Array.isArray(receipt.provenance.gpu.gpu.eligibility));
  assert.equal(receipt.provenance.gpu.gpu.eligibility.filter((entry) => entry.classification === "degraded").length, 0);
  assert.equal(receipt.provenance.gpu.provenance.engine, "gpu");

  // 2 走目は同じ入力なのでキャッシュに当たり、焼き直さずに同じ mov を使う。
  const second = await run("part-bake-2");
  assert.equal(second.provenance.engine, "gpu");
  const secondBakes = second.provenance.bake;
  assert.equal(secondBakes.length, 1);
  assert.equal(secondBakes[0].overlayId, "backface");
  assert.equal(secondBakes[0].cache, "hit");
  assert.equal(secondBakes[0].cacheKey, bakes[0].cacheKey);
  assert.equal(secondBakes[0].sha256, bakes[0].sha256);
  assert.match(secondBakes[0].src, /^\.akari\/cache\/part-bake\/[0-9a-f]{64}\.mov$/u);
  assert.ok(secondBakes[0].ms < 1_000, `cache lookup took ${secondBakes[0].ms}ms`);

  // ヒットでも入力 hash は従来どおり実体を指す。
  const secondReceipt = JSON.parse(await readFile(join(projectRoot, second.render_receipt.path), "utf8"));
  const secondInput = secondReceipt.inputs.find((input) => input.role === "bake:backface");
  assert.ok(secondInput);
  assert.equal(secondInput.path, secondBakes[0].src);
  assert.equal(secondInput.sha256, bakes[0].sha256);
  assert.equal(secondReceipt.provenance.bake[0].cache, "hit");

  // キャッシュ経由でも最終 mp4 は 1 走目とバイト一致する。
  assert.equal(
    await sha256File(join(projectRoot, ".akari", "out", "part-bake-2.mp4")),
    await sha256File(join(projectRoot, ".akari", "out", "part-bake-1.mp4")),
  );
});

// E5: 下の段の断片を焼いても、上の段の字幕 / 別 HTML / 映像との重なり順（全体 OSR の
// tracks 配列順 → 同一トラック内の兄弟順）が変わらない。
test("runtime edit keeps the whole-OSR stacking order when a lower fragment is baked", () => {
  const stacked = {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [
      { id: "background", lane: "visual", items: [
        { id: "video", at: 0, duration: 120, source: { kind: "media", id: "s1" } },
      ] },
      { id: "lower", lane: "visual", items: [
        { id: "frag", at: 0, duration: 60, source: { kind: "html", path: "overlays/frag.html" } },
        { id: "other-html", at: 30, duration: 30, source: { kind: "html", path: "overlays/other.html" } },
      ] },
      { id: "upper", lane: "visual", items: [
        { id: "caption-1", at: 0, duration: 120, source: { kind: "caption", id: "c1" } },
      ] },
    ],
  };
  const stackOrder = (edit) => {
    const rows = [];
    const visit = (items, trackIndex, prefix = "") => {
      for (const [index, item] of items.entries()) {
        rows.push(`${trackIndex}:${prefix}${index}:${item.id === "bake-frag" ? "frag" : item.id}`);
        const children = Array.isArray(item.children) ? item.children : Array.isArray(item.items) ? item.items : null;
        if (children) visit(children, trackIndex, `${prefix}${index}.`);
      }
    };
    for (const [trackIndex, track] of edit.tracks.entries()) visit(track.items ?? [], trackIndex);
    return rows;
  };
  const before = stackOrder(stacked);
  const runtime = buildBakedRuntimeEdit({
    edit: stacked,
    bakes: [{
      overlay: { id: "frag", z: 1, opacity: 1, blend: "normal" },
      overlayId: "frag", src: "bake/frag.mov", fps: 30, startFrames: 0, durationFrames: 60, totalFrames: 60,
    }],
  });
  assert.deepEqual(stackOrder(runtime.edit), before);
  assert.equal(runtime.edit.tracks.length, stacked.tracks.length);
});

// N1: グループ内の子は焼き対象から外す（司令塔裁定）。焼いて `telop` に置き換えると
// GPU 側の投影（internal-render は子孫の media 以外を落とす）でどちらの配列にも載らず、
// 完成映像から黙って消える。焼かない・置き換えない・layer も足さない、を固定する。
test("runtime edit leaves a degraded fragment inside a v2 group untouched", () => {
  const grouped = {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [
      { id: "group-track", lane: "visual", items: [
        { id: "grp", at: 0, duration: 120, source: { kind: "group" }, items: [
          { id: "frag", at: 0, duration: 60, source: { kind: "html", path: "overlays/frag.html" } },
          { id: "sibling", at: 60, duration: 60, source: { kind: "html", path: "overlays/sibling.html" } },
        ] },
      ] },
    ],
  };
  const runtime = buildBakedRuntimeEdit({
    edit: grouped,
    bakes: [{
      overlay: { id: "frag", z: 0, opacity: 1, blend: "normal" },
      overlayId: "frag", src: "bake/frag.mov", fps: 30, startFrames: 0, durationFrames: 60,
    }],
  });
  const group = runtime.edit.tracks[0].items[0];
  assert.equal(group.id, "grp");
  assert.deepEqual(group.items.map((item) => item.id), ["frag", "sibling"]);
  assert.deepEqual(runtime.layers, [], "焼かなかった子の layer を足さない");
});

test("bake selection excludes items nested in a group or a parts bag", () => {
  const nested = {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [
      { id: "v", lane: "visual", items: [
        { id: "grp", at: 0, duration: 60, source: { kind: "group" }, items: [
          { id: "frag", at: 0, duration: 60, source: { kind: "html", path: "overlays/frag.html" } },
        ] },
        { id: "bag", at: 0, duration: 60, source: { kind: "html", path: "overlays/bag.html" }, items: [
          { id: "bagfrag", at: 0, duration: 30, source: { kind: "html", path: "overlays/bag.html", part: "a" } },
        ] },
      ] },
    ],
  };
  const selection = selectBakeCandidates({
    edit: nested,
    eligibility: { eligible: false, entries: [
      entry("frag", "css-3d-backface-hidden", ["css-3d-backface-hidden"]),
      entry("bagfrag", "media-element", ["media-element"]),
      entry("bag#a", "media-element", ["media-element"]),
    ] },
    overlays: [
      { id: "frag", start: 0, duration: 2, html: "<div>frag</div>" },
      { id: "bagfrag", start: 0, duration: 1, html: "<div>bag</div>" },
      // `data-akari-part` から射影された子は item を持たず、parentId だけを持つ。
      { id: "bag#a", parentId: "bag", start: 0, duration: 1, html: "<div>part</div>" },
    ],
    env: BAKE_ENV,
  });
  assert.deepEqual(selection.candidates, []);
  assert.deepEqual(selection.excluded.map(({ id, reason }) => ({ id, reason })), [
    { id: "frag", reason: "nested-in-group" },
    { id: "bagfrag", reason: "nested-in-parts-bag" },
    { id: "bag#a", reason: "nested-in-parts-bag" },
  ]);
  assert.match(selection.reason, /nested-in-group/u);
});

test("bake selection leaves a fragment that would be covered by an earlier HTML sibling on OSR", () => {
  const siblings = {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [
      { id: "v", lane: "visual", items: [
        { id: "html-a", at: 0, duration: 60, source: { kind: "html", path: "overlays/a.html" } },
        { id: "frag", at: 0, duration: 60, source: { kind: "html", path: "overlays/frag.html" } },
      ] },
    ],
  };
  const earlier = selectBakeCandidates({
    edit: siblings,
    eligibility: { eligible: false, entries: [entry("frag", "css-3d-backface-hidden", ["css-3d-backface-hidden"])] },
    overlays: [
      { id: "html-a", start: 0, duration: 2, html: "<div>a</div>" },
      { id: "frag", start: 0, duration: 2, html: "<div>frag</div>" },
    ],
    env: BAKE_ENV,
  });
  assert.deepEqual(earlier.candidates, []);
  assert.deepEqual(earlier.excluded.map(({ id, reason }) => ({ id, reason })), [
    { id: "frag", reason: "overlay-order" },
  ]);

  // 焼く断片が先（背面）なら、後ろの HTML は焼いた後も前面のまま。焼いてよい。
  const behind = selectBakeCandidates({
    edit: { ...siblings, tracks: [{ id: "v", lane: "visual", items: [
      { id: "frag", at: 0, duration: 60, source: { kind: "html", path: "overlays/frag.html" } },
      { id: "html-a", at: 0, duration: 60, source: { kind: "html", path: "overlays/a.html" } },
    ] }] },
    eligibility: { eligible: false, entries: [entry("frag", "css-3d-backface-hidden", ["css-3d-backface-hidden"])] },
    overlays: [
      { id: "frag", start: 0, duration: 2, html: "<div>frag</div>" },
      { id: "html-a", start: 0, duration: 2, html: "<div>a</div>" },
    ],
    env: BAKE_ENV,
  });
  assert.deepEqual(behind.candidates.map(({ overlay }) => overlay.id), ["frag"]);
  assert.deepEqual(behind.excluded, []);
});

// E9: 焼いた後の再判定にも最初の判定と同じ能力キャッシュを渡す。渡さないと、能力で
// DOM 層に許可される overlay を誤って degraded に戻してしまう。
test("reevaluateAfterBake passes capabilities to the GPU eligibility re-evaluation", () => {
  const backface = `<div style="backface-visibility:hidden;transform:rotateY(20deg);transform-style:preserve-3d">x</div>`;
  const script = `<script>1</script><div>x</div>`;
  const edit = {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    overlays: [
      { id: "baked", start: 0, duration: 1, z: 0, html: script },
      { id: "rem", start: 0, duration: 1, z: 1, html: backface },
    ],
  };
  const without = reevaluateAfterBake({ edit, bakedIds: ["baked"] });
  assert.equal(without.eligible, false);
  assert.equal(without.entries.find((entry) => entry.id === "rem").classification, "degraded");
  const withCapabilities = reevaluateAfterBake({
    edit, bakedIds: ["baked"], capabilities: { backfaceHidden: true },
  });
  assert.equal(withCapabilities.eligible, true);
  const rem = withCapabilities.entries.find((entry) => entry.id === "rem");
  assert.equal(rem.classification, "dom");
  assert.deepEqual(rem.capabilityUsed, ["backfaceHidden"]);
});

// N1: グループの子に置いた焼き対象の断片は焼かず、auto は全体 OSR へ退避する。
// receipt には選別で外した理由（nested-in-group）を残す。
test("--engine auto keeps a group-nested degraded fragment on the whole-OSR path", {
  skip: electronSkip,
  timeout: 300_000,
}, async (t) => {
  const fixtureRoot = join(import.meta.dirname, "fixtures", "part-bake", ".akari");
  const scratch = join(fixtureRoot, `nested-${process.pid}-${Date.now()}`);
  const projectRoot = join(scratch, "project");
  t.after(() => rm(scratch, { recursive: true, force: true }));
  await cp(FIXTURE_PROJECT, projectRoot, { recursive: true });
  await mkdir(join(projectRoot, ".akari"), { recursive: true });
  await writeFile(join(projectRoot, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');
  await writeFile(join(projectRoot, "edit.json"), `${JSON.stringify({
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [{ id: "v", lane: "visual", items: [
      { id: "grp", at: 0, duration: 30, source: { kind: "group" }, items: [
        { id: "frag", at: 0, duration: 30, source: { kind: "html", path: "overlays/backface.html" } },
      ] },
    ] }],
  }, null, 2)}\n`);

  const env = { ...process.env };
  delete env.AKARI_FORCE_GPU;
  delete env.AKARI_OSR_ELECTRON;
  delete env.AKARI_EXPORT_ALLOW_DESKTOP;
  env.AKARI_GPU_PART_BAKE = "1";
  env.AKARI_EXPORT_LINUX_DISPLAY = "none";
  const state = await renderProject(projectRoot, {
    engine: "auto",
    out: ".akari/out/nested.mp4",
    writeState: false,
    progress: false,
    env,
  }, { log: () => {}, error: () => {} });

  assert.equal(state.provenance.engine, "osr");
  assert.equal(state.provenance.bake, undefined);
  assert.deepEqual(state.provenance.bake_skipped, [{ overlayId: "frag", reason: "nested-in-group", parentId: "grp" }]);
});


// K1: 部品ベイクは既定で無効。AKARI_GPU_PART_BAKE=1 のときだけ候補を返す。
test("part bake is disabled by default and enabled only by AKARI_GPU_PART_BAKE=1", () => {
  const eligibility = { eligible: false, entries: [entry("o1", "css-3d-backface-hidden", ["css-3d-backface-hidden"])] };
  const disabled = selectBakeCandidates({ eligibility, overlays, env: {} });
  assert.deepEqual(disabled.candidates, []);
  assert.equal(disabled.reasonCode, BAKE_DISABLED_REASON);
  assert.equal(disabled.reasonCode, "part-bake-disabled");
  assert.match(disabled.reason, /AKARI_GPU_PART_BAKE/u);
  assert.deepEqual(disabled.excluded, [{ id: "o1", kind: "overlay", reason: "part-bake-disabled" }]);

  for (const value of ["0", "true", "yes", ""]) {
    const result = selectBakeCandidates({ eligibility, overlays, env: { [BAKE_OPT_IN_ENV]: value } });
    assert.deepEqual(result.candidates, [], `AKARI_GPU_PART_BAKE=${value}`);
    assert.equal(result.reasonCode, BAKE_DISABLED_REASON);
  }

  const enabled = selectBakeCandidates({ eligibility, overlays, env: { [BAKE_OPT_IN_ENV]: "1" } });
  assert.equal(enabled.candidates.length, 1);
  assert.equal(enabled.reasonCode ?? null, null);
  assert.deepEqual(enabled.excluded, []);

  // 既に eligible な edit はフラグ無しでも「無効」の理由を出さない（ベイク対象が無い）。
  const eligible = selectBakeCandidates({ eligibility: { eligible: true, entries: [] }, overlays, env: {} });
  assert.deepEqual(eligible.candidates, []);
  assert.equal(eligible.reasonCode ?? null, null);
});

test("preparePartBake does not bake anything without AKARI_GPU_PART_BAKE=1", async () => {
  const projectRoot = join(import.meta.dirname, "fixtures", "part-bake", "project");
  let calls = 0;
  const result = await preparePartBake({
    engineRequested: "auto",
    eligibility: { eligible: false, entries: [entry("o1", "css-3d-backface-hidden", ["css-3d-backface-hidden"])] },
    eligibilityEdit: edit,
    overlays,
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot,
    temporaryDirectory: join(projectRoot, ".akari", "render-tmp", "unit"),
    fps: 30,
    env: {},
    launcher: { tier: 2, executable: join(projectRoot, "electron") },
    bakeRunner: async () => { calls += 1; },
  });
  assert.equal(result.attempted, false);
  assert.equal(result.candidates, 0);
  assert.deepEqual(result.bakes, []);
  assert.match(result.reason, /part-bake-disabled/u);
  assert.equal(calls, 0);
});
