/**
 * 仮枠 v1 の保存時 lint（contract-2026-10-21-placeholder-v1.md §4）。
 *
 * ここは edit.json の構造だけを見る。standin / drafts の実ファイル存在は
 * validateV2ObjectTreeFiles（非同期・paths あり）が受け持つ。
 */
import { addFinding, isFiniteNumber, isRecord } from "./shared.mjs";
import { lintText } from "../i18n.mjs";

const ROUTES = new Set(["shoot", "import", "author", "generate", "external", "undecided"]);
const EXPECTS_KINDS = new Set(["video", "image", "audio", "part"]);
const NAME_KIND = /\[(video|image|audio)\]$/u;

function invalid(findings, path, reason) {
  addFinding(findings, {
    severity: "error",
    check: "v2.slot-invalid",
    message: lintText("lint-messages.slot.v1.invalid", { reason }),
    path,
  });
}

function collectSlotEntries(edit) {
  const entries = [];
  const visit = (items, parentPath, lane) => {
    if (!Array.isArray(items)) return;
    for (const [index, item] of items.entries()) {
      if (!isRecord(item)) continue;
      const path = `${parentPath}[${index}]`;
      if (isRecord(item.slot) || item.source?.kind === "slot") {
        entries.push({ item, path, lane });
      }
      visit(item.items, `${path}.items`, lane);
    }
  };
  for (const [trackIndex, track] of (Array.isArray(edit.tracks) ? edit.tracks : []).entries()) {
    if (isRecord(track)) visit(track.items, `edit.json#tracks[${trackIndex}].items`, track.lane);
  }
  return entries;
}

function validateFrame(frame, findings, path) {
  if (!isRecord(frame)) return invalid(findings, path, "frame must be an object");
  for (const key of ["x", "y", "w", "h"]) {
    if (!isFiniteNumber(frame[key])) return invalid(findings, `${path}.${key}`, `${key} must be a finite number`);
  }
  if (frame.x < 0 || frame.x > 1 || frame.y < 0 || frame.y > 1) {
    return invalid(findings, path, "x / y must be within 0..1");
  }
  if (frame.w <= 0 || frame.h <= 0 || frame.w > 1 || frame.h > 1) {
    return invalid(findings, path, "w / h must be within 0..1 and positive");
  }
  if (frame.x + frame.w > 1 + 1e-9 || frame.y + frame.h > 1 + 1e-9) {
    return invalid(findings, path, "x + w / y + h must not exceed 1");
  }
  return undefined;
}

export function validateSlots(edit, findings) {
  const entries = collectSlotEntries(edit);
  if (entries.length === 0) return;
  const idToEntry = new Map();
  for (const entry of entries) {
    if (typeof entry.item.id === "string" && !idToEntry.has(entry.item.id)) idToEntry.set(entry.item.id, entry);
  }

  for (const { item, path, lane } of entries) {
    const slot = item.slot;
    const source = item.source;
    if (source?.kind === "slot") {
      if (Object.hasOwn(source, "standin") && typeof source.standin !== "string") {
        invalid(findings, `${path}.source.standin`, "standin must be a string");
      }
    } else if (source?.kind !== undefined && !isRecord(slot)) {
      // 埋めた後の item は slot 欄が無くてもよい（後方互換）。
    }
    if (!isRecord(slot)) {
      if (source?.kind === "slot") invalid(findings, `${path}.slot`, "a slot item needs a slot field");
      continue;
    }
    if (Object.hasOwn(slot, "intent") && typeof slot.intent !== "string") invalid(findings, `${path}.slot.intent`, "intent must be a string");
    if (Object.hasOwn(slot, "route") && !ROUTES.has(slot.route)) invalid(findings, `${path}.slot.route`, "unknown route");
    if (Object.hasOwn(slot, "fit") && slot.fit !== "contain" && slot.fit !== "cover") {
      invalid(findings, `${path}.slot.fit`, "fit must be contain or cover");
    }
    for (const key of ["on_audio", "on_short", "on_long"]) {
      if (Object.hasOwn(slot, key) && typeof slot[key] !== "string") invalid(findings, `${path}.slot.${key}`, `${key} must be a string`);
    }
    if (isRecord(slot.expects)) {
      if (!EXPECTS_KINDS.has(slot.expects.kind)) invalid(findings, `${path}.slot.expects.kind`, "unknown expects.kind");
      if (Object.hasOwn(slot.expects, "min_px")) {
        const minPx = slot.expects.min_px;
        if (!Array.isArray(minPx) || minPx.length !== 2 || !minPx.every(value => isFiniteNumber(value) && value > 0)) {
          invalid(findings, `${path}.slot.expects.min_px`, "min_px must be [width, height] of positive numbers");
        }
      }
      if (Object.hasOwn(slot.expects, "alpha") && typeof slot.expects.alpha !== "boolean") {
        invalid(findings, `${path}.slot.expects.alpha`, "expects.alpha must be a boolean");
      }
    } else if (Object.hasOwn(slot, "expects")) {
      invalid(findings, `${path}.slot.expects`, "expects must be an object");
    }
    if (Object.hasOwn(slot, "frame")) validateFrame(slot.frame, findings, `${path}.slot.frame`);
    if (Object.hasOwn(slot, "notes")) {
      if (!Array.isArray(slot.notes) || !slot.notes.every(note => isRecord(note)
        && typeof note.id === "string" && ["plan", "user", "agent"].includes(note.by)
        && typeof note.text === "string")) {
        invalid(findings, `${path}.slot.notes`, "notes must be { id, by, text }[]");
      }
    }
    if (Object.hasOwn(slot, "depends")) {
      if (!Array.isArray(slot.depends)) invalid(findings, `${path}.slot.depends`, "depends must be an array");
      else {
        for (const [index, dependency] of slot.depends.entries()) {
          const dependencyPath = `${path}.slot.depends[${index}]`;
          if (!isRecord(dependency) || typeof dependency.slot !== "string") {
            invalid(findings, dependencyPath, "depends[] needs a slot id");
            continue;
          }
          if (dependency.slot === item.id) {
            addFinding(findings, {
              severity: "error", check: "v2.slot-self-dependency",
              message: lintText("lint-messages.slot.v1.selfDependency", { id: String(item.id) }),
              path: `${dependencyPath}.slot`,
            });
            continue;
          }
          if (!idToEntry.has(dependency.slot)) {
            addFinding(findings, {
              severity: "error", check: "v2.slot-dependency-ref",
              message: lintText("lint-messages.slot.v1.dependencyRef", { id: String(dependency.slot) }),
              path: `${dependencyPath}.slot`,
            });
          }
        }
      }
    }
    const expectsKind = slot.expects?.kind;
    if (expectsKind === "audio" && lane !== "audio") {
      addFinding(findings, {
        severity: "error", check: "v2.slot-lane",
        message: lintText("lint-messages.slot.v1.lane", { kind: "audio", lane: String(lane) }),
        path: `${path}.slot.expects.kind`,
      });
    } else if (expectsKind !== undefined && expectsKind !== "audio" && lane === "audio") {
      addFinding(findings, {
        severity: "error", check: "v2.slot-lane",
        message: lintText("lint-messages.slot.v1.lane", { kind: expectsKind, lane: String(lane) }),
        path: `${path}.slot.expects.kind`,
      });
    }
    const nameKind = NAME_KIND.exec(typeof item.name === "string" ? item.name : "")?.[1];
    if (expectsKind && nameKind && expectsKind !== nameKind) {
      addFinding(findings, {
        severity: "warning", check: "v2.slot-name-kind",
        message: lintText("lint-messages.slot.v1.nameKind", { name: String(item.name), nameKind, expectsKind }),
        path: `${path}.slot.expects.kind`,
      });
    }
  }

  // 書き出しの門はこの票では警告のみ（error 化とビデオコンテは別票）。
  const unfilled = entries.filter(entry => entry.item.source?.kind === "slot"
    && !(typeof entry.item.source?.standin === "string" && entry.item.source.standin.trim()));
  if (unfilled.length > 0) {
    addFinding(findings, {
      severity: "warning", check: "v2.slot-unfilled",
      message: lintText("lint-messages.slot.v1.unfilled", { n: unfilled.length, count: unfilled.length }),
      path: "edit.json#tracks",
    });
  }

  // 循環。depends は同じ edit 内の item id を指す。
  const state = new Map();
  const edges = new Map(entries.map(entry => [entry.item.id, Array.isArray(entry.item.slot?.depends)
    ? entry.item.slot.depends.filter(isRecord).map(dependency => dependency.slot).filter(id => typeof id === "string")
    : []]));
  const visit = (id, stack) => {
    if (state.get(id) === "done") return;
    if (state.get(id) === "visiting") {
      const entry = idToEntry.get(id);
      addFinding(findings, {
        severity: "error", check: "v2.slot-dependency-cycle",
        message: lintText("lint-messages.slot.v1.dependencyCycle", { cycle: [...stack, id].join(" -> ") }),
        path: entry ? `${entry.path}.slot.depends` : "edit.json#tracks",
      });
      return;
    }
    state.set(id, "visiting");
    for (const next of edges.get(id) ?? []) if (idToEntry.has(next)) visit(next, [...stack, id]);
    state.set(id, "done");
  };
  for (const id of edges.keys()) if (typeof id === "string") visit(id, []);
}
