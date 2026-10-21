// fixture の寸法・カード矩形・比較コマ。内部 lab/backface-authoring の
// `scripts/lib/layout.mjs` と同じ値（正本は内部 lab）を、この票の証拠側に写したもの。
export const WIDTH = 1920;
export const HEIGHT = 1080;
export const FPS = 30;
export const SECONDS = 4;
export const ROTATION_FRAMES = FPS * SECONDS; // 120
export const FRAMES = ROTATION_FRAMES + 1; // 121（最終サンプル 4.0 秒 = 180 度）
export const DURATION = FRAMES / FPS;

export const CAPTURE_FRAMES = Object.freeze([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120]);
export const COMPARE_ANGLES = Object.freeze([
  { angle: 0, frame: 0 },
  { angle: 45, frame: 30 },
  { angle: 90, frame: 60 },
  { angle: 135, frame: 90 },
  { angle: 180, frame: 120 },
]);

export const CARD = Object.freeze({ width: 480, height: 300 });
export const CARDS = Object.freeze([
  { id: "a", label: "A 従来（backface-visibility: hidden）", x: 120, y: 390 },
  { id: "b", label: "B 切り替え（90 度で visibility）", x: 720, y: 390 },
  { id: "c", label: "C 2D 擬似（scaleX 1 → 0 → -1）", x: 1320, y: 390 },
]);

export const COLORS = Object.freeze({
  background: [11, 16, 32],
  band: [17, 24, 39],
  marker: [251, 191, 36],
  front: [220, 38, 38],
  back: [22, 163, 74],
});

export const BAND = Object.freeze({ y: 64, height: 48, markerWidth: 8, markerTop: 56, markerHeight: 64, row: 88, travel: 1912 });

export function cardById(id) {
  const card = CARDS.find((entry) => entry.id === id);
  if (!card) throw new Error(`unknown card: ${id}`);
  return card;
}

export function cardRegion(id) {
  const card = cardById(id);
  return { x: card.x, y: card.y, width: CARD.width, height: CARD.height };
}

export function angleAtFrame(frame) {
  return (Math.min(frame, ROTATION_FRAMES) / ROTATION_FRAMES) * 180;
}

export function expectedMarkerX(frame) {
  return (Math.min(frame, ROTATION_FRAMES) / ROTATION_FRAMES) * BAND.travel;
}

export function phaseOfFrame(frame) {
  if (frame < ROTATION_FRAMES / 2) return "front";
  if (frame > ROTATION_FRAMES / 2) return "back";
  return "edge";
}
