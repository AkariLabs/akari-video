// 書き出し前の門（契約 2026-10-21-part-runtime §6 / gpu-export 契約 §14）。
//
// `render-cut --engine auto` が実際に下す「どのエンジンで出るか」の判定を、書き出し本体と
// edit-lint で同じ関数・同じ入力から出すための切り出し。ここは判断を持たず、
//  1. 描く側（page-builder）と同じ `embedFragmentAssets` / `inlineFragmentScripts` を通した HTML
//  2. 字幕の計画（caption-resolve）
//  3. Station 6 の能力キャッシュ（Electron は起こさない）
// を用意して `evaluateGpuEligibility` と `selectBakeCandidates` に渡すだけ。判定ロジックは
// gpu-export と part-bake が正本で、このファイルは複製しない。
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { evaluateGpuEligibility } from "../../gpu-export/src/eligibility.mjs";
import { readCapabilityCache } from "../../gpu-export/src/capability-cache.mjs";
import { inlineFragmentScripts } from "../../gpu-export/src/inline-fragment-scripts.mjs";

import { resolveCaptionPlan } from "./caption-resolve.mjs";
import { ExecutionError, messageOf, parseJson } from "./errors.mjs";
import { embedFragmentAssets } from "./fragment-assets.mjs";
import { renderText } from "./i18n.mjs";
import {
  BAKE_BLOCKING_CONDITIONS,
  conditionNames,
  reevaluateAfterBake,
  selectBakeCandidates,
} from "./part-bake-select.mjs";
import { resolveDeclaredProjectInput } from "./render-inputs.mjs";

const BAKE_BLOCKING_SET = new Set(BAKE_BLOCKING_CONDITIONS);

// launcher の解決は runner.mjs（osr-export / Electron 系）を丸ごと引くため、ここでは静的に
// import しない。既定は動的 import で、配布版の vendor に runner が無い・読み込みに失敗した
// ときは null（= 能力キャッシュ無しの従来判定）に落とす。閉包チェックは動的 import を辿らない。
async function defaultResolveLauncher({ env } = {}) {
  try {
    const { resolveGpuLauncher } = await import("../../gpu-export/src/runner.mjs");
    return await resolveGpuLauncher({ env });
  } catch {
    return null;
  }
}

export function isInlineHtml(value) {
  return typeof value === "string" && value.trimStart().startsWith("<");
}

export function overlaySourcePath(overlay) {
  if (isInlineHtml(overlay?.html)) {
    if (typeof overlay?.htmlPath !== "string" || overlay.htmlPath === "") {
      throw new ExecutionError("inline overlay html requires htmlPath");
    }
    return overlay.htmlPath;
  }
  return overlay?.html;
}

export async function readRequired(path, label) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    throw new ExecutionError(`${label} could not be read: ${messageOf(error)}`);
  }
}

export async function isRegularFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

export async function loadOverlays(projectRoot, edit, env = process.env) {
  return Promise.all(
    edit.overlays.map(async (overlay) => {
      const sourcePath = overlaySourcePath(overlay);
      const absolute = resolveDeclaredProjectInput(projectRoot, sourcePath, `overlay:${overlay.id ?? sourcePath}`, env);
      const sourceHtml = await readRequired(absolute, sourcePath);
      return {
        ...overlay,
        html: isInlineHtml(overlay.html) ? overlay.html : sourceHtml,
      };
    }),
  );
}

/** 袋 id の stage 宣言を、展開後の写し（parentId = 袋 id）まで含めて解決する。 */
export async function loadCaptions(projectRoot, edit) {
  const captionsPath = join(projectRoot, "captions.json");
  if (!(await isRegularFile(captionsPath))) {
    return { overlays: [], warnings: [], layout: null, captions: [], defaultTextStyle: null, emphasisWords: [] };
  }
  const parsedCaptionsRoot = parseJson(await readFile(captionsPath, "utf8"), "captions.json");
  let plan;
  try {
    plan = resolveCaptionPlan({ captionsRoot: parsedCaptionsRoot, edit, projectRoot, output: edit.output });
  } catch (error) {
    // 解決経路の入力不備（ルート形状など）は従来どおり ExecutionError として扱う。
    // display_policy 自体の違反はカーネルが専用の code 付きで投げるので、そのまま通す。
    if (error instanceof ExecutionError || error?.code) throw error;
    throw new ExecutionError(error instanceof Error ? error.message : String(error));
  }
  if (plan.layout && plan.layout.word_book_fallbacks.length > 0) {
    console.error(renderText('render.captions.warning.wordBookFallback', { count: plan.layout.word_book_fallbacks.length, n: plan.layout.word_book_fallbacks.length }));
  }
  return {
    overlays: plan.overlays,
    warnings: plan.warnings,
    layout: plan.layout,
    captions: plan.captions,
    defaultTextStyle: plan.defaultTextStyle,
    emphasisWords: plan.emphasisWords,
  };
}

// eligibility に渡す HTML は、描く側（gpu/osr の page-builder）と同じ embedFragmentAssets で
// project 相対資源を data: にしてから判定する。別の取り込み規則を持たない。
export function embedOverlays({ projectRoot, edit, loadedOverlays }) {
  const inlinedScripts = { count: 0, bytes: 0 };
  const embeddedOverlays = loadedOverlays.map((overlay, index) => {
    if (overlay?.enabled === false) return overlay;
    const declared = edit.overlays[index];
    // page-builder と同じ分岐: 中身直書きで htmlPath が無い断片は取り込まず、それ以外は
    // 宣言パス（file 断片は html、inline 断片は htmlPath）を基準にする。
    const inline = isInlineHtml(declared?.html);
    const htmlPath = inline ? declared?.htmlPath : overlaySourcePath(declared);
    if (inline && !htmlPath) return { ...overlay, html: overlay.html };
    // 相対 `<script src>` も描く側と同じ関数・同じ htmlPath で本文に取り込む。
    const inlined = inlineFragmentScripts(
      embedFragmentAssets(overlay.html, { projectRoot, htmlPath, overlayId: overlay.id }),
      { projectRoot, htmlPath, overlayId: overlay.id },
    );
    inlinedScripts.count += inlined.inlined.length;
    inlinedScripts.bytes += inlined.inlined.reduce((sum, entry) => sum + entry.bytes, 0);
    return { ...overlay, html: inlined.html };
  });
  return { embeddedOverlays, inlinedScripts };
}

/** eligibility が読む入力（字幕計画 + 描く側と同じ HTML）を 1 か所で作る。 */
export async function prepareExportInputs({ projectRoot, edit, env = process.env }) {
  const plannedCaptions = await loadCaptions(projectRoot, edit);
  const loadedOverlays = await loadOverlays(projectRoot, edit, env);
  const { embeddedOverlays, inlinedScripts } = embedOverlays({ projectRoot, edit, loadedOverlays });
  return { plannedCaptions, loadedOverlays, embeddedOverlays, inlinedScripts };
}

function blockingConditions(entry) {
  return conditionNames(entry).filter((name) => BAKE_BLOCKING_SET.has(name));
}

/**
 * eligibility / bake の判断だけを行う（入力の読み込みは呼び出し側が済ませている）。
 * renderProject と predictExportEngine の両方がここを通る。
 */
export async function evaluateExportGate({
  projectRoot,
  edit,
  plannedCaptions,
  embeddedOverlays,
  engine = "auto",
  force = false,
  planOnly = false,
  env = process.env,
  resolveLauncher = defaultResolveLauncher,
}) {
  const shouldEvaluateGpu = engine === "gpu" || engine === "auto";
  // eligibility の前に launcher を解決し、前回の書き出しが残した能力キャッシュを読む
  // （2 回目から版に追従する）。キャッシュが無い・壊れている・launcher 不明なら null =
  // 従来どおり保守的に判定する。プローブのためだけに Electron は起動しない。
  let launcher = null;
  let capabilities = null;
  if (shouldEvaluateGpu) {
    try {
      launcher = await resolveLauncher({ env });
    } catch {
      launcher = null;
    }
    capabilities = await readCapabilityCache({ projectRoot, launcher });
  }
  const eligibility = shouldEvaluateGpu
    ? evaluateGpuEligibility({
        edit: { ...edit, overlays: embeddedOverlays },
        captions: plannedCaptions.captions,
        defaultTextStyle: plannedCaptions.defaultTextStyle,
        emphasisWords: plannedCaptions.emphasisWords,
        forceDegraded: force,
        capabilities,
      })
    : null;
  // 契約 §14: degraded の部品だけを OSR で焼き、実行時 edit の baked レイヤーへ差し替えて
  // GPU を続行する。plan-only は焼けないので従来どおり（eligibility のまま engine を決める）。
  const bakeSelection = shouldEvaluateGpu && !planOnly
    ? selectBakeCandidates({ eligibility, overlays: embeddedOverlays, edit })
    : { candidates: [], reason: null, excluded: [] };
  const candidates = bakeSelection.candidates.map(({ entry, overlay }) => ({
    id: String(overlay.id),
    kind: entry.kind,
    classification: entry.classification,
    reason: entry.reason,
    conditions: conditionNames(entry),
  }));
  const candidateIds = new Set(candidates.map((candidate) => candidate.id));
  const effectiveEligibility = candidates.length > 0
    ? reevaluateAfterBake({
        edit: { ...edit, overlays: embeddedOverlays },
        captions: plannedCaptions.captions,
        defaultTextStyle: plannedCaptions.defaultTextStyle,
        emphasisWords: plannedCaptions.emphasisWords,
        bakedIds: [...candidateIds],
        // 最初の判定と同じ能力キャッシュを使う（E9）。
        ...(capabilities !== null ? { capabilities } : {}),
      })
    : eligibility;

  // 「焼けないのに GPU を止めている部品」を理由つきで集める。blocking conditions は
  // part-bake の BAKE_BLOCKING_CONDITIONS をそのまま読み、ここで条件名を増やさない。
  const blocked = [];
  for (const entry of eligibility?.entries ?? []) {
    if (entry.classification !== "degraded" || candidateIds.has(String(entry.id))) continue;
    const blocking = blockingConditions(entry);
    blocked.push({
      id: String(entry.id),
      kind: entry.kind,
      reason: entry.reason,
      conditions: blocking.length > 0 ? blocking : conditionNames(entry),
      cause: blocking.length > 0 ? "condition" : (entry.kind === "overlay" ? "aborted" : "non-overlay"),
    });
  }
  const unsupported = (effectiveEligibility?.entries ?? [])
    .filter((entry) => entry.classification === "unsupported")
    .map((entry) => ({ id: String(entry.id), kind: entry.kind, reason: entry.reason }));
  const gpuRefusal = unsupported.length > 0
    ? { ids: unsupported.map((entry) => entry.id), entries: unsupported }
    : null;

  let predicted;
  if (engine === "osr") predicted = "osr";
  else if (engine === "gpu") predicted = "gpu";
  else predicted = effectiveEligibility?.eligible === true ? "gpu" : "osr";

  return {
    requested: engine,
    engine: predicted,
    eligibility,
    effectiveEligibility,
    bakeSelection,
    bake: {
      candidates: candidates.map((candidate) => candidate.id),
      details: candidates,
      // 選別で外した断片（nested-in-group / nested-in-parts-bag / overlay-order）。
      // receipt の bake_skipped と進捗にそのまま残す。
      excluded: bakeSelection.excluded ?? [],
      blocked,
      reason: bakeSelection.reason ?? null,
    },
    gpuRefusal,
    launcher,
    capabilities,
  };
}

/**
 * 書き出しを走らせずに「どのエンジンで出るか」を予告する。Electron は起こさない。
 * 戻り値は render-cut 本体が使う eligibility と同じオブジェクトで、edit-lint はこれを読むだけ。
 */
export async function predictExportEngine({
  projectRoot,
  edit,
  editText,
  env = process.env,
  engine = "auto",
  force = false,
  planOnly = false,
  resolveLauncher = defaultResolveLauncher,
}) {
  // editText は呼び出し側（render-cut / edit-lint CLI）が読んだ edit.json の本文。
  // ここでは再パースしないが、入力の同一性を保つため引数として受け取る。
  void editText;
  const root = resolve(projectRoot);
  const inputs = await prepareExportInputs({ projectRoot: root, edit, env });
  return evaluateExportGate({
    projectRoot: root,
    edit,
    plannedCaptions: inputs.plannedCaptions,
    embeddedOverlays: inputs.embeddedOverlays,
    engine,
    force,
    planOnly,
    env,
    resolveLauncher,
  });
}
