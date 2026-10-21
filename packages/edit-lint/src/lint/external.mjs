import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { lintText } from "../i18n.mjs";

export const {
  areCutsAdjacent,
  cutOverlapFrames,
  findCrossTrackLayerEvacuations,
  findUnsupportedDeclaredTrackTransitions,
  isStillImageSourcePath,
  planTransitionHandleWindow,
  planTrackTransitions,
  transitionPlanClipsFromCuts,
  projectLegacyEdit,
  readInternalEdit,
  resolveItemAnchors,
  resolveCaptionDisplay,
  timelineDurationSeconds,
  toAnchorCaptions,
  TRANSITION_TYPE_IDS,
  TRANSITION_ALIGN_IDS,
  TRANSITION_FILL_IDS,
  withoutItemAnchors,
  validateCaptionsSemantics,
  validateCaptionLookV1Shape,
} = createRequire(import.meta.url)("../../../edit-store/lib/index.js");


export const { captionsHaveRenderableCues, collectFitBasisCandidates } = createRequire(import.meta.url)(
  "../../../edit-store/lib/migrate/index.js",
);

const CAPTIONS_SCHEMA = JSON.parse(readFileSync(
  new URL("../../../schemas/captions.schema.json", import.meta.url),
  "utf8",
));

export const CAPTION_RUN_FIELDS = new Set(Object.keys(CAPTIONS_SCHEMA.$defs.captionRun.properties));

export const CAPTION_TEXT_STYLE_FIELDS = new Set(
  Object.keys(CAPTIONS_SCHEMA.$defs.textStyle.properties),
);

export const CAPTION_ANIMATION_SLOTS = new Set(
  Object.keys(CAPTIONS_SCHEMA.$defs.textAnimation.properties),
);

export const CAPTION_ANIMATION_SLOT_FIELDS = new Set(
  Object.keys(CAPTIONS_SCHEMA.$defs.textAnimationSlot.properties),
);

export const CAPTION_TEXTANIM_IDS = new Set(
  readFileSync(new URL("../../../../presets/textanim/index.jsonl", import.meta.url), "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line).id),
);

// 外部 URL の取り込み（`akari tools localize-external --apply`）が残した台帳
// `assets/external/INDEX.json` の `license` が「不明」のままの素材を知らせる。
// 取得しただけではライセンスは決まらないので、配布・出品の門では error に格上げする
// （素材ライセンスの 2 軸 v0 の `license.unknown` = info と同じ規則を、外部由来に強く当てる）。
export const EXTERNAL_LEDGER_RELATIVE = "assets/external/INDEX.json";
export const EXTERNAL_LICENSE_UNKNOWN_CHECK = "assets.external-license-unknown";

/** 台帳を読む。無ければ `exists: false`（外部素材が無い project では何もしない）。 */
export async function readExternalLedger(projectRoot) {
  let text;
  try {
    text = await readFile(join(projectRoot, ...EXTERNAL_LEDGER_RELATIVE.split("/")), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return { exists: false, items: [] };
    throw error;
  }
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { exists: true, invalid: true, items: [] };
  }
  const items = Array.isArray(value?.items) ? value.items.filter((item) => item && typeof item === "object") : [];
  return { exists: true, items };
}

/** `license` が `"unknown"`（または未指定）の台帳項目を 1 件の所見にする。 */
export async function collectExternalLicenseFindings({ projectRoot, gate = "edit" }) {
  const ledger = await readExternalLedger(projectRoot);
  const unknown = ledger.items.filter((item) => {
    const license = typeof item.license === "string" ? item.license.trim().toLowerCase() : "";
    return license === "" || license === "unknown";
  });
  if (unknown.length === 0) return [];
  const urls = unknown.map((item) => (typeof item.url === "string" ? item.url : item.path)).filter(Boolean);
  const finding = {
    severity: gate === "distribution" ? "error" : "warning",
    check: EXTERNAL_LICENSE_UNKNOWN_CHECK,
    message: lintText("lint-messages.assets.external.licenseUnknown", {
      count: unknown.length,
      n: unknown.length,
      path: EXTERNAL_LEDGER_RELATIVE,
    }),
    path: EXTERNAL_LEDGER_RELATIVE,
    details: { count: unknown.length, assets: unknown.map((item) => item.path).filter(Boolean), urls },
  };
  return [finding];
}
