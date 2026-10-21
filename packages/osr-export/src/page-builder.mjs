import { readFileSync } from "node:fs";
import { t } from "../../i18n/index.mjs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveCaptionPlan } from "../../render-cut/src/caption-resolve.mjs";
import { renderOverlaySheet } from "../../render-cut/src/rasterize.mjs";
import { embedFragmentAssets } from "../../render-cut/src/fragment-assets.mjs";
import { resolveDeclaredProjectInput, resolveLutPath } from "../../render-cut/src/render-inputs.mjs";
import { readRenderEdit } from "../../render-cut/src/internal-render.mjs";
import { prepareAlphaLayers } from "../../media-bin/src/alpha-intake.mjs";
import { scopeCaptionStylesInSheet } from "./caption-style-scope.mjs";
import { stampFunctionSource } from "./stamp.mjs";
import { buildMediaPlaneSummary, hasEffectiveItemAdjust, inferDuration, inlineScript, readJsonIfPresent, resolveItemAdjustLutCubeTexts, safeJson } from "./page-build-shared.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const {
  applyCaptionStylePresets,
  collectTrackZByItemId,
  collectExcludedCaptionIds,
  filterCaptionRootByExcludedIds,
  resolveCaptionTrackZ,
  resolveRecordTrackZ,
  partitionPreviewMediaPlanes,
  toAnchorCaptions,
  captionOutlineRuntime,
} = require("../../edit-store/lib/index.js");
const { loadTextstyleCatalogSync } = require("../../edit-store/lib/textstyle-library-node.js");
const FRAME_ENGINE_BUNDLE = join(PACKAGE_ROOT, "..", "frame-engine", "generated", "frame-engine.iife.js");
const PAGE_RUNTIME = join(PACKAGE_ROOT, "src", "page-runtime.js");

export function buildOsrPage({
  edit,
  captions = [],
  sourceCaptions = captions,
  internal = null,
  overlays = [],
  projectRoot,
  plan = null,
  fps = edit?.output?.fps ?? 30,
  width = edit?.output?.width ?? 1920,
  height = edit?.output?.height ?? 1080,
  duration = plan?.predicted_duration_seconds ?? 0,
  captionTrackZ = null,
  stampRow = true,
  // 不適格部品のベイク（契約 §14）。指定 id の overlay だけを透明ページに載せる。
  // 既定（null / false）では 1 バイトも変わらない。
  bakeOverlay = null,
  transparent = false,
  frameEngineBundle = readFileSync(FRAME_ENGINE_BUNDLE, "utf8"),
  pageRuntime = readFileSync(PAGE_RUNTIME, "utf8"),
  lutCubeText = null,
  layerLutCubeTexts = [],
  adjustLutCubeTexts = {},
} = {}) {
  // 直接呼びで段が分からない場合は、暗黙字幕トラックの既定どおり最前面へ置く。
  const captionZ = Number.isInteger(captionTrackZ) && captionTrackZ >= 0
    ? captionTrackZ
    : Number.MAX_SAFE_INTEGER;
  const bakeMode = bakeOverlay !== null && bakeOverlay !== undefined;
  const animated = projectCaptionAnimators(captions, sourceCaptions, internal);
  const enabledOverlays = bakeMode
    ? overlays.filter((overlay) => String(overlay?.id) === String(bakeOverlay))
    : overlays.filter((overlay) => overlay?.enabled !== false
      && !animated.overlayIds.has(String(overlay.id)));
  const captionRoot = Array.isArray(animated.captions) ? animated.captions : animated.captions?.captions ?? [];
  const cuesById = new Map(captionRoot.map(cue => [cue.id, cue]));
  const captionAnimators = {};
  // 字幕は display_policy の単一解決経路（render-cut/caption-resolve）で作る。
  // 旧 generateCaptionOverlays を直に呼ぶと display_policy を見ないまま焼き直すので、
  // 読点で必ず割られた 2 行字幕・別名フォントがプレビューと食い違う（プレビュー parity 違反）。
  // 順序は「animator 射影 → display 解決」。宣言はタイムライン item が元 cue の id で選ぶものなので、
  // 射影を先に済ませれば解決後も generatedFrom（= 元 cue の id）で宣言を引き直せる。
  // output は引数で上書きされた実効解像度を渡す（edit.output に任せると scale 指定で食い違う）。
  const captionPlan = bakeMode ? { overlays: [], warnings: [] } : resolveCaptionPlan({
    captionsRoot: animated.captions,
    edit,
    projectRoot,
    output: { width, height },
  });
  const captionOverlays = captionPlan.overlays.map((overlay) => {
    const cue = cuesById.get(overlay.generatedFrom);
    if (!cue?.animator?.length) return { ...overlay, z: captionZ };
    captionAnimators[overlay.id] = {
      animator: cue.animator,
      keyframes: cue.animatorKeyframes ?? [],
      start: Number(overlay.start),
      duration: Number(overlay.duration),
      animatorStart: cue.animatorStart ?? Number(overlay.start),
    };
    // 分離 cue の既存 overlay 属性を保ったまま
    // char span を持つ字幕 HTML に置き換える。元 overlay は上で除外済み。
    const original = overlays.find(candidate => String(candidate.id) === cue.animatorOverlayId);
    return { ...original, ...overlay,
      ...(original ? { transform: original.transform } : {}),
      z: cue.animatorZ ?? captionZ,
    };
  });
  const allOverlays = [...enabledOverlays, ...captionOverlays];
  const projectedEdit = {
    ...edit,
    ...(animated.overlayIds.size ? {
      overlays: (edit.overlays ?? []).filter(overlay => !animated.overlayIds.has(String(overlay.id))),
    } : {}),
    layers: (edit.layers ?? []).map((layer, index) => layer?.kind === "filter" && layer?.filter?.type === "lut"
      ? { ...layer, filter: { ...layer.filter, cubeText: layerLutCubeTexts[index] } }
      : layer),
    output: { ...edit.output, width, height, fps },
  };
  const overlaySheetHtml = renderOverlaySheet({ overlays: allOverlays, edit: projectedEdit, projectRoot, duration })
    .replace(/file:[^"')]+NotoSansJP-Variable\.ttf/gu, "/caption-font.ttf");
  const hasOverlayBlend = allOverlays.some(overlay => overlay.blend && overlay.blend !== "normal");
  const orderedBlendOverlays = hasOverlayBlend ? allOverlays
    .map((overlay, index) => ({ overlay, index }))
    .sort((left, right) => (left.overlay.z ?? 0) - (right.overlay.z ?? 0) || left.index - right.index)
    .map(({ overlay }) => overlay) : [];
  const blendModes = new Map([
    ["normal", "normal"], ["screen", "screen"], ["multiply", "multiply"],
    ["add", "plus-lighter"], ["difference", "difference"], ["darken", "darken"],
    ["lighten", "lighten"], ["overlay", "overlay"], ["hardlight", "hard-light"],
    ["softlight", "soft-light"],
  ]);
  const blendWarnings = orderedBlendOverlays
    .filter(overlay => !blendModes.has(overlay.blend ?? "normal"))
    .map(overlay => `HTML overlay ${overlay.id} blend ${overlay.blend} is unsupported; using normal composition`);
  const mediaPlaneSummary = buildMediaPlaneSummary(projectedEdit, internal, allOverlays, captionZ);
  const staticBands = partitionPreviewMediaPlanes({ base: [], layers: mediaPlaneSummary.layers.map(layer => ({ id: String(layer.id) })) }, mediaPlaneSummary);
  const multipleBands = staticBands.length > 1;
  const blendFramesHtml = (multipleBands ? [] : orderedBlendOverlays).map((overlay, index) => {
    const sheet = renderFrameOverlaySheet({ overlays: [overlay], edit: projectedEdit, projectRoot, duration });
    const escapedSheet = sheet.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    return `<iframe class="akari-overlay-frame" data-blend="${overlay.blend ?? "normal"}" srcdoc="${escapedSheet}" scrolling="no" title="AKARI overlay ${index + 1}" style="mix-blend-mode:${blendModes.get(overlay.blend ?? "normal") ?? "normal"};z-index:${index + 1}"></iframe>`;
  }).join("\n    ");
  const multiBandHtml = multipleBands
    ? renderInterleavedPlanes(staticBands, allOverlays, mediaPlaneSummary.barrierZ, {
      width, height, projectedEdit, projectRoot, duration, blendModes,
    }) : "";
  const lookDeclaration = lutCubeText === null ? null : {
    cubeText: lutCubeText,
    intensity: Number(edit?.output?.look?.intensity ?? 1),
  };
  const config = { edit: projectedEdit, fps, width, height, duration, look: lookDeclaration, adjustLutCubeTexts,
    messages: { longGop: t("render.frameEngine.warning.longGop") } };
  if (Object.keys(captionAnimators).length) config.captionAnimators = captionAnimators;
  if (multipleBands) config.mediaPlaneSummary = mediaPlaneSummary;
  const pageHeight = height + (stampRow ? 1 : 0);
  const pageBackground = transparent ? "transparent" : "#000";
  const html = `<!doctype html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=${width},height=${pageHeight}">
  <style>
    html, body { margin: 0; width: ${width}px; height: ${pageHeight}px; overflow: hidden; background: ${pageBackground}; }
    #akari-stage { position: relative; width: ${width}px; height: ${height}px; overflow: hidden; background: ${pageBackground}; }
    #akari-engine, #akari-overlays { position: absolute; inset: 0; width: ${width}px; height: ${height}px; border: 0; display: block; }
    #akari-engine { z-index: 0; }
    #akari-overlays { z-index: 1; background: transparent; }${hasOverlayBlend || multipleBands ? `\n    .akari-overlay-frame { position: absolute; inset: 0; width: ${width}px; height: ${height}px; border: 0; display: block; background: transparent; }` : ""}${multipleBands ? `\n    .akari-media-plane { position: absolute; inset: 0; width: ${width}px; height: ${height}px; display: block; background: transparent; }` : ""}
    #akari-stamp { position: fixed; z-index: 2147483647; left: 0; bottom: 0; width: 100%; height: 1px; background: rgb(0, 0, 85); }
  </style>
</head>
<body>
  <div id="akari-stage">
    ${bakeMode ? `<iframe id="akari-overlays" src="/overlay-sheet.html" scrolling="no" title="AKARI overlays"></iframe>`
      : multipleBands ? multiBandHtml : `<canvas id="akari-engine" width="${width}" height="${height}"></canvas>
    <iframe id="akari-overlays" src="/overlay-sheet.html" scrolling="no" title="AKARI overlays"${hasOverlayBlend ? ' style="display:none"' : ""}></iframe>${hasOverlayBlend ? `\n    ${blendFramesHtml}` : ""}`}
  </div>
  ${stampRow ? '<div id="akari-stamp" aria-hidden="true"></div>' : ""}
  <script>window.__akariEncodeStamp=${stampFunctionSource()};window.__AKARI_OSR_CONFIG__=${safeJson(config)};${multipleBands ? `window.__akariPartitionMediaPlanes=(${partitionPreviewMediaPlanes.toString()});` : ""}</script>
  <script>${inlineScript(frameEngineBundle)}</script>
  <script>(${captionOutlineRuntime.toString()})().install(document);</script>
  <script>${inlineScript(pageRuntime)}</script>
</body>
</html>
`;
  return {
    html,
    overlaySheetHtml,
    edit: projectedEdit,
    manifest: {
      version: 1,
      dimensions: { width, height, pageHeight },
      fps,
      duration,
      layers: ["engine-canvas", "dom-captions", "html-overlays", "three-canvas"],
      captionOverlayCount: captionOverlays.length,
      overlayCount: enabledOverlays.length,
      lutApplication: lookDeclaration ? "engine-canvas" : "none",
      adjustApplication: hasEffectiveItemAdjust(projectedEdit) ? "engine-item-source" : "none",
      stampRow,
      transparent: transparent === true,
      ...(bakeMode ? { bakeOverlay: String(bakeOverlay) } : {}),
    },
    // 字幕解決の警告（未知の style_preset・単語帳の保護語を外した行）は render-cut と同じ文面で届ける。
    warnings: [...captionPlan.warnings, ...blendWarnings],
  };
}

export async function loadAndBuildOsrPage({
  projectRoot,
  editPath = join(projectRoot, "edit.json"),
  plan = null,
  fps,
  width,
  height,
  duration,
  stampRow = true,
  bakeOverlay = null,
  transparent = false,
}) {
  const resolvedEditPath = editPath ?? join(projectRoot, "edit.json");
  const editText = await readFile(resolvedEditPath, "utf8");
  const captionsRoot = await readJsonIfPresent(join(projectRoot, "captions.json"), undefined);
  const renderEdit = readRenderEdit(editText, join(projectRoot, ".akari", "render-tmp", "osr-page"), {
    captions: captionsRoot === undefined ? undefined : toAnchorCaptions(captionsRoot),
  });
  const projectedEdit = renderEdit.edit;
  const prepared = await prepareAlphaLayers(projectedEdit, { projectRoot });
  const edit = prepared.edit;
  const trackZByItemId = collectTrackZByItemId(renderEdit.internal.tracks);
  // プリセット適用と除外フィルタは animator 射影の入力に要るのでここでも通す。
  // buildOsrPage 側の resolveCaptionPlan が同じ前段をもう一度かけるが、どちらも冪等。
  const styledCaptions = bakeOverlay === null
    ? applyCaptionStylePresets(captionsRoot ?? [], loadTextstyleCatalogSync({ env: process.env }).catalog).root
    : [];
  const captions = bakeOverlay === null
    ? filterCaptionRootByExcludedIds(styledCaptions, collectExcludedCaptionIds(edit))
    : [];
  const overlays = await Promise.all((edit.overlays ?? []).filter((overlay) => overlay?.enabled !== false).map(async (overlay) => {
    const expanded = { ...overlay, z: resolveRecordTrackZ(trackZByItemId, overlay) };
    if (typeof overlay.html === "string" && overlay.html.trimStart().startsWith("<")) return expanded;
    const htmlPath = overlay.html;
    const html = await readFile(resolveDeclaredProjectInput(projectRoot, htmlPath, `overlay:${overlay.id}`, process.env), "utf8");
    return { ...expanded, htmlPath, html: embedFragmentAssets(html, { projectRoot, htmlPath, overlayId: overlay.id }) };
  }));
  let lutCubeText = null;
  const lutRef = edit?.output?.look?.lut;
  if (typeof lutRef === "string" && lutRef !== "") {
    lutCubeText = await readFile(resolveLutPath(projectRoot, lutRef), "utf8");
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
  const page = buildOsrPage({
    edit,
    captions,
    sourceCaptions: styledCaptions,
    internal: renderEdit.internal,
    overlays,
    projectRoot,
    plan,
    fps: fps ?? edit.output.fps,
    width: width ?? edit.output.width,
    height: height ?? edit.output.height,
    duration: duration ?? plan?.predicted_duration_seconds ?? inferDuration(edit),
    captionTrackZ: resolveCaptionTrackZ(renderEdit.internal.tracks),
    stampRow,
    bakeOverlay,
    transparent,
    lutCubeText,
    layerLutCubeTexts,
    adjustLutCubeTexts,
  });
  return { ...page, warnings: [...prepared.warnings, ...(page.warnings ?? [])] };
}

// iframe srcdoc のシートは static-server の /overlay-sheet.html と違い素通しで埋まるので、
// ここで字幕 CSS をスコープする。しないと同じ iframe に入った別字幕の規則
// （例: wrap_width_pct の .akari-caption__plate { width: var(--caption-wrap-width) }）が
// 全字幕へ漏れ、位置指定付き字幕の plate が横に伸びてプレビューとずれる。
function renderFrameOverlaySheet(args) {
  return scopeCaptionStylesInSheet(renderOverlaySheet(args)
    .replace(/file:[^"')]+NotoSansJP-Variable\.ttf/gu, "/caption-font.ttf"));
}

function renderInterleavedPlanes(bands, overlays, barrierZ, { width, height, projectedEdit, projectRoot, duration, blendModes }) {
  const values = [...new Set([...bands.map(band => band.zIndex), ...barrierZ])].sort((a, b) => a - b);
  const rank = z => values.indexOf(z);
  const elements = [];
  for (const band of bands) {
    const zIndex = band.key === 0 ? 0 : 2 * rank(band.zIndex);
    const attrs = band.key === 0 ? 'id="akari-engine"' : `class="akari-media-plane" data-akari-media-plane="${band.key}"`;
    elements.push({ z: band.zIndex, order: -1, html: `<canvas ${attrs} width="${width}" height="${height}"${band.key === 0 ? "" : ` style="z-index:${zIndex}"`}></canvas>` });
  }
  overlays.forEach((overlay, index) => {
    elements.push({ z: barrierZ[index], order: index, recordZ: overlay.z ?? 0, overlay });
  });
  elements.sort((a, b) => a.z - b.z || Number(Boolean(a.overlay)) - Number(Boolean(b.overlay))
    || (a.recordZ ?? 0) - (b.recordZ ?? 0) || a.order - b.order);
  const frameHtml = (records, z, index) => {
    const sheet = renderFrameOverlaySheet({ overlays: records, edit: projectedEdit, projectRoot, duration });
    const escapedSheet = sheet.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
    const mode = records[0].blend ?? "normal";
    const blend = blendModes.get(mode) ?? "normal";
    return `<iframe class="akari-overlay-frame" data-blend="${mode}" srcdoc="${escapedSheet}" scrolling="no" title="AKARI overlay ${index + 1}" style="mix-blend-mode:${blend};z-index:${2 * rank(z) + 1}"></iframe>`;
  };
  const html = [];
  for (let index = 0; index < elements.length;) {
    const element = elements[index];
    if (!element.overlay) {
      html.push(element.html);
      index++;
      continue;
    }
    const records = [element.overlay];
    index++;
    if ((element.overlay.blend ?? "normal") === "normal") {
      while (index < elements.length && elements[index].overlay
        && elements[index].z === element.z
        && (elements[index].overlay.blend ?? "normal") === "normal") {
        records.push(elements[index].overlay);
        index++;
      }
    }
    html.push(frameHtml(records, element.z, element.order));
  }
  return html.join("\n    ");
}

// GPU 出口と同じ内部宣言の投影。袋は含まれる全 cue、分離 item は参照 cue のみ。
function projectCaptionAnimators(filteredRoot, sourceRoot, internal) {
  const rows = root => Array.isArray(root) ? root : root?.captions ?? [];
  const overlayIds = new Set();
  if (!internal) return { captions: filteredRoot, overlayIds };
  const sourceRows = rows(sourceRoot);
  let cues = rows(filteredRoot);
  const animated = [];
  const fps = internal.output.fps;
  const trackZByItemId = collectTrackZByItemId(internal.tracks);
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
      for (const cue of selected) animated.push({
        ...cue,
        id: `${item.id}::${cue.id}`,
        ...(kind === "caption" ? {
          start: item.at, end: item.at + item.duration, time_domain: "output", src: undefined,
          animatorOverlayId: String(item.id),
        } : {}),
        animator: declaration.animator,
        // inline の内部時刻は秒、解決済み sidecar は整数フレームのまま。
        animatorKeyframes: declaration.keyframes?.map(point => ({ ...point,
          t: item.keyframesRef ? point.t : Math.round(point.t * fps),
        })),
        animatorStart: item.at,
        animatorZ: resolveRecordTrackZ(trackZByItemId, item),
      });
    }
    for (const child of item.children ?? []) visit(child, hidden);
  };
  for (const track of internal.tracks) for (const item of track.items) visit(item);
  if (animated.length === 0) return { captions: filteredRoot, overlayIds };
  const captions = [...cues, ...animated];
  return { captions: Array.isArray(filteredRoot) ? captions : { ...filteredRoot, captions }, overlayIds };
}
