// png 出口の符号化を main から worker_threads のプールへ移す（契約 §13・Station 7-c）。
//
// 符号化器は capture 経路と同じ osr-export/src/png.mjs の encodeRgbaPng のまま。変えるのは
// 「どこで走るか」だけなので、main で符号化しても worker で符号化しても出力バイト列は同一。
// 書き込み順は完成順ではなく投入順（frameNumber 順）で、in-flight 上限は
// 「プール数 + queueDepth」= readback sink の bounded queue と同じ背圧。
//
// このファイル自身が worker の入口でもある（isMainThread で分岐）。worker は同じ
// encodeRgbaPng を import し、RGBA を転送で受け取って PNG bytes を転送で返す。
import { availableParallelism } from "node:os";
import { isMainThread, parentPort, Worker } from "node:worker_threads";

import { encodeRgbaPng } from "../../osr-export/src/png.mjs";

const DEFAULT_MAX_WORKERS = 4;
const WORKER_URL = new URL("./png-encode-pool.mjs", import.meta.url);

if (!isMainThread && parentPort) {
  parentPort.on("message", (message) => {
    if (message?.type === "close") {
      parentPort.close();
      return;
    }
    const { id, frameNumber, rgba, width, height } = message ?? {};
    const started = performance.now();
    try {
      const view = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
      const png = encodeRgbaPng(view, width, height);
      const encodeMs = performance.now() - started;
      // Buffer の小さい確保は共有プール上の ArrayBuffer を指すことがあり transfer できない。
      // PNG は圧縮後で小さいので、専用の ArrayBuffer へ写してから転送する。
      const out = new Uint8Array(png.byteLength);
      out.set(png);
      parentPort.postMessage({ id, frameNumber, png: out, encodeMs }, [out.buffer]);
    } catch (error) {
      parentPort.postMessage({
        id,
        frameNumber,
        error: {
          name: error?.name ?? "Error",
          message: error?.message ?? String(error),
          stack: error?.stack ?? null,
        },
      });
    }
  });
}

/**
 * 既定の worker 数 = min(availableParallelism() - 1, 4)、最低 1。
 * `AKARI_PNG_ENCODE_WORKERS=0` で main 同期符号化（worker を作らない）。
 */
export function resolvePngEncodeWorkerCount({ env = process.env, availableParallelismImpl = availableParallelism } = {}) {
  let parallelism = 1;
  try {
    parallelism = Number(availableParallelismImpl());
  } catch {
    parallelism = 1;
  }
  if (!Number.isInteger(parallelism) || parallelism < 1) parallelism = 1;
  const maximum = Math.max(1, Math.min(parallelism - 1, DEFAULT_MAX_WORKERS));
  const raw = env?.AKARI_PNG_ENCODE_WORKERS;
  if (raw === undefined || raw === null || raw === "") return maximum;
  const requested = Number.parseInt(String(raw), 10);
  if (!Number.isInteger(requested) || requested < 0) return maximum;
  return Math.min(requested, maximum);
}

export function createPngEncodePool({
  workers,
  queueDepth = 3,
  env = process.env,
  workerFactory = null,
  availableParallelismImpl = availableParallelism,
} = {}) {
  const workerCount = workers ?? resolvePngEncodeWorkerCount({ env, availableParallelismImpl });
  if (!Number.isInteger(workerCount) || workerCount < 0) {
    throw new RangeError("png encode worker count must be a non-negative integer");
  }
  if (!Number.isInteger(queueDepth) || queueDepth < 1) {
    throw new RangeError("png encode queue depth must be a positive integer");
  }
  return new PngEncodePool(workerCount, queueDepth, workerFactory);
}

function transferableView(bytes) {
  // 単独で確保された RGBA（sink の受け取りバッファ）はそのまま転送する。ffmpeg stdout の
  // ように他フレームと ArrayBuffer を共有しているビューだけ、境界を切り出してコピーする。
  if (bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) return bytes;
  return new Uint8Array(bytes);
}

class PngEncodePool {
  constructor(workerCount, queueDepth, workerFactory) {
    this.workers = workerCount;
    this.queueDepth = queueDepth;
    this.maxInFlight = workerCount + queueDepth;
    this.workerFactory = workerFactory ?? (() => new Worker(WORKER_URL));
    this.workerHandles = [];
    this.idle = [];
    this.tasks = [];
    this.completed = new Map();
    this.order = [];
    this.readIndex = 0;
    this.active = 0;
    this.nextId = 0;
    this.encodeMs = [];
    this.submitWaiters = [];
    this.readWaiters = [];
    this.drainWaiters = [];
    this.closed = false;
    this.terminated = false;
    this.failure = null;
  }

  async submit(frameNumber, rgba, width, height) {
    if (!Number.isInteger(frameNumber) || frameNumber < 0) {
      throw new TypeError("png encode frame number must be a non-negative integer");
    }
    if (!(rgba instanceof Uint8Array)) throw new TypeError("png encode requires RGBA bytes");
    if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
      throw new TypeError("png encode dimensions must be positive integers");
    }
    if (rgba.length !== width * height * 4) {
      throw new RangeError(`png encode frame is ${rgba.length} bytes; expected ${width * height * 4}`);
    }
    if (this.failure) throw this.failure;
    if (this.closed) throw new Error("png encode pool is closed");
    while (this.active >= this.maxInFlight) {
      if (this.failure) throw this.failure;
      if (this.closed) throw new Error("png encode pool is closed");
      await new Promise((resolvePromise) => this.submitWaiters.push(resolvePromise));
    }
    if (this.failure) throw this.failure;
    if (this.closed) throw new Error("png encode pool is closed");

    this.active += 1;
    this.order.push(frameNumber);

    if (this.workers === 0) {
      const started = performance.now();
      try {
        const png = encodeRgbaPng(transferableView(rgba), width, height);
        this.complete(frameNumber, png, performance.now() - started);
      } catch (error) {
        this.fail(error);
        throw error;
      }
      return;
    }

    this.ensureWorkers();
    this.tasks.push({ id: this.nextId, frameNumber, rgba, width, height });
    this.nextId += 1;
    this.dispatch();
  }

  async *[Symbol.asyncIterator]() {
    while (true) {
      const next = await this.readNext();
      if (next.done) return;
      yield next.value;
    }
  }

  async readNext() {
    while (true) {
      if (this.readIndex < this.order.length) {
        const frameNumber = this.order[this.readIndex];
        if (this.completed.has(frameNumber)) {
          const entry = this.completed.get(frameNumber);
          this.completed.delete(frameNumber);
          this.readIndex += 1;
          return { value: { frameNumber, png: entry.png, encodeMs: entry.encodeMs }, done: false };
        }
      }
      if (this.failure) throw this.failure;
      if (this.closed && this.active === 0 && this.readIndex >= this.order.length) {
        return { value: undefined, done: true };
      }
      await new Promise((resolvePromise) => this.readWaiters.push(resolvePromise));
    }
  }

  ensureWorkers() {
    if (this.workerHandles.length > 0 || this.workers === 0) return;
    for (let index = 0; index < this.workers; index += 1) {
      const worker = this.workerFactory();
      worker.on("message", (message) => this.onMessage(worker, message));
      worker.on("error", (error) => this.fail(error));
      worker.on("exit", (code) => {
        if (!this.terminated && !this.failure) {
          this.fail(new Error(`png encode worker exited with code ${code}`));
        }
      });
      this.workerHandles.push(worker);
      this.idle.push(worker);
    }
    this.dispatch();
  }

  dispatch() {
    if (this.failure) return;
    while (this.tasks.length > 0 && this.idle.length > 0) {
      const worker = this.idle.shift();
      const task = this.tasks.shift();
      let view = transferableView(task.rgba);
      try {
        try {
          worker.postMessage(
            { id: task.id, frameNumber: task.frameNumber, rgba: view, width: task.width, height: task.height },
            [view.buffer],
          );
        } catch (error) {
          // Node の Buffer プールは transfer できない ArrayBuffer を指すことがある。その場合だけ
          // 専用バッファへ写して 1 度やり直す（転送失敗は worker の失敗ではない）。
          if (error?.name !== "DataCloneError") throw error;
          const copy = new Uint8Array(task.rgba.byteLength);
          copy.set(task.rgba);
          view = copy;
          worker.postMessage(
            { id: task.id, frameNumber: task.frameNumber, rgba: view, width: task.width, height: task.height },
            [view.buffer],
          );
        }
      } catch (error) {
        this.idle.unshift(worker);
        this.fail(error);
        return;
      }
      task.rgba = null;
    }
  }

  onMessage(worker, message) {
    if (this.failure || this.terminated) return;
    this.idle.push(worker);
    if (message?.error) {
      const detail = message.error.message ?? String(message.error);
      const error = new Error(`png encode worker failed at frame ${message.frameNumber}: ${detail}`);
      if (message.error.stack) error.stack = `${error.message}\n${message.error.stack}`;
      this.fail(error);
      return;
    }
    const png = Buffer.from(message.png.buffer, message.png.byteOffset, message.png.byteLength);
    this.complete(message.frameNumber, png, message.encodeMs);
    this.dispatch();
  }

  complete(frameNumber, png, encodeMs) {
    if (Number.isFinite(encodeMs)) this.encodeMs.push(encodeMs);
    this.completed.set(frameNumber, { png, encodeMs });
    this.active = Math.max(0, this.active - 1);
    this.wakeReaders();
    this.submitWaiters.shift()?.();
    if (this.active === 0) {
      for (const resolvePromise of this.drainWaiters.splice(0)) resolvePromise();
    }
  }

  wakeReaders() {
    for (const resolvePromise of this.readWaiters.splice(0)) resolvePromise();
  }

  fail(error) {
    if (this.failure) return;
    this.failure = error instanceof Error ? error : new Error(String(error));
    this.tasks.length = 0;
    this.active = 0;
    for (const resolvePromise of this.submitWaiters.splice(0)) resolvePromise();
    for (const resolvePromise of this.drainWaiters.splice(0)) resolvePromise();
    this.wakeReaders();
  }

  async drained() {
    if (this.active === 0) return;
    await new Promise((resolvePromise) => this.drainWaiters.push(resolvePromise));
  }

  async close() {
    this.closed = true;
    this.wakeReaders();
    await this.drained();
    await this.terminateWorkers();
    if (this.failure) throw this.failure;
  }

  async finish() {
    await this.close();
    return { workers: this.workers, encodeMs: [...this.encodeMs] };
  }

  async abort(error) {
    this.fail(error ?? new Error("png encode pool aborted"));
    await this.terminateWorkers();
    throw this.failure;
  }

  async terminateWorkers() {
    if (this.terminated) return;
    this.terminated = true;
    const handles = this.workerHandles.splice(0);
    this.idle.length = 0;
    await Promise.all(handles.map(async (worker) => {
      try {
        worker.postMessage({ type: "close" });
      } catch {
        // already gone
      }
      try {
        await worker.terminate?.();
      } catch {
        // already gone
      }
    }));
  }
}
