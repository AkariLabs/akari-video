import { visibleAt } from './scene.mjs';

export const TITLE_FONT = '"Noto Sans JP", "Hiragino Sans", sans-serif';
const DEFAULT_BACKGROUND = 'rgb(12 16 24 / 82%)';
const LINE_HEIGHT = 1.35;

function wrap(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    // 英単語は途中で切らず、日本語は 1 文字ずつ折り返す。
    for (const word of paragraph.match(/[\u0021-\u007e]+|[\s\S]/gu) ?? []) {
      if (line && ctx.measureText(line + word).width > maxWidth) { lines.push(line); line = ''; }
      if (!line && ctx.measureText(word).width > maxWidth) {
        for (const letter of word) {
          if (line && ctx.measureText(line + letter).width > maxWidth) { lines.push(line); line = ''; }
          line += letter;
        }
      } else line += word;
    }
    lines.push(line);
  }
  return lines;
}

/** テロップの位置と行。web-editor-title.html の見た目（下寄せ・角丸の帯）に合わせる。 */
export function titleLayout(ctx, item, width, height) {
  const size = parseFloat(item.vars['--font-size']) || height * 0.064;
  ctx.font = `700 ${size}px ${TITLE_FONT}`;
  const lines = wrap(ctx, item.text, width * 0.88 - size * 1.6);
  const w = Math.max(...lines.map(line => ctx.measureText(line).width)) + size * 1.6;
  const h = lines.length * size * LINE_HEIGHT + size * 0.7;
  return { size, lines, w, h, x: (width - w) / 2, y: height * 0.91 - h };
}

/** 選択枠とドラッグ用の外接の箱（画面の px）。 */
export function boundsOf(ctx, item, width, height, picture) {
  const { x = 0, y = 0, scale = 1 } = item.transform;
  if (item.kind === 'title') {
    const box = titleLayout(ctx, item, width, height);
    return { x: width / 2 + x + (box.x - width / 2) * scale, y: height / 2 + y + (box.y - height / 2) * scale, w: box.w * scale, h: box.h * scale };
  }
  if (!picture) return null;
  const fit = Math.min(width / picture.width, height / picture.height) * scale;
  const w = picture.width * fit;
  const h = picture.height * fit;
  return { x: width / 2 + x - w / 2, y: height / 2 + y - h / 2, w, h };
}

/**
 * 1 コマを描く。プレビューと書き出しの両方がこれを使うので、見たままが書き出される。
 * pictureOf(item) は { width, height, draw(ctx, x, y, w, h) } か null を返す。
 */
export function drawFrame(ctx, scene, time, pictureOf) {
  const { width, height } = scene;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  for (const item of visibleAt(scene, time)) {
    const { x = 0, y = 0, scale = 1, scaleX, scaleY, rotate = 0 } = item.transform;
    ctx.save();
    ctx.globalAlpha = item.opacity;
    ctx.translate(width / 2 + x, height / 2 + y);
    ctx.rotate(rotate * Math.PI / 180);
    ctx.scale(scaleX ?? scale, scaleY ?? scale);
    if (item.kind === 'title') {
      ctx.translate(-width / 2, -height / 2);
      const box = titleLayout(ctx, item, width, height);
      ctx.fillStyle = item.vars['--background'] ?? DEFAULT_BACKGROUND;
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.w, box.h, box.size * 0.25);
      ctx.fill();
      ctx.fillStyle = item.vars['--color'] ?? '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      box.lines.forEach((line, index) => ctx.fillText(line, width / 2, box.y + box.size * (0.35 + LINE_HEIGHT * (index + 0.5))));
    } else {
      const picture = pictureOf(item);
      if (picture) {
        const fit = Math.min(width / picture.width, height / picture.height);
        picture.draw(ctx, -picture.width * fit / 2, -picture.height * fit / 2, picture.width * fit, picture.height * fit);
      }
    }
    ctx.restore();
  }
}
