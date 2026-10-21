import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import vm from "node:vm";

async function internals() {
  const source = await readFile(join(import.meta.dirname, "..", "src", "page-runtime.js"), "utf8");
  const window = { __AKARI_GPU_CONFIG__: {}, AkariFrameEngine: null, akariGpu: null };
  class FakeMessageChannel {
    constructor() {
      this.port1 = {};
      this.port2 = { postMessage() {} };
    }
  }
  vm.runInNewContext(source, { window, MessageChannel: FakeMessageChannel, console, setTimeout, clearTimeout, performance });
  return window.__akariGpuDomInternals;
}

test("DOM sentinel colors are deterministic", async () => {
  const value = await internals();
  assert.deepEqual([...value.sentinelColor(0)], [16, 53, 89]);
  assert.deepEqual([...value.sentinelColor(17)], [33, 138, 52]);
  assert.deepEqual([...value.sentinelColor(223)], [239, 48, 78]);
});

test("DOM settle policy follows requestPaint availability", async () => {
  const value = await internals();
  assert.equal(value.chooseSettlePolicy({ requestPaint() {} }), "raf2-paint-event");
  assert.equal(value.chooseSettlePolicy({}), "sync-layout");
});

test("DOM activity and cross-kind draw order use track z then declaration indexes", async () => {
  const value = await internals();
  const run = { runId: "dom-0", z: 1, index: 1, entries: [{ start: 1, duration: 2 }] };
  assert.equal(value.runActiveAt(run, 0.5), false);
  assert.equal(value.runActiveAt(run, 1), true);
  assert.equal(value.runActiveAt(run, 3), false);
  const records = new Map([["three", { entries: new Map(), state: new Map(), draws: new Map([
    ["three", { z: 2, index: 0, id: "three", start: 0, duration: 4, value: { z: 2, index: 0, id: "three", opacity: 1 } }],
  ]) }]]);
  const draws = value.orderedSpriteDraws({
    statics: [{ id: "static", z: 0, index: 2, start: 0, duration: 4 }],
    three: [{ id: "three", z: 2, index: 0, start: 0, duration: 4 }],
    dom: [run],
  }, 1.5, { activeAt: value.runActiveAt }, records);
  assert.deepEqual(Array.from(draws, (draw) => draw.id), ["static", "dom-0", "three"]);
  assert.deepEqual(Array.from(draws, ({ z, index }) => [z, index]), [[0, 2], [1, 1], [2, 0]]);
});

test("GPU Electron applies one ordered DOM flag source and the receipt reads it", async () => {
  const mainSource = await readFile(join(import.meta.dirname, "..", "src", "electron-main.mjs"), "utf8");
  const runtimeSource = await readFile(join(import.meta.dirname, "..", "src", "page-runtime.js"), "utf8");
  const start = mainSource.indexOf("const DOM_LAYER_SWITCHES");
  const end = mainSource.indexOf("]);", start);
  const declaration = mainSource.slice(start, end);
  assert.ok(declaration.indexOf('"enable-features", "CanvasDrawElement"') < declaration.indexOf('"disable-gpu-vsync"'));
  assert.ok(declaration.indexOf('"disable-gpu-vsync"') < declaration.indexOf('"disable-frame-rate-limit"'));
  assert.doesNotMatch(declaration, /partial-raster/u);
  assert.match(mainSource, /if \(value === null\) app\.commandLine\.appendSwitch\(name\)/u);
  assert.match(mainSource, /else app\.commandLine\.appendSwitch\(name, value\)/u);
  assert.match(mainSource, /domLayerFlags,/u);
  assert.match(runtimeSource, /flags: Array\.isArray\(this\.config\.domLayerFlags\) \? \[\.\.\.this\.config\.domLayerFlags\] : \[\]/u);
});

// 契約 §9 / §15.3: DOM 層の <video> はタイムライン秒へ seek し、提示を待ってから描く。
// OSR の __akariSeekVideos と同じ規則（overlay の開始を引かない・playbackRate を掛ける・
// loop は長さで折り返す）。
class FakeVideo {
  constructor({ duration = 12, loop = false, playbackRate = 1, readyState = 4, currentTime = 0, fireSeeked = true } = {}) {
    this.duration = duration;
    this.loop = loop;
    this.playbackRate = playbackRate;
    this.readyState = readyState;
    this.seeking = false;
    this.paused = false;
    this.listeners = new Map();
    this._time = currentTime;
    this.currentTimeWrites = 0;
    this.fireSeeked = fireSeeked;
  }

  addEventListener(type, listener) { this.listeners.set(type, listener); }

  removeEventListener(type, listener) {
    if (this.listeners.get(type) === listener) this.listeners.delete(type);
  }

  pause() { this.paused = true; }

  get currentTime() { return this._time; }

  set currentTime(value) {
    this._time = value;
    this.currentTimeWrites += 1;
    this.seeking = true;
    if (!this.fireSeeked) return;
    queueMicrotask(() => {
      this.seeking = false;
      const listener = this.listeners.get("seeked");
      if (listener) { this.listeners.delete("seeked"); listener(); }
    });
  }
}

test("DOM video seek target is the timeline second, not overlay-local", async () => {
  const value = await internals();
  // OSR の __akariSeekVideos は `seconds`（タイムライン秒）で seek する。overlay が 1 秒から
  // 始まっても 6 秒のコマは 6 を指す（局所化して 5 にすると基準 PNG と 1 秒ずれる）。
  assert.equal(value.domVideoSeekTargetForEntry({ duration: 12, loop: true }, { start: 1, duration: 10 }, 6), 6);
  assert.equal(value.domVideoSeekTargetForEntry({ duration: 12, loop: false }, { start: 4, duration: 3 }, 2), 2);
});

test("DOM video seek target respects playbackRate and loop length", async () => {
  const value = await internals();
  assert.equal(value.domVideoPlaybackRate({ playbackRate: 2 }), 2);
  assert.equal(value.domVideoPlaybackRate({ playbackRate: 0 }), 1);
  assert.equal(value.domVideoPlaybackRate({ playbackRate: Number.NaN }), 1);
  assert.equal(value.domVideoSeekTarget({ duration: 12, loop: true }, 2, 10), 2);
  assert.equal(value.domVideoSeekTarget({ duration: 12, loop: true, playbackRate: 2 }, 8, 10), 4);
  assert.equal(value.domVideoSeekTarget({ duration: 12, loop: false, playbackRate: 1.5 }, 2, 10), 3);
  // duration が未確定でも overlay の窓の長さで折り返す（フレーム 0 で duration がまだ 0 の版）。
  assert.equal(value.domVideoSeekTarget({ duration: Number.NaN, loop: true }, 13, 12), 1);
});

test("DOM video seek pauses, writes currentTime and waits for seeked", async () => {
  const value = await internals();
  const video = new FakeVideo();
  const failure = await value.seekDomVideo(video, 3.25);
  assert.equal(failure, null);
  assert.equal(video.paused, true);
  assert.equal(video.currentTimeWrites, 1);
  assert.equal(video.currentTime, 3.25);
});

test("DOM video seek resolves without a write when already at the target", async () => {
  const value = await internals();
  const video = new FakeVideo({ currentTime: 2 });
  const failure = await value.seekDomVideo(video, 2);
  assert.equal(failure, null);
  assert.equal(video.currentTimeWrites, 0);
  assert.equal(video.listeners.size, 0);
});

test("DOM video seek reports a typed timeout and keeps going", async () => {
  const value = await internals();
  const video = new FakeVideo({ readyState: 0, fireSeeked: false });
  const failure = await value.seekDomVideo(video, 1, 20);
  assert.equal(failure.type, "video-seek-timeout");
  assert.equal(failure.target, 1);
  assert.match(failure.message, /timeout/u);
});

// OSR の __akariSeekVideos と同じく、版が requestVideoFrameCallback を持つなら seeked
// ではなく「新しいコマが提示された」通知を待つ（45 の DOM 層で必要）。
class FakePresentingVideo extends FakeVideo {
  constructor(options = {}) {
    super({ ...options, fireSeeked: false });
    this.frameCallbacks = new Map();
    this.nextFrameId = 1;
    this.cancelledFrames = [];
  }

  requestVideoFrameCallback(callback) {
    const id = this.nextFrameId;
    this.nextFrameId += 1;
    this.frameCallbacks.set(id, callback);
    queueMicrotask(() => {
      const present = this.frameCallbacks.get(id);
      if (!present) return;
      this.frameCallbacks.delete(id);
      this.seeking = false;
      present(0, {});
    });
    return id;
  }

  cancelVideoFrameCallback(id) {
    this.cancelledFrames.push(id);
    this.frameCallbacks.delete(id);
  }
}

test("DOM video seek prefers requestVideoFrameCallback when the version has it", async () => {
  const value = await internals();
  const video = new FakePresentingVideo();
  const failure = await value.seekDomVideo(video, 4);
  assert.equal(failure, null);
  assert.equal(video.currentTime, 4);
  // seeked は張らない（提示通知だけを待つ）。
  assert.equal(video.listeners.size, 0);
  assert.equal(video.frameCallbacks.size, 0);
});
