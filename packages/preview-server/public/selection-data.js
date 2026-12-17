// 選択用データ（/api/selection）を描画用の summary へ合成する純関数。
// サーバの /api/summary は描画用の互換形のまま保ち、選択にだけ要る項目をここで足す。

export function applySelectionPayload(summary, payload) {
  if (!summary || typeof summary !== 'object') return summary;
  const data = payload && typeof payload === 'object' ? payload : {};
  summary.tree = Array.isArray(data.tree) ? data.tree : [];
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
