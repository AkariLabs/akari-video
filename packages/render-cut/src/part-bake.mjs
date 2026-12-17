// 不適格（degraded）な HTML 部品だけを OSR でアルファ付き ProRes 4444 に焼き、
// 実行時 edit で `kind: "baked"` レイヤーへ差し替える（契約 §14）。
//
// ここは判断を持たない純関数と、焼き器（osr-export の bake モード）を順に呼ぶ段でできている。
// 対象の選別は gpu-export の eligibility 条件表をそのまま読み、条件名で「焼いてよいもの」を決める。
// 外部 URL 系だけは OSR でも取得できない（ネットワークを引かない方針）ため対象外にする。
import { createHash } from "node:crypto";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { exportWithOsr } from "../../osr-export/src/index.mjs";
import { messageOf } from "./errors.mjs";
import {
  bakeCacheKey,
  inspectBakeCacheDirectory,
  pruneBakeCache,
  readBakeCache,
  resolveBakeCacheMaxBytes,
  shortBakeCacheKey,
  writeBakeCache,
} from "./part-bake-cache.mjs";
import {
  BAKE_BLOCKING_CONDITIONS,
  BAKE_DISABLED_REASON,
  BAKE_OPT_IN_ENV,
  conditionNames,
  isPartBakeEnabled,
  reevaluateAfterBake,
  selectBakeCandidates,
} from "./part-bake-select.mjs";
import { sha256File } from "./render-support.mjs";

// 選別の正本は part-bake-select.mjs（osr-export を引かない）。既存の import 元のために
// 同じ名前で re-export する。
export {
  BAKE_BLOCKING_CONDITIONS,
  BAKE_DISABLED_REASON,
  BAKE_OPT_IN_ENV,
  conditionNames,
  isPartBakeEnabled,
  reevaluateAfterBake,
  selectBakeCandidates,
};

function visualItems(tracks) {
  const items = [];
  const visit = (item) => {
    if (!item || typeof item !== "object") return;
    items.push(item);
    for (const child of itemChildren(item) ?? []) visit(child);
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

// 保存先（MOV・派生 edit）の stem。読める形は safeStem のまま残し、正規化前の ID の
// 短い hash を足す。`panel` / `-panel`、`card 1` / `card-1`、半角 `ｶｰﾄﾞ` / `カード` の
// ように NFKC・空白の畳み込みで別 ID が同じ stem になっても、後から焼いた部品が先の
// MOV を上書きしない（合流前レビュー r6 の P1）。
export function bakeStem(value) {
  const id = String(value ?? "overlay");
  const digest = createHash("sha256").update(id).digest("hex").slice(0, 8);
  return `${safeStem(id)}-${digest}`;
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

// v2 のグループ子は `items`（旧形は `children`）。page-build-shared と同じ規則で辿る。
function itemChildren(item) {
  return Array.isArray(item?.children) ? item.children
    : Array.isArray(item?.items) ? item.items : null;
}

// 焼いた断片を「元 item のトラック位置・兄弟順」に差し込む（E5）。末尾のトラックへ
// push すると、全体 OSR の積み順（tracks の配列順 → 同一トラック内の兄弟順）と変わって
// 上の段の字幕・HTML・映像を焼いた断片が覆う。
// 差し替えるのはトラック直下の item だけ（N1）。グループ / 部品袋の子を `telop` に
// 置き換えると GPU の投影から消えるので、選別で除外済みの子には触らない。
function replaceTopLevelItemById(tracks, id, makeItem) {
  let replaced = false;
  const nextTracks = (Array.isArray(tracks) ? tracks : []).map((track) => {
    if (!Array.isArray(track?.items)) return track;
    let changed = false;
    const items = track.items.map((item) => {
      if (!replaced && String(item?.id) === String(id)) {
        replaced = true;
        changed = true;
        return makeItem(item);
      }
      return item;
    });
    return changed ? { ...track, items } : track;
  });
  return { tracks: nextTracks, replaced };
}

function uniqueItemId(edit, base) {
  const ids = new Set(visualItems(edit?.tracks).map((item) => String(item?.id ?? "")));
  if (!ids.has(base)) return base;
  for (let suffix = 2; ; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!ids.has(candidate)) return candidate;
  }
}

// 実行時 edit（v2）を作る。焼いた overlay のアイテムを、元のトラック・兄弟位置のまま
// baked アイテムへ置き換える。GPU 側は tracks の配列順で z を決めるので、位置を保てば
// 焼く前（全体 OSR の積み順）と一致する。
export function buildBakedRuntimeEdit({ edit, bakes = [] }) {
  if (edit?.version !== 2) throw new Error("part bake runtime edit requires a version 2 edit");
  let tracks = Array.isArray(edit.tracks) ? [...edit.tracks] : [];
  const layers = [];
  const sorted = [...bakes].sort((left, right) =>
    (left.overlay?.z ?? 0) - (right.overlay?.z ?? 0)
    || String(left.overlay?.id ?? "").localeCompare(String(right.overlay?.id ?? ""), "en"));
  for (const bake of sorted) {
    const itemId = uniqueItemId({ ...edit, tracks }, `bake-${safeStem(bake.overlay.id)}`);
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
    const replacement = {
      id: itemId,
      at: 0,
      duration: Math.max(1, Math.round(totalFrames)),
      source: { kind: "telop", preset: "part-bake", baked: bake.src },
      opacity: layer.opacity,
      blend: layer.blend,
    };
    const result = replaceTopLevelItemById(tracks, bake.overlay.id, () => replacement);
    tracks = result.tracks;
    if (!result.replaced) {
      // グループ / 部品袋の子は選別で除外済み。焼きの対象になっていたとしても置き換えず、
      // layer も足さない（元の子は全体 OSR 側で描かれる）。
      if (findEditItemById({ ...edit, tracks }, bake.overlay.id)) continue;
      // 選別済みの item が edit に無いのは異常。焼いた絵を落とさないよう最後の visual
      // トラックの末尾へ足し、順序の保証は receipt の警告側に委ねる。
      const index = tracks.findLastIndex((track) => track?.lane === "visual");
      if (index === -1) tracks = [...tracks, { id: uniqueTrackId(tracks, itemId), lane: "visual", items: [replacement] }];
      else tracks = tracks.with(index, { ...tracks[index], items: [...(tracks[index].items ?? []), replacement] });
    }
    layers.push(layer);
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
  // 容量上限（バイト）。未指定なら env AKARI_BAKE_CACHE_MAX_BYTES → 既定 2 GiB。
  bakeCacheMaxBytes = undefined,
  env = process.env,
  resolveLauncher,
  launcher = null,
  bakeRunner = exportWithOsr,
  onProgress = null,
  capabilities = undefined,
} = {}) {
  const selection = selectBakeCandidates({ eligibility, overlays, edit: parsedEdit, env });
  // 早期 return も `bakes: []` を返す。呼び出し側（render-cut.mjs）は bake 段のあと
  // `bakeResult.bakes.length` を無条件に読むので、欠けると TypeError になり、警告が
  // 「Cannot read properties of undefined」に化ける。
  if (force || !["gpu", "auto"].includes(engineRequested)) {
    return { attempted: false, candidates: selection.candidates.length, reason: "bake skipped", failures: [], bakes: [], eligibility };
  }
  if (selection.candidates.length === 0) {
    return { attempted: false, candidates: 0, reason: selection.reason ?? "no bakeable degraded overlays", failures: [], bakes: [], eligibility };
  }
  if (parsedEdit?.version !== 2) {
    return { attempted: true, candidates: selection.candidates.length, reason: "part bake requires a version 2 edit", failures: [], bakes: [], eligibility };
  }
  let resolvedLauncher = launcher;
  try {
    if (!resolvedLauncher) resolvedLauncher = await resolveLauncher({ env });
  } catch (error) {
    return { attempted: true, candidates: selection.candidates.length, reason: `OSR launcher could not be resolved: ${messageOf(error)}`, failures: [], bakes: [], eligibility };
  }
  if (!resolvedLauncher || resolvedLauncher.tier === 3) {
    return {
      attempted: true,
      candidates: selection.candidates.length,
      reason: `OSR launcher unavailable: ${resolvedLauncher?.reason ?? "Electron unavailable"}`,
      failures: [],
      bakes: [],
      eligibility,
    };
  }
  const bakeDirectory = join(temporaryDirectory, "bake");
  await mkdir(bakeDirectory, { recursive: true });
  const width = Number(parsedEdit.output?.width ?? eligibilityEdit?.output?.width);
  const height = Number(parsedEdit.output?.height ?? eligibilityEdit?.output?.height);
  const cacheMode = bakeCache === "off" ? "off" : "on";
  const cacheWarnings = [];
  let cacheUsable = cacheMode === "on";
  if (cacheUsable) {
    // 祖先を含めて実体を検査し、project の外を指すシンボリックリンクなら読み書き・整理をしない（B1）。
    const inspection = await inspectBakeCacheDirectory(projectRoot);
    if (inspection.safe !== true) {
      cacheUsable = false;
      cacheWarnings.push(`bake cache disabled: ${inspection.reason}`);
    }
  }
  const bakes = [];
  const failures = [];
  // 今回書いた / 今回ヒットした key。上限の間引きで消さない（契約 §14.6）。
  const usedCacheKeys = new Set();
  for (const { entry, overlay } of selection.candidates) {
    const durationFrames = framesForWindow(overlay.duration, fps);
    const startFrames = Math.max(0, Math.round(Number(overlay.start ?? 0) * fps));
    const totalFrames = startFrames + durationFrames;
    const derived = buildBakeDerivedEdit({ edit: normalizedEdit, overlay, fps, frames: durationFrames, startFrames });
    const stem = bakeStem(overlay.id);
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
        if (cacheUsable) {
          cacheHit = await readBakeCache({ projectRoot, key: cacheKey, totalFrames });
        }
      }
    } catch {
      cacheKey = null;
      cacheHit = null;
    }
    if (cacheHit !== null) {
      if (cacheUsable && cacheKey !== null) usedCacheKeys.add(cacheKey);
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
      if (cacheUsable && cacheKey !== null) {
        usedCacheKeys.add(cacheKey);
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
        cache: cacheUsable ? "miss" : "off",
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
  // bake 段の最後（全部品の write / hit が済んだ後）に 1 回だけ間引く。off では読まない・
  // 消さない。失敗しても焼きは成立させる（警告だけ残す）。
  let bakeCacheResult = null;
  if (cacheUsable) {
    const maxBytes = resolveBakeCacheMaxBytes({ option: bakeCacheMaxBytes, env });
    try {
      const pruned = await pruneBakeCache({
        projectRoot,
        maxBytes,
        keep: usedCacheKeys,
        onWarning: (warning) => cacheWarnings.push(warning),
      });
      if (pruned.warning) cacheWarnings.push(pruned.warning);
      bakeCacheResult = { maxBytes, before: pruned.before, after: pruned.after, removed: pruned.removed.length };
    } catch (error) {
      cacheWarnings.push(`bake cache prune failed: ${messageOf(error)}`);
    }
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
    // 能力キャッシュで許可される overlay を誤って degraded に戻さない（E9）。
    ...(capabilities !== undefined ? { capabilities } : {}),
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
      bakeCache: bakeCacheResult,
      cacheWarnings,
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
    bakeCache: bakeCacheResult,
    cacheWarnings,
  };
}
