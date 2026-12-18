// 書き出し前の門（edit-lint 側の規則）。
//
// 判定そのものは render-cut の `predictExportEngine` が返した 1 オブジェクトを読むだけで、
// eligibility / ベイク対象 / 外部参照の判定をここでやり直さない（契約 §6 / §14）。
// 既存の external.mjs / overlays.mjs が出す「外部参照がどこにあるか」の指摘とは役割を分け、
// この規則は「その結果、どのエンジンで出るか・どの部品がなぜ落ちるか」だけを言う。
import { addFinding, isRecord } from "./shared.mjs";
import { lintText } from "../i18n.mjs";

export const EXPORT_GATE_ENGINE_CHECK = "v2.export-engine";
export const EXPORT_GATE_DEGRADED_CHECK = "v2.export-part-degraded";
export const EXPORT_GATE_UNSUPPORTED_CHECK = "v2.export-part-unsupported";

const EXTERNAL_CONDITIONS = Object.freeze({
  "absolute-external-url": "externalUrl",
  "font-face-external-resource": "externalFont",
  "image-external-resource": "externalImage",
  "background-image-external-resource": "externalBackground",
});

function conditionNames(entry) {
  return (entry?.conditions ?? [])
    .map((condition) => typeof condition === "string" ? condition : condition?.condition)
    .filter((name) => typeof name === "string" && name !== "");
}

function externalCondition(entry) {
  return conditionNames(entry).find((name) => Object.hasOwn(EXTERNAL_CONDITIONS, name)) ?? null;
}

function conditionText(conditions) {
  return (Array.isArray(conditions) ? conditions : []).join(", ");
}

function idsText(ids) {
  return (Array.isArray(ids) ? ids : []).join(", ");
}

function guidanceKey(entry) {
  if (entry?.kind === "caption") return "caption";
  const names = conditionNames(entry);
  if (names.some((name) => name === "font-face-external-resource")) return "font";
  if (names.some((name) => name === "media-element")) return "video";
  if (names.some((name) => name === "self-driving-clock")) return "clock";
  // backface は「焼く」以外に、表と裏を別要素にして 90 度で visibility を切り替える
  // 作者側の回避がある（lab/backface-authoring の実測）。判定は変えず、直し方だけ分ける。
  if (names.some((name) => name === "css-3d-backface-hidden")) return "backface";
  if (names.some((name) => name.startsWith("css-3d"))) return "css3d";
  if (names.some((name) => Object.hasOwn(EXTERNAL_CONDITIONS, name))) return "external";
  if (typeof entry?.reason === "string" && entry.reason.startsWith("caption-")) return "caption";
  return "generic";
}

function guidance(entry) {
  return lintText(`lint-messages.export.gate.guidance.${guidanceKey(entry)}`);
}

function osrReason(entry) {
  const external = externalCondition(entry);
  if (external) {
    return lintText(`lint-messages.export.gate.reason.${EXTERNAL_CONDITIONS[external]}`, { id: String(entry.id) });
  }
  return lintText("lint-messages.export.gate.reason.part", {
    kind: String(entry.kind ?? "part"),
    id: String(entry.id),
    reason: typeof entry.reason === "string" && entry.reason !== "" ? entry.reason : conditionText(entry.conditions),
  });
}

function blockedConditionText(entry) {
  const external = externalCondition(entry);
  if (external) return lintText(`lint-messages.export.gate.reason.${EXTERNAL_CONDITIONS[external]}`, { id: String(entry.id) });
  return typeof entry?.reason === "string" && entry.reason !== ""
    ? entry.reason
    : conditionText(entry?.conditions);
}

/** 予告の 1 行（標準出力の末尾・--json の exportGate.line）。 */
export function formatExportGateLine(gate) {
  if (!isRecord(gate)) return "";
  return `${formatEngineLine(gate)}${formatStoryboardSuffix(gate)}`;
}

// 空の仮枠は engine の判定を変えない（info のまま）。--storyboard が要ることを 1 句だけ足す。
function formatStoryboardSuffix(gate) {
  const slots = Array.isArray(gate.slots) ? gate.slots : [];
  if (slots.length === 0) return "";
  return ` — ${lintText("lint-messages.export.gate.slots", {
    count: slots.length,
    n: slots.length,
  })}`;
}

function formatEngineLine(gate) {
  if (gate.engine === "osr") {
    return lintText("lint-messages.export.gate.engine.osr", { reasons: osrReasons(gate) });
  }
  if (gate.gpuRefusal?.ids?.length) {
    return lintText("lint-messages.export.gate.engine.gpuRefused", { ids: idsText(gate.gpuRefusal.ids) });
  }
  if (gate.bake?.candidates?.length) {
    return lintText("lint-messages.export.gate.engine.gpuBake", {
      count: gate.bake.candidates.length,
      n: gate.bake.candidates.length,
      ids: idsText(gate.bake.candidates),
    });
  }
  return lintText("lint-messages.export.gate.engine.gpu");
}

function realBlockers(gate) {
  return (gate.bake?.blocked ?? []).filter((entry) => entry.cause !== "aborted");
}

function osrReasons(gate) {
  if (gate.engineReason) return gate.engineReason;
  const reasons = [];
  for (const entry of realBlockers(gate)) reasons.push(osrReason(entry));
  for (const entry of gate.gpuRefusal?.entries ?? []) {
    reasons.push(lintText("lint-messages.export.gate.reason.unsupported", { id: String(entry.id) }));
  }
  // 直接の原因が読めないときだけ、ベイク中断の巻き添えも理由として並べる（fail-open）。
  if (reasons.length === 0) {
    for (const entry of gate.bake?.blocked ?? []) reasons.push(osrReason(entry));
  }
  const unique = [...new Set(reasons.filter((reason) => typeof reason === "string" && reason !== ""))];
  return unique.length > 0 ? unique.join(", ") : lintText("lint-messages.export.gate.reason.ineligible");
}

/** 部品ごとの表（report / --json）に使う読みやすい形へ落とす。 */
export function summarizeExportGate(gate) {
  if (!isRecord(gate)) return null;
  const bakeIds = selectedBakeIds(gate);
  const entries = (gate.eligibility?.entries ?? gate.effectiveEligibility?.entries ?? []).map((entry) => {
    const classification = entry.classification;
    const outcome = classification === "unsupported"
      ? "gpu-refused"
      : classification === "degraded"
        ? (bakeIds.has(String(entry.id)) ? "bake" : "osr")
        : classification;
    return {
      kind: entry.kind,
      id: String(entry.id),
      classification,
      reason: entry.reason,
      conditions: conditionNames(entry),
      outcome,
    };
  });
  return {
    requested: gate.requested ?? "auto",
    engine: gate.engine,
    ...(gate.engineReason ? { engineReason: gate.engineReason } : {}),
    line: formatExportGateLine(gate),
    summary: gate.eligibility?.summary ?? gate.effectiveEligibility?.summary ?? null,
    ...(Array.isArray(gate.slots) && gate.slots.length > 0 ? { slots: gate.slots } : {}),
    bake: {
      candidates: [...(gate.bake?.candidates ?? [])],
      blocked: (gate.bake?.blocked ?? []).map((entry) => ({
        id: String(entry.id),
        kind: entry.kind,
        conditions: entry.conditions ?? [],
        reason: entry.reason,
      })),
    },
    gpuRefusal: gate.gpuRefusal ? { ids: gate.gpuRefusal.ids } : null,
    entries,
  };
}

/** findings を足す。verdict を変えない（info / warning だけ）。 */
export function validateExportGate(gate, findings) {
  if (!isRecord(gate)) return;
  const entries = gate.eligibility?.entries ?? gate.effectiveEligibility?.entries ?? [];
  // 部品が 1 つも無い project では「engine: gpu」は自明なので、finding は足さない
  // （stdout / --json / report の予告は常に出す）。既存 fixture の verdict と所見を動かさない。
  const hasPrediction = entries.length > 0
    || (gate.bake?.candidates?.length ?? 0) > 0
    || gate.gpuRefusal !== null
    || (Array.isArray(gate.slots) && gate.slots.length > 0);
  if (hasPrediction) {
    addFinding(findings, {
      severity: "info",
      check: EXPORT_GATE_ENGINE_CHECK,
      message: formatExportGateLine(gate),
      path: "edit.json",
    });
  }
  const bakeIds = selectedBakeIds(gate);
  for (const entry of entries) {
    if (entry.classification === "degraded") {
      const baked = bakeIds.has(String(entry.id));
      const outcome = baked
        ? lintText("lint-messages.export.gate.outcome.bake")
        : degradedOsrOutcome(gate, entry);
      addFinding(findings, {
        severity: "warning",
        check: EXPORT_GATE_DEGRADED_CHECK,
        message: lintText("lint-messages.export.gate.part.degraded", {
          kind: String(entry.kind ?? "part"),
          id: String(entry.id),
          reason: typeof entry.reason === "string" && entry.reason !== "" ? entry.reason : conditionText(entry.conditions),
          outcome,
          conditions: conditionText(conditionNames(entry)),
          guidance: guidance(entry),
        }),
        path: entry.kind === "caption" ? "captions.json" : "edit.json#overlays",
        details: {
          id: String(entry.id),
          kind: entry.kind,
          classification: entry.classification,
          reason: entry.reason,
          conditions: conditionNames(entry),
          outcome: baked ? "bake" : "osr",
        },
      });
      continue;
    }
    if (entry.classification === "unsupported") {
      addFinding(findings, {
        severity: "warning",
        check: EXPORT_GATE_UNSUPPORTED_CHECK,
        message: lintText("lint-messages.export.gate.part.unsupported", {
          kind: String(entry.kind ?? "part"),
          id: String(entry.id),
          reason: typeof entry.reason === "string" && entry.reason !== "" ? entry.reason : conditionText(entry.conditions),
          guidance: guidance(entry),
        }),
        path: entry.kind === "caption" ? "captions.json" : "edit.json#overlays",
        details: {
          id: String(entry.id),
          kind: entry.kind,
          classification: entry.classification,
          reason: entry.reason,
          conditions: conditionNames(entry),
          outcome: "gpu-refused",
        },
      });
    }
  }
}

function selectedBakeIds(gate) {
  return new Set(gate.engineReason === "linux-headless" ? [] : (gate.bake?.candidates ?? []).map(String));
}

function degradedOsrOutcome(gate, entry) {
  if (gate.engineReason === "linux-headless" && gate.bake?.candidates?.includes(String(entry.id))) {
    return lintText("lint-messages.export.gate.report.outcome.osr");
  }
  return lintText("lint-messages.export.gate.outcome.osr", { condition: blockedOutcomeCondition(gate, entry) });
}

function blockedOutcomeCondition(gate, entry) {
  const blocked = (gate.bake?.blocked ?? []).find((candidate) => String(candidate.id) === String(entry.id));
  if (!blocked) {
    return typeof entry.reason === "string" && entry.reason !== "" ? entry.reason : conditionText(entry.conditions);
  }
  if (blocked.cause === "aborted") {
    // 別の部品がベイクを止めた巻き添え。原因（外部 URL 等）を名指しして「焼けるのに焼けない」と伝える。
    const culprit = realBlockers(gate)[0];
    if (culprit) {
      return lintText("lint-messages.export.gate.outcome.osrAborted", {
        blocker: blockedConditionText(culprit),
      });
    }
  }
  return blockedConditionText(blocked);
}
