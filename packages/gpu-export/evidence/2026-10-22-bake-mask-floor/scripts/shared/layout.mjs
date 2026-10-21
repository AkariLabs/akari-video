// fixture の部品配置。比較側（compare.mjs）と生成側（build-project.mjs）が同じ値を見る単一の正本。
// 座標は 1920x1080 の出力座標（オーバーレイの scene-content は inset:0 なのでページ座標と一致する）。
export const WIDTH = 1920;
export const HEIGHT = 1080;
export const FPS = 30;
export const DURATION = 12;
export const FRAMES = DURATION * FPS;

export const COMPONENTS = [
  {
    id: "three-scene",
    label: "three.js 3D（data-akari-3d-scene）",
    x: 40, y: 40, width: 560, height: 280,
    color: "#ff0066",
    from: 1.0, to: 11.0,
  },
  {
    id: "css3d-static",
    label: "CSS 3D 静止 rotateY(38deg)",
    x: 640, y: 40, width: 560, height: 280,
    color: "#00ff66",
    from: 0.5, to: 11.5,
  },
  {
    id: "css3d-nested",
    label: "preserve-3d 親 + translateZ(±120px) の子 2 枚",
    x: 1240, y: 40, width: 560, height: 280,
    color: "#0066ff",
    from: 2.0, to: 10.0,
  },
  {
    id: "css3d-backface",
    label: "backface-visibility:hidden の表裏カード回転",
    x: 40, y: 360, width: 560, height: 280,
    color: "#ffff00",
    from: 2.0, to: 10.0,
  },
  {
    id: "iframe-srcdoc",
    label: "<iframe srcdoc>",
    x: 640, y: 360, width: 560, height: 280,
    color: "#ff00ff",
    from: 1.5, to: 9.5,
  },
  {
    id: "canvas-2d",
    label: "子 <canvas> 2D（読み込み時に 1 回描く）",
    x: 1240, y: 360, width: 560, height: 280,
    color: "#00ffff",
    from: 0.0, to: 12.0,
  },
  {
    id: "canvas-webgl",
    label: "子 <canvas> WebGL（読み込み時に 1 回描く）",
    x: 40, y: 680, width: 560, height: 280,
    color: "#ff8800",
    from: 4.0, to: 12.0,
  },
  {
    id: "inlined-assets",
    label: "画像 + @font-face を data: にした部品",
    x: 640, y: 680, width: 560, height: 280,
    color: "#8800ff",
    from: 0.0, to: 12.0,
  },
  {
    id: "static-sprite",
    label: "文字だけの静的 HTML",
    x: 1240, y: 680, width: 560, height: 280,
    color: "#ff0000",
    from: 5.0, to: 8.0,
  },
  // Station 5 で足した 11 個目（契約 §3）。右余白 1810..1910 に置き、既存 9 部品と重ねない。
  // `<video autoplay muted loop>` は Electron 39 の DOM 層で空白になるため bake 対象。
  {
    id: "video-part",
    label: "<video autoplay muted loop> の断片",
    x: 1810, y: 40, width: 100, height: 280,
    color: "#00ffcc",
    from: 1.0, to: 11.0,
  },
];

// 帯は y=1040..1080 を一定速度で左端 → 右端へ。期待 x = 1800 * t / 12 = 150 * t [px]。
export const SWEEP = {
  id: "css-anim-sweep",
  label: "CSS @keyframes の帯（12 秒で 1800px 一定速度）",
  x: 0, y: 1020, width: 1920, height: 60,
  color: "#22d3ee",
  from: 0.0, to: 12.0,
  bandWidth: 60,
  bandTop: 1040,
  bandHeight: 40,
  bandTravel: 1800,
  scanRow: 1060,
};

export const COMPONENT_IDS = [...COMPONENTS.map((component) => component.id), SWEEP.id];

export function frameOf(seconds) {
  return Math.round(seconds * FPS);
}

// 部品の時間窓（フレーム）。[start, end) の半開区間。
export function windowFrames(component) {
  return { start: frameOf(component.from), end: frameOf(component.to) };
}

export function activeAt(component, frame) {
  const { start, end } = windowFrames(component);
  return frame >= start && frame < end;
}

export function regionOf(component) {
  return { x: component.x, y: component.y, width: component.width, height: component.height };
}

export function sentinelRect(component) {
  return { x: component.x, y: component.y, width: 12, height: 12 };
}

// 期待する帯の左端 x（px）。t = frame / 30。
export function expectedSweepX(frame) {
  return (SWEEP.bandTravel * frame) / FRAMES;
}

export const CAPTURE_FRAMES = [0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330, 359];
