import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { cp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";

import { readCapabilityCache, writeCapabilityCache } from "../src/capability-cache.mjs";
import { evaluateGpuEligibility } from "../src/eligibility.mjs";
import { exportWithGpu } from "../src/index.mjs";
import { loadAndBuildGpuPage } from "../src/page-builder.mjs";

const require = createRequire(import.meta.url);
const FIXTURE_ROOT = join(import.meta.dirname, "fixtures", "dom-capability");
const WORK_ROOT = join(FIXTURE_ROOT, "fixture-work", "electron");

function electronExecutable() {
  try {
    const executable = require("electron");
    return existsSync(executable) ? executable : null;
  } catch {
    return null;
  }
}

const executable = electronExecutable();
const skip = executable ? false : "Electron is unavailable in this environment";
// CI の SwiftShader 検収（AKARI_GPU_SOFT=1）では子プロセスにも soft 起動を渡す。テストは
// require("electron") の実行ファイルを直接 spawn するので、環境変数だけでは子に届かない。
// 能力の値は描画バックエンドでも変わり得るが、receipt とキャッシュの契約は soft でも同じように検査する。
const SOFT = process.env.AKARI_GPU_SOFT === "1";

async function reset(name) {
  await rm(join(WORK_ROOT, name), { recursive: true, force: true });
  const out = join(WORK_ROOT, name, "out.mp4");
  return out;
}

test("Electron 39 probe receipt reports the DOM layer capabilities and keeps the default path clean", { skip, timeout: 240_000 }, async () => {
  for (const project of ["static-dom", "plain"]) {
    await rm(join(FIXTURE_ROOT, project, ".akari"), { recursive: true, force: true });
  }

  const staticRoot = join(FIXTURE_ROOT, "static-dom");
  const staticBuilt = await loadAndBuildGpuPage({ projectRoot: staticRoot, duration: 1 });
  assert.equal(staticBuilt.eligibility.eligible, true);
  assert.equal(staticBuilt.manifest.domRunCount, 1);
  const staticOut = await reset("static-dom");
  const staticRun = await exportWithGpu({
    projectRoot: staticRoot,
    out: staticOut,
    audioSourcePath: null,
    fps: 30,
    width: 640,
    height: 360,
    duration: 1,
    frames: 30,
    eligibility: staticBuilt.eligibility,
    verifyFrames: true,
    preview: "off",
    collectLuma: false,
    soft: SOFT,
  });
  const capabilities = staticRun.receipt.gpu.domLayer?.capabilities;
  assert.ok(capabilities, "DOM-layer receipt carries gpu.domLayer.capabilities");
  assert.equal(capabilities.drawElementImage, true);
  assert.equal(capabilities.layoutAttribute, "layoutsubtree");
  assert.equal(capabilities.backfaceHidden, false);
  assert.equal(capabilities.video, false);
  assert.equal(capabilities.requestPaint, false);
  assert.equal(capabilities.settlePolicy, "sync-layout");
  assert.match(capabilities.chromium, /^\d+\./u);
  assert.equal(staticRun.receipt.gpu.electron, staticRun.run.gpu.electron);
  assert.match(String(staticRun.receipt.gpu.electron), /^\d+\./u);
  assert.deepEqual(staticRun.run.gpu.capabilities, { ...capabilities });
  // sentinel は既存の --verify-frames の css-mod チャネルで全コマ一致する。
  assert.equal(staticRun.receipt.gpu.domLayer.sentinel.matched, 30);
  assert.equal(staticRun.receipt.gpu.domLayer.sentinel.mismatchCount, 0);

  // 1 回目の書き出しで能力キャッシュが project 内に残り、2 回目の eligibility が読める。
  const cached = await readCapabilityCache({ projectRoot: staticRoot, launcher: staticRun.launcher });
  assert.ok(cached, "first export writes the capability cache");
  assert.equal(cached.backfaceHidden, false);
  assert.equal(cached.layoutAttribute, "layoutsubtree");
  assert.ok(existsSync(join(staticRoot, ".akari", "cache", "gpu-capabilities")));

  // 既定の mp4 経路（DOM 層なし）は capabilities も probe の timing も増やさない。
  const plainRoot = join(FIXTURE_ROOT, "plain");
  const plainBuilt = await loadAndBuildGpuPage({ projectRoot: plainRoot, duration: 1 });
  assert.equal(plainBuilt.eligibility.eligible, true);
  assert.equal(plainBuilt.manifest.domRunCount, 0);
  const plainOut = await reset("plain");
  const plainRun = await exportWithGpu({
    projectRoot: plainRoot,
    out: plainOut,
    audioSourcePath: null,
    fps: 30,
    width: 640,
    height: 360,
    duration: 1,
    frames: 30,
    eligibility: plainBuilt.eligibility,
    preview: "off",
    collectLuma: false,
    soft: SOFT,
  });
  assert.equal(plainRun.receipt.gpu.domLayer?.runs, 0);
  assert.equal(plainRun.receipt.gpu.domLayer?.capabilities, undefined);
  assert.equal(plainRun.receipt.gpu.capabilities, undefined);
  assert.equal(plainRun.run.gpu.capabilities, undefined);
  assert.equal(plainRun.run.timing?.dom_capability_probe, undefined);
  assert.equal(await readCapabilityCache({ projectRoot: plainRoot, launcher: plainRun.launcher }), null);
  assert.equal(existsSync(join(plainRoot, ".akari", "cache", "gpu-capabilities")), false);

  for (const project of ["static-dom", "plain"]) {
    await rm(join(FIXTURE_ROOT, project, ".akari"), { recursive: true, force: true });
  }
});

test("a cached backface capability lets the child build the DOM layer and is re-measured", { skip, timeout: 240_000 }, async () => {
  const projectRoot = join(WORK_ROOT, "capacited");
  await rm(projectRoot, { recursive: true, force: true });
  await cp(join(FIXTURE_ROOT, "backface-0deg"), projectRoot, { recursive: true });
  try {
    const launcher = { tier: 2, kind: "npm-electron", executable };
    // 実機では backface が効く版が無いので、キャッシュだけを合成して「capability で dom へ通る」
    // 経路を統合で固定する。子プロセスは同じ project のキャッシュを読んで page build する。
    const synthesized = {
      drawElementImage: true,
      layoutAttribute: "layoutsubtree",
      backfaceHidden: true,
      video: true,
      requestPaint: true,
      settlePolicy: "raf2-paint-event",
      chromium: "synthetic",
      electron: "synthetic",
      probeMs: 1,
    };
    await writeCapabilityCache({ projectRoot, launcher, capabilities: synthesized });
    const html = await readFile(join(projectRoot, "overlays", "backface-0deg.fragment"), "utf8");
    // render-cut と同じ形: キャッシュを読んで eligibility を評価してから書き出す。
    const eligibility = evaluateGpuEligibility({
      edit: { output: { width: 640, height: 360 }, overlays: [{ id: "backface-0deg", html }] },
      captions: [],
      capabilities: await readCapabilityCache({ projectRoot, launcher }),
    });
    assert.equal(eligibility.eligible, true);
    assert.equal(eligibility.entries[0].classification, "dom");
    assert.deepEqual(eligibility.entries[0].capabilityUsed, ["backfaceHidden"]);
    // reset() は WORK_ROOT 配下の project ごと消すので、ここでは exports だけを消す。
    const out = join(projectRoot, "exports", "out.mp4");
    await rm(join(projectRoot, "exports"), { recursive: true, force: true });
    const run = await exportWithGpu({
      projectRoot,
      out,
      audioSourcePath: null,
      fps: 30,
      width: 640,
      height: 360,
      duration: 1,
      frames: 30,
      eligibility,
      verifyFrames: true,
      preview: "off",
      collectLuma: false,
      // CI の SwiftShader 検収（AKARI_GPU_SOFT=1）では子へ soft 起動を渡す。
      // 渡さないと Linux では prefer-hardware の H.264 が無く unsupported で出力が作られない。
      soft: SOFT,
    });
    assert.equal(run.receipt.provenance.engine, "gpu");
    // 子の page build もキャッシュを読んだので DOM ランが組まれ、receipt に capability が載る。
    assert.equal(run.receipt.gpu.domLayer.runs, 1);
    assert.equal(run.receipt.gpu.domLayer.capabilities.layoutAttribute, "layoutsubtree");
    assert.deepEqual(run.receipt.gpu.eligibility[0].capabilityUsed, ["backfaceHidden"]);
    // プローブはこの版で backfaceHidden=false を再測定し、キャッシュを上書きする（2 段目）。
    const remeasured = await readCapabilityCache({ projectRoot, launcher });
    assert.equal(remeasured.backfaceHidden, false);
    assert.equal(remeasured.layoutAttribute, "layoutsubtree");
  } finally {
    await rm(projectRoot, { recursive: true, force: true });
  }
});
