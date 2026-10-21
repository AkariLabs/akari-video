import assert from "node:assert/strict";
import test from "node:test";

import { encodeRgbaPng } from "../../osr-export/src/png.mjs";
import {
  createPngEncodePool,
  resolvePngEncodeWorkerCount,
} from "../src/png-encode-pool.mjs";

const WIDTH = 96;
const HEIGHT = 48;

function frame(seed) {
  const rgba = Buffer.alloc(WIDTH * HEIGHT * 4);
  for (let index = 0; index < rgba.length; index += 1) {
    rgba[index] = (index * 31 + seed * 17) % 251;
  }
  return rgba;
}

// 完成順を制御するための worker 代役。postMessage を受けただけでは応答しない。
function createFakeWorker() {
  const listeners = { message: [], error: [], exit: [] };
  const sent = [];
  return {
    sent,
    on(event, callback) { listeners[event].push(callback); },
    postMessage(message, transfer) { sent.push({ message, transfer }); },
    emit(event, value) { for (const callback of listeners[event]) callback(value); },
    async terminate() { return 0; },
  };
}

function fakeWorkers(count) {
  const workers = Array.from({ length: count }, () => createFakeWorker());
  let next = 0;
  return {
    workers,
    factory: () => {
      const worker = workers[next];
      next += 1;
      return worker;
    },
  };
}

function respond(worker, message, png = new Uint8Array([message.frameNumber])) {
  worker.emit("message", {
    id: message.id,
    frameNumber: message.frameNumber,
    png,
    encodeMs: 1,
  });
}

test("worker count defaults to min(parallelism-1, 4) with a floor of 1 and honors AKARI_PNG_ENCODE_WORKERS=0", () => {
  assert.equal(resolvePngEncodeWorkerCount({ env: {}, availableParallelismImpl: () => 10 }), 4);
  assert.equal(resolvePngEncodeWorkerCount({ env: {}, availableParallelismImpl: () => 3 }), 2);
  assert.equal(resolvePngEncodeWorkerCount({ env: {}, availableParallelismImpl: () => 1 }), 1);
  assert.equal(resolvePngEncodeWorkerCount({
    env: { AKARI_PNG_ENCODE_WORKERS: "0" }, availableParallelismImpl: () => 10,
  }), 0);
  assert.equal(resolvePngEncodeWorkerCount({
    env: { AKARI_PNG_ENCODE_WORKERS: "2" }, availableParallelismImpl: () => 10,
  }), 2);
  // 上限（並列度 - 1・最大 4）を超える要求は丸める。
  assert.equal(resolvePngEncodeWorkerCount({
    env: { AKARI_PNG_ENCODE_WORKERS: "99" }, availableParallelismImpl: () => 10,
  }), 4);
});

test("main-thread and worker encoding produce byte-identical PNGs", async () => {
  const frames = [frame(0), frame(1), frame(2), frame(3)];
  const expected = frames.map((rgba) => encodeRgbaPng(Buffer.from(rgba), WIDTH, HEIGHT));

  const mainPool = createPngEncodePool({ workers: 0 });
  for (const [index, rgba] of frames.entries()) {
    await mainPool.submit(index, Buffer.from(rgba), WIDTH, HEIGHT);
  }
  await mainPool.close();
  const mainPngs = [];
  for await (const result of mainPool) mainPngs.push(result);
  assert.deepEqual(mainPngs.map((entry) => entry.frameNumber), [0, 1, 2, 3]);
  for (const [index, entry] of mainPngs.entries()) {
    assert.ok(entry.png.equals(expected[index]), `main png differs at frame ${index}`);
    assert.ok(Number.isFinite(entry.encodeMs));
  }

  const workerPool = createPngEncodePool({ workers: 2, queueDepth: 2 });
  for (const [index, rgba] of frames.entries()) {
    await workerPool.submit(index, Buffer.from(rgba), WIDTH, HEIGHT);
  }
  await workerPool.close();
  const workerPngs = [];
  for await (const result of workerPool) workerPngs.push(result);
  assert.deepEqual(workerPngs.map((entry) => entry.frameNumber), [0, 1, 2, 3]);
  for (const [index, entry] of workerPngs.entries()) {
    assert.ok(entry.png.equals(expected[index]), `worker png differs at frame ${index}`);
    assert.ok(entry.png.equals(mainPngs[index].png), `main and worker png differ at frame ${index}`);
    assert.ok(Number.isFinite(entry.encodeMs));
  }
  assert.equal(workerPool.workers, 2);
});

test("writes are delivered in frameNumber order even when workers finish out of order", async () => {
  const fake = fakeWorkers(2);
  const pool = createPngEncodePool({ workers: 2, queueDepth: 1, workerFactory: fake.factory });
  const collected = (async () => {
    const order = [];
    for await (const result of pool) order.push(result.frameNumber);
    return order;
  })();

  await pool.submit(0, Buffer.from(frame(0)), WIDTH, HEIGHT);
  await pool.submit(1, Buffer.from(frame(1)), WIDTH, HEIGHT);
  await pool.submit(2, Buffer.from(frame(2)), WIDTH, HEIGHT);
  const fourth = pool.submit(3, Buffer.from(frame(3)), WIDTH, HEIGHT);

  const [firstWorker, secondWorker] = fake.workers;
  assert.equal(firstWorker.sent[0]?.message.frameNumber, 0);
  assert.equal(secondWorker.sent[0]?.message.frameNumber, 1);
  // frame 1 が frame 0 より先に「完成」する。
  respond(secondWorker, secondWorker.sent[0].message);
  await fourth;
  respond(firstWorker, firstWorker.sent[0].message);
  // 残り（frame 2 は空いた second、frame 3 は first）。
  respond(secondWorker, secondWorker.sent.at(-1).message);
  respond(firstWorker, firstWorker.sent.at(-1).message);
  await pool.close();
  assert.deepEqual(await collected, [0, 1, 2, 3]);
});

test("in-flight is bounded by workers + queueDepth", async () => {
  const fake = fakeWorkers(2);
  const pool = createPngEncodePool({ workers: 2, queueDepth: 2, workerFactory: fake.factory });
  for (let index = 0; index < 4; index += 1) {
    await pool.submit(index, Buffer.from(frame(index)), WIDTH, HEIGHT);
  }
  let fifthResolved = false;
  const fifth = pool.submit(4, Buffer.from(frame(4)), WIDTH, HEIGHT).then(() => { fifthResolved = true; });
  await new Promise((resolvePromise) => setImmediate(resolvePromise));
  assert.equal(fifthResolved, false, "the fifth frame must wait for a completion at maxInFlight=4");

  // 1 コマ完成させると枠が空き、5 コマ目が投入される。
  const firstMessages = fake.workers.map((worker) => worker.sent[0].message);
  respond(fake.workers[0], firstMessages[0]);
  await fifth;
  assert.equal(fifthResolved, true);

  const responded = new Set([0]);
  for (let pass = 0; pass < 3; pass += 1) {
    for (const worker of fake.workers) {
      for (const entry of worker.sent) {
        if (responded.has(entry.message.frameNumber)) continue;
        responded.add(entry.message.frameNumber);
        respond(worker, entry.message);
      }
    }
    await new Promise((resolvePromise) => setImmediate(resolvePromise));
  }
  assert.deepEqual([...responded].sort((left, right) => left - right), [0, 1, 2, 3, 4]);
  await pool.close();
  assert.equal(pool.maxInFlight, 4);
  assert.equal(pool.workers, 2);
});

test("AKARI_PNG_ENCODE_WORKERS=0 encodes on the main thread and creates no worker", async () => {
  let created = 0;
  const pool = createPngEncodePool({
    env: { AKARI_PNG_ENCODE_WORKERS: "0" },
    workerFactory: () => { created += 1; throw new Error("worker must not be created"); },
  });
  assert.equal(pool.workers, 0);
  const expected = encodeRgbaPng(Buffer.from(frame(0)), WIDTH, HEIGHT);
  await pool.submit(0, Buffer.from(frame(0)), WIDTH, HEIGHT);
  await pool.close();
  const results = [];
  for await (const entry of pool) results.push(entry);
  assert.equal(created, 0);
  assert.ok(results[0].png.equals(expected));
});

test("a worker failure rejects the export instead of silently falling back to main", async () => {
  const fake = fakeWorkers(1);
  const pool = createPngEncodePool({ workers: 1, queueDepth: 1, workerFactory: fake.factory });
  await pool.submit(0, Buffer.from(frame(0)), WIDTH, HEIGHT);
  const collected = (async () => {
    for await (const entry of pool) void entry;
  })();
  fake.workers[0].emit("error", new Error("worker exploded"));
  await assert.rejects(collected, /worker exploded/u);
  await assert.rejects(pool.close(), /worker exploded/u);
  await assert.rejects(pool.submit(1, Buffer.from(frame(1)), WIDTH, HEIGHT), /worker exploded/u);
});

test("a worker reporting an encode error rejects with the frame number and reason", async () => {
  const fake = fakeWorkers(1);
  const pool = createPngEncodePool({ workers: 1, queueDepth: 1, workerFactory: fake.factory });
  await pool.submit(0, Buffer.from(frame(0)), WIDTH, HEIGHT);
  const collected = (async () => {
    for await (const entry of pool) void entry;
  })();
  fake.workers[0].emit("message", {
    id: 0,
    frameNumber: 0,
    error: { message: "bad pixels" },
  });
  await assert.rejects(collected, /frame 0: bad pixels/u);
});
