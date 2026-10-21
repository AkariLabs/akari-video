import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { evaluateGpuEligibility } from "../../gpu-export/src/eligibility.mjs";
import { renderProject } from "../src/render-cut.mjs";

// eligibility が見る HTML は、描く側（page-builder）と同じ embedFragmentAssets を通したもの。
// 相対 img は取り込み前には external、collectRenderInputs を通すと条件が消える。
test("eligibility input is the same embedFragmentAssets output as the drawn page", async () => {
  const root = await mkdtemp(join(tmpdir(), "render-cut-eligible-assets-"));
  try {
    const html = '<div class="gc-root" style="position:absolute;inset:0"><img src="assets/logo.png"></div>';
    const raw = evaluateGpuEligibility({
      edit: { output: {}, overlays: [{ id: "relative-img", html }] },
      captions: [],
    });
    assert.equal(raw.entries[0].classification, "degraded");
    assert.ok(raw.entries[0].conditions.includes("image-external-resource"));

    await mkdir(join(root, ".akari"), { recursive: true });
    await mkdir(join(root, "assets"), { recursive: true });
    await writeFile(join(root, ".akari", "lint.json"), '{"version":1,"verdict":"pass"}\n');
    await writeFile(join(root, "assets", "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    await writeFile(join(root, "overlay.html"), html);
    await writeFile(join(root, "source.mp4"), "fixture");
    await writeFile(join(root, "edit.json"), JSON.stringify({
      version: 2,
      output: { width: 320, height: 180, fps: 30 },
      sources: [{ id: "unused", path: "source.mp4" }],
      tracks: [{
        id: "overlay-track",
        lane: "visual",
        items: [{ id: "relative-img", at: 0, duration: 30, source: { kind: "html", path: "overlay.html" } }],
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
    // 取り込みは判定の入力だけで、overlay の実ファイルは書き換えない。
    assert.match(await readFile(join(root, "overlay.html"), "utf8"), /src="assets\/logo\.png"/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
