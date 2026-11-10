/**
 * プレビューで仮枠カードを「段の z に乗る DOM 要素」として描くための純関数。
 *
 * frame-engine の canvas に描くカードは、cut も宣言 layer も無い時刻にだけ base 層として出るため、
 * 全面 HTML の背景（DOM 層）の下に隠れる。プレビューでは HTML 部品と同じく段の z に乗せて、
 * 時刻に居るカードを全部（段ごとに）返す。書き出し側のカードはこの関数の対象外。
 *
 * この関数は preview-script-bootstrap.ts へ `toString()` で注入されるため、
 * 外部の識別子に依存してはならない（引数だけで完結させる）。
 */
export interface SlotCardProjectionInput {
  id: string;
  name?: string;
  intent?: string;
  at: number;
  duration: number;
  /** placeholderTracks の添字（frame-engine の collectPlanPlaceholderCards と同じ）。 */
  track: number;
  /** 出力座標 0..1 の箱。無ければ全面。 */
  frame?: { x: number; y: number; w: number; h: number };
  /** 見た目用の下書き画像（edit の宣言パス）。URL の解決は host が持つ。 */
  standin?: string;
}

export interface SlotCardProjection {
  id: string;
  trackId: string;
  z: number;
  /** 出力 px の箱。 */
  box: { x: number; y: number; w: number; h: number };
  name: string;
  intent?: string;
  standin?: string;
}

export function slotCardProjection(
  cards: readonly SlotCardProjectionInput[],
  placeholderTracks: readonly ({ id?: unknown } | null | undefined)[] | undefined,
  timeSeconds: number,
  output: { width: number; height: number },
  zForTrack: (trackId: string) => number,
  hiddenTrackIds?: ReadonlySet<string> | readonly string[] | null,
  zForItem?: (itemId: string, trackZ: number) => number
): SlotCardProjection[] {
  const tracks = Array.isArray(placeholderTracks) ? placeholderTracks : [];
  const hidden = new Set<string>(hiddenTrackIds ? Array.from(hiddenTrackIds) : []);
  const result: (SlotCardProjection & { at: number })[] = [];
  for (const card of cards) {
    if (!(timeSeconds >= card.at && timeSeconds < card.at + card.duration)) continue;
    const rawId = tracks[card.track]?.id;
    const trackId = typeof rawId === 'string' ? rawId : '';
    if (!trackId || hidden.has(trackId)) continue;
    const trackZ = zForTrack(trackId);
    const z = zForItem ? zForItem(card.id, trackZ) : trackZ;
    const frame = card.frame;
    const box = frame
      ? { x: frame.x * output.width, y: frame.y * output.height, w: frame.w * output.width, h: frame.h * output.height }
      : { x: 0, y: 0, w: output.width, h: output.height };
    result.push({
      id: card.id, trackId, z, box, name: card.name ?? '', at: card.at,
      ...(card.intent ? { intent: card.intent } : {}),
      ...(typeof card.standin === 'string' && card.standin ? { standin: card.standin } : {})
    });
  }
  // 下の段から順に（DOM の挿入順と z が一致する）。同じ z は開始が早い順。
  result.sort((a, b) => a.z - b.z || a.at - b.at);
  return result.map(({ at: _at, ...rest }) => rest);
}
