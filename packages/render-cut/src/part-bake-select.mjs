// 部品ベイクの「選別」だけを持つ純関数モジュール（契約 §14）。
//
// part-bake.mjs は選別に加えて焼き器（osr-export の bake モード）を呼ぶ段を持つため、
// 判定だけを共有したい export-gate / edit-lint が import すると OSR・Electron 系まで
// 閉包に入ってしまう。ここは eligibility の条件表と純粋な選別だけを置き、osr-export を
// import しない。part-bake.mjs は同名で re-export し、既存の import 元を保つ。
import { evaluateGpuEligibility } from "../../gpu-export/src/eligibility.mjs";

// この 4 条件を持つ degraded 断片は焼かない（全体 OSR のまま）。
export const BAKE_BLOCKING_CONDITIONS = Object.freeze([
  "absolute-external-url",
  "font-face-external-resource",
  "image-external-resource",
  "background-image-external-resource",
]);

const BAKE_BLOCKING_SET = new Set(BAKE_BLOCKING_CONDITIONS);

// 有効な output.look（LUT）とベイク対象が共存するときの全体 OSR 退避の理由コード。
// GPU 契約 §3: HTML・字幕・3D は LUT の外。焼いた部品は映像レイヤーとして合成され
// 最終 LUT が掛かるため、当面は OSR へ退避する（B3）。
export const BAKE_LUT_CONFLICT_REASON = "bake-lut-conflict";

// 部品ベイクは既定で無効（2026-12-17 オーナー裁定）。環境変数 AKARI_GPU_PART_BAKE=1 のときだけ
// 候補を返す。既定無効の理由と既知の差は契約 gpu-export §14 が正本。
export const BAKE_OPT_IN_ENV = "AKARI_GPU_PART_BAKE";
export const BAKE_DISABLED_REASON = "part-bake-disabled";

export function isPartBakeEnabled(env = process.env) {
  return env?.[BAKE_OPT_IN_ENV] === "1";
}

/** compositor が実際に LUT を適用する条件（lut が非空で intensity > 0）。 */
export function hasActiveOutputLook(edit) {
  const look = edit?.output?.look;
  if (!look || typeof look !== "object" || Array.isArray(look)) return false;
  if (typeof look.lut !== "string" || look.lut.trim() === "") return false;
  const intensity = Number.isFinite(look.intensity) ? Number(look.intensity) : 1;
  return intensity > 0;
}

export function conditionNames(entry) {
  return (entry?.conditions ?? [])
    .map((condition) => typeof condition === "string" ? condition : condition?.condition)
    .filter((name) => typeof name === "string" && name !== "");
}

// v2 の子は `children`（内部表現）か `items`（生の edit.json）。page-build-shared と同じ規則。
function itemChildren(item) {
  return Array.isArray(item?.children) ? item.children
    : Array.isArray(item?.items) ? item.items : null;
}

// トラック直下の item は焼いてよいが、グループ / 部品袋の子は焼かない（N1・司令塔裁定）。
// 焼くと `telop` に置き換わり、GPU 側の投影（子孫は media 以外を落とす）と OSR 側の
// 展開（telop を拾わない）のどちらにも載らず、完成映像から黙って消える。
// id → { depth, parentKind, parentId } を作り、depth > 0 のものだけを除外する。
function indexEditItems(edit) {
  const index = new Map();
  const visit = (item, depth, parentKind, parentId) => {
    if (!item || typeof item !== "object") return;
    const id = item?.id;
    if (id !== undefined && !index.has(String(id))) {
      index.set(String(id), { depth, parentKind, parentId });
    }
    const children = itemChildren(item);
    if (children === null) return;
    const kind = item?.source?.kind === "group" ? "group" : "bag";
    for (const child of children) visit(child, depth + 1, kind, id === undefined ? parentId : String(id));
  };
  for (const track of Array.isArray(edit?.tracks) ? edit.tracks : []) {
    for (const item of Array.isArray(track?.items) ? track.items : []) visit(item, 0, null, undefined);
  }
  return index;
}

function finiteWindow(record) {
  const start = Number(record?.start);
  const duration = Number(record?.duration);
  return Number.isFinite(start) && Number.isFinite(duration) ? { start, duration } : null;
}

// 重なりが読めないときは「重なる」に倒す（安全側）。
function windowsOverlap(left, right) {
  const a = finiteWindow(left);
  const b = finiteWindow(right);
  if (a === null || b === null) return true;
  return a.start < b.start + b.duration && b.start < a.start + a.duration;
}

// eligibility の entries から「この断片だけ OSR で焼けば GPU が続行できるか」を判定する。
// 1 つでも焼けない degraded / unsupported があれば候補は空（従来どおり全体 OSR）。
// 除外は理由つき（nested-in-group / nested-in-parts-bag / overlay-order）で返し、
// receipt と進捗に残す。1 件でも除外があれば焼きは成立しないので全体を空にする。
export function selectBakeCandidates({ eligibility, overlays = [], edit = undefined, env = process.env } = {}) {
  const none = (reason = null, excluded = [], reasonCode = null) => ({ candidates: [], reason, reasonCode, excluded });
  if (!eligibility || eligibility.eligible === true) return none();
  if (!isPartBakeEnabled(env)) {
    const disabled = (eligibility.entries ?? [])
      .filter((entry) => entry.classification === "degraded" && entry.kind === "overlay")
      .map((entry) => ({ id: String(entry.id), kind: "overlay", reason: BAKE_DISABLED_REASON }));
    return none(
      `${BAKE_DISABLED_REASON}: ${BAKE_OPT_IN_ENV} is not 1; part bake is disabled by default`,
      disabled,
      BAKE_DISABLED_REASON,
    );
  }
  const failures = eligibility.entries.filter((entry) =>
    entry.classification === "unsupported"
    || (entry.classification === "degraded" && entry.kind !== "overlay"));
  if (failures.length > 0) {
    return none(`non-bakeable entries: ${failures.map((entry) => `${entry.kind}:${entry.id}:${entry.reason}`).join("; ")}`);
  }
  const degraded = eligibility.entries.filter((entry) =>
    entry.classification === "degraded" && entry.kind === "overlay");
  if (degraded.length === 0) return none("no degraded overlays");
  const itemIndex = edit === undefined ? null : indexEditItems(edit);
  const excluded = [];
  const selected = [];
  for (const entry of degraded) {
    const overlay = overlays.find((candidate) => String(candidate?.id) === String(entry.id));
    if (!overlay) return none(`degraded overlay ${entry.id} is not in the render edit`, excluded);
    const names = conditionNames(entry);
    const blocking = names.filter((name) => BAKE_BLOCKING_SET.has(name));
    if (blocking.length > 0) {
      return none(`overlay ${entry.id} uses ${blocking.join(", ")}`, excluded);
    }
    const placement = itemIndex?.get(String(entry.id));
    if (placement && placement.depth > 0) {
      excluded.push({
        id: String(entry.id),
        kind: "overlay",
        reason: placement.parentKind === "group" ? "nested-in-group" : "nested-in-parts-bag",
        ...(placement.parentId !== undefined ? { parentId: placement.parentId } : {}),
      });
      continue;
    }
    // HTML 部品袋の `data-akari-part` から射影された子は item として存在せず、
    // overlay レコードに parentId だけが付く（例: `bag#a`）。これも袋の子として焼かない。
    if (overlay?.parentId !== undefined && String(overlay.parentId) !== "") {
      excluded.push({
        id: String(entry.id),
        kind: "overlay",
        reason: "nested-in-parts-bag",
        parentId: String(overlay.parentId),
      });
      continue;
    }
    selected.push({ entry, overlay });
  }
  // N1b: 焼いた断片は GPU では canvas（media 平面）へ移り、残った HTML overlay は
  // その上に載る。全体 OSR で「後ろ（前面）」だった断片を焼くと、先に描かれる HTML の
  // 下へ回って兄弟順が逆転する。焼く断片より前に描かれる overlay と時間が重なるなら
  // 焼かない（全体 OSR のまま）。
  const ordered = selected
    .map((candidate) => ({ ...candidate, index: overlays.indexOf(candidate.overlay) }))
    .sort((left, right) => left.index - right.index);
  const bakedIds = new Set();
  const candidates = [];
  for (const candidate of ordered) {
    const earlier = candidate.index < 0 ? undefined : overlays.slice(0, candidate.index)
      .find((other) => other?.enabled !== false
        && !bakedIds.has(String(other?.id))
        && windowsOverlap(candidate.overlay, other));
    if (earlier) {
      excluded.push({
        id: String(candidate.entry.id),
        kind: "overlay",
        reason: "overlay-order",
        blockedBy: String(earlier.id ?? ""),
      });
      continue;
    }
    bakedIds.add(String(candidate.entry.id));
    candidates.push({ entry: candidate.entry, overlay: candidate.overlay });
  }
  if (selected.length > 0 && hasActiveOutputLook(edit)) {
    // 焼いた部品は media 平面として LUT 後に合成されるため、LUT 付き書き出しでは焼かない。
    // 既存の全体 OSR 退避に乗せ、理由コードを receipt / 進捗 / 書き出し前の予告へ残す。
    const lutExcluded = selected.map(({ entry }) => ({
      id: String(entry.id),
      kind: "overlay",
      reason: BAKE_LUT_CONFLICT_REASON,
    }));
    return none(
      `${BAKE_LUT_CONFLICT_REASON}: output.look LUT is active; baked parts would receive the video LUT`,
      [...excluded, ...lutExcluded],
      BAKE_LUT_CONFLICT_REASON,
    );
  }
  if (excluded.length > 0) {
    return none(`not baked: ${excluded.map((entry) => `${entry.id}:${entry.reason}`).join(", ")}`, excluded);
  }
  return { candidates, reason: null, reasonCode: null, excluded: [] };
}

// 焼いた overlay を除いた edit で eligibility を引き直す。GPU 子プロセスが読む実行時 edit と
// 同じ入力（残りの overlay + 字幕）で判定する。
export function reevaluateAfterBake({
  edit, captions, defaultTextStyle, emphasisWords, bakedIds, forceDegraded, capabilities = undefined,
}) {
  const removed = new Set([...bakedIds].map(String));
  const overlays = (edit?.overlays ?? []).filter((overlay) => !removed.has(String(overlay?.id)));
  return evaluateGpuEligibility({
    edit: { ...edit, overlays },
    captions,
    defaultTextStyle: defaultTextStyle ?? null,
    emphasisWords: emphasisWords ?? [],
    forceDegraded: forceDegraded === true,
    ...(capabilities !== undefined ? { capabilities } : {}),
  });
}
