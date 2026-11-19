// 読み戻し出口（sink: "readback"）の main 側。page-runtime が verify-readback.js の
// readbackCanvasFrame で取った RGBA8（top-down）を受け取り、prores422 は ffmpeg の
// rawvideo パイプへ、png は capture 経路と同じ encodeRgbaPng で連番に書く。
//
// 既定の出口（sink: "webcodecs"）はこのモジュールを通らない。
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { BoundedAsyncQueue, resolveOsrVideoEncodeArgs, writeWithDrain } from "../../osr-export/src/encode.mjs";
import { encodeRgbaPng } from "../../osr-export/src/png.mjs";
import { COLOR_ARGS } from "../../render-cut/src/encode-preset.mjs";
import { createPngEncodePool, resolvePngEncodeWorkerCount } from "./png-encode-pool.mjs";

export const READBACK_SINK_CODECS = Object.freeze(["prores422", "png"]);

export function isReadbackSinkCodec(codec) {
  return READBACK_SINK_CODECS.includes(codec);
}

export function assertReadbackSinkCodec(codec) {
  if (!isReadbackSinkCodec(codec)) {
    throw new Error(`readback sink supports prores422|png only, got: ${codec}`);
  }
}

// 出力引数は osr-export/src/encode.mjs の startRawVideoEncoder と同じ作法。
// png の ffmpeg 出力は pHYs チャンクと zlib 実装差で capture 経路の encodeRgbaPng と
// バイト一致しないため、png だけは ffmpeg image2 ではなく encodeRgbaPng で書く
// （受け入れ条件「capture の PNG と bit 一致」を満たすため。FINDINGS 参照）。
export function buildReadbackSinkArgs({
  codec,
  width,
  height,
  outputWidth = width,
  outputHeight = height,
  fps,
  videoArgs,
  outputPath,
}) {
  assertReadbackSinkCodec(codec);
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) {
    throw new Error("readback sink requires positive integer width/height");
  }
  if (!(Number.isFinite(fps) && fps > 0)) throw new Error("readback sink requires a positive fps");
  if (typeof outputPath !== "string" || outputPath === "") {
    throw new Error("readback sink requires an output path");
  }
  const targetWidth = outputWidth ?? width;
  const targetHeight = outputHeight ?? height;
  const scaleArgs = targetWidth === width && targetHeight === height
    ? []
    : ["-vf", `scale=${targetWidth}:${targetHeight}:flags=lanczos`];
  const inputArgs = [
    "-hide_banner", "-loglevel", "warning", "-y",
    "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", `${width}x${height}`,
    "-framerate", String(fps), "-i", "pipe:0",
  ];
  if (codec === "prores422") {
    return [
      ...inputArgs, ...scaleArgs, ...videoArgs, ...COLOR_ARGS,
      "-movflags", "+faststart", outputPath,
    ];
  }
  // 同サイズの png は ffmpeg を通さず直接書く（encodeRgbaPng）。サイズが違うときだけ
  // ffmpeg で scale した RGBA を stdout から受け、同じ encodeRgbaPng で書く。
  if (targetWidth === width && targetHeight === height) return null;
  return [
    ...inputArgs, ...scaleArgs, "-f", "rawvideo", "-pixel_format", "rgba", "pipe:1",
  ];
}

function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export function summarizeTiming(values) {
  const samples = values.filter((value) => Number.isFinite(value));
  return {
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    max: samples.length === 0 ? null : Math.max(...samples),
  };
}

/**
 * 読み戻し出口を開始する。codec が png で拡大縮小が不要なら ffmpeg は起動しない。
 *
 * write(rgba, frameNumber) は main の IPC ハンドラから順番に await され、戻るまでが
 * backpressure。finish({ readbackMs }) が page 側の読み戻し時間と main 側の pipe 時間を
 * まとめた統計を返す。
 */
export async function startReadbackSink({
  codec,
  command,
  outputPath,
  width,
  height,
  outputWidth = width,
  outputHeight = height,
  fps,
  quality = "high",
  encoder = undefined,
  queueDepth = 3,
  spawnImpl = spawn,
  mkdirImpl = mkdir,
  writeFileImpl = writeFile,
  env = process.env,
  pngEncodeWorkers = undefined,
} = {}) {
  assertReadbackSinkCodec(codec);
  const targetWidth = outputWidth ?? width;
  const targetHeight = outputHeight ?? height;
  const pipeMs = [];
  const encodeMs = [];
  // png の符号化は worker プールへ（契約 §13）。0 なら main 同期符号化（退避）。
  // prores422 はプールを使わないので workers 0 のまま。
  const requestedWorkers = pngEncodeWorkers ?? resolvePngEncodeWorkerCount({ env });
  let encodeWorkers = 0;
  const backpressure = { awaitCount: 0, totalWaitMs: 0, maxWaitMs: 0 };
  let frames = 0;
  let submitted = 0;
  let bytes = 0;
  let finished = null;
  let failure = null;

  const recordPipe = (started) => {
    const elapsed = performance.now() - started;
    pipeMs.push(elapsed);
    return elapsed;
  };

  const finalize = (readbackMs = []) => {
    finished ??= {
      codec,
      outputPath,
      frames,
      bytes,
      readbackMs: summarizeTiming(readbackMs),
      pipeMs: summarizeTiming(pipeMs),
      encodeMs: summarizeTiming(encodeMs),
      workers: encodeWorkers,
      backpressureWaits: backpressure.awaitCount,
    };
    return finished;
  };

  if (codec === "png" && targetWidth === width && targetHeight === height) {
    // capture 経路と同じ PNG エンコーダ。既定では encodeRgbaPng を worker プールで走らせ、
    // 書き込みは frameNumber 順。AKARI_PNG_ENCODE_WORKERS=0 のときだけ従来どおり main で
    // 1 コマずつ符号化して書き切ってから次の IPC に返す。
    await mkdirImpl(outputPath, { recursive: true });
    // OSR の ffmpeg image2（frame-%05d.png）に揃えて 1 始まり。capture 経路の
    // `frame-<n>.png`（0 始まり・検証専用）とは別の名前空間。
    const pngPath = (frameNumber) => join(outputPath, `frame-${String(frameNumber + 1).padStart(5, "0")}.png`);
    const frameBytes = width * height * 4;

    if (requestedWorkers === 0) {
      encodeWorkers = 0;
      return {
        codec,
        args: null,
        outputPath,
        async write(rgba, frameNumber) {
          if (!(rgba instanceof Uint8Array)) throw new Error("readback sink requires RGBA bytes");
          if (rgba.length !== frameBytes) {
            throw new Error(`readback sink frame is ${rgba.length} bytes; expected ${frameBytes}`);
          }
          if (frameNumber !== submitted) {
            throw new Error(`readback sink frame order mismatch: got ${frameNumber}, expected ${submitted}`);
          }
          submitted += 1;
          const started = performance.now();
          const encodeStarted = performance.now();
          const png = encodeRgbaPng(Buffer.from(rgba), targetWidth, targetHeight);
          encodeMs.push(performance.now() - encodeStarted);
          await writeFileImpl(pngPath(frameNumber), png);
          recordPipe(started);
          frames += 1;
          bytes += frameBytes;
          return { frameNumber, bytes: frameBytes };
        },
        async finish({ readbackMs = [] } = {}) { return finalize(readbackMs); },
        async abort(error) { failure ??= error ?? new Error("readback sink aborted"); throw failure; },
      };
    }

    encodeWorkers = requestedWorkers;
    const pool = createPngEncodePool({ workers: encodeWorkers, queueDepth });
    const writer = (async () => {
      for await (const frame of pool) {
        const started = performance.now();
        await writeFileImpl(pngPath(frame.frameNumber), frame.png);
        recordPipe(started);
        encodeMs.push(frame.encodeMs);
        frames += 1;
        bytes += frameBytes;
      }
    })();
    // 生成直後から拒否を捕捉する。finish() まで await されない Promise が未処理拒否になり、
    // Electron の main ごと落ちるのを防ぐ（E6）。元のエラーは finish() が投げ直す。
    void writer.catch(() => {});
    return {
      codec,
      args: null,
      outputPath,
      async write(rgba, frameNumber) {
        if (!(rgba instanceof Uint8Array)) throw new Error("readback sink requires RGBA bytes");
        if (rgba.length !== frameBytes) {
          throw new Error(`readback sink frame is ${rgba.length} bytes; expected ${frameBytes}`);
        }
        if (frameNumber !== submitted) {
          throw new Error(`readback sink frame order mismatch: got ${frameNumber}, expected ${submitted}`);
        }
        submitted += 1;
        // pool は単独バッファの RGBA を transfer で渡す（コピーしない）。戻り値の寸法は
        // transfer 後に読めないので先に取る。
        const transferredBytes = rgba.length;
        await pool.submit(frameNumber, rgba, targetWidth, targetHeight);
        return { frameNumber, bytes: transferredBytes };
      },
      async finish({ readbackMs = [] } = {}) {
        if (finished) return finished;
        if (failure) throw failure;
        try {
          await pool.close();
          await writer;
        } catch (error) {
          failure ??= error;
          await pool.abort(error).catch(() => {});
          throw failure;
        }
        return finalize(readbackMs);
      },
      async abort(error) {
        failure ??= error ?? new Error("readback sink aborted");
        await pool.abort(failure).catch(() => {});
        throw failure;
      },
    };
  }

  if (codec === "png") {
    // 出力サイズが違うときだけ ffmpeg で scale し、RGBA を stdout から受けて PNG 化する。
    await mkdirImpl(outputPath, { recursive: true });
    const args = buildReadbackSinkArgs({
      codec, width, height, outputWidth, outputHeight, fps, outputPath,
    });
    const child = spawnImpl(command, args, { stdio: ["pipe", "pipe", "pipe"] });
    let stderr = "";
    let childError = null;
    const queue = new BoundedAsyncQueue(queueDepth);
    const drainWaiters = new Set();
    child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
    const recordError = (error) => {
      childError ??= error;
      queue.close(childError);
      for (const waiter of [...drainWaiters]) {
        waiter.cleanup();
        waiter.reject(childError);
      }
      drainWaiters.clear();
    };
    child.once("error", recordError);
    child.stdin.once("error", recordError);
    const waitForDrain = () => {
      if (childError) return Promise.reject(childError);
      return new Promise((resolvePromise, rejectPromise) => {
        const waiter = {
          reject: rejectPromise,
          cleanup: () => child.stdin.off("drain", onDrain),
        };
        const onDrain = () => {
          drainWaiters.delete(waiter);
          resolvePromise();
        };
        drainWaiters.add(waiter);
        child.stdin.once("drain", onDrain);
      });
    };
    const closed = new Promise((resolvePromise) => child.once("close", (code, signal) => resolvePromise([code, signal])));
    const frameBytes = targetWidth * targetHeight * 4;
    encodeWorkers = requestedWorkers;
    const pool = createPngEncodePool({ workers: encodeWorkers, queueDepth });
    const pngPath = (frameNumber) => join(outputPath, `frame-${String(frameNumber + 1).padStart(5, "0")}.png`);
    const pipeWriter = (async () => {
      for await (const frame of queue) {
        const started = performance.now();
        await writeWithDrain(child.stdin, frame, backpressure, { getError: () => childError, waitForDrain });
        recordPipe(started);
      }
      child.stdin.end();
    })();
    void pipeWriter.catch(() => {});
    const frameWriter = (async () => {
      for await (const frame of pool) {
        const started = performance.now();
        await writeFileImpl(pngPath(frame.frameNumber), frame.png);
        recordPipe(started);
        encodeMs.push(frame.encodeMs);
        frames += 1;
        bytes += frameBytes;
      }
    })();
    void frameWriter.catch(() => {});
    const reader = (async () => {
      let buffer = Buffer.alloc(0);
      let frameNumber = 0;
      for await (const chunk of child.stdout) {
        buffer = buffer.length === 0 ? chunk : Buffer.concat([buffer, chunk]);
        while (buffer.length >= frameBytes) {
          const frame = buffer.subarray(0, frameBytes);
          buffer = buffer.subarray(frameBytes);
          await pool.submit(frameNumber, frame, targetWidth, targetHeight);
          frameNumber += 1;
        }
      }
      if (buffer.length !== 0) {
        throw new Error(`readback sink received a partial frame (${buffer.length} bytes)`);
      }
    })();
    void reader.catch(() => {});
    return {
      codec,
      args,
      outputPath,
      async write(rgba, frameNumber) {
        if (frameNumber !== submitted) {
          throw new Error(`readback sink frame order mismatch: got ${frameNumber}, expected ${submitted}`);
        }
        if (rgba.length !== width * height * 4) {
          throw new Error(`readback sink frame is ${rgba.length} bytes; expected ${width * height * 4}`);
        }
        submitted += 1;
        const transferredBytes = rgba.length;
        await queue.push(Buffer.from(rgba));
        return { frameNumber, bytes: transferredBytes };
      },
      async finish({ readbackMs = [] } = {}) {
        if (finished) return finished;
        if (failure) throw failure;
        queue.close();
        try {
          await pipeWriter;
          await reader;
          await pool.close();
          await frameWriter;
        } catch (error) {
          failure ??= error;
          child.stdin.destroy();
          child.kill("SIGTERM");
          await pool.abort(error).catch(() => {});
          throw failure;
        }
        const [code, signal] = await closed;
        if (childError) throw childError;
        if (code !== 0) throw new Error(`ffmpeg readback sink exited ${code} (${signal ?? "no signal"}): ${stderr.trim()}`);
        return finalize(readbackMs);
      },
      async abort(error) {
        failure ??= error ?? new Error("readback sink aborted");
        queue.close(failure);
        child.stdin.destroy();
        child.kill("SIGTERM");
        await pool.abort(failure).catch(() => {});
        throw failure;
      },
    };
  }

  // prores422: osr-export と同じ rawvideo パイプ + bounded queue + drain。
  const { args: videoArgs } = resolveOsrVideoEncodeArgs({ quality, encoder, codec, ffmpegCommand: command });
  const args = buildReadbackSinkArgs({
    codec, width, height, outputWidth, outputHeight, fps, videoArgs, outputPath,
  });
  await mkdirImpl(dirname(outputPath), { recursive: true });
  const child = spawnImpl(command, args, { stdio: ["pipe", "ignore", "pipe"] });
  let stderr = "";
  let childError = null;
  const queue = new BoundedAsyncQueue(queueDepth);
  const drainWaiters = new Set();
  child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
  const recordError = (error) => {
    childError ??= error;
    queue.close(childError);
    for (const waiter of [...drainWaiters]) {
      waiter.cleanup();
      waiter.reject(childError);
    }
    drainWaiters.clear();
  };
  child.once("error", recordError);
  child.stdin.once("error", recordError);
  const waitForDrain = () => {
    if (childError) return Promise.reject(childError);
    return new Promise((resolvePromise, rejectPromise) => {
      const waiter = {
        reject: rejectPromise,
        cleanup: () => child.stdin.off("drain", onDrain),
      };
      const onDrain = () => {
        drainWaiters.delete(waiter);
        resolvePromise();
      };
      drainWaiters.add(waiter);
      child.stdin.once("drain", onDrain);
    });
  };
  const closed = new Promise((resolvePromise) => child.once("close", (code, signal) => resolvePromise([code, signal])));
  const writer = (async () => {
    for await (const frame of queue) {
      const started = performance.now();
      await writeWithDrain(child.stdin, frame, backpressure, { getError: () => childError, waitForDrain });
      recordPipe(started);
    }
    child.stdin.end();
  })();
  void writer.catch(() => {});
  return {
    codec,
    args,
    outputPath,
    async write(rgba, frameNumber) {
      if (!(rgba instanceof Uint8Array)) throw new Error("readback sink requires RGBA bytes");
      if (rgba.length !== width * height * 4) {
        throw new Error(`readback sink frame is ${rgba.length} bytes; expected ${width * height * 4}`);
      }
      if (frameNumber !== submitted) {
        throw new Error(`readback sink frame order mismatch: got ${frameNumber}, expected ${submitted}`);
      }
      submitted += 1;
      await queue.push(Buffer.from(rgba));
      frames += 1;
      bytes += rgba.length;
      return { frameNumber, bytes: rgba.length };
    },
    async finish({ readbackMs = [] } = {}) {
      if (finished) return finished;
      if (failure) throw failure;
      queue.close();
      try {
        await writer;
      } catch (error) {
        failure ??= error;
        throw failure;
      }
      const [code, signal] = await closed;
      if (childError) throw childError;
      if (code !== 0) throw new Error(`ffmpeg readback sink exited ${code} (${signal ?? "no signal"}): ${stderr.trim()}`);
      return finalize(readbackMs);
    },
    async abort(error) {
      failure ??= error ?? new Error("readback sink aborted");
      queue.close(failure);
      child.stdin.destroy();
      child.kill("SIGTERM");
      throw failure;
    },
  };
}
