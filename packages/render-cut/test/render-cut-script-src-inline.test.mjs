import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { loadAndBuildGpuPage } from "../../gpu-export/src/page-builder.mjs";
import { renderProject } from "../src/render-cut.mjs";

// dom-isolated は既定で無効（契約 2026-08-28 §9.1）。このテストはフラグ有効時の
// 従来経路（相対 script の取り込みと iframe 隔離）を固定する。
const previousDomIsolated = process.env.AKARI_GPU_DOM_ISOLATED;
process.env.AKARI_GPU_DOM_ISOLATED = "1";
test.after(() => {
  if (previousDomIsolated === undefined) delete process.env.AKARI_GPU_DOM_ISOLATED;
  else process.env.AKARI_GPU_DOM_ISOLATED = previousDomIsolated;
});

// render-cut の collectRenderInputs は、embedFragmentAssets の直後で page-builder と同じ
// inlineFragmentScripts を通す。相対 `<script src>` の断片が planOnly で拒否されず、
// page-builder 側でも同じ分類（dom-isolated）になることを固定する。
test("a fragment with a project-relative script src is not refused and is classified dom-isolated", async () => {
  const root = await mkdtemp(join(tmpdir(), "render-cut-script-src-"));
  try {
    await mkdir(join(root, ".akari"), { recursive: true });
    await mkdir(join(root, "lib"), { recursive: true });
    await writeFile(join(root, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');
    await writeFile(join(root, "lib", "clock.js"),
      "requestAnimationFrame(() => { document.body.dataset.tick = '1'; });\n");
    await writeFile(join(root, "overlay.html"),
      '<div class="clock"><span id="clock">0.000</span></div>\n<script src="lib/clock.js"></script>\n');
    await writeFile(join(root, "source.mp4"), "fixture");
    await writeFile(join(root, "edit.json"), JSON.stringify({
      version: 2,
      output: { width: 320, height: 180, fps: 30 },
      sources: [{ id: "unused", path: "source.mp4" }],
      tracks: [{
        id: "overlay-track",
        lane: "visual",
        items: [{ id: "relative-script", at: 0, duration: 30, source: { kind: "html", path: "overlay.html" } }],
      }],
    }));

    const state = await renderProject(root, {
      planOnly: true,
      writeState: false,
      // 明示 gpu は ineligible なら RefusalError。取り込みが効いていれば plan まで進む。
      engine: "gpu",
      probeMediaImpl: () => ({
        streams: [{ codec_type: "video", width: 320, height: 180, avg_frame_rate: "30/1", pix_fmt: "yuv420p" }],
        format: { duration: "1" },
      }),
    }, { log: () => {}, error: () => {} });
    assert.equal(state.provenance.engine, "gpu");
    assert.equal(state.gpu_forced, undefined);

    // 描く側（page-builder）も同じ関数・同じ htmlPath で取り込む。
    const built = await loadAndBuildGpuPage({ projectRoot: root, duration: 1 });
    assert.equal(built.eligibility.eligible, true);
    assert.equal(built.eligibility.summary.degraded, 0);
    assert.deepEqual(
      built.eligibility.entries.map((entry) => [entry.id, entry.classification, entry.reason]),
      [["relative-script", "dom-isolated", "dom-isolated-virtual-clock"]],
    );
    assert.deepEqual(built.inlinedScripts, {
      count: 1,
      bytes: Buffer.byteLength("requestAnimationFrame(() => { document.body.dataset.tick = '1'; });\n"),
    });
    // 取り込みは判定・描画の入力だけで、断片の実ファイルは書き換えない。
    const original = await readFile(join(root, "overlay.html"), "utf8");
    assert.match(original, /src="lib\/clock\.js"/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
