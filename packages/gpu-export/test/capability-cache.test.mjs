import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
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

test("B19: 外部を指すリンクやディレクトリでない途中要素がある場合は能力キャッシュを読み書きしない", async () => {
  const root = await projectFixture();
  try {
    const { executable } = await electronFixture(root, "39.8.7");
    const launcher = { tier: 2, kind: "npm-electron", executable };
    const key = capabilityCacheKey({ executable, electronVersion: "39.8.7" });
    const externalCapabilities = { ...CAPABILITIES, video: true };
    const externalPayload = `${JSON.stringify({ version: 1, capabilities: externalCapabilities }, null, 2)}\n`;

    // 末端ディレクトリ自体が外部へのリンク。
    const project1 = join(root, "project-link-dir");
    await mkdir(join(project1, ".akari", "cache"), { recursive: true });
    const external1 = join(root, "outside-1");
    await mkdir(external1, { recursive: true });
    await writeFile(join(external1, `${key}.json`), externalPayload);
    await symlink(external1, join(project1, ".akari", "cache", "gpu-capabilities"), "dir");
    assert.equal(await readCapabilityCache({ projectRoot: project1, launcher }), null);
    assert.equal(await writeCapabilityCache({
      projectRoot: project1, launcher, capabilities: { ...CAPABILITIES, video: false },
    }), null);
    assert.equal(await readFile(join(external1, `${key}.json`), "utf8"), externalPayload);
    assert.deepEqual(await readdir(external1), [`${key}.json`]);

    // 祖先（.akari/cache）が外部へのリンク。
    const project2 = join(root, "project-link-ancestor");
    await mkdir(join(project2, ".akari"), { recursive: true });
    const external2 = join(root, "outside-2");
    await mkdir(join(external2, "gpu-capabilities"), { recursive: true });
    await writeFile(join(external2, "gpu-capabilities", `${key}.json`), externalPayload);
    await symlink(external2, join(project2, ".akari", "cache"), "dir");
    assert.equal(await readCapabilityCache({ projectRoot: project2, launcher }), null);
    assert.equal(await writeCapabilityCache({
      projectRoot: project2, launcher, capabilities: { ...CAPABILITIES, video: false },
    }), null);
    assert.equal(await readFile(join(external2, "gpu-capabilities", `${key}.json`), "utf8"), externalPayload);
    assert.deepEqual(await readdir(join(external2, "gpu-capabilities")), [`${key}.json`]);

    // 途中要素がディレクトリでない（.akari/cache が通常ファイル）。
    const project3 = join(root, "project-file-ancestor");
    await mkdir(join(project3, ".akari"), { recursive: true });
    await writeFile(join(project3, ".akari", "cache"), "not-a-directory");
    assert.equal(await readCapabilityCache({ projectRoot: project3, launcher }), null);
    assert.equal(await writeCapabilityCache({
      projectRoot: project3, launcher, capabilities: CAPABILITIES,
    }), null);
    assert.equal(await readFile(join(project3, ".akari", "cache"), "utf8"), "not-a-directory");

    // 末端のキャッシュファイル自体がリンク。
    const project4 = join(root, "project-link-file");
    const cache4 = join(project4, ".akari", "cache", "gpu-capabilities");
    await mkdir(cache4, { recursive: true });
    const external4 = join(root, "outside-4.json");
    await writeFile(external4, externalPayload);
    const cacheFile4 = join(cache4, `${key}.json`);
    await symlink(external4, cacheFile4, "file");
    assert.equal(await readCapabilityCache({ projectRoot: project4, launcher }), null);
    assert.equal(await writeCapabilityCache({
      projectRoot: project4, launcher, capabilities: { ...CAPABILITIES, video: false },
    }), null);
    assert.equal(await readFile(external4, "utf8"), externalPayload);
    assert.equal((await lstat(cacheFile4)).isSymbolicLink(), true);
    assert.deepEqual(await readdir(cache4), [`${key}.json`]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("B19: リンク経由のプロジェクト root でも能力キャッシュを誤拒否しない（B14 の教訓）", async () => {
  const root = await projectFixture();
  try {
    const { executable } = await electronFixture(root, "39.8.7");
    const launcher = { tier: 2, kind: "npm-electron", executable };
    const projectRoot = join(root, "project");
    const linkedRoot = join(root, "link");
    await mkdir(projectRoot, { recursive: true });
    await symlink(projectRoot, linkedRoot, "dir");
    const written = await writeCapabilityCache({ projectRoot: linkedRoot, launcher, capabilities: CAPABILITIES });
    assert.equal(written, capabilityCacheDirectory(linkedRoot) + `/${capabilityCacheKey({ executable, electronVersion: "39.8.7" })}.json`);
    assert.deepEqual(await readCapabilityCache({ projectRoot: linkedRoot, launcher }), CAPABILITIES);
    assert.deepEqual(await readCapabilityCache({ projectRoot, launcher }), CAPABILITIES);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
