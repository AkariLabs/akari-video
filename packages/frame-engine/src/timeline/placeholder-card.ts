import type { StillImageBitmap, StillImageSource } from '../types.js';

export interface PlaceholderCardText {
  defaultName: string;
  replaceHint: string;
}

export interface SlotFrameBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PlanPlaceholderCard {
  id: string;
  name: string;
  intent?: string;
  at: number;
  duration: number;
  track: number;
  /** placeholder-v1: 出力座標 0..1 の箱。無ければ全面。 */
  frame?: SlotFrameBox;
  /** placeholder-v1: 見た目用の下書き（project 相対パス）。 */
  standin?: string;
  /** placeholder-v1: 仮枠の段階で決めた「次へのつなぎ」（media の source と同じ形）。 */
  transition_out?: {
    type?: unknown;
    duration?: unknown;
    align?: unknown;
    fill?: unknown;
  } | null;
}

export function placeholderCardMetrics(width: number, height: number) {
  const short = Math.min(width, height);
  const inset = short * 0.048;
  return {
    inset,
    textWidth: width - inset * 3.5,
    titleSize: short * 0.09,
    titleLineHeight: short * 0.108,
    titleCenterY: height * 0.42,
    intentSize: short * 0.045,
    intentLineHeight: short * 0.0585,
    hintSize: short * 0.034,
    hintLineHeight: short * 0.0442,
    hintBottomY: height - inset * 2,
  };
}

interface GroupNode {
  id?: string;
  name?: string;
  hidden?: boolean;
  at?: number;
  duration?: number;
  source?: { kind?: string; canvas?: { origin?: string; intent?: string }; standin?: string;
    transition_out?: PlanPlaceholderCard['transition_out'];
    slot?: { intent?: string; frame?: SlotFrameBox } };
  slot?: { intent?: string; frame?: SlotFrameBox };
  items?: GroupNode[];
}

/** Interpret v2 frame positions without changing the edit document. */
export function collectPlanPlaceholderCards(
  tracks: readonly { id?: string; lane?: string; hidden?: boolean; items?: GroupNode[] }[] | undefined,
  fps: number
): PlanPlaceholderCard[] {
  if (!tracks || !(fps > 0)) return [];
  const cards: PlanPlaceholderCard[] = [];
  tracks.forEach((track, index) => {
    if (track.lane !== 'visual' || track.hidden === true
      || /^playbook-placeholders-audio(?:-\d+)?$/.test(track.id ?? '')) return;
    const visit = (item: GroupNode, parentAt: number): void => {
      if (item.hidden === true) return;
      const at = parentAt + Number(item.at ?? 0);
      const children = Array.isArray(item.items) ? item.items : [];
      const hasContent = (node: GroupNode): boolean => node.hidden === true ? false : node.source?.kind !== 'group'
        || (node.items ?? []).some(hasContent);
      if (item.source?.kind === 'slot' && Number(item.duration) > 0) {
        const slot = item.slot ?? item.source.slot;
        const frame = slot?.frame;
        cards.push({ id: String(item.id ?? ''), name: String(item.name ?? ''),
          ...(slot?.intent ? { intent: slot.intent } : {}),
          at: at / fps, duration: Number(item.duration) / fps, track: index,
          ...(isFrameBox(frame) ? { frame } : {}),
          ...(item.source.standin ? { standin: item.source.standin } : {}),
          ...(item.source.transition_out !== undefined
            ? { transition_out: structuredClone(item.source.transition_out) } : {}) });
      }
      if (item.source?.kind === 'group' && item.source.canvas?.origin === 'plan'
        && !children.some(hasContent) && Number(item.duration) > 0) {
        cards.push({ id: String(item.id ?? ''), name: String(item.name ?? ''),
          ...(item.source.canvas.intent ? { intent: item.source.canvas.intent } : {}),
          at: at / fps, duration: Number(item.duration) / fps, track: index });
      }
      children.forEach(child => visit(child, at));
    };
    (track.items ?? []).forEach(item => visit(item, 0));
  });
  return cards;
}

/** カードを描く箱（出力 px）。frame（0..1）があればその箱、無ければ全面。描画と当たり判定が共有する。 */
export function placeholderCardBox(card: Pick<PlanPlaceholderCard, 'frame'>, width: number, height: number): SlotFrameBox {
  return card.frame
    ? { x: card.frame.x * width, y: card.frame.y * height, w: card.frame.w * width, h: card.frame.h * height }
    : { x: 0, y: 0, w: width, h: height };
}

/**
 * 時刻 timeSeconds に描かれているカード（plan の base 層と同じ規則: 区間に入るもののうち
 * track が最小、同じなら at が早い 1 枚）が point（出力 px）を含むなら返す。描かれていない
 * カードや箱の外は undefined。
 */
export function placeholderCardAt(
  cards: readonly PlanPlaceholderCard[],
  timeSeconds: number,
  point: { x: number; y: number },
  output: { width: number; height: number }
): PlanPlaceholderCard | undefined {
  const drawn = cards
    .filter(card => timeSeconds >= card.at && timeSeconds < card.at + card.duration)
    .sort((a, b) => a.track - b.track || a.at - b.at)[0];
  if (!drawn) return undefined;
  const box = placeholderCardBox(drawn, output.width, output.height);
  return point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h
    ? drawn : undefined;
}

function lines(context: CanvasRenderingContext2D, value: string, maxWidth: number, maxLines: number): string[] {
  const result: string[] = [];
  let line = '';
  for (const char of value) {
    if (char === '\n' || context.measureText(line + char).width > maxWidth && line) {
      result.push(line);
      line = char === '\n' ? '' : char;
    } else line += char;
  }
  if (line) result.push(line);
  if (result.length > maxLines) {
    const kept = result.slice(0, maxLines);
    while (kept[maxLines - 1] && context.measureText(`${kept[maxLines - 1]}…`).width > maxWidth) {
      kept[maxLines - 1] = kept[maxLines - 1]!.slice(0, -1);
    }
    kept[maxLines - 1] += '…';
    return kept;
  }
  return result;
}

function isFrameBox(value: unknown): value is SlotFrameBox {
  if (!value || typeof value !== 'object') return false;
  const box = value as SlotFrameBox;
  return [box.x, box.y, box.w, box.h].every(entry => typeof entry === 'number' && Number.isFinite(entry))
    && box.w > 0 && box.h > 0;
}

/** 下書き画像。frame-engine の still レジストリから解決できたときだけ渡る。 */
export interface PlaceholderStandin {
  load(): Promise<StillImageBitmap>;
}

function drawCover(
  context: CanvasRenderingContext2D,
  image: StillImageBitmap,
  box: { x: number; y: number; w: number; h: number }
): void {
  const scale = Math.max(box.w / image.width, box.h / image.height);
  const width = image.width * scale;
  const height = image.height * scale;
  context.save();
  context.beginPath();
  context.rect(box.x, box.y, box.w, box.h);
  context.clip();
  context.drawImage(image.bitmap, box.x + (box.w - width) / 2, box.y + (box.h - height) / 2, width, height);
  context.restore();
  context.strokeStyle = 'rgba(255,255,255,0.18)';
  context.lineWidth = Math.max(2, Math.min(box.w, box.h) * 0.002);
  context.strokeRect(box.x, box.y, box.w, box.h);
}

function drawCard(
  context: CanvasRenderingContext2D,
  box: { x: number; y: number; w: number; h: number },
  short: number,
  metrics: ReturnType<typeof placeholderCardMetrics>,
  card: PlanPlaceholderCard,
  text: PlaceholderCardText
): void {
  context.save();
  context.beginPath();
  context.rect(box.x, box.y, box.w, box.h);
  context.clip();
  context.fillStyle = '#23262d';
  context.fillRect(box.x, box.y, box.w, box.h);
  context.strokeStyle = 'rgba(255,255,255,0.055)';
  context.lineWidth = Math.max(1, short * 0.0015);
  const step = Math.max(24, short * 0.042);
  for (let x = box.x - box.h; x < box.x + box.w; x += step) {
    context.beginPath(); context.moveTo(x, box.y); context.lineTo(x + box.h, box.y + box.h); context.stroke();
  }
  const { inset } = metrics;
  context.strokeStyle = 'rgba(255,255,255,0.18)';
  context.lineWidth = Math.max(2, short * 0.002);
  context.strokeRect(box.x + inset, box.y + inset, box.w - 2 * inset, box.h - 2 * inset);
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = `600 ${metrics.titleSize}px sans-serif`;
  const title = lines(context, card.name || text.defaultName, metrics.textWidth, 3);
  const titleCenterY = box.y + box.h * 0.42;
  const titleTop = titleCenterY - (title.length - 1) * metrics.titleLineHeight / 2;
  context.fillStyle = '#f1f2f4';
  title.forEach((line, index) =>
    context.fillText(line, box.x + box.w / 2, titleTop + index * metrics.titleLineHeight));
  if (card.intent && card.intent !== card.name) {
    context.font = `400 ${metrics.intentSize}px sans-serif`;
    context.fillStyle = '#c1c5cd';
    const intentTop = titleTop + (title.length - 1) * metrics.titleLineHeight
      + metrics.titleLineHeight * 0.7 + metrics.intentLineHeight * 0.5;
    lines(context, card.intent, metrics.textWidth, 3).forEach((line, index) =>
      context.fillText(line, box.x + box.w / 2, intentTop + index * metrics.intentLineHeight));
  }
  context.font = `400 ${metrics.hintSize}px sans-serif`;
  context.fillStyle = '#a7adb7';
  const hint = lines(context, text.replaceHint, metrics.textWidth, 2);
  const hintTop = box.y + box.h - metrics.inset * 2 - (hint.length - 1) * metrics.hintLineHeight;
  hint.forEach((line, index) =>
    context.fillText(line, box.x + box.w / 2, hintTop + index * metrics.hintLineHeight));
  context.restore();
}

export class PlaceholderCardSource implements StillImageSource {
  private image?: Promise<StillImageBitmap>;
  private readonly card: PlanPlaceholderCard;
  private readonly width: number;
  private readonly height: number;
  private readonly text: PlaceholderCardText;
  private readonly standin?: PlaceholderStandin;

  constructor(card: PlanPlaceholderCard, width: number, height: number, text: PlaceholderCardText,
    standin?: PlaceholderStandin) {
    this.card = card;
    this.width = width;
    this.height = height;
    this.text = text;
    this.standin = standin;
  }

  load(): Promise<StillImageBitmap> {
    if (!this.image) this.image = this.draw();
    return this.image;
  }

  destroy(): void {
    this.image?.then(image => image.bitmap.close(), () => {});
    this.image = undefined;
  }

  private async draw(): Promise<StillImageBitmap> {
    const canvas = document.createElement('canvas');
    canvas.width = this.width;
    canvas.height = this.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('placeholder card context unavailable');
    // placeholder-v1: frame があればその箱の中へ描く（外は透明のまま）。
    const box = placeholderCardBox(this.card, this.width, this.height);
    const metrics = placeholderCardMetrics(box.w, box.h);
    const short = Math.min(box.w, box.h);
    if (this.standin) {
      try {
        const image = await this.standin.load();
        drawCover(context, image, box);
      } catch {
        drawCard(context, box, short, metrics, this.card, this.text);
      }
    } else {
      drawCard(context, box, short, metrics, this.card, this.text);
    }
    return { bitmap: await createImageBitmap(canvas), width: this.width, height: this.height };
  }
}

const cardSources = new Map<string, PlaceholderCardSource>();

export function placeholderCardSource(card: PlanPlaceholderCard, width: number, height: number,
  text: PlaceholderCardText, standin?: PlaceholderStandin): PlaceholderCardSource {
  const key = JSON.stringify([card.id, card.name, card.intent, card.frame, card.standin,
    width, height, text, standin ? 'standin' : 'card']);
  let source = cardSources.get(key);
  if (source) {
    cardSources.delete(key);
    cardSources.set(key, source);
  } else {
    source = new PlaceholderCardSource(card, width, height, text, standin);
    cardSources.set(key, source);
    if (cardSources.size > 8) {
      const oldest = cardSources.keys().next().value;
      if (oldest !== undefined) {
        cardSources.get(oldest)?.destroy();
        cardSources.delete(oldest);
      }
    }
  }
  return source;
}
