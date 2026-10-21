import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";

import { installVirtualClock, virtualClockScript } from "../src/virtual-clock.js";

const EPOCH = 1_700_000_000_000;

function fakeWindow() {
  const target = {
    performance: { now: () => -1 },
    Date,
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    setTimeout() {},
    clearTimeout() {},
    setInterval() {},
    clearInterval() {},
    addEventListener() {},
    eval: (code) => (0, eval)(code),
  };
  return target;
}

test("virtual clock keeps timer order and registration order at the same deadline", () => {
  const window = fakeWindow();
  const clock = installVirtualClock(window, { fps: 30 });
  const order = [];
  window.setTimeout(() => order.push("late"), 10);
  window.setTimeout(() => order.push("first"), 10);
  window.setTimeout(() => order.push("early"), 5);
  clock.seek(15);
  assert.deepEqual(order, ["early", "late", "first"]);
  assert.equal(clock.now(), 15);
});

test("virtual clock reloads intervals and fires rAF with timestamp = now", () => {
  const window = fakeWindow();
  const clock = installVirtualClock(window, { fps: 30 });
  let intervals = 0;
  window.setInterval(() => { intervals += 1; }, 5);
  let timestamp = -1;
  let nowDuringCallback = -1;
  window.requestAnimationFrame((time) => {
    timestamp = time;
    nowDuringCallback = clock.now();
  });
  clock.seek(20);
  assert.equal(intervals, 4);
  assert.equal(timestamp, 20);
  assert.equal(timestamp, nowDuringCallback);
});

test("virtual clock treats a rewind as a counted no-op", () => {
  const window = fakeWindow();
  const clock = installVirtualClock(window, { fps: 30 });
  clock.seek(100);
  const before = clock.now();
  const stats = clock.seek(50);
  assert.equal(stats.rewinds, 1);
  assert.equal(clock.now(), before);
  assert.equal(clock.stats().rewinds, 1);
});

test("virtual clock pins Date and performance to epoch + now", () => {
  const window = fakeWindow();
  const clock = installVirtualClock(window, { fps: 30 });
  clock.seek(12);
  assert.equal(window.Date.now(), EPOCH + 12);
  assert.equal(new window.Date().getTime(), EPOCH + 12);
  assert.equal(window.performance.now(), 12);
  assert.equal(new window.Date(0).getTime(), 0);
});

test("virtual clock records callback errors and keeps seeking", () => {
  const window = fakeWindow();
  const clock = installVirtualClock(window, { fps: 30 });
  const seen = [];
  window.setTimeout(() => { throw new Error("boom"); }, 0);
  window.setTimeout(() => seen.push("after"), 0);
  clock.seek(10);
  assert.deepEqual(seen, ["after"]);
  const stats = clock.stats();
  assert.equal(stats.errors.length, 1);
  assert.match(stats.errors[0], /boom/u);
});

test("virtual clock script installs the same clock inside an iframe-like window", () => {
  const window = fakeWindow();
  const context = vm.createContext({ window, console });
  vm.runInContext(virtualClockScript({ fps: 30 }), context);
  assert.equal(typeof window.__akariClock.seek, "function");
  let ticks = 0;
  window.requestAnimationFrame(() => { ticks += 1; });
  window.__akariClock.seek(1000 / 30);
  assert.equal(ticks, 1);
  assert.equal(window.__akariClock.now(), 1000 / 30);
});
