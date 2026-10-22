// 契約 v0 §3 規律 4 の証明: 表の ready: "async" はランタイムの inspect().status が
// "ready" になるまで待つ。error は即 throw（three は threeError の marker を保つ）、
// ready にならないときは timeout で失敗する。タイマーは注入して決定的に試す。
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { MessageChannel } from "node:worker_threads";

import { runtimeTable } from "../../overlay-runtime/runtimes.mjs";

const source = await readFile(new URL("../src/page-runtime.js", import.meta.url), "utf8");

function loadHelpers() {
  const channel = new MessageChannel();
  const window = { __AKARI_GPU_CONFIG__: {}, AkariFrameEngine: {} };
  vm.runInNewContext(source, {
    window,
    MessageChannel: class { constructor() { return channel; } },
    console: { warn() {} },
    setTimeout,
    clearTimeout,
    performance,
    document: {
      getElementById() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
    },
  });
  return { helpers: window.__akariGpuDomInternals, channel };
}

const { helpers, channel } = loadHelpers();
channel.port1.close();
channel.port2.close();

function clocked(options = {}) {
  let nowMs = 0;
  return {
    options: {
      timeoutMs: 100,
      now: () => nowMs,
      sleep: async () => { nowMs += 25; },
      ...options,
    },
    advance: (ms) => { nowMs += ms; },
    now: () => nowMs,
  };
}

test("the table only waits for ready: async entries", () => {
  assert.equal(helpers.runtimeWaitsForReady({ ready: "async" }), true);
  assert.equal(helpers.runtimeWaitsForReady({ ready: "sync" }), false);
  assert.equal(helpers.runtimeWaitsForReady({}), false);
  // タイムアウトの既定は 30 秒。env 由来の config は正の整数だけ受ける。
  assert.equal(helpers.runtimeReadyTimeout({}), 30_000);
  assert.equal(helpers.runtimeReadyTimeout({ runtimeReadyTimeoutMs: 5_000 }), 5_000);
  assert.equal(helpers.runtimeReadyTimeout({ runtimeReadyTimeoutMs: "broken" }), 30_000);
});

test("async: keeps polling inspect() until status is ready", async () => {
  const clock = clocked();
  const statuses = ["loading", "loading", "ready"];
  const calls = [];
  const runtime = {
    inspect() {
      const status = statuses[Math.min(calls.length, statuses.length - 1)];
      calls.push(status);
      return { status };
    },
  };
  const waited = await helpers.waitForRuntimeReady(
    { id: "three" }, runtime, { container: {}, overlayId: "o1" }, clock.options,
  );
  assert.deepEqual(calls, ["loading", "loading", "ready"]);
  assert.equal(waited, 50);
});

test("error: throws immediately with the runtime and overlay id", async () => {
  const runtime = {
    inspect: () => ({ status: "error", error: { name: "LoadError", message: "glTF is broken" } }),
  };
  await assert.rejects(
    helpers.waitForRuntimeReady(
      { id: "three" }, runtime, { container: {}, overlayId: "scene-1" }, clocked().options),
    (error) => {
      assert.match(error.message, /3D overlay scene-1 failed to initialize: threeRuntime status=error: glTF is broken/u);
      assert.deepEqual(
        JSON.parse(JSON.stringify(error.threeError)),
        { overlayId: "scene-1", name: "LoadError", message: "glTF is broken" },
      );
      return true;
    },
  );
  // three 以外は固有プロパティを付けない（run.json の threeError は three 専用のまま）。
  await assert.rejects(
    helpers.waitForRuntimeReady(
      { id: "noopAsync" }, runtime, { container: {}, overlayId: "part-1" }, clocked().options),
    (error) => {
      assert.match(error.message, /runtime noopAsync overlay part-1 failed to initialize: noopAsyncRuntime status=error/u);
      assert.equal(error.threeError, undefined);
      return true;
    },
  );
});

test("timeout: fails when inspect() never becomes ready", async () => {
  const runtime = { inspect: () => ({ status: "loading" }) };
  await assert.rejects(
    helpers.waitForRuntimeReady(
      { id: "three" }, runtime, { container: {}, overlayId: "scene-2" }, clocked().options),
    /3D overlay scene-2 did not become ready within 100ms \(runtime three\)/u,
  );
});

test("unexpected status: fails closed instead of reusing the last frame", async () => {
  const runtime = { inspect: () => ({ status: "missing" }) };
  await assert.rejects(
    helpers.waitForRuntimeReady(
      { id: "three" }, runtime, { container: {}, overlayId: "scene-3" }, clocked().options),
    /unexpected threeRuntime status=missing/u,
  );
});

test("every product runtime except three is ready: sync", () => {
  const table = runtimeTable();
  assert.deepEqual(
    table.filter((entry) => entry.ready === "async").map((entry) => entry.id),
    ["three"],
  );
});