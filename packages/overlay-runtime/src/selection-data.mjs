import { expandBagOverlays, projectBagChildren, scanHtmlParts, composeTransforms } from "./parts.mjs";

const isRecord = value => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * HTML の動く部品で内部要素選択を許可する条件（正本）。
 * ファイル参照の断片で、分割部品ではなく、data-akari-part を持たないものだけ。
 * インライン HTML や分割部品は対象外。
 */
export function isPreviewElementSelectionSource(source, html) {
  const reference = source?.html;
  if (typeof reference !== "string" || !reference.trim() || reference.trimStart().startsWith("<")) return false;
  if (source?.part) return false;
  return scanHtmlParts(html ?? reference).length === 0;
}

/** アプリ版・Web 版で共通の選択用フィールド。対象外なら null。 */
export function previewElementSelectionFields(source, html) {
  if (!isPreviewElementSelectionSource(source, html)) return null;
  return { elementSelection: true, elements: isRecord(source?.elements) ? source.elements : {} };
}

/**
 * 選択用の木（グループ・部品袋・葉）を作る。アプリ版のプレビュー要約と同じ規則。
 * rawVersion が v2 以外のときは空（従来の互換要約と同じ）。
 */
export function buildPreviewSelectionTree(internal, options = {}) {
  const readHtml = options.readHtml ?? (value => String(value ?? ""));
  const rawVersion = options.rawVersion;
  const defaultGroupLabel = options.defaultGroupLabel ?? "Canvas";
  const tree = [];
  if (rawVersion !== 2) return tree;

  const projectedOverlays = options.projectedOverlays ?? expandBagOverlays(internal, readHtml);
  const rendered = new Map(projectedOverlays.map(overlay => [overlay.id, overlay]));
  const visit = (item, parentId, parentTransform) => {
    const world = composeTransforms(parentTransform, item.declaration?.transform ?? {});
    const kind = item.source.kind;
    if (kind === "group") {
      const children = item.children.flatMap(child => visit(child, item.id, world));
      return [{ id: item.id, parentId, kind: "group",
        label: typeof item.declaration.name === "string" && item.declaration.name.trim()
          ? item.declaration.name : defaultGroupLabel, transform: world,
        at: item.at, duration: item.duration,
        localTransform: item.declaration.transform,
        motion: item.declaration.motion, keyframes: item.declaration.keyframes,
        opacity: item.declaration.opacity,
        ...(item.children.length === 0 ? { emptyCanvas: {
          at: item.at, duration: item.duration,
          ...(item.source.canvas?.intent ? { intent: item.source.canvas.intent } : {})
        } } : {}) }, ...children];
    }
    if (kind !== "html") return [];
    const reference = String(item.source.html ?? "");
    const parts = scanHtmlParts(readHtml(reference) ?? reference);
    const lazy = !item.source.part && item.children.length === 0
      && !item.source.exclude?.length && parts.length > 0;
    if (lazy && rendered.has(item.id)) {
      const transform = { ...rendered.get(item.id)?.transform };
      return [{ id: item.id, parentId, kind: "bag", lazy: true,
        label: String(item.declaration.name ?? item.id), transform },
        ...projectBagChildren(item, parts).map(child => ({
          id: String(child.id), parentId: item.id, kind: "leaf", lazy: true,
          label: String(child.source.part), transform
        }))];
    }
    const bagParts = projectedOverlays.filter(overlay => overlay.parentId === item.id);
    if (!item.source.part && bagParts.length) {
      const projected = projectBagChildren(item, parts);
      const children = projected.flatMap(child => visit(child, item.id, parentTransform));
      return children.length ? [{ id: item.id, parentId, kind: "bag",
        label: String(item.declaration.name ?? item.id), transform: world }, ...children] : [];
    }
    const overlay = rendered.get(item.id);
    if (!overlay) return [];
    return [{ id: item.id, parentId, kind: "leaf",
      label: String(item.declaration?.name ?? item.id), transform: { ...overlay.transform } }];
  };
  for (const track of internal.tracks) {
    tree.push(...track.items.flatMap(item => visit(item, null, {})));
  }
  if (!tree.some(node => node.kind !== "leaf")) tree.length = 0;
  return tree;
}

/** 映像トラックの木の中でロック中の item の id（アプリ版と同一規則）。 */
export function previewSelectionLockedIds(doc) {
  const ids = [];
  const walk = list => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (!isRecord(item)) continue;
      if (item.locked === true && typeof item.id === "string") ids.push(item.id);
      walk(item.items);
    }
  };
  const tracks = Array.isArray(doc?.tracks) ? doc.tracks : [];
  for (const track of tracks) {
    if (!isRecord(track) || track.lane !== "visual" || !Array.isArray(track.items)) continue;
    walk(track.items);
  }
  return ids;
}
