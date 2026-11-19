import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { encodeRgbaPng } from "../../osr-export/src/png.mjs";
import { exportWithGpu } from "../src/index.mjs";
import { buildGpuReceipt } from "../src/receipt.mjs";
import {
  assertReadbackSinkCodec,
  buildReadbackSinkArgs,
  isReadbackSinkCodec,
  startReadbackSink,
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

test("png readback sink encodes through the worker pool and writes in frameNumber order", async () => {
  const root = await mkdtemp(join(tmpdir(), "png-sink-pool-"));
  const width = 96;
  const height = 48;
  const frames = 5;
  const rgbaFrames = Array.from({ length: frames }, (_, frameIndex) => {
    const rgba = Buffer.alloc(width * height * 4);
    for (let index = 0; index < rgba.length; index += 1) rgba[index] = (index + frameIndex * 13) % 251;
    return rgba;
  });
  const expected = rgbaFrames.map((rgba) => encodeRgbaPng(Buffer.from(rgba), width, height));
  const writes = [];
  try {
    const sink = await startReadbackSink({
      codec: "png",
      width,
      height,
      fps: 30,
      outputPath: root,
      pngEncodeWorkers: 2,
      queueDepth: 2,
      writeFileImpl: async (path, data) => { writes.push({ path, data: Buffer.from(data) }); },
    });
    for (let frameNumber = 0; frameNumber < frames; frameNumber += 1) {
      await sink.write(Buffer.from(rgbaFrames[frameNumber]), frameNumber);
    }
    const stats = await sink.finish({ readbackMs: [1, 2, 3] });
    assert.equal(stats.frames, frames);
    assert.equal(stats.workers, 2);
    assert.equal(stats.encodeMs.p50 !== null, true);
    assert.equal(typeof stats.encodeMs.p95, "number");
    // 完成順ではなく frameNumber 順に書く（frame-00001 始まり）。
    assert.deepEqual(writes.map((entry) => entry.path.split("/").at(-1)),
      Array.from({ length: frames }, (_, index) => `frame-${String(index + 1).padStart(5, "0")}.png`));
    for (const [index, entry] of writes.entries()) {
      assert.ok(entry.data.equals(expected[index]), `written png differs at frame ${index}`);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("AKARI_PNG_ENCODE_WORKERS=0 keeps the synchronous main-thread png write", async () => {
  const root = await mkdtemp(join(tmpdir(), "png-sink-main-"));
  const width = 96;
  const height = 48;
  const writes = [];
  try {
    const sink = await startReadbackSink({
      codec: "png",
      width,
      height,
      fps: 30,
      outputPath: root,
      pngEncodeWorkers: 0,
      writeFileImpl: async (path, data) => { writes.push({ path, data: Buffer.from(data) }); },
    });
    const rgba = Buffer.alloc(width * height * 4, 7);
    await sink.write(rgba, 0);
    // 従来どおり write が戻る時点で書き込みは完了している。
    assert.equal(writes.length, 1);
    assert.ok(writes[0].data.equals(encodeRgbaPng(Buffer.from(rgba), width, height)));
    const stats = await sink.finish();
    assert.equal(stats.workers, 0);
    assert.equal(typeof stats.encodeMs.p50, "number");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("GPU receipt carries provenance.sink and gpu.sink only for the readback sink", () => {
  const stats = {
    frames: 60, bytes: 60 * 640 * 360 * 4,
    readbackMs: { p50: 1.5, p95: 2.5, max: 3 },
    pipeMs: { p50: 0.5, p95: 0.9, max: 1 },
    encodeMs: { p50: 0.7, p95: 0.9, max: 1.1 },
    workers: 4,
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
  assert.deepEqual(readback.gpu.sink.encodeMs, stats.encodeMs);
  assert.equal(readback.gpu.sink.workers, 4);

  const webcodecs = buildGpuReceipt({
    tier: 2, run: { gpu: {} }, codec: "h264",
    eligibility: { entries: [] },
  });
  assert.equal(webcodecs.provenance.sink, "webcodecs");
  assert.equal(webcodecs.gpu.sink, null);
});

// E6: 書き込み途中の失敗・abort で、生成直後の Promise が未処理拒否になって
// Electron の main を落とさない。finish() は元のエラーを返す。
test("png readback sink aborts a failed writer without unhandled rejections", async () => {
  const root = await mkdtemp(join(tmpdir(), "png-sink-abort-"));
  const width = 32;
  const height = 16;
  const unhandled = [];
  const listener = (error) => unhandled.push(error);
  process.on("unhandledRejection", listener);
  let finallyReached = false;
  try {
    const sink = await startReadbackSink({
      codec: "png",
      width,
      height,
      fps: 30,
      outputPath: root,
      pngEncodeWorkers: 2,
      queueDepth: 1,
      writeFileImpl: async (pngPath) => {
        if (pngPath.endsWith("frame-00002.png")) throw new Error("disk full");
      },
    });
    await sink.write(Buffer.alloc(width * height * 4, 3), 0);
    await sink.write(Buffer.alloc(width * height * 4, 4), 1);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    await assert.rejects(sink.abort(new Error("original readback failure")), /original readback failure/u);
    await assert.rejects(sink.finish(), /original readback failure/u);
    finallyReached = true;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", listener);
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(finallyReached, true);
});

test("prores422 readback sink surfaces a pipe failure from finish after swallowing the background rejection", async () => {
  const { EventEmitter } = await import("node:events");
  const root = await mkdtemp(join(tmpdir(), "prores-sink-abort-"));
  const unhandled = [];
  const listener = (error) => unhandled.push(error);
  process.on("unhandledRejection", listener);
  let finallyReached = false;
  try {
    const spawnImpl = () => {
      const child = new EventEmitter();
      child.stdin = Object.assign(new EventEmitter(), {
        write() { throw new Error("EPIPE from fake ffmpeg"); },
        end() {},
        destroy() {},
      });
      child.stderr = new EventEmitter();
      child.stdout = new EventEmitter();
      child.kill = () => {};
      return child;
    };
    const sink = await startReadbackSink({
      codec: "prores422",
      width: 32,
      height: 16,
      fps: 30,
      outputPath: join(root, "out.mov"),
      spawnImpl,
    });
    await sink.write(Buffer.alloc(32 * 16 * 4, 5), 0);
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    await assert.rejects(sink.finish(), /EPIPE from fake ffmpeg/u);
    finallyReached = true;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 100));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", listener);
    await rm(root, { recursive: true, force: true });
  }
  assert.equal(finallyReached, true);
});
