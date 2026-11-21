// Static, Node-only manifest. No third-party dependencies or browser globals.
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { findAttribute, isHtmlSpace, rawTextElements, startsWithFold } from "../render-cut/src/html-scan.mjs";
import { parseThreeEntrance, scanThreeComposite, scanThreeSampled } from "../gpu-export/src/three-entrance.mjs";
import { detectFlipCard } from "../gpu-export/src/flip-card.mjs";
const SOURCE_DIRECTORY = dirname(fileURLToPath(import.meta.url));
export const runtimeRoot = SOURCE_DIRECTORY;
export const registryPath = resolve(runtimeRoot, "src/runtime-registry.js");
export class RenderInputError extends Error {}
export function stripHtmlComments(html) {
  const parts = [];
  let cursor = 0;
  let copied = 0;
  while (true) {
    const at = html.indexOf("<!--", cursor);
    if (at < 0) break;
    const end = html.indexOf("-->", at + 4);
    if (end < 0) break;
    parts.push(html.slice(copied, at));
    cursor = end + 3;
    copied = cursor;
  }
  if (copied === 0) return html;
  parts.push(html.slice(copied));
  return parts.join("");
}
const scanSpace = char => char !== undefined && /\s/u.test(char);
const scanWord = char => char !== undefined && /\w/iu.test(char);
const fold = char => char === "ſ" ? "s" : char === "K" ? "k" : char.toLowerCase();
function foldedAt(source, word, at) {
  if (at + word.length > source.length) return false;
  for (let i = 0; i < word.length; i += 1) if (fold(source[at + i]) !== word[i]) return false;
  return true;
}
function hasDeclarationAttribute(source, from, to, name) {
  for (let at = from; at + name.length <= to; at += 1) {
    if (!scanSpace(source[at - 1]) || !foldedAt(source, name, at)) continue;
    const next = source[at + name.length];
    if (scanSpace(next) || next === "=" || next === ">" || (next === "/" && source[at + name.length + 1] === ">")) return true;
  }
  return false;
}
function hasJsonType(source, from, to) {
  for (let at = from; at + 4 <= to; at += 1) {
    if (scanWord(source[at - 1]) || !foldedAt(source, "type", at)) continue;
    let cursor = at + 4;
    while (scanSpace(source[cursor])) cursor += 1;
    if (source[cursor++] !== "=") continue;
    while (scanSpace(source[cursor])) cursor += 1;
    const quote = source[cursor++];
    if (quote !== '"' && quote !== "'") continue;
    if (cursor + 16 < to && foldedAt(source, "application/json", cursor) && source[cursor + 16] === quote) return true;
  }
  return false;
}
function* declarationMatches(html, entry, protectComments = false) {
  // 宣言を持たないエントリ（dom）は断片から何も読まない。
  if (entry?.declaration === "default" || !entry?.declaration?.attr) return;
  const name = entry.declaration.attr;
  let cursor = 0;
  const lastAngle = html.lastIndexOf(">");
  let noDeclarationUntil = -1;
  let noCommentClose = false;
  const opener = /<script\b/iyu;
  while (cursor < html.length) {
    const at = html.indexOf("<", cursor);
    if (at < 0) break;
    if (protectComments && !noCommentClose && html.startsWith("<!--", at)) {
      const commentEnd = html.indexOf("-->", at + 4);
      if (commentEnd >= 0) {
        cursor = commentEnd + 3;
        continue;
      }
      noCommentClose = true;
    }
    opener.lastIndex = at;
    if (at > noDeclarationUntil && at <= lastAngle && opener.test(html)) {
      const tagEnd = html.indexOf(">", at + 7);
      if (tagEnd >= 0 && hasJsonType(html, at + 7, tagEnd)
        && hasDeclarationAttribute(html, at + 7, tagEnd, name)) {
        let closing = html.indexOf("<", tagEnd + 1);
        while (closing >= 0) {
          if (html[closing + 1] === "/" && foldedAt(html, "script", closing + 2)) {
            let end = closing + 8;
            while (scanSpace(html[end])) end += 1;
            if (html[end] === ">") {
              yield { start: at, opening: html.slice(at, tagEnd + 1), json: html.slice(tagEnd + 1, closing), closing: html.slice(closing, end + 1), end: end + 1 };
              cursor = end + 1;
              break;
            }
          }
          closing = html.indexOf("<", closing + 1);
        }
        if (closing >= 0) continue;
        break;
      }
      noDeclarationUntil = tagEnd;
    }
    cursor = at + 1;
  }
}
export function replaceDeclarations(html, entry, replace, protectComments = false) {
  const pieces = [];
  let copied = 0;
  for (const match of declarationMatches(html, entry, protectComments)) {
    pieces.push(html.slice(copied, match.start), replace(match));
    copied = match.end;
  }
  if (copied === 0) return html;
  pieces.push(html.slice(copied));
  return pieces.join("");
}
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const messageOf = error => error instanceof Error ? error.message : String(error);
const isRelativeReference = value => typeof value === "string" && value !== "" && !value.startsWith("/") && !/^[a-z][a-z\d+.-]*:/iu.test(value);
const escapeScriptJson = json => json.replaceAll("<", "\\u003c");

export function declarationPattern(entry) {
  if (entry?.declaration === "default" || !entry?.declaration?.attr) {
    throw new TypeError(`runtime ${entry?.id ?? "(unknown)"} has no declaration attribute`);
  }
  const attr = entry.declaration.attr.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(<script\\b(?=[^>]*\\btype\\s*=\\s*(?:"application/json"|'application/json'))(?=[^>]*\\s${attr}(?=\\s|=|/?>))[^>]*>)([\\s\\S]*?)(</script\\s*>)`, "giu");
}
export function readDeclarations(html, entry) {
  return [...declarationMatches(stripHtmlComments(html), entry)].map(match => ({
    json: match.json, parse: () => JSON.parse(match.json),
  }));
}
export function scriptApplies(script, descriptor) {
  return !script.when || (Array.isArray(descriptor?.[script.when.nonEmptyArray]) && descriptor[script.when.nonEmptyArray].length > 0);
}
// The legacy export artifact calls browserGlobal directly, so its browser-only
// registration trailer is not part of the frozen inline script bytes.
function exportDrawingSource(source) {
  const marker = "\n// Register with current hosts, or queue until a script-only host boots its registry.";
  const boundary = source.indexOf(marker);
  if (boundary < 0) throw new Error("runtime registration boundary is missing");
  return source.slice(0, boundary);
}
// ランタイム表の共通既定。capabilities は「アダプターが名乗る出力の性質」で、ホストは
// ここを読んで合成・検収の扱いを決める（docs/contract-2026-10-21-part-runtime-v0.md §2）。
const BASE_CAPABILITIES = Object.freeze({
  alpha: "premultiplied",
  readback: "none",
  audio: "none",
});
function capabilities(overrides = {}) {
  return { ...BASE_CAPABILITIES, ...overrides };
}

// DOM 層（宣言なしの HTML）が同じ表に載るための条件宣言。値は 2026-10-21 Station 3 / 6 の
// 実測で決まった集合で、eligibility.mjs はここから条件表を組み立てる（同 §3）。
const DOM_LAYER_CONDITIONS = Object.freeze([
  "embedded-context-same-origin",
  "css-3d-transform",
  "animation-timing",
  "advanced-css",
]);
// 能力プローブ（gpu-export の receipt `gpu.domLayer.capabilities`）が true のときだけ DOM 層の
// 条件として扱う条件。表の宣言としてここに置き、判定（accepts / classify）は capability を見る。
// 未知（プローブ前・キャッシュ無し）と false は従来どおり degraded（= ベイク）。
const DOM_LAYER_CAPABILITY_CONDITIONS = Object.freeze({
  backfaceHidden: Object.freeze(["css-3d-backface-hidden"]),
  // `<video>` は project 相対の src を持ち、音を使わない（muted）ものだけを DOM 層で描く。
  // 外部 URL の video は absolute-external-url が先に落とす（従来どおり）。
  video: Object.freeze(["media-element"]),
});
function domLayerCapabilityConditions(ctx = {}, names = []) {
  const accepted = new Set();
  const used = [];
  if (ctx.backfaceCapability === true) {
    for (const name of DOM_LAYER_CAPABILITY_CONDITIONS.backfaceHidden) {
      if (names.includes(name)) { accepted.add(name); used.push("backfaceHidden"); }
    }
  }
  if (ctx.capability?.video === true) {
    for (const name of DOM_LAYER_CAPABILITY_CONDITIONS.video) {
      if (names.includes(name)) { accepted.add(name); used.push("video"); }
    }
  }
  return { accepted, used };
}
const DOM_ISOLATED_SIGNALS = Object.freeze([
  "self-driving-clock",
  "script-runtime",
  "three-or-canvas-runtime",
]);
const DOM_ISOLATED_CONDITIONS = Object.freeze([
  ...DOM_LAYER_CONDITIONS,
  ...DOM_ISOLATED_SIGNALS,
]);
// 同一オリジン iframe + 仮想時計の `dom-isolated` は既定で無効（gpu-export 契約 §9.1）。
// iframe の中で OSR の描画環境を作り直す限り差が 1 件ずつ見つかるため、ベータでは
// 環境変数 AKARI_GPU_DOM_ISOLATED=1 を明示したときだけ分類する。無効時は classifyIsolated が
// null を返し、分岐点（567dbf132）と同じ degraded（理由 = 条件名の列）へ落ちる = 部品ベイクの
// 候補になる。判定は呼び出しごとに読む（テストと子プロセスが同じ env を見る）。
function domIsolatedEnabled(env = typeof process === "undefined" ? undefined : process.env) {
  return env?.AKARI_GPU_DOM_ISOLATED === "1";
}
const DOM_SAMPLED_CONDITIONS = Object.freeze(["three-or-canvas-runtime", "animation-timing"]);
const DOM_COMPOSITE_CONDITIONS = Object.freeze([
  "three-or-canvas-runtime",
  "animation-timing",
  "css-3d-transform",
  "advanced-css",
]);

export const runtimes = [
  {
    id: "three", declaration: { attr: "data-akari-3d-scene" }, browserGlobal: "threeRuntime",
    capabilities: capabilities({ determinism: "tolerance", size: "declared-box", time: "continuous" }),
    // 3D は mount（render(container, 0)）の後、scene の glTF / texture / フォントが
    // 揃って inspect().status が "ready" になるまで待つ（契約 §3 規律 4）。
    ready: "async",
    host: { mount: "mountThree", frame: "frameThree", draw: "drawThree", afterMount: "afterMountThree", afterDomMount: "afterDomMountThree" },
    conditions: {
      eligibility: [{ name: "three-or-canvas-runtime", test: /data-akari-3d-scene|<canvas\b/iu, kind: "dynamic", rank: 11 }],
    },
    scripts: [{path:"src/vendor/three-bundle.js"}, {path:"src/vendor/vendor-3d-text-bundle.js", when:{nonEmptyArray:"texts"}}, {path:"src/three-runtime.js", exportSource:exportDrawingSource}],
    usesVideoTextures: true, exportRenderOptions: false, exportSceneLabel: "3D",
    browserOptions: { defaultFontUrl: "/__akari/fonts/zen-kaku-gothic-new-black.ttf" },
    assetReferences: (descriptor, ctx) => threeReferences(descriptor, ctx.label, ctx.htmlPath),
    embed: (overlay, ctx) => embedThreeModels(overlay.html, ctx.projectRoot, overlay.id, overlay.vars ?? {},
      { htmlPath: overlay.htmlPath, resolveInput: ctx.resolveDeclaredProjectInput }),
    appliesTo: () => true,
    requiredFor: (category, ctx) => category === "scene3d" && ctx.name === "fragment.html",
    missingMessage: 'fragment.html に <script type="application/json" data-akari-3d-scene> 宣言が見つかりません',
    validate(descriptor, ctx) {
      if (ctx.category === "scene3d" && ctx.name === "fragment.html" &&
          (!descriptor || descriptor.model !== undefined || !Array.isArray(descriptor.texts) || !descriptor.texts.length) &&
          !ctx.payloadFiles.some(file => /\.(?:glb|gltf)$/i.test(file))) ctx.fail("scene3d 素材には glTF 実体（.glb または .gltf）が必要です");
    },
  },
  {
    id: "glass", declaration: {attr:"data-akari-glass-scene"}, browserGlobal:"glassRuntime",
    capabilities: capabilities({ determinism: "tolerance", size: "declared-box", time: "continuous", needs: { backdrop: true } }),
    ready: "sync",
    conditions: {
      eligibility: [{ name: "glass-runtime", test: /data-akari-glass-scene/iu, kind: "dynamic" }],
    },
    scripts:[{path:"src/glass-runtime.js", exportSource:exportDrawingSource}], usesVideoTextures:false,
    fragmentBaseAttribute: "data-akari-glass-base",
    skipDynamicNewUrl: true,
    assetReferences: (descriptor, ctx) => glassReferences(descriptor, ctx.htmlPath, ctx.label),
    embed: (overlay, ctx) => embedGlassBackdrop(overlay, ctx.projectRoot, ctx.resolveDeclaredProjectInput),
    appliesTo: meta => Array.isArray(meta?.requires) && meta.requires.includes("glass-runtime"), requiredFor: () => true,
    validate(descriptor, ctx) {
      const elements = ctx.html.replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/giu, "").replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/giu, "");
      if (ctx.first && !/<[a-z][^>]*\sdata-akari-glass(?=\s|=|\/?>)/iu.test(elements)) ctx.fail(`${ctx.name}: 宣言があるのにガラス面が無い`);
      if (!descriptor || descriptor.backdrop === undefined) return;
      const backdrop = descriptor.backdrop;
      if (typeof backdrop !== "string" || !backdrop.trim() || /^[a-z][a-z\d+.-]*:|^[\/\\]/iu.test(backdrop) || backdrop.includes("\\")) ctx.fail("data-akari-glass-scene.backdrop は相対パスである必要があります");
      else ctx.validateReference(backdrop);
    },
  },
  {
    id: "vgpu", declaration: { attr: "data-akari-vgpu-scene" }, browserGlobal: "vgpuRuntime",
    capabilities: capabilities({ determinism: "bitwise", size: "declared-box", time: "continuous" }),
    ready: "sync",
    host: { mount: "mountVgpu", frame: "frameVgpu", draw: "drawVgpu" },
    conditions: {
      eligibility: [{ name: "vgpu-runtime", test: /data-akari-vgpu-scene/iu, kind: "dynamic", rank: 10 }],
    },
    scripts: [
      { path: "src/vendor/vgpu-bundle.js" },
      { path: "src/vgpu-runtime.js", exportSource: exportDrawingSource },
    ],
    usesVideoTextures: false,
    exportRenderOptions: edit => `{ fps: ${edit.output.fps} }`,
    prepare: "probe",
    appliesTo: () => true,
    validate(descriptor, ctx) {
      // JSON object validation is shared; only one declaration is allowed.
      if (!ctx.first) { ctx.fail("data-akari-vgpu-scene は1個までです"); return; }
    },
  },
  {
    id: "world", declaration: { attr: "data-akari-world-scene" }, browserGlobal: "worldRuntime",
    capabilities: capabilities({ determinism: "tolerance", size: "stage", time: "continuous" }),
    ready: "sync",
    conditions: {
      eligibility: [{ name: "world-runtime", test: /data-akari-world-scene/iu, kind: "dynamic" }],
    },
    scripts: [{ path: "src/vendor/world-camera.js" }, { path: "src/world-runtime.js", exportSource: exportDrawingSource }],
    usesVideoTextures: false, exportRenderOptions: false, exportSceneLabel: "world",
    assetReferences: () => [],
    appliesTo: meta => Array.isArray(meta?.requires) && meta.requires.includes("world-runtime"),
    requiredFor: () => false,
    validate(descriptor, ctx) {
      const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
      const finite = value => typeof value === "number" && Number.isFinite(value);
      const string = value => typeof value === "string" && value.length > 0;
      const tuple = (value, length) => Array.isArray(value) && value.length === length && value.every(finite);
      if (!object(descriptor)) { ctx.fail("data-akari-world-scene は JSON object である必要があります"); return; }
      const allowed = new Set(["schemaVersion", "kind", "frame", "worlds", "zones", "cameraStops", "edges", "retainedNodes", "render"]);
      for (const key of Object.keys(descriptor)) if (!allowed.has(key)) ctx.fail(`data-akari-world-scene.${key} は未知のキーです`);
      if (descriptor.schemaVersion !== 1) ctx.fail("data-akari-world-scene.schemaVersion は 1 である必要があります");
      if (descriptor.kind !== "flat") ctx.fail("data-akari-world-scene.kind は flat である必要があります");
      if (!object(descriptor.frame) || !Number.isFinite(descriptor.frame.width) || descriptor.frame.width <= 0 || !Number.isFinite(descriptor.frame.height) || descriptor.frame.height <= 0) ctx.fail("data-akari-world-scene.frame は正の width / height を持つ必要があります");
      for (const name of ["worlds", "zones", "cameraStops", "edges", "retainedNodes"]) if (!Array.isArray(descriptor[name])) ctx.fail(`data-akari-world-scene.${name} は配列である必要があります`);
      if (Array.isArray(descriptor.worlds) && !descriptor.worlds.every(world => object(world) && string(world.id) && object(world.palette) && object(world.flat) && tuple(world.flat.bounds, 4) && ["dots", "grid", "none"].includes(world.flat.pattern))) ctx.fail("data-akari-world-scene.worlds の形が不正です");
      if (Array.isArray(descriptor.zones) && !descriptor.zones.every(zone => object(zone) && string(zone.id) && string(zone.world) && tuple(zone.c, 2))) ctx.fail("data-akari-world-scene.zones の形が不正です");
      if (Array.isArray(descriptor.cameraStops) && !descriptor.cameraStops.every(stop => object(stop) && string(stop.id) && string(stop.world) && finite(stop.at) && finite(stop.leave) && tuple(stop.c, 3))) ctx.fail("data-akari-world-scene.cameraStops の形が不正です");
      if (Array.isArray(descriptor.edges) && !descriptor.edges.every(edge => object(edge) && string(edge.id) && string(edge.from) && string(edge.to) && string(edge.type) && finite(edge.t0) && finite(edge.t1) && object(edge.transition) && string(edge.transition.kind) && finite(edge.transition.cover) && (edge.switchTime === undefined || finite(edge.switchTime)))) ctx.fail("data-akari-world-scene.edges の形が不正です");
      if (descriptor.render !== undefined && (!object(descriptor.render) || ["dotStep", "margin", "hazeAlpha"].some(name => descriptor.render[name] !== undefined && !finite(descriptor.render[name])))) ctx.fail("data-akari-world-scene.render の形が不正です");
    },
  },
  {
    // 宣言を持たない HTML の描き方。ブラウザへ配るスクリプトは無く、ホスト（gpu-export の
    // DomLayerRuntime / preview-server）が同じ表の 1 エントリとして扱う。
    id: "dom", declaration: "default", scripts: [],
    capabilities: capabilities({ determinism: "tolerance", size: "stage", time: "continuous" }),
    ready: "sync",
    host: { mount: "mountDom", frame: "frameDom" },
    conditions: {
      layer: DOM_LAYER_CONDITIONS,
      // 能力 true の版だけ layer に加わる条件（契約 §15.3）。Eligibility は layer を
      // そのまま集合にするが、accepts / classify が capability を見て採否を決める。
      capabilityLayer: DOM_LAYER_CAPABILITY_CONDITIONS,
      isolated: DOM_ISOLATED_CONDITIONS,
      isolatedSignals: DOM_ISOLATED_SIGNALS,
      sampled: DOM_SAMPLED_CONDITIONS,
      composite: DOM_COMPOSITE_CONDITIONS,
    },
    accepts(html, descriptor, ctx = {}) {
      const names = Array.isArray(ctx.conditions) ? ctx.conditions : [];
      const capability = domLayerCapabilityConditions(ctx, names);
      const accepted = names.every((name) => DOM_LAYER_CONDITIONS.includes(name)
        || capability.accepted.has(name));
      return accepted ? { ok: true } : { ok: false, reason: names.join(", ") };
    },
    classify(html, names, ctx = {}) {
      if (names.length === 0) return { classification: "same", reason: "static-html-sprite" };
      const capability = domLayerCapabilityConditions(ctx, names);
      if (!names.every((name) => DOM_LAYER_CONDITIONS.includes(name)
        || capability.accepted.has(name))) {
        return { classification: "degraded", reason: names.join(", ") };
      }
      const result = { classification: "dom", reason: "dom-layer-draw-element" };
      if (capability.used.length > 0) result.capabilityUsed = capability.used;
      // 裏返しカード（B の形・8 条）は、動く depth transform でも DOM 層で直接描ける
      // （内部 lab/backface-authoring/FINDINGS.md・2026-10-22 Station 2-c）。判定は
      // flip-card.mjs の純関数だけが持ち、ここでは ok のときだけ印を付ける。ok でない
      // 動く depth は Eligibility の従来の depthTransform 経路で degraded へ落ちる。
      if (names.includes("css-3d-transform")) {
        const detection = detectFlipCard(html);
        if (detection.ok) result.flipCard = { cards: detection.cards.length };
      }
      return result;
    },
    // 同一オリジン iframe + 仮想時計で描く断片（Station 3）。適用外は null を返す。
    // 既定は無効（AKARI_GPU_DOM_ISOLATED=1 のときだけ）。null は呼び出し側で
    // 従来の classify（= 分岐点と同じ degraded）へ落ちる。
    classifyIsolated(html, names, ctx = {}) {
      if (!domIsolatedEnabled()) return null;
      if (ctx.threeScene || ctx.hasAnchor) return null;
      if (!names.some((name) => DOM_ISOLATED_SIGNALS.includes(name))) return null;
      if (!names.every((name) => DOM_ISOLATED_CONDITIONS.includes(name))) return null;
      const scripts = scriptInventory(html);
      if (scripts.hasSource) return null;
      if (!scripts.hasInline && !names.includes("three-or-canvas-runtime")) return null;
      return { classification: "dom-isolated", reason: isolatedReason(names) };
    },
  },
];
// 宣言だけを持つエントリの既定フック。`accepts` は `validate` を包み、fail を ok:false にする
// （fail-closed）。`classify` の既定は「まだ GPU 経路を持たない」= degraded（従来どおり）。
function attachRuntimeDefaults(entries) {
  for (const entry of entries) {
    if (!entry || entry.declaration === "default") continue;
    entry.accepts ??= function accepts(html, descriptor, ctx = {}) {
      if (typeof entry.validate !== "function") return { ok: true };
      const errors = [];
      const fail = (message) => errors.push(message);
      let result;
      try {
        result = entry.validate(descriptor, { ...ctx, html, fail, first: ctx.first !== false });
      } catch (error) {
        errors.push(messageOf(error));
      }
      if (Array.isArray(result)) errors.push(...result);
      return errors.length > 0 ? { ok: false, reason: errors[0] } : { ok: true };
    };
    entry.classify ??= (html, names) => ({ classification: "degraded", reason: names.join(", ") });
  }
}
attachRuntimeDefaults(runtimes);

/**
 * Test-only / embedding injection point. Replaces the live table in place so every consumer
 * that already imported `runtimes` sees the same entries (eligibility reads it per call).
 */
export function withRuntimes(entries) {
  if (!Array.isArray(entries)) throw new TypeError("withRuntimes requires an array of runtime entries");
  runtimes.splice(0, runtimes.length, ...entries);
  attachRuntimeDefaults(runtimes);
  return runtimes;
}

/**
 * Serializable view of the table for hosts that run outside Node (page-runtime). Functions are
 * named hooks so the page payload stays JSON.
 */
export function runtimeTable() {
  return runtimes.map((entry) => ({
    id: entry.id,
    declarationAttr: entry.declaration === "default" ? null : entry.declaration.attr,
    capabilities: entry.capabilities,
    ready: entry.ready ?? "sync",
    // ホストが async の待ちで runtime 実体を引くための名前（page-runtime はここだけを見る）。
    browserGlobal: entry.browserGlobal ?? null,
    hooks: entry.host ?? null,
  }));
}

// Shared by the asset CLI and in-process callers (including test-only entries).
export function validateRuntimeDeclarations(html, ctx) {
  const errors = [];
  const fail = message => errors.push(message);
  for (const entry of runtimes) {
    if (entry.appliesTo && !entry.appliesTo(ctx.meta)) continue;
    const declarations = readDeclarations(html, entry);
    if (!declarations.length) {
      if (entry.requiredFor?.(ctx.category, ctx)) {
        fail(entry.missingMessage ?? `${ctx.name} に ${entry.declaration.attr} 宣言が見つかりません`);
        entry.validate?.(null, {...ctx, html:stripHtmlComments(html), fail, first:false});
      }
      continue;
    }
    for (const [index, declaration] of declarations.entries()) {
      let descriptor = null;
      try {
        descriptor = declaration.parse();
        if (!isRecord(descriptor)) { fail(`${entry.declaration.attr} は JSON object である必要があります`); descriptor = null; }
      } catch (error) { fail(`${entry.declaration.attr} の JSON を読めません: ${messageOf(error)}`); }
      const messages = entry.validate?.(descriptor, {...ctx, html:stripHtmlComments(html), fail, first:index === 0});
      if (Array.isArray(messages)) errors.push(...messages);
    }
  }
  return errors;
}
export function browserManifest() {
  const scriptOwners = new Map();
  return { registry: "/__akari/runtimes/registry.js", runtimes: runtimes.map(entry => ({
    id: entry.id,
    selector: entry.declaration === "default" ? ":not(*)" : `script[type="application/json"][${entry.declaration.attr}]`,
    browserGlobal: entry.browserGlobal ?? null, options:entry.browserOptions,
    // プレビューのホストも書き出しと同じ判断材料で待つ（契約 §2）。
    ready: entry.ready ?? "sync",
    capabilities: entry.capabilities,
    fragmentBaseAttribute:entry.fragmentBaseAttribute,
    scripts:(entry.scripts ?? []).map(script => {
      const url = `/${basename(script.path)}`;
      const owner = `${entry.id}:${script.path}`;
      if (scriptOwners.has(url)) {
        throw new Error(`Runtime script URL collision at ${url}: ${scriptOwners.get(url)} and ${owner}`);
      }
      scriptOwners.set(url, owner);
      return {url, when:script.when};
    }),
  })) };
}
export function extractRuntimeAssetReferences(html, htmlPath = "fragment.html", label = "overlay") {
  return runtimes.flatMap(entry => readDeclarations(html, entry).flatMap(declaration => {
    let descriptor;
    try { descriptor = declaration.parse(); }
    catch (error) { throw new RenderInputError(`${label} has invalid ${entry.declaration.attr} JSON: ${messageOf(error)}`); }
    return entry.assetReferences?.(descriptor, {html, htmlPath, label}) ?? [];
  }));
}

// 断片に書かれたパスは断片のフォルダ基準で探し、無ければプロジェクト基準（embedThreeModels の
// threeAssetLocator と同じ規則。内部契約 2026-10-11-3d-place §4）。入力の収集側は path を先に試し、
// 解決できなければ fallbackPath を使う
function threeReferences(descriptor, overlayLabel = "overlay", htmlPath) {
 const raw = [];
 const fragmentDir = typeof htmlPath === "string" && htmlPath && !htmlPath.trimStart().startsWith("<")
   && htmlPath !== "edit.json" ? htmlPath.replaceAll("\\", "/").split("/").slice(0, -1).join("/") : "";
 const references = { push: (reference) => raw.push(reference) };
    if (!isRecord(descriptor)) {
      throw new RenderInputError(`${overlayLabel} 3D model must be a relative path`);
    }
    // texts[] があれば model は任意（contract-2026-08-12-3d-text-rail.md §3.1。
    // rasterize.mjs と three-runtime.js は既にこの緩和を持っていたが、入力収集側の本関数だけが
    // model を無条件必須のままで、texts だけのシーンが render-cut を通らなかった。2026-08-14 修正）
    const hasTexts = Array.isArray(descriptor.texts) && descriptor.texts.length > 0;
    // terrain / lines だけでも 1 シーンとして成立する（three-runtime.js の readDescriptor と同じ緩和）。
    // 入力収集がここで止まると、地形と線だけの断片が render-cut / capture を通らない
    const hasTerrain = descriptor.terrain !== undefined;
    const hasLines = Array.isArray(descriptor.lines) && descriptor.lines.length > 0;
    if (descriptor.model !== undefined) {
      if (!isRelativeReference(descriptor.model)) {
        throw new RenderInputError(`${overlayLabel} 3D model must be a relative path`);
      }
      references.push({ role: "model", path: descriptor.model });
    } else if (!hasTexts && !hasTerrain && !hasLines) {
      throw new RenderInputError(`${overlayLabel} 3D model must be a relative path`);
    }
    // 地形の高さマップと写真テクスチャも実ファイル依存（断片からの相対パス）。
    // 収集しないと入力ハッシュが変わらず、画像を差し替えても再レンダーが走らない
    if (hasTerrain) {
      if (!isRecord(descriptor.terrain)) {
        throw new RenderInputError(`${overlayLabel} terrain must be an object`);
      }
      if (!isRelativeReference(descriptor.terrain.heightmap)) {
        throw new RenderInputError(`${overlayLabel} terrain.heightmap must be a relative path`);
      }
      references.push({ role: "terrain-heightmap", path: descriptor.terrain.heightmap });
      if (descriptor.terrain.texture !== undefined) {
        if (!isRelativeReference(descriptor.terrain.texture)) {
          throw new RenderInputError(`${overlayLabel} terrain.texture must be a relative path`);
        }
        references.push({ role: "terrain-texture", path: descriptor.terrain.texture });
      }
    }
    // texts[].font も実ファイル依存なので入力として数える（rasterize は data URI へ焼き込む）。
    // 収集しないと、フォントを差し替えても入力ハッシュが変わらず再レンダーが走らない
    if (hasTexts) {
      descriptor.texts.forEach((text, index) => {
        if (!isRecord(text) || text.font === undefined) return;
        if (!isRelativeReference(text.font)) {
          throw new RenderInputError(
            `${overlayLabel} texts.${text.id ?? index}.font must be a relative path`,
          );
        }
        references.push({ role: `text-font:${text.id ?? index}`, path: text.font });
      });
    }
    if (descriptor.environment?.map !== undefined) {
      if (!isRelativeReference(descriptor.environment.map)) {
        throw new RenderInputError(`${overlayLabel} environment.map must be a relative path`);
      }
      references.push({ role: "environment", path: descriptor.environment.map });
    }
    if (descriptor.materialOverrides !== undefined) {
      if (!isRecord(descriptor.materialOverrides)) throw new RenderInputError(`${overlayLabel} materialOverrides must be an object`);
      for (const [name, override] of Object.entries(descriptor.materialOverrides)) {
        if (!isRecord(override) || !isRelativeReference(override.texture)) {
          throw new RenderInputError(`${overlayLabel} materialOverrides.${name}.texture must be a relative path`);
        }
        references.push({ role: `texture:${name}`, path: override.texture });
      }
    }
 return raw.map((reference) => {
   const local = reference.path.replaceAll("\\", "/").replace(/^\.\//u, "");
   return fragmentDir ? { ...reference, path: `${fragmentDir}/${local}`, fallbackPath: reference.path } : reference;
 });
}
function glassReferences(descriptor, htmlPath = "fragment.html", overlayLabel = "overlay") {
 const references = [];
    if (!isRecord(descriptor)) throw new RenderInputError(`${overlayLabel} glass scene must be a JSON object`);
    if (descriptor.backdrop === undefined) return references;
    if (!isRelativeReference(descriptor.backdrop) || descriptor.backdrop.includes("\\")) {
      throw new RenderInputError(`${overlayLabel} glass backdrop must be a relative path`);
    }
    references.push({ role: "glass-backdrop", path: join(dirname(htmlPath), descriptor.backdrop) });
 return references;
}
export function extractThreeSceneAssetReferences(html, overlayLabel = "overlay") {
 const entry = runtimes.find(entry => entry.id === "three");
 return readDeclarations(html, entry).flatMap(d => {
 let descriptor; try { descriptor = d.parse(); } catch(error) { throw new RenderInputError(`${overlayLabel} has invalid ${entry.declaration.attr} JSON: ${messageOf(error)}`); }
 return entry.assetReferences(descriptor, {label:overlayLabel});
 });
}
export function extractGlassSceneAssetReferences(html, htmlPath = "fragment.html", overlayLabel = "overlay") {
 const entry = runtimes.find(entry => entry.id === "glass");
 return readDeclarations(html, entry).flatMap(d => {
 let descriptor; try { descriptor = d.parse(); } catch(error) { throw new RenderInputError(`${overlayLabel} has invalid ${entry.declaration.attr} JSON: ${messageOf(error)}`); }
 return entry.assetReferences(descriptor, {htmlPath,label:overlayLabel});
 });
}
const DEFAULT_THREE_FONT_PATH = resolve(
  SOURCE_DIRECTORY,
  "test-harness/fonts/ZenKakuGothicNew-Black.ttf",
);
let defaultThreeFontDataUri;
function resolveDefaultThreeFontDataUri() {
  defaultThreeFontDataUri ??=
    `data:font/ttf;base64,${readFileSync(DEFAULT_THREE_FONT_PATH).toString("base64")}`;
  return defaultThreeFontDataUri;
}
const TEXTURE_MIME_TYPES = new Map([
  [".avif", "image/avif"],
  [".bmp", "image/bmp"],
  [".gif", "image/gif"],
  [".jfif", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".webp", "image/webp"],
  // 動画テクスチャ。原本ではなく編集用 720p プロキシを差すこと（skills/overlay-authoring/3d.md）
  [".m4v", "video/mp4"],
  [".mov", "video/quicktime"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
]);
// 動画テクスチャの上限。「原本を黙って通さない」（skills/overlay-authoring/3d.md）を実際に効かせる。
// 解像度ではなくバイト数で見るのは、シート生成が同期・純関数で ffprobe を呼ばないため
// （呼ぶと単体テストが使う極小のダミー動画も読めなくなる）。24MB は 720p / H.264 / CRF 23 なら
// 数分ぶんに相当し、実運用のプロキシは通るが 4K マスターは通らない目安。
// 埋め込みは base64（約 1.37 倍）になり、プレビューは毎 tick これをシークする
const MAX_VIDEO_TEXTURE_BYTES = 24 * 1024 * 1024;
// texts[].font の埋め込み用 MIME。troika は XMLHttpRequest(responseType:"arraybuffer") で読んで
// 自前パーサへ渡すだけなので実行上は無関係だが、data URI の型として正しい値を残す
const FONT_MIME_TYPES = new Map([
  [".otf", "font/otf"],
  [".ttf", "font/ttf"],
]);

function embedGlassBackdrop(overlay, projectRoot, resolveDeclaredProjectInput) {
  const references = extractGlassSceneAssetReferences(overlay.html, overlay.htmlPath, overlay.id);
  let index = 0;
  return replaceDeclarations(overlay.html, runtimes.find(entry => entry.id === "glass"),
    ({ opening, json, closing }) => {
      const descriptor = JSON.parse(json);
      if (descriptor.backdrop !== undefined) {
        const reference = references[index++];
        const binding = resolveDeclaredProjectInput(projectRoot, reference.path, `overlay:${overlay.id}:glass-backdrop`);
        const mime = textureMimeType(reference.path);
        if (!mime.startsWith("image/")) throw new TypeError("glass backdrop must be a still image");
        descriptor.backdrop = `data:${mime};base64,${readFileSync(binding).toString("base64")}`;
      }
      return opening + JSON.stringify(descriptor).replace(/</gu, "\\u003c") + closing;
    }, true);
}

// 3D の宣言に書かれたパスの実体を探す。断片に書かれたパスは断片のフォルダ基準（無ければ従来どおり
// プロジェクト基準）、item の source.vars から来たパスはプロジェクト基準。resolveInput（render-cut の
// resolveDeclaredProjectInput）があればプロジェクトの外への脱出を拒み、参照で置いた素材はライブラリから読む
// （内部契約 2026-10-11-3d-place §4）
function threeAssetLocator(projectRoot, htmlPath, resolveInput, overlayId) {
  const fragmentDir = typeof htmlPath === "string" && htmlPath && !htmlPath.trimStart().startsWith("<")
    ? htmlPath.replaceAll("\\", "/").split("/").slice(0, -1).join("/") : "";
  const absoluteOf = (path) => resolveInput
    ? resolveInput(projectRoot, path, `overlay:${overlayId}:3d-asset`)
    : resolve(projectRoot, path);
  return (path, origin) => {
    const normalized = path.replaceAll("\\", "/").replace(/^\.\//u, "");
    if (origin === "fragment" && fragmentDir) {
      try {
        const local = absoluteOf(`${fragmentDir}/${normalized}`);
        if (existsSync(local)) return local;
      } catch {
        // 断片のフォルダに無ければプロジェクト基準へ（後方互換）
      }
    }
    return absoluteOf(normalized);
  };
}

function embedThreeModels(html, projectRoot, overlayId, overlayVars, { htmlPath, resolveInput } = {}) {
  if (!/data-akari-3d-scene/u.test(stripHtmlComments(html))) return html;
  const locate = threeAssetLocator(projectRoot, htmlPath, resolveInput, overlayId);
  let declarationCount = 0;
  const embedded = replaceDeclarations(html, runtimes.find(entry => entry.id === "three"),
    ({ opening: openingTag, json: jsonText, closing: closingTag }) => {
      declarationCount += 1;
      let descriptor;
      try {
        descriptor = JSON.parse(jsonText);
      } catch (error) {
        throw new Error(
          `3D overlay ${overlayId} has invalid data-akari-3d-scene JSON: ${error.message}`,
        );
      }
      if (!descriptor || typeof descriptor !== "object" || Array.isArray(descriptor)) {
        throw new TypeError(`3D overlay ${overlayId} scene declaration must be a JSON object`);
      }
      // texts[] があれば model は任意（three-runtime.js readDescriptor と同じ緩和。
      // contract-2026-08-12-3d-text-rail.md §3.1）
      const hasTexts = Array.isArray(descriptor.texts) && descriptor.texts.length > 0;
      // terrain / lines だけでも 1 シーン（three-runtime.js readDescriptor と同じ緩和）
      const hasTerrain = descriptor.terrain !== undefined;
      const hasLines = Array.isArray(descriptor.lines) && descriptor.lines.length > 0;
      if (descriptor.model !== undefined
        && (typeof descriptor.model !== "string" || descriptor.model.length === 0)) {
        throw new TypeError(`3D overlay ${overlayId} scene model must be a relative path`);
      }
      if (descriptor.model === undefined && !hasTexts && !hasTerrain && !hasLines) {
        throw new TypeError(`3D overlay ${overlayId} scene model must be a relative path`);
      }
      if (typeof descriptor.model === "string"
        && (descriptor.model.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(descriptor.model))) {
        throw new TypeError(`3D overlay ${overlayId} scene model must be a relative path`);
      }
      const embeddedDescriptor = { ...descriptor };
      if (typeof descriptor.model === "string") {
        const modelPath = locate(descriptor.model, "fragment");
        const model = readFileSync(modelPath);
        embeddedDescriptor.model = `data:model/gltf-binary;base64,${model.toString("base64")}`;
      }
      if (hasTexts) {
        embeddedDescriptor.texts = descriptor.texts.map((textDescriptor) => {
          const font = textDescriptor.font;
          if (font === undefined) {
            return { ...textDescriptor, font: resolveDefaultThreeFontDataUri() };
          }
          if (typeof font !== "string"
            || font.length === 0
            || font.startsWith("/")
            || /^[a-z][a-z\d+.-]*:/i.test(font)) {
            throw new TypeError(
              `3D overlay ${overlayId} texts.${textDescriptor.id}.font must be a relative path`,
            );
          }
          const extension = extname(font).toLowerCase();
          const mimeType = FONT_MIME_TYPES.get(extension);
          if (!mimeType) {
            throw new TypeError(
              `3D overlay ${overlayId} texts.${textDescriptor.id}.font has an unsupported type: ${extension || "none"}`,
            );
          }
          const fontFile = readFileSync(locate(font, "fragment"));
          return {
            ...textDescriptor,
            font: `data:${mimeType};base64,${fontFile.toString("base64")}`,
          };
        });
      }
      if (descriptor.environment?.map !== undefined) {
        const map = descriptor.environment.map;
        if (typeof map !== "string"
          || map.length === 0
          || map.startsWith("/")
          || /^[a-z][a-z\d+.-]*:/i.test(map)) {
          throw new TypeError(`3D overlay ${overlayId} environment.map must be a relative path`);
        }
        const mimeType = textureMimeType(map);
        if (!mimeType.startsWith("image/")) {
          throw new TypeError(
            `3D overlay ${overlayId} environment.map must be an equirectangular image: ${map}`,
          );
        }
        const image = readFileSync(locate(map, "fragment"));
        embeddedDescriptor.environment = {
          ...descriptor.environment,
          map: `data:${mimeType};base64,${image.toString("base64")}`,
        };
      }
      if (descriptor.materialOverrides !== undefined) {
        if (!descriptor.materialOverrides
          || typeof descriptor.materialOverrides !== "object"
          || Array.isArray(descriptor.materialOverrides)) {
          throw new TypeError(`3D overlay ${overlayId} materialOverrides must be an object`);
        }
        embeddedDescriptor.materialOverrides = Object.fromEntries(
          Object.entries(descriptor.materialOverrides).map(([materialName, override]) => {
            if (!materialName
              || !override
              || typeof override !== "object"
              || Array.isArray(override)
              || Object.keys(override).some(
                (key) => !["texture", "textureVar", "brightness", "target", "fit", "fitVar"].includes(key)
              )
              || typeof override.texture !== "string"
              || override.texture.length === 0) {
              throw new TypeError(
                `3D overlay ${overlayId} materialOverrides.${materialName}.texture must be a relative path`,
              );
            }
            if (override.textureVar !== undefined
              && (typeof override.textureVar !== "string"
                || !/^--[A-Za-z_][A-Za-z0-9_-]*$/u.test(override.textureVar))) {
              throw new TypeError(
                `3D overlay ${overlayId} materialOverrides.${materialName}.textureVar must be a CSS custom property name`,
              );
            }
            const variableTexture = override.textureVar === undefined
              ? undefined
              : overlayVars[override.textureVar];
            let texturePath = typeof variableTexture === "string" && variableTexture.length > 0
              ? variableTexture
              : override.texture;
            let textureOrigin = texturePath === override.texture ? "fragment" : "vars";
            const textureVariableMatch = /^var\(\s*(--[\w-]+)\s*\)$/u.exec(texturePath);
            if (textureVariableMatch) {
              const resolvedTexture = overlayVars[textureVariableMatch[1]];
              if (typeof resolvedTexture !== "string" || resolvedTexture.length === 0) {
                throw new TypeError(
                  `3D overlay ${overlayId} materialOverrides.${materialName}.texture must be a relative path`,
                );
              }
              texturePath = resolvedTexture;
              textureOrigin = "vars";
            }
            if (texturePath.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(texturePath)) {
              throw new TypeError(
                `3D overlay ${overlayId} materialOverrides.${materialName}.texture must be a relative path`,
              );
            }
            const texture = readFileSync(locate(texturePath, textureOrigin));
            const mimeType = textureMimeType(texturePath);
            if (mimeType.startsWith("video/") && texture.length > MAX_VIDEO_TEXTURE_BYTES) {
              throw new Error(
                `3D overlay ${overlayId} materialOverrides.${materialName}.texture is too large `
                  + `(${Math.round(texture.length / 1024 / 1024)}MiB > ${MAX_VIDEO_TEXTURE_BYTES / 1024 / 1024}MiB): `
                  + `${texturePath}\n`
                  + "  Give the 720p editing proxy, not the master. The sheet embeds this as base64\n"
                  + "  (~1.37x), and live preview seeks it on every tick.\n"
                  + `  ffmpeg -i <master> -vf scale=-2:720 -c:v libx264 -crf 23 -preset medium `
                  + "-pix_fmt yuv420p -an <proxy>.mp4",
              );
            }
            return [materialName, {
              ...override,
              texture: `data:${mimeType};base64,${texture.toString("base64")}`,
              textureVar: undefined,
            }];
          }),
        );
      }
      if (hasTerrain) {
        const terrain = descriptor.terrain;
        if (!terrain || typeof terrain !== "object" || Array.isArray(terrain)) {
          throw new TypeError(`3D overlay ${overlayId} terrain must be an object`);
        }
        const heightmap = terrain.heightmap;
        if (typeof heightmap !== "string"
          || heightmap.length === 0
          || heightmap.startsWith("/")
          || /^[a-z][a-z\d+.-]*:/i.test(heightmap)) {
          throw new TypeError(`3D overlay ${overlayId} terrain.heightmap must be a relative path`);
        }
        const heightmapType = textureMimeType(heightmap);
        if (heightmapType !== "image/png") {
          throw new TypeError(
            `3D overlay ${overlayId} terrain.heightmap must be a PNG image: ${heightmap}`,
          );
        }
        const embeddedTerrain = {
          ...terrain,
          heightmap: `data:${heightmapType};base64,${readFileSync(locate(heightmap, "fragment")).toString("base64")}`,
        };
        if (terrain.texture !== undefined) {
          const terrainTexture = terrain.texture;
          if (typeof terrainTexture !== "string"
            || terrainTexture.length === 0
            || terrainTexture.startsWith("/")
            || /^[a-z][a-z\d+.-]*:/i.test(terrainTexture)) {
            throw new TypeError(`3D overlay ${overlayId} terrain.texture must be a relative path`);
          }
          const textureType = textureMimeType(terrainTexture);
          if (!textureType.startsWith("image/")) {
            throw new TypeError(
              `3D overlay ${overlayId} terrain.texture must be an image: ${terrainTexture}`,
            );
          }
          embeddedTerrain.texture =
            `data:${textureType};base64,${readFileSync(locate(terrainTexture, "fragment")).toString("base64")}`;
        }
        embeddedDescriptor.terrain = embeddedTerrain;
      }
      return `${openingTag}${escapeScriptJson(JSON.stringify(embeddedDescriptor))}${closingTag}`;
    },
  );
  if (declarationCount === 0) {
    throw new Error(
      `3D overlay ${overlayId} must declare <script type="application/json" data-akari-3d-scene>`,
    );
  }
  return embedded;
}

function textureMimeType(path) {
  const extension = extname(path).toLowerCase();
  const mimeType = TEXTURE_MIME_TYPES.get(extension);
  if (!mimeType) throw new TypeError(`Unsupported material override texture type: ${extension || "none"}`);
  return mimeType;
}

// --- 宣言の読み取り（DOM 層の script 目録と 3D 直描き判定で共有） ---

function quotedJsonType(source, from, to) {
  for (let at = findAttribute(source, "type", from, to); at >= 0;
    at = findAttribute(source, "type", at + 1, to)) {
    let cursor = at + 4;
    while (isHtmlSpace(source[cursor])) cursor += 1;
    if (source[cursor++] !== "=") continue;
    while (isHtmlSpace(source[cursor])) cursor += 1;
    const quote = source[cursor++];
    if ((quote === '"' || quote === "'") && cursor + 16 < to
      && startsWithFold(source, "application/json", cursor)
      && (source[cursor + 16] === '"' || source[cursor + 16] === "'")) return true;
  }
  return false;
}
export { quotedJsonType };

// 同一オリジンの隔離文書は断片 HTML から組む。`<script src>` は時計が順序を決められない
// 2 回目の取得になるので、inline の本体だけを通す。
function scriptInventory(html) {
  let hasInline = false;
  let hasSource = false;
  for (const script of rawTextElements(html, "script")) {
    if (quotedJsonType(html, script.start + 7, script.bodyStart - 1)) continue;
    const openingTag = html.slice(script.start, script.bodyStart);
    if (findAttribute(openingTag, "src", 7, openingTag.length) >= 0) hasSource = true;
    else hasInline = true;
  }
  return { hasInline, hasSource };
}

function isolatedReason(names) {
  if (names.includes("self-driving-clock")) return "dom-isolated-virtual-clock";
  if (names.includes("script-runtime")) return "dom-isolated-inline-script";
  return "dom-isolated-plain-canvas";
}

// --- 3D 直描き（canvas テクスチャ 1 枚）の判定。eligibility から移設（計算は同じ） ---

function threeHtmlSpace(char) {
  return char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f";
}

function threeAsciiLetter(char) {
  return char !== undefined && ((char >= "a" && char <= "z") || (char >= "A" && char <= "Z"));
}

function threeNameChar(char) {
  return threeAsciiLetter(char) || (char >= "0" && char <= "9")
    || char === "-" || char === "_" || char === ":";
}

function threeCssNameChar(char) {
  return threeAsciiLetter(char) || (char >= "0" && char <= "9")
    || char === "-" || char === "_";
}

function threeTagAttributes(tag, nameEnd) {
  const attributes = { style: null, type: null, fallback: false, scene: false };
  const seen = new Set();
  for (let at = nameEnd; at < tag.length;) {
    const beforeSpace = at;
    while (threeHtmlSpace(tag[at])) at += 1;
    if (tag[at] === ">" || (tag[at] === "/" && tag[at + 1] === ">")) return attributes;
    if (at === beforeSpace) return null;
    const start = at;
    while (at < tag.length && !threeHtmlSpace(tag[at]) && !["=", "/", ">"].includes(tag[at])) at += 1;
    if (at === start) return null;
    const name = tag.slice(start, at).toLowerCase();
    if (/["'<=]/u.test(name) || seen.has(name)) return null;
    seen.add(name);
    let equalsAt = at;
    while (threeHtmlSpace(tag[equalsAt])) equalsAt += 1;
    let value = null;
    if (tag[equalsAt] === "=") {
      at = equalsAt + 1;
      while (threeHtmlSpace(tag[at])) at += 1;
      const quote = tag[at] === '"' || tag[at] === "'" ? tag[at++] : null;
      const valueStart = at;
      if (quote) {
        at = tag.indexOf(quote, at);
        if (at < 0) return null;
        if (name === "style" || name === "type") value = tag.slice(valueStart, at);
        at += 1;
      } else {
        while (at < tag.length && !threeHtmlSpace(tag[at]) && tag[at] !== ">") at += 1;
        if (at === valueStart || /["'<=`]/u.test(tag.slice(valueStart, at))) return null;
        if (name === "style" || name === "type") value = tag.slice(valueStart, at);
      }
      if (!threeHtmlSpace(tag[at]) && tag[at] !== ">" && !(tag[at] === "/" && tag[at + 1] === ">")) return null;
    }
    if (name === "style") attributes.style = value;
    else if (name === "type") attributes.type = value;
    else if (name === "data-akari-3d-fallback") attributes.fallback = true;
    else if (name === "data-akari-3d-scene") attributes.scene = true;
  }
  return null;
}

function threeTagAt(html, start) {
  let at = start + 1;
  const closing = html[at] === "/";
  if (closing) at += 1;
  if (!threeAsciiLetter(html[at])) return null;
  const nameStart = at;
  while (threeNameChar(html[at])) at += 1;
  if (!threeHtmlSpace(html[at]) && html[at] !== ">" && html[at] !== "/") return null;
  const name = html.slice(nameStart, at).toLowerCase();
  if (closing) {
    while (threeHtmlSpace(html[at])) at += 1;
    return html[at] === ">" ? { name, closing, end: at + 1 } : null;
  }
  let quote = null;
  for (let cursor = at; cursor < html.length; cursor += 1) {
    const char = html[cursor];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "<") return null;
    else if (char === ">") {
      const tag = html.slice(start, cursor + 1);
      const attributes = threeTagAttributes(tag, at - start);
      return attributes ? { name, closing, end: cursor + 1, attributes,
        selfClosing: tag.endsWith("/>") } : null;
    }
  }
  return null;
}

const THREE_LAYOUT_TAGS = new Set(["div", "span", "section", "article", "main"]);
const THREE_VOID_TAGS = new Set(["img", "br"]);
// 未知の CSS が絵を変える可能性を残さないため、拒否リストではなく許可リストにする。
const THREE_LAYOUT_PROPERTIES = new Set((
  "position inset inset-block inset-inline inset-block-start inset-block-end inset-inline-start inset-inline-end "
  + "top right bottom left width height min-width min-height max-width max-height margin margin-top margin-right margin-bottom margin-left "
  + "display box-sizing z-index pointer-events aspect-ratio flex flex-direction flex-wrap flex-flow flex-grow flex-shrink flex-basis order "
  + "grid grid-template grid-template-columns grid-template-rows grid-template-areas grid-area grid-row grid-column grid-auto-flow grid-auto-rows grid-auto-columns "
  + "align-items align-self align-content justify-items justify-self justify-content place-items place-self place-content gap row-gap column-gap "
  + "color font font-family font-size font-weight font-style line-height letter-spacing text-align white-space"
).split(" "));

function threeLayoutDeclaration(source) {
  const declaration = source.trim();
  if (!declaration) return true;
  const colon = declaration.indexOf(":");
  if (colon <= 0) return false;
  const property = declaration.slice(0, colon).trim().toLowerCase();
  const value = declaration.slice(colon + 1).trim();
  return Boolean(value)
    && /^(?:--[a-z0-9_-]+|[a-z][a-z-]*)$/u.test(property)
    && (property.startsWith("--") || THREE_LAYOUT_PROPERTIES.has(property))
    && (property !== "display"
      || /^(?:block|inline|inline-block|flex|inline-flex|grid|inline-grid|contents|flow-root)(?:\s*!important)?$/iu.test(value));
}

function threeSelectorList(source) {
  for (const part of source.split(",")) {
    const selector = part.trim();
    if (!selector) return false;
    let anchored = false;
    let complete = false;
    for (let at = 0; at < selector.length;) {
      const char = selector[at];
      if (threeHtmlSpace(char)) {
        while (threeHtmlSpace(selector[at])) at += 1;
        if (at < selector.length && !">+~".includes(selector[at])) complete = false;
      } else if (">+~".includes(char)) {
        if (!complete) return false;
        complete = false;
        at += 1;
      } else if (char === ".") {
        at += 1;
        const start = at;
        while (threeCssNameChar(selector[at])) at += 1;
        if (at === start) return false;
        anchored = complete = true;
      } else if (char === "[") {
        const fallback = "[data-akari-3d-fallback]";
        const canvas = "[data-akari-3d-canvas]";
        if (startsWithFold(selector, fallback, at)) at += fallback.length;
        else if (startsWithFold(selector, canvas, at)) at += canvas.length;
        else return false;
        anchored = complete = true;
      } else if (threeAsciiLetter(char)) {
        while (threeCssNameChar(selector[at])) at += 1;
        complete = true;
      } else return false;
    }
    if (!complete || (!anchored && selector.toLowerCase() !== "canvas")) return false;
  }
  return true;
}

// 引用符・コメント・区切りを同時に読み、CSS の見かけ上の宣言を信用しない。
function threeLayoutCss(css, stylesheet) {
  let inRule = !stylesheet;
  let quote = null;
  let copyStart = 0;
  const pieces = [];
  const take = (end, next) => {
    pieces.push(css.slice(copyStart, end));
    const segment = pieces.join("");
    pieces.length = 0;
    copyStart = next;
    return segment;
  };
  for (let at = 0; at < css.length; at += 1) {
    const char = css[at];
    if (char === "&" || char === "\\" || startsWithFold(css, "url(", at)) return false;
    if (quote) {
      if (char === quote) quote = null;
      else if (char === "{" || char === "}" || char === ";" || char === "\n"
        || char === "\r" || char === "\f" || char === "\u2028" || char === "\u2029"
        || css.startsWith("/*", at) || css.startsWith("*/", at)) return false;
      continue;
    }
    if (css.startsWith("/*", at)) {
      const close = css.indexOf("*/", at + 2);
      if (close < 0 || css.slice(at, close + 2).includes("&")) return false;
      pieces.push(css.slice(copyStart, at));
      at = close + 1;
      copyStart = at + 1;
      continue;
    }
    if (css.startsWith("*/", at)) return false;
    if (char === '"' || char === "'") { quote = char; continue; }
    if (char === ";") {
      if (!inRule || !threeLayoutDeclaration(take(at, at + 1))) return false;
    } else if (char === "{") {
      if (!stylesheet || inRule || !threeSelectorList(take(at, at + 1))) return false;
      inRule = true;
    } else if (char === "}") {
      if (!stylesheet || !inRule || !threeLayoutDeclaration(take(at, at + 1))) return false;
      inRule = false;
    }
  }
  if (quote || (stylesheet && inRule)) return false;
  const tail = take(css.length, css.length);
  return stylesheet ? !tail.trim() : threeLayoutDeclaration(tail);
}

function threeRawClose(html, name, start) {
  for (let at = html.indexOf("<", start); at >= 0; at = html.indexOf("<", at + 1)) {
    if (html[at + 1] !== "/" || !startsWithFold(html, name, at + 2)) continue;
    let end = at + 2 + name.length;
    if (!threeHtmlSpace(html[end]) && html[end] !== "/" && html[end] !== ">") continue;
    while (threeHtmlSpace(html[end])) end += 1;
    if (html[end] === ">") return { start: at, end: end + 1 };
    return null;
  }
  return null;
}

function threeOnlyHtmlSpace(html, start, end) {
  for (let at = start; at < end; at += 1) if (!threeHtmlSpace(html[at])) return false;
  return true;
}

// #128: 直描きが出すのは 3D canvas のテクスチャ 1 枚だけ。見出し・画像・箱の背景や枠、
// 断片内 CSS の変形や不透明度は出ない。canvas とレイアウトだけを残し、他は composite へ回す。
function isThreeOnlyOverlay(html, conditions, overlay) {
  // アンカー付き HTML は canvas の外に描かれる。直描きでは転写できないため composite へ。
  if (/data-akari-3d-anchor(?=[\s=/>])/iu.test(html)) return false;
  const visualConditions = conditions.filter((condition) => condition !== "item-keyframes");
  if (visualConditions.length !== 1 || visualConditions[0] !== "three-or-canvas-runtime") return false;
  const hasValidKeys = (points) => Array.isArray(points) && points.length >= 2
    && points.every((point) => Number.isFinite(point?.t));
  const keyed = hasValidKeys(overlay.keyframes)
    || hasValidKeys(overlay.motionSource?.keyframes)
    || overlay.motionParents?.some((parent) => hasValidKeys(parent?.keyframes));
  if (Object.hasOwn(overlay, "keyframes") && !hasValidKeys(overlay.keyframes)) return false;
  if (!keyed && (Object.hasOwn(overlay, "motion") || Object.hasOwn(overlay, "motionSource")
    || (Array.isArray(overlay.motionParents) && overlay.motionParents.length > 0))) return false;
  if (overlay.motion?.in?.preset === "wipe" || overlay.motion?.out?.preset === "wipe"
    || overlay.motionSource?.motion?.in?.preset === "wipe"
    || overlay.motionSource?.motion?.out?.preset === "wipe"
    || overlay.motionParents?.some((parent) => parent?.motion?.in?.preset === "wipe"
      || parent?.motion?.out?.preset === "wipe")) return false;
  let cursor = 0;
  let fallbacks = 0;
  let fallbackDepth = 0;
  const stack = [];
  let scripts = 0;
  while (cursor < html.length) {
    const at = html.indexOf("<", cursor);
    if (at < 0) break;
    if (fallbackDepth === 0 && !threeOnlyHtmlSpace(html, cursor, at)) return false;
    if (html.startsWith("<!--", at)) {
      const body = at + 4;
      if (html[body] === ">" || html.startsWith("->", body)) return false;
      const close = html.indexOf("-->", body);
      if (close < 0 || html.slice(body, close).includes("--!>")) return false;
      cursor = close + 3;
      continue;
    }
    if (html[at + 1] === "!") return false;
    const tag = threeTagAt(html, at);
    if (!tag) return false;
    cursor = tag.end;
    const { name, closing } = tag;
    if (closing) {
      const opened = stack.pop();
      if (opened?.name !== name) return false;
      if (opened.fallback) fallbackDepth -= 1;
      continue;
    }
    const { attributes, selfClosing } = tag;
    const inFallback = fallbackDepth > 0;
    const fallback = attributes.fallback;
    if (fallback && !THREE_LAYOUT_TAGS.has(name)) return false;
    // ランタイムが隠すのは最初のフォールバックだけなので、外側に 2 個目があれば直描きできない。
    if (fallback && !inFallback && ++fallbacks > 1) return false;
    if (inFallback) {
      if (!THREE_LAYOUT_TAGS.has(name) && !THREE_VOID_TAGS.has(name) && name !== "style") return false;
    } else if (!THREE_LAYOUT_TAGS.has(name) && name !== "canvas" && name !== "style" && name !== "script") return false;
    if (selfClosing && !THREE_VOID_TAGS.has(name)) return false;
    if (!inFallback && !fallback && attributes.style !== null
      && !threeLayoutCss(attributes.style, false)) return false;
    if (name === "style" || name === "script") {
      const close = threeRawClose(html, name, cursor);
      if (!close) return false;
      // <style> は置き場所によらず文書全体に効くため、フォールバック内も検査する。
      if (name === "style" && !threeLayoutCss(html.slice(cursor, close.start), true)) return false;
      if (name === "script") {
        scripts += 1;
        if (scripts > 1 || attributes.type?.toLowerCase() !== "application/json" || !attributes.scene) return false;
      }
      cursor = close.end;
      continue;
    }
    if (!THREE_VOID_TAGS.has(name)) {
      stack.push({ name, fallback: inFallback || fallback });
      if (inFallback || fallback) fallbackDepth += 1;
    }
  }
  return stack.length === 0 && threeOnlyHtmlSpace(html, cursor, html.length) && scripts === 1;
}

// --- vgpu 宣言の検証（vgpu 契約 v0。eligibility から移設） ---

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function keys(value, allowed, label) {
  if (!object(value)) throw new TypeError(`${label} must be an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw new TypeError(`${label}: unsupported key ${key}`);
  }
}
function validateVgpuDescriptor(value) {
  if (object(value) && value.mode === 'stateful') return validateVgpuStatefulDescriptor(value);
  keys(value, ['version', 'mode', 'alphaMode', 'seed', 'uniforms', 'passes'], 'vgpu');
  if (value.version !== 0) throw new TypeError('vgpu version must be 0');
  if (value.mode !== 'pure') throw new TypeError('vgpu mode must be pure');
  if (value.alphaMode !== undefined && value.alphaMode !== 'premultiplied') throw new TypeError('vgpu alphaMode must be premultiplied');
  if (value.seed !== undefined && !Number.isFinite(value.seed)) throw new TypeError('vgpu seed must be finite');
  const uniforms = value.uniforms === undefined ? {} : value.uniforms;
  if (!object(uniforms)) throw new TypeError('vgpu uniforms must be an object');
  for (const [key, uniform] of Object.entries(uniforms)) {
    if (!Number.isFinite(uniform) && !(Array.isArray(uniform) && uniform.length >= 2
      && uniform.length <= 4 && uniform.every(Number.isFinite))) throw new TypeError(`vgpu uniform ${key} must be f32 or vec2f/3f/4f`);
  }
  if (!Array.isArray(value.passes) || !value.passes.length) throw new TypeError('vgpu passes must be nonempty');
  const seen = new Set();
  const passes = value.passes.map((pass) => {
    keys(pass, ['id', 'wgsl', 'inputs', 'scale', 'format'], 'vgpu pass');
    if (typeof pass.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(pass.id) || seen.has(pass.id)) throw new TypeError('vgpu pass id must be valid and unique');
    if (typeof pass.wgsl !== 'string' || !pass.wgsl.trim()) throw new TypeError('vgpu pass wgsl must be nonempty');
    const inputs = pass.inputs === undefined ? [] : pass.inputs;
    if (!Array.isArray(inputs) || inputs.length > 8 || inputs.some(id => typeof id !== 'string' || !seen.has(id))) throw new TypeError('vgpu inputs must reference up to 8 earlier passes');
    if (pass.scale !== undefined && (!Number.isFinite(pass.scale) || pass.scale <= 0)) throw new TypeError('vgpu pass scale must be positive');
    if (pass.format !== undefined && !['rgba8unorm', 'rgba16float'].includes(pass.format)) throw new TypeError('vgpu pass format must be rgba8unorm or rgba16float');
    seen.add(pass.id);
    return { ...pass, inputs, scale: pass.scale === undefined ? 1 : pass.scale };
  });
  return { ...value, alphaMode: 'premultiplied', seed: value.seed === undefined ? 0 : value.seed, uniforms, passes };
}

function validateVgpuStatefulDescriptor(value) {
  keys(value, ['version', 'mode', 'alphaMode', 'seed', 'maxReplaySteps', 'uniforms', 'state', 'passes'], 'vgpu');
  if (value.version !== 0) throw new TypeError('vgpu version must be 0');
  if (value.alphaMode !== undefined && value.alphaMode !== 'premultiplied') throw new TypeError('vgpu alphaMode must be premultiplied');
  if (value.seed !== undefined && !Number.isFinite(value.seed)) throw new TypeError('vgpu seed must be finite');
  if (!Number.isInteger(value.maxReplaySteps) || value.maxReplaySteps < 1) throw new TypeError('vgpu maxReplaySteps must be a positive integer');
  const uniforms = value.uniforms === undefined ? {} : value.uniforms;
  if (!object(uniforms)) throw new TypeError('vgpu uniforms must be an object');
  for (const [key, uniform] of Object.entries(uniforms)) {
    if (!Number.isFinite(uniform) && !(Array.isArray(uniform) && uniform.length >= 2
      && uniform.length <= 4 && uniform.every(Number.isFinite))) throw new TypeError(`vgpu uniform ${key} must be f32 or vec2f/3f/4f`);
  }
  if (!Array.isArray(value.state) || value.state.length < 1 || value.state.length > 8) throw new TypeError('vgpu state must contain 1 to 8 resources');
  const stateIds = new Set();
  const state = value.state.map(resource => {
    keys(resource, resource?.kind === 'buffer' ? ['id', 'kind', 'bytes'] : ['id', 'kind', 'format', 'size'], 'vgpu state');
    if (typeof resource.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(resource.id) || stateIds.has(resource.id)) throw new TypeError('vgpu state id must be valid and unique');
    if (resource.kind === 'buffer') {
      if (!Number.isInteger(resource.bytes) || resource.bytes <= 0 || resource.bytes > 67108864 || resource.bytes % 4 !== 0) throw new TypeError('vgpu buffer bytes must be a positive multiple of 4 up to 67108864');
    } else if (resource.kind === 'texture') {
      if (!['rgba16float', 'rgba8unorm', 'r32float', 'rg32float', 'rgba32float'].includes(resource.format)) throw new TypeError('vgpu state texture format is unsupported');
      if (!Array.isArray(resource.size) || resource.size.length !== 2 || !resource.size.every(n => Number.isInteger(n) && n > 0 && n <= 4096)) throw new TypeError('vgpu state texture size must contain two positive integers up to 4096');
    } else throw new TypeError('vgpu state kind must be buffer or texture');
    stateIds.add(resource.id);
    return { ...resource };
  });
  if (!Array.isArray(value.passes) || !value.passes.length) throw new TypeError('vgpu passes must be nonempty');
  const seen = new Set();
  let computing = false;
  const passes = value.passes.map((pass, index) => {
    keys(pass, pass?.kind === 'fragment' ? ['id', 'kind', 'wgsl', 'reads', 'writes'] : ['id', 'kind', 'wgsl', 'reads', 'writes', 'dispatch'], 'vgpu pass');
    if (typeof pass.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(pass.id) || seen.has(pass.id)) throw new TypeError('vgpu pass id must be valid and unique');
    if (typeof pass.wgsl !== 'string' || !pass.wgsl.trim()) throw new TypeError('vgpu pass wgsl must be nonempty');
    if (!['init', 'compute', 'fragment'].includes(pass.kind)) throw new TypeError('vgpu pass kind must be init, compute or fragment');
    const reads = pass.reads === undefined ? [] : pass.reads;
    const writes = pass.writes === undefined ? [] : pass.writes;
    for (const list of [reads, writes]) {
      if (!Array.isArray(list) || list.some(id => typeof id !== 'string' || !stateIds.has(id)) || new Set(list).size !== list.length) throw new TypeError('vgpu reads/writes must reference unique state ids');
    }
    if (pass.kind === 'fragment') {
      if (index !== value.passes.length - 1 || writes.length) throw new TypeError('vgpu fragment must be last and cannot write state');
    } else {
      if (index === value.passes.length - 1) throw new TypeError('vgpu requires one final fragment');
      if (!Array.isArray(pass.dispatch) || pass.dispatch.length !== 3 || !pass.dispatch.every(n => Number.isInteger(n) && n >= 1)) throw new TypeError('vgpu dispatch must contain three positive integers');
      if (pass.kind === 'init' && (computing || reads.length || !writes.length)) throw new TypeError('vgpu init must precede compute, write state and have no reads');
      if (pass.kind === 'compute') computing = true;
    }
    seen.add(pass.id);
    return { ...pass, reads, writes };
  });
  return { ...value, alphaMode: 'premultiplied', seed: value.seed === undefined ? 0 : value.seed, uniforms, state, passes };
}

function classifyVgpuOverlay(source, names) {
  const degraded = reason => ({ classification: "degraded", reason });
  if (/data-akari-3d-scene/iu.test(source)) return degraded("vgpu-condition:three-or-canvas-runtime(data-akari-3d-scene)");
  const remaining = names.filter(name => !["vgpu-runtime", "three-or-canvas-runtime"].includes(name));
  if (remaining.length) return degraded(`vgpu-condition:${remaining.join(",")}`);
  const scripts = [...source.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/giu)]
    .filter(([, tag]) => /\btype\s*=\s*["']application\/json["']/iu.test(tag) && /\bdata-akari-vgpu-scene(?:\s|=|$)/iu.test(tag));
  if (scripts.length !== 1) return degraded("vgpu-invalid-declaration");
  try {
    const descriptor = validateVgpuDescriptor(JSON.parse(scripts[0][2]));
    return { classification: "vgpu", reason: descriptor.mode === "stateful" ? "vgpu-scene-stateful-direct" : "vgpu-scene-canvas-direct" };
  } catch {
    return degraded("vgpu-invalid-declaration");
  }
}

// --- エントリ固有の classify（eligibility はここを呼ぶだけ） ---

function threeClassify(html, names, ctx = {}) {
  const overlay = ctx.overlay ?? {};
  if (isThreeOnlyOverlay(html, names, overlay)) {
    return { classification: "three", reason: "three-scene-canvas-direct" };
  }
  const isolated = ctx.classifyIsolated?.(html, names, ctx);
  if (isolated) return isolated;
  const entrance = ctx.animated
    ? parseThreeEntrance(html, { vars: overlay.vars, transform: overlay.transform, role: overlay.role })
    : null;
  const visualNames = names.filter((name) => name !== "item-keyframes");
  const withinSampledConditions = visualNames.every((name) => DOM_SAMPLED_CONDITIONS.includes(name));
  if (names.includes("css-3d-backface-hidden")) {
    return { classification: "degraded", reason: "css-3d-backface-hidden" };
  }
  if (ctx.hasAnchor && visualNames.every((name) => DOM_COMPOSITE_CONDITIONS.includes(name))) {
    const composite = scanThreeComposite(html);
    return composite.ok
      ? { classification: "three", reason: "three-scene-sampled-composite" }
      : { classification: "degraded", reason: composite.reason };
  }
  if (ctx.animated && entrance?.ok && withinSampledConditions) {
    return { classification: "three", reason: "three-scene-entrance-curve" };
  }
  if (ctx.animated && withinSampledConditions) {
    const sampled = scanThreeSampled(html);
    if (sampled.ok) {
      return {
        classification: ctx.depthTransform ? "degraded" : "three",
        reason: ctx.depthTransform ? "css-3d-transform" : "three-scene-entrance-sampled",
      };
    }
    const composite = scanThreeComposite(html);
    return composite.ok
      ? { classification: "three", reason: "three-scene-sampled-composite" }
      : { classification: "degraded", reason: composite.reason };
  }
  if (visualNames.every((name) => DOM_COMPOSITE_CONDITIONS.includes(name))) {
    const composite = scanThreeComposite(html);
    return composite.ok
      ? { classification: "three", reason: "three-scene-sampled-composite" }
      : { classification: "degraded", reason: composite.reason };
  }
  const unsupported = visualNames.filter((name) => !DOM_COMPOSITE_CONDITIONS.includes(name));
  return { classification: "degraded", reason: `three-sampled-condition:${unsupported.join(",")}` };
}

const THREE_TABLE_ENTRY = runtimes.find((entry) => entry.id === "three");
if (THREE_TABLE_ENTRY) THREE_TABLE_ENTRY.classify = threeClassify;
const VGPU_TABLE_ENTRY = runtimes.find((entry) => entry.id === "vgpu");
if (VGPU_TABLE_ENTRY) VGPU_TABLE_ENTRY.classify = classifyVgpuOverlay;

