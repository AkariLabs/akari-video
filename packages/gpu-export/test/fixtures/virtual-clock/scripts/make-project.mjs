// dom-isolated の実機 fixture を決定的に作る。
//
//   node scripts/make-project.mjs [--out <dir>] [--verify]
//
// 4 つの自走時計（clock-raf / clock-timeout / clock-datenow / script-dom-rewrite）は内部 lab
// `osr-exit-coverage/scripts/cases.mjs` の HTML をそのまま使う。OSR の製品経路は自走時計を
// 仮想化しないため、各断片の先頭に「OSR のときだけ仮想時計を入れ、__akariSyncAnimations の
// 呼び出しで seek する」小さな shim を置く。GPU では親が入れた `window.__akariClock` を見て
// 何もしない（同じ断片 HTML を GPU / OSR の両方に使う）。
//
// canvas-2d / canvas-webgl は Station 0 で NO-GO だった lab/gpu-coresidence の断片
// （1 回描きの inline script）、three-scene は同じ lab の同居用 3D 断片。
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { installVirtualClock } from "../../../../src/virtual-clock.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUT = resolve(HERE, "..", "project");
const WIDTH = 1920;
const HEIGHT = 1080;
const FPS = 30;
const DURATION = 10;
const FRAMES = DURATION * FPS;

const args = process.argv.slice(2);
let out = DEFAULT_OUT;
let verify = false;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === "--out") out = resolve(args[++index] ?? "");
  else if (args[index] === "--verify") verify = true;
  else throw new Error(`unknown argument: ${args[index]}`);
}

function osrClockShim(startSeconds, durationSeconds) {
  return `<script>${osrClockShimBody(startSeconds, durationSeconds)}<\/script>`;
}

function osrClockShimBody(startSeconds, durationSeconds) {
  // 製品 OSR のシートは自走時計を仮想化しない。断片ごとに独立した仮想時計を作り、
  // __akariSyncAnimations(seconds) のたびに「その断片の区間内なら local = seconds - start」で
  // 進める。シート自身の rAF / setTimeout / performance.now は owner が居ないとき実物へ委譲する。
  //
  // GPU は親が iframe ごとに __akariClock を入れるので、ここでは何もしない（同じ断片 HTML を
  // GPU / OSR の両方に使う）。OSR では __akariOsrClockHost を立てて区別する。
  return `(function () {
  if (window.__akariClock && !window.__akariOsrClockHost) return;
  // この断片のルート。CSS アニメーションを GPU の iframe と同じ「断片ローカル時刻」へ
  // 合わせ直すために使う（製品 OSR のシートは全 animation をページ全体の秒で固定する）。
  var root = document.currentScript ? document.currentScript.parentElement : null;
  var state = window.__akariOsrClockState;
  if (!state) {
    state = {
      real: {
        raf: window.requestAnimationFrame.bind(window),
        cancelRaf: window.cancelAnimationFrame.bind(window),
        setTimeout: window.setTimeout.bind(window),
        clearTimeout: window.clearTimeout.bind(window),
        setInterval: window.setInterval.bind(window),
        clearInterval: window.clearInterval.bind(window),
        now: performance.now.bind(performance),
        Date: window.Date
      },
      owner: null,
      clocks: []
    };
    window.__akariOsrClockState = state;
    window.__akariOsrClockHost = true;
    var rafOwners = new Map();
    var timeoutOwners = new Map();
    var intervalOwners = new Map();
    var slice = Array.prototype.slice;
    window.requestAnimationFrame = function (callback) {
      var owner = state.owner;
      if (!owner) return state.real.raf(callback);
      var key = -owner.funcs.raf(function (time) {
        var previous = state.owner;
        state.owner = owner;
        try { return callback(time); } finally { state.owner = previous; }
      });
      rafOwners.set(key, { owner: owner, id: -key });
      return key;
    };
    window.cancelAnimationFrame = function (id) {
      if (id < 0) {
        var record = rafOwners.get(id);
        if (record) { record.owner.funcs.cancelRaf(record.id); rafOwners.delete(id); }
      } else state.real.cancelRaf(id);
    };
    window.setTimeout = function (callback, delay) {
      var owner = state.owner;
      if (!owner) return state.real.setTimeout.apply(null, arguments);
      var args = slice.call(arguments, 2);
      var key = -owner.funcs.setTimeout(function () {
        var previous = state.owner;
        state.owner = owner;
        try { return typeof callback === "function" ? callback.apply(null, args) : (0, eval)(String(callback)); }
        finally { state.owner = previous; }
      }, delay);
      timeoutOwners.set(key, { owner: owner, id: -key });
      return key;
    };
    window.clearTimeout = function (id) {
      if (id < 0) {
        var record = timeoutOwners.get(id);
        if (record) { record.owner.funcs.clearTimeout(record.id); timeoutOwners.delete(id); }
      } else state.real.clearTimeout(id);
    };
    window.setInterval = function (callback, delay) {
      var owner = state.owner;
      if (!owner) return state.real.setInterval.apply(null, arguments);
      var args = slice.call(arguments, 2);
      var key = -owner.funcs.setInterval(function () {
        var previous = state.owner;
        state.owner = owner;
        try { return typeof callback === "function" ? callback.apply(null, args) : (0, eval)(String(callback)); }
        finally { state.owner = previous; }
      }, delay);
      intervalOwners.set(key, { owner: owner, id: -key });
      return key;
    };
    window.clearInterval = function (id) {
      if (id < 0) {
        var record = intervalOwners.get(id);
        if (record) { record.owner.funcs.clearInterval(record.id); intervalOwners.delete(id); }
      } else state.real.clearInterval(id);
    };
    performance.now = function () { return state.owner ? state.owner.funcs.now() : state.real.now(); };
    var EPOCH = 1700000000000;
    function makeRealDate(args) {
      return new (Function.prototype.bind.apply(state.real.Date, [null].concat(args)))();
    }
    function ClockDate() {
      var owner = state.owner;
      var args = slice.call(arguments);
      if (owner && args.length === 0) return new state.real.Date(EPOCH + owner.funcs.now());
      return makeRealDate(args);
    }
    ClockDate.now = function () { return state.owner ? EPOCH + state.owner.funcs.now() : state.real.Date.now(); };
    ClockDate.parse = state.real.Date.parse;
    ClockDate.UTC = state.real.Date.UTC;
    ClockDate.prototype = state.real.Date.prototype;
    window.Date = ClockDate;
    var sync = null;
    Object.defineProperty(window, "__akariSyncAnimations", {
      configurable: true,
      get: function () { return sync; },
      set: function (fn) {
        // ホスト（OSR シート）の rAF / タイマーはここから実物へ戻す。
        state.owner = null;
        sync = function (seconds) {
          for (var index = 0; index < state.clocks.length; index += 1) {
            var entry = state.clocks[index];
            // GPU の local = (seconds - entry.start) * 1000 と同じ演算順にする。
            // ms 同士の引き算にすると 200ms 境界で 1ulp ずれ、setTimeout 連鎖が 1 コマずれる。
            var local = (seconds - entry.startSeconds) * 1000;
            if (local < -1e-6 || local >= entry.durationSeconds * 1000) continue;
            if (local <= entry.last + 1e-6) continue;
            var previous = state.owner;
            state.owner = entry;
            try { entry.clock.seek(local); } finally { state.owner = previous; }
            entry.last = local;
          }
          var result = fn.apply(this, arguments);
          // シート（ホスト）は全 container の animation をページ全体の seconds で固定する。
          // この断片の CSS アニメーションだけは、GPU の iframe が使う断片ローカル時刻
          // max(0, seconds - start) * 1000 に合わせ直す（fixture 側のパリティ用シム）。
          if (root && typeof document.getAnimations === "function" && state.clocks.length > 0) {
            var localMs = Math.max(0, seconds - state.clocks[0].startSeconds) * 1000;
            var animations = document.getAnimations();
            for (var animationIndex = 0; animationIndex < animations.length; animationIndex += 1) {
              var target = animations[animationIndex].effect && animations[animationIndex].effect.target;
              if (!target || !root.contains(target)) continue;
              try { animations[animationIndex].pause(); } catch (error) {}
              try { animations[animationIndex].currentTime = localMs; } catch (error) {}
            }
          }
          return result;
        };
      }
    });
  }
  var clockWindow = {
    Date: state.real.Date,
    performance: { now: function () {} },
    requestAnimationFrame: state.real.raf,
    cancelAnimationFrame: state.real.cancelRaf,
    setTimeout: state.real.setTimeout,
    clearTimeout: state.real.clearTimeout,
    setInterval: state.real.setInterval,
    clearInterval: state.real.clearInterval,
    addEventListener: function () {},
    eval: function (code) { return (0, eval)(code); }
  };
  (${installVirtualClock.toString()})(clockWindow, { fps: ${FPS} });
  var entry = {
    clock: clockWindow.__akariClock,
    funcs: {
      raf: clockWindow.requestAnimationFrame,
      cancelRaf: clockWindow.cancelAnimationFrame,
      setTimeout: clockWindow.setTimeout,
      clearTimeout: clockWindow.clearTimeout,
      setInterval: clockWindow.setInterval,
      clearInterval: clockWindow.clearInterval,
      now: clockWindow.performance.now,
      Date: clockWindow.Date
    },
    startSeconds: ${startSeconds},
    durationSeconds: ${durationSeconds},
    last: -1
  };
  state.clocks.push(entry);
  // 断片の script が終わるまで owner を保つ（rAF の初回登録をこの時計へ入れる）。
  // ホスト側は __akariSyncAnimations の setter が owner を外す。
  state.owner = entry;
})();`;
}

const CLOCK_RAF_BODY = `(() => { const box = document.getElementById('box'); const loop = (timestamp) => { const t = timestamp / 1000; box.style.left = (200 + t * 600) + 'px'; box.style.transform = 'rotate(' + (t * 90) + 'deg)'; box.textContent = t.toFixed(3); requestAnimationFrame(loop); }; requestAnimationFrame(loop); })();`;
const CLOCK_RAF_HTML = `<div id="box" data-vc-target style="position:absolute;top:400px;left:200px;width:320px;height:320px;background:#f97316;border-radius:32px;display:grid;place-items:center;font-size:56px;font-weight:900">0.000</div>
<script>${CLOCK_RAF_BODY}</script>`;

// 断片が `<script src>` だけなので、要素は本文がホスト（GPU は iframe の body、
// OSR は断片の container）へ作る。clock-raf と同じ絵・同じ動きにする。
const CLOCK_SCRIPT_SRC_BODY = `(() => {
  const scriptElement = document.currentScript;
  const scriptParent = scriptElement ? scriptElement.parentElement : null;
  const mount = () => {
    // srcdoc が <script> だけのとき、パーサは script を <head> に置くことがある。head への
    // appendChild は描画されないので、body が出来てから body（OSR は断片の container）へ置く。
    const host = scriptParent && scriptParent !== document.head && scriptParent !== document.documentElement
      ? scriptParent : (document.body || document.documentElement);
    const box = document.createElement('div');
    box.id = 'box';
    box.setAttribute('data-vc-target', '');
    box.style.cssText = 'position:absolute;top:400px;left:200px;width:320px;height:320px;background:#f97316;border-radius:32px;display:grid;place-items:center;font-size:56px;font-weight:900';
    box.textContent = '0.000';
    host.appendChild(box);
    const loop = (timestamp) => { const t = timestamp / 1000; box.style.left = (200 + t * 600) + 'px'; box.style.transform = 'rotate(' + (t * 90) + 'deg)'; box.textContent = t.toFixed(3); requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  };
  // OSR は断片の container に script が居る（body は既にある）ので即座に、GPU の
  // script だけの srcdoc は head に居るので body が出来るまで待つ。
  if (document.readyState === 'loading' && (!scriptParent || scriptParent === document.head || scriptParent === document.documentElement)) {
    document.addEventListener('DOMContentLoaded', mount, { once: true });
  } else mount();
})();`;

const CLOCK_FRAGMENTS = {
  "clock-raf": CLOCK_RAF_HTML,
  "clock-timeout": `<div id="ticks" data-vc-target style="position:absolute;left:160px;top:300px;display:flex;gap:16px;flex-wrap:wrap;width:1600px"></div><div id="count" style="position:absolute;left:0;right:0;top:120px;text-align:center;font-size:84px;font-weight:900;color:#fff">ticks=0</div>
<script>(() => { let n = 0; const ticks = document.getElementById('ticks'); const count = document.getElementById('count'); const step = () => { n += 1; const chip = document.createElement('div'); chip.style.cssText = 'width:120px;height:120px;border-radius:24px;background:hsl(' + (n * 29) + ' 80% 55%)'; ticks.appendChild(chip); count.textContent = 'ticks=' + n; setTimeout(step, 100); }; setTimeout(step, 100); })();</script>`,
  "clock-datenow": `<div id="bar" data-vc-target style="position:absolute;left:160px;top:460px;height:160px;width:0;background:#22d3ee;border-radius:24px"></div><div id="label" style="position:absolute;left:0;right:0;top:160px;text-align:center;font-size:72px;font-weight:900;color:#fff">-</div>
<script>(() => { const start = Date.now(); const startPerf = performance.now(); const bar = document.getElementById('bar'); const label = document.getElementById('label'); const loop = () => { const elapsed = Date.now() - start; const perf = performance.now() - startPerf; bar.style.width = Math.min(1600, elapsed) + 'px'; label.textContent = 'Date.now +' + elapsed + 'ms / performance.now +' + perf.toFixed(1) + 'ms / ' + new Date().toISOString(); requestAnimationFrame(loop); }; requestAnimationFrame(loop); })();</script>`,
  "script-dom-rewrite": `<h1 id="title" style="position:absolute;left:0;right:0;top:100px;text-align:center;font-size:84px;margin:0">frame -</h1><ul id="list" data-vc-target style="position:absolute;left:200px;top:300px;font-size:48px;line-height:1.4;columns:3;width:1500px;margin:0"></ul>
<script>(() => { let frames = 0; let items = 0; const title = document.getElementById('title'); const list = document.getElementById('list');
  const loop = (timestamp) => { frames += 1; title.textContent = 'frame ' + frames + ' @ ' + Math.round(timestamp) + 'ms'; title.style.color = frames % 2 ? '#fde047' : '#a5f3fc'; requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
  setInterval(() => { items += 1; const li = document.createElement('li'); li.textContent = 'item ' + items + ' (' + Math.round(performance.now()) + 'ms)'; li.className = items % 2 ? 'odd' : 'even'; list.appendChild(li); if (items % 3 === 0) list.firstElementChild.style.textDecoration = 'line-through'; }, 150);
})();</script>`,
  // r2: iframe の中の CSS アニメーションも製品がコマ時刻で固定することを測る断片。
  // インライン rAF でカウンタを描きつつ、箱を @keyframes で 1 秒かけて横へ動かす。
  // カウンタは動く箱の外に置く: 動く要素の中の text は、frac の translateX で GPU の
  // drawElementImage と OSR の直接ラスタの subpixel 位相がずれ、描画一致を測れない
  // （2026-10-21 実測: 箱の位置が整数 px のコマだけ 0、他は MAD 0.119）。箱は無地にする。
  "clock-css-mix": `<style>@keyframes vc-slide{from{transform:translateX(0)}to{transform:translateX(1400px)}}.vc-slide{position:absolute;left:200px;top:400px;width:240px;height:240px;border-radius:32px;background:#a855f7;animation:vc-slide 1s linear both}</style>
<div id="css-box" data-vc-target class="vc-slide"></div>
<div id="css-count" style="position:absolute;left:200px;top:680px;font-size:40px;font-weight:900;color:#fff">css 0</div>
<script>(() => { const count = document.getElementById('css-count'); let frames = 0; const loop = (timestamp) => { frames += 1; count.textContent = 'css ' + frames + ' @ ' + Math.round(timestamp) + 'ms'; requestAnimationFrame(loop); }; requestAnimationFrame(loop); })();</script>`,
};

const CANVAS_2D = `<div class="vc-root" style="position:absolute;inset:0">
<canvas id="vc-canvas-2d" width="560" height="280" style="box-sizing:border-box;position:absolute;left:1240px;top:360px;width:560px;height:280px;border-radius:24px"></canvas>
<script>(() => {
  const canvas = document.getElementById("vc-canvas-2d");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.fillStyle = "#0f766e"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = "#fde047"; ctx.beginPath();
  ctx.arc(canvas.width / 2, 170, 92, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#ffffff"; ctx.font = "900 40px system-ui"; ctx.textAlign = "center";
  ctx.fillText("2D canvas (static)", canvas.width / 2, 70);
})();</script>
<div style="position:absolute;left:1240px;top:360px;width:12px;height:12px;background:#00ffff"></div>
</div>`;

const CANVAS_WEBGL = `<div class="vc-root" style="position:absolute;inset:0">
<canvas id="vc-canvas-webgl" width="560" height="280" style="box-sizing:border-box;position:absolute;left:40px;top:680px;width:560px;height:280px;border-radius:24px"></canvas>
<script>(() => {
  const canvas = document.getElementById("vc-canvas-webgl");
  const gl = canvas.getContext("webgl", { preserveDrawingBuffer: true, antialias: false });
  if (!gl) { canvas.dataset.error = "no-webgl"; return; }
  const compile = (type, source) => { const shader = gl.createShader(type); gl.shaderSource(shader, source); gl.compileShader(shader); return shader; };
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, "attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }"));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, "precision mediump float; void main(){ gl_FragColor = vec4(0.95, 0.55, 0.1, 1.0); }"));
  gl.linkProgram(program); gl.useProgram(program);
  const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0.0, 0.72, -0.66, -0.56, 0.66, -0.56]), gl.STATIC_DRAW);
  const location = gl.getAttribLocation(program, "p");
  gl.enableVertexAttribArray(location); gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
  gl.viewport(0, 0, canvas.width, canvas.height);
  gl.clearColor(0.05, 0.12, 0.24, 1.0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLES, 0, 3); gl.flush();
})();</script>
<div style="position:absolute;left:40px;top:680px;width:12px;height:12px;background:#ff8800"></div>
</div>`;

const THREE_SCENE = `<div class="vc-root" style="position:absolute;inset:0">
<div style="box-sizing:border-box;position:absolute;left:40px;top:40px;width:560px;height:280px;overflow:hidden;background:#0b1020;border:3px solid #e2e8f0;border-radius:24px">
  <canvas style="display:block;width:100%;height:100%"></canvas>
  <div data-akari-3d-fallback style="position:absolute;inset:0;display:grid;place-items:center;color:#e2e8f0;font:700 26px system-ui">3D fallback</div>
</div>
<script type="application/json" data-akari-3d-scene>{"model":"assets/visible-cube.glb","camera":{"position":[0,0,4],"lookAt":[0,0,0],"fov":42},"environment":{"intensity":1}}</script>
<div style="position:absolute;left:40px;top:40px;width:12px;height:12px;background:#ff0066"></div>
</div>`;

// 全断片を 1920 × 1080 の等倍（スケールなし）で置き、時間窓だけで分離する。0.25 倍のセルへ
// 縮めると text の AA だけで矩形 MAD 2.4 になり、描画の一致を測れない（2026-10-21 実測）。
// 1 部品ずつ 1 秒（30 コマ）の時間窓。断片は等倍のまま、他の部品と時間方向に重ねない。
// clock-raf だけは three と同じ 0〜1 秒に同居させる（受け入れ条件の「three 同居」）。
// r2 で clock-css-mix の 1 秒窓を末尾に足した（合計 9 秒 = 270 コマ）。
// script-src で相対 `<script src>` の 1 秒窓をさらに足した（合計 10 秒 = 300 コマ）。
const WINDOWS = [
  ["three-scene", 0, 30],
  ["clock-raf", 0, 30],
  ["clock-timeout", 30, 30],
  ["clock-datenow", 60, 30],
  ["script-dom-rewrite", 90, 30],
  ["canvas-2d", 120, 30],
  ["canvas-webgl", 150, 90],
  ["clock-css-mix", 240, 30],
  ["clock-script-src", 270, 30],
];

async function build(root) {
  await mkdir(join(root, "overlays"), { recursive: true });
  await mkdir(join(root, "overlays", "lib"), { recursive: true });
  await mkdir(join(root, "assets"), { recursive: true });
  const windows = new Map(WINDOWS.map(([id, start, duration]) => [id, { start, duration }]));
  const fragments = {
    ...Object.fromEntries(Object.entries(CLOCK_FRAGMENTS).map(([id, html]) => {
      const window = windows.get(id);
      return [id,
        `<div class="vc-clock-root" style="position:absolute;inset:0">\n${osrClockShim(window.start / FPS, window.duration / FPS)}\n${html}\n</div>`];
    })),
    "canvas-2d": CANVAS_2D,
    "canvas-webgl": CANVAS_WEBGL,
    "three-scene": THREE_SCENE,
    // 相対 `<script src>` だけの断片。時計の shim と rAF の本文は lib 側に置く。
    "clock-script-src": '<script src="lib/clock-script-src.js"></script>',
  };
  for (const [id, html] of Object.entries(fragments)) {
    await writeFile(join(root, "overlays", `${id}.fragment`), `${html}\n`);
  }
  const scriptWindow = windows.get("clock-script-src");
  await writeFile(
    join(root, "overlays", "lib", "clock-script-src.js"),
    `${osrClockShimBody(scriptWindow.start / FPS, scriptWindow.duration / FPS)}\n${CLOCK_SCRIPT_SRC_BODY}\n`,
  );
  await writeFile(join(root, "assets", "visible-cube.glb"), visibleCubeGlb());
  const tracks = WINDOWS.map(([id, start, duration]) => ({
    id: `v-${id}`,
    lane: "visual",
    items: [{
      id,
      at: start,
      duration,
      source: { kind: "html", path: `overlays/${id}.fragment` },
    }],
  }));
  const edit = {
    version: 2,
    output: { width: WIDTH, height: HEIGHT, fps: FPS },
    sources: [],
    tracks,
  };
  await writeFile(join(root, "edit.json"), `${JSON.stringify(edit, null, 2)}\n`);
  return fragments;
}

function visibleCubeGlb() {
  const positions = [
    [-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1],
    [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1],
  ];
  const indices = [
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
    2, 3, 7, 2, 7, 6, 1, 2, 6, 1, 6, 5, 3, 0, 4, 3, 4, 7,
  ];
  const positionBytes = Buffer.alloc(positions.length * 3 * 4);
  positions.flat().forEach((value, index) => positionBytes.writeFloatLE(value, index * 4));
  const indexBytes = Buffer.alloc(indices.length * 2);
  indices.forEach((value, index) => indexBytes.writeUInt16LE(value, index * 2));
  const binary = Buffer.concat([positionBytes, indexBytes]);
  const json = Buffer.from(JSON.stringify({
    asset: { version: "2.0", generator: "AKARI virtual clock fixture" },
    extensionsUsed: ["KHR_materials_unlit"],
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{
      pbrMetallicRoughness: { baseColorFactor: [0.1, 0.85, 1, 1], metallicFactor: 0, roughnessFactor: 1 },
      emissiveFactor: [0.1, 0.85, 1],
      doubleSided: true,
      extensions: { KHR_materials_unlit: {} },
    }],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positionBytes.length, target: 34962 },
      { buffer: 0, byteOffset: positionBytes.length, byteLength: indexBytes.length, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: positions.length, type: "VEC3", min: [-1, -1, -1], max: [1, 1, 1] },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR", min: [0], max: [7] },
    ],
  }));
  const paddedLength = Math.ceil(json.length / 4) * 4;
  const jsonChunk = Buffer.alloc(paddedLength, 0x20);
  json.copy(jsonChunk);
  const binaryPaddedLength = Math.ceil(binary.length / 4) * 4;
  const binaryChunk = Buffer.alloc(binaryPaddedLength);
  binary.copy(binaryChunk);
  const output = Buffer.alloc(12 + 8 + paddedLength + 8 + binaryPaddedLength);
  output.writeUInt32LE(0x46546c67, 0);
  output.writeUInt32LE(2, 4);
  output.writeUInt32LE(output.length, 8);
  output.writeUInt32LE(paddedLength, 12);
  output.writeUInt32LE(0x4e4f534a, 16);
  jsonChunk.copy(output, 20);
  const binaryHeader = 20 + paddedLength;
  output.writeUInt32LE(binaryPaddedLength, binaryHeader);
  output.writeUInt32LE(0x004e4942, binaryHeader + 4);
  binaryChunk.copy(output, binaryHeader + 8);
  return output;
}

async function hashTree(root) {
  const files = ["edit.json", "assets/visible-cube.glb", "overlays/lib/clock-script-src.js"];
  const overlays = (await readFile(join(root, "edit.json"), "utf8"));
  for (const track of JSON.parse(overlays).tracks) {
    for (const item of track.items) files.push(item.source.path);
  }
  const hashes = [];
  for (const file of files.sort()) {
    hashes.push([file, createHash("sha256").update(await readFile(join(root, file))).digest("hex")]);
  }
  return hashes;
}

await build(out);
process.stdout.write(`built ${out}\n`);
if (verify) {
  const scratch = resolve(HERE, "..", ".verify-rebuild");
  await rm(scratch, { recursive: true, force: true });
  try {
    await build(scratch);
    const left = await hashTree(out);
    const right = await hashTree(scratch);
    if (JSON.stringify(left) !== JSON.stringify(right)) {
      throw new Error(`fixture determinism check failed:\n${JSON.stringify(left)}\n${JSON.stringify(right)}`);
    }
    process.stdout.write(`fixture determinism check passed (${left.length} artifacts)\n`);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
