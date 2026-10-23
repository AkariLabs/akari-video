/**
 * プレビューで仮枠カードを選択枠のドラッグで動かす・大きさを変えるときの幾何（純関数）。
 *
 * 入力は `slot.frame`（出力座標 0..1 の箱）と、ドラッグ開始からの移動量（出力 px）。
 * 出力は新しい `frame`（0..1・小数 4 桁に丸め）。DOM にも host にも依存しない。
 *
 * preview-script-bootstrap.ts へ `toString()` で注入されるため、外部の識別子に依存してはならない
 * （引数だけで完結させる）。
 */
export type SlotFrameDragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se';

export interface SlotFrameBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SlotFrameDragOptions {
  /** 幅・高さの下限（比）。既定 0.05。 */
  minSize?: number;
  /** 出力の枠（0..1）に収めるか。既定 true。 */
  clamp?: boolean;
}

export function slotFrameFromDrag(
  frame: SlotFrameBox,
  mode: SlotFrameDragMode,
  deltaOutputPx: { dx: number; dy: number },
  output: { width: number; height: number },
  options?: SlotFrameDragOptions
): SlotFrameBox {
  const clamp = options?.clamp !== false;
  const rawMin = options?.minSize;
  const minSize = typeof rawMin === 'number' && Number.isFinite(rawMin) && rawMin > 0 ? rawMin : 0.05;
  const width = output.width > 0 ? output.width : 1;
  const height = output.height > 0 ? output.height : 1;
  const dx = Number.isFinite(deltaOutputPx.dx) ? deltaOutputPx.dx / width : 0;
  const dy = Number.isFinite(deltaOutputPx.dy) ? deltaOutputPx.dy / height : 0;
  // 小数 4 桁（1e-4 の整数）に丸める。別々に丸めた x + w が 1 をわずかに超えないよう、clamp 時は整数で収め直す。
  const settle = (box: SlotFrameBox, kind: 'move' | 'corner'): SlotFrameBox => {
    let [ix, iy, iw, ih] = [box.x, box.y, box.w, box.h].map(value => Math.round(value * 10000));
    if (clamp) {
      if (kind === 'move') {
        ix = Math.max(0, Math.min(ix, 10000 - iw));
        iy = Math.max(0, Math.min(iy, 10000 - ih));
      } else {
        iw = Math.max(1, Math.min(iw, 10000 - ix));
        ih = Math.max(1, Math.min(ih, 10000 - iy));
      }
    }
    return { x: ix / 10000, y: iy / 10000, w: iw / 10000, h: ih / 10000 };
  };
  // 動かす辺を [lo, hi] に収める（hi が lo を下回るときは lo に寄せる）。
  const within = (value: number, lo: number, hi: number): number => Math.min(Math.max(value, lo), Math.max(lo, hi));

  if (mode === 'move') {
    let x = frame.x + dx;
    let y = frame.y + dy;
    if (clamp) {
      x = within(x, 0, 1 - frame.w);
      y = within(y, 0, 1 - frame.h);
    }
    return settle({ x, y, w: frame.w, h: frame.h }, 'move');
  }

  const movesLeft = mode === 'nw' || mode === 'sw';
  const movesTop = mode === 'nw' || mode === 'ne';
  // 反対の角（動かさない側）の座標。
  const fixedX = movesLeft ? frame.x + frame.w : frame.x;
  const fixedY = movesTop ? frame.y + frame.h : frame.y;
  let movingX = (movesLeft ? frame.x : frame.x + frame.w) + dx;
  let movingY = (movesTop ? frame.y : frame.y + frame.h) + dy;
  if (movesLeft) movingX = within(movingX, clamp ? 0 : -Infinity, fixedX - minSize);
  else movingX = Math.max(movingX, fixedX + minSize);
  if (movesTop) movingY = within(movingY, clamp ? 0 : -Infinity, fixedY - minSize);
  else movingY = Math.max(movingY, fixedY + minSize);
  if (clamp) {
    if (!movesLeft) movingX = Math.min(movingX, Math.max(1, fixedX + minSize));
    if (!movesTop) movingY = Math.min(movingY, Math.max(1, fixedY + minSize));
  }
  const x = Math.min(fixedX, movingX);
  const y = Math.min(fixedY, movingY);
  return settle({ x, y, w: Math.abs(movingX - fixedX), h: Math.abs(movingY - fixedY) }, 'corner');
}
