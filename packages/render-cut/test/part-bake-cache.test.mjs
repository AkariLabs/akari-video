import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { preparePartBake } from "../src/part-bake.mjs";
import {
  BAKE_CACHE_DIRECTORY,
  BAKE_CACHE_VERSION,
  bakeCacheKey,
  bakeCachePaths,
  collectBakeReferenceHashes,
  readBakeCache,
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
  assert.equal(BAKE_CACHE_VERSION, 1);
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
  assert.deepEqual(await readBakeCache({ projectRoot: root, key, totalFrames: 30 }), hit);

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
    env: {},
    resolveLauncher,
    bakeRunner,
  };

  const first = await preparePartBake(common);
  assert.equal(first.reason, null);
  assert.equal(first.bakes.length, 1);
  assert.equal(first.bakes[0].cache, "miss");
  assert.match(first.bakes[0].cacheKey, /^[0-9a-f]{16}$/u);
  assert.match(first.bakes[0].src, /\.akari\/render-tmp\/unit\/bake\/o1\.mov$/u);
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
    env: {},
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
