import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  CAPABILITY_CACHE_DIRECTORY,
  capabilityCacheDirectory,
  capabilityCacheKey,
  capabilityCachePath,
  normalizeCachedCapabilities,
  readCapabilityCache,
  readElectronVersion,
  writeCapabilityCache,
} from "../src/capability-cache.mjs";

const CAPABILITIES = {
  drawElementImage: true,
  layoutAttribute: "layoutsubtree",
  backfaceHidden: false,
  video: false,
  requestPaint: false,
  settlePolicy: "sync-layout",
  chromium: "142.0.7444.265",
  electron: "39.8.7",
  probeMs: 512,
};

async function electronFixture(root, version) {
  const dist = join(root, `electron-${version}`, "dist");
  const executable = join(dist, "Electron.app", "Contents", "MacOS", "Electron");
  await mkdir(join(dist, "Electron.app", "Contents", "MacOS"), { recursive: true });
  await writeFile(executable, "");
  await writeFile(join(dist, "version"), version);
  return { executable, dist };
}

async function projectFixture() {
  return mkdtemp(join(tmpdir(), "akari-gpu-capabilities-"));
}

test("cache key is sha256 of the absolute executable path and the version file", async () => {
  const root = await projectFixture();
  try {
    const first = await electronFixture(root, "39.8.7");
    const second = await electronFixture(root, "43.1.1");
    const key = capabilityCacheKey({ executable: first.executable, electronVersion: "39.8.7" });
    assert.match(key, /^[0-9a-f]{64}$/u);
    assert.equal(key, capabilityCacheKey({ executable: first.executable, electronVersion: "39.8.7" }));
    assert.notEqual(key, capabilityCacheKey({ executable: first.executable, electronVersion: "43.1.1" }));
    assert.notEqual(key, capabilityCacheKey({ executable: second.executable, electronVersion: "43.1.1" }));
    assert.equal(await readElectronVersion(first.executable), "39.8.7");
    assert.equal(await readElectronVersion(join(root, "missing", "Electron")), "unknown");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("cache lives under the project root and round-trips capabilities", async () => {
  const root = await projectFixture();
  try {
    const { executable } = await electronFixture(root, "39.8.7");
    const projectRoot = join(root, "project");
    await mkdir(projectRoot);
    const launcher = { tier: 2, kind: "npm-electron", executable };
    assert.equal(capabilityCacheDirectory(projectRoot), join(projectRoot, CAPABILITY_CACHE_DIRECTORY));
    const located = await capabilityCachePath({ projectRoot, launcher });
    assert.ok(located.path.startsWith(join(projectRoot, ".akari", "cache", "gpu-capabilities")));
    const written = await writeCapabilityCache({ projectRoot, launcher, capabilities: CAPABILITIES });
    assert.equal(written, located.path);
    const stored = JSON.parse(await readFile(written, "utf8"));
    assert.equal(stored.version, 1);
    assert.deepEqual(await readCapabilityCache({ projectRoot, launcher }), CAPABILITIES);
    // 壊れた JSON・形の違う値・未知の launcher はすべて null（従来どおりの判定）。
    await writeFile(written, "{not json\n");
    assert.equal(await readCapabilityCache({ projectRoot, launcher }), null);
    await writeFile(written, JSON.stringify({ version: 1, capabilities: { layoutAttribute: "drawable" } }));
    assert.equal(await readCapabilityCache({ projectRoot, launcher }), null);
    assert.equal(await readCapabilityCache({ projectRoot, launcher: { tier: 3, executable: null } }), null);
    assert.equal(await readCapabilityCache({ projectRoot, launcher: { tier: 2, executable: join(root, "missing", "Electron") } }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unknown or malformed capabilities are never written", async () => {
  const root = await projectFixture();
  try {
    const { executable } = await electronFixture(root, "43.1.1");
    const projectRoot = join(root, "project");
    await mkdir(projectRoot);
    const launcher = { tier: 2, kind: "npm-electron", executable };
    assert.equal(await writeCapabilityCache({ projectRoot, launcher, capabilities: null }), null);
    assert.equal(await writeCapabilityCache({
      projectRoot, launcher, capabilities: { ...CAPABILITIES, layoutAttribute: "layout-subtree-typo" },
    }), null);
    assert.equal(await writeCapabilityCache({
      projectRoot, launcher, capabilities: { ...CAPABILITIES, backfaceHidden: "yes" },
    }), null);
    assert.equal(await readCapabilityCache({ projectRoot, launcher }), null);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("legacy payloads store capabilities at the top level too", async () => {
  assert.deepEqual(normalizeCachedCapabilities(CAPABILITIES), CAPABILITIES);
  assert.deepEqual(normalizeCachedCapabilities({ ...CAPABILITIES, error: "probe failed" }), CAPABILITIES);
  assert.deepEqual(normalizeCachedCapabilities({ ...CAPABILITIES, layoutAttribute: null }).layoutAttribute, null);
});
