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

export function conditionNames(entry) {
  return (entry?.conditions ?? [])
    .map((condition) => typeof condition === "string" ? condition : condition?.condition)
    .filter((name) => typeof name === "string" && name !== "");
}

// eligibility の entries から「この断片だけ OSR で焼けば GPU が続行できるか」を判定する。
// 1 つでも焼けない degraded / unsupported があれば候補は空（従来どおり全体 OSR）。
export function selectBakeCandidates({ eligibility, overlays = [] } = {}) {
  if (!eligibility || eligibility.eligible === true) return { candidates: [], reason: null };
  const failures = eligibility.entries.filter((entry) =>
    entry.classification === "unsupported"
    || (entry.classification === "degraded" && entry.kind !== "overlay"));
  if (failures.length > 0) {
    return { candidates: [], reason: `non-bakeable entries: ${failures.map((entry) => `${entry.kind}:${entry.id}:${entry.reason}`).join("; ")}` };
  }
  const degraded = eligibility.entries.filter((entry) =>
    entry.classification === "degraded" && entry.kind === "overlay");
  if (degraded.length === 0) return { candidates: [], reason: "no degraded overlays" };
  const candidates = [];
  for (const entry of degraded) {
    const overlay = overlays.find((candidate) => String(candidate?.id) === String(entry.id));
    if (!overlay) return { candidates: [], reason: `degraded overlay ${entry.id} is not in the render edit` };
    const names = conditionNames(entry);
    const blocking = names.filter((name) => BAKE_BLOCKING_SET.has(name));
    if (blocking.length > 0) {
      return { candidates: [], reason: `overlay ${entry.id} uses ${blocking.join(", ")}` };
    }
    candidates.push({ entry, overlay });
  }
  return { candidates, reason: null };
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
