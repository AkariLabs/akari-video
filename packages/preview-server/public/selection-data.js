// 選択用データ（/api/selection）を描画用の summary へ合成する純関数。
// サーバの /api/summary は描画用の互換形のまま保ち、選択にだけ要る項目をここで足す。

/**
 * 未展開の部品袋（lazy な bag）を 1 つの部品（leaf）として扱い、その子を選択の木から外す。
 * アプリ版はホストが袋を展開して子の描画先（マスクした部品）を作るが、Web UI にはその受け口が無い。
 * 子を残すと「子の ID だけ選ばれて、枠も移動先も無い」状態になるので、袋のまま選んで動かす。
 * グループと展開済みの袋はそのまま。葉しか残らなければ木は空（従来の単純な選択）にする。
 */
export function collapseLazyBags(tree) {
  if (!Array.isArray(tree)) return [];
  const lazyBags = new Set(tree.filter(node => node?.kind === 'bag' && node.lazy === true).map(node => node.id));
  if (lazyBags.size === 0) return tree;
  const collapsed = tree.flatMap((node) => {
    if (!node || typeof node !== 'object') return [];
    if (lazyBags.has(node.id)) {
      const { lazy: _lazy, ...rest } = node;
      return [{ ...rest, kind: 'leaf' }];
    }
    if (node.lazy === true && lazyBags.has(node.parentId)) return [];
    return [node];
  });
  return collapsed.some(node => node.kind !== 'leaf') ? collapsed : [];
}

export function applySelectionPayload(summary, payload) {
  if (!summary || typeof summary !== 'object') return summary;
  const data = payload && typeof payload === 'object' ? payload : {};
  summary.tree = collapseLazyBags(Array.isArray(data.tree) ? data.tree : []);
  const byId = new Map((Array.isArray(data.overlays) ? data.overlays : [])
    .filter(entry => entry && entry.id !== undefined)
    .map(entry => [String(entry.id), entry]));
  for (const overlay of Array.isArray(summary.overlays) ? summary.overlays : []) {
    if (!overlay || typeof overlay !== 'object') continue;
    const entry = byId.get(String(overlay.id));
    if (entry?.elementSelection === true) {
      overlay.elementSelection = true;
      overlay.elements = entry.elements && typeof entry.elements === 'object' ? entry.elements : {};
    } else {
      delete overlay.elementSelection;
      delete overlay.elements;
    }
  }
  return summary;
}

export function selectionLockedIds(payload) {
  return Array.isArray(payload?.lockedIds) ? payload.lockedIds.map(String) : [];
}
