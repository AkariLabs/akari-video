/**
 * 仮枠カードの `transition_out`（contract-2026-10-21-placeholder-v1.md §1.1 / §4）を
 * 時間軸の計画へ載せる。
 *
 * 空の仮枠は cut ではなく、`evaluationPlanFromResolvedTimeline` が gap のときだけ描くカード。
 * そのため `buildTimelineMap` の transitionWindows には現れない。ここではカードと
 * 次のクリップ（cut または別の仮枠カード）を 1 組のクリップとして `planTrackTransitions` へ渡し、
 * カード → 次のカットのつなぎの窓だけを別に求める。rendering 側はこの窓を読んで
 * カードと次のクリップを重ねる。既存の cut 同士の窓・golden には触れない。
 */

import {
  planTrackTransitions,
  readTransitionAlign,
  readTransitionFill,
  type TransitionPlanClip
} from '@akari-video/edit-store';
import type { PlanPlaceholderCard } from './placeholder-card.js';

/** 計画に渡す cut の最小情報（plan.ts の ResolvedCutPlacement から作る）。 */
export interface PlaceholderTransitionCut {
  index: number;
  at: number;
  end: number;
  /** 素材の in（秒）。頭の余り = in / speed。 */
  inSeconds: number;
  speed?: number;
}

export type PlaceholderTransitionSuccessor =
  | { kind: 'cut'; index: number }
  | { kind: 'placeholder'; id: string };

export interface PlaceholderTransitionWindow {
  start: number;
  end: number;
  duration: number;
  type: string;
  cardId: string;
  successor: PlaceholderTransitionSuccessor;
}

function positiveDuration(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * カードの次に始まるクリップを 1 つ選ぶ。同じ時刻に cut とカードが並ぶときは cut を優先する
 * （出力に映るのは cut で、カードはその手前の下地）。
 *
 * 既知の限界: card.track は tracks[] の配列番号、cut は edit-store が採番する track ref なので、
 * 複数の visual トラックがある案件では同じ番号でも別トラックを指し得る。ここは「時間順で次に
 * 始まるクリップ」だけを見る（計画された仮枠の並びは 1 本の visual トラックが前提）。
 */
function successorOf(
  card: PlanPlaceholderCard,
  cards: readonly PlanPlaceholderCard[],
  cuts: readonly PlaceholderTransitionCut[],
  toleranceSeconds: number
): { successor: PlaceholderTransitionSuccessor; start: number; length: number; headRoom: number } | undefined {
  const cardEnd = card.at + card.duration;
  const minimum = cardEnd - toleranceSeconds;
  const candidates: Array<{
    successor: PlaceholderTransitionSuccessor; start: number; length: number; headRoom: number; rank: number;
  }> = [];
  for (const cut of cuts) {
    if (cut.at < minimum || cut.end <= cut.at) continue;
    const speed = typeof cut.speed === 'number' && cut.speed > 0 ? cut.speed : 1;
    candidates.push({
      successor: { kind: 'cut', index: cut.index },
      start: cut.at, length: cut.end - cut.at,
      headRoom: Math.max(0, cut.inSeconds / speed), rank: 0
    });
  }
  for (const other of cards) {
    if (other.id === card.id || other.at < minimum || !(other.duration > 0)) continue;
    candidates.push({
      successor: { kind: 'placeholder', id: other.id },
      start: other.at, length: other.duration,
      headRoom: Number.POSITIVE_INFINITY, rank: other.track === card.track ? 1 : 2
    });
  }
  candidates.sort((left, right) => left.start - right.start || left.rank - right.rank);
  return candidates[0];
}

/**
 * カードの `transition_out` が実際に効く境目だけを返す（宣言が無い・尺が 0・隣が無い・
 * 窓が 1 コマ未満、は出さない）。返す窓は出力秒で、cut の配置は動かさない。
 */
export function planPlaceholderTransitions(
  cards: readonly PlanPlaceholderCard[],
  cuts: readonly PlaceholderTransitionCut[],
  fps: number
): PlaceholderTransitionWindow[] {
  const resolvedFps = Number.isFinite(fps) && fps > 0 ? fps : 30;
  const tolerance = 0.5 / resolvedFps;
  const windows: PlaceholderTransitionWindow[] = [];
  for (const card of cards) {
    const transition = card.transition_out;
    if (!transition || typeof transition !== 'object') continue;
    const declaredSeconds = positiveDuration(transition.duration);
    if (declaredSeconds === undefined) continue;
    const type = typeof transition.type === 'string' && transition.type.trim() ? transition.type : undefined;
    if (!type) continue;
    const successor = successorOf(card, cards, cuts, tolerance);
    if (!successor) continue;
    const earlier: TransitionPlanClip = {
      id: `placeholder:${card.id}`,
      startSeconds: card.at,
      lengthSeconds: card.duration,
      // カードは止め絵なので、頭も後ろも無限に余りがある（同じ絵を張り続けられる）。
      headRoomSeconds: Number.POSITIVE_INFINITY,
      tailRoomSeconds: Number.POSITIVE_INFINITY,
      transitionOut: {
        declaredSeconds,
        align: readTransitionAlign(transition.align),
        fill: readTransitionFill(transition.fill) === 'freeze'
      }
    };
    const later: TransitionPlanClip = {
      id: successor.successor.kind === 'cut'
        ? `cut:${successor.successor.index}` : `placeholder:${successor.successor.id}`,
      startSeconds: successor.start,
      lengthSeconds: successor.length,
      headRoomSeconds: successor.headRoom,
      // 次が cut のとき、その後ろの余りは分からない（0 として扱わない）。
      tailRoomSeconds: successor.successor.kind === 'cut' ? undefined : Number.POSITIVE_INFINITY
    };
    const plan = planTrackTransitions([earlier, later], { fps: resolvedFps })[0];
    if (!plan || plan.legacyOverlap || plan.state === 'none') continue;
    if (!(plan.effectiveSeconds > 0)) continue;
    const start = plan.cutSeconds + plan.startOffsetSeconds;
    const end = plan.cutSeconds + plan.endOffsetSeconds;
    if (!(end - start > 1e-6)) continue;
    windows.push({
      start,
      end,
      duration: end - start,
      type,
      cardId: card.id,
      successor: successor.successor
    });
  }
  return windows.sort((left, right) => left.start - right.start || left.end - right.end);
}
