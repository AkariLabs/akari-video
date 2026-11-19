// DOM 層の能力プローブ（Electron 子プロセスの main 側で 1 回だけ走らせる）。
//
// 目的: `layoutsubtree` / `content="drawable"` のどちらが効くか、`drawElementImage` が
// 実際に画素を出すか、backface-visibility が 0 度で効くか、`<video>` が写るか、を
// 「API の有無」ではなく画素で測る。Electron 39 は `layoutsubtree` だけを受け付け、
// Chrome 155 以降は `content="drawable"` に改名された（Origin Trial 中）ため、版に
// よって結果が変わる。ここで測った値は receipt の `gpu.domLayer.capabilities` と
// capability-cache（eligibility の版追従）の両方に使う。
//
// 画素の読み戻しは main プロセスの `webContents.capturePage()` だけで行う。
// 製品の zero-readback 不変条件（renderer / 既定経路で画素の読み戻し API を呼ばない）
// を守るため、プローブのページ側は「描く」だけにして、判定はすべてこのモジュールの
// 純関数で行う。
//
// 1 ページで 2 段階を測る:
//   段 1 = layoutsubtree 候補（左上）と content="drawable" 候補（右上）
//   段 2 = 段 1 で選んだ属性で backface カード（左下）と <video>（右下）を描く
// 色は capturePage がディスプレイの色空間（macOS は Display P3）へ変換するため、
// ページに較正パッチを置き、その実測色を基準色として許容 24 で判定する。
import { inflateSync } from "node:zlib";
import { encodeRgbaPng } from "../../osr-export/src/png.mjs";

// DOM 層の属性がどちらも効かない版で、auto が OSR へ落ちるための fallback 理由。
export const DOM_LAYER_UNAVAILABLE_REASON = "dom-layer-unavailable";
export const DOM_PROBE_REGION = 224;
export const DOM_PROBE_SIZE = 512;
export const DOM_PROBE_TOLERANCE = 24;
export const DOM_PROBE_COVERAGE_THRESHOLD = 0.9;
export const DOM_PROBE_VIDEO_THRESHOLD = 0.5;
export const DOM_PROBE_FACE_AREA = 0.2;
export const DOM_PROBE_LAYOUT_ATTRIBUTES = Object.freeze(["layoutsubtree", "drawable"]);

// 較正パッチの並び（ページ座標）。実測色をそのまま基準色にする。
export const DOM_PROBE_COLORS = Object.freeze({
  solid: [220, 38, 38],
  front: [220, 38, 38],
  back: [22, 163, 74],
  video: [255, 255, 255],
  spare: [37, 99, 235],
});

export const DOM_PROBE_PATCHES = Object.freeze({
  solid: { x: 0, y: 448, width: 32, height: 32 },
  front: { x: 0, y: 448, width: 32, height: 32 },
  back: { x: 32, y: 448, width: 32, height: 32 },
  video: { x: 64, y: 448, width: 32, height: 32 },
  spare: { x: 96, y: 448, width: 32, height: 32 },
});

export const DOM_PROBE_REGIONS = Object.freeze({
  layoutSubtree: { x: 0, y: 0, width: DOM_PROBE_REGION, height: DOM_PROBE_REGION },
  drawable: { x: DOM_PROBE_REGION, y: 0, width: DOM_PROBE_REGION, height: DOM_PROBE_REGION },
  // カードは region 全体を覆う。39 / 43 の drawElementImage は子の座標をずらして描く
  // （39 は 2 倍、43 は原点）ため、位置に依存しない全面カードで表裏だけを測る。
  backface: { x: 0, y: DOM_PROBE_REGION, width: DOM_PROBE_REGION, height: DOM_PROBE_REGION },
  video: { x: DOM_PROBE_REGION, y: DOM_PROBE_REGION, width: DOM_PROBE_REGION, height: DOM_PROBE_REGION },
});

// lavfi で作った 1 コマの白 mp4（test/fixtures/dom-capability/probe-video.mp4・1764 B）。
// data: URL なので project の media 配信にも /tmp にも依存しない。
export const DOM_PROBE_VIDEO_BASE64 = "AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAM3bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAfQAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAmF0cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAfQAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAOAAAADgAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAAH0AAAAAAABAAAAAAHZbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAoAAAAFABVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABhG1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAURzdGJsAAAAuHN0c2QAAAAAAAAAAQAAAKhhdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAOAA4ABIAAAASAAAAAAAAAABFUxhdmM2Mi4yOC4xMDEgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAALmF2Y0MBQsAL/+EAFmdCwAvZA4dsBEAAAAMAQAAABQPFCpIBAAVoy4PLIAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAADRQAAAAAAAAABhzdHRzAAAAAAAAAAEAAAAFAAAEAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAHHN0c2MAAAAAAAAAAQAAAAEAAAAFAAAAAQAAAChzdHN6AAAAAAAAAAAAAAAFAAADGQAAAAsAAAALAAAACwAAAAsAAAAUc3RjbwAAAAAAAAABAAADZwAAAGJ1ZHRhAAAAWm1ldGEAAAAAAAAAIWhkbHIAAAAAAAAAAG1kaXJhcHBsAAAAAAAAAAAAAAAALWlsc3QAAAAlqXRvbwAAAB1kYXRhAAAAAQAAAABMYXZmNjIuMTIuMTAxAAAACGZyZWUAAANNbWRhdAAAAnEGBf//bdxF6b3m2Ui3lizYINkj7u94MjY0IC0gY29yZSAxNjUgcjMyMjIgYjM1NjA1YSAtIEguMjY0L01QRUctNCBBVkMgY29kZWMgLSBDb3B5bGVmdCAyMDAzLTIwMjUgLSBodHRwOi8vd3d3LnZpZGVvbGFuLm9yZy94MjY0Lmh0bWwgLSBvcHRpb25zOiBjYWJhYz0wIHJlZj0zIGRlYmxvY2s9MTowOjAgYW5hbHlzZT0weDE6MHgxMTEgbWU9aGV4IHN1Ym1lPTcgcHN5PTEgcHN5X3JkPTEuMDA6MC4wMCBtaXhlZF9yZWY9MSBtZV9yYW5nZT0xNiBjaHJvbWFfbWU9MSB0cmVsbGlzPTEgOHg4ZGN0PTAgY3FtPTAgZGVhZHpvbmU9MjEsMTEgZmFzdF9wc2tpcD0xIGNocm9tYV9xcF9vZmZzZXQ9LTIgdGhyZWFkcz03IGxvb2thaGVhZF90aHJlYWRzPTEgc2xpY2VkX3RocmVhZHM9MCBucj0wIGRlY2ltYXRlPTEgaW50ZXJsYWNlZD0wIGJsdXJheV9jb21wYXQ9MCBjb25zdHJhaW5lZF9pbnRyYT0wIGJmcmFtZXM9MCB3ZWlnaHRwPTAga2V5aW50PTI1MCBrZXlpbnRfbWluPTEwIHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAAoGWIhA/yYoAAwMScnJycnJycnJycnJyddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddeAAAAAHQZo4H+AxYAAAAAdBmlQH+AxYAAAAB0GaYDvAYsAAAAAHQZqAN8BiwA==";
export const DOM_PROBE_VIDEO_DATA_URL = `data:video/mp4;base64,${DOM_PROBE_VIDEO_BASE64}`;

export function buildDomCapabilityProbeHtml({ videoDataUrl = DOM_PROBE_VIDEO_DATA_URL } = {}) {
  const region = DOM_PROBE_REGION;
  const size = DOM_PROBE_SIZE;
  const patch = (name) => {
    const rect = DOM_PROBE_PATCHES[name];
    const color = DOM_PROBE_COLORS[name].map((value) => value.toString(16).padStart(2, "0")).join("");
    return `<div class="probe-patch" data-probe-patch="${name}" style="left:${rect.x}px;top:${rect.y}px;width:${rect.width}px;height:${rect.height}px;background:#${color}"></div>`;
  };
  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;width:${size}px;height:${size}px;overflow:hidden;background:#000}
.probe-region{position:absolute;width:${region}px;height:${region}px;background:transparent}
.probe-patch{position:absolute}
</style></head><body>
<canvas id="probe-layoutsubtree" class="probe-region" width="${region}" height="${region}" layoutsubtree style="left:0;top:0"></canvas>
<canvas id="probe-drawable" class="probe-region" width="${region}" height="${region}" content="drawable" style="left:${region}px;top:0"></canvas>
${patch("solid")}${patch("back")}${patch("video")}${patch("spare")}
<script>
(() => {
  "use strict";
  const REGION = ${region};
  const VIDEO_URL = ${JSON.stringify(videoDataUrl)};
  const state = {
    phase: 0, ready: false, error: null,
    // phase1 の draw() が例外を投げても後続の判定を止めないよう、器を先に作る（E9）。
    errors: {},
    api: { layoutSubtree: false, drawable: false, video: false },
    requestPaint: false, settlePolicy: "sync-layout", videoState: "none",
  };
  window.__akariDomProbeState = state;
  const raf = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  // data: URL 全体が message に載る版があるので、最初の行だけ残す。
  const describe = (error) => String(error && (error.message || error) || error).split("\\n")[0].slice(0, 300);

  function rootBox() {
    const root = document.createElement("div");
    root.style.cssText = "position:absolute;left:0;top:0;width:" + REGION + "px;height:" + REGION + "px;";
    return root;
  }

  function solid(markup) {
    const root = rootBox();
    const fill = document.createElement("div");
    fill.style.cssText = "position:absolute;left:0;top:0;width:" + REGION + "px;height:" + REGION + "px;background:#dc2626;";
    if (markup) fill.innerHTML = markup;
    root.appendChild(fill);
    return root;
  }

  function attach(canvas, root) {
    canvas.appendChild(root);
    const context = canvas.getContext("2d", { alpha: true });
    return context;
  }

  async function draw(canvas, root, context) {
    void getComputedStyle(root).backgroundColor;
    void root.getBoundingClientRect();
    void canvas.offsetHeight;
    await raf();
    await Promise.resolve(context.drawElementImage(root, 0, 0));
    await raf();
  }

  async function phase1() {
    try {
      const layout = document.getElementById("probe-layoutsubtree");
      const drawable = document.getElementById("probe-drawable");
      const layoutContext = attach(layout, solid(""));
      const drawableContext = attach(drawable, solid(""));
      state.api.layoutSubtree = typeof layoutContext?.drawElementImage === "function";
      state.api.drawable = typeof drawableContext?.drawElementImage === "function";
      state.requestPaint = typeof layout.requestPaint === "function";
      state.settlePolicy = state.requestPaint ? "raf2-paint-event" : "sync-layout";
      try { await draw(layout, layout.firstElementChild, layoutContext); } catch (error) { state.errors.layoutSubtree = describe(error); }
      try { await draw(drawable, drawable.firstElementChild, drawableContext); } catch (error) { state.errors.drawable = describe(error); }
      state.phase = 1;
    } catch (error) {
      state.error = describe(error);
      state.phase = 1;
    }
    state.ready = true;
  }

  async function phase2(attribute) {
    try {
      const host = document.createElement("canvas");
      host.className = "probe-region";
      host.width = REGION;
      host.height = REGION;
      host.style.left = "0";
      host.style.top = REGION + "px";
      if (attribute === "layoutsubtree") host.setAttribute("layoutsubtree", "");
      else host.setAttribute("content", "drawable");
      document.body.appendChild(host);
      const card = document.createElement("div");
      card.style.cssText = "position:absolute;left:0;top:0;width:" + REGION + "px;height:" + REGION + "px;background:#000";
      const full = "position:absolute;left:0;top:0;width:" + REGION + "px;height:" + REGION + "px;";
      card.innerHTML = '<div style="' + full + 'perspective:900px">'
        + '<div style="' + full + 'transform-style:preserve-3d;transform:rotateY(0deg)">'
        + '<div style="' + full + 'background:#dc2626;backface-visibility:hidden"></div>'
        + '<div style="' + full + 'background:#16a34a;backface-visibility:hidden;transform:rotateY(180deg)"></div>'
        + "</div></div>";
      const cardContext = attach(host, card);
      try { await draw(host, card, cardContext); } catch (error) { state.errors.card = describe(error); }

      const videoHost = document.createElement("canvas");
      videoHost.className = "probe-region";
      videoHost.width = REGION;
      videoHost.height = REGION;
      videoHost.style.left = REGION + "px";
      videoHost.style.top = REGION + "px";
      if (attribute === "layoutsubtree") videoHost.setAttribute("layoutsubtree", "");
      else videoHost.setAttribute("content", "drawable");
      document.body.appendChild(videoHost);
      const videoRoot = rootBox();
      const video = document.createElement("video");
      video.muted = true;
      video.autoplay = true;
      video.playsInline = true;
      video.preload = "auto";
      video.src = VIDEO_URL;
      video.style.cssText = "position:absolute;left:0;top:0;width:" + REGION + "px;height:" + REGION + "px;object-fit:fill;";
      videoRoot.appendChild(video);
      const videoContext = attach(videoHost, videoRoot);
      const loaded = new Promise((resolve) => {
        if (video.readyState >= 2) return resolve();
        video.addEventListener("loadeddata", resolve, { once: true });
        setTimeout(resolve, 2000);
      });
      await loaded;
      try { await video.play(); } catch {}
      await sleep(120);
      state.videoState = video.readyState + ":" + video.videoWidth + "x" + video.videoHeight;
      try { await draw(videoHost, videoRoot, videoContext); } catch (error) { state.errors.video = describe(error); }
      state.phase = 2;
    } catch (error) {
      state.error = describe(error);
      state.phase = 2;
    }
    state.ready = true;
  }

  window.__akariDomProbePhase2 = phase2;
  phase1();
})();
</script>
</body></html>`;
}

export function domCapabilityProbeDataUrl(options = {}) {
  return `data:text/html;base64,${Buffer.from(buildDomCapabilityProbeHtml(options), "utf8").toString("base64")}`;
}

// NativeImage を RGBA（top-down）へ。Electron の bitmap は BGRA。
export function decodeCapturedBitmap(image) {
  const size = typeof image?.getSize === "function" ? image.getSize() : image?.size;
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height) || size.width <= 0 || size.height <= 0) {
    throw new Error("DOM capability probe captured an image with invalid dimensions");
  }
  const source = typeof image?.toBitmap === "function" ? image.toBitmap() : image?.bitmap;
  if (!source || source.length !== size.width * size.height * 4) {
    throw new Error(`DOM capability probe captured ${source?.length ?? 0} bytes; expected ${size.width * size.height * 4}`);
  }
  const rgba = Buffer.allocUnsafe(source.length);
  for (let offset = 0; offset < source.length; offset += 4) {
    rgba[offset] = source[offset + 2];
    rgba[offset + 1] = source[offset + 1];
    rgba[offset + 2] = source[offset];
    rgba[offset + 3] = source[offset + 3];
  }
  return { width: size.width, height: size.height, rgba };
}

export function regionPixel({ region, scale = 1 }) {
  return {
    x: Math.round(region.x * scale),
    y: Math.round(region.y * scale),
    width: Math.max(1, Math.round(region.width * scale)),
    height: Math.max(1, Math.round(region.height * scale)),
  };
}

export function samplePixel(rgba, { width, x, y }) {
  const offset = (y * width + x) * 4;
  return [rgba[offset], rgba[offset + 1], rgba[offset + 2]];
}

// 較正パッチの中心 1 画素を実測色として読む（capturePage の色空間変換を吸収する）。
export function readProbePalette({ rgba, width, scale = 1 }) {
  const palette = {};
  for (const [name, region] of Object.entries(DOM_PROBE_PATCHES)) {
    const scaled = regionPixel({ region, scale });
    palette[name] = samplePixel(rgba, {
      width,
      x: scaled.x + Math.floor(scaled.width / 2),
      y: scaled.y + Math.floor(scaled.height / 2),
    });
  }
  return palette;
}

export function sameRgb(actual, expected, tolerance = DOM_PROBE_TOLERANCE) {
  return actual.length >= 3 && Math.abs(actual[0] - expected[0]) <= tolerance
    && Math.abs(actual[1] - expected[1]) <= tolerance
    && Math.abs(actual[2] - expected[2]) <= tolerance;
}

export function countColorPixels(rgba, { width, height, scale = 1, region, color, tolerance = DOM_PROBE_TOLERANCE }) {
  const scaled = regionPixel({ region, scale });
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw new Error("probe image must carry positive integer dimensions");
  }
  const x0 = Math.max(0, Math.min(width, scaled.x));
  const y0 = Math.max(0, Math.min(height, scaled.y));
  const x1 = Math.max(x0, Math.min(width, scaled.x + scaled.width));
  const y1 = Math.max(y0, Math.min(height, scaled.y + scaled.height));
  let count = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      if (sameRgb(samplePixel(rgba, { width, x, y }), color, tolerance)) count += 1;
    }
  }
  return { count, total: Math.max(1, (x1 - x0) * (y1 - y0)), coverage: count / Math.max(1, (x1 - x0) * (y1 - y0)) };
}

// 前面 #dc2626 / 背面 #16a34a。両面が見えたら both、どちらも無ければ neither。
// 許容は 24（較正パッチの実測色を基準にする）、面の面積比の閾値は 20%。
export function classifyFace(rgba, {
  width,
  height,
  scale = 1,
  region = DOM_PROBE_REGIONS.backface,
  front = DOM_PROBE_COLORS.front,
  back = DOM_PROBE_COLORS.back,
  tolerance = DOM_PROBE_TOLERANCE,
  areaRatio = DOM_PROBE_FACE_AREA,
} = {}) {
  const frontPixels = countColorPixels(rgba, { width, height, scale, region, color: front, tolerance }).count;
  const backPixels = countColorPixels(rgba, { width, height, scale, region, color: back, tolerance }).count;
  const totalPixels = Math.max(1, Math.round(region.width * scale) * Math.round(region.height * scale));
  let face = "neither";
  if (frontPixels > totalPixels * areaRatio && backPixels > totalPixels * areaRatio) face = "both";
  else if (frontPixels > totalPixels * areaRatio) face = "front";
  else if (backPixels > totalPixels * areaRatio) face = "back";
  return { face, frontPixels, backPixels, totalPixels };
}

// 順序は契約で固定: layoutsubtree → content="drawable" → null。
export function selectLayoutAttribute({ layoutSubtree = 0, drawable = 0, threshold = DOM_PROBE_COVERAGE_THRESHOLD } = {}) {
  if (layoutSubtree >= threshold) return "layoutsubtree";
  if (drawable >= threshold) return "drawable";
  return null;
}

export function summarizeProbeCapabilities({
  api = {},
  layoutSubtree = 0,
  drawable = 0,
  face = { face: "neither" },
  videoCoverage = 0,
  requestPaint = false,
  settlePolicy = "sync-layout",
  probeMs = 0,
  error = null,
  videoState = "none",
  electron = process.versions.electron ?? null,
  chromium = process.versions.chrome ?? null,
} = {}) {
  const layoutAttribute = selectLayoutAttribute({ layoutSubtree, drawable });
  return {
    drawElementImage: Boolean(api.layoutSubtree && (layoutSubtree >= DOM_PROBE_COVERAGE_THRESHOLD
      || drawable >= DOM_PROBE_COVERAGE_THRESHOLD)),
    layoutAttribute,
    backfaceHidden: face.face === "front",
    video: videoCoverage >= DOM_PROBE_VIDEO_THRESHOLD,
    requestPaint: Boolean(requestPaint),
    settlePolicy: settlePolicy === "raf2-paint-event" ? "raf2-paint-event" : "sync-layout",
    chromium,
    electron,
    probeMs: Math.max(0, Math.round(probeMs)),
    ...(error ? { error: String(error).slice(0, 500) } : {}),
    ...(videoState !== "none" ? { videoState } : {}),
  };
}

// capturePage / executeJavaScript は、GPU プロセスが落ちた版（実測: Electron 43.1.1 +
// --disable-frame-rate-limit）で永久に解決しないことがある。プローブ全体を待ちで死なせず、
// タイムアウトで fail-closed（layoutAttribute: null）へ倒す。
function withTimeout(promise, timeoutMs, label) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`DOM layer capability probe ${label} timed out after ${timeoutMs}ms`)), timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer !== null) clearTimeout(timer); });
}

export async function runDomCapabilityProbe({
  window: windowRef,
  timeoutMs = 4000,
  now = () => performance.now(),
  electronVersion = process.versions.electron ?? null,
  chromiumVersion = process.versions.chrome ?? null,
} = {}) {
  if (!windowRef?.webContents) throw new Error("DOM capability probe requires a BrowserWindow");
  const started = now();
  const previousSize = typeof windowRef.getContentSize === "function" ? windowRef.getContentSize() : null;
  const waitForPhase = async (phase) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const value = await withTimeout(
        windowRef.webContents.executeJavaScript("window.__akariDomProbeState"), 1000, "state read",
      ).catch(() => null);
      if (value?.phase >= phase) return value;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`DOM layer capability probe timed out after ${timeoutMs}ms (phase ${phase})`);
  };
  try {
    if (typeof windowRef.setContentSize === "function") windowRef.setContentSize(DOM_PROBE_SIZE, DOM_PROBE_SIZE);
    await withTimeout(windowRef.loadURL(domCapabilityProbeDataUrl()), timeoutMs, "page load");
    const phase1State = await waitForPhase(1);
    const phase1 = decodeCapturedBitmap(await withTimeout(windowRef.webContents.capturePage(), timeoutMs, "capture"));
    const scale1 = phase1.width / DOM_PROBE_SIZE;
    const palette1 = readProbePalette({ rgba: phase1.rgba, width: phase1.width, scale: scale1 });
    const layoutSubtree = countColorPixels(phase1.rgba, {
      width: phase1.width, height: phase1.height, scale: scale1,
      region: DOM_PROBE_REGIONS.layoutSubtree, color: palette1.front,
    }).coverage;
    const drawable = countColorPixels(phase1.rgba, {
      width: phase1.width, height: phase1.height, scale: scale1,
      region: DOM_PROBE_REGIONS.drawable, color: palette1.front,
    }).coverage;
    const layoutAttribute = selectLayoutAttribute({ layoutSubtree, drawable });
    let face = { face: "neither", frontPixels: 0, backPixels: 0, totalPixels: 0 };
    let videoCoverage = 0;
    let phase2State = phase1State;
    if (layoutAttribute !== null) {
      await withTimeout(
        windowRef.webContents.executeJavaScript(`window.__akariDomProbePhase2(${JSON.stringify(layoutAttribute)})`),
        timeoutMs, "phase 2",
      );
      phase2State = await waitForPhase(2);
      const phase2 = decodeCapturedBitmap(await withTimeout(windowRef.webContents.capturePage(), timeoutMs, "capture"));
      const scale2 = phase2.width / DOM_PROBE_SIZE;
      const palette2 = readProbePalette({ rgba: phase2.rgba, width: phase2.width, scale: scale2 });
      face = classifyFace(phase2.rgba, {
        width: phase2.width, height: phase2.height, scale: scale2,
        front: palette2.front, back: palette2.back,
      });
      videoCoverage = countColorPixels(phase2.rgba, {
        width: phase2.width, height: phase2.height, scale: scale2,
        region: DOM_PROBE_REGIONS.video, color: palette2.video,
      }).coverage;
    }
    const elapsed = Math.max(0, now() - started);
    return {
      capabilities: summarizeProbeCapabilities({
        api: phase1State.api,
        layoutSubtree,
        drawable,
        face,
        videoCoverage,
        requestPaint: phase1State.requestPaint,
        settlePolicy: phase1State.settlePolicy,
        probeMs: elapsed,
        error: layoutAttribute === null
          ? ["layout", phase1State.errors?.layoutSubtree, phase1State.errors?.drawable].filter(Boolean).join("; ").slice(0, 300)
          : (phase2State.errors?.card ?? phase2State.errors?.video ?? null),
        videoState: phase2State.videoState ?? "none",
        electron: electronVersion,
        chromium: chromiumVersion,
      }),
      measurements: {
        layoutSubtreeCoverage: Number(layoutSubtree.toFixed(4)),
        drawableCoverage: Number(drawable.toFixed(4)),
        videoCoverage: Number(videoCoverage.toFixed(4)),
        face,
        palette: palette1,
        capture: { width: phase1.width, height: phase1.height, scale: scale1 },
      },
    };
  } finally {
    if (previousSize && typeof windowRef.setContentSize === "function" && !windowRef.isDestroyed?.()) {
      try { windowRef.setContentSize(previousSize[0], previousSize[1]); } catch {}
    }
  }
}

// マトリクス evidence 用: 0 度 backface の矩形判定を raw RGBA（dump frame）から行う。
export function classifyBackfaceFrame(rgba, { width, height, region, scale = 1, front = DOM_PROBE_COLORS.front, back = DOM_PROBE_COLORS.back } = {}) {
  return classifyFace(rgba, { width, height, scale, region, front, back });
}

// 差分 PNG（1 枚・100 KB 以下を想定）。期待した前面色と違う画素を増幅して可視化する。
export function buildBackfaceDiffRgba(rgba, { width, height, region, expected, gain = 4 } = {}) {
  const output = Buffer.alloc(region.width * region.height * 4);
  let differing = 0;
  for (let y = 0; y < region.height; y += 1) {
    for (let x = 0; x < region.width; x += 1) {
      const source = ((region.y + y) * width + (region.x + x)) * 4;
      const target = (y * region.width + x) * 4;
      const delta = [0, 1, 2].map((channel) => Math.abs(rgba[source + channel] - expected[channel]) * gain);
      output[target] = Math.min(255, delta[0]);
      output[target + 1] = Math.min(255, delta[1]);
      output[target + 2] = Math.min(255, delta[2]);
      output[target + 3] = 255;
      if (Math.max(...delta) > 8 * gain) differing += 1;
    }
  }
  return { rgba: output, differing, total: region.width * region.height };
}

export function encodeProbeRegionPng(rgba, { width, height, region } = {}) {
  const cropped = Buffer.alloc(region.width * region.height * 4);
  for (let y = 0; y < region.height; y += 1) {
    const start = ((region.y + y) * width + region.x) * 4;
    rgba.copy(cropped, y * region.width * 4, start, start + region.width * 4);
  }
  return { png: encodeRgbaPng(cropped, region.width, region.height), width: region.width, height: region.height };
}

// evidence PNG の読み戻し検査用。encodeRgbaPng が書く 8bit RGB（非インタレース）を
// そのまま読み、行ストライドが幅と一致することを確かめられるようにする。
export function decodeProbePng(png) {
  const signature = [137, 80, 78, 71, 13, 10, 26, 10];
  const source = Buffer.isBuffer(png) ? png : Buffer.from(png);
  if (source.length < 8 || signature.some((value, index) => source[index] !== value)) {
    throw new Error("not a PNG file");
  }
  let offset = 8;
  let header = null;
  const idat = [];
  while (offset + 8 <= source.length) {
    const length = source.readUInt32BE(offset);
    const type = source.toString("ascii", offset + 4, offset + 8);
    const body = source.subarray(offset + 8, offset + 8 + length);
    if (body.length !== length) throw new Error("truncated PNG chunk");
    if (type === "IHDR") {
      header = {
        width: body.readUInt32BE(0), height: body.readUInt32BE(4),
        depth: body[8], colorType: body[9], interlace: body[12],
      };
    } else if (type === "IDAT") {
      idat.push(Buffer.from(body));
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }
  if (!header || header.depth !== 8 || header.colorType !== 2 || header.interlace !== 0) {
    throw new Error("unsupported PNG (expected 8-bit non-interlaced RGB)");
  }
  const stride = header.width * 3;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== (stride + 1) * header.height) throw new Error("PNG scanline size does not match its header");
  const rgb = Buffer.alloc(stride * header.height);
  for (let row = 0; row < header.height; row += 1) {
    const filter = raw[row * (stride + 1)];
    const line = raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1));
    const target = rgb.subarray(row * stride, (row + 1) * stride);
    for (let index = 0; index < stride; index += 1) {
      const left = index >= 3 ? target[index - 3] : 0;
      const up = row > 0 ? rgb[(row - 1) * stride + index] : 0;
      const upLeft = row > 0 && index >= 3 ? rgb[(row - 1) * stride + index - 3] : 0;
      target[index] = (line[index] + pngFilter(filter, left, up, upLeft)) & 0xff;
    }
  }
  return { width: header.width, height: header.height, rgb };
}

function pngFilter(filter, left, up, upLeft) {
  if (filter === 0) return 0;
  if (filter === 1) return left;
  if (filter === 2) return up;
  if (filter === 3) return Math.floor((left + up) / 2);
  if (filter === 4) {
    const estimate = left + up - upLeft;
    const dLeft = Math.abs(estimate - left);
    const dUp = Math.abs(estimate - up);
    const dUpLeft = Math.abs(estimate - upLeft);
    return dLeft <= dUp && dLeft <= dUpLeft ? left : dUp <= dUpLeft ? up : upLeft;
  }
  throw new Error(`unsupported PNG filter ${filter}`);
}
