import assert from "node:assert/strict";
import test from "node:test";

import { exportWithGpu } from "../src/index.mjs";
import { buildGpuReceipt } from "../src/receipt.mjs";
import {
  assertReadbackSinkCodec,
  buildReadbackSinkArgs,
  isReadbackSinkCodec,
  summarizeTiming,
} from "../src/readback-sink.mjs";

test("readback sink accepts prores422 and png only", () => {
  assert.equal(isReadbackSinkCodec("prores422"), true);
  assert.equal(isReadbackSinkCodec("png"), true);
  for (const codec of ["h264", "hevc"]) {
    assert.equal(isReadbackSinkCodec(codec), false);
    assert.throws(() => assertReadbackSinkCodec(codec), /prores422\|png/u);
  }
});

test("prores422 readback args are the OSR rawvideo pipe with bt709 and faststart", () => {
  const args = buildReadbackSinkArgs({
    codec: "prores422",
    width: 1920,
    height: 1080,
    fps: 30,
    videoArgs: ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le"],
    outputPath: "/out/final.mov",
  });
  const text = args.join(" ");
  assert.match(text, /-f rawvideo -pixel_format rgba -video_size 1920x1080 -framerate 30 -i pipe:0/u);
  assert.match(text, /-c:v prores_ks -profile:v 3 -pix_fmt yuv422p10le/u);
  assert.match(text, /-colorspace bt709 -color_primaries bt709 -color_trc bt709/u);
  assert.match(text, /-movflags \+faststart \/out\/final\.mov$/u);
  assert.doesNotMatch(text, /-vf /u);
});

test("readback args scale only when the output size differs", () => {
  const args = buildReadbackSinkArgs({
    codec: "prores422",
    width: 1920,
    height: 1080,
    outputWidth: 1280,
    outputHeight: 720,
    fps: 30,
    videoArgs: ["-c:v", "prores_ks"],
    outputPath: "/out/scaled.mov",
  });
  assert.match(args.join(" "), /-vf scale=1280:720:flags=lanczos/u);
});

test("png at the native size writes through encodeRgbaPng (no ffmpeg args)", () => {
  assert.equal(buildReadbackSinkArgs({
    codec: "png", width: 640, height: 360, fps: 30, outputPath: "/out/frames",
  }), null);
  const scaled = buildReadbackSinkArgs({
    codec: "png",
    width: 1920,
    height: 1080,
    outputWidth: 1280,
    outputHeight: 720,
    fps: 30,
    outputPath: "/out/frames",
  });
  assert.match(scaled.join(" "), /-vf scale=1280:720:flags=lanczos/u);
  assert.match(scaled.join(" "), /-f rawvideo -pixel_format rgba pipe:1$/u);
});

test("timing summaries report p50/p95/max", () => {
  assert.deepEqual(summarizeTiming([1, 2, 3, 4]), { p50: 2.5, p95: 3.8499999999999996, max: 4 });
  assert.deepEqual(summarizeTiming([]), { p50: null, p95: null, max: null });
});

test("exportWithGpu rejects readback sink with h264/hevc and with --trap-readback", async () => {
  const eligibility = { eligible: true, entries: [], summary: { unsupported: 0 } };
  await assert.rejects(exportWithGpu({
    projectRoot: "/project", out: "/out/final.mp4", fps: 30, width: 320, height: 180, duration: 1,
    codec: "h264", sink: "readback", eligibility,
  }), /readback sink supports prores422\|png only/u);
  await assert.rejects(exportWithGpu({
    projectRoot: "/project", out: "/out/final.mov", fps: 30, width: 320, height: 180, duration: 1,
    codec: "prores422", sink: "readback", trapReadback: true, eligibility,
  }), /--trap-readback cannot be combined with the readback sink/u);
  await assert.rejects(exportWithGpu({
    projectRoot: "/project", out: "/out/final.mp4", fps: 30, width: 320, height: 180, duration: 1,
    codec: "prores422", sink: "webcodecs", eligibility,
  }), /webcodecs sink/u);
});

test("GPU receipt carries provenance.sink and gpu.sink only for the readback sink", () => {
  const stats = {
    frames: 60, bytes: 60 * 640 * 360 * 4,
    readbackMs: { p50: 1.5, p95: 2.5, max: 3 },
    pipeMs: { p50: 0.5, p95: 0.9, max: 1 },
    backpressureWaits: 2,
  };
  const readback = buildGpuReceipt({
    tier: 2, run: { sink: stats, gpu: {} }, codec: "png", sink: "readback",
    eligibility: { entries: [] },
  });
  assert.equal(readback.provenance.sink, "readback");
  assert.equal(readback.gpu.sink.frames, 60);
  assert.equal(readback.gpu.sink.backpressureWaits, 2);
  assert.deepEqual(readback.gpu.sink.readbackMs, stats.readbackMs);

  const webcodecs = buildGpuReceipt({
    tier: 2, run: { gpu: {} }, codec: "h264",
    eligibility: { entries: [] },
  });
  assert.equal(webcodecs.provenance.sink, "webcodecs");
  assert.equal(webcodecs.gpu.sink, null);
});
