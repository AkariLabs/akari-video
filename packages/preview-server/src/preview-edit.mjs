import { readRenderEdit } from '../../render-cut/src/internal-render.mjs';
import { applyColorIntakeToEdit } from '../../media-bin/src/color-intake.mjs';
import { describeFragmentAssetHint, extractFragmentAssetReferences, extractAbsoluteFragmentAssetReferences, rewriteFragmentAssetUrls } from '../../render-cut/src/fragment-assets.mjs';
import { createDeclaredMediaResolver, resolveDeclaredProjectInput } from '../../render-cut/src/render-inputs.mjs';
import { PREVIEW_AUDIO_SUMMARY_DERIVED_FIELDS } from './preview-audio-summary.mjs';
import { projectedFragmentHash } from './fragment-write.mjs';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { migrateEditToV2 } = require('../../edit-store/lib/migrate/index.js');
const PRESET_LUT_DIRECTORY = fileURLToPath(new URL('../../../presets/luts/', import.meta.url));
const LUT_PRESET_ID = /^[A-Za-z0-9_-]+$/;
const CSS_COLOR_KEYWORDS = new Set([
  'black', 'white', 'red', 'green', 'blue', 'yellow', 'cyan', 'magenta',
  'gray', 'grey', 'orange', 'purple', 'pink', 'brown',
]);

function containsPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function resolveVideoFxLut(projectRoot, lutRef) {
  let candidate;
  if (!lutRef.includes('/') && !lutRef.includes('\\')) {
    if (!LUT_PRESET_ID.test(lutRef)) throw new Error('Invalid LUT preset id');
    candidate = path.resolve(PRESET_LUT_DIRECTORY, lutRef, `${lutRef}.cube`);
  } else {
    const realProjectRoot = fs.realpathSync(projectRoot);
    candidate = fs.realpathSync(path.resolve(realProjectRoot, lutRef));
    if (!containsPath(realProjectRoot, candidate)) throw new Error('LUT path escapes the project root');
  }
  const actual = fs.realpathSync(candidate);
  const stat = fs.statSync(actual);
  if (!stat.isFile() || path.extname(actual).toLowerCase() !== '.cube') {
    throw new Error('LUT is not a .cube file');
  }
  return fs.readFileSync(actual, 'utf8');
}

function isColorLike(value) {
  return typeof value === 'string'
    && (value.startsWith('#') || /^0x/iu.test(value) || CSS_COLOR_KEYWORDS.has(value.toLowerCase()));
}

function projectRelativeUrl(projectRoot, declaredPath) {
  if (typeof declaredPath !== 'string' || !declaredPath) throw new Error('Invalid chroma background path');
  const realProjectRoot = fs.realpathSync(projectRoot);
  const actual = fs.realpathSync(path.resolve(realProjectRoot, declaredPath));
  if (!containsPath(realProjectRoot, actual) || !fs.statSync(actual).isFile()) {
    throw new Error('Chroma background escapes the project root or is not a file');
  }
  const relative = path.relative(realProjectRoot, actual).split(path.sep).map(encodeURIComponent).join('/');
  return `/${relative}`;
}

function projectSourceChromaKey(raw, projectRoot) {
  const declaredBackground = raw.background ?? '0x000000';
  const background = isColorLike(declaredBackground)
    ? { type: 'color', color: declaredBackground }
    : { type: 'image', url: projectRelativeUrl(projectRoot, declaredBackground) };
  return {
    color: raw.color,
    similarity: raw.similarity,
    blend: raw.blend,
    mode: 'source',
    background,
  };
}

/**
 * プレビューの frame-engine へ渡す edit に、取り込み時の色の揃え方（media-bin `color-intake`）を
 * 適用する。`sources[].path` は派生物（タグ付きサイドカー / H.264 proxy）へ差し替わるが、
 * 保存済みの edit.json と元ファイルは変えない。失敗時は元のパスを残し warning を返す。
 */
export async function applyPreviewColorIntake(edit, { projectRoot, ffmpeg, ffprobe, env } = {}) {
  try {
    return await applyColorIntakeToEdit(edit, {
      projectRoot,
      // 実体の解決は書き出し（render-cut）と同じ関数・同じ順。ライブラリ参照は project の外の
      // 実体を読み、派生物は project の `.akari/cache/media/` に置く（ライブラリ root に書かない）。
      resolveInput: createDeclaredMediaResolver(projectRoot, { env: env ?? process.env }),
      // 元の `sources[].path` は変えず、`proxy` に派生物を入れる（timeline の clips[].src は
      // 原本 path のままなので、path を変えると frame-engine が原本へ戻してしまう）。
      target: "proxy",
      // HEVC / 10bit H.264 / VP9 / AV1 は分岐点どおり元素材のまま frame-engine の codec プローブへ
      // 任せる（復号できないときは frame-engine / preview-server の既存 proxy 経路が拾う）。
      // ProRes / DNxHR など分岐点で既に proxy 経路だった形式は従来どおり color-intake が作る。
      proxyPolicy: "probe-aware",
      ...(ffmpeg ? { ffmpeg } : {}),
      ...(ffprobe ? { ffprobe } : {}),
    });
  } catch (error) {
    // ffmpeg / ffprobe が無い環境では color-intake が確保時に例外を投げる。プレビューは
    // 元のパスのまま再生を続け、理由を warning に残す（既存の「失敗しても元のパスで続ける」契約）。
    const reason = error instanceof Error ? error.message : String(error);
    return {
      edit: structuredClone(edit),
      results: [],
      warnings: [`色の取り込みを適用できないため元の素材を使います: ${reason.split(/\r?\n/u)[0]}`],
    };
  }
}

/** renderer と同じ front door で v2 を読み、WebUI が消費する互換ビューへ射影する。 */
export function projectPreviewEdit(source, temporaryDirectory, projectRoot = path.resolve(temporaryDirectory, '..', '..'), captions, { includeFragmentHashes = false } = {}) {
  const { edit, internal } = readRenderEdit(source, temporaryDirectory, { projectRoot, captions });
  const withoutDisplayGain = value => {
    if (!value || typeof value !== 'object') return value;
    const { gainDb: _displayOnly, ...rest } = value;
    return rest;
  };
  const narration = (edit.audio?.narration ?? []).map(value => {
    const { track: _displayOnlyTrack, ...rest } = withoutDisplayGain(value);
    return rest;
  });
  const bgm = edit.audio?.bgm
    ? (() => {
        const { track: _displayOnlyTrack, ...rest } = withoutDisplayGain(edit.audio.bgm);
        return rest;
      })()
    : undefined;
  const indicators = [];
  if (edit.audio?.master) indicators.push('音声マスター処理');

  let look;
  const rawLook = edit.output?.look;
  if (rawLook && typeof rawLook === 'object' && typeof rawLook.lut === 'string') {
    try {
      look = {
        cubeText: resolveVideoFxLut(projectRoot, rawLook.lut),
        intensity: Number.isFinite(rawLook.intensity)
          ? Math.min(1, Math.max(0, rawLook.intensity)) : 1,
      };
    } catch {
      indicators.push('LUT');
      console.warn('[preview] LUT could not be resolved; continuing without the video FX rail');
    }
  }

  const sourceVideoFx = {};
  for (const declared of edit.sources ?? []) {
    if (!declared?.id || !declared.chroma_key) continue;
    try {
      sourceVideoFx[declared.id] = projectSourceChromaKey(declared.chroma_key, projectRoot);
    } catch {
      indicators.push('クロマキー');
      console.warn('[preview] chroma background could not be resolved; continuing without the video FX rail');
    }
  }
  const hasLayerChroma = (edit.layers ?? []).some(layer => layer?.chroma_key);
  const projectedLayers = (edit.layers ?? []).map(layer => {
    if (layer?.kind !== 'filter' || layer?.filter?.type !== 'lut') return layer;
    const id = layer.filter.id;
    try {
      return { ...layer, filter: { ...layer.filter, cubeText: resolveVideoFxLut(projectRoot, id) } };
    } catch (error) {
      throw new Error(`filter layer LUT ${id} could not be resolved: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  const adjustLutCubeTexts = {};
  const adjustItems = [
    ...(edit.cuts ?? []).map((item, index) => ({ item, id: String(item?.id ?? `cut-${index}`) })),
    ...(edit.layers ?? []).map((item, index) => ({ item, id: String(item?.id ?? `layer-${index}`) })),
  ];
  for (const { item, id } of adjustItems) {
    const ref = item?.adjust?.sections?.lut === false ? null : item?.adjust?.lut?.lut;
    if (typeof ref !== 'string' || ref === '') continue;
    try {
      adjustLutCubeTexts[id] = resolveVideoFxLut(projectRoot, ref);
    } catch {
      indicators.push('LUT');
      console.warn(`[preview] item adjust LUT could not be resolved for ${id}; continuing without that LUT`);
    }
  }
  const hasVideoFx = Boolean(look || Object.keys(sourceVideoFx).length > 0 || hasLayerChroma);
  const fragmentWarnings = [];
  const overlays = (edit.overlays ?? []).map(overlay => {
    const projected = { ...overlay, ...(overlay.vars?.role === 'background' ? { role: 'background' } : {}) };
    const htmlPath = overlay.htmlPath ?? (overlay.html?.trimStart().startsWith('<') ? undefined : overlay.html);
    if (!htmlPath || htmlPath.trimStart().startsWith('<')) return projected;
    projected.htmlPath = htmlPath;
    // Ordinary fragments retain their file reference after the renderer's bag projection.
    if (!projected.html.trimStart().startsWith('<')) {
      try {
        projected.html = fs.readFileSync(resolveDeclaredProjectInput(projectRoot, htmlPath, `overlay:${overlay.id}`), 'utf8');
      } catch {
        fragmentWarnings.push(`overlay:${overlay.id} fragment ${htmlPath} が見つからない`);
        return projected;
      }
    }
    for (const reference of extractFragmentAssetReferences(projected.html, htmlPath, overlay.id)) {
      try {
        resolveDeclaredProjectInput(projectRoot, reference.path, `overlay:${overlay.id}:fragment-asset`);
      } catch (error) {
        const context = `overlay:${overlay.id} fragment ${htmlPath} の参照 "${reference.raw}"`;
        fragmentWarnings.push(error.message.endsWith('escapes the project root')
          ? `${context}: escapes the project root`
          : `${context} が見つからない。${describeFragmentAssetHint({ projectRoot, htmlPath, ...reference })}`);
      }
    }
    for (const reference of extractAbsoluteFragmentAssetReferences(projected.html, htmlPath)) {
      fragmentWarnings.push(`overlay:${overlay.id} fragment ${htmlPath} の参照 "${reference.raw}": 断片からの相対パスで書く`);
    }
    projected.html = rewriteFragmentAssetUrls(projected.html, { htmlPath, urlPrefix: '/' });
    return projected;
  });
  const fragmentHashes = includeFragmentHashes ? previewFragmentHashes(projectRoot, internal, overlays) : {};

  return {
    ...edit,
    layers: projectedLayers,
    overlays,
    ...(Object.keys(fragmentHashes).length ? { fragmentHashes } : {}),
    ...(fragmentWarnings.length ? { frameEngine: { intake: {}, skipped: [], warnings: fragmentWarnings } } : {}),
    audio: {
      ...edit.audio,
      sfx: (edit.audio?.sfx ?? []).map(withoutDisplayGain),
      narration,
      ...(bgm !== undefined ? { bgm } : {}),
    },
    indicators: [...new Set(indicators)],
    ...(Object.keys(adjustLutCubeTexts).length > 0 ? { adjustLutCubeTexts } : {}),
    ...(hasVideoFx ? {
      videoFx: {
        ...(look ? { look } : {}),
        sources: sourceVideoFx,
      },
    } : {}),
  };
}

function previewFragmentHashes(projectRoot, internal, overlays) {
  // The compatibility view omits source.elements, even when they changed the projected HTML.
  const elementsById = new Map();
  const visit = item => {
    if (item.source.kind === 'html' && item.source.elements) {
      elementsById.set(String(item.id), item.source.elements);
    }
    for (const child of item.children ?? []) visit(child);
  };
  for (const track of internal.tracks) for (const item of track.items) visit(item);
  return Object.fromEntries(overlays.flatMap(overlay => {
    const id = String(overlay.id);
    const hash = projectedFragmentHash(projectRoot, overlay, elementsById.get(id));
    return hash ? [[id, hash]] : [];
  }));
}

/** /api/summary・/api/timeline 共通の fail-loud 応答。 */
export function previewReadError(error) {
  const message = error instanceof Error ? error.message : String(error);
  const status = error && typeof error === 'object' && error.code === 'ENOENT' ? 404 : 422;
  return { status, body: { error: message } };
}

// 凍結変換器の v1 受け入れ条件を満たすための詰め物（差分計算専用・正本には書かれない）。
// legacy 射影は v2 の音声レーン item からも v1 audio.* を組むが、凍結変換器は
// 「BGM に t / duration は無い」「narration には provenance がある」という v1 の形しか受けない。
// そのため v2 として正当なプロジェクトが書き戻しの入口で弾かれ、ブラウザプレビューからの
// 編集が全て失敗していた（BGM を音声レーンに置いた実機プロジェクトで再現。t / duration の
// 射影は 01f762d4 で追加）。applyPreviewProjection はこの変換結果を before / after の
// 差分計算にだけ使うので、両側へ同じ補正を当てれば正本にも差分にも現れない。
export const MIGRATION_PROVENANCE_FILL = { provider: 'unknown' };

function audioForFrozenMigration(audio) {
  if (!audio || typeof audio !== 'object') return audio;
  const withoutSummaryFields = value => {
    if (!value || typeof value !== 'object') return value;
    const next = { ...value };
    for (const field of PREVIEW_AUDIO_SUMMARY_DERIVED_FIELDS) delete next[field];
    return next;
  };
  const next = { ...audio };
  if (next.bgm && typeof next.bgm === 'object') {
    // t / duration は音声レーン BGM の終端をプレビュー・書き出しへ渡す表示用の射影。
    // 正本の at / duration が持つ値なので、v1 へ戻すときは落とす。
    const { t: _displayOnlyT, duration: _displayOnlyDuration, ...bgm } = next.bgm;
    next.bgm = withoutSummaryFields(bgm);
  }
  if (Array.isArray(next.narration)) {
    next.narration = next.narration.map(value => {
      const clean = withoutSummaryFields(value);
      return clean && typeof clean === 'object'
        && (!clean.provenance || typeof clean.provenance !== 'object')
        ? { ...clean, provenance: { ...MIGRATION_PROVENANCE_FILL } }
        : clean;
    });
  }
  next.sfx = (next.sfx ?? []).map(value => {
    const { duration: _displayOnlyDuration, ...rest } = value;
    return withoutSummaryFields(rest);
  });
  if (Array.isArray(next.speech)) next.speech = next.speech.map(withoutSummaryFields);
  return next;
}

// summary は renderer 互換の v1 shape なので、そこから発生した WebUI の編集だけは凍結変換器で
// v2 に戻す。任意の legacy PUT は受けず、サーバ側は専用ヘッダがある要求にだけこの経路を開く。
export function migratePreviewCompatibility(source) {
  const parsed = typeof source === 'string' ? JSON.parse(source) : source;
  const audio = audioForFrozenMigration(parsed?.audio);
  const compatible = {
    version: 1,
    output: parsed?.output,
    sources: parsed?.sources,
    cuts: parsed?.cuts,
    overlays: (parsed?.overlays ?? []).map(overlay => {
      const {
        role: _previewRole,
        part: _previewPart,
        parentId: _previewParentId,
        htmlPath: _previewHtmlPath,
        elementSelection: _previewElementSelection,
        elements: _previewElements,
        ...rest
      } = overlay ?? {};
      if (typeof _previewHtmlPath === 'string' && !_previewHtmlPath.trimStart().startsWith('<')) {
        rest.html = _previewHtmlPath;
      }
      if (overlay?.role !== 'background') return rest;
      return { ...rest, vars: { ...(rest.vars ?? {}), role: 'background' } };
    }),
    layers: parsed?.layers,
    audio,
    ...(parsed?.captions !== undefined ? { captions: parsed.captions } : {}),
    ...(parsed?.thumbnail !== undefined ? { thumbnail: parsed.thumbnail } : {}),
  };
  const result = migrateEditToV2(compatible, { hasCaptions: Array.isArray(compatible.captions) });
  if (!result.ok) {
    throw new Error(`WebUI の編集を v2 へ反映できません: ${result.blockers.join(' / ')}`);
  }
  return result.doc;
}

/**
 * WebUI の legacy 射影で実際に変わった値だけを正本の v2 木へ反映する。
 * baseline は PUT 直前の /api/summary。凍結変換器は差分をフレーム単位へ確定するためだけに使い、
 * その出力で正本全体を置き換えない。
 */
export function applyPreviewProjection(project, source, baseline) {
  const before = migratePreviewCompatibility(baseline);
  const after = migratePreviewCompatibility(source);
  const beforeItems = indexV2Items(before);
  const afterItems = indexV2Items(after);
  const mutableFields = [
    'at', 'duration', 'transform', 'opacity', 'blend', 'crop', 'perspective', 'keyframes',
    'gain_db', 'fade_in', 'fade_out', 'ducking', 'script', 'reading', 'provenance',
  ];
  const mutableSourceFields = [
    'in', 'out', 'vars', 'params', 'framing', 'transition_out', 'freeze', 'fx', 'speed',
    'chroma_key', 'filter',
  ];

  for (const [id, next] of afterItems) {
    const previous = beforeItems.get(id);
    const current = project.edit.find(id);
    if (!previous || !current) continue;
    const patch = {};
    for (const key of mutableFields) {
      if (sameJson(previous[key], next[key])) continue;
      // 凍結変換器を通すための詰め物（provenance）は正本へ書かない。
      if (key === 'provenance' && sameJson(next[key], MIGRATION_PROVENANCE_FILL)) continue;
      patch[key] = next[key] ?? null;
    }
    const sourcePatch = {};
    for (const key of mutableSourceFields) {
      if (!sameJson(previous.source?.[key], next.source?.[key])) sourcePatch[key] = next.source?.[key] ?? null;
    }
    if (Object.keys(sourcePatch).length > 0) patch.source = sourcePatch;
    if (Object.keys(patch).length > 0) project.edit.update(id, patch);
  }

  // 射影上で明示的に消えた既存 item だけを削除する。袋の写し（合成 id）は正本に存在しないので
  // find() が自然に除外し、射影に無い hidden item や袋そのものは一切対象にならない。
  for (const id of beforeItems.keys()) {
    if (!afterItems.has(id) && project.edit.find(id)) project.edit.remove(id);
  }

  const locations = currentLocations(project.edit);
  for (const track of after.tracks ?? []) {
    if (!Array.isArray(track.items) || track.items.length === 0) continue;
    const targetTrack = chooseTargetTrack(track.items, locations, project.edit.tracks, track.lane);
    if (!targetTrack) continue;
    for (const [index, item] of track.items.entries()) {
      let current = project.edit.find(item.id);
      if (!current) {
        if (beforeItems.has(item.id)) continue;
        current = project.edit.insert(targetTrack.id, structuredClone(item), index);
        locations.set(item.id, { track: targetTrack, parent: undefined });
        continue;
      }
      const location = locations.get(item.id);
      if (location?.parent) continue;
      const targetItems = targetTrack.items ?? [];
      const currentIndex = targetItems.findIndex(candidate => candidate.id === item.id);
      if (location?.track.id !== targetTrack.id || currentIndex !== index) {
        project.edit.move(item.id, { track: targetTrack.id, index });
        locations.set(item.id, { track: targetTrack, parent: undefined });
      }
    }
  }
  return { before, after };
}

function indexV2Items(edit) {
  const result = new Map();
  const visit = item => {
    result.set(String(item.id), item);
    for (const child of item.items ?? []) visit(child);
  };
  for (const track of edit.tracks ?? []) for (const item of track.items ?? []) visit(item);
  return result;
}

function currentLocations(edit) {
  const result = new Map();
  edit.walk((item, parent, track) => result.set(item.id, { parent, track }));
  return result;
}

function chooseTargetTrack(items, locations, tracks, lane) {
  const counts = new Map();
  for (const item of items) {
    const track = locations.get(item.id)?.track;
    if (track) counts.set(track.id, (counts.get(track.id) ?? 0) + 1);
  }
  const selected = [...counts].sort((left, right) => right[1] - left[1])[0]?.[0];
  return tracks.find(track => track.id === selected)
    ?? tracks.find(track => track.lane === lane && Array.isArray(track.items));
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}
