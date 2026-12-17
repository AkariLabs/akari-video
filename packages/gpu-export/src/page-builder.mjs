import { readFileSync } from "node:fs";
import { t } from "../../i18n/index.mjs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { prepareCaptionRenderInput, resolveCaptionPlan } from "../../render-cut/src/caption-resolve.mjs";
import { typewriterDurations, typewriterStepTiming } from "../../render-cut/src/caption-typewriter.mjs";
import { renderOverlaySheet } from "../../render-cut/src/rasterize.mjs";
import { scopeFragmentCss } from "../../overlay-runtime/src/fragment-css-scope.mjs";
import { embedFragmentAssets } from "../../render-cut/src/fragment-assets.mjs";
import { inlineFragmentScripts } from "./inline-fragment-scripts.mjs";
import { replaceDeclarations, runtimeRoot, runtimeTable, runtimes } from "../../overlay-runtime/runtimes.mjs";
import { resolveDeclaredProjectInput, resolveLutPath } from "../../render-cut/src/render-inputs.mjs";
import { readRenderEdit } from "../../render-cut/src/internal-render.mjs";
import { BAKED_ALPHA_INTAKE_REASON, prepareAlphaLayers } from "../../media-bin/src/alpha-intake.mjs";
import { classifyCaptionWordMode, evaluateGpuEligibility } from "./eligibility.mjs";
import { virtualClockScript } from "./virtual-clock.js";
import { parseThreeEntrance } from "./three-entrance.mjs";
import { buildMediaPlaneSummary, hasEffectiveItemAdjust, inferDuration, inlineScript, readJsonIfPresent, resolveItemAdjustLutCubeTexts, safeJson } from "../../osr-export/src/page-build-shared.mjs";
import { GPU_BLEND_MODES, gpuBlendGlsl } from "./blend-modes.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const {
  applyCaptionStylePresets,
  captionDefaultSizePx,
  collectTrackZByItemId,
  collectExcludedCaptionIds,
  filterCaptionRootByExcludedIds,
  resolveCaptionTrackZ,
  resolveRecordTrackZ,
  partitionPreviewMediaPlanes,
  toAnchorCaptions,
  captionOutlineRuntime,
} = require("../../edit-store/lib/index.js");
const FRAME_ENGINE_BUNDLE = join(PACKAGE_ROOT, "..", "frame-engine", "generated", "frame-engine.iife.js");
const PAGE_RUNTIME = join(PACKAGE_ROOT, "src", "page-runtime.js");
// data-akari-slot への文言注入。legacy（render-cut rasterize）・プレビュー（overlay-runtime）と同じ
// 1 実装をページへ読み込み、静的スプライトと DOM 層の両方で source.params を適用する（issue #32）。
const SLOT_PARAMS_RUNTIME = join(PACKAGE_ROOT, "..", "overlay-runtime", "src", "slot-params.js");
const ITEM_KEYFRAMES_RUNTIME = join(PACKAGE_ROOT, "..", "overlay-runtime", "src", "keyframes.mjs");
const ITEM_MOTION_RUNTIME = join(PACKAGE_ROOT, "..", "overlay-runtime", "src", "item-motion.js");
// モーション語彙（イージング名 + 対象別既定尺の CSS 変数）。OSR は語彙を参照するシートに
// だけ埋め込む（render-cut/src/rasterize.mjs）。GPU の DOM 層（iframe でない `dom`）も
// 同じ条件で供給しないと、`animation: … var(--ease-smooth)` が無効になり OSR と食い違う。
const MOTION_VOCAB_CSS = join(PACKAGE_ROOT, "..", "overlay-runtime", "src", "motion-vocab.css");

function normalizeInlinedScripts(value) {
  const count = Number(value?.count);
  const bytes = Number(value?.bytes);
  return {
    count: Number.isFinite(count) && count > 0 ? Math.round(count) : 0,
    bytes: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes) : 0,
  };
}

function positiveInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

export function buildGpuPage({
  edit,
  captions = [],
  overlays = [],
  projectRoot,
  fps = edit?.output?.fps ?? 30,
  width = edit?.output?.width ?? 1920,
  height = edit?.output?.height ?? 1080,
  duration = 0,
  internal = null,
  captionTrackZ = null,
  lutCubeText = null,
  layerLutCubeTexts = [],
  adjustLutCubeTexts = {},
  eligibility = null,
  forceDegraded = false,
  inlinedScripts = { count: 0, bytes: 0 },
  frameEngineBundle = readFileSync(FRAME_ENGINE_BUNDLE, "utf8"),
  pageRuntime = readFileSync(PAGE_RUNTIME, "utf8"),
  slotParamsRuntime = readFileSync(SLOT_PARAMS_RUNTIME, "utf8"),
  itemKeyframesRuntime = readFileSync(ITEM_KEYFRAMES_RUNTIME, "utf8"),
  itemMotionRuntime = readFileSync(ITEM_MOTION_RUNTIME, "utf8"),
} = {}) {
  // 直接呼びで段が分からない場合は、暗黙字幕トラックの既定どおり最前面へ置く。
  const captionZ = Number.isInteger(captionTrackZ) && captionTrackZ >= 0
    ? captionTrackZ
    : Number.MAX_SAFE_INTEGER;
  // 同一ページ（DOM 層・overlay-sheet）に載る断片の衝突名を edit.json の順で退避する。
  // プレビュー（preview-server）と OSR シート（render-cut）と同じ純関数を使う。
  const enabledOverlays = (() => {
    const enabled = overlays.filter((overlay) => overlay?.enabled !== false);
    const scoped = scopeFragmentCss(enabled.map((overlay, index) => ({
      id: String(overlay?.id ?? index),
      html: typeof overlay?.html === "string" ? overlay.html : "",
    })));
    return enabled.map((overlay, index) => {
      const next = scoped[index].html;
      return typeof overlay?.html === "string" && next !== overlay.html
        ? { ...overlay, html: next } : overlay;
    });
  })();
  const supportedOverlayBlend = overlay => overlay?.blend && overlay.blend !== "normal"
    && GPU_BLEND_MODES.includes(overlay.blend);
  const blendWarnings = enabledOverlays
    .filter(overlay => overlay?.blend && overlay.blend !== "normal" && !GPU_BLEND_MODES.includes(overlay.blend))
    .map(overlay => `HTML overlay ${overlay.id} blend ${overlay.blend} is unsupported; using normal composition`);
  const textSlotOverlayCount = enabledOverlays.filter((overlay) => overlayTextSlotParams(overlay) !== null).length;
  const projectedEdit = {
    ...edit,
    layers: (edit.layers ?? []).map((layer, index) => layer?.kind === "filter" && layer?.filter?.type === "lut"
      ? { ...layer, filter: { ...layer.filter, cubeText: layerLutCubeTexts[index] } }
      : layer),
    overlays: enabledOverlays,
    output: { ...edit.output, width, height, fps },
  };
  const captionRoot = Array.isArray(captions) ? captions : captions?.captions ?? [];
  const defaultTextStyle = Array.isArray(captions) ? null : captions?.default_text_style ?? null;
  // 字幕は display_policy の単一解決経路（render-cut/caption-resolve）で作る。
  // 旧 generateCaptionOverlays を直に呼ぶと display_policy を見ないまま焼き直すので、
  // 読点で必ず割られた 2 行字幕・別名フォントがプレビューと食い違う（プレビュー parity 違反）。
  // display_policy 未宣言のプロジェクトは resolveCaptionPlan が旧経路へ落ちるので互換。
  // output は引数で上書きされた実効解像度を渡す（edit.output に任せると scale 指定で食い違う）。
  const captionPlan = resolveCaptionPlan({
    captionsRoot: captions,
    edit,
    projectRoot,
    output: { width, height },
  });
  const renderCaptions = prepareCaptionRenderInput(captions, { output: { width, height } }).root;
  const renderDefaultTextStyle = Array.isArray(renderCaptions) ? null : renderCaptions?.default_text_style ?? null;
  const renderEmphasisWords = Array.isArray(renderCaptions)
    ? edit.emphasis_words ?? [] : renderCaptions?.emphasis_words ?? edit.emphasis_words ?? [];
  const captionOverlays = captionPlan.overlays;
  const captionRecords = captionOverlays.map(overlay => ({
    ...overlay,
    z: captionRoot.find(cue => String(cue.id) === String(overlay.generatedFrom))?.animatorZ ?? captionZ,
  }));
  const allOverlays = [...enabledOverlays, ...captionRecords];
  const mediaPlaneSummary = buildMediaPlaneSummary(projectedEdit, internal, allOverlays, captionZ);
  const staticBands = partitionPreviewMediaPlanes({
    base: [], layers: mediaPlaneSummary.layers.map(layer => ({ id: String(layer.id) })),
  }, mediaPlaneSummary);
  const hasBlend = enabledOverlays.some(supportedOverlayBlend);
  const interleaved = staticBands.length > 1 || hasBlend;
  const stackZByOverlay = new Map(allOverlays.map((overlay, index) =>
    [String(overlay.id), mediaPlaneSummary.barrierZ[index]]));
  const resultEligibility = eligibility ?? evaluateGpuEligibility({
    edit: projectedEdit,
    captions: renderCaptions,
    defaultTextStyle: renderDefaultTextStyle,
    emphasisWords: renderEmphasisWords,
    forceDegraded,
  });
  const motionIds = new Set(enabledOverlays.filter(overlay => overlay.motion || overlay.motionSource)
    .map(overlay => String(overlay.id)));
  const motionEntries = resultEligibility.entries.map(entry => entry.kind === 'overlay'
    && entry.classification === 'same' && motionIds.has(String(entry.id))
    ? { ...entry, classification: 'dom', reason: 'item-motion',
      conditions: [...(entry.conditions ?? []), 'item-motion'] } : entry);
  const motionCount = motionEntries.filter((entry, index) => entry !== resultEligibility.entries[index]).length;
  const effectiveEligibility = motionCount ? { ...resultEligibility, entries: motionEntries,
    summary: { ...resultEligibility.summary, same: resultEligibility.summary.same - motionCount,
      dom: resultEligibility.summary.dom + motionCount } } : resultEligibility;
  const classifications = new Map(effectiveEligibility.entries
    .filter((entry) => entry.kind === "overlay")
    .map((entry) => [entry.id, entry.classification]));
  const hasDomIsolated = [...classifications.values()].includes("dom-isolated");
  const overlayEligibility = new Map(effectiveEligibility.entries
    .filter((entry) => entry.kind === "overlay")
    .map((entry) => [entry.id, entry]));
  const indexedOverlays = enabledOverlays.map((overlay, index) => ({ overlay, index }));
  const statics = indexedOverlays.filter(({ overlay }) => classifications.get(String(overlay.id)) === "same");
  const three = indexedOverlays.filter(({ overlay }) => classifications.get(String(overlay.id)) === "three");
  const vgpu = indexedOverlays.filter(({ overlay }) => classifications.get(String(overlay.id)) === "vgpu");
  // 宣言ランタイムの数は runtimes.mjs が正本。three / vgpu 以外（テスト専用の noop 等）も
  // 同じ形で manifest に載せ、page-runtime は config.runtimeTable の hooks で走査する。
  const runtimeDescriptors = runtimeTable();
  const runtimeIds = new Set(runtimeDescriptors.map((entry) => entry.id));
  const runtimeParts = {};
  for (const { overlay, index } of indexedOverlays) {
    const classification = classifications.get(String(overlay.id));
    if (!runtimeIds.has(classification) || classification === "three" || classification === "vgpu") continue;
    (runtimeParts[classification] ??= []).push({
      id: String(overlay.id), ...overlayWindow(overlay, classification), index,
      z: Number.isInteger(overlay.z) && overlay.z >= 0 ? overlay.z : 0,
    });
  }
  // host フックを持たない宣言ランタイム（noop 等）の断片も overlay sheet に載せる。
  // page-runtime は runtimeParts を汎用の mount / frame / draw で扱う。
  const runtimePartOverlays = indexedOverlays
    .filter(({ overlay }) => {
      const classification = classifications.get(String(overlay.id));
      return runtimeIds.has(classification) && !["three", "vgpu", "dom"].includes(classification);
    })
    .map(({ overlay }) => overlay);
  const runtimePartEntries = [...new Set(runtimePartOverlays
    .map((overlay) => runtimeDescriptors.find(
      (entry) => entry.id === classifications.get(String(overlay.id)),
    )))].filter((entry) => entry && !entry.hooks);
  // 旧来の overlay sheet はランタイムごとに独自の ready 待ちを持つ。host フックを持たない
  // ランタイムはその待ちを使わず、宣言を抜いた断片をシートへ渡して page-runtime の
  // waitForRuntimeReady 1 か所だけで待つ（ready: "sync" のときは待たない）。
  const runtimePartSheetOverlays = runtimePartOverlays.map((overlay) => {
    let html = overlay.html;
    for (const descriptor of runtimePartEntries) {
      const entry = runtimes.find((candidate) => candidate.id === descriptor.id);
      if (entry) html = replaceDeclarations(html, entry, () => "");
    }
    return html === overlay.html ? overlay : { ...overlay, html };
  });
  const runtimePartScripts = runtimePartEntries.flatMap((descriptor) => {
    const entry = runtimes.find((candidate) => candidate.id === descriptor.id);
    return (entry?.scripts ?? []).filter((script) => !script.when)
      .map((script) => readFileSync(resolve(runtimeRoot, script.path), "utf8"));
  });
  const compositeIds = new Set(effectiveEligibility.entries
    .filter((entry) => entry.kind === "overlay" && entry.reason === "three-scene-sampled-composite")
    .map((entry) => entry.id));
  const dom = buildDomRuns(indexedOverlays, classifications, compositeIds, interleaved ? stackZByOverlay : null);
  // OSR（render-cut/src/rasterize.mjs）と同じ条件: DOM 層に載る断片が語彙を参照するときだけ
  // motion-vocab.css を埋め込む。参照しないページのバイトは変えない。
  // 参照は断片 HTML だけでなく、container へ実際に置く `entry.vars` の値にもあり得る
  // （例: source.vars の `--anim-easing: var(--ease-smooth)` を断片が `var(--anim-easing)` で
  // 参照する形）。OSR は vars を style へ書いた後の nodes を検査するので拾える。
  const domMotionVocabulary = /var\(\s*--(?:ease-|anim-duration-)/u.test(
    dom.flatMap((run) => run.entries.map((entry) =>
      [entry.html, ...Object.values(entry.vars ?? {})].join("\n"))).join("\n"),
  );
  const motionVocabularyStyle = domMotionVocabulary
    ? `\n  <style>\n${readFileSync(MOTION_VOCAB_CSS, "utf8")}  </style>`
    : "";
  const hasItemKeyframes = enabledOverlays.some((overlay) => Array.isArray(overlay.keyframes));
  const hasItemMotion = enabledOverlays.some((overlay) => Array.isArray(overlay.keyframes)
    || overlay.motion || overlay.motionSource
    || overlay.motionParents?.some((parent) => Array.isArray(parent?.keyframes)));
  const cueById = new Map(captionRoot.map((cue) => [String(cue.id), cue]));
  const portrait = height > width;
  const resolvedEmphasisWords = renderEmphasisWords;
  const spriteManifest = {
    captions: captionOverlays.map((overlay, index) => {
      // generatedFrom は解決経路でも元 cue の id。animator 宣言と段（animatorZ）は元 cue から引く。
      const cue = cueById.get(String(overlay.generatedFrom)) ?? {};
      const displayCue = overlay.displayCue ?? null;
      // 解決経路では text_style / style_vars はカーネルが畳んだ display cue が正本。
      const textStyle = displayCue?.text_style ?? mergeTextStyle(defaultTextStyle, cue.text_style);
      // 語モードの判定も解決経路では display cue を見る。display_policy 下では行の
      // karaoke/plain をカーネルが解決し、captions.json 側の強調は display cue の
      // words / word_styles として HTML に畳み込まれているので、語タイルの仕事は残らない。
      // ここで元 cue を見ると、断片ではなく cue 全体の words / テキストで判定してしまい、
      // 焼いた HTML に無い語モードを manifest が名乗る（縦長の reveal 自動判定が特に当たる）。
      const word = classifyCaptionWordMode(displayCue
        ? { cue: { text: displayCue.text, start: displayCue.start, end: displayCue.end, text_style: textStyle },
          output: { width, height }, inheritedTextStyle: null, emphasisWords: [] }
        : { cue, output: { width, height }, inheritedTextStyle: defaultTextStyle, emphasisWords: resolvedEmphasisWords });
      return {
        id: String(overlay.id),
        z: cue.animatorZ ?? captionZ,
        index,
        start: Number(overlay.start),
        duration: Number(overlay.duration),
        html: overlay.html.replace(/file:[^"')]+NotoSansJP-Variable\.ttf/gu, "/caption-font.ttf"),
        transform: overlay.transform ?? { x: 0, y: 0, scale: 1, rotate: 0 },
        vars: captionSpriteVars(overlay),
        // 実効フォント px は render-cut の vars（--caption-font-size = size_px × reference_height_px
        // の scale）から取る。size_px 未宣言なら vars に無いので従来の既定（縦長 = 幅 6% / 横長 = 38）。
        // page-runtime の caption 計測（emPx）と CSS の font-size が同じ実効 px を指すための単一経路。
        emPx: captionFontSizePx(overlay.vars) ?? Number(textStyle?.size_px ?? captionDefaultSizePx({ width, height })),
        motion: textStyle?.animation ?? null,
        ...(textStyle && (textStyle.fill !== undefined || textStyle.strokes !== undefined)
          ? { richTextStyle: textStyle } : {}),
        wordMode: word.wordMode,
        styleId: word.effectiveStyle,
        emphasisStyles: word.emphasisStyles,
        sourceWordCount: word.wordCount,
        ...(cue.animator?.length ? {
          animator: cue.animator,
          animatorKeyframes: cue.animatorKeyframes,
          animatorStart: cue.animatorStart ?? Number(overlay.start),
          animatorItem: cue.animatorItem,
        } : {}),
      };
    }),
    statics: statics.map(({ overlay, index }) => ({
      id: String(overlay.id), ...overlayWindow(overlay, "statics"),
      html: overlay.html, vars: resolveOverlayVars(overlay), index,
      z: Number.isInteger(overlay.z) && overlay.z >= 0 ? overlay.z : 0,
      params: overlayTextSlotParams(overlay),
    })),
    three: three.map(({ overlay, index }) => {
      const reason = overlayEligibility.get(String(overlay.id))?.reason;
      const entranceMode = reason === "three-scene-entrance-curve" ? "curve"
        : reason === "three-scene-entrance-sampled" ? "sampled"
          : reason === "three-scene-sampled-composite" ? "composite" : "none";
      const parsed = entranceMode === "curve"
        ? parseThreeEntrance(overlay.html, {
          vars: overlay.vars,
          transform: overlay.transform,
          role: overlay.role,
        })
        : null;
      return {
        id: String(overlay.id), ...overlayWindow(overlay, "three"), index,
        z: Number.isInteger(overlay.z) && overlay.z >= 0 ? overlay.z : 0,
        entranceMode,
        ...(parsed?.ok ? { entrance: parsed.entrance } : {}),
      };
    }),
    vgpu: vgpu.map(({ overlay, index }) => ({
      id: String(overlay.id), ...overlayWindow(overlay, "vgpu"), index,
      z: Number.isInteger(overlay.z) && overlay.z >= 0 ? overlay.z : 0,
    })),
    ...(Object.keys(runtimeParts).length > 0 ? { runtimeParts } : {}),
    dom,
  };
  const declaredRuntimeOverlays = [...three, ...vgpu].map(({ overlay }) => overlay);
  for (const overlay of runtimePartSheetOverlays) declaredRuntimeOverlays.push(overlay);
  let overlaySheetHtml = declaredRuntimeOverlays.length > 0
    // enabledOverlays はこの関数の先頭で既にスコープ済み（二重接尾辞を避ける）。
    ? renderOverlaySheet({ overlays: declaredRuntimeOverlays, edit: projectedEdit, projectRoot, duration, scopeCss: false })
    : null;
  if (overlaySheetHtml && runtimePartScripts.length > 0) {
    // page-runtime の generic mount が引く window.akari.<browserGlobal> をシートへ直接置く。
    overlaySheetHtml = overlaySheetHtml.replace("</head>",
      `${runtimePartScripts.map((script) => `<script>${inlineScript(script)}</script>`).join("")}\n</head>`);
  }
  const lookDeclaration = lutCubeText === null ? null : {
    cubeText: lutCubeText,
    intensity: Number(edit?.output?.look?.intensity ?? 1),
  };
  const usesDeclaredRuntimes = three.length + vgpu.length > 0 || Object.keys(runtimeParts).length > 0;
  const config = {
    edit: projectedEdit,
    fps,
    width,
    height,
    duration,
    frames: Math.round(duration * fps),
    look: lookDeclaration,
    adjustLutCubeTexts,
    spriteManifest,
    // 契約 §3 規律 4: ready: "async" の待ち上限。既定 30 秒・env で上書き。
    // 未設定のときは page config のバイト列を変えない（page-runtime 側の既定を使う）。
    ...(positiveInteger(process.env.AKARI_RUNTIME_READY_TIMEOUT_MS)
      ? { runtimeReadyTimeoutMs: positiveInteger(process.env.AKARI_RUNTIME_READY_TIMEOUT_MS) } : {}),
    // 宣言ランタイムを使うページだけ表を載せる（字幕・DOM だけのページは既存バイト列を保つ）。
    ...(usesDeclaredRuntimes ? { runtimeTable: runtimeDescriptors } : {}),
    eligibility: effectiveEligibility,
    // The isolated document installs this before any fragment script runs. Keep the source out of
    // pages that have no dom-isolated overlay so existing pages keep their bytes.
    ...(hasDomIsolated ? { virtualClockScript: virtualClockScript({ fps }) } : {}),
    messages: { preserve3dOrder: t("render.gpu.warning.preserve3dOrder"), longGop: t("render.frameEngine.warning.longGop"),
      placeholderCard: { defaultName: t("preview.previewWindow.placeholderCard.defaultName"),
        replaceHint: t("preview.previewWindow.placeholderCard.replaceHint") } },
  };
  if (interleaved) {
    const spriteZ = Object.fromEntries([...stackZByOverlay]);
    const spriteBlend = Object.fromEntries(enabledOverlays
      .filter(supportedOverlayBlend)
      .map(overlay => [String(overlay.id), overlay.blend]));
    for (const run of dom) {
      spriteZ[run.runId] = stackZByOverlay.get(run.entries[0].id);
      if (supportedOverlayBlend(run.entries[0])) {
        spriteBlend[run.runId] = run.entries[0].blend;
      }
    }
    config.mediaPlanes = {
      summary: mediaPlaneSummary,
      bands: staticBands.map(({ key, zIndex }) => ({ key, zIndex })),
      spriteZ,
      spriteBlend,
      ...(hasBlend ? { blendModes: GPU_BLEND_MODES, blendGlsl: gpuBlendGlsl() } : {}),
    };
  }
  const iframe = declaredRuntimeOverlays.length > 0
    ? '<iframe id="akari-overlays" src="/overlay-sheet.html" title="AKARI 3D overlays"></iframe>'
    : "";
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=${width},height=${height}">
  <style>
    html, body { margin: 0; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; }
    #akari-stage { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: #000; }
    #akari-engine, #akari-final, #akari-overlays { position: absolute; inset: 0; width: ${width}px; height: ${height}px; border: 0; }
    #akari-engine { z-index: 0; } #akari-final { z-index: 1; } #akari-overlays { z-index: -1; visibility: hidden; }
    #akari-dom-stage { position: absolute; inset: 0; width: ${width}px; height: ${height}px; overflow: hidden; z-index: -2; background: transparent; }
    .akari-dom-host { position: absolute; inset: 0; width: ${width}px; height: ${height}px; }
    .akari-dom-root { position: absolute; inset: 0; width: ${width}px; height: ${height}px; background: transparent; }
    .akari-dom-container { position: absolute; inset: 0; visibility: hidden; pointer-events: none; transform: translate(var(--x, 0px), var(--y, 0px)) rotate(var(--rotate, 0deg)) scale(var(--scale, 1)); transform-origin: center; }
    .akari-dom-container > .scene-content { position: absolute; inset: 0; }
    .akari-dom-sentinel { position: absolute; left: 0; top: 0; width: 8px; height: 8px; z-index: 2147483647; pointer-events: none; }
  </style>${motionVocabularyStyle}
</head>
<body>
  <div id="akari-stage">
    <canvas id="akari-engine" width="${width}" height="${height}"></canvas>
    ${interleaved ? `${staticBands.filter(band => band.key !== 0).map(band =>
    `<canvas class="akari-media-plane" data-akari-media-plane="${band.key}" width="${width}" height="${height}" style="position:absolute;inset:0;visibility:hidden"></canvas>`).join("\n    ")}\n    ` : ""}<canvas id="akari-final" width="${width}" height="${height}"></canvas>
    <!-- data-no-timeline: 断片の規約は [data-akari-active] .x, [data-no-timeline] .x { animation: ... }。
         OSR のシートは #stage に data-no-timeline を持つ（render-cut/src/rasterize.mjs）。
         GPU の DOM ステージに無いと、no-timeline アームだけで宣言した断片が GPU だけ動かない（issue #53 (c)） -->
    <div id="akari-dom-stage" data-no-timeline></div>
    ${iframe}
  </div>
  <script>window.__AKARI_GPU_CONFIG__=${safeJson(config)};${interleaved ? `window.__akariPartitionMediaPlanes=(${partitionPreviewMediaPlanes.toString()});` : ""}</script>
  <script>window.__akariTypewriterDurations=(${typewriterDurations.toString()});window.__akariTypewriterStepTiming=(${typewriterStepTiming.toString()});</script>
  <script>window.__akariCaptionOutlineRuntime=(${captionOutlineRuntime.toString()})();</script>
  <script>${inlineScript(frameEngineBundle)}</script>${textSlotOverlayCount > 0 ? `
  <script>${inlineScript(slotParamsRuntime)}</script>` : ""}
  ${hasItemKeyframes ? `<script>${inlineScript(itemKeyframesRuntime.replace(/\nexport \{ interpolateKeyframes \};\s*$/u, "\n"))}</script>\n  ` : ""}${hasItemMotion ? `<script>${inlineScript(itemMotionRuntime)}</script>\n  ` : ""}<script>${inlineScript(pageRuntime)}</script>
</body>
</html>
`;
  return {
    html,
    overlaySheetHtml,
    spriteManifest,
    runtimeTable: runtimeDescriptors,
    edit: projectedEdit,
    eligibility: effectiveEligibility,
    inlinedScripts: normalizeInlinedScripts(inlinedScripts),
    manifest: {
      version: 1,
      dimensions: { width, height },
      fps,
      duration,
      layers: ["engine-canvas", "static-html-sprites", "three-canvas", "dom-layer", "caption-sprites", "caption-word-tiles"],
      captionSpriteCount: spriteManifest.captions.length,
      staticSpriteCount: spriteManifest.statics.length,
      threeSpriteCount: spriteManifest.three.length,
      domRunCount: spriteManifest.dom.length,
      domOverlayCount: spriteManifest.dom.reduce((sum, run) => sum + run.entries.length, 0),
      runtimes: runtimeDescriptors.map((entry) => entry.id),
      textSlotOverlayCount,
      lutApplication: lookDeclaration ? "engine-canvas" : "none",
      adjustApplication: hasEffectiveItemAdjust(projectedEdit) ? "engine-item-source" : "none",
      stampRow: false,
    },
    // 字幕解決の警告（未知の style_preset・単語帳の保護語を外した行）は render-cut と同じ文面で届ける。
    warnings: [...captionPlan.warnings, ...blendWarnings],
  };
}

/**
 * overlay の時間窓。overlay-runtime の overlayRecord が start / duration をスプレッドより後ろで
 * 無条件に書き、edit-store が atFrames / fps で秒へ正規化するので、ここへ来る時点で必ず有限数。
 * 既定値（?? 0 / ?? duration）を置くと、欠けたときに「OSR は絶対に出さない・GPU は全尺出す」
 * という最悪の非対称になる（OSR のシートは formatNumber(undefined) が "NaN" を書き、
 * seconds >= NaN が常に false になるため）。黙って全尺にせず fail-closed にする（issue #53）。
 */
function overlayWindow(overlay, kind) {
  const start = Number(overlay?.start);
  const duration = Number(overlay?.duration);
  if (!Number.isFinite(start) || !Number.isFinite(duration)) {
    throw new Error(
      `${kind} overlay ${overlay?.id} has no finite time window: start=${overlay?.start} duration=${overlay?.duration}`,
    );
  }
  return { start, duration };
}

function buildDomRuns(indexedOverlays, classifications, compositeIds = new Set(), stackZByOverlay = null) {
  const runs = [];
  let current = null;
  for (const { overlay, index } of indexedOverlays) {
    const z = Number.isInteger(overlay.z) && overlay.z >= 0 ? overlay.z : 0;
    const id = String(overlay.id);
    const classification = classifications.get(id);
    if (classification !== "dom" && classification !== "dom-isolated" && !compositeIds.has(id)) {
      current = null;
      continue;
    }
    const stackZ = stackZByOverlay?.get(id);
    const blend = overlay.blend ?? "normal";
    if (current === null || current.z !== z || (stackZByOverlay &&
      (current.stackZ !== stackZ || current.blend !== "normal" || blend !== "normal"))) {
      current = { runId: `dom-${runs.length}`, index, z, ...(stackZByOverlay ? { stackZ, blend } : {}), entries: [] };
      runs.push(current);
    }
    current.entries.push({
      id: String(overlay.id),
      ...overlayWindow(overlay, "dom"),
      html: String(overlay.html ?? "").replace(/file:[^"')]+NotoSansJP-Variable\.ttf/gu, "/caption-font.ttf"),
      vars: resolveOverlayVars(overlay),
      transform: overlay.transform ?? {},
      role: overlay.role ?? null,
      ...(stackZByOverlay ? { blend } : {}),
      params: overlayTextSlotParams(overlay),
      ...(classification === "dom-isolated" ? { isolated: true } : {}),
      ...(compositeIds.has(id) ? { composite: true } : {}),
    });
  }
  return runs;
}

/** rasterize.mjs の hasTextSlotParams と同じ判定: 空でないプレーンオブジェクトだけを params とみなす。 */
function overlayTextSlotParams(overlay) {
  const params = overlay?.params;
  return params && typeof params === "object" && !Array.isArray(params) && Object.keys(params).length > 0
    ? params
    : null;
}

function resolveOverlayVars(overlay) {
  const transform = overlay.transform ?? {};
  const background = overlay.role === "background";
  const vars = {
    "--x": background ? "0px" : `${transform.x ?? 0}px`,
    "--y": background ? "0px" : `${transform.y ?? 0}px`,
    "--scale": background ? "1" : String(transform.scale ?? 1),
    "--rotate": background ? "0deg" : `${transform.rotate ?? 0}deg`,
    ...(overlay.vars ?? {}),
  };
  if (background) Object.assign(vars, { "--x": "0px", "--y": "0px", "--scale": "1", "--rotate": "0deg" });
  return vars;
}

function captionSpriteVars(overlay) {
  const transform = overlay.transform ?? { x: 0, y: 0, scale: 1, rotate: 0 };
  return {
    ...(overlay.vars ?? {}),
    ...(Number.isFinite(transform.x) && transform.x !== 0 ? { "--x": `${transform.x}px` } : {}),
    ...(Number.isFinite(transform.y) && transform.y !== 0 ? { "--y": `${transform.y}px` } : {}),
    ...(Number.isFinite(transform.scale) && transform.scale !== 1 ? { "--scale": String(transform.scale) } : {}),
    ...(Number.isFinite(transform.rotate) && transform.rotate !== 0 ? { "--rotate": `${transform.rotate}deg` } : {}),
  };
}

export async function loadAndBuildGpuPage({
  projectRoot,
  editPath = join(projectRoot, "edit.json"),
  fps,
  width,
  height,
  duration,
  forceDegraded = false,
}) {
  const resolvedEditPath = editPath ?? join(projectRoot, "edit.json");
  const editText = await readFile(resolvedEditPath, "utf8");
  const captionsRoot = await readJsonIfPresent(join(projectRoot, "captions.json"), undefined);
  const renderEdit = readRenderEdit(editText, join(projectRoot, ".akari", "render-tmp", "gpu-page"), {
    captions: captionsRoot === undefined ? undefined : toAnchorCaptions(captionsRoot),
  });
  const projectedEdit = renderEdit.edit;
  const prepared = await prepareAlphaLayers(projectedEdit, { projectRoot });
  if ((prepared.bakedFailures?.length ?? 0) > 0) {
    // ベイク部品の取り込み失敗は層を黙って落とさない。ページ構築を失敗にし、auto は
    // 既存の退避（元の edit の全体 OSR）へ、明示 gpu は書き出し失敗にする（B5）。
    const detail = prepared.bakedFailures
      .map((failure) => `layer ${failure.id ?? failure.index}: ${failure.reason}`)
      .join("; ");
    const error = new Error(`${BAKED_ALPHA_INTAKE_REASON}: baked part alpha intake failed (${detail})`);
    error.reasonCode = BAKED_ALPHA_INTAKE_REASON;
    throw error;
  }
  const trackZByItemId = collectTrackZByItemId(renderEdit.internal.tracks);
  // プリセット適用と除外フィルタは animator 射影の入力に要るのでここでも通す。
  // buildGpuPage 側の resolveCaptionPlan が同じ前段をもう一度かけるが、どちらも冪等。
  const styledCaptions = prepareCaptionRenderInput(captionsRoot ?? [], { output: prepared.edit.output }).root;
  const filteredCaptions = filterCaptionRootByExcludedIds(
    styledCaptions,
    collectExcludedCaptionIds(prepared.edit),
  );
  const animatedCaptions = projectCaptionAnimators(filteredCaptions, styledCaptions, renderEdit.internal, trackZByItemId);
  const captions = animatedCaptions.captions;
  const inlinedScripts = { count: 0, bytes: 0 };
  const inlineAfterEmbed = (html, htmlPath, overlayId) => {
    const result = inlineFragmentScripts(html, { projectRoot, htmlPath, overlayId });
    inlinedScripts.count += result.inlined.length;
    inlinedScripts.bytes += result.inlined.reduce((sum, entry) => sum + entry.bytes, 0);
    return result.html;
  };
  const overlays = await Promise.all((prepared.edit.overlays ?? []).filter((overlay) => overlay?.enabled !== false
    && !animatedCaptions.overlayIds.has(String(overlay.id))).map(async (overlay) => {
    const expanded = { ...overlay, z: resolveRecordTrackZ(trackZByItemId, overlay) };
    if (typeof overlay.html === "string" && overlay.html.trimStart().startsWith("<")) {
      return overlay.htmlPath
        ? { ...expanded, html: inlineAfterEmbed(embedFragmentAssets(overlay.html, { projectRoot, htmlPath: overlay.htmlPath, overlayId: overlay.id }), overlay.htmlPath, overlay.id) }
        : expanded;
    }
    const htmlPath = overlay.html;
    const html = await readFile(resolveDeclaredProjectInput(projectRoot, htmlPath, `overlay:${overlay.id}`, process.env), "utf8");
    return { ...expanded, htmlPath, html: inlineAfterEmbed(embedFragmentAssets(html, { projectRoot, htmlPath, overlayId: overlay.id }), htmlPath, overlay.id) };
  }));
  const edit = { ...prepared.edit, overlays };
  let lutCubeText = null;
  if (typeof edit?.output?.look?.lut === "string" && edit.output.look.lut !== "") {
    lutCubeText = await readFile(resolveLutPath(projectRoot, edit.output.look.lut), "utf8");
  }
  const layerLutCubeTexts = await Promise.all((edit.layers ?? []).map(async (layer) => {
    if (layer?.kind !== "filter" || layer?.filter?.type !== "lut") return null;
    const id = layer.filter.id;
    try {
      return await readFile(resolveLutPath(projectRoot, id), "utf8");
    } catch (error) {
      throw new Error(`filter layer LUT ${id} could not be resolved: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  const adjustLutCubeTexts = await resolveItemAdjustLutCubeTexts(edit, projectRoot);
  const eligibility = evaluateGpuEligibility({
    edit,
    captions: prepareCaptionRenderInput(captions, { output: edit.output }).root,
    defaultTextStyle: Array.isArray(captions) ? null : captions?.default_text_style ?? null,
    emphasisWords: Array.isArray(styledCaptions) ? edit.emphasis_words ?? [] : styledCaptions?.emphasis_words ?? edit.emphasis_words ?? [],
    forceDegraded,
  });
  const page = buildGpuPage({
    edit,
    captions,
    overlays,
    projectRoot,
    fps: fps ?? edit.output.fps,
    width: width ?? edit.output.width,
    height: height ?? edit.output.height,
    duration: duration ?? inferDuration(edit),
    internal: renderEdit.internal,
    captionTrackZ: resolveCaptionTrackZ(renderEdit.internal.tracks),
    lutCubeText,
    layerLutCubeTexts,
    adjustLutCubeTexts,
    eligibility,
    forceDegraded,
    inlinedScripts,
  });
  return { ...page, warnings: [...prepared.warnings, ...page.warnings] };
}

/** Carry the already projected item declaration to the caption-only GPU exit. */
function projectCaptionAnimators(filteredRoot, sourceRoot, internal, trackZByItemId) {
  const rows = root => Array.isArray(root) ? root : root?.captions ?? [];
  const sourceRows = rows(sourceRoot);
  let cues = rows(filteredRoot);
  const overlayIds = new Set();
  const animated = [];
  const fps = internal.output.fps;
  const visit = (item, hidden = false) => {
    hidden ||= item.declaration?.hidden === true || item.hidden === true;
    if (hidden) return;
    const kind = item.source?.kind;
    const declaration = item.declaration;
    if ((kind === "captions" || kind === "caption") && declaration?.animator?.length) {
      const selected = kind === "caption"
        ? sourceRows.filter(cue => String(cue.id) === String(item.source.id))
        : cues.filter(cue => !(item.source.exclude ?? []).includes(cue.id));
      if (kind === "caption") overlayIds.add(String(item.id));
      else cues = cues.filter(cue => !selected.includes(cue));
      for (const cue of selected) {
        const start = kind === "caption" ? item.at : cue.start;
        const end = kind === "caption" ? item.at + item.duration : cue.end;
        animated.push({
          ...cue,
          id: `${item.id}::${cue.id}`,
          ...(kind === "caption" ? {
            start, end, time_domain: "output", src: undefined,
          } : {}),
          animator: declaration.animator,
          // Inline internal points use seconds; resolved sidecar points retain integer frames.
          animatorKeyframes: declaration.keyframes?.map(point => ({ ...point,
            t: item.keyframesRef ? point.t : Math.round(point.t * fps),
          })),
          animatorStart: item.at,
          animatorItem: { transform: declaration.transform, opacity: declaration.opacity },
          animatorZ: resolveRecordTrackZ(trackZByItemId, item),
        });
      }
    }
    for (const child of item.children ?? []) visit(child, hidden);
  };
  for (const track of internal.tracks) for (const item of track.items) visit(item);
  if (animated.length === 0) return { captions: filteredRoot, overlayIds };
  const captions = [...cues, ...animated];
  return { captions: Array.isArray(filteredRoot) ? captions : { ...filteredRoot, captions }, overlayIds };
}

// render-cut captionTextStyleVars が書いた `<number>px` の --caption-font-size を数値へ戻す。
// 変数が無い / px 以外なら null（呼び出し側が従来の既定へ落とす）。
function captionFontSizePx(vars) {
  const value = vars?.["--caption-font-size"];
  if (typeof value !== "string") return null;
  const match = /^(\d+(?:\.\d+)?)px$/u.exec(value.trim());
  if (match === null) return null;
  const px = Number(match[1]);
  return Number.isFinite(px) && px > 0 ? px : null;
}

function mergeTextStyle(base, override) {
  if (!base && !override) return null;
  const animation = base?.animation || override?.animation
    ? { ...(base?.animation ?? {}), ...(override?.animation ?? {}) }
    : undefined;
  return { ...(base ?? {}), ...(override ?? {}), ...(animation ? { animation } : {}) };
}
