import assert from "node:assert/strict";
import test from "node:test";
import { setLanguage } from "../../i18n/index.mjs";
import { describeHardwareEncoderFailure, H264_ENCODER_UNSUPPORTED_REASON } from "../../gpu-export/src/gpu-diagnostics.mjs";
import { runGpuWithRuntimeFallback } from "../src/render-cut.mjs";

for (const language of ["en", "ja"]) {
  test(`successful OSR fallback drops GPU retry advice from the ${language} receipt message only`, async () => {
    setLanguage(language);
    try {
      for (const adapters of [null, { hybrid: false }, { hybrid: true, active_is_high_performance: true }]) {
        const diagnostic = describeHardwareEncoderFailure({ adapters, renderer: "Fixture GPU", cause: "GPU init failed" });
        const error = new Error(diagnostic);
        error.reasonCode = H264_ENCODER_UNSUPPORTED_REASON;
        const runGpu = async () => { throw error; };
        const runOsr = async () => ({ receipt: { engine: "osr" } });
        assert.match(diagnostic, /--engine osr/u);
        const result = await runGpuWithRuntimeFallback({ engineRequested: "auto", runGpu, runOsr });
        assert.equal(result.fallback.reason, H264_ENCODER_UNSUPPORTED_REASON);
        assert.match(result.fallback.message, /Fixture GPU/u);
        assert.match(result.fallback.message, /GPU init failed/u);
        if (!adapters) assert.match(result.fallback.message, /GPU information could not be retrieved|GPU 情報は取得できませんでした/u);
        assert.doesNotMatch(result.fallback.message, /--engine osr/u);
        await assert.rejects(runGpuWithRuntimeFallback({ engineRequested: "gpu", runGpu, runOsr }), { message: diagnostic });
      }
    } finally {
      setLanguage(undefined);
    }
  });
}
