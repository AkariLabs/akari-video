import assert from "node:assert/strict";
import test from "node:test";
import { setLanguage } from "../../i18n/index.mjs";
import { describeHardwareEncoderFailure, H264_ENCODER_UNSUPPORTED_REASON } from "../../gpu-export/src/gpu-diagnostics.mjs";
import { runGpuWithRuntimeFallback } from "../src/render-cut.mjs";

const expectedMessages = {
  en: [
    "This GPU (Fixture GPU) has no hardware H.264 encoder. (GPU information could not be retrieved) (cause: GPU init failed)",
    "This GPU (Fixture GPU) has no hardware H.264 encoder. (cause: GPU init failed)",
    "The high-performance GPU (Fixture GPU) is active, but its hardware H.264 encoder is not responding. Update the GPU driver. (cause: GPU init failed)",
  ],
  ja: [
    "この GPU（Fixture GPU）にはハードウェア H.264 エンコーダがありません。（GPU 情報は取得できませんでした）（原因: GPU init failed）",
    "この GPU（Fixture GPU）にはハードウェア H.264 エンコーダがありません。（原因: GPU init failed）",
    "高パフォーマンス GPU（Fixture GPU）で動作していますがハードウェア H.264 エンコーダが応答しません。GPU ドライバを更新してください。（原因: GPU init failed）",
  ],
};

for (const language of ["en", "ja"]) {
  test(`successful OSR fallback drops GPU retry advice from the ${language} receipt message only`, async () => {
    setLanguage(language);
    try {
      const adapterCases = [null, { hybrid: false }, { hybrid: true, active_is_high_performance: true }];
      for (const [index, adapters] of adapterCases.entries()) {
        const diagnostic = describeHardwareEncoderFailure({ adapters, renderer: "Fixture GPU", cause: "GPU init failed" });
        const error = new Error(diagnostic);
        error.reasonCode = H264_ENCODER_UNSUPPORTED_REASON;
        const runGpu = async () => { throw error; };
        const runOsr = async () => ({ receipt: { engine: "osr" } });
        assert.match(diagnostic, /--engine osr/u);
        const result = await runGpuWithRuntimeFallback({ engineRequested: "auto", runGpu, runOsr });
        assert.equal(result.fallback.reason, H264_ENCODER_UNSUPPORTED_REASON);
        assert.equal(result.fallback.message, expectedMessages[language][index]);
        await assert.rejects(runGpuWithRuntimeFallback({ engineRequested: "gpu", runGpu, runOsr }), { message: diagnostic });
      }
    } finally {
      setLanguage(undefined);
    }
  });

  for (const [reason, gpuFailure] of [
    ["dom-fragment-runtime", { reasonCode: "dom-fragment-runtime" }],
    ["linux-gpu-startup-failed", {
      reasonCode: H264_ENCODER_UNSUPPORTED_REASON,
      electronExit: { linuxGpuStartupReason: "linux-gpu-startup-failed" },
    }],
  ]) {
    test(`successful OSR fallback drops ${language} H.264 retry advice for ${reason}`, async () => {
      setLanguage(language);
      try {
        const diagnostic = describeHardwareEncoderFailure({
          adapters: { hybrid: false }, renderer: "Fixture GPU", cause: "GPU init failed",
        });
        assert.match(diagnostic, /--engine osr/u);
        const error = Object.assign(new Error(diagnostic), gpuFailure);
        const runGpu = async () => { throw error; };
        const runOsr = async () => ({ receipt: { engine: "osr" } });
        await assert.rejects(runGpuWithRuntimeFallback({ engineRequested: "gpu", runGpu, runOsr }), { message: diagnostic });
        const result = await runGpuWithRuntimeFallback({ engineRequested: "auto", runGpu, runOsr });
        assert.equal(result.engine, "osr");
        assert.equal(result.fallback.reason, reason);
        assert.equal(result.fallback.message, expectedMessages[language][1]);
      } finally {
        setLanguage(undefined);
      }
    });
  }
}

test("OSR fallback preserves other diagnostic sentences mentioning --engine osr", async () => {
  const cause = "GPU failed. Retry with --engine osr (cause: example)";
  setLanguage("en");
  try {
    const diagnostic = describeHardwareEncoderFailure({ renderer: "Fixture GPU", cause });
    for (const [reason, message, expected] of [
      ["hevc-unsupported", cause, cause],
      [H264_ENCODER_UNSUPPORTED_REASON, cause, cause],
      [H264_ENCODER_UNSUPPORTED_REASON, diagnostic,
        `This GPU (Fixture GPU) has no hardware H.264 encoder. (GPU information could not be retrieved) (cause: ${cause})`],
    ]) {
      const error = new Error(message);
      error.reasonCode = reason;
      const runGpu = async () => { throw error; };
      const runOsr = async () => ({ receipt: { engine: "osr" } });
      const result = await runGpuWithRuntimeFallback({ engineRequested: "auto", runGpu, runOsr });
      assert.deepEqual(result.fallback, { from: "gpu", reason, message: expected });
    }
  } finally {
    setLanguage(undefined);
  }
});
