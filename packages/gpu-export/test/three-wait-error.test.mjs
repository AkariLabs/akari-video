import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

const pageRuntimeSource = readFileSync(
  join(import.meta.dirname, "..", "src", "page-runtime.js"),
  "utf8",
);

function loadWaitForRuntimeReady() {
  const start = pageRuntimeSource.indexOf("async function waitForRuntimeReady");
  const end = pageRuntimeSource.indexOf("\n  function summarize", start);
  assert.ok(start >= 0 && end > start, "waitForRuntimeReady must stay in page-runtime.js");
  const functionSource = pageRuntimeSource.slice(start, end);
  const factory = vm.runInNewContext(
    `(function (performance) { const runtimeErrorLabel = (entry) => entry.id === "three" ? "3D overlay" : "runtime " + entry.id + " overlay"; ${functionSource}; return waitForRuntimeReady; })`,
    {},
  );
  return factory(performance);
}

// タイマーは注入し、ready / error の判定だけを決定的に見る（契約 §3 規律 4 の three 経路）。
const READY_OPTIONS = { now: () => 0, sleep: async () => {}, timeoutMs: 30_000 };

test("GPU 3D init failure carries the threeRuntime reason into the thrown error", async () => {
  const wait = loadWaitForRuntimeReady();
  const reason = "3D overlay fragment は単一ルートである必要があります";
  const threeRuntime = { inspect: () => ({ status: "error", error: { name: "Error", message: reason } }) };
  await assert.rejects(
    wait({ id: "three" }, threeRuntime, { container: {}, overlayId: "t1" }, READY_OPTIONS),
    (error) => {
      assert.match(error.message, /3D overlay t1 failed to initialize: threeRuntime status=error/u);
      assert.match(error.message, /単一ルートである必要があります/u);
      assert.deepEqual(JSON.parse(JSON.stringify(error.threeError)), { overlayId: "t1", name: "Error", message: reason });
      return true;
    },
  );
});

test("GPU 3D readiness still resolves when threeRuntime is ready", async () => {
  const wait = loadWaitForRuntimeReady();
  await wait({ id: "three" }, { inspect: () => ({ status: "ready" }) }, { container: {}, overlayId: "t1" }, READY_OPTIONS);
});
