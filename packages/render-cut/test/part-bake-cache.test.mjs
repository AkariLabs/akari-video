import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import test from "node:test";

import { preparePartBake } from "../src/part-bake.mjs";
import {
  BAKE_CACHE_DEFAULT_MAX_BYTES,
  BAKE_CACHE_DIRECTORY,
  BAKE_CACHE_VERSION,
  bakeCacheDirectory,
  bakeCacheKey,
  bakeCachePaths,
  collectBakeReferenceHashes,
  parseBakeCacheMaxBytes,
  pruneBakeCache,
  readBakeCache,
  resolveBakeCacheMaxBytes,
  shortBakeCacheKey,
  writeBakeCache,
} from "../src/part-bake-cache.mjs";
import { sha256File } from "../src/render-support.mjs";

// /tmp は使わない（契約 §3）。テスト用の一時 project は fixture 側の .akari/ に作り、
// 各テストの終了時に消す。
const SCRATCH_ROOT = join(import.meta.dirname, "fixtures", "part-bake-cache", ".akari");

const EDIT = {
  version: 2,
  output: { width: 320, height: 180, fps: 30 },
  sources: [],
  tracks: [{
    id: "v",
    lane: "visual",
    items: [{ id: "o1", at: 0, duration: 30, source: { kind: "html", path: "overlays/o1.html" } }],
  }],
  overlays: [{ id: "o1", start: 0, duration: 1, z: 1, opacity: 1, blend: "normal", html: "overlays/o1.html" }],
};

const OVERLAY = {
  id: "o1",
  start: 0,
  duration: 1,
  z: 1,
  opacity: 1,
  blend: "normal",
  html: '<div style="position:absolute;inset:0"><img src="../assets/pic.png"></div>',
};

async function scratchProject(t, { html = OVERLAY.html } = {}) {
  await mkdir(SCRATCH_ROOT, { recursive: true });
  const root = await mkdtemp(join(SCRATCH_ROOT, "unit-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "overlays"), { recursive: true });
  await mkdir(join(root, "assets"), { recursive: true });
  await mkdir(join(root, "electron"), { recursive: true });
  await writeFile(join(root, "overlays", "o1.html"), html);
  await writeFile(join(root, "assets", "pic.png"), "pic-one");
  await writeFile(join(root, "electron", "Electron"), "");
  await writeFile(join(root, "electron", "version"), "39.8.7\n");
  return root;
}

function derivedFor(overlay = OVERLAY) {
  return prepareDerived(overlay);
}

// buildBakeDerivedEdit は part-bake.mjs が re-export していないので、キーの入力としては
// 同じ形のオブジェクトを渡す（内容が変わればキーが変わることを見る）。
function prepareDerived(overlay) {
  const item = {
    id: "o1",
    at: Math.round(overlay.start * 30),
    duration: Math.max(1, Math.trunc(overlay.duration * 30)),
    source: { kind: "html", path: "overlays/o1.html" },
  };
  return {
    version: 2,
    output: { width: 320, height: 180, fps: 30 },
    sources: [],
    tracks: [{ id: "bake-o1", lane: "visual", items: [item] }],
  };
}

function keyInputs(root, overrides = {}) {
  return {
    projectRoot: root,
    overlayId: "o1",
    html: OVERLAY.html,
    htmlPath: "overlays/o1.html",
    derived: derivedFor(),
    electronExecutable: join(root, "electron", "Electron"),
    totalFrames: 30,
    startFrames: 0,
    durationFrames: 30,
    fps: 30,
    width: 320,
    height: 180,
    ...overrides,
  };
}

test("bake cache key is stable and versioned", async (t) => {
  const root = await scratchProject(t);
  const first = await bakeCacheKey(keyInputs(root));
  const second = await bakeCacheKey(keyInputs(root));
  // 3: ランタイム宣言（glass の backdrop・3D の model / terrain など）の参照もキーに含める版。
  // 版が変わると 2 以前で焼いた mov は自動的にミスになる。
  assert.equal(BAKE_CACHE_VERSION, 3);
  assert.match(first.key, /^[0-9a-f]{64}$/u);
  assert.equal(first.key, second.key);
  assert.equal(shortBakeCacheKey(first.key), first.key.slice(0, 16));
  assert.deepEqual(first.references, [{ path: "assets/pic.png", sha256: await sha256File(join(root, "assets", "pic.png")), bytes: 7 }]);
});

test("bake cache key changes when any hashed input changes", async (t) => {
  const root = await scratchProject(t);
  const base = (await bakeCacheKey(keyInputs(root))).key;
  const variants = [
    { html: '<div style="position:absolute;inset:0"><img src="../assets/pic.png"><b>x</b></div>' },
    { derived: { ...derivedFor(), output: { width: 320, height: 180, fps: 31 } } },
    { electronVersion: "39.8.8" },
    { totalFrames: 31 },
    { startFrames: 1 },
    { durationFrames: 29 },
    { fps: 60 },
    { width: 640 },
    { height: 360 },
  ];
  for (const variant of variants) {
    const key = (await bakeCacheKey(keyInputs(root, variant))).key;
    assert.notEqual(key, base, JSON.stringify(variant));
  }
  // 参照ファイルの中身を変えるとキーが変わる。
  await writeFile(join(root, "assets", "pic.png"), "pic-two");
  assert.notEqual((await bakeCacheKey(keyInputs(root))).key, base);
});

test("opacity and blend are layer concerns and do not change the key", async (t) => {
  const root = await scratchProject(t);
  const normal = await bakeCacheKey(keyInputs(root, { derived: derivedFor({ ...OVERLAY, opacity: 1, blend: "normal" }) }));
  const screen = await bakeCacheKey(keyInputs(root, { derived: derivedFor({ ...OVERLAY, opacity: 0.5, blend: "screen" }) }));
  assert.equal(screen.key, normal.key);
});

test("glass backdrop replacement changes the bake cache key and missing runtime assets fail closed", async (t) => {
  const root = await scratchProject(t);
  const backdrop = join(root, "overlays", "bg.png");
  await writeFile(backdrop, "bg-one");
  const glass = (name) => `<div data-akari-glass><script type="application/json" data-akari-glass-scene>${JSON.stringify({ backdrop: name })}</script></div>`;
  const inputs = keyInputs(root, { html: glass("bg.png") });
  const first = await bakeCacheKey(inputs);
  assert.ok(first, "resolvable glass backdrop should produce a key");
  assert.deepEqual(first.references.map((entry) => entry.path), ["overlays/bg.png"]);
  assert.equal(first.references[0].sha256, await sha256File(backdrop));
  await writeFile(backdrop, "bg-two");
  const replaced = await bakeCacheKey(inputs);
  assert.ok(replaced);
  assert.notEqual(replaced.key, first.key, "same filename with new bytes must change the key");
  assert.equal(replaced.references[0].sha256, await sha256File(backdrop));
  assert.equal(await bakeCacheKey(keyInputs(root, { html: glass("missing.png") })), null);
  assert.equal(await bakeCacheKey(keyInputs(root, { html: glass("https://example.invalid/a.png") })), null);
});

test("3D model and terrain runtime references are hashed into the bake cache key", async (t) => {
  const root = await scratchProject(t);
  const model = join(root, "overlays", "model.glb");
  await writeFile(model, "model-one");
  const three = (descriptor) => `<div><canvas></canvas><script type="application/json" data-akari-3d-scene>${JSON.stringify(descriptor)}</script></div>`;
  const descriptor = { model: "model.glb", terrain: { heightmap: "height.png" } };
  await writeFile(join(root, "overlays", "height.png"), "height-one");
  const inputs = keyInputs(root, { html: three(descriptor) });
  const first = await bakeCacheKey(inputs);
  assert.ok(first);
  assert.deepEqual(first.references.map((entry) => entry.path), ["overlays/height.png", "overlays/model.glb"]);
  await writeFile(model, "model-two");
  const second = await bakeCacheKey(inputs);
  assert.notEqual(second.key, first.key);
  await writeFile(join(root, "overlays", "height.png"), "height-two");
  const third = await bakeCacheKey(inputs);
  assert.notEqual(third.key, second.key);
  assert.equal(await bakeCacheKey(keyInputs(root, { html: three({ model: "missing.glb" }) })), null);
});

test("bake cache key is unavailable when a referenced file cannot be resolved", async (t) => {
  const root = await scratchProject(t);
  const missing = await bakeCacheKey(keyInputs(root, {
    html: '<div><img src="../assets/missing.png"></div>',
  }));
  assert.equal(missing, null);
  // 相対参照なのに断片パスが無い → 解決できない。
  assert.equal(await bakeCacheKey(keyInputs(root, { htmlPath: null })), null);

  // project root の外を指す既存ファイルも解決できない（fail-safe）。
  await writeFile(join(SCRATCH_ROOT, "outside.png"), "outside");
  t.after(() => rm(join(SCRATCH_ROOT, "outside.png"), { force: true }));
  const outside = await bakeCacheKey(keyInputs(root, {
    html: '<div><img src="../../outside.png"></div>',
  }));
  assert.equal(outside, null);
});

test("embedded data: / /media/ / script / link references are enumerated without touching the network", async (t) => {
  const root = await scratchProject(t);
  await writeFile(join(root, "assets", "clip.mp4"), "clip");
  await writeFile(join(root, "assets", "style.css"), "body{}");
  await writeFile(join(root, "assets", "logic.js"), "console.log(1)");
  const html = [
    '<div>',
    '<img src="data:image/png;base64,AAAA">',
    '<video src="/media/assets/clip.mp4"></video>',
    '<link href="../assets/style.css" rel="stylesheet">',
    '<script src="../assets/logic.js" type="text/javascript"></script>',
    '<img src="https://example.invalid/a.png">',
    '</div>',
  ].join("");
  const references = await collectBakeReferenceHashes({ projectRoot: root, html, htmlPath: "overlays/o1.html" });
  assert.deepEqual(references.map((entry) => entry.path), ["assets/clip.mp4", "assets/logic.js", "assets/style.css"]);
});

test("cache hit requires a matching sidecar sha and frame count", async (t) => {
  const root = await scratchProject(t);
  const key = (await bakeCacheKey(keyInputs(root))).key;
  await mkdir(join(root, "bake"), { recursive: true });
  const source = join(root, "bake", "o1.mov");
  await writeFile(source, "mov-bytes");
  const written = await writeBakeCache({ projectRoot: root, key, overlayId: "o1", sourcePath: source, frames: 30, electron: "39.8.7" });
  assert.equal(written.sha256, await sha256File(source));

  const hit = await readBakeCache({ projectRoot: root, key, totalFrames: 30 });
  assert.ok(hit, "freshly written cache must hit");
  assert.equal(hit.key, key);
  assert.equal(hit.sha256, written.sha256);
  assert.equal(hit.relativeMov, `${BAKE_CACHE_DIRECTORY.replaceAll("\\", "/")}/${key}.mov`);
  assert.equal(hit.frames, 30);

  assert.equal(await readBakeCache({ projectRoot: root, key, totalFrames: 31 }), null, "frame mismatch");
  // 2 回目のヒットは lastUsedAt だけが進む（それ以外の観測値は同じ）。
  const again = await readBakeCache({ projectRoot: root, key, totalFrames: 30 });
  assert.deepEqual({ ...again, lastUsedAt: null }, { ...hit, lastUsedAt: null });
  assert.ok(Date.parse(again.lastUsedAt) >= Date.parse(hit.lastUsedAt));

  const paths = bakeCachePaths(root, key);
  assert.equal(await readFile(paths.sidecarPath, "utf8").then((text) => JSON.parse(text).version), 1);
  const entries = await readdir(paths.directory);
  assert.deepEqual(entries.filter((name) => name.endsWith(".tmp")), [], "atomic write leaves no tmp");
});

test("broken cache is a miss and is rebaked", async (t) => {
  const root = await scratchProject(t);
  const key = (await bakeCacheKey(keyInputs(root))).key;
  await mkdir(join(root, "bake"), { recursive: true });
  const source = join(root, "bake", "o1.mov");
  await writeFile(source, "mov-bytes");
  await writeBakeCache({ projectRoot: root, key, overlayId: "o1", sourcePath: source, frames: 30, electron: "39.8.7" });
  const paths = bakeCachePaths(root, key);

  await writeFile(paths.movPath, "corrupted");
  assert.equal(await readBakeCache({ projectRoot: root, key, totalFrames: 30 }), null, "sha mismatch");

  await writeFile(paths.movPath, "mov-bytes");
  await writeFile(paths.sidecarPath, `${JSON.stringify({ version: 1, key, overlayId: "o1", sha256: "0".repeat(64), bytes: 9, frames: 30, electron: "39.8.7", createdAt: new Date().toISOString() })}\n`);
  assert.equal(await readBakeCache({ projectRoot: root, key, totalFrames: 30 }), null, "sidecar sha mismatch");

  await rm(paths.movPath);
  assert.equal(await readBakeCache({ projectRoot: root, key, totalFrames: 30 }), null, "missing mov");
});

function degradedEligibility() {
  return {
    eligible: false,
    entries: [{
      kind: "overlay",
      id: "o1",
      classification: "degraded",
      reason: "css-3d-backface-hidden",
      conditions: [{ condition: "css-3d-backface-hidden", kind: "dynamic" }],
    }],
  };
}

async function prepareContext(t, { html = OVERLAY.html } = {}) {
  const root = await scratchProject(t, { html });
  const edit = structuredClone(EDIT);
  const overlay = { ...OVERLAY, html };
  const temporaryDirectory = join(root, ".akari", "render-tmp", "unit");
  return { root, edit, overlay, temporaryDirectory };
}

test("preparePartBake saves on a miss, then hits without calling the bake runner", async (t) => {
  const { root, edit, overlay, temporaryDirectory } = await prepareContext(t);
  let calls = 0;
  const bakeRunner = async ({ out }) => {
    calls += 1;
    await writeFile(out, `fake-mov-${calls}`);
    return { receipt: { provenance: { launcher_tier: 2 } } };
  };
  const resolveLauncher = async () => ({ tier: 2, executable: join(root, "electron", "Electron") });
  const common = {
    engineRequested: "auto",
    eligibility: degradedEligibility(),
    eligibilityEdit: edit,
    overlays: [overlay],
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot: root,
    temporaryDirectory,
    fps: 30,
    env: { AKARI_GPU_PART_BAKE: "1" },
    resolveLauncher,
    bakeRunner,
  };

  const first = await preparePartBake(common);
  assert.equal(first.reason, null);
  assert.equal(first.bakes.length, 1);
  assert.equal(first.bakes[0].cache, "miss");
  assert.match(first.bakes[0].cacheKey, /^[0-9a-f]{16}$/u);
  assert.match(first.bakes[0].src, /\.akari\/render-tmp\/unit\/bake\/o1-[0-9a-f]{8}\.mov$/u);
  assert.equal(calls, 1);
  assert.equal((await readdir(join(root, ".akari", "cache", "part-bake"))).length, 2);

  const second = await preparePartBake(common);
  assert.equal(second.reason, null);
  assert.equal(second.bakes.length, 1);
  assert.equal(second.bakes[0].cache, "hit");
  assert.equal(second.bakes[0].cacheKey, first.bakes[0].cacheKey);
  assert.match(second.bakes[0].src, /^\.akari\/cache\/part-bake\/[0-9a-f]{64}\.mov$/u);
  assert.equal(second.bakes[0].sha256, first.bakes[0].sha256);
  assert.equal(calls, 1, "a hit must not invoke the bake runner");
  assert.ok(second.bakes[0].ms >= 0);

  // 壊れた mov（sha 不一致）は使わず、焼き直して sidecar を更新する。
  const cacheDirectory = join(root, ".akari", "cache", "part-bake");
  const movName = (await readdir(cacheDirectory)).find((name) => name.endsWith(".mov"));
  await writeFile(join(cacheDirectory, movName), "broken-mov");
  const rebaked = await preparePartBake(common);
  assert.equal(rebaked.bakes[0].cache, "miss", "a sha-mismatched cache must be rebaked");
  assert.equal(calls, 2);
  assert.notEqual(rebaked.bakes[0].sha256, second.bakes[0].sha256);
  const recovered = await preparePartBake(common);
  assert.equal(recovered.bakes[0].cache, "hit");
  assert.equal(calls, 2, "the rebaked cache must hit again");

  const before = (await readdir(cacheDirectory)).length;
  const off = await preparePartBake({ ...common, bakeCache: "off" });
  assert.equal(off.bakes[0].cache, "off");
  assert.equal(calls, 3, "--bake-cache off must rebake");
  assert.equal((await readdir(cacheDirectory)).length, before, "off must not write");
});

test("preparePartBake does not save a cache entry when a reference cannot be resolved", async (t) => {
  const { root, edit, overlay, temporaryDirectory } = await prepareContext(t, {
    html: '<div><img src="../assets/missing.png"></div>',
  });
  let calls = 0;
  const result = await preparePartBake({
    engineRequested: "auto",
    eligibility: degradedEligibility(),
    eligibilityEdit: edit,
    overlays: [overlay],
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot: root,
    temporaryDirectory,
    fps: 30,
    env: { AKARI_GPU_PART_BAKE: "1" },
    resolveLauncher: async () => ({ tier: 2, executable: join(root, "electron", "Electron") }),
    bakeRunner: async ({ out }) => {
      calls += 1;
      await writeFile(out, "fake-mov");
      return { receipt: { provenance: { launcher_tier: 2 } } };
    },
  });
  assert.equal(result.reason, null);
  assert.equal(result.bakes[0].cache, "miss");
  assert.equal(result.bakes[0].cacheKey, null);
  assert.equal(calls, 1);
  await assert.rejects(stat(join(root, ".akari", "cache", "part-bake")), /ENOENT/u);
});

// ---- 容量上限と LRU（Station 5-e） ----

const KEY_A = "a".repeat(64);
const KEY_B = "b".repeat(64);
const KEY_C = "c".repeat(64);

function sidecarFor(key, { createdAt, lastUsedAt } = {}) {
  return {
    version: 1,
    key,
    overlayId: key.slice(0, 2),
    sha256: "0".repeat(64),
    bytes: 100,
    frames: 30,
    electron: "39.8.7",
    createdAt,
    ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
  };
}

async function seedEntry(root, key, {
  createdAt = new Date().toISOString(),
  lastUsedAt = undefined,
  movBytes = 100,
  color = false,
  mask = false,
  sidecar = true,
  sidecarText = null,
} = {}) {
  const paths = bakeCachePaths(root, key);
  await mkdir(paths.directory, { recursive: true });
  if (movBytes > 0) await writeFile(paths.movPath, "m".repeat(movBytes));
  if (color) await writeFile(join(paths.directory, `${key}.color.mp4`), "c".repeat(25));
  if (mask) await writeFile(join(paths.directory, `${key}.mask.mp4`), "k".repeat(15));
  if (sidecar) {
    const text = sidecarText ?? JSON.stringify(sidecarFor(key, { createdAt, lastUsedAt }));
    await writeFile(paths.sidecarPath, `${text}\n`);
  }
  return paths;
}

async function cacheFileNames(root) {
  return (await readdir(bakeCacheDirectory(root))).sort();
}

test("parseBakeCacheMaxBytes accepts binary suffixes, plain bytes, and 0", () => {
  assert.equal(parseBakeCacheMaxBytes("2G"), 2 * 1024 ** 3);
  assert.equal(parseBakeCacheMaxBytes("512M"), 512 * 1024 ** 2);
  assert.equal(parseBakeCacheMaxBytes("1GiB"), 1024 ** 3);
  assert.equal(parseBakeCacheMaxBytes("1048576"), 1048576);
  assert.equal(parseBakeCacheMaxBytes("0"), 0);
  assert.equal(BAKE_CACHE_DEFAULT_MAX_BYTES, 2 * 1024 ** 3);
  for (const value of ["", "-1", "2X", "many", "1.2.3G"]) {
    assert.throws(() => parseBakeCacheMaxBytes(value), /--bake-cache-max must be a non-negative size/u);
  }
});

test("resolveBakeCacheMaxBytes prefers CLI over env over the 2 GiB default", () => {
  assert.equal(resolveBakeCacheMaxBytes({ option: undefined, env: {} }), BAKE_CACHE_DEFAULT_MAX_BYTES);
  assert.equal(resolveBakeCacheMaxBytes({ option: undefined, env: { AKARI_BAKE_CACHE_MAX_BYTES: "512M" } }), 512 * 1024 ** 2);
  assert.equal(resolveBakeCacheMaxBytes({ option: 0, env: { AKARI_BAKE_CACHE_MAX_BYTES: "512M" } }), 0);
  // 不正な env は既定へ落とす（起動を止めない）。
  assert.equal(resolveBakeCacheMaxBytes({ option: undefined, env: { AKARI_BAKE_CACHE_MAX_BYTES: "lots" } }), BAKE_CACHE_DEFAULT_MAX_BYTES);
});

test("pruneBakeCache removes oldest entries until under the limit", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z" });
  await seedEntry(root, KEY_B, { createdAt: "2026-01-02T00:00:00.000Z" });
  await seedEntry(root, KEY_C, { createdAt: "2026-01-03T00:00:00.000Z" });
  const before = (await cacheFileNames(root)).length;
  assert.equal(before, 6);

  const total = (await Promise.all([KEY_A, KEY_B, KEY_C].map(async (key) => {
    const paths = bakeCachePaths(root, key);
    return (await stat(paths.movPath)).size + (await stat(paths.sidecarPath)).size;
  }))).reduce((sum, bytes) => sum + bytes, 0);
  const result = await pruneBakeCache({ projectRoot: root, maxBytes: total - 1, keep: new Set() });
  assert.equal(result.removed.length, 1, "only enough entries are removed to fit");
  assert.equal(result.removed[0].key, KEY_A, "the oldest createdAt goes first");
  assert.equal(result.removed[0].lastUsedAt, "2026-01-01T00:00:00.000Z");
  assert.ok(result.removed[0].bytes > 0);
  assert.ok(result.after <= total - 1);
  assert.ok(result.after < result.before);
  assert.equal(await stat(bakeCachePaths(root, KEY_A).movPath).catch(() => null), null);
  assert.ok(await stat(bakeCachePaths(root, KEY_B).movPath));
  assert.ok(await stat(bakeCachePaths(root, KEY_C).movPath));
});

test("pruneBakeCache never removes a key in keep, even when it is the oldest", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z" });
  await seedEntry(root, KEY_B, { createdAt: "2026-01-02T00:00:00.000Z" });
  const before = (await cacheFileNames(root)).length;
  const result = await pruneBakeCache({ projectRoot: root, maxBytes: 1, keep: new Set([KEY_A]) });
  assert.equal(result.removed.length, 1);
  assert.equal(result.removed[0].key, KEY_B);
  assert.ok(await stat(bakeCachePaths(root, KEY_A).movPath), "the kept (oldest) entry stays");
  assert.equal(await stat(bakeCachePaths(root, KEY_B).movPath).catch(() => null), null);
  assert.equal((await cacheFileNames(root)).length, before - 2);
});

test("pruneBakeCache leaves orphan movs and broken sidecars untouched (only ledger-listed canonical keys are removable)", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-03T00:00:00.000Z" }); // 正常・最新
  await seedEntry(root, KEY_B, { createdAt: "2026-01-02T00:00:00.000Z", sidecarText: "{not json" }); // 壊れた json
  await seedEntry(root, KEY_C, { createdAt: "2026-01-01T00:00:00.000Z", sidecar: false }); // 孤児 mov
  const validBytes = (await stat(bakeCachePaths(root, KEY_A).movPath)).size
    + (await stat(bakeCachePaths(root, KEY_A).sidecarPath)).size;
  const result = await pruneBakeCache({ projectRoot: root, maxBytes: validBytes, keep: new Set([KEY_A]) });
  assert.deepEqual(result.removed, []);
  // 台帳に載らない孤児 mov・壊れた sidecar は削除対象にしない。
  assert.ok(await stat(bakeCachePaths(root, KEY_A).movPath));
  assert.ok(await stat(bakeCachePaths(root, KEY_B).sidecarPath));
  assert.ok(await stat(bakeCachePaths(root, KEY_B).movPath));
  assert.ok(await stat(bakeCachePaths(root, KEY_C).movPath));
});

test("pruneBakeCache removes only canonical SHA-256 key files recorded in the ledger", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z", movBytes: 100 });
  const directory = bakeCacheDirectory(root);
  await writeFile(join(directory, "notes.mov"), "n".repeat(200));
  await writeFile(join(directory, "1234.mov"), "x".repeat(200));
  await writeFile(join(directory, "config.json"), "{not a cache key");
  // 正規キー形式でも台帳に載らない孤児・壊れた台帳は残す。
  await seedEntry(root, KEY_B, { createdAt: "2026-01-02T00:00:00.000Z", sidecar: false });
  await seedEntry(root, KEY_C, { createdAt: "2026-01-02T00:00:00.000Z", sidecarText: "{not json" });

  const result = await pruneBakeCache({ projectRoot: root, maxBytes: 1, keep: new Set() });
  assert.deepEqual(result.removed.map((entry) => entry.key), [KEY_A]);
  assert.equal(await stat(bakeCachePaths(root, KEY_A).movPath).catch(() => null), null);
  assert.equal(await stat(bakeCachePaths(root, KEY_A).sidecarPath).catch(() => null), null);
  for (const name of ["notes.mov", "1234.mov", "config.json"]) {
    assert.ok(await stat(join(directory, name)), `${name} must stay`);
  }
  assert.ok(await stat(bakeCachePaths(root, KEY_B).movPath));
  assert.ok(await stat(bakeCachePaths(root, KEY_C).sidecarPath));
  assert.ok(await stat(bakeCachePaths(root, KEY_C).movPath));
});

test("a cache directory symlink pointing outside the project disables read, write, and prune", async (t) => {
  const root = await scratchProject(t);
  const outside = await mkdtemp(join(SCRATCH_ROOT, "outside-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const outsidePaths = await seedEntry(outside, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z" });
  await mkdir(join(root, ".akari", "cache"), { recursive: true });
  await symlink(outsidePaths.directory, bakeCacheDirectory(root), "dir");

  const pruned = await pruneBakeCache({ projectRoot: root, maxBytes: 1, keep: new Set() });
  assert.deepEqual(pruned.removed, []);
  assert.match(pruned.warning ?? "", /disabled|outside|symlink/u);
  assert.ok(await stat(outsidePaths.movPath), "existing MOV in the link target must survive");
  assert.ok(await stat(outsidePaths.sidecarPath), "existing JSON in the link target must survive");
  assert.equal(await readBakeCache({ projectRoot: root, key: KEY_A, totalFrames: 30 }), null);

  const source = join(root, "bake", "source.mov");
  await mkdir(join(root, "bake"), { recursive: true });
  await writeFile(source, "new-mov");
  assert.equal(await writeBakeCache({
    projectRoot: root, key: KEY_B, overlayId: "o1", sourcePath: source,
    frames: 30, electron: "39.8.7",
  }), null);
  const outsideB = bakeCachePaths(outside, KEY_B);
  assert.equal(await stat(outsideB.movPath).catch(() => null), null);
  assert.equal(await stat(outsideB.sidecarPath).catch(() => null), null);
});

test("a symlinked ancestor of the cache directory (.akari) pointing outside also disables the cache", async (t) => {
  const root = await scratchProject(t);
  const outside = await mkdtemp(join(SCRATCH_ROOT, "outside-akari-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const outsidePaths = await seedEntry(outside, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z" });
  await symlink(join(outside, ".akari"), join(root, ".akari"), "dir");

  const pruned = await pruneBakeCache({ projectRoot: root, maxBytes: 1, keep: new Set() });
  assert.deepEqual(pruned.removed, []);
  assert.match(pruned.warning ?? "", /disabled|outside|symlink/u);
  assert.ok(await stat(outsidePaths.movPath));
  assert.ok(await stat(outsidePaths.sidecarPath));
  assert.equal(await readBakeCache({ projectRoot: root, key: KEY_A, totalFrames: 30 }), null);
});

test("preparePartBake warns and continues without touching a symlinked cache directory outside the project", async (t) => {
  const { root, edit, overlay, temporaryDirectory } = await prepareContext(t);
  const outside = await mkdtemp(join(SCRATCH_ROOT, "outside-prepare-"));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const outsidePaths = await seedEntry(outside, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z" });
  await mkdir(join(root, ".akari", "cache"), { recursive: true });
  await symlink(outsidePaths.directory, bakeCacheDirectory(root), "dir");

  const result = await preparePartBake({
    engineRequested: "auto",
    eligibility: degradedEligibility(),
    eligibilityEdit: edit,
    overlays: [overlay],
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot: root,
    temporaryDirectory,
    fps: 30,
    bakeCacheMaxBytes: 1,
    env: { AKARI_GPU_PART_BAKE: "1" },
    resolveLauncher: async () => ({ tier: 2, executable: join(root, "electron", "Electron") }),
    bakeRunner: async ({ out }) => {
      await writeFile(out, "fake-mov-for-symlink-cache");
      return { receipt: { provenance: { launcher_tier: 2 } } };
    },
  });
  assert.equal(result.reason, null);
  assert.equal(result.bakes.length, 1);
  assert.equal(result.bakes[0].cache, "off");
  assert.ok(result.cacheWarnings.some((warning) => /bake cache disabled/u.test(warning)), JSON.stringify(result.cacheWarnings));
  assert.ok(await stat(outsidePaths.movPath), "existing MOV in the link target must survive");
  assert.ok(await stat(outsidePaths.sidecarPath), "existing JSON in the link target must survive");
});

test("pruneBakeCache removes color and mask mp4 of the same key together", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z", color: true, mask: true });
  const paths = bakeCachePaths(root, KEY_A);
  const result = await pruneBakeCache({ projectRoot: root, maxBytes: 1, keep: new Set() });
  assert.equal(result.removed.length, 1);
  for (const path of [paths.movPath, paths.sidecarPath, join(paths.directory, `${KEY_A}.color.mp4`), join(paths.directory, `${KEY_A}.mask.mp4`)]) {
    assert.equal(await stat(path).catch(() => null), null, `${path} must be removed`);
  }
  assert.equal(result.after, 0);
});

test("pruneBakeCache with maxBytes 0 is unlimited and removes nothing", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z" });
  await seedEntry(root, KEY_B, { createdAt: "2026-01-02T00:00:00.000Z" });
  const names = await cacheFileNames(root);
  const result = await pruneBakeCache({ projectRoot: root, maxBytes: 0 });
  assert.deepEqual(result.removed, []);
  assert.equal(result.before, result.after);
  assert.deepEqual(await cacheFileNames(root), names);
});

test("a hit advances lastUsedAt and a v1 sidecar without it still hits", async (t) => {
  const root = await scratchProject(t);
  const key = (await bakeCacheKey(keyInputs(root))).key;
  const source = join(root, "bake", "o1.mov");
  await mkdir(join(root, "bake"), { recursive: true });
  await writeFile(source, "mov-bytes");
  await writeBakeCache({ projectRoot: root, key, overlayId: "o1", sourcePath: source, frames: 30, electron: "39.8.7" });
  const paths = bakeCachePaths(root, key);
  const written = JSON.parse(await readFile(paths.sidecarPath, "utf8"));
  assert.equal(written.version, 1, "the sidecar version stays 1");
  assert.equal(written.lastUsedAt, written.createdAt, "a fresh write sets lastUsedAt = createdAt");

  // v1（lastUsedAt 無し）へ戻しても読める。
  const { lastUsedAt: _ignored, ...v1 } = written;
  v1.createdAt = "2026-01-01T00:00:00.000Z";
  await writeFile(paths.sidecarPath, `${JSON.stringify(v1)}\n`);
  const hit = await readBakeCache({ projectRoot: root, key, totalFrames: 30 });
  assert.ok(hit, "a sidecar without lastUsedAt still hits");
  assert.ok(Date.parse(hit.lastUsedAt) > Date.parse(v1.createdAt), "the hit moves lastUsedAt forward");
  const updated = JSON.parse(await readFile(paths.sidecarPath, "utf8"));
  assert.equal(updated.lastUsedAt, hit.lastUsedAt);
  assert.equal(updated.createdAt, v1.createdAt, "createdAt is preserved");
  assert.deepEqual((await readdir(paths.directory)).filter((name) => name.endsWith(".tmp")), []);
});

test("pruneBakeCache falls back to createdAt for entries that predate lastUsedAt", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z" });
  await seedEntry(root, KEY_B, { createdAt: "2026-01-02T00:00:00.000Z" });
  const result = await pruneBakeCache({ projectRoot: root, maxBytes: 1, keep: new Set([KEY_B]) });
  assert.deepEqual(result.removed.map((entry) => entry.key), [KEY_A]);
});

test("preparePartBake prunes stale entries after the bake stage and keeps this run's keys", async (t) => {
  const { root, edit, overlay, temporaryDirectory } = await prepareContext(t);
  // 前回の別キー（同じ overlay の古い入力）を 1 件仕込む。
  const stale = "e".repeat(64);
  await seedEntry(root, stale, { createdAt: "2026-01-01T00:00:00.000Z" });
  let calls = 0;
  const result = await preparePartBake({
    engineRequested: "auto",
    eligibility: degradedEligibility(),
    eligibilityEdit: edit,
    overlays: [overlay],
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot: root,
    temporaryDirectory,
    fps: 30,
    // 1 バイト上限: 古い stale は消え、今回焼いた key は残る（上限より大きくても消さない）。
    bakeCacheMaxBytes: 1,
    env: { AKARI_GPU_PART_BAKE: "1" },
    resolveLauncher: async () => ({ tier: 2, executable: join(root, "electron", "Electron") }),
    bakeRunner: async ({ out }) => {
      calls += 1;
      await writeFile(out, "fake-mov-for-prune");
      return { receipt: { provenance: { launcher_tier: 2 } } };
    },
  });
  assert.equal(result.reason, null);
  assert.equal(calls, 1);
  assert.ok(result.bakeCache, "the prune result is reported for the receipt");
  assert.equal(result.bakeCache.maxBytes, 1);
  assert.equal(result.bakeCache.removed, 1);
  assert.ok(result.bakeCache.before > result.bakeCache.after);
  const names = await readdir(bakeCacheDirectory(root));
  assert.equal(names.some((name) => name.startsWith(stale)), false, "the stale entry is removed");
  const currentKey = result.bakes[0].cacheKey; // receipt の短縮キー（先頭 16 桁）
  assert.equal(names.some((name) => name.startsWith(currentKey)), true, "this run's key survives");
  assert.deepEqual(result.cacheWarnings, []);
});

test("preparePartBake does not prune with --bake-cache off", async (t) => {
  const { root, edit, overlay, temporaryDirectory } = await prepareContext(t);
  const stale = "f".repeat(64);
  await seedEntry(root, stale, { createdAt: "2026-01-01T00:00:00.000Z" });
  const result = await preparePartBake({
    engineRequested: "auto",
    eligibility: degradedEligibility(),
    eligibilityEdit: edit,
    overlays: [overlay],
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot: root,
    temporaryDirectory,
    fps: 30,
    bakeCache: "off",
    bakeCacheMaxBytes: 1,
    env: { AKARI_GPU_PART_BAKE: "1" },
    resolveLauncher: async () => ({ tier: 2, executable: join(root, "electron", "Electron") }),
    bakeRunner: async ({ out }) => {
      await writeFile(out, "fake-mov-off");
      return { receipt: { provenance: { launcher_tier: 2 } } };
    },
  });
  assert.equal(result.reason, null);
  assert.equal(result.bakeCache, null, "off must not report a prune");
  assert.ok(await stat(join(bakeCacheDirectory(root), `${stale}.mov`)));
});

test("preparePartBake takes the cap from AKARI_BAKE_CACHE_MAX_BYTES when the flag is absent", async (t) => {
  const { root, edit, overlay, temporaryDirectory } = await prepareContext(t);
  const stale = "1".repeat(64);
  await seedEntry(root, stale, { createdAt: "2026-01-01T00:00:00.000Z" });
  const result = await preparePartBake({
    engineRequested: "auto",
    eligibility: degradedEligibility(),
    eligibilityEdit: edit,
    overlays: [overlay],
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot: root,
    temporaryDirectory,
    fps: 30,
    env: { AKARI_GPU_PART_BAKE: "1", AKARI_BAKE_CACHE_MAX_BYTES: "1" },
    resolveLauncher: async () => ({ tier: 2, executable: join(root, "electron", "Electron") }),
    bakeRunner: async ({ out }) => {
      await writeFile(out, "fake-mov-env");
      return { receipt: { provenance: { launcher_tier: 2 } } };
    },
  });
  assert.equal(result.reason, null);
  assert.equal(result.bakeCache.maxBytes, 1);
  assert.equal(result.bakeCache.removed, 1);
});

test("preparePartBake returns bakes on every early exit so callers can read .length", async (t) => {
  const { root, edit, overlay, temporaryDirectory } = await prepareContext(t);
  const common = {
    engineRequested: "auto",
    eligibility: degradedEligibility(),
    eligibilityEdit: edit,
    overlays: [overlay],
    parsedEdit: edit,
    normalizedEdit: edit,
    projectRoot: root,
    temporaryDirectory,
    fps: 30,
    env: { AKARI_GPU_PART_BAKE: "1" },
    resolveLauncher: async () => ({ tier: 2, executable: join(root, "electron", "Electron") }),
    bakeRunner: async ({ out }) => {
      await writeFile(out, "fake-mov");
      return { receipt: { provenance: { launcher_tier: 2 } } };
    },
  };

  // ① engine が osr / gpu-auto 以外（bake しない）。
  const skipped = await preparePartBake({ ...common, engineRequested: "osr" });
  assert.equal(skipped.attempted, false);
  assert.deepEqual(skipped.bakes, []);
  // render-cut.mjs は `bakeResult.bakes.length` と `bakeResult.failures.length` を無条件に読む
  // （undefined だと本来のエラーが TypeError に化ける）。
  assert.equal(skipped.bakes.length, 0);
  assert.deepEqual(skipped.failures, []);

  // ② 候補が無い。
  const noCandidates = await preparePartBake({
    ...common,
    eligibility: { eligible: false, entries: [] },
    overlays: [],
  });
  assert.equal(noCandidates.attempted, false);
  assert.deepEqual(noCandidates.bakes, []);
  assert.deepEqual(noCandidates.failures, []);

  // ③ version 2 以外の edit は焼けない。
  const wrongVersion = await preparePartBake({ ...common, parsedEdit: { ...edit, version: 1 } });
  assert.equal(wrongVersion.attempted, true);
  assert.deepEqual(wrongVersion.bakes, []);
  assert.deepEqual(wrongVersion.failures, []);
  assert.match(wrongVersion.reason, /version 2 edit/u);

  // ④ OSR の launcher を解決できない。
  const noLauncher = await preparePartBake({
    ...common,
    resolveLauncher: async () => { throw new Error("no electron"); },
  });
  assert.equal(noLauncher.attempted, true);
  assert.deepEqual(noLauncher.bakes, []);
  assert.deepEqual(noLauncher.failures, []);
  assert.match(noLauncher.reason, /OSR launcher could not be resolved/u);

  // ⑤ launcher が tier 3（利用不可）。
  const tier3 = await preparePartBake({
    ...common,
    resolveLauncher: async () => ({ tier: 3, reason: "Electron unavailable" }),
  });
  assert.equal(tier3.attempted, true);
  assert.deepEqual(tier3.bakes, []);
  assert.deepEqual(tier3.failures, []);
  assert.match(tier3.reason, /OSR launcher unavailable/u);
});

async function seedAlphaMarker(root, key, kind, overrides = {}) {
  const { directory, movPath } = bakeCachePaths(root, key);
  const output = join(directory, `${key}.${kind}.mp4`);
  const path = `${output}.json`;
  const { size, mtimeMs } = await stat(movPath);
  const contents = `${JSON.stringify({
    cache_version: "alpha-intake-v1", kind: `alpha-${kind}`, input: movPath, output,
    input_size: size, input_mtime_ms: mtimeMs, ...overrides,
  })}\n`;
  await writeFile(path, contents);
  return { path, contents };
}

test("pruneBakeCache counts and removes the alpha sidecars with their bake entry", async (t) => {
  const root = await scratchProject(t);
  await seedEntry(root, KEY_A, { createdAt: "2026-01-01T00:00:00.000Z", color: true, mask: true });
  const mediaBytes = (await pruneBakeCache({ projectRoot: root, maxBytes: 0 })).before;
  const sidecars = await Promise.all(["color", "mask"].map(kind => seedAlphaMarker(root, KEY_A, kind)));
  const result = await pruneBakeCache({ projectRoot: root, maxBytes: mediaBytes });
  assert.equal(result.before, mediaBytes + sidecars.reduce((bytes, file) => bytes + Buffer.byteLength(file.contents), 0));
  assert.equal(result.after, 0);
  assert.equal(result.removed[0].bytes, result.before);
  for (const { path } of sidecars) await assert.rejects(stat(path), { code: "ENOENT" });
});

test("pruneBakeCache leaves foreign alpha sidecars and declared JSON untouched", async (t) => {
  const root = await scratchProject(t);
  const overrides = [
    { cache_version: "unrelated" },
    { kind: "alpha-mask" },
    { input: join(root, "another.mov") },
    { output: join(root, "another.mp4") },
    {},
  ];
  const keys = overrides.map((_, index) => String(index).repeat(64));
  for (const key of keys) await seedEntry(root, key, { color: true });
  const mediaBytes = (await pruneBakeCache({ projectRoot: root, maxBytes: 0 })).before;
  const sidecars = await Promise.all(keys.map((key, index) => seedAlphaMarker(root, key, "color", overrides[index])));
  const declared = relative(root, sidecars.at(-1).path);
  const edit = structuredClone(EDIT);
  edit.tracks[0].items[0].keyframes = { path: declared };
  await writeFile(join(root, "edit.json"), JSON.stringify(edit));

  const result = await pruneBakeCache({ projectRoot: root, maxBytes: 1 });
  for (const { path, contents } of sidecars) assert.equal(await readFile(path, "utf8"), contents);
  assert.equal(result.before, mediaBytes);
  assert.equal(result.after, 0);
  assert.equal(result.removed.length, keys.length);
});
