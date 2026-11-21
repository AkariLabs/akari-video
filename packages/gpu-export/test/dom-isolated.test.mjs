import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";

import { captureFramesWithGpu } from "../src/index.mjs";
import { loadAndBuildGpuPage } from "../src/page-builder.mjs";

const require = createRequire(import.meta.url);
const PROJECT_ROOT = join(import.meta.dirname, "fixtures", "virtual-clock", "project");
const WORK_ROOT = join(import.meta.dirname, "fixtures", "virtual-clock", "fixture-work");
const MAKE_PROJECT = join(import.meta.dirname, "fixtures", "virtual-clock", "scripts", "make-project.mjs");
const FRAMES = [0, 30, 60, 90, 120, 150, 239, 240, 255, 269, 270, 285, 299];

// dom-isolated は既定で無効（契約 2026-08-28 §9.1）。この R1 テストはフラグを立てて
// 従来の iframe + 仮想時計の画素一致を見る。既定側は dom-isolated-optin.test.mjs。
const previousDomIsolated = process.env.AKARI_GPU_DOM_ISOLATED;
process.env.AKARI_GPU_DOM_ISOLATED = "1";
test.after(() => {
  if (previousDomIsolated === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
  else process.env.AKARI_GPU_DOM_ISOLATED = previousDomIsolated;
});

function electronAvailable() {
  if (process.platform === "linux" && !process.env.DISPLAY) return false;
  try {
    return existsSync(require("electron"));
  } catch {
    return false;
  }
}

const skip = electronAvailable() ? false : "Electron is unavailable in this environment";
// CI の SwiftShader 検収（AKARI_GPU_SOFT=1）では子プロセスにも soft 起動（--disable-gpu /
// --enable-unsafe-swiftshader / --use-angle=swiftshader）を渡す。テストは require("electron") の
// 実行ファイルを直接 spawn するので、環境変数だけでは子に届かない。
const SOFT = process.env.AKARI_GPU_SOFT === "1";

test("dom-isolated fragments render the same pixels in two Electron processes", { skip, timeout: 240_000 }, async () => {
  // render-cut は書き出し後に edit.json の sources[] へ出力を追記する。毎回作り直して入力 hash を揃える。
  execFileSync(process.execPath, [MAKE_PROJECT], { stdio: "pipe" });
  const built = await loadAndBuildGpuPage({ projectRoot: PROJECT_ROOT, duration: 10 });
  assert.equal(built.eligibility.eligible, true);
  assert.equal(built.eligibility.summary.degraded, 0);
  // 相対 `<script src>` の 1 断片だけが取り込まれ、描く HTML も判定と同じ入力になる。
  assert.equal(built.inlinedScripts.count, 1);
  assert.ok(built.inlinedScripts.bytes > 0);
  assert.deepEqual(
    built.eligibility.entries
      .filter((entry) => entry.classification === "dom-isolated")
      .map((entry) => entry.id)
      .sort(),
    ["canvas-2d", "canvas-webgl", "clock-css-mix", "clock-datenow", "clock-raf", "clock-script-src",
      "clock-timeout", "script-dom-rewrite"],
  );

  const capture = async (name) => {
    const outputDirectory = join(WORK_ROOT, name);
    await rm(outputDirectory, { recursive: true, force: true });
    const result = await captureFramesWithGpu({
      projectRoot: PROJECT_ROOT,
      outputDirectory,
      // 仮想時計は「どのコマを取ったか」でタイマーの刻み方が変わる。0→120→240 のような
      // 非単調な順は seek が no-op になって別の絵になるため、2 プロセスとも昇順の同じ列で描く。
      frameNumbers: FRAMES,
      fps: 30,
      width: 1920,
      height: 1080,
      duration: 10,
      eligibility: built.eligibility,
      soft: SOFT,
    });
    const isolated = result.run.domLayer?.isolated;
    assert.ok(isolated, "capture run carries gpu.domLayer.isolated");
    assert.equal(isolated.count, 8);
    assert.equal(isolated.rewinds, 0);
    assert.deepEqual(isolated.errors, []);
    assert.ok(isolated.seeks >= 8, `expected a seek for every isolated overlay, got ${isolated.seeks}`);
    // iframe の中の CSS アニメーションが currentTime で固定されていることを直接確かめる。
    // clock-css-mix の区間内（240..269）の 269 で撮った値が、その後のコマでも保持される。
    const animation = isolated.animation;
    assert.ok(animation, "dom-isolated animation freeze is reported in the receipt");
    assert.equal(animation.overlayId, "clock-css-mix");
    assert.equal(animation.playState, "paused");
    assert.ok(animation.count >= 1);
    const localMs = (269 - 240) / 30 * 1000;
    assert.ok(Math.abs(animation.localMs - localMs) <= 1e-6,
      `expected localMs ${localMs}, got ${animation.localMs}`);
    assert.ok(Math.abs(animation.currentTimeMs - localMs) <= 1e-6,
      `expected currentTime ${localMs}, got ${animation.currentTimeMs}`);
    const files = FRAMES.map((frameNumber) => {
      const output = result.run.outputs?.find((entry) => entry.frameNumber === frameNumber);
      return output?.path ?? join(outputDirectory, `frame-${frameNumber}.png`);
    });
    return { files, run: result.run };
  };

  const first = await capture("run-1");
  const second = await capture("run-2");
  const hashes = async ({ files }) => Promise.all(files.map(async (path) =>
    createHash("sha256").update(await readFile(path)).digest("hex")));
  assert.deepEqual(await hashes(first), await hashes(second));
});
