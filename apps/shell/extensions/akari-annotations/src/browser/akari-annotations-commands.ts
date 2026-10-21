import { t } from '@akari-video/i18n';
import { PLACE_TEXT_COMMAND_ID } from '../common/place-text';
import { Command } from '@theia/core/lib/common';
import { newSlotCommandId, SLOT_MENU_ENTRIES, type SlotRoute } from '../common/slot-creation';

/** ウィジェット同士の循環 import を避けるため、コマンド定義はここに置く。 */
export const OPEN_AKARI_ANNOTATIONS: Command = {
    id: 'akari.annotations.open',
    get label() { return t('annotations.annotationsCommands.text.openTimeline'); }
};

export const OPEN_AKARI_REVIEW_PANEL: Command = {
    id: 'akari.review.open',
    get label() { return t('annotations.annotationsCommands.text.openAnnotation'); }
};

export const OPEN_AKARI_REVIEW_PANEL_ID = OPEN_AKARI_REVIEW_PANEL.id;

export const OPEN_AKARI_INSPECTOR: Command = {
    id: 'akari.inspector.open',
    get label() { return t('annotations.annotationsCommands.text.openInspector'); }
};

export const OPEN_AKARI_INSPECTOR_ID = OPEN_AKARI_INSPECTOR.id;

export const REVEAL_AKARI_INSPECTOR_FIELD: Command = {
    id: 'akari.inspector.revealField'
};

/**
 * インスペクターの列を色パネルに切り替える（docs/contract-2026-09-25-color-panel-v0.md）。
 * 引数 `{ target: { kind: 'field', field } | { kind: 'item', itemId, path }, allowGradient?, allowTransparent?, title?, toggle? }`。
 */
export const OPEN_AKARI_INSPECTOR_COLOR_PANEL: Command = {
    id: 'akari.inspector.openColorPanel'
};

export const CLOSE_AKARI_INSPECTOR_COLOR_PANEL: Command = {
    id: 'akari.inspector.closeColorPanel'
};

export const OPEN_AKARI_REVIEW_BOARD: Command = {
    id: 'akari.review.board.open',
    get label() { return t('annotations.annotationsCommands.text.openReviewBoard'); }
};

export const OPEN_AKARI_REVIEW_BOARD_ID = OPEN_AKARI_REVIEW_BOARD.id;

export const OPEN_AKARI_SESSION_VIEWER: Command = {
    id: 'akari.sessionViewer.open',
    get label() { return t('annotations.annotationsCommands.text.akariLookingBackAtTheRecordingSession'); }
};

/** キャンバス面（contract-2026-07-26-canvas-surface）を新規に開く。 */
export const OPEN_AKARI_CANVAS: Command = {
    id: 'akari.canvas.open',
    get label() { return t('annotations.annotationsCommands.text.openCanvas'); }
};

export const OPEN_AKARI_CANVAS_ID = OPEN_AKARI_CANVAS.id;

export const CREATE_TIMELINE_CANVAS: Command = { id: 'akari.timeline.canvas.create', get label() { return t('annotations.annotationsCommands.text.makeACanvas'); } };
export const PUT_INTO_TIMELINE_CANVAS: Command = { id: 'akari.timeline.canvas.put', get label() { return t('annotations.annotationsCommands.text.putOnCanvas'); } };
export const TAKE_OUT_OF_TIMELINE_CANVAS: Command = { id: 'akari.timeline.canvas.takeOut', get label() { return t('annotations.annotationsCommands.text.removeFromCanvas'); } };

/**
 * akari-preview から動画オープン時に呼ばれる内部コマンド。label なし = コマンドパレット非表示
 * （AKARI_TRANSCRIPT_SEEK_REQUESTED と同じ「ラベルなし内部コマンド」パターン）。
 */
export const ATTACH_AKARI_ANNOTATIONS_PASSIVE: Command = {
    id: 'akari.annotations.attachPassive'
};

/**
 * 分析レポート（akari-surfaces の WebviewWidget）内の `[data-block-id]` 要素クリックから、
 * `command:` URI 経由で通知される内部コマンド（doc-annotation-ui タスク・report.md §統合点調査）。
 * label なし = コマンドパレット非表示。webview は WebviewContentOptions.enableCommandUris で
 * このコマンドのみを許可される（akari-annotations-contribution.ts が付与する）。
 */
export const SELECT_DOC_BLOCK: Command = {
    id: 'akari.annotations.selectDocBlock'
};

/**
 * 分析レポート内の画像ブロック（`<img data-block-id>`、image-annotation-pen タスク）クリックから
 * 同じ `command:` URI 経由の bridge で通知される内部コマンド。SELECT_DOC_BLOCK と同じく
 * enableCommandUris の許可対象・label なし。
 */
export const SELECT_IMAGE_BLOCK: Command = {
    id: 'akari.annotations.selectImage'
};

/**
 * 素材パネル（姉妹タスク 2026-08-10-material-menu-r2）から `{ relativePath, kind: 'video'|'audio' }`
 * で呼ばれる素材追加コマンド（task 2026-08-10-timeline-clip-menu 指示4）。再生ヘッド位置へ
 * 挿入する受け側は akari-annotations-contribution.ts / akari-annotations-widget.ts が持つ。
 * ATTACH_AKARI_ANNOTATIONS_PASSIVE と同じく label なし内部コマンド。
 */
export const ADD_MATERIAL_AT_PLAYHEAD: Command = {
    id: 'akari.timeline.addMaterialAtPlayhead'
};

/**
 * 図形の棚（akari-project）から図形を置く内部コマンド。引数 `{ preset, t?, center?, transform? }`
 * （t = 出力の秒・省略時はプレイヘッド / center = 図形の中心の出力 px・省略時は出力の中央 /
 * transform = item の x・y を直接書くとき）。書く item と段の選び方は common/shape-place.ts。戻り値 = 置いた item id。
 */
export const ADD_SHAPE_AT: Command = {
    id: 'akari.timeline.addShapeAt'
};

/**
 * 「＋ 仮枠」（contract-2026-10-21-placeholder-v1.md §10）。作り方の 5 列ごとに 1 コマンド。
 * サブメニューの見出しは akari-annotations-contribution.ts の registerSubmenu が持つ。
 * 引数 `{ route, t?, durationSeconds?, trackId?, intent?, expectsKind?, editUri? }`（route はコマンドから決まる）。
 * 置く実体は akari-annotations-widget.ts の `insertSlotAt`、メニューの並びは common/slot-creation.ts。
 */
export const NEW_SLOT_COMMANDS: readonly { route: SlotRoute; command: Command }[] = SLOT_MENU_ENTRIES.map(entry => ({
    route: entry.route,
    command: {
        id: newSlotCommandId(entry.route),
        get label() { return t(entry.labelKey); }
    }
}));

/** 地図タブが開いた瞬間に現在の出力秒を取得する内部コマンド。 */
export const GET_TIMELINE_PLAYHEAD: Command = {
    id: 'akari.timeline.playhead'
};

/**
 * Finder からタイムライン帯へ落とされた素材を「落とした位置・落とした行」へ置く内部コマンド
 * （task 2026-09-08-timeline-file-drop 指示5）。akari-project 側のグローバル drop 経路
 * （akari-project-contribution.ts の handleVideoDrop）から
 * `{ relativePath, kind, clientX, clientY }` で呼ばれる。
 * ADD_MATERIAL_AT_PLAYHEAD と同じく label なし内部コマンド。
 */
export const ADD_MATERIAL_AT_POINT: Command = {
    id: 'akari.timeline.addMaterialAtPoint'
};

export const PLACE_TEXT: Command = { id: PLACE_TEXT_COMMAND_ID, get label() { return t('annotations.annotationsCommands.text.placeLetters'); }, get category() { return t('annotations.shortcuts.category.timeline'); } };
export const READ_ALOUD: Command = { id: 'akari.caption.readAloud', get label() { return t('annotations.annotationsCommands.text.readingAloud'); } };
export const VOICE_CREATE: Command = { id: 'akari.voice.create', get label() { return t('annotations.annotationsCommands.text.createYourOwnVoice'); } };
