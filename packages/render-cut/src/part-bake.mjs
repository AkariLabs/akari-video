// 不適格（degraded）な HTML 部品だけを OSR でアルファ付き ProRes 4444 に焼き、
// 実行時 edit で `kind: "baked"` レイヤーへ差し替える（契約 §14）。
//
// ここは判断を持たない純関数と、焼き器（osr-export の bake モード）を順に呼ぶ段でできている。
// 対象の選別は gpu-export の eligibility 条件表をそのまま読み、条件名で「焼いてよいもの」を決める。
// 外部 URL 系だけは OSR でも取得できない（ネットワークを引かない方針）ため対象外にする。
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { evaluateGpuEligibility } from "../../gpu-export/src/eligibility.mjs";
import { exportWithOsr } from "../../osr-export/src/index.mjs";
import { messageOf } from "./errors.mjs";
import {
  bakeCacheKey,
  readBakeCache,
  shortBakeCacheKey,
  writeBakeCache,
} from "./part-bake-cache.mjs";
import { sha256File } from "./render-support.mjs";

// この 4 条件を持つ degraded 断片は焼かない（全体 OSR のまま）。
export const BAKE_BLOCKING_CONDITIONS = Object.freeze([
  "absolute-external-url",
  "font-face-external-resource",
  "image-external-resource",
  "background-image-external-resource",
]);

const BAKE_BLOCKING_SET = new Set(BAKE_BLOCKING_CONDITIONS);

function conditionNames(entry) {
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

function visualItems(tracks) {
  const items = [];
  const visit = (item) => {
    if (!item || typeof item !== "object") return;
    items.push(item);
    for (const child of item.children ?? []) visit(child);
  };
  for (const track of Array.isArray(tracks) ? tracks : []) {
    for (const item of Array.isArray(track?.items) ? track.items : []) visit(item);
  }
  return items;
}

export function findEditItemById(edit, id) {
  return visualItems(edit?.tracks).find((item) => String(item?.id) === String(id)) ?? null;
}

function uniqueTrackId(tracks, base) {
  const ids = new Set((Array.isArray(tracks) ? tracks : []).map((track) => String(track?.id ?? "")));
  if (!ids.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!ids.has(candidate)) return candidate;
  }
}

function safeStem(value) {
  const text = String(value ?? "overlay").normalize("NFKC")
    .replace(/[^\p{Letter}\p{Number}._-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return text || "overlay";
}

export function buildBakeDerivedEdit({ edit, overlay, fps, frames, startFrames = 0 }) {
  if (edit?.version !== 2) throw new Error("part bake requires a version 2 edit");
  const item = findEditItemById(edit, overlay?.id);
  if (!item) throw new Error(`part bake item ${overlay?.id ?? "unknown"} was not found in edit.json`);
  const durationFrames = Math.max(1, Math.trunc(frames));
  // 焼く絵には transform / vars / keyframes / motion を含める（overlay の見た目そのもの）。
  // opacity / blend はレイヤー合成側で当てるので、ここでは外して 1 / normal で焼く。
  // 派生 edit はタイムラインの 0 から焼くが、部品は元の開始位置に置いたままにする。
  // `<video>` や自走時計は composition 秒を絶対時刻として読むので、0 に詰めると
  // 元の OSR と時間がずれる（実測: video-part が 1 秒ずれ、矩形 MAD 10）。
  const bakedItem = {
    ...structuredClone(item),
    at: Math.max(0, Math.round(startFrames)),
    duration: durationFrames,
    hidden: false,
  };
  delete bakedItem.opacity;
  delete bakedItem.blend;
  const output = { ...(edit.output ?? {}), fps };
  delete output.background;
  delete output.look;
  return {
    version: 2,
    output,
    sources: [],
    tracks: [{
      id: uniqueTrackId(edit.tracks, `bake-${safeStem(overlay.id)}`),
      lane: "visual",
      items: [bakedItem],
    }],
  };
}

function removeItemById(tracks, id) {
  const remove = (items) => items.flatMap((item) => {
    if (String(item?.id) === String(id)) return [];
    const children = Array.isArray(item?.children) ? remove(item.children) : undefined;
    return [children === undefined ? item : { ...item, children }];
  });
  return (Array.isArray(tracks) ? tracks : []).map((track) =>
    Array.isArray(track?.items) ? { ...track, items: remove(track.items) } : track);
}

// 実行時 edit（v2）を作る。焼いた overlay のアイテムを外し、末尾に baked レイヤーの
// visual トラックを z の昇順で足す（OSR では overlay は常に engine の上なので、
// 既存 layer より後ろに置けば重なり順が一致する）。
export function buildBakedRuntimeEdit({ edit, bakes = [] }) {
  if (edit?.version !== 2) throw new Error("part bake runtime edit requires a version 2 edit");
  let tracks = Array.isArray(edit.tracks) ? [...edit.tracks] : [];
  const layers = [];
  const sorted = [...bakes].sort((left, right) =>
    (left.overlay?.z ?? 0) - (right.overlay?.z ?? 0)
    || String(left.overlay?.id ?? "").localeCompare(String(right.overlay?.id ?? ""), "en"));
  for (const bake of sorted) {
    tracks = removeItemById(tracks, bake.overlay.id);
  }
  for (const bake of sorted) {
    const itemId = `bake-${safeStem(bake.overlay.id)}`;
    // 焼いた mov はタイムライン 0 から（元の開始まで透明）なので、レイヤーも 0 から敷く。
    // 見える区間は mov の中の元の窓だけ（それ以外はアルファ 0）。
    const totalFrames = Number.isFinite(bake.totalFrames)
      ? bake.totalFrames : bake.startFrames + bake.durationFrames;
    const layer = {
      id: itemId,
      kind: "baked",
      src: bake.src,
      t: 0,
      duration: totalFrames / bake.fps,
      z: Number.isFinite(bake.overlay.z) ? bake.overlay.z : 0,
      opacity: Number.isFinite(bake.overlay.opacity) ? bake.overlay.opacity : 1,
      blend: typeof bake.overlay.blend === "string" && bake.overlay.blend !== "" ? bake.overlay.blend : "normal",
    };
    layers.push(layer);
    tracks.push({
      id: uniqueTrackId(tracks, itemId),
      lane: "visual",
      items: [{
        id: itemId,
        at: 0,
        duration: Math.max(1, Math.round(totalFrames)),
        source: { kind: "telop", preset: "part-bake", baked: bake.src },
        opacity: layer.opacity,
        blend: layer.blend,
      }],
    });
  }
  return { edit: { ...edit, tracks }, layers };
}

export function framesForWindow(seconds, fps) {
  return Math.max(1, Math.ceil(Number(seconds) * Number(fps) - 1e-6));
}

// 宣言済み overlay の断片パス（inline HTML は htmlPath、file 断片は html）。
// キャッシュキーの参照解決にだけ使う。宣言が無い・パスが無いときは null（fail-safe でミス）。
export function declaredFragmentPath(edit, overlayId) {
  const declared = (edit?.overlays ?? []).find((overlay) => String(overlay?.id) === String(overlayId));
  const html = declared?.html;
  if (typeof html !== "string") return null;
  if (html.trimStart().startsWith("<")) {
    return typeof declared?.htmlPath === "string" && declared.htmlPath !== "" ? declared.htmlPath : null;
  }
  return html === "" ? null : html;
}

// 焼いた overlay を除いた edit で eligibility を引き直す。GPU 子プロセスが読む実行時 edit と
// 同じ入力（残りの overlay + 字幕）で判定する。
export function reevaluateAfterBake({ edit, captions, defaultTextStyle, emphasisWords, bakedIds, forceDegraded }) {
  const removed = new Set([...bakedIds].map(String));
  const overlays = (edit?.overlays ?? []).filter((overlay) => !removed.has(String(overlay?.id)));
  return evaluateGpuEligibility({
    edit: { ...edit, overlays },
    captions,
    defaultTextStyle: defaultTextStyle ?? null,
    emphasisWords: emphasisWords ?? [],
    forceDegraded: forceDegraded === true,
  });
}

// 焼き器を順に 1 本ずつ起こし、成功したら実行時 edit を書く。失敗は例外にせず返す
// （呼び出し側は全体 OSR に落として理由を receipt と警告に残す）。
export async function preparePartBake({
  engineRequested,
  force = false,
  eligibility,
  eligibilityEdit,
  overlays,
  captions,
  defaultTextStyle = null,
  emphasisWords = [],
  parsedEdit,
  normalizedEdit,
  baseRuntimeEdit = null,
  projectRoot,
  temporaryDirectory,
  fps,
  bakeCache = "on",
  env = process.env,
  resolveLauncher,
  launcher = null,
  bakeRunner = exportWithOsr,
  onProgress = null,
} = {}) {
  const selection = selectBakeCandidates({ eligibility, overlays });
  if (force || !["gpu", "auto"].includes(engineRequested)) {
    return { attempted: false, candidates: selection.candidates.length, reason: "bake skipped", eligibility };
  }
  if (selection.candidates.length === 0) {
    return { attempted: false, candidates: 0, reason: selection.reason ?? "no bakeable degraded overlays", eligibility };
  }
  if (parsedEdit?.version !== 2) {
    return { attempted: true, candidates: selection.candidates.length, reason: "part bake requires a version 2 edit", eligibility };
  }
  let resolvedLauncher = launcher;
  try {
    if (!resolvedLauncher) resolvedLauncher = await resolveLauncher({ env });
  } catch (error) {
    return { attempted: true, candidates: selection.candidates.length, reason: `OSR launcher could not be resolved: ${messageOf(error)}`, eligibility };
  }
  if (!resolvedLauncher || resolvedLauncher.tier === 3) {
    return {
      attempted: true,
      candidates: selection.candidates.length,
      reason: `OSR launcher unavailable: ${resolvedLauncher?.reason ?? "Electron unavailable"}`,
      eligibility,
    };
  }
  const bakeDirectory = join(temporaryDirectory, "bake");
  await mkdir(bakeDirectory, { recursive: true });
  const width = Number(parsedEdit.output?.width ?? eligibilityEdit?.output?.width);
  const height = Number(parsedEdit.output?.height ?? eligibilityEdit?.output?.height);
  const cacheMode = bakeCache === "off" ? "off" : "on";
  const bakes = [];
  const failures = [];
  for (const { entry, overlay } of selection.candidates) {
    const durationFrames = framesForWindow(overlay.duration, fps);
    const startFrames = Math.max(0, Math.round(Number(overlay.start ?? 0) * fps));
    const totalFrames = startFrames + durationFrames;
    const derived = buildBakeDerivedEdit({ edit: normalizedEdit, overlay, fps, frames: durationFrames, startFrames });
    const stem = safeStem(overlay.id);
    const derivedPath = join(bakeDirectory, `bake-${stem}-edit.json`);
    const movPath = join(bakeDirectory, `${stem}.mov`);
    // 焼く前に入力の hash でキーを作り、キャッシュを引く。参照を 1 つでも解決できなければ
    // キー無し（= ミス扱い・保存しない）。--bake-cache off はキーだけ作って読み書きしない。
    const cacheStarted = performance.now();
    let cacheKey = null;
    let cacheHit = null;
    let electronVersion = "unknown";
    try {
      const cacheKeyResult = await bakeCacheKey({
        projectRoot,
        overlayId: overlay.id,
        html: typeof overlay.html === "string" ? overlay.html : "",
        htmlPath: declaredFragmentPath(normalizedEdit, overlay.id),
        derived,
        electronExecutable: resolvedLauncher?.executable,
        totalFrames,
        startFrames,
        durationFrames,
        fps,
        width,
        height,
      });
      if (cacheKeyResult !== null) {
        cacheKey = cacheKeyResult.key;
        electronVersion = cacheKeyResult.electronVersion;
        if (cacheMode === "on") {
          cacheHit = await readBakeCache({ projectRoot, key: cacheKey, totalFrames });
        }
      }
    } catch {
      cacheKey = null;
      cacheHit = null;
    }
    if (cacheHit !== null) {
      // ヒットの ms は「引いて検証した時間」。焼き時間ではない。
      const ms = Math.max(0, Math.round(performance.now() - cacheStarted));
      bakes.push({
        overlay,
        overlayId: String(overlay.id),
        reason: entry.reason,
        conditions: conditionNames(entry),
        src: cacheHit.relativeMov,
        sha256: cacheHit.sha256,
        bytes: cacheHit.bytes,
        // 契約の receipt は「断片の窓」のコマ数。mov は totalFrames（開始前の透明区間を含む）。
        frames: durationFrames,
        ms,
        osrLauncherTier: Number(resolvedLauncher.tier ?? null),
        fps,
        startFrames,
        durationFrames,
        totalFrames,
        cache: "hit",
        cacheKey: shortBakeCacheKey(cacheKey),
      });
      onProgress?.({ phase: "cache-hit", overlayId: overlay.id, ms });
      continue;
    }
    await writeFile(derivedPath, `${JSON.stringify(derived)}\n`, "utf8");
    const started = performance.now();
    try {
      onProgress?.({ phase: "start", overlayId: overlay.id });
      const result = await bakeRunner({
        projectRoot,
        editPath: derivedPath,
        out: movPath,
        fps,
        width,
        height,
        outputWidth: width,
        outputHeight: height,
        duration: totalFrames / fps,
        frames: totalFrames,
        codec: "prores4444",
        bake: { overlayId: overlay.id, alpha: true },
        // 焼きのコマの新鮮さは OSR の stamp 検証に任せる（透明ページの stamp 行は encode 前に落ちる）。
        verify: "stamp",
        env,
        launcher: resolvedLauncher,
      });
      const ms = Math.max(0, Math.round(performance.now() - started));
      const sha256 = await sha256File(movPath);
      const bytes = (await stat(movPath)).size;
      if (cacheMode === "on" && cacheKey !== null) {
        // 保存の失敗は焼き自体を失敗にしない（次回ミスになるだけ）。
        try {
          await writeBakeCache({
            projectRoot,
            key: cacheKey,
            overlayId: overlay.id,
            sourcePath: movPath,
            frames: totalFrames,
            electron: electronVersion,
          });
        } catch {}
      }
      bakes.push({
        overlay,
        overlayId: String(overlay.id),
        reason: entry.reason,
        conditions: conditionNames(entry),
        src: relative(projectRoot, movPath).replaceAll("\\", "/"),
        sha256,
        bytes,
        // 契約の receipt は「断片の窓」のコマ数。実際に焼いたコマ数は totalFrames（開始前の透明区間を含む）。
        frames: durationFrames,
        ms,
        osrLauncherTier: Number(result?.receipt?.provenance?.launcher_tier ?? resolvedLauncher.tier ?? null),
        fps,
        startFrames,
        durationFrames,
        totalFrames,
        cache: cacheMode === "off" ? "off" : "miss",
        cacheKey: shortBakeCacheKey(cacheKey),
      });
      onProgress?.({ phase: "end", overlayId: overlay.id, ms });
    } catch (error) {
      failures.push({ overlayId: String(overlay.id), reason: messageOf(error) });
      break;
    }
  }
  if (failures.length > 0) {
    return {
      attempted: true,
      candidates: selection.candidates.length,
      reason: `part bake failed for ${failures[0].overlayId}: ${failures[0].reason}`,
      failures,
      bakes: [],
      eligibility,
    };
  }
  const runtime = buildBakedRuntimeEdit({
    edit: baseRuntimeEdit ?? normalizedEdit,
    bakes,
  });
  const runtimeEditPath = join(temporaryDirectory, "part-bake-edit.json");
  await writeFile(runtimeEditPath, `${JSON.stringify(runtime.edit)}\n`, "utf8");
  const after = reevaluateAfterBake({
    edit: eligibilityEdit,
    captions,
    defaultTextStyle,
    emphasisWords,
    bakedIds: bakes.map((bake) => bake.overlayId),
  });
  if (after.eligible !== true) {
    return {
      attempted: true,
      candidates: selection.candidates.length,
      reason: "baked overlays did not restore GPU eligibility",
      failures,
      bakes: [],
      eligibility: after,
      before: eligibility,
    };
  }
  return {
    attempted: true,
    candidates: selection.candidates.length,
    reason: null,
    failures,
    bakes,
    layers: runtime.layers,
    runtimeEditPath,
    eligibility: after,
    before: eligibility,
  };
}
