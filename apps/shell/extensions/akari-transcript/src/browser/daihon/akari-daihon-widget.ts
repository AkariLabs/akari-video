import { captionTextSnapshot, writeCaptionSnapshot } from 'akari-annotations/lib/browser/caption-snapshot-write';
import { t } from '../transcript-text';
import { formatDate, getLanguage, localizedPresetText, t as catalogText } from '@akari-video/i18n';
import { PLACE_TEXT_COMMAND_ID } from 'akari-annotations/lib/common/place-text';
import { currentTimelineEditUri, currentTimelineCaptionsUri, onActiveTimelineEditUriChange } from 'akari-annotations/lib/browser/active-timeline';
import { isTimelineEditFileName } from 'akari-annotations/lib/common/timeline-files';
import { placedTextRanges, placedTextLanes, placedTextTiming, placedTextDropTiming, placedTextEdgeTiming, type PlacedTextAction, type PlacedTextRange } from '../../common/daihon-placed-text';
import { attachmentRanges, visibleAttachmentRanges, visibleLaneCount, isAttachmentItem, type AttachmentMode, type AttachmentRange } from '../../common/daihon-attachments';
import { DaihonOpenTarget, isValidDaihonWordRange, resolveDaihonFocusRowId } from '../../common/daihon-focus-target';
import { installDaihonFocusPulseStyle, triggerFocusPulse } from '../../common/daihon-focus-pulse-style';
import { AkariProjectService } from 'akari-project/lib/common/akari-project-protocol';
import { QuickPickService } from '@theia/core/lib/common/quick-pick-service';
import { PreferenceScope, PreferenceService } from '@theia/core/lib/common/preferences';
import { AkariTranscribeDialog, listenTranscribeRange } from './akari-transcribe-dialog';
import { AkariDaihonCutDialog } from './akari-daihon-cut-dialog';
import { isMissingDaihonFile, retryDaihonRead } from './daihon-read-retry';
import { collectDaihonCutCandidates, handEditedLines, type DaihonCutCandidate, type DaihonCutSource } from '../../common/daihon-cut-candidates';
import { cutCandidateContext } from '../../common/daihon-cut-context';
import { isCaptionVideo, selectCaptionSources, type CaptionSource } from '../../common/caption-source-eligibility';
import {
    duplicateSpeechPairs, rowSourceDotColor, rowSourceIds, sourceBadgeColors, sourceBadgeName,
    sourceRowVisible, toggleSourceId, visibleSourceIds
} from '../../common/daihon-source-badges';
import { nextCaptionNotices } from '../../common/caption-notice-state';
import {
    captionsButtonLabel,
    captionsRetimeHistoryLabel,
    captionsRetimeLine,
    captionsRetimeMovedWords,
    daihonHistoryService
} from '../../common/captions-button';
import URI from '@theia/core/lib/common/uri';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { cutMotionReferencePaths } from '@akari-video/edit-store';
import { CommandService, MessageService } from '@theia/core/lib/common';
import { BaseWidget, ApplicationShell, OpenerService, open } from '@theia/core/lib/browser';
import { FileStat } from '@theia/filesystem/lib/common/files';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { channelPeopleLocation, mergeSpeakerDictionary, orderChannelPeople, parseChannelPeople,
    type ChannelPerson } from '../../common/channel-people-reader';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import { Message } from '@theia/core/shared/@lumino/messaging';
import {
    buildCaptionTimelineSegments,
    getCaptionDisplayWordStyle,
    measureCaptionUnits,
    projectLegacyEdit,
    readInternalEdit,
    setCaptionDisplayRowStyle,
    setCaptionDisplayWordStyle,
    splitCaptionFragments,
    TEXTSTYLE_CATALOG,
    projectFileContentHash,
    captionEmphasisOverlapsRange,
    type CaptionDisplayPolicy,
    type TimelineSegment
} from '@akari-video/edit-store';
import { canRestoreCutRange } from '@akari-video/edit-store';
import { deriveDaihonCutSpans, restoreImpact, sameCutSpanIdentity, type DaihonCutSpan } from '../../common/daihon-cut-spans';
import { AkariAnnotationsService, type CaptionCommandResult, type EditHistoryEntry } from 'akari-annotations/lib/common/akari-annotations-protocol';
import { captionCommandHistory } from 'akari-annotations/lib/browser/caption-command-history';
import { AkariEditHistoryService } from 'akari-annotations/lib/browser/akari-edit-history-service';
import { daihonCaptionEditKey } from '../../common/daihon-caption-edit-key';
import { DaihonCaptionEditSession, seedDaihonCaptionEdit } from '../../common/daihon-caption-edit-session';
import { DaihonCaptionEditQueue, DaihonCaptionInput, DaihonReloadQueue, decideDaihonCaptionEdit,
    shouldReloadDaihonChanges } from '../../common/daihon-caption-edit-queue';
import { parseCaptions, type Caption } from '../caption-store';
import { shouldAutoScroll } from '../../common/daihon-autoscroll';
import { selectionScrollTop } from './selection-reveal';
import { rowIssues, summarizeQc } from '../../common/daihon-qc';
import { shouldUseKaraokeWords } from '../../common/karaoke-words';
import { changedWordPresetRowIds, planDaihonUpdate, planHighlight } from '../../common/daihon-reconcile';
import { certainFragmentOverflow, DaihonFragmentCache, type DaihonFragmentResult } from '../../common/daihon-fragment-cache';
import {
    buildDaihonRows,
    type DaihonCaptionLike,
    type DaihonRow
} from '../../common/daihon-row-model';
import { addScriptLine, firstCaptionAfter, formatScriptTime, nextScriptMemoId, parseScriptLines, readScriptLines,
    removeScriptLine, toggleScriptPlanDone, updateScriptLine, type ScriptDocument, type ScriptLine
} from '../../common/daihon-script-lines';
import { outputToSource, resolveCurrent, sourceToOutput, sourceToOutputForSource, type DaihonHighlight } from '../../common/daihon-time-map';
import { groupSourceRows, normalizeSourceGroupState, shouldAutoExpandPlayback,
    sourceGroupStorageKey, type SourceGroup } from '../../common/daihon-source-groups';
import {
    applyDragRange,
    applySelectionClick,
    clearSelection,
    EMPTY_SELECTION,
    planRowClick,
    planSelectionUpdate,
    pruneSelection,
    selectedRowIds,
    selectionSyncPayload,
    selectAll,
    type DaihonSelection
} from '../../common/daihon-selection';
import { normalizeFillerWord } from '../../common/daihon-filler';
import { expandCaptionRangeToAdjacentWhitespace, wordSelectionToCaptionRange } from '../../common/daihon-word-caption-range';
import { captionNoticeTexts } from '../../common/daihon-caption-notices';
import { changedWordMarkRows, readableWordMarkColor } from '../../common/daihon-word-mark-color';
import { settleCaptionCommand } from '../../common/caption-command-outcome';
import { clampRowCutRange, normalizeCutRanges, type DaihonCutRange } from '../../common/daihon-cut-plan';
import { assessCutOutcome } from '../../common/daihon-cut-outcome';
import {
    CUT_RANGE_PAD_SEC,
    CUT_RANGE_MAGNET_TOL_SEC,
    clampCutRange,
    cutRangeIsSpeech,
    cutRangeMagnets,
    cutRangePreviewSpans,
    cutRangeRatio,
    cutRangeReadout,
    cutRangeTicks,
    cutRangeTime,
    cutRangeWaveWindow,
    cutRangeWindow,
    cutRangeWindowBounds,
    cutRangeWordBands,
    cutRangeWordIntrusion,
    cutRangeZoomSpan,
    defaultCutRange,
    moveCutRangeEdge,
    resampleCutRangePeaks,
    snapToMagnet,
    type DaihonCutRangeBand,
    type DaihonCutRangeSelection,
    type DaihonCutRangeTarget,
    type DaihonCutRangeWindow
} from '../../common/daihon-cut-range';
import { neighborWordsForRow } from '../../common/daihon-neighbor-words';
import {
    DAIHON_SILENCE_DEFAULTS,
    DAIHON_SILENCE_DETECT_DEFAULTS,
    parseSilenceSpans,
    rowGapsWithSilences,
    silencesInWindow,
    type DaihonRowGap,
    type DaihonSilenceSpan
} from '../../common/daihon-silence';
import { orderPresetsForPicker, presetCardStyle } from '../../common/daihon-preset-card';
import { clampDockHeight, dockActions, dockLookState, dockTabs, isDaihonCompositionStart,
    isPrintableDaihonKey, lookPatch, readDockHeight, rowDockTitle, selectedDaihonEdit, wordSelectionHeading,
    shouldCloseDockOnEscape, shouldRefreshLookDock, type DockKind, type DockLookState, type DockTab, type LookField } from '../../common/daihon-dock';
import {
    addWordRange, extendWordRange, normalizeWordRanges, removeWordRange, wordRangeSummary, wordsOf,
    type DaihonWordRange
} from '../../common/daihon-word-selection';
import { matchWordDoublePress, type DaihonWordPress } from '../../common/daihon-word-double-click';
import { stringifyEditV2, updateItem, updateItemDurationAndShiftFollowing } from 'akari-annotations/lib/common/edit-v2-mutations';
import {
    fragmentBoundaries,
    freezeAndRemoveCaptionBoundary,
    setCaptionDisplayFragmentsInSource,
    toggleFragmentBoundaryAtOffset
} from './daihon-caption-surgery';
import { openWordContextMenu, wordContextMenuGroups, type WordMenuAction } from './daihon-word-context-menu';
import { nextDaihonCaptionId } from '../../common/daihon-caption-id';
import { captionRecordingsFromEdit, recordedBadge, type CaptionRecording } from '../../common/daihon-recordings';
import { canMergeRows, canSplitRow, splitWordBoundaries } from '../../common/daihon-split-merge';
import { insertWordIntoText } from '../../common/daihon-word-insert';
import {
    placeUnrecognized,
    type DaihonUnrecognizedSpan,
    type PlacedUnrecognized
} from '../../common/daihon-unrecognized';
import {
    daihonDisplayPolicyForWrite,
    readDaihonDisplayKnobs,
    readDaihonShowBreaks,
    type DaihonDisplayKnobs
} from '../../common/daihon-display-knobs';
import { readCaptionShape } from '../../common/caption-shape';
import { activeDaihonFragment } from '../../common/daihon-fragment-highlight';
import {
    parseSpeakerDictionary, speakerColorMap, speakerLabel, type SpeakerDictionary
} from './daihon-speaker-chips';
import { groupTokensIntoWords, selectableCaptionWords, type DaihonWordUnit } from '../../common/daihon-word-units';
import {
    DAIHON_GEAR_ANIM_PRESETS,
    gearSpeechTrimSeconds,
    gearSpeechWindow,
    planSpeechTightApply,
    readDisplayTiming,
    readGearAnimationId,
    type DaihonDisplayTiming
} from '../../common/daihon-gear';

const PREVIEW_PLAYBACK_TICK_EVENT = 'akari.preview.playbackTick';
const DAIHON_UNSAVED_NOTICE = t('transcript.akariDaihonWidget.ui.couldNotSaveCaptionTextStillHereNextSaveError');
const DAIHON_SELECTION_CHANGED_EVENT = 'akari.daihon.selectionChanged';
const DAIHON_WORD_SELECTION_CHANGED_EVENT = 'akari.daihon.wordSelectionChanged';
const TIMELINE_SELECT_CAPTIONS_COMMAND_ID = 'akari.timeline.selectCaptions';
const PREVIEW_CAPTION_SELECTED_EVENT = 'akari.preview.captionSelected';
const INSPECTOR_OPEN_COMMAND_ID = 'akari.inspector.open';
const SELECTION_ALT_ALL_EVENT = 'akari.selection.altAll';
const ENSURE_PREVIEW_VISIBLE_COMMAND_ID = 'akari.preview.ensureVisible';
const SEEK_OUTPUT_PREVIEW_COMMAND_ID = 'akari.preview.seekOutput';
const TOGGLE_PREVIEW_PLAYBACK_COMMAND_ID = 'akari.preview.togglePlayback';
const MIN_WORD_INSERT_GAP_SEC = 0.1;
const DAIHON_WORD_UNIT_PREFERENCE = 'akari.daihon.wordUnit';
const DAIHON_SHOW_BREAKS_PREFERENCE = 'akari.daihon.showBreaks';
const DAIHON_SHOW_CUT_MARKS_PREFERENCE = 'akari.daihon.showCutMarks';
const DAIHON_SHOW_SCRIPT_LINES_PREFERENCE = 'akari.daihon.showScriptLines';
const DAIHON_SILENCE_MIN_PREFERENCE = 'akari.daihon.silenceMin';
const DAIHON_SILENCE_KEEP_PREFERENCE = 'akari.daihon.silenceKeep';
const DAIHON_ATTACHMENT_MODE_PREFERENCE = 'akari.daihon.attachmentMode';
const DAIHON_HIDDEN_SOURCES_PREFERENCE = 'akari.daihon.hiddenSources';
const FOCUS_TIMELINE_ITEM_COMMAND_ID = 'akari.timeline.focusItem';
const INTERACTIVE_SELECTOR = '.akari-daihon-placed-bar, .akari-daihon-placed-tag, .akari-daihon-speaker, button.akari-daihon-tc, button.akari-daihon-duplicate, .akari-daihon-word, .akari-daihon-word-unk, input, .akari-daihon-badge-recorded, .akari-daihon-badge-qc, .akari-daihon-gapchip, button.akari-daihon-cut, button.akari-daihon-split, button.akari-daihon-gear, .akari-daihon-splitmark, .akari-daihon-gapzone, .akari-daihon-gapdraft, .akari-daihon-word-filler, button.akari-daihon-silence, button.akari-daihon-tpl, .akari-daihon-tplcard, .akari-daihon-cutcell, .akari-daihon-cutrange, .akari-daihon-pop, .akari-daihon-minitl, .akari-daihon-wgap, .akari-daihon-wordbar, .akari-daihon-wordcm, .akari-daihon-slash';
const ROW_BUTTON_FOCUS_SELECTOR = '.akari-daihon-row-head > button.akari-daihon-speaker, .akari-daihon-row-head > button.akari-daihon-tc, .akari-daihon-row-head > button.akari-daihon-cut, .akari-daihon-row-head > button.akari-daihon-split, .akari-daihon-row-head > button.akari-daihon-gear';

interface PreviewPlaybackTick {
    videoUri?: string;
    time?: number;
    playing?: boolean;
}

interface RowElements {
    root: HTMLDivElement;
    words: HTMLSpanElement[];
}

interface EditingState {
    id: string;
    input: HTMLInputElement;
    original: string;
    cancelled: boolean;
    committing: boolean;
    session?: DaihonCaptionInput;
    before?: Promise<string>;
    lifecycle?: DaihonCaptionEditSession;
}

interface RowDragState {
    anchorId: string;
    targetId: string;
    moved: boolean;
}

interface CaptionExtras {
    displayFragments?: string[];
    hasDisplayFragments?: boolean;
    timeDomain?: 'source' | 'output';
    unrecognized?: DaihonUnrecognizedSpan[];
    stylePreset?: string;
    displayTiming?: DaihonDisplayTiming;
    animationInId?: string | null;
}

type SelectedCaptionSource = { id: string; text: string; display_text?: string; start: number; end: number;
    src?: string; words?: Array<{ text: string; start: number; end: number }>;
    runs?: Array<{ from: number; to: number }> };
type SelectedCaptionRoot = SelectedCaptionSource[] | { captions: SelectedCaptionSource[];
    emphasis_words?: Array<{ src?: string; t_start: number; t_end: number; word: string }> };

type CutRangeEditorTarget =
    | { kind: 'silence'; gap: DaihonRowGap }
    | { kind: 'word'; from: number; to: number; label: string };

type CutRangeWithReason = DaihonCutRange & { reason?: 'silence' | 'word' };

interface CutRangeEdit {
    range: CutRangeWithReason;
}

interface CutEntry {
    rowId: string;
    range: CutRangeWithReason;
    target?: CutRangeEditorTarget;
    source?: 'wholeRow';
}

interface DaihonCandidateBar {
    title: string;
    target: DaihonCutCandidate;
    actions: Array<{ label: string; run: () => void; keepOpen?: boolean; disabledReason?: string }>;
}

const PLACED_TEXT_COLORS = [
    'var(--theia-akariTheme-placedTextBlue, #38bdf8)',
    'var(--theia-akariTheme-placedTextOrange, #fb923c)',
    'var(--theia-akariTheme-placedTextViolet, #a78bfa)',
    'var(--theia-akariTheme-placedTextGreen, #34d399)',
    'var(--theia-akariTheme-placedTextPink, #f472b6)',
    'var(--theia-akariTheme-placedTextCyan, #22d3ee)',
    'var(--theia-akariTheme-placedTextYellow, #facc15)',
    'var(--theia-akariTheme-placedTextRed, #f87171)',
];

const STYLE_ID = 'akari-daihon-widget-style';
const STYLE = `
.akari-daihon-widget { background:var(--theia-editor-background); color:var(--akari-ink, var(--theia-foreground)); display:flex; flex-direction:column; height:100%; overflow:hidden; position:relative; }
.akari-daihon-head { display:flex; align-items:center; gap:3px; padding:7px 6px; border-bottom:1px solid var(--akari-line-inner); flex-wrap:nowrap; min-width:0; }
.akari-daihon-head > button { min-width:0; flex:0 0 auto; font-size:12px; padding:5px 4px; white-space:nowrap; }
.akari-daihon-head .akari-daihon-captions { flex:1 1 auto; min-height:0 !important; padding:5px 4px !important; font-size:12px; }
.akari-daihon-head .akari-daihon-cuts { flex:1 1 auto; }
.akari-daihon-source { display:flex; align-items:center; flex-wrap:wrap; gap:6px; min-height:29px; padding:4px 9px; box-sizing:border-box; border-bottom:1px solid var(--akari-line-inner); color:var(--akari-muted); font-size:10px; }
.akari-daihon-source-main { display:flex; align-items:center; gap:6px; width:100%; min-width:0; white-space:nowrap; }
.akari-daihon-source-chips { display:flex; flex-wrap:wrap; gap:6px; width:100%; }
.akari-daihon-source-chips[hidden] { display:none; }
.akari-daihon-source-toggle,.akari-daihon-source-all { border:0; background:transparent; color:var(--akari-muted); font:inherit; cursor:pointer; padding:2px 3px; white-space:nowrap; }
.akari-daihon-source-toggle:hover,.akari-daihon-source-all:hover { color:var(--akari-ink); }
.akari-daihon-source-toggle { display:inline-flex; align-items:center; gap:4px; }
.akari-daihon-source-arrow,.akari-daihon-source-toggle-arrow { display:inline-flex; align-items:center; justify-content:center; flex:none; width:14px; font-size:15px; line-height:1; color:var(--akari-muted); }
.akari-daihon-source-lines { margin-left:4px; }
.akari-daihon-source-name { min-width:0; overflow:hidden; text-overflow:ellipsis; color:var(--akari-ink, var(--theia-foreground)); }
.akari-daihon-source-chip { display:inline-flex; align-items:center; gap:5px; max-width:100%; border:1px solid var(--akari-line); border-radius:999px; padding:2px 7px; background:transparent; color:var(--akari-ink, var(--theia-foreground)); font:inherit; cursor:pointer; }
.akari-daihon-source-chip[aria-pressed="false"] { opacity:.35; }
.akari-daihon-source-chip.untranscribed { opacity:.7; border-style:dashed; }
.akari-daihon-source-chip.untranscribed .akari-daihon-source-dot { background:transparent; border:1px solid var(--daihon-source-color); box-sizing:border-box; }
.akari-daihon-source-chip:disabled { cursor:default; }
.akari-daihon-source-chip-name { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.akari-daihon-source-dot { display:inline-block; flex:none; width:8px; height:8px; border-radius:50%; background:var(--daihon-source-color); }
.akari-daihon-source-chip-done { color:var(--akari-muted); }
.akari-daihon-source .grow { flex:1; }
.akari-daihon-source label { display:flex; align-items:center; gap:2px; flex:none; cursor:pointer; }
.akari-daihon-source input { margin:0; accent-color:var(--akari-accent); }
.akari-daihon-actionbar { display:none; align-items:center; flex-wrap:wrap; gap:4px; padding:7px 8px; min-width:0; width:100%; box-sizing:border-box; border-top:1px solid var(--akari-line); background:var(--akari-card); font-size:12px; line-height:1.4; flex:none; }
.akari-daihon-actionbar.visible { display:flex; }
.akari-daihon-actionbar strong { color:var(--akari-accent); flex:none; white-space:nowrap; }
.akari-daihon-actionbar button { flex:none; border:1px solid var(--akari-line); border-radius:4px; background:var(--akari-elevated); color:var(--akari-ink, var(--theia-foreground)); padding:3px 7px; font:inherit; white-space:nowrap; cursor:pointer; }
.akari-daihon-actionbar button:hover { border-color:var(--akari-accent); }
.akari-daihon-actionbar button:disabled { opacity:.45; cursor:default; }
.akari-daihon-actionbar .close { margin-left:auto; }
.akari-daihon-title { visibility:hidden; font-weight:700; font-size:13px; white-space:nowrap; }
.akari-daihon-count { font-size:10px; color:var(--akari-muted); font-family:"JetBrains Mono",ui-monospace,monospace; white-space:nowrap; }
.akari-daihon-spacer { flex:1; }
.akari-daihon-qc { font-size:10.5px; font-weight:700; border-radius:999px; padding:1px 9px; white-space:nowrap; background:none; cursor:pointer; }
.akari-daihon-qc.ok { color:color-mix(in srgb, #6fdc9f 40%, var(--akari-ink, var(--theia-foreground))); border:1px solid rgba(111,220,159,.35); }
.akari-daihon-qc.warn { color:color-mix(in srgb, #f0b45a 40%, var(--akari-ink, var(--theia-foreground))); border:1px solid rgba(240,180,90,.45); }
.akari-daihon-qc[aria-pressed="true"] { background:var(--theia-akariTheme-accentTint); border-color:var(--akari-accent); }
.akari-daihon-rows-region { position:relative; flex:1; min-height:0; overflow:hidden; }
.akari-daihon-rows { overflow-y:auto; padding:3px 5px 14px; height:100%; box-sizing:border-box; scroll-behavior:smooth; user-select:none; }
.akari-daihon-rows input { user-select:text; }
.akari-daihon-empty { color:var(--akari-muted); font-size:12px; line-height:1.6; padding:24px 16px; text-align:center; }
.akari-daihon-row { position:relative; border-left:3px solid transparent; border-radius:5px; padding:3px 7px 4px 8px; margin:1px 0; transition:background .12s,border-color .12s; }
.akari-daihon-kind { font-size:9px; font-weight:700; border:1px solid var(--akari-line); border-radius:4px; padding:0 5px; color:var(--akari-muted); white-space:nowrap; }
.akari-daihon-row > .akari-daihon-row-head > .akari-daihon-kind { display:none; }
.akari-daihon-rows.show-script-lines .akari-daihon-row > .akari-daihon-row-head > .akari-daihon-kind { display:inline-flex; }
.akari-daihon-script-line { border-left:3px solid var(--akari-accent); border-radius:5px; padding:5px 8px; margin:2px 0; cursor:pointer; background:var(--akari-card); }
.akari-daihon-script-line[data-kind="memo"] { border-left-color:#f0b45a; }
.akari-daihon-script-line:hover { background:var(--akari-elevated); }
.akari-daihon-script-line .akari-daihon-row-head { align-items:center; }
.akari-daihon-script-line .akari-daihon-row-text { display:block; padding:2px 0; overflow-wrap:anywhere; }
.akari-daihon-script-line.is-done .akari-daihon-row-text { opacity:.6; text-decoration:line-through; }
.akari-daihon-script-line button { color:inherit; font:inherit; cursor:pointer; }
.akari-daihon-script-line .akari-daihon-script-menu { margin-left:auto; border:0; background:transparent; }
.akari-daihon-script-line input[type="text"] { width:100%; box-sizing:border-box; color:var(--akari-ink); background:var(--akari-elevated); border:1px solid var(--akari-accent); font:inherit; }
.akari-daihon-row:hover { background:var(--akari-card); }
.akari-daihon-row.active { background:color-mix(in srgb, #53d1bc 10%, transparent); }
.akari-daihon-row.selected { outline:1px solid var(--akari-accent); background:var(--theia-akariTheme-accentTint); }
.akari-daihon-row.selected .akari-daihon-row-head::before { content:"✓"; color:var(--akari-accent); font-size:9px; font-weight:700; margin-right:2px; }
.akari-daihon-row.selected.active { box-shadow:none; }
.akari-daihon-row.placed-drop-target { outline:1px solid var(--akari-accent); background:var(--theia-akariTheme-accentTint); }
.akari-daihon-row.qc-hidden { display:none; }
.akari-daihon-row.speaker-hidden { display:none; }
.akari-daihon-row.source-hidden { display:none; }
.akari-daihon-gapzone.source-hidden { display:none; }
.akari-daihon-row.source-collapsed,.akari-daihon-gapzone.source-collapsed,.akari-daihon-gapdraft.source-collapsed { display:none; }
.akari-daihon-source-heading { display:flex; align-items:center; gap:6px; width:100%; min-width:0; border:0; border-bottom:1px solid var(--akari-line); background:transparent; color:var(--akari-ink); font:inherit; font-size:11px; text-align:left; padding:5px 8px; cursor:pointer; }
.akari-daihon-source-heading:hover { background:var(--akari-card); }
.akari-daihon-source-heading-name { min-width:0; flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.akari-daihon-source-heading-meta { color:var(--akari-muted); white-space:nowrap; }
.akari-daihon-source-heading.filter-hidden { display:none; }
.akari-daihon-row.iscut { opacity:.5; cursor:pointer; }
.akari-daihon-row.iscut .akari-daihon-row-text { text-decoration:line-through; text-decoration-color:rgba(255,143,115,.7); text-decoration-thickness:2px; }
.akari-daihon-word.iscut, .akari-daihon-gapchip.iscut { color:var(--akari-bad, var(--theia-errorForeground)) !important; text-decoration:line-through !important; text-decoration-color:var(--akari-bad, var(--theia-errorForeground)); text-decoration-thickness:2px; cursor:pointer; }
.akari-daihon-word-unk.iscut { opacity:.45; text-decoration:line-through; cursor:pointer; }
.akari-daihon-toast-stack { position:absolute; bottom:var(--akari-daihon-toast-bottom, 36px); left:12px; right:12px; z-index:41; display:flex; flex-direction:column-reverse; gap:6px; max-height:calc(100% - var(--akari-daihon-toast-bottom, 36px) - 12px); overflow-y:auto; }
.akari-daihon-toast { flex:none; padding:8px 10px; background:var(--akari-card); border:1px solid var(--akari-line-inner); border-radius:6px; box-shadow:0 6px 20px #0008; font-size:12px; }
.akari-daihon-toast.error { border-color:var(--theia-errorForeground); }
.akari-daihon-toast button { margin-left:8px; border:0; background:none; color:var(--theia-akariTheme-accentLight); cursor:pointer; }
.akari-daihon-row.saving { opacity:.65; pointer-events:none; }
.akari-daihon-row.unsaved { outline:1px solid var(--theia-errorForeground); }
.akari-daihon-row.unsaved .akari-daihon-row-text::after { content:'__AKARI_UNSAVED__'; color:var(--theia-errorForeground); font-size:10px; }
.akari-daihon-row-head { display:flex; align-items:center; gap:6px; margin:0; min-height:15px; }
.akari-daihon-duplicate { border:1px dashed rgba(240,180,90,.45); border-radius:4px; padding:0 5px; background:transparent; color:color-mix(in srgb, #f0b45a 40%, var(--akari-ink, var(--theia-foreground))); font-size:9px; cursor:pointer; white-space:nowrap; }
.akari-daihon-row.duplicate-flash { background:color-mix(in srgb, #f0b45a 22%, transparent); }
.akari-daihon-row-head > .akari-daihon-cut,.akari-daihon-row-head > .akari-daihon-split,.akari-daihon-row-head > .akari-daihon-gear { visibility:hidden; }
.akari-daihon-row:hover .akari-daihon-row-head > .akari-daihon-cut,.akari-daihon-row:hover .akari-daihon-row-head > .akari-daihon-split,.akari-daihon-row:hover .akari-daihon-row-head > .akari-daihon-gear,.akari-daihon-row.selected .akari-daihon-row-head > .akari-daihon-cut,.akari-daihon-row.selected .akari-daihon-row-head > .akari-daihon-split,.akari-daihon-row.selected .akari-daihon-row-head > .akari-daihon-gear,.akari-daihon-row:focus-within .akari-daihon-row-head > .akari-daihon-cut,.akari-daihon-row:focus-within .akari-daihon-row-head > .akari-daihon-split,.akari-daihon-row:focus-within .akari-daihon-row-head > .akari-daihon-gear { visibility:visible; }
.akari-daihon-speaker { font-size:9px; font-weight:700; line-height:1.35; border:1px solid; border-radius:999px; padding:0 6px; cursor:pointer; white-space:nowrap; }
.akari-daihon-tc { font-family:"JetBrains Mono",ui-monospace,monospace; font-size:8.5px; letter-spacing:-.02em; color:var(--akari-muted); background:none; border:none; padding:0 1px; cursor:pointer; font-variant-numeric:tabular-nums; line-height:1.3; white-space:nowrap; }
.akari-daihon-tc:hover { color:color-mix(in srgb, #53d1bc 40%, var(--akari-ink, var(--theia-foreground))); }
.akari-daihon-badge-edited { font-size:9.5px; font-weight:700; color:color-mix(in srgb, #7fe7d3 40%, var(--akari-ink, var(--theia-foreground))); border:1px solid rgba(83,209,188,.4); border-radius:4px; padding:0 5px; white-space:nowrap; }
.akari-daihon-badge-recorded { font-size:9.5px; font-weight:700; color:color-mix(in srgb, var(--akari-accent) 55%, var(--akari-ink, var(--theia-foreground))); border:1px solid color-mix(in srgb, var(--akari-accent) 45%, transparent); border-radius:4px; padding:0 5px; white-space:nowrap; background:transparent; cursor:pointer; }
.akari-daihon-badge-recorded.is-stale { color:color-mix(in srgb, #f0b45a 40%, var(--akari-ink, var(--theia-foreground))); border-color:rgba(240,180,90,.45); }
.akari-daihon-badge-tpl { font-size:9px; font-weight:700; color:color-mix(in srgb, #c9b8ff 40%, var(--akari-ink, var(--theia-foreground))); border:1px solid rgba(183,165,255,.4); border-radius:4px; padding:0 5px; }
.akari-daihon-badge-qc { font-size:9.5px; font-weight:700; color:color-mix(in srgb, #f0b45a 40%, var(--akari-ink, var(--theia-foreground))); border:1px solid rgba(240,180,90,.45); border-radius:4px; padding:0 5px; white-space:nowrap; }
.akari-daihon-row-text { font-size:13px; line-height:1.55; letter-spacing:.005em; cursor:text; }
.akari-daihon-word { border-radius:4px; padding:1px 1px; cursor:pointer; color:var(--akari-muted); transition:color .1s,background .1s; }
.akari-daihon-row.active .akari-daihon-word { color:var(--akari-muted); }
.akari-daihon-word.past { color:var(--akari-ink, var(--theia-foreground)); }
.akari-daihon-row:not(.active) .akari-daihon-word.seen { color:var(--akari-ink, var(--theia-foreground)); }
.akari-daihon-word.now { color:var(--theia-akariTheme-accentLight); background:var(--theia-akariTheme-accentTint); box-shadow:inset 0 -2px 0 var(--theia-akariTheme-accentLight); }
.akari-daihon-word:hover { background:rgba(83,209,188,.15); color:var(--akari-ink, var(--theia-foreground)); }
.akari-daihon-word.wordsel { background:var(--theia-akariTheme-accentTint); color:var(--akari-ink, var(--theia-foreground)); }
.akari-daihon-word[data-emphasis-preset] { text-decoration:underline solid rgba(83,209,188,.75) 1.5px; text-underline-offset:3px; }
.akari-daihon-word[data-emphasis-preset][data-readable-color] { color:var(--daihon-word-preset-color); }
.akari-daihon-row .akari-daihon-word[data-emphasis-preset][data-mark-background] { background:var(--daihon-word-preset-bg); color:var(--daihon-word-preset-color, var(--akari-ink, var(--theia-foreground))); border-radius:3px; text-decoration:none; }
.akari-daihon-word[data-emphasis-preset].wordsel { outline:2px solid var(--theia-akariTheme-accentLight); outline-offset:1px; }
.akari-daihon-word[data-emphasis-preset].now { box-shadow:inset 0 -2px var(--theia-akariTheme-accentLight); }
.akari-daihon-wgap { display:inline-block; width:6px; height:1.5em; margin:0 -3px; vertical-align:middle; position:relative; cursor:pointer; }
.akari-daihon-wgap::after { content:"⊕"; display:none; position:absolute; left:-5px; top:-12px; color:var(--theia-akariTheme-accentLight); font-size:12px; z-index:2; }
.akari-daihon-wgap:hover::after { display:block; }
.akari-daihon-slash { color:color-mix(in srgb, #53d1bc 40%, var(--akari-ink, var(--theia-foreground))); font-weight:700; margin:0 3px; opacity:.8; cursor:pointer; user-select:none; position:relative; z-index:3; }
.akari-daihon-slash.auto { color:var(--akari-muted); font-weight:500; opacity:.48; }
.akari-daihon-slash.manual { color:color-mix(in srgb, #53d1bc 40%, var(--akari-ink, var(--theia-foreground))); opacity:1; }
.akari-daihon-word.nowfrag { background:rgba(83,209,188,.16); box-shadow:inset 0 -2px #53d1bc; border-radius:3px; }
.akari-daihon-badge-breaklock { font-size:9px; color:color-mix(in srgb, #7fe7d3 40%, var(--akari-ink, var(--theia-foreground))); border:1px solid rgba(83,209,188,.38); border-radius:999px; padding:0 6px; white-space:nowrap; }
.akari-daihon-display { background:var(--akari-elevated); border:1px solid var(--akari-line); color:var(--akari-ink, var(--theia-foreground)); border-radius:4px; font-size:10px; padding:1px 7px; cursor:pointer; white-space:nowrap; }
.akari-daihon-display:hover { color:var(--akari-ink, var(--theia-foreground)); border-color:var(--akari-accent); }
.akari-daihon-more { background:var(--akari-elevated); border:1px solid var(--akari-line); color:var(--akari-ink, var(--theia-foreground)); border-radius:4px; font-size:10px; padding:1px 7px; cursor:pointer; white-space:nowrap; }
.akari-daihon-more:hover { color:var(--akari-ink, var(--theia-foreground)); border-color:var(--akari-accent); }
.akari-daihon-history { background:var(--akari-elevated); border:1px solid var(--akari-line); color:var(--akari-ink, var(--theia-foreground)); border-radius:4px; font-size:10px; padding:1px 7px; cursor:pointer; white-space:nowrap; }
.akari-daihon-history:hover { color:var(--akari-ink, var(--theia-foreground)); border-color:var(--akari-accent); }
.akari-daihon-historylist { gap:0; padding:1px 3px 3px; }
.akari-daihon-historyrow { border-top:1px solid var(--akari-line-inner); padding:7px 4px; }
.akari-daihon-historyrow:first-child { border-top:0; }
.akari-daihon-historymeta { display:flex; align-items:center; gap:6px; min-width:0; }
.akari-daihon-historylabel { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:12px; color:var(--akari-ink, var(--theia-foreground)); }
.akari-daihon-historytime { color:var(--akari-muted); font-size:9.5px; white-space:nowrap; }
.akari-daihon-historyfiles { display:flex; gap:4px; margin-top:4px; }
.akari-daihon-historychip { color:var(--akari-muted); background:var(--akari-card); border:1px solid var(--akari-line); border-radius:999px; padding:0 6px; font-size:9px; }
.akari-daihon-historyrow button.akari-daihon-historyrestore { margin-top:5px; width:100%; padding:4px 7px; color:color-mix(in srgb, #7fe7d3 40%, var(--akari-ink, var(--theia-foreground))); background:color-mix(in srgb, #53d1bc 10%, transparent); border:1px solid color-mix(in srgb, #53d1bc 35%, transparent); text-align:center; }
.akari-daihon-historyempty { color:var(--akari-muted); padding:14px 8px; text-align:center; font-size:11px; }
.akari-daihon-displaygroup { padding:4px 6px; display:flex; flex-direction:column; gap:5px; }
.akari-daihon-displaylabel { color:var(--akari-muted); font-size:10.5px; }
.akari-daihon-displayrange { display:grid; grid-template-columns:1fr auto; align-items:center; gap:8px; }
.akari-daihon-displayrange input { width:100%; accent-color:#53d1bc; }
.akari-daihon-displayvalue { color:var(--akari-ink, var(--theia-foreground)); font-family:"JetBrains Mono",monospace; font-size:11px; min-width:28px; text-align:right; }
.akari-daihon-segments { display:flex; gap:3px; }
.akari-daihon-segments button { flex:1; text-align:center; border:1px solid var(--akari-line); background:var(--akari-elevated); padding:4px 6px; }
.akari-daihon-segments button.selected { color:color-mix(in srgb, #7fe7d3 40%, var(--akari-ink, var(--theia-foreground))); border-color:#53d1bc; background:rgba(83,209,188,.1); }
.akari-daihon-segments button:disabled { opacity:.38; cursor:not-allowed; }
.akari-daihon-customlines { width:52px; box-sizing:border-box; background:var(--akari-card); color:var(--akari-ink, var(--theia-foreground)); border:1px solid var(--akari-line); border-radius:4px; padding:3px 5px; }
.akari-daihon-displaynote { color:var(--akari-muted); font-size:10px; line-height:1.45; padding:2px 6px 5px; }
.akari-daihon-row-edit { display:flex; gap:6px; align-items:center; }
.akari-daihon-row-edit input { flex:1; font:inherit; font-size:15px; background:var(--theia-editor-background); color:var(--akari-ink, var(--theia-foreground)); border:1px solid #53d1bc; border-radius:6px; padding:5px 9px; }
.akari-daihon-row-edit input:focus { outline:none; box-shadow:0 0 0 2px rgba(83,209,188,.25); }
.akari-daihon-word-filler { text-decoration:underline dashed rgba(255,143,115,.85) 1.5px; text-underline-offset:3px; color:color-mix(in srgb, #d9927f 40%, var(--akari-ink, var(--theia-foreground))); }
.akari-daihon-word-redo { text-decoration:underline wavy #b89af5 1.5px; text-underline-offset:3px; cursor:pointer; }
.akari-daihon-word-unk { color:color-mix(in srgb, #b08a5a 40%, var(--akari-ink, var(--theia-foreground))); font-weight:700; letter-spacing:.08em; text-decoration:underline dotted rgba(240,180,90,.8) 1.5px; text-underline-offset:3px; cursor:pointer; }
.akari-daihon-gapchip { display:inline-block; margin-left:6px; padding:0 6px; font-family:"JetBrains Mono",monospace; font-size:9px; color:var(--akari-muted); border:1px dashed var(--akari-line); border-radius:999px; cursor:pointer; vertical-align:1px; }
.akari-daihon-gapchip:hover { color:var(--akari-muted); border-color:var(--akari-line); }
.akari-daihon-cutcell { display:flex; align-items:center; gap:8px; margin:1px 0 1px 8px; padding:1px 7px; border:1px dashed rgba(255,143,115,.35); border-radius:5px; color:color-mix(in srgb, #a05f4f 40%, var(--akari-ink, var(--theia-foreground))); font-size:10px; }
.akari-daihon-cutcell .akari-daihon-rbtn { margin-left:auto; background:none; border:1px solid rgba(255,143,115,.35); color:color-mix(in srgb, #d9927f 40%, var(--akari-ink, var(--theia-foreground))); border-radius:4px; font-size:9.5px; padding:0 6px; cursor:pointer; white-space:nowrap; }
.akari-daihon-cutcell .akari-daihon-rbtn:hover:not(:disabled) { color:color-mix(in srgb, #ffb39e 40%, var(--akari-ink, var(--theia-foreground))); border-color:rgba(255,143,115,.7); }
.akari-daihon-cutcell .akari-daihon-rbtn:disabled { opacity:.42; cursor:not-allowed; }
.akari-daihon-cut,.akari-daihon-split,.akari-daihon-gear,.akari-daihon-silence,.akari-daihon-tpl,.akari-daihon-cuts,.akari-daihon-retime { background:var(--akari-elevated); border:1px solid var(--akari-line); color:var(--akari-ink, var(--theia-foreground)); border-radius:4px; font-size:10px; padding:1px 6px; cursor:pointer; white-space:nowrap; }
.akari-daihon-cut:hover:not(:disabled),.akari-daihon-gear:hover,.akari-daihon-silence:hover,.akari-daihon-tpl:hover,.akari-daihon-cuts:hover,.akari-daihon-retime:hover { color:var(--akari-ink, var(--theia-foreground)); border-color:var(--akari-accent); }
.akari-daihon-cut:hover:not(:disabled) { color:color-mix(in srgb, #ff8f73 40%, var(--akari-ink, var(--theia-foreground))); border-color:rgba(255,143,115,.5); }
.akari-daihon-cut:disabled { opacity:.4; cursor:default; }
.akari-daihon-split:disabled { opacity:.4; cursor:not-allowed; }
.akari-daihon-gapzone { height:8px; margin:-3px 8px; position:relative; cursor:pointer; }
.akari-daihon-gapzone button { display:none; position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); border:1px solid var(--akari-accent-light); border-radius:999px; background:var(--theia-akariTheme-accentTint); color:var(--theia-akariTheme-accentLight); font-size:10px; line-height:15px; width:17px; height:17px; padding:0; }
.akari-daihon-gapzone:hover button { display:block; }
.akari-daihon-gapzone.tight { cursor:default; }
.akari-daihon-gapdraft { display:flex; padding:3px 10px; }
.akari-daihon-gapdraft input { width:100%; background:var(--theia-editor-background); color:var(--akari-ink, var(--theia-foreground)); border:1px solid #53d1bc; border-radius:5px; padding:4px 8px; }
.akari-daihon-splitmark { display:inline-block; position:relative; z-index:4; width:7px; height:1.25em; margin:0 1px; border-left:2px solid var(--theia-akariTheme-accentLight); cursor:col-resize; vertical-align:middle; }
.akari-daihon-splitmark:hover { border-left-color:var(--theia-akariTheme-accentLight); }
.akari-daihon-row.splitting .akari-daihon-wgap { pointer-events:none; }
.akari-daihon-pop { position:fixed; z-index:40; background:var(--akari-card); border:1px solid var(--akari-line); border-radius:8px; padding:6px; display:flex; flex-direction:column; gap:4px; box-shadow:0 10px 30px rgba(0,0,0,.5); min-width:168px; overflow-y:auto; overscroll-behavior:contain; }
.akari-daihon-pop .akari-daihon-pttl { font-size:10.5px; color:var(--akari-muted); padding:2px 6px; }
.akari-daihon-pop button { background:none; border:none; color:var(--akari-ink, var(--theia-foreground)); text-align:left; font:inherit; font-size:12.5px; padding:5px 8px; border-radius:5px; cursor:pointer; }
.akari-daihon-pop button:hover { background:var(--akari-elevated); }
.akari-daihon-pop button.danger { color:color-mix(in srgb, #ff9d84 40%, var(--akari-ink, var(--theia-foreground))); }
.akari-daihon-gearfield { display:flex; align-items:center; gap:7px; padding:2px 6px; }
.akari-daihon-gearlabel { min-width:44px; color:var(--akari-muted); font-size:10.5px; }
.akari-daihon-gearfield select { flex:1; min-width:0; color:var(--akari-ink, var(--theia-foreground)); background:var(--akari-card); border:1px solid var(--akari-line); border-radius:4px; padding:3px 5px; }
.akari-daihon-gearnote { color:var(--akari-muted); font-size:10px; padding:0 6px 3px 57px; }
.akari-daihon-wordbar { flex-direction:row; align-items:center; white-space:nowrap; }
.akari-daihon-wordbar .summary { color:var(--theia-akariTheme-accentLight); font-size:11px; padding:0 6px; }
.akari-daihon-wordcm { min-width:310px; max-height:calc(100vh - 16px); }
.akari-daihon-wordcm .akari-daihon-cmitems { display:flex; flex-direction:column; }
.akari-daihon-wordcm button.disabled { opacity:.48; }
.akari-daihon-cmaccel { float:right; margin-left:18px; color:var(--akari-muted); }
.akari-daihon-cmnote { color:var(--akari-muted); font-size:10px; padding:0 6px 3px; }
.akari-daihon-cmpresets { display:grid; grid-template-columns:repeat(5,1fr); gap:4px; }
.akari-daihon-cmpresets button { border:1px solid var(--akari-line); background:var(--akari-card); padding:7px 3px; font-size:10px; text-align:center; }
.akari-daihon-cmcolors { display:flex; gap:5px; }
.akari-daihon-cmcolors button { font-size:0; width:22px; height:22px; border-radius:50%; background:currentColor; }
.akari-daihon-pop button.primary { background:color-mix(in srgb, #53d1bc 10%, transparent); border:1px solid color-mix(in srgb, #53d1bc 35%, transparent); color:color-mix(in srgb, #7fe7d3 40%, var(--akari-ink, var(--theia-foreground))); border-radius:5px; }
.akari-daihon-pop .akari-daihon-fieldrow { display:flex; gap:6px; align-items:center; font-size:12px; padding:2px 6px; color:var(--akari-ink, var(--theia-foreground)); }
.akari-daihon-pop .akari-daihon-fieldrow input { width:52px; font:inherit; font-size:12px; text-align:right; background:var(--theia-editor-background); color:var(--akari-ink, var(--theia-foreground)); border:1px solid var(--akari-line); border-radius:5px; padding:2px 6px; }
.akari-daihon-tplgrid { display:grid; grid-template-columns:1fr 1fr; gap:5px; padding:4px 6px; min-height:0; overflow-y:auto; overscroll-behavior:contain; align-content:start; }
.akari-daihon-tplcard { border:1px solid var(--akari-line); border-radius:7px; padding:6px 8px 5px; cursor:pointer; text-align:center; position:relative; background:var(--akari-card); }
.akari-daihon-tplcard:hover,.akari-daihon-tplcard.selected { border-color:#53d1bc; }
.akari-daihon-tplcard .tprev { display:block; font-size:15px; line-height:1.5; border-radius:4px; padding:2px 4px; }
.akari-daihon-tplcard .tname { display:block; font-size:10px; color:var(--akari-muted); margin-top:3px; }
.akari-daihon-tplcard .crown { position:absolute; top:3px; right:5px; font-size:10px; }
.akari-daihon-tplcard.premium { opacity:.75; }
.akari-daihon-pop .akari-daihon-tplfoot { font-size:10.5px; color:var(--akari-muted); padding:4px 8px 2px; display:flex; }
.akari-daihon-pop .akari-daihon-tplfoot button { width:100%; text-align:center; }
.akari-daihon-minitl { position:relative; height:30px; margin-top:5px; background:var(--theia-editor-background); border:1px solid var(--akari-line-inner); border-radius:5px; overflow:hidden; }
.akari-daihon-minitl .range { position:absolute; top:0; bottom:0; background:rgba(255,143,115,.15); }
.akari-daihon-minitl .hnd { position:absolute; top:0; bottom:0; width:8px; cursor:ew-resize; background:rgba(255,223,77,.75); border-radius:2px; touch-action:none; }
.akari-daihon-minitl .hnd::after { content:""; position:absolute; inset:0 3px; background:rgba(8,9,11,.4); }
.akari-daihon-tl-meta { display:flex; gap:10px; align-items:center; font-size:10px; color:var(--akari-muted); margin-top:3px; }
.akari-daihon-tl-meta .mono2 { font-family:"JetBrains Mono",monospace; font-variant-numeric:tabular-nums; }
.akari-daihon-footer { display:flex; align-items:center; gap:8px; height:26px; min-height:26px; max-height:26px; padding:3px 10px; box-sizing:border-box; border-top:1px solid var(--theia-widget-border); color:var(--theia-descriptionForeground); font-size:11px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.akari-daihon-footer .akari-daihon-display { flex:none; }
.akari-daihon-cutrange { max-height:200px; box-sizing:border-box; overflow:hidden; margin:2px 4px 3px 8px; padding:4px 7px; border:1px solid var(--akari-line); border-radius:7px; background:var(--akari-card); }
.akari-daihon-cutrange .h { display:flex; align-items:baseline; gap:8px; height:16px; color:var(--akari-ink, var(--theia-foreground)); font-size:10px; line-height:16px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.akari-daihon-cutrange .h > span:first-child { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; }
.akari-daihon-cutrange .zoom { display:flex; align-items:center; gap:3px; flex:none; color:var(--akari-muted); }
.akari-daihon-cutrange .zoom button { width:20px; min-width:20px; height:15px; padding:0; line-height:12px; }
.akari-daihon-cutrange .zoom .span { min-width:53px; text-align:center; font-family:"JetBrains Mono",monospace; font-size:8.5px; }
.akari-daihon-cutrange .wave { position:relative; height:110px; border:1px solid var(--akari-line-inner); border-radius:5px; background:var(--theia-editor-background); overflow:hidden; }
.akari-daihon-cutrange canvas { display:block; width:100%; height:110px; }
.akari-daihon-cutrange .bands { position:absolute; z-index:2; left:0; right:0; top:2px; height:15px; pointer-events:none; }
.akari-daihon-cutrange .sils { position:absolute; z-index:1; inset:0; pointer-events:none; }
.akari-daihon-cutrange .sil { position:absolute; top:0; bottom:0; box-sizing:border-box; background:rgba(150,158,172,.22); border-left:1px solid rgba(150,158,172,.5); border-right:1px solid rgba(150,158,172,.5); }
.akari-daihon-cutrange .band { position:absolute; box-sizing:border-box; min-width:1px; padding:0 2px; overflow:hidden; color:var(--akari-muted); background:color-mix(in srgb, var(--akari-card) 78%, transparent); font-size:8.5px; line-height:14px; text-overflow:ellipsis; white-space:nowrap; pointer-events:none; }
.akari-daihon-cutrange .band.tgt { color:color-mix(in srgb, #7fe7d3 40%, var(--akari-ink, var(--theia-foreground))); background:color-mix(in srgb, #53d1bc 16%, var(--akari-card)); font-weight:700; }
.akari-daihon-cutrange .rng { position:absolute; top:0; bottom:0; background:rgba(255,138,91,.16); pointer-events:none; }
.akari-daihon-cutrange .hnd { position:absolute; z-index:3; top:0; bottom:0; width:22px; margin-left:-11px; cursor:ew-resize; background:rgba(255,223,77,.18); border-radius:3px; touch-action:none; }
.akari-daihon-cutrange .hnd::before { content:""; position:absolute; top:0; bottom:0; left:9.5px; width:3px; background:rgba(255,223,77,.9); border-radius:2px; }
.akari-daihon-cutrange .ph { position:absolute; top:0; bottom:0; width:1px; background:#fff; box-shadow:0 0 2px #000; pointer-events:none; }
.akari-daihon-cutrange .ticks { position:relative; height:13px; color:var(--akari-muted); font-family:"JetBrains Mono",monospace; font-size:7px; overflow:hidden; }
.akari-daihon-cutrange .tick { position:absolute; top:0; width:1px; height:4px; background:var(--akari-line); }
.akari-daihon-cutrange .tick.mj { height:7px; background:var(--akari-muted); }
.akari-daihon-cutrange .tick i { position:absolute; top:5px; left:2px; color:var(--akari-muted); font-style:normal; line-height:8px; white-space:nowrap; }
.akari-daihon-cutrange .foot { display:flex; align-items:center; justify-content:flex-end; gap:5px; height:31px; white-space:nowrap; }
.akari-daihon-cutrange .read { flex:0 1 auto; min-width:0; margin-left:auto; overflow:hidden; color:var(--akari-muted); font-family:"JetBrains Mono",monospace; font-size:9px; text-overflow:ellipsis; white-space:nowrap; }
.akari-daihon-cutrange .nowave { margin-right:5px; color:var(--akari-muted); font-family:inherit; }
.akari-daihon-cutrange button { padding:2px 6px; border:1px solid var(--akari-line); border-radius:4px; color:var(--akari-ink, var(--theia-foreground)); background:var(--akari-elevated); font-size:9.5px; cursor:pointer; }
.akari-daihon-cutrange button:hover { color:var(--akari-ink, var(--theia-foreground)); border-color:var(--akari-accent); }
.akari-daihon-cutrange button.primary { color:color-mix(in srgb, #ffb39e 40%, var(--akari-ink, var(--theia-foreground))); border-color:rgba(255,143,115,.55); }
.akari-daihon-row { padding-left:calc(8px + var(--placed-width, 0px)); }
.akari-daihon-placed-columns { position:absolute; left:0; top:0; bottom:0; width:var(--placed-width, 0px); padding:0; display:flex; gap:2px; }
.akari-daihon-rows.has-placed-bars .akari-daihon-row { margin-top:0; margin-bottom:0; }
.akari-daihon-row.has-placed-handle { z-index:2; }
.akari-daihon-rows.has-placed-bars .akari-daihon-gapzone { margin-top:-4px; margin-bottom:-4px; }
.akari-daihon-widget .akari-daihon-placed-bar { position:absolute; top:0; bottom:0; width:4px; min-width:0; padding:0; margin:0; border:0; border-radius:0; background:var(--placed-color); cursor:pointer; opacity:.9; }
.akari-daihon-widget .akari-daihon-placed-bar::before { content:""; position:absolute; inset:0 -5px; }
.akari-daihon-placed-handle { position:absolute; z-index:3; left:-4px; width:12px; height:6px; border-radius:2px; background:var(--theia-editor-foreground, #fff); cursor:ns-resize; touch-action:none; }
.akari-daihon-placed-handle.top { top:-3px; }
.akari-daihon-placed-handle.bot { bottom:-3px; }
.akari-daihon-placed-single { display:inline-block; position:relative; margin-left:14px; }
.akari-daihon-placed-single .akari-daihon-placed-handle { left:-12px; }
.akari-daihon-widget .akari-daihon-placed-tag { display:inline-block; font-family:inherit; font-size:10.5px; line-height:1.6; border:0; border-radius:4px; padding:1px 7px; margin:3px 6px 0 0; color:var(--placed-color); background:color-mix(in srgb, var(--placed-color) 24%, transparent); cursor:pointer; overflow-wrap:anywhere; text-align:left; }
.akari-daihon-widget .akari-daihon-placed-bar.selected { border:0; box-shadow:none; filter:brightness(1.3); opacity:1; }
.akari-daihon-widget .akari-daihon-placed-tag.selected { border:0; box-shadow:0 0 0 1px var(--theia-editor-foreground, #fff); opacity:1; }
.akari-daihon-attachment-mode { display:inline-flex; align-items:center; gap:2px; font-size:12px; white-space:nowrap; }
.akari-daihon-attachment-mode button { font:inherit; border:0; border-radius:4px; padding:2px 5px; color:var(--akari-muted); background:transparent; cursor:pointer; }
.akari-daihon-attachment-mode button.active { color:var(--akari-ink, var(--theia-foreground)); background:var(--akari-card); }
.akari-daihon-attachment-tag { display:inline-flex !important; align-items:center; gap:5px; cursor:grab !important; }
.akari-daihon-attachment-icon { display:inline-grid; place-items:center; width:17px; height:14px; border:1px solid currentColor; border-radius:3px; font-size:9px; line-height:1; flex:none; }
.akari-daihon-attachment-thumb { display:block; width:22px; height:14px; object-fit:cover; border-radius:2px; flex:none; }
.akari-daihon-attachment-folded { font-size:10px; opacity:.75; margin-left:3px; }
.akari-daihon-rows.docked { padding-bottom:calc(var(--dockh, 50%) + 8px); }
.akari-daihon-dock { position:absolute; left:0; right:0; bottom:0; z-index:12; height:var(--dockh, 50%); min-height:min(140px, 100%); max-height:var(--dockmax, 100%); box-sizing:border-box; display:flex; flex-direction:column; background:var(--theia-editorWidget-background, #141414); border-top:1px solid var(--akari-line); transform:translateY(100%); transition:transform 180ms ease-out; visibility:hidden; }
.akari-daihon-dock.open { transform:translateY(0); visibility:visible; }
.akari-daihon-dock[hidden] { display:none; }
.akari-daihon-dock-grip { flex:none; height:10px; cursor:ns-resize; touch-action:none; display:flex; justify-content:center; align-items:center; }
.akari-daihon-dock-grip::before { content:""; width:36px; height:3px; border-radius:2px; background:var(--akari-muted); }
.akari-daihon-dock-head { display:flex; align-items:center; gap:6px; padding:3px 10px; min-height:25px; font-size:11px; }
.akari-daihon-dock-title { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; min-width:0; }
.akari-daihon-dock-selection-hint { color:var(--akari-muted); font-size:10px; white-space:nowrap; flex:none; }
.akari-daihon-dock-close { border:0; background:none; color:inherit; cursor:pointer; }
.akari-daihon-dock-tabs { display:flex; overflow-x:auto; flex:none; border-bottom:1px solid var(--akari-line); }
.akari-daihon-dock-tabs button { border:0; border-bottom:2px solid transparent; background:none; color:var(--akari-muted); padding:5px 7px; cursor:pointer; white-space:nowrap; }
.akari-daihon-dock-tabs button.active { color:inherit; border-bottom-color:var(--akari-accent); }
.akari-daihon-dock-body { padding:8px 10px; flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain; }
.akari-daihon-dock-cats { display:flex; flex-wrap:wrap; gap:4px; margin-bottom:8px; }
.akari-daihon-dock-cats button { border:0; border-radius:10px; background:var(--akari-elevated); color:inherit; padding:2px 7px; cursor:pointer; }
.akari-daihon-dock-cats button.active { background:var(--akari-accent); color:var(--theia-editor-background); }
.akari-daihon-dock-grid { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:5px; }
.akari-daihon-dock-grid .akari-daihon-tplcard { min-width:0; }
.akari-daihon-look-field { display:flex; align-items:center; flex-wrap:wrap; gap:5px; margin:6px 0; font-size:11px; }
.akari-daihon-look-field label { width:76px; color:var(--akari-muted); }
.akari-daihon-look-field button { border:1px solid var(--akari-line); border-radius:4px; background:var(--akari-elevated); color:inherit; cursor:pointer; padding:3px 6px; }
.akari-daihon-look-field button.akari-daihon-look-swatch { display:inline-block; width:20px; height:20px; min-width:20px; padding:0; border:1px solid var(--akari-line); background:var(--akari-elevated); }
.akari-daihon-look-field button.akari-daihon-look-swatch.none { background:repeating-linear-gradient(45deg, var(--akari-elevated) 0 3px, var(--akari-line) 3px 6px); }
.akari-daihon-look-field button.akari-daihon-look-swatch.selected { outline:2px solid var(--akari-accent); outline-offset:1px; }
.akari-daihon-look-field button[aria-pressed="true"]:not(.akari-daihon-look-swatch) { background:var(--akari-control-pressed); color:var(--akari-accent); }
.akari-daihon-look-field button:disabled { opacity:.45; cursor:default; }
.akari-daihon-look-field input { max-width:105px; min-width:0; }
.akari-daihon-look-detail { border:0; background:none; color:var(--akari-accent); cursor:pointer; padding:5px 0; }
.akari-daihon-placed-actions { display:flex; gap:6px; flex-wrap:wrap; margin-top:7px; }
.akari-daihon-placed-actions button { border:0; border-radius:6px; background:var(--theia-button-secondaryBackground, #1a1a1a); color:inherit; font-size:11.5px; padding:4px 9px; cursor:pointer; }
.akari-daihon-placed-actions button:disabled { opacity:.4; cursor:default; }
.akari-daihon-placed-help { margin-top:6px; color:var(--akari-muted); font-size:10px; }
@media (prefers-reduced-motion: reduce) { .akari-daihon-rows { scroll-behavior:auto; } .akari-daihon-dock { transition:none; } }
`.replace('__AKARI_UNSAVED__', t('transcript.akariDaihonWidget.ui.unsavedLabel'));

function installStyle(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLE;
    document.head.appendChild(style);
}

@injectable()
export class AkariDaihonWidget extends BaseWidget {
    static readonly FACTORY_ID = 'akari-daihon-widget';

    @inject(FileService)
    protected readonly fileService!: FileService;

    @inject(WorkspaceService)
    protected readonly workspaceService!: WorkspaceService;

    @inject(CommandService)
    protected readonly commands!: CommandService;

    @inject(AkariAnnotationsService)
    protected readonly annotationsService!: AkariAnnotationsService;

    @inject(MessageService)
    protected readonly messages!: MessageService;

    protected lastCaptionRunNotice: string | undefined;

    protected async setCaptionFieldsWithNotice(
        request: Parameters<AkariAnnotationsService['setCaptionFields']>[0],
        shouldNotify: () => boolean = () => true
    ): Promise<Awaited<ReturnType<AkariAnnotationsService['setCaptionFields']>>> {
        const result = await this.annotationsService.setCaptionFields(request);
        if (!shouldNotify()) return result;
        const next = nextCaptionNotices(this.lastCaptionRunNotice, result?.notices ?? []);
        for (const notice of next.show) void this.messages.info(notice, { timeout: 4000 });
        this.lastCaptionRunNotice = next.last;
        return result;
    }

    @inject(AkariEditHistoryService)
    protected readonly historyService!: AkariEditHistoryService;

    @inject(AkariProjectService)
    protected readonly projectService!: AkariProjectService;

    @inject(PreferenceService) protected readonly preferences!: PreferenceService;
    @inject(ApplicationShell) protected readonly applicationShell!: ApplicationShell;
    @inject(OpenerService) protected readonly opener!: OpenerService;
    protected readonly handEditedCaptionIds = new Set<string>();

    @inject(QuickPickService)
    protected readonly quickPick!: QuickPickService;

    protected readonly captionsButton = document.createElement('button');
    protected readonly displayButton = document.createElement('button');
    protected addMemoButton: HTMLButtonElement | undefined;
    protected buildingCaptions = false;
    protected placingText = false;
    protected readonly qcButton = document.createElement('button');
    protected readonly cutsButton = document.createElement('button');
    protected readonly attachmentModeNode = document.createElement('div');
    protected attachmentMode: AttachmentMode = 'all';
    protected attachments: AttachmentRange[] = [];
    protected editFps = 30;
    protected attachmentSelection: string | undefined;
    protected attachmentOpening: string | undefined;
    protected attachmentDrag: { id: string; pointerId: number; x: number; y: number; moved: boolean } | undefined;
    protected attachmentEdgeDrag: { id: string; pointerId: number; edge: 'start' | 'end'; y: number; range: AttachmentRange;
        timing: { start: number; end: number } | null } | undefined;
    protected placedSelection: string | undefined;
    protected placedBusy = false;
    protected placedEditing: EditingState | undefined;
    protected placedDrag: { captionId: string; pointerId: number; x: number; y: number; moved: boolean; targetIndex: number | null } | undefined;
    protected placedEdgeDrag: { captionId: string; pointerId: number; edge: 'start' | 'end'; y: number;
        range: PlacedTextRange; timing: { start: number; end: number } | null } | undefined;
    protected suppressPlacedClick = false;
    protected lastPlacedClick: { captionId: string; at: number } | undefined;
    protected readonly placedEditor = document.createElement('div');
    protected readonly rowsRegion = document.createElement('div');
    protected dockKind: DockKind | undefined;
    protected dockTab: DockTab = 'template';
    protected dockCategory = 'all';
    protected readonly dockGrip = document.createElement('div');
    protected readonly dockTitle = document.createElement('strong');
    protected readonly dockSelectionHint = document.createElement('span');
    protected readonly dockTabsNode = document.createElement('div');
    protected readonly dockBody = document.createElement('div');
    protected readonly rowsNode = document.createElement('div');
    protected readonly sourceBand = document.createElement('div');
    protected readonly actionBar = document.createElement('div');
    protected readonly moreButton = document.createElement('button');
    protected readonly footer = document.createElement('div');
    protected readonly elements = new Map<string, RowElements>();
    protected rows: DaihonRow[] = [];
    protected captionExtraById = new Map<string, CaptionExtras>();
    protected captionRecordings = new Map<string, CaptionRecording[]>();
    protected readonly captionOverflowUnitsById = new Map<string, number>();
    protected wordPresetByRowId = new Map<string, (string | { color?: string; background?: string } | undefined)[]>();
    protected renderedWordPresetByRowId = new Map<string, (string | { color?: string; background?: string } | undefined)[]>();
    protected wordUnitsByRowId = new Map<string, DaihonWordUnit[]>();
    protected wordUnit: 'word' | 'token' = 'word';
    protected showBreaks = true;
    protected showCutMarks = true;
    protected silenceMin: number = DAIHON_SILENCE_DEFAULTS.minGapSec;
    protected silenceKeep: number = DAIHON_SILENCE_DEFAULTS.keepSec;
    protected cutSources: DaihonCutSource[] = [];
    protected cutCandidates: DaihonCutCandidate[] = [];
    protected captionsRoot: unknown = [];
    protected sourceCaptions: Caption[] = [];
    protected defaultCaptionTextStyle: unknown;
    protected displayKnobs: DaihonDisplayKnobs = readDaihonDisplayKnobs([]);
    protected segments: TimelineSegment[] = [];
    protected editSources: CaptionSource[] = [];
    protected syncedSourceIds = new Set<string>();
    protected syncedVideoNames = new Map<string, string>();
    protected syncedVisualIds = new Set<string>();
    protected sourceColors = new Map<string, string>();
    protected activeSourceIds: string[] = [];
    protected hiddenSourceIds: string[] = [];
    protected sourceGroups: SourceGroup[] = [];
    protected openSourceGroupIds = new Set<string>();
    protected savedOpenSourceGroupIds = new Set<string>();
    protected sourceChipsExpanded = false;
    protected sourceGroupProjectKey: string | undefined;
    protected playbackRowInitialized = false;
    protected playbackRowId: string | null = null;
    protected playbackWasPlaying = false;
    protected playbackPendingInitialRowId: string | null = null;
    protected duplicateRowIds = new Map<string, string>();
    protected readonly captionAudioCache = new Map<string, boolean | undefined>();
    protected silencesBySourceId = new Map<string, DaihonSilenceSpan[]>();
    protected automaticFragmentCache = new DaihonFragmentCache();
    protected pendingAutomaticFragments = new Map<string, { key: string; timer: ReturnType<typeof setTimeout> }>();
    protected materialSourcesKey = '';
    protected sidecarRevision = 0;
    protected loadedSidecarRevision = -1;
    protected lastAppliedCaptionSource: string | undefined;
    protected pendingCaptionSource: string | undefined;
    protected rootUri: URI | undefined;
    protected editUri: URI | undefined;
    protected captionsUri: URI | undefined;
    protected scriptUri: URI | undefined;
    protected scriptDocument: ScriptDocument = readScriptLines(null);
    protected showScriptLines = true;
    protected scriptWriteTail: Promise<void> = Promise.resolve();
    protected scriptTextInput: HTMLInputElement | undefined;
    protected scriptReloadPending = false;
    protected scriptRenderPending = false;
    protected scriptReloadVersion = 0;
    protected current: DaihonHighlight = { rowId: null, wordIndex: null };
    protected lastOutputT = 0;
    protected lastUserScrollAt = 0;
    protected autoScrolling = false;
    protected selectionRevealFrame = 0;
    protected selectionRevealInterrupted = false;
    protected selectionRevealTargetId: string | undefined;
    protected editing: EditingState | undefined;
    protected readonly captionEditQueue = new DaihonCaptionEditQueue(15000, id => {
        if (this.editing?.id === id) return;
        const row = this.rows.find(candidate => candidate.id === id);
        if (row && this.elements.has(id)) {
            const override = this.captionEditQueue.get(id);
            if (override) row.text = override.text;
            this.replaceRenderedRow(row);
        }
    }, event => this.updateUnsavedNotice(event), error => {
        console.warn(t('transcript.akariDaihonWidget.ui.couldNotSaveCaptionError'), error);
    });
    protected readonly reloadQueue = new DaihonReloadQueue<boolean>(() => this.reload(),
        () => !this.editing && !this.captionEditQueue.hasPendingVisibleWrite());
    protected selection: DaihonSelection = EMPTY_SELECTION;
    protected altAll = false;
    protected rowDrag: RowDragState | undefined;
    protected wordRanges: DaihonWordRange[] = [];
    protected lastWordSelectionPayload = '';
    protected wordDrag: { row: string; a: number; b: number; moved: boolean; add: boolean } | undefined;
    protected suppressWordClick = false;
    protected lastWordPress: DaihonWordPress | undefined;
    protected suppressWordDoubleClick = false;
    protected reloadPendingAfterDrag = false;
    protected suppressRowClick = false;
    protected qcFilter = false;
    protected speakerFilter: string | null = null;
    protected speakerDictionary: SpeakerDictionary = {};
    protected speakerColors = new Map<string, string>();
    protected configured = false;
    protected reloadTail = Promise.resolve();
    protected missingCaptionsUri: string | undefined;
    protected daihonReadError: HTMLDivElement | undefined;
    protected rowGaps: DaihonRowGap[] = [];
    protected cutSpans: DaihonCutSpan[] = [];
    protected cutEditSource = '';
    protected cutToastCleanup: (() => void) | undefined;
    protected toastTimer: ReturnType<typeof setTimeout> | undefined;
    protected pendingUndoAt = 0;
    protected candidateBar: DaihonCandidateBar | undefined;
    protected cutRangeEditor: { root: HTMLDivElement; window: DaihonCutRangeWindow; playhead: HTMLSpanElement } | undefined;
    protected cutRangePlayback: { spans: Array<{ from: number; to: number }>; index: number; stopAt: number } | undefined;
    protected previewPlaying = false;
    protected popOpenedAt = Number.NEGATIVE_INFINITY;
    protected splitModeRowId: string | undefined;

    @postConstruct()
    protected init(): void {
        this.id = AkariDaihonWidget.FACTORY_ID;
        this.title.label = t('transcript.daihon.editor.scriptLabel');
        this.title.caption = t('transcript.daihon.editor.playbackAndEditingDescription');
        this.title.iconClass = 'akari-rail-icon akari-rail-icon-daihon';
        this.title.closable = false; // 右ドック常設。閉じたいときは右ドックごと畳む。
        this.node.classList.add('akari-daihon-widget');
        this.node.setAttribute('data-akari-ui', 'panel:daihon');
        this.node.setAttribute('data-akari-onboarding-target', 'daihon');
        this.node.setAttribute('data-akari-ui-label', t('transcript.daihon.editor.scriptLabel'));
        installStyle();
        installDaihonFocusPulseStyle();

        const header = document.createElement('div');
        header.className = 'akari-daihon-head';
        this.qcButton.type = 'button';
        this.qcButton.className = 'akari-daihon-qc ok';
        this.qcButton.textContent = 'QC ✓';
        this.qcButton.title = t('transcript.daihon.editor.qualityMonitoringTooltip');
        this.qcButton.addEventListener('click', () => {
            this.qcFilter = !this.qcFilter;
            this.applyQcFilter();
        });
        this.captionsButton.type = 'button';
        this.captionsButton.className = 'theia-button primary akari-daihon-captions';
        this.captionsButton.textContent = captionsButtonLabel([]);
        this.captionsButton.style.fontWeight = '600';
        this.captionsButton.disabled = true;
        this.captionsButton.addEventListener('click', () => void this.buildCaptions());
        this.displayButton.type = 'button';
        this.displayButton.className = 'akari-daihon-display';
        this.updateDisplayButton();
        this.displayButton.addEventListener('click', event => {
            event.stopPropagation();
            this.openDisplayPop(event.currentTarget as HTMLElement);
        });
        this.addMemoButton = document.createElement('button');
        this.addMemoButton.type = 'button';
        this.addMemoButton.className = 'akari-daihon-display';
        this.addMemoButton.textContent = t('transcript.daihon.scriptLines.addMemo');
        this.addMemoButton.title = t('transcript.daihon.scriptLines.addMemoAtPlayhead');
        this.addMemoButton.addEventListener('click', () => void this.addMemoAtPlayhead());
        this.cutsButton.type = 'button';
        this.cutsButton.className = 'akari-daihon-cuts';
        this.cutsButton.textContent = t('transcript.daihon.editor.cutRefineCutsText');
        this.cutsButton.title = t('transcript.daihon.editor.findReviewCutCandidatesTooltip');
        this.cutsButton.addEventListener('click', async () => {
            try {
                await this.openCutDialog();
            } catch (error) {
                this.notifyError(t('transcript.daihon.editor.couldNotOpenRefineCutsWithDetailError', { value1: this.errorMessage(error) }));
            }
        });
        this.moreButton.type = 'button';
        this.moreButton.className = 'akari-daihon-more';
        this.moreButton.textContent = '⋯';
        this.moreButton.title = t('transcript.daihon.editor.moreTooltip');
        this.moreButton.addEventListener('click', event => {
            event.stopPropagation(); this.openMorePop(this.moreButton);
        });
        this.attachmentModeNode.className = 'akari-daihon-attachment-mode';
        for (const [mode, label] of [['all', t('transcript.daihon.editor.allLabel')], ['text', t('transcript.daihon.editor.textOnlyLabel')], ['none', t('transcript.daihon.editor.hideLabel')]] as const) {
            const button = document.createElement('button');
            button.type = 'button'; button.textContent = label; button.dataset.attachmentMode = mode;
            button.addEventListener('click', event => { event.stopPropagation(); this.setAttachmentMode(mode); });
            this.attachmentModeNode.appendChild(button);
        }
        this.updateAttachmentModeButtons();
        header.append(this.captionsButton, this.cutsButton, this.displayButton, this.qcButton, this.moreButton);
        this.sourceBand.className = 'akari-daihon-source';
        this.updateSourceBand();
        this.actionBar.className = 'akari-daihon-actionbar';

        this.rowsNode.className = 'akari-daihon-rows';
        this.rowsNode.tabIndex = 0;
        this.rowsNode.addEventListener('scroll', () => {
            if (!this.autoScrolling) {
                this.lastUserScrollAt = Date.now();
                this.selectionRevealInterrupted = true;
                if (this.selectionRevealFrame) cancelAnimationFrame(this.selectionRevealFrame);
                this.selectionRevealFrame = 0;
            }
        }, { passive: true });
        this.toDispose.push({ dispose: () => {
            if (this.selectionRevealFrame) cancelAnimationFrame(this.selectionRevealFrame);
        } });
        this.rowsNode.addEventListener('click', event => {
            if (!this.suppressRowClick) return;
            this.suppressRowClick = false;
            event.preventDefault();
            event.stopPropagation();
        }, { capture: true });
        this.node.addEventListener('pointerdown', event => this.handleWordDoubleClickPointerDown(event), { capture: true });
        this.node.addEventListener('mousedown', event => this.handleWordDoubleClickMouseEvent(event), { capture: true });
        this.node.addEventListener('click', event => this.handleWordDoubleClickMouseEvent(event), { capture: true });
        this.node.addEventListener('dblclick', event => this.handleWordDoubleClickMouseEvent(event), { capture: true });
        this.rowsNode.addEventListener('pointerover', event => this.handleRowPointerOver(event));
        this.rowsNode.addEventListener('mousedown', event => this.handleRowButtonMouseDown(event), { capture: true });
        this.rowsNode.addEventListener('pointerdown', event => this.handleWordPointerDown(event), { capture: true });
        this.rowsNode.addEventListener('pointermove', event => this.handleWordPointerMove(event));
        const selectedTyping = (event: KeyboardEvent): void => this.handleSelectedTyping(event);
        window.addEventListener('keydown', selectedTyping, true);
        this.toDispose.push({ dispose: () => window.removeEventListener('keydown', selectedTyping, true) });
        // The annotations keybinding contribution mirrors this event name without a package dependency.
        const rowShortcut = (event: Event): void => {
            if (!this.rowsNode.contains(document.activeElement)) return;
            const action = (event as CustomEvent<'selectAll' | 'clear'>).detail;
            this.handleRowShortcut(action);
        };
        window.addEventListener('akari.daihon.rowShortcut', rowShortcut);
        this.toDispose.push({ dispose: () => window.removeEventListener('akari.daihon.rowShortcut', rowShortcut) });

        this.footer.className = 'akari-daihon-footer';
        this.footer.textContent = t('transcript.daihon.editor.selectLineSeeActionsHereShiftSelectsRangeCtrlAddsLinesText');
        this.footer.prepend(this.addMemoButton);
        this.placedEditor.className = 'akari-daihon-placed-editor akari-daihon-dock';
        this.dockGrip.className = 'akari-daihon-dock-grip';
        this.dockGrip.title = t('transcript.daihon.editor.dragUpDownResizeTooltip');
        this.dockTitle.className = 'akari-daihon-dock-title';
        this.dockSelectionHint.className = 'akari-daihon-dock-selection-hint';
        this.dockSelectionHint.textContent = t('transcript.daihon.editor.shiftRangeAddText');
        const dockHead = document.createElement('div');
        dockHead.className = 'akari-daihon-dock-head';
        const dockClose = document.createElement('button');
        dockClose.className = 'akari-daihon-dock-close'; dockClose.type = 'button'; dockClose.textContent = '✕';
        dockClose.addEventListener('click', () => this.dismissDock());
        dockHead.append(this.dockTitle, this.dockSelectionHint, dockClose);
        this.dockTabsNode.className = 'akari-daihon-dock-tabs';
        this.dockBody.className = 'akari-daihon-dock-body';
        this.placedEditor.append(this.dockGrip, dockHead, this.dockTabsNode, this.dockBody);
        this.rowsRegion.className = 'akari-daihon-rows-region';
        this.rowsRegion.append(this.rowsNode, this.placedEditor);
        this.node.append(header, this.sourceBand, this.rowsRegion, this.actionBar, this.footer);
        this.toDispose.push({ dispose: () => {
            if (this.toastTimer) clearTimeout(this.toastTimer);
            this.cutToastCleanup?.();
        } });
        this.restoreDockHeight();
        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(() => {
                this.restoreDockHeight();
                this.updateToastPlacement();
                this.scheduleSelectionReveal();
            });
            observer.observe(this.node);
            observer.observe(this.rowsRegion);
            observer.observe(this.placedEditor);
            observer.observe(this.actionBar);
            this.toDispose.push({ dispose: () => observer.disconnect() });
        }
        this.dockGrip.addEventListener('pointerdown', event => this.startDockResize(event));
        this.node.addEventListener('click', event => {
            const target = event.target as Element;
            if (target === this.rowsNode || target === this.node) this.closeDock();
            if (target.closest('button') && (this.actionBar.contains(target) || this.placedEditor.contains(target))) {
                queueMicrotask(() => { if (!this.editing) this.focusRows(); });
            }
        });
        const dockEscape = (event: KeyboardEvent): void => this.handleDockEscape(event);
        document.addEventListener('keydown', dockEscape);
        this.toDispose.push({ dispose: () => document.removeEventListener('keydown', dockEscape) });
        const previewSelection = (event: Event): void => {
            const detail = (event as CustomEvent<{ editUri?: string; captionId?: string }>).detail;
            this.receivePlacedSelection(detail?.editUri, detail?.captionId);
        };
        const timelineSelection = (event: Event): void => {
            const detail = (event as CustomEvent<{ editUri?: string; selection?: { kind: string; id: string } }>).detail;
            this.receivePlacedSelection(detail?.editUri, detail?.selection?.kind === 'caption' ? detail.selection.id : undefined);
            if (detail?.editUri === this.editUri?.normalizePath().toString()) {
                const id = this.attachments.some(item => item.id === detail.selection?.id) ? detail.selection?.id : undefined;
                if (id !== this.attachmentSelection) { this.attachmentSelection = id; this.renderPlacedText(); }
            }
        };
        const captionSelection = (event: Event): void => {
            const detail = (event as CustomEvent<{ editUri?: string; captionIds?: string[];
                primaryCaptionId?: string | null; origin?: string }>).detail;
            if (detail?.origin === 'daihon') return;
            if (!detail?.editUri || new URI(detail.editUri).normalizePath().toString() !== this.editUri?.normalizePath().toString()) return;
            const ids = detail.captionIds;
            // The timeline is authoritative. Selections containing non-script captions have no row projection.
            if (!Array.isArray(ids) || !ids.length || !ids.every(id => this.elements.has(id))) {
                this.setSelection(clearSelection(), false);
                return;
            }
            const primary = detail.primaryCaptionId && ids.includes(detail.primaryCaptionId)
                ? detail.primaryCaptionId : ids[0];
            const hiddenByFilter = ids.some(id => { const root = this.elements.get(id)?.root;
                return root?.classList.contains('qc-hidden') || root?.classList.contains('speaker-hidden')
                    || root?.classList.contains('source-hidden'); });
            if (hiddenByFilter) {
                this.qcFilter = false;
                this.speakerFilter = null;
                this.hiddenSourceIds = [];
                void this.preferences?.set(DAIHON_HIDDEN_SOURCES_PREFERENCE, [], PreferenceScope.Workspace);
                this.updateSourceBand?.();
                this.autoScrolling = true;
                this.applyQcFilter();
                if (typeof requestAnimationFrame === 'function') {
                    requestAnimationFrame(() => { this.autoScrolling = false; });
                } else this.autoScrolling = false;
            }
            if (this.selection.selected.length === ids.length && this.selection.anchorId === primary
                && ids.every((id, index) => this.selection.selected[index] === id)) return;
            this.setSelection({ selected: ids, anchorId: primary }, false);
            this.selectionRevealTargetId = primary;
            this.scheduleSelectionReveal(primary);
        };
        const attachmentSelection = (event: Event): void => {
            const detail = (event as CustomEvent<{ editUri?: string; videoUri?: string; overlayId?: string | null;
                layerId?: string | null }>).detail;
            if ((detail?.editUri ?? detail?.videoUri) !== this.editUri?.normalizePath().toString()) return;
            const id = detail.overlayId ?? detail.layerId;
            if (!id) return;
            const next = this.attachments.some(item => item.id === id) ? id ?? undefined : undefined;
            if (next !== this.attachmentSelection) { this.attachmentSelection = next; this.renderPlacedText(); }
        };
        window.addEventListener(PREVIEW_CAPTION_SELECTED_EVENT, previewSelection);
        window.addEventListener('akari.timeline.primarySelected', timelineSelection);
        window.addEventListener('akari.timeline.captionSelectionChanged', captionSelection);
        for (const name of ['akari.timeline.overlaySelected', 'akari.timeline.layerSelected',
            'akari.preview.overlaySelected', 'akari.preview.layerSelected']) window.addEventListener(name, attachmentSelection);
        this.toDispose.push({ dispose: () => {
            window.removeEventListener(PREVIEW_CAPTION_SELECTED_EVENT, previewSelection);
            window.removeEventListener('akari.timeline.primarySelected', timelineSelection);
            window.removeEventListener('akari.timeline.captionSelectionChanged', captionSelection);
            for (const name of ['akari.timeline.overlaySelected', 'akari.timeline.layerSelected',
                'akari.preview.overlaySelected', 'akari.preview.layerSelected']) window.removeEventListener(name, attachmentSelection);
        } });

        const tick = (event: Event): void => this.handlePlaybackTick(
            (event as CustomEvent<PreviewPlaybackTick>).detail
        );
        window.addEventListener(PREVIEW_PLAYBACK_TICK_EVENT, tick);
        this.toDispose.push({ dispose: () => window.removeEventListener(PREVIEW_PLAYBACK_TICK_EVENT, tick) });
        const altAll = (event: Event): void => {
            const detail = (event as CustomEvent<{ on?: unknown }>).detail;
            if (typeof detail?.on === 'boolean') this.setAltAll(detail.on);
        };
        window.addEventListener(SELECTION_ALT_ALL_EVENT, altAll);
        this.toDispose.push({ dispose: () => window.removeEventListener(SELECTION_ALT_ALL_EVENT, altAll) });
        const pointerUp = (): void => {
            if (this.wordDrag) {
                if (this.wordDrag.moved) this.suppressRowClick = true;
                this.suppressWordClick = this.wordDrag.moved || this.wordDrag.add;
                this.wordDrag = undefined;
                this.openWordBar();
                if (this.reloadPendingAfterDrag) {
                    this.reloadPendingAfterDrag = false;
                    void this.reload();
                }
            }
            if (this.rowDrag?.moved) {
                this.suppressRowClick = true;
                this.renderActionBar();
            }
            this.rowDrag = undefined;
        };
        document.addEventListener('pointerup', pointerUp);
        this.toDispose.push({ dispose: () => document.removeEventListener('pointerup', pointerUp) });
        const placedMove = (event: PointerEvent): void => this.handlePlacedPointerMove(event);
        const placedUp = (event: PointerEvent): void => this.handlePlacedPointerUp(event);
        const edgeMove = (event: PointerEvent): void => this.handlePlacedEdgeMove(event);
        const edgeUp = (event: PointerEvent): void => this.handlePlacedEdgeUp(event);
        const attachmentMove = (event: PointerEvent): void => this.handleAttachmentPointerMove(event);
        const attachmentUp = (event: PointerEvent): void => this.handleAttachmentPointerUp(event);
        const attachmentEdgeMove = (event: PointerEvent): void => this.handleAttachmentEdgeMove(event);
        const attachmentEdgeUp = (event: PointerEvent): void => this.handleAttachmentEdgeUp(event);
        document.addEventListener('pointermove', placedMove);
        document.addEventListener('pointerup', placedUp);
        document.addEventListener('pointercancel', placedUp);
        document.addEventListener('pointermove', edgeMove);
        document.addEventListener('pointerup', edgeUp);
        document.addEventListener('pointercancel', edgeUp);
        document.addEventListener('pointermove', attachmentMove);
        document.addEventListener('pointerup', attachmentUp);
        document.addEventListener('pointercancel', attachmentUp);
        document.addEventListener('pointermove', attachmentEdgeMove);
        document.addEventListener('pointerup', attachmentEdgeUp);
        document.addEventListener('pointercancel', attachmentEdgeUp);
        this.toDispose.push({ dispose: () => {
            document.removeEventListener('pointermove', placedMove);
            document.removeEventListener('pointerup', placedUp);
            document.removeEventListener('pointercancel', placedUp);
            document.removeEventListener('pointermove', edgeMove);
            document.removeEventListener('pointerup', edgeUp);
            document.removeEventListener('pointercancel', edgeUp);
            document.removeEventListener('pointermove', attachmentMove);
            document.removeEventListener('pointerup', attachmentUp);
            document.removeEventListener('pointercancel', attachmentUp);
            document.removeEventListener('pointermove', attachmentEdgeMove);
            document.removeEventListener('pointerup', attachmentEdgeUp);
            document.removeEventListener('pointercancel', attachmentEdgeUp);
        } });
        const closePopFromOutside = (event: MouseEvent): void => {
            if (Date.now() - this.popOpenedAt < 50) return;
            const pop = document.querySelector<HTMLElement>('.akari-daihon-pop');
            const target = event.target;
            if (pop && target instanceof Node && !pop.contains(target)) this.closePop();
        };
        document.addEventListener('click', closePopFromOutside);
        this.toDispose.push({ dispose: () => document.removeEventListener('click', closePopFromOutside) });
        const closePlacedFromOutside = (event: MouseEvent): void => {
            if (!this.placedSelection || this.placedEditing || this.suppressPlacedClick) return;
            const target = event.target;
            if (target instanceof Node
                && !(target instanceof Element && target.closest('.akari-daihon-placed-tag, .akari-daihon-placed-bar, .akari-daihon-placed-editor, .akari-daihon-placed-menu'))) {
                this.closePlacedEditor();
            }
        };
        const closePlacedOnEscape = (event: KeyboardEvent): void => this.handlePlacedEscape(event);
        document.addEventListener('click', closePlacedFromOutside);
        document.addEventListener('keydown', closePlacedOnEscape);
        this.toDispose.push({ dispose: () => {
            document.removeEventListener('click', closePlacedFromOutside);
            document.removeEventListener('keydown', closePlacedOnEscape);
        } });
        if (this.historyService) {
            const onDidPush = this.historyService.onDidPush;
            this.toDispose.push(onDidPush(entry => {
                const projectRootUri = this.editUri?.parent.toString();
                if (!projectRootUri) return;
                void this.annotationsService.snapshotEditHistory({ projectRootUri, label: entry.label }).catch(error => {
                    console.warn('[akari-daihon] editing succeeded but history snapshot failed', error);
                });
            }));
        }
    }

    protected handleDockEscape(event: KeyboardEvent): void {
        if (event.key !== 'Escape') return;
        if (this.placedEdgeDrag || this.placedSelection || this.placedEditing) return;
        if (document.querySelector('.akari-daihon-row-menu') || document.querySelector('.akari-daihon-pop')) {
            this.closePop();
            event.preventDefault();
            event.stopImmediatePropagation?.();
            return;
        }
        const active = document.activeElement;
        if (active && this.node.contains(active)) {
            if (active.matches?.('input, textarea, select')
                || active.closest?.('[contenteditable]:not([contenteditable="false"])')) return;
            this.handleRowShortcut('clear');
            event.preventDefault();
            event.stopImmediatePropagation?.();
            return;
        }
        if (shouldCloseDockOnEscape(event.key, !!this.dockKind && this.placedEditor.classList.contains('open'),
            !!active && this.node.contains(active), active === document.body)) this.dismissDock();
    }

    protected handlePlacedEscape(event: KeyboardEvent): void {
        if (event.key === 'Escape' && this.placedEdgeDrag) {
            event.preventDefault();
            const pointerId = this.placedEdgeDrag.pointerId;
            this.placedEdgeDrag = undefined;
            if (this.rowsNode.hasPointerCapture(pointerId)) this.rowsNode.releasePointerCapture(pointerId);
            this.suppressRowClick = true;
            setTimeout(() => { this.suppressPlacedClick = false; this.suppressRowClick = false; }, 0);
            this.renderPlacedText();
        } else if (event.key === 'Escape' && this.placedSelection && !this.placedEditing) {
            event.preventDefault();
            this.closePlacedEditor();
        }
    }

    async focusTarget(target?: DaihonOpenTarget): Promise<boolean> {
        if (!target || [target.captionId, target.atSeconds, target.wordRange, target.open,
            target.speaker, target.pulse].every(value => value === undefined)) return true;
        if (!this.configured) await this.configure().catch(() => undefined);
        else await this.reloadTail.catch(() => undefined);

        const hasRowTarget = target.captionId !== undefined || target.atSeconds !== undefined;
        const timeRowId = target.captionId === undefined && target.atSeconds !== undefined
            ? resolveCurrent(this.rows, target.atSeconds).rowId : null;
        const rowId = resolveDaihonFocusRowId(this.rows.map(row => row.id), timeRowId, target);
        const row = this.rows.find(candidate => candidate.id === rowId);
        let success = true;
        if (hasRowTarget && !row) {
            this.notifyError(target.captionId !== undefined
                ? t('transcript.daihon.editor.specifiedLineNotFoundScriptMessage') : t('transcript.daihon.editor.noScriptLineContainsTimeMessage'));
            success = false;
        }
        const validWordRange = !!row && isValidDaihonWordRange(row.words?.length ?? 0, target.wordRange);
        if (row) {
            this.revealSourceGroupForRow(row.id);
            // A resolved row takes priority over filters left by earlier interactions.
            if (this.speakerFilter !== null && this.speakerFilter !== row.speaker) this.speakerFilter = null;
            this.qcFilter = false;
            this.autoScrolling = true;
            this.applyQcFilter();
            if (typeof requestAnimationFrame === 'function') {
                requestAnimationFrame(() => { this.autoScrolling = false; });
            } else this.autoScrolling = false;
            this.setSelection({ selected: [row.id], anchorId: row.id });
            this.selectionRevealInterrupted = false;
            if (typeof requestAnimationFrame === 'function') this.scheduleSelectionReveal(row.id);
            // The frame-based reveal handles the dock in the browser. Keep the direct reveal for headless callers.
            if (typeof requestAnimationFrame !== 'function') {
                this.elements.get(row.id)?.root.scrollIntoView({ block: 'nearest' });
            }
            if (validWordRange && target.wordRange) {
                this.wordRanges = [{ row: row.id, a: target.wordRange.from, b: target.wordRange.to }];
                this.renderWordSelection();
                this.openWordBar();
            }
        }
        if (target.wordRange !== undefined && !validWordRange) {
            this.notifyError(t('transcript.daihon.editor.specifiedWordRangeNotFoundScriptError'));
            success = false;
        }
        switch (target.open) {
            case 'display': this.openDisplayPop(this.displayButton); break;
            case 'history': void this.openHistoryPop(this.moreButton); break;
            case 'silenceBatch': void this.openCutDialog(); break;
            case 'qc': this.qcFilter = true; this.applyQcFilter(); break;
            case 'template': {
                if (validWordRange && target.wordRange && row) {
                    this.openRowDock('emphasis');
                } else if (row) this.openRowDock('template');
                break;
            }
            case 'gear': {
                const gear = row && this.elements.get(row.id)?.root.querySelector<HTMLButtonElement>('.akari-daihon-gear');
                if (gear && row) this.openGearPop(gear, row);
                else {
                    this.notifyError(t('transcript.daihon.editor.noLineFoundCaptionSettingsError'));
                    success = false;
                }
                break;
            }
            case 'cutRange': {
                if (validWordRange && row) {
                    const reason = this.audioOnlyCutReason(row);
                    if (reason) { this.notify(reason); success = false; }
                    else this.openCutRangeEditorForSelection();
                }
                else {
                    this.notify(t('transcript.daihon.editor.selectWordRangeOpenCutRangeEditorNotice'));
                    success = false;
                }
                break;
            }
        }
        if (target.speaker !== undefined && !hasRowTarget) {
            this.speakerFilter = target.speaker;
            this.applyQcFilter();
        }
        if (target.pulse && rowId !== undefined) {
            const root = this.elements.get(rowId)?.root;
            if (root) triggerFocusPulse(root);
        }
        return success;
    }

    showError(error: unknown): void {
        this.showDaihonReadError(t('transcript.akariDaihonWidget.ui.couldNotReadScriptError'), error);
    }

    async configure(): Promise<void> {
        if (this.configured) return;
        this.configured = true;
        this.toDispose.push({ dispose: () => {
            for (const pending of this.pendingAutomaticFragments.values()) clearTimeout(pending.timer);
            this.pendingAutomaticFragments.clear();
        } });
        this.wordUnit = this.preferences.get(DAIHON_WORD_UNIT_PREFERENCE) === 'token' ? 'token' : 'word';
        this.showBreaks = readDaihonShowBreaks(this.preferences.get(DAIHON_SHOW_BREAKS_PREFERENCE));
        this.showCutMarks = this.preferences.get(DAIHON_SHOW_CUT_MARKS_PREFERENCE, true);
        this.showScriptLines = this.preferences.get(DAIHON_SHOW_SCRIPT_LINES_PREFERENCE, true);
        this.silenceMin = this.preferences.get(DAIHON_SILENCE_MIN_PREFERENCE, DAIHON_SILENCE_DEFAULTS.minGapSec);
        this.silenceKeep = this.preferences.get(DAIHON_SILENCE_KEEP_PREFERENCE, DAIHON_SILENCE_DEFAULTS.keepSec);
        const attachmentMode = this.preferences.get(DAIHON_ATTACHMENT_MODE_PREFERENCE);
        this.attachmentMode = attachmentMode === 'text' || attachmentMode === 'none' ? attachmentMode : 'all';
        this.updateAttachmentModeButtons();
        await this.workspaceService.ready;
        const hiddenSources = this.preferences.get<unknown>(DAIHON_HIDDEN_SOURCES_PREFERENCE);
        this.hiddenSourceIds = Array.isArray(hiddenSources) ? hiddenSources.filter((id): id is string => typeof id === 'string') : [];
        const roots = await this.workspaceService.roots;
        const root = roots[0]?.resource;
        if (!root) {
            this.showEmpty();
            return;
        }
        this.rootUri = root;
        await this.locateProject(root);
        this.toDispose.push(onActiveTimelineEditUriChange(() => {
            const editUri = this.editUri?.normalizePath().toString();
            if (editUri) window.dispatchEvent(new CustomEvent(DAIHON_WORD_SELECTION_CHANGED_EVENT,
                { detail: { editUri, ranges: [] } }));
            this.lastWordSelectionPayload = '';
            this.queueReload();
        }));
        this.toDispose.push(this.fileService.onDidFilesChange(event => {
            const paths = event.changes.map(change => change.resource.toString());
            const scriptPath = this.scriptUri?.toString();
            if (scriptPath && paths.includes(scriptPath)) void this.reloadScriptLinesIfChanged();
            const otherPaths = paths.filter(path => path !== scriptPath);
            if (!shouldReloadDaihonChanges(otherPaths, this.captionsUri?.toString() ?? '', !!this.editing)) return;
            const meaningful = event.changes.filter(change => shouldReloadDaihonChanges(
                [change.resource.toString()], this.captionsUri?.toString() ?? '', false)
                && change.resource.toString() !== scriptPath);
            const dictionaryUri = this.editUri?.parent.resolve('.akari/dictionary.json');
            const sidecarChanged = meaningful.some(change => /[\\/]\.akari[\\/]sidecars[\\/]/u.test(change.resource.path.toString())
                || change.resource.path.base === 'cuts.json');
            if (sidecarChanged) this.sidecarRevision++;
            const captionChanged = meaningful.some(change => change.resource.toString() === this.captionsUri?.toString());
            const relevant = meaningful.some(change => change.resource.toString() === this.editUri?.toString()
                || change.resource.toString() === dictionaryUri?.toString()
                || sidecarChanged && this.rootUri?.isEqualOrParent(change.resource));
            if (sidecarChanged) {
                void this.refreshCaptionsButton().catch(error => console.warn('[akari-daihon]', error));
            }
            // The guide creates edit.json after this widget has already configured itself.
            // Discover the new project on that first file event as well as later edits.
            if (captionChanged && !relevant) {
                this.reloadTail = this.queueCaptionReloadIfChanged();
            }
            if (relevant || (!this.editUri && meaningful.some(change =>
                isTimelineEditFileName(change.resource.path.base) && this.rootUri?.isEqualOrParent(change.resource)))) this.queueReload();
        }));
        try {
            this.toDispose.push(await this.fileService.watch(root, { recursive: true, excludes: [] }));
        } catch (error) {
            console.warn('[akari-daihon] file watching is unavailable', error);
        }
        const initial = this.reload();
        this.reloadTail = initial.catch(() => undefined);
        await initial;
    }

    protected override onAfterAttach(message: Message): void {
        super.onAfterAttach(message);
        this.restoreDockHeight();
        this.update();
    }

    protected override onAfterShow(message: Message): void {
        super.onAfterShow(message);
        this.scheduleSelectionReveal();
    }

    protected queueReload(): void {
        void this.requestReload();
    }

    protected async queueCaptionReloadIfChanged(): Promise<void> {
        if (!this.captionsUri) return;
        try {
            const source = await this.readText(this.captionsUri);
            if (source === this.lastAppliedCaptionSource || source === this.pendingCaptionSource) return;
            this.pendingCaptionSource = source;
            try {
                await this.requestReload();
            } finally {
                if (this.pendingCaptionSource === source) this.pendingCaptionSource = undefined;
            }
        } catch {
            await this.requestReload();
        }
    }

    protected async reloadScriptLinesIfChanged(): Promise<void> {
        const uri = this.scriptUri;
        if (!uri) return;
        const version = ++this.scriptReloadVersion;
        try {
            const source = await this.readText(uri).catch(error => {
                if (isMissingDaihonFile(error)) return undefined;
                throw error;
            });
            const next = source === undefined ? readScriptLines(null) : parseScriptLines(source);
            if (version !== this.scriptReloadVersion || this.scriptUri?.toString() !== uri.toString()) return;
            if (JSON.stringify(next) === JSON.stringify(this.scriptDocument)) {
                this.scriptReloadPending = false;
                return;
            }
            if (this.scriptTextInput) {
                this.scriptReloadPending = true;
                return;
            }
            this.scriptReloadPending = false;
            this.scriptDocument = next;
            this.renderScriptLines();
        } catch (error) {
            console.warn('[akari-daihon] script.json read failed', error);
        }
    }

    protected requestReload(): Promise<boolean> {
        const result = this.reloadQueue.request().then(success => success, error => {
            this.showDaihonReadError(t('transcript.akariDaihonWidget.ui.couldNotUpdateScriptError'), error);
            return false;
        });
        this.reloadTail = result.then(() => undefined);
        return result;
    }

    protected showDaihonReadError(message: string, error: unknown): void {
        console.warn(t('transcript.akariDaihonWidget.ui.scriptReadLogError'), error);
        this.pendingUndoAt = 0;
        this.clearDaihonReadError();
        this.daihonReadError = this.showToast(t('transcript.akariDaihonWidget.ui.messageCheckFileContentsMessage', { message: message }), true);
    }

    protected clearDaihonReadError(): void {
        const toast = this.daihonReadError;
        this.daihonReadError = undefined;
        if (!toast) return;
        const stack = toast.parentElement;
        toast.remove();
        if (stack && stack.childElementCount === 0) stack.remove();
    }

    protected async locateProject(root: URI): Promise<void> {
        const selected = currentTimelineEditUri(root);
        if (await this.fileService.exists(selected)) {
            this.editUri = selected;
            this.captionsUri = currentTimelineCaptionsUri(root);
            this.scriptUri = this.editUri.parent.resolve('planning/script.json');
            return;
        }
        const legacyCaptions = root.resolve('project/captions.json');
        const legacyEdit = root.resolve('project/edit.json');
        if (await this.fileService.exists(legacyCaptions) && await this.fileService.exists(legacyEdit)) {
            this.editUri = legacyEdit;
            this.captionsUri = legacyCaptions;
            this.scriptUri = this.editUri.parent.resolve('planning/script.json');
            return;
        }
        const edits = await this.findNamedFiles(root, 'edit.json');
        this.editUri = edits[0];
        this.captionsUri = this.editUri?.parent.resolve('captions.json');
        this.scriptUri = this.editUri?.parent.resolve('planning/script.json');
    }

    protected async captionSources(): Promise<{ id: string; path: string }[]> {
        if (!this.editUri) return [];
        const edit = JSON.parse(await this.readText(this.editUri));
        const projectRoot = this.editUri.parent.toString();
        const candidates = selectCaptionSources(edit, {}, projectRoot);
        const hasAudioByPath: Record<string, boolean | undefined> = {};
        await Promise.all(candidates.map(async source => {
            if (!isCaptionVideo(source)) return;
            const uri = this.editUri!.parent.resolve(source.path).normalizePath().toString();
            if (!this.captionAudioCache.has(uri)) {
                const hasAudio = await this.annotationsService.probeSourceHasAudio({ path: uri })
                    .then(result => result.hasAudio, () => undefined);
                this.captionAudioCache.set(uri, hasAudio);
            }
            hasAudioByPath[source.path] = this.captionAudioCache.get(uri);
        }));
        return selectCaptionSources(edit, hasAudioByPath, projectRoot);
    }

    protected captionSourceChoices(sources: readonly { id: string; path: string }[]): Array<{ label: string; description: string; id: string; path: string }> {
        return sources.map(source => ({ ...source,
            label: source.path.replace(/\\/gu, '/').split('/').pop() || source.path,
            description: source.path }));
    }

    protected async refreshCaptionsButton(sources = this.editSources): Promise<void> {
        const states = this.editUri ? await this.projectService.transcriptStates({
            projectRoot: this.editUri.parent.toString(), relativePaths: sources.map(source => source.path)
        }) : {};
        this.captionsButton.textContent = t('transcript.daihon.editor.ongoingCreateCaptionsText');
        this.captionsButton.disabled = this.buildingCaptions || !this.editUri || Object.values(states).includes('running');
        this.captionsButton.title = sources.length ? '' : t('transcript.daihon.editor.noAssetsSpeechTimelineTooltip');
    }

    protected async buildCaptions(): Promise<void> {
        if (this.buildingCaptions || !this.editUri) return;
        this.buildingCaptions = true;
        this.captionsButton.disabled = true;
        try {
            let stopListening: (() => void) | undefined;
            const dialog = new AkariTranscribeDialog(this.editUri.parent, undefined, this.preferences,
                this.projectService, this.annotationsService, this.fileService, this.commands, async (start, end, sourcePath) => {
                    stopListening?.();
                    stopListening = await listenTranscribeRange(this.commands, this.applicationShell, this.opener,
                        this.editUri!.parent.resolve(sourcePath).normalizePath().toString(), start, end);
                    if (dialog.isDisposed) stopListening();
                }, this.messages, uri => this.annotationsService.probeSourceHasAudio({ path: uri })
                    .then(result => result.hasAudio, () => undefined));
            await dialog.open().finally(() => stopListening?.());
            await this.reload();
        } catch (error) {
            this.notifyError(t('transcript.daihon.editor.couldNotCreateCaptionsWithDetailError', { value1: this.errorMessage(error) }));
        } finally {
            this.buildingCaptions = false;
            await this.refreshCaptionsButton().catch(error => this.notifyError(this.errorMessage(error)));
        }
    }

    protected async retimeCaptions(): Promise<void> {
        if (!this.editUri) return;
        const projectRoot = this.editUri.parent.toString();
        try {
            const sources = await this.captionSources();
            const source = sources.length === 1 ? sources[0] : sources.length > 1 ? await this.quickPick.show(
                this.captionSourceChoices(sources),
                { placeholder: t('transcript.daihon.editor.chooseAssetAlignSpeechPlaceholder') }
            ) : undefined;
            if (!source) return;
            let moved = 0;
            let retimeSummary: unknown;
            await this.withHistory(t('transcript.daihon.editor.alignSpeechLabel'), async () => {
                const result = await this.projectService.buildCaptions({ projectRoot, ...{ editUri: this.editUri!.toString() }, source: source.id, retime: true });
                retimeSummary = result;
                moved = captionsRetimeMovedWords(result) ?? 0;
            });
            const history = daihonHistoryService();
            if (history && moved > 0) {
                // withHistory が作る 1 件の履歴が操作を表す。表示文言には実測語数を含める。
                this.notify(`${captionsRetimeLine(moved, retimeSummary)} · ${captionsRetimeHistoryLabel(moved)}`);
            } else {
                this.notify(captionsRetimeLine(moved, retimeSummary));
            }
            await this.reload();
        } catch (error) {
            this.notifyError(t('transcript.daihon.editor.couldNotAlignSpeechWithDetailError', { value1: this.errorMessage(error) }));
        }
    }

    protected async reload(): Promise<boolean> {
        if (this.wordDrag) { this.reloadPendingAfterDrag = true; return false; }
        if (this.rootUri) await this.locateProject(this.rootUri);
        this.scriptDocument = this.scriptUri
            ? readScriptLines(await this.readText(this.scriptUri).catch(() => ''))
            : readScriptLines(null);
        this.restoreSourceGroupState();
        this.playbackRowInitialized = false;
        this.playbackPendingInitialRowId = null;
        this.closeCutRangeEditor();
        this.cutCandidates = [];
        this.updateCutsButton();
        let editSource = '';
        let editReadError: unknown;
        if (this.editUri) {
            try {
                editSource = await retryDaihonRead(async () => {
                    const source = await this.readText(this.editUri!);
                    JSON.parse(source);
                    return source;
                }, ms => this.waitForDaihonReadRetry(ms));
            } catch (error) { editReadError = error; }
        }
        const editForSources = editSource ? JSON.parse(editSource) : {};
        this.syncedSourceIds = new Set((Array.isArray(editForSources.sync_groups) ? editForSources.sync_groups : [])
            .flatMap((group: { members?: Array<{ source?: string }> }) =>
                Array.isArray(group.members) ? group.members.map(member => member.source).filter((id): id is string => typeof id === 'string') : []));
        this.syncedVideoNames = new Map();
        this.syncedVisualIds = new Set((editForSources.tracks ?? [])
            .filter((track: { lane: string }) => track.lane === 'visual')
            .flatMap((track: { items?: Array<{ source?: { src?: string } }> }) =>
                (track.items ?? []).map(item => item.source?.src).filter((id: unknown): id is string => typeof id === 'string')));
        for (const group of Array.isArray(editForSources.sync_groups) ? editForSources.sync_groups : []) {
            const video = group.members?.find((member: { source: string }) =>
                editForSources.tracks?.some((track: { lane: string; items?: Array<{ source?: { src?: string } }> }) =>
                    track.lane === 'visual' && track.items?.some(item => item.source?.src === member.source)));
            const name = editForSources.sources?.find((source: { id: string }) => source.id === video?.source)?.path
                ?.replace(/\\/gu, '/').split('/').pop();
            if (name) for (const member of group.members ?? []) {
                if (member.source !== video.source) this.syncedVideoNames.set(member.source, name);
            }
        }
        this.editSources = selectCaptionSources(editForSources, {}, this.editUri?.parent.toString());
        this.sourceColors = sourceBadgeColors(this.editSources);
        const sourcesKey = JSON.stringify([this.editUri?.toString(),
            this.editSources.map(source => [source.id, source.path])]);
        const materialsChanged = sourcesKey !== this.materialSourcesKey
            || this.loadedSidecarRevision !== this.sidecarRevision;
        if (materialsChanged) {
            this.materialSourcesKey = sourcesKey;
            this.loadedSidecarRevision = this.sidecarRevision;
        }
        const silenceLoad = materialsChanged ? this.loadSilences() : Promise.resolve();
        if (materialsChanged) await this.refreshCaptionsButton(this.editSources).catch(error => {
            this.captionsButton.disabled = true;
            this.notifyError(this.errorMessage(error));
        });
        if (!this.editUri || !this.captionsUri) {
            this.missingCaptionsUri = undefined;
            this.captionRecordings = new Map();
            this.segments = [];
            this.renderRows([]);
            this.showEmpty();
            this.clearDaihonReadError();
            return true;
        }
        try {
            if (editReadError) throw editReadError;
            const [captionsRead, dictionarySource] = await Promise.all([
                retryDaihonRead(async () => {
                    const source = await this.readText(this.captionsUri!);
                    return { source, parsed: parseCaptions(source), root: JSON.parse(source) as unknown };
                }, ms => this.waitForDaihonReadRetry(ms), error => {
                    const missing = isMissingDaihonFile(error);
                    if (!missing) this.missingCaptionsUri = undefined;
                    return !missing || this.missingCaptionsUri !== this.captionsUri?.toString();
                }).catch(error => {
                    if (isMissingDaihonFile(error)) return undefined;
                    throw error;
                }),
                this.readText(this.editUri.parent.resolve('.akari/dictionary.json')).catch(() => '')
            ]);
            if (!captionsRead) {
                this.missingCaptionsUri = this.captionsUri.toString();
                this.captionRecordings = new Map();
                this.segments = [];
                this.renderRows([]);
                this.showEmpty(t('transcript.akariDaihonWidget.ui.noCaptionsYetCreateOneSeeHereMessage'));
                this.clearDaihonReadError();
                return true;
            }
            this.missingCaptionsUri = undefined;
            const { source: captionsSource, parsed, root: captionsRoot } = captionsRead;
            this.lastAppliedCaptionSource = captionsSource;
            this.speakerDictionary = parseSpeakerDictionary(dictionarySource);
            this.captionsRoot = captionsRoot;
            this.displayKnobs = readDaihonDisplayKnobs(this.captionsRoot);
            const shape = readCaptionShape(this.captionsRoot);
            this.displayKnobs = { ...this.displayKnobs, maxLineUnits: shape.chars, lines: shape.lines };
            this.updateDisplayButton();
            const extras = this.captionExtras(captionsSource);
            this.captionExtraById = extras;
            this.sourceCaptions = parsed.captions;
            this.defaultCaptionTextStyle = parsed.shape.defaultTextStyle;
            const edit = JSON.parse(editSource) as { output?: { fps?: number } };
            this.editFps = edit.output?.fps || 30;
            this.captionRecordings = captionRecordingsFromEdit(edit, this.editFps);
            const captions = this.daihonCaptionsForDisplay();
            const previousWordMarks = this.wordPresetByRowId;
            this.wordPresetByRowId = this.resolveWordPresets(this.captionsRoot, captions);
            this.segments = this.timelineSegments(editSource, captions.length > 0);
            const next = buildDaihonRows(captions, this.segments, this.editFps);
            this.attachments = attachmentRanges(edit as Parameters<typeof attachmentRanges>[0], next,
                this.sourceCaptions.filter(caption => caption.timeDomain === 'output').length);
            this.handEditedCaptionIds.clear();
            if (materialsChanged) {
                this.cutSources = [];
                for (const source of this.editSources) {
                    const artifacts = await this.projectService.readTranscribeArtifacts({ projectRoot: this.editUri.parent.toString(), relativePath: source.path })
                        .catch(error => { this.notifyError(t('transcript.akariDaihonWidget.ui.couldNotReadCutCandidateMarksError', { error: this.errorMessage(error) })); return undefined; });
                    this.cutSources.push({ sourceId: source.id, cuts: artifacts?.cuts ?? null });
                }
            }
            for (const source of this.cutSources) {
                const cuts = source.cuts;
                for (const line of handEditedLines(cuts)) {
                    const caption = captions[line - 1]; if (caption) this.handEditedCaptionIds.add(caption.id);
                }
            }
            if (this.candidateBar?.target.kind === 'silence') await silenceLoad;
            this.cutCandidates = this.collectCutCandidates(next);
            this.updateCutsButton();
            const cutSourceChanged = this.cutEditSource !== editSource;
            this.cutEditSource = editSource;
            this.cutSpans = deriveDaihonCutSpans(next, this.rowGapsForRows(next), this.segments,
                this.editFps, row => this.sourceIdForRow(row));
            const activeCandidateBar = this.candidateBar;
            this.renderRows(next, cutSourceChanged, changedWordMarkRows(previousWordMarks, this.wordPresetByRowId));
            if (activeCandidateBar && (!this.candidateBar || this.candidateBar === activeCandidateBar)) {
                this.candidateBar = this.cutCandidates.some(candidate =>
                    candidate.id === activeCandidateBar.target.id
                    && candidate.kind === activeCandidateBar.target.kind
                    && candidate.rowId === activeCandidateBar.target.rowId
                    && candidate.sourceId === activeCandidateBar.target.sourceId
                    && candidate.start === activeCandidateBar.target.start
                    && candidate.end === activeCandidateBar.target.end)
                    ? activeCandidateBar : undefined;
                this.renderActionBar();
            }
            for (const [id, elements] of this.elements) elements.root.style.borderLeft = this.handEditedCaptionIds.has(id) ? '3px solid #6fa8ff' : '';
            this.refreshDockLook();
            this.clearDaihonReadError();
            if (parsed.warnings.length) this.notify(parsed.warnings[0]);
            return true;
        } catch (error) {
            this.captionRecordings = new Map();
            const missing = isMissingDaihonFile(error);
            this.missingCaptionsUri = undefined;
            if (missing) {
                this.renderRows([]);
                this.showEmpty();
                this.clearDaihonReadError();
            } else {
                this.showDaihonReadError(t('transcript.akariDaihonWidget.ui.couldNotReadScriptError'), error);
            }
            return missing;
        }
    }

    protected timelineSegments(source: string, hasCaptions: boolean): TimelineSegment[] {
        const raw = JSON.parse(source) as { version?: number; cuts?: unknown[]; output?: { fps?: number } };
        if (raw.version === 2) {
            const internal = readInternalEdit(source, { hasCaptions });
            const legacy = projectLegacyEdit(internal);
            return buildCaptionTimelineSegments(legacy.cuts, internal, { fps: legacy.fps });
        }
        return buildCaptionTimelineSegments(Array.isArray(raw.cuts) ? raw.cuts as any[] : [], undefined, {
            fps: raw.output?.fps
        });
    }

    protected daihonCaptionsForDisplay(knobs = this.displayKnobs): DaihonCaptionLike[] {
        const policy = daihonDisplayPolicyForWrite(this.captionsRoot, knobs);
        this.captionOverflowUnitsById.clear();
        this.wordUnitsByRowId.clear();
        return this.sourceCaptions.filter(caption => caption.timeDomain !== 'output').map(caption => this.toDaihonCaption(
            caption, this.captionExtraById.get(caption.id), policy
        ));
    }

    protected toDaihonCaption(
        caption: Caption,
        extras: CaptionExtras | undefined,
        policy: CaptionDisplayPolicy
    ): DaihonCaptionLike {
        this.captionOverflowUnitsById.delete(caption.id);
        let displayFragments: string[] | undefined;
        if (extras?.hasDisplayFragments) {
            const manual = extras.displayFragments;
            const valid = Array.isArray(manual) && manual.length >= 1 && manual.length <= 6
                && manual.every(fragment => fragment.trim().length > 0
                    && fragment.normalize() === fragment && measureCaptionUnits(fragment) <= policy.max_line_units)
                && manual.join('') === caption.text;
            if (valid) displayFragments = manual;
            else this.captionOverflowUnitsById.set(caption.id, policy.max_line_units);
        } else {
            displayFragments = this.automaticDisplayFragments(caption.id, caption.text, policy);
        }
        const selectable = selectableCaptionWords(caption.text, caption.start, caption.end, caption.words);
        const units = this.wordUnit === 'word'
            ? groupTokensIntoWords(caption.text, selectable)
            : selectable.map((word, index) => ({ ...word, tokenFrom: index, tokenTo: index }));
        if (units.length) this.wordUnitsByRowId.set(caption.id, units);
        return {
            id: caption.id,
            start: caption.start,
            end: caption.end,
            text: caption.text,
            ...(caption.displayText ? { displayText: caption.displayText } : {}),
            speaker: caption.speaker ?? null,
            ...(caption.src ? { src: caption.src } : {}),
            style: caption.style ?? null,
            edited: caption.edited,
            ...(units.length ? { words: units.map(({ text, start, end }) => ({ text, start, end })) } : {}),
            ...(displayFragments ? { displayFragments } : {}),
            ...(extras?.timeDomain ? { timeDomain: extras.timeDomain } : {}),
            ...(extras?.unrecognized ? { unrecognized: extras.unrecognized } : {}),
            ...(extras?.stylePreset ? { stylePreset: extras.stylePreset } : {})
        };
    }

    protected automaticDisplayFragments(
        captionId: string,
        text: string,
        policy: CaptionDisplayPolicy
    ): string[] | undefined {
        try {
            const effective = policy.wrap === 'fold'
                ? { ...policy, max_line_units: policy.max_line_units * (policy.lines ?? 1) }
                : policy;
            const cache = this.automaticFragmentCache ??= new DaihonFragmentCache();
            const key = cache.key(text, effective);
            const units = measureCaptionUnits(text);
            const split = (): DaihonFragmentResult => {
                if (certainFragmentOverflow(units, effective.max_line_units)) return { overflow: true };
                const result = splitCaptionFragments(text, effective);
                return { fragments: result.fragments.length > 1 ? result.fragments : undefined,
                    overflow: !!result.overflow };
            };
            let result = cache.get(key);
            if (!result && units >= 48 && this.isAttached
                && !certainFragmentOverflow(units, effective.max_line_units)) {
                this.scheduleAutomaticFragments(captionId, key, split);
                return undefined;
            }
            result ??= cache.compute(key, split);
            if (result.overflow) {
                this.captionOverflowUnitsById.set(captionId, policy.max_line_units);
                return undefined;
            }
            return result.fragments;
        } catch {
            return undefined;
        }
    }

    protected scheduleAutomaticFragments(captionId: string, key: string, split: () => DaihonFragmentResult): void {
        const pending = this.pendingAutomaticFragments ??= new Map();
        const previous = pending.get(captionId);
        if (previous?.key === key) return;
        if (previous) clearTimeout(previous.timer);
        const editKey = this.editUri?.toString();
        const timer = setTimeout(() => {
            if (pending.get(captionId)?.key !== key || this.isDisposed) return;
            pending.delete(captionId);
            try {
                this.automaticFragmentCache.compute(key, split);
                if (this.editUri?.toString() !== editKey) return;
                const caption = this.sourceCaptions.find(item => item.id === captionId);
                if (!caption || this.captionExtraById.get(captionId)?.hasDisplayFragments) return;
                const policy = daihonDisplayPolicyForWrite(this.captionsRoot, this.displayKnobs);
                const effective = policy.wrap === 'fold'
                    ? { ...policy, max_line_units: policy.max_line_units * (policy.lines ?? 1) }
                    : policy;
                if (this.automaticFragmentCache.key(caption.text, effective) !== key) return;
                const [row] = buildDaihonRows([
                    this.toDaihonCaption(caption, this.captionExtraById.get(captionId), policy)
                ], this.segments, this.editFps);
                const index = this.rows.findIndex(item => item.id === captionId);
                if (row && index >= 0 && this.editing?.id !== captionId && this.elements.has(captionId)) {
                    this.rows[index] = row;
                    this.replaceRenderedRow(row);
                }
            } catch (error) {
                console.warn(t('transcript.akariDaihonWidget.ui.couldNotUpdateAutomaticDisplayBreaksError'), error);
            }
        }, 700);
        pending.set(captionId, { key, timer });
    }

    protected captionExtras(source: string): Map<string, CaptionExtras> {
        const root = JSON.parse(source) as unknown;
        const records = Array.isArray(root)
            ? root
            : root && typeof root === 'object' && Array.isArray((root as { captions?: unknown[] }).captions)
                ? (root as { captions: unknown[] }).captions : [];
        const result = new Map<string, CaptionExtras>();
        for (const value of records) {
            if (!value || typeof value !== 'object') continue;
            const record = value as Record<string, unknown>;
            if (typeof record.id !== 'string') continue;
            const hasDisplayFragments = Object.prototype.hasOwnProperty.call(record, 'display_fragments');
            const displayFragments = Array.isArray(record.display_fragments)
                && record.display_fragments.every(fragment => typeof fragment === 'string')
                ? record.display_fragments as string[] : undefined;
            const timeDomain = record.time_domain === 'output' ? 'output' as const
                : record.time_domain === 'source' ? 'source' as const : undefined;
            const unrecognized = Array.isArray(record.unrecognized)
                ? record.unrecognized.flatMap(value => {
                    if (!value || typeof value !== 'object') return [];
                    const span = value as Record<string, unknown>;
                    return typeof span.start === 'number' && Number.isFinite(span.start)
                        && typeof span.end === 'number' && Number.isFinite(span.end)
                        && span.start <= span.end
                        ? [{ start: span.start, end: span.end }] : [];
                }) : undefined;
            const sources = record.style_sources as { look?: { kind?: string; id?: string } } | undefined;
            const lookSource = sources?.look;
            const stylePreset = typeof record.style_preset === 'string' ? record.style_preset
                : lookSource?.kind === 'builtin' && typeof lookSource.id === 'string' ? lookSource.id : undefined;
            const hasDisplayTiming = Object.prototype.hasOwnProperty.call(record, 'display_timing');
            const hasTextStyle = Object.prototype.hasOwnProperty.call(record, 'text_style');
            result.set(record.id, {
                ...(hasDisplayFragments ? { hasDisplayFragments: true } : {}),
                ...(displayFragments ? { displayFragments } : {}),
                ...(timeDomain ? { timeDomain } : {}),
                ...(unrecognized?.length ? { unrecognized } : {}),
                ...(stylePreset ? { stylePreset } : {}),
                ...(hasDisplayTiming ? { displayTiming: readDisplayTiming(record.display_timing) } : {}),
                ...(hasTextStyle ? { animationInId: readGearAnimationId(record.text_style) } : {})
            });
        }
        return result;
    }

    protected resolveWordPresets(root: unknown, captions: DaihonCaptionLike[]): Map<string, (string | { color?: string; background?: string } | undefined)[]> {
        if (!root || typeof root !== 'object') return new Map();
        const emphasisWords = Array.isArray((root as { emphasis_words?: unknown[] }).emphasis_words)
            ? (root as { emphasis_words: unknown[] }).emphasis_words : [];
        const candidates = emphasisWords.flatMap(value => {
            if (!value || typeof value !== 'object') return [];
            const record = value as Record<string, unknown>;
            return typeof record.style_preset === 'string' && record.style_preset.length > 0
                && typeof record.t_start === 'number' && Number.isFinite(record.t_start) && record.t_start >= 0
                && typeof record.t_end === 'number' && Number.isFinite(record.t_end) && record.t_end > record.t_start
                && (record.src === undefined || (typeof record.src === 'string' && /\S/u.test(record.src)))
                ? [record as { style_preset: string; t_start: number; t_end: number; src?: string }] : [];
        });
        const emphasisBySource = new Map<string, typeof candidates>();
        const result = new Map<string, (string | { color?: string; background?: string } | undefined)[]>();
        const rootRows = Array.isArray(root) ? root as Array<{ id?: string; runs?: Array<{ from: number; to: number;
            look?: { color?: string; background?: { color?: string } } }> }>
            : Array.isArray((root as { captions?: unknown }).captions)
            ? (root as { captions: Array<{ id?: string; runs?: Array<{ from: number; to: number;
                look?: { color?: string; background?: { color?: string } } }> }> }).captions : [];
        const runsByRow = new Map(rootRows.flatMap(row => row.id && Array.isArray(row.runs)
            ? [[row.id, row.runs] as const] : []));
        for (const caption of captions) {
            if (!caption.words?.length) continue;
            const runs = runsByRow.get(caption.id) ?? [];
            const display = caption.displayText ?? caption.text;
            const legacyEligible = caption.timeDomain !== 'output'
                && caption.words.map(word => word.text).join('') === caption.text;
            let relevant = candidates;
            if (caption.src) {
                let matched = emphasisBySource.get(caption.src);
                if (!matched) {
                    matched = candidates.filter(item => !item.src || item.src === caption.src);
                    emphasisBySource.set(caption.src, matched);
                }
                relevant = matched;
            }
            const presets: Array<string | { color?: string; background?: string } | undefined> = caption.words.map(word => !legacyEligible ? undefined : relevant.find(emphasis => {
                return Math.min(word.end, emphasis.t_end) - Math.max(word.start, emphasis.t_start) > 0.000001;
            })?.style_preset);
            if (runs.length && caption.words.map(word => word.text).join('') === caption.text) {
                const units = caption.words.map((word, index) => ({ ...word, tokenFrom: index, tokenTo: index }));
                const reasons = { words: '', display: '', empty: '' };
                caption.words.forEach((_word, index) => {
                    const mapped = wordSelectionToCaptionRange({ text: caption.text, display_text: display,
                        words: caption.words }, units, { a: index, b: index }, reasons);
                    if ('reason' in mapped) return;
                    const run = runs.find(candidate => candidate.from < mapped.range.to
                        && candidate.to > mapped.range.from && candidate.look);
                    if (run?.look) presets[index] = { color: run.look.color, background: run.look.background?.color };
                });
            }
            if (presets.some(Boolean)) result.set(caption.id, presets);
        }
        return result;
    }

    protected async loadSilences(): Promise<void> {
        if (!this.editUri) return;
        const sources = [...this.editSources];
        const next = new Map<string, DaihonSilenceSpan[]>();
        const timingSnapSilences = (root: unknown): unknown => {
            if (!root || typeof root !== 'object') return undefined;
            const record = root as Record<string, unknown>;
            const direct = record.timing_snap;
            if (direct && typeof direct === 'object'
                && Object.prototype.hasOwnProperty.call(direct, 'silences')) {
                return (direct as { silences?: unknown }).silences;
            }
            if (!Array.isArray(record.observations)) return undefined;
            for (let index = record.observations.length - 1; index >= 0; index--) {
                const observation = record.observations[index];
                if (!observation || typeof observation !== 'object') continue;
                const candidate = observation as { kind?: unknown; args?: unknown };
                if (candidate.kind !== 'transcribe' || !candidate.args || typeof candidate.args !== 'object') continue;
                const timing = (candidate.args as { timing_snap?: unknown }).timing_snap;
                if (timing && typeof timing === 'object' && Object.prototype.hasOwnProperty.call(timing, 'silences')) {
                    return (timing as { silences?: unknown }).silences;
                }
            }
            return undefined;
        };
        await Promise.all(sources.map(async source => {
            const sidecar = this.editUri!.parent.resolve(`.akari/sidecars/${source.path}.analysis`);
            let raw: unknown;
            try { raw = timingSnapSilences(JSON.parse(await this.readText(sidecar.resolve('analysis.json')))); } catch { /* fallback */ }
            if (raw === undefined) {
                try {
                    const stat = await this.fileService.resolve(sidecar.resolve('transcripts'));
                    const transcripts = [...(stat.children ?? [])]
                        .filter(child => child.isFile && child.resource.path.base.endsWith('.json'))
                        .sort((left, right) => right.resource.path.base.localeCompare(left.resource.path.base));
                    for (const transcript of transcripts) {
                        try { raw = timingSnapSilences(JSON.parse(await this.readText(transcript.resource))); } catch { /* next */ }
                        if (raw !== undefined) break;
                    }
                } catch { /* fallback */ }
            }
            if (raw === undefined) {
                try {
                    const result = await this.annotationsService.getClipSilences({
                        projectRootUri: this.editUri!.parent.toString(),
                        videoUri: this.editUri!.parent.resolve(source.path).normalizePath().toString(),
                        noiseDb: DAIHON_SILENCE_DETECT_DEFAULTS.noiseDb,
                        minSec: DAIHON_SILENCE_DETECT_DEFAULTS.minSec
                    });
                    if (result.status === 'ready') raw = result.silences;
                } catch { /* keep legacy gaps */ }
            }
            if (raw !== undefined) next.set(source.id, parseSilenceSpans(raw));
        }));
        if (sources.length !== this.editSources.length
            || sources.some((source, index) => source.id !== this.editSources[index]?.id)) return;
        this.silencesBySourceId = next;
        if (this.rows.length) {
            this.cutCandidates = this.collectCutCandidates(this.rows);
            this.updateCutsButton();
            this.refreshRowGapChips();
        }
    }

    protected silencesForSeconds(seconds: number): DaihonSilenceSpan[] {
        const segment = this.segments.find(candidate => candidate.kind === 'src'
            && (candidate.in ?? Number.POSITIVE_INFINITY) <= seconds
            && (candidate.out ?? Number.NEGATIVE_INFINITY) >= seconds);
        const sourceId = segment?.src ?? this.editSources[0]?.id;
        return sourceId ? this.silencesBySourceId.get(sourceId) ?? [] : [];
    }

    /** 行が属する素材 id。行に src が無ければ captions.json 側の同 id の字幕から引く。 */
    protected sourceIdForRow(row: { id: string; src?: string | null }): string | undefined {
        if (typeof row.src === 'string' && row.src.length > 0) return row.src;
        return this.sourceCaptions.find(candidate => candidate.id === row.id)?.src;
    }

    protected displaySourceIdForRow(row: { id: string; src?: string | null }): string | undefined {
        return this.sourceIdForRow(row) ?? (this.editSources.length === 1 ? this.editSources[0].id : undefined);
    }

    protected rowSourceIdsForDisplay(): string[] {
        return this.activeSourceIds ?? [];
    }

    protected audioOnlyCutReason(row: { id: string; src?: string | null }): string | undefined {
        const sourceId = this.sourceIdForRow(row);
        if (!sourceId) return undefined;
        if (this.syncedSourceIds?.has(sourceId)) return this.syncedVideoNames?.has(sourceId)
            || this.syncedVisualIds?.has(sourceId)
            ? undefined : t('transcript.daihon.editor.syncedVideoNotTimelineMessage');
        const sourceSegments = this.segments.filter(segment => segment.kind === 'src' && segment.src === sourceId);
        return sourceSegments.length > 0 && sourceSegments.every(segment => segment.cutIndex === null)
            ? t('transcript.daihon.editor.audioOnlyCutUnavailableNotice')
            : undefined;
    }

    /** 行ごとの無音。src → 秒（従来の 1 素材フォールバック） → 空 の順に解決する。 */
    protected silencesForRow(row: { id: string; start: number; src?: string | null }): DaihonSilenceSpan[] {
        const sourceId = this.sourceIdForRow(row);
        if (sourceId) return this.silencesBySourceId.get(sourceId) ?? [];
        return this.silencesForSeconds(row.start);
    }

    /** 行に素材 id を添えて行ごとの無音で行間チップを引く。 */
    protected rowGapsForRows(rows: readonly DaihonRow[]): DaihonRowGap[] {
        const withSource = rows.map(row => ({ ...row, src: this.sourceIdForRow(row) }));
        return rowGapsWithSilences(withSource, row => this.silencesForRow(row));
    }

    protected collectCutCandidates(rows: readonly DaihonRow[]): DaihonCutCandidate[] {
        return collectDaihonCutCandidates(rows.map(row => ({ ...row, src: this.sourceIdForRow(row) ?? null })), {
            minGapSec: this.silenceMin, keepSec: this.silenceKeep,
            silences: row => this.silencesForRow(row), sources: this.cutSources, segments: this.segments
        });
    }

    protected cuttableCandidates(candidates: readonly DaihonCutCandidate[]): DaihonCutCandidate[] {
        return candidates.filter(candidate => {
            const row = this.rows.find(item => item.id === candidate.rowId);
            return !row || !this.audioOnlyCutReason(row);
        });
    }

    protected updateCutsButton(): void {
        const count = this.cuttableCandidates(this.cutCandidates).length;
        this.cutsButton.textContent = t('transcript.daihon.editor.cutRefineCutsWithValueText', { value1: count ? ` · ${count}` : '' });
        this.updateSourceBand();
    }

    protected restoreSourceGroupState(): void {
        const key = this.editUri ? sourceGroupStorageKey(this.editUri.normalizePath().toString()) : undefined;
        if (key === this.sourceGroupProjectKey) return;
        this.sourceGroupProjectKey = key;
        let saved: unknown;
        try { saved = key ? JSON.parse(localStorage.getItem(key) ?? 'null') : null; } catch { saved = null; }
        const state = normalizeSourceGroupState(saved);
        this.openSourceGroupIds = new Set(state.openSourceIds);
        this.savedOpenSourceGroupIds = new Set(state.openSourceIds);
        this.sourceChipsExpanded = state.chipsExpanded;
        this.playbackRowInitialized = false;
        this.playbackRowId = null;
        this.playbackWasPlaying = false;
        this.playbackPendingInitialRowId = null;
    }

    protected saveSourceGroupState(): void {
        if (!this.sourceGroupProjectKey) return;
        try {
            localStorage.setItem(this.sourceGroupProjectKey, JSON.stringify({
                openSourceIds: [...this.savedOpenSourceGroupIds], chipsExpanded: this.sourceChipsExpanded
            }));
        } catch { /* storage can be disabled */ }
    }

    protected setSourceGroupOpen(key: string, open: boolean, save = false): void {
        if (open) this.openSourceGroupIds.add(key);
        else this.openSourceGroupIds.delete(key);
        if (!open && save && this.selectionRevealTargetId
            && this.sourceGroups.some(group => group.key === key && group.rowIds.includes(this.selectionRevealTargetId!))) {
            if (this.selectionRevealFrame) cancelAnimationFrame(this.selectionRevealFrame);
            this.selectionRevealFrame = 0;
            this.selectionRevealInterrupted = true;
        }
        if (!open && save && this.playbackPendingInitialRowId
            && this.sourceGroups.some(group => group.key === key && group.rowIds.includes(this.playbackPendingInitialRowId!))) {
            this.playbackPendingInitialRowId = null;
        }
        if (save) {
            if (open) this.savedOpenSourceGroupIds.add(key);
            else this.savedOpenSourceGroupIds.delete(key);
        }
        this.applySourceGroupVisibility();
        if (save) this.saveSourceGroupState();
    }

    protected revealSourceGroupForRow(rowId: string | null | undefined): boolean {
        if (!rowId) return false;
        const group = this.sourceGroups?.find(candidate => candidate.rowIds.includes(rowId));
        if (group && !this.openSourceGroupIds.has(group.key)) {
            this.setSourceGroupOpen(group.key, true);
            return true;
        }
        return false;
    }

    protected applySourceGroupVisibility(): void {
        const keyByRow = new Map(this.sourceGroups.flatMap(group => group.rowIds.map(id => [id, group.key] as const)));
        for (const group of this.sourceGroups) {
            const open = this.openSourceGroupIds.has(group.key);
            const heading = this.rowsNode.querySelector<HTMLButtonElement>(`.akari-daihon-source-heading[data-first-row-id="${CSS.escape(group.firstRowId)}"]`);
            if (heading) {
                heading.setAttribute('aria-expanded', String(open));
                const arrow = heading.querySelector('.akari-daihon-source-arrow');
                if (arrow) arrow.textContent = open ? '▾' : '▸';
            }
            for (const id of group.rowIds) this.elements.get(id)?.root.classList.toggle('source-collapsed', !open);
        }
        this.rowsNode.querySelectorAll<HTMLElement>('.akari-daihon-gapzone,.akari-daihon-gapdraft').forEach(zone => {
            const previousKey = keyByRow.get(zone.dataset.prevRowId ?? '');
            const nextKey = keyByRow.get(zone.dataset.nextRowId ?? '');
            zone.classList.toggle('source-collapsed', !previousKey || !nextKey
                || !this.openSourceGroupIds.has(previousKey) || !this.openSourceGroupIds.has(nextKey));
        });
    }

    protected renderSourceGroups(): void {
        this.rowsNode.querySelectorAll('.akari-daihon-source-heading').forEach(node => node.remove());
        this.sourceGroups = groupSourceRows(this.rows.map(row => ({
            id: row.id, sourceId: this.displaySourceIdForRow(row), start: row.start, end: row.end
        })));
        for (const group of this.sourceGroups) {
            const heading = document.createElement('button');
            heading.type = 'button';
            heading.className = 'akari-daihon-source-heading';
            heading.dataset.firstRowId = group.firstRowId;
            const source = this.editSources.find(candidate => candidate.id === group.sourceId);
            heading.title = source?.path ?? group.sourceId ?? t('transcript.akariDaihonWidget.ui.noSourceSelectedLabel');
            const arrow = document.createElement('span'); arrow.className = 'akari-daihon-source-arrow';
            const dot = document.createElement('span'); dot.className = 'akari-daihon-source-dot';
            dot.style.setProperty('--daihon-source-color', group.sourceId ? this.sourceColors.get(group.sourceId) ?? 'var(--akari-muted)' : 'var(--akari-muted)');
            const name = document.createElement('span'); name.className = 'akari-daihon-source-heading-name';
            name.textContent = source ? sourceBadgeName(source) : group.sourceId ?? t('transcript.akariDaihonWidget.ui.noSourceSelectedLabel');
            const meta = document.createElement('span'); meta.className = 'akari-daihon-source-heading-meta';
            const seconds = Math.max(0, Math.round(group.duration));
            meta.textContent = t('transcript.akariDaihonWidget.ui.sourceRowsLabel', { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, '0'), rowCount: group.rowIds.length, n: group.rowIds.length });
            heading.append(arrow, dot, name, meta);
            heading.addEventListener('click', () => this.setSourceGroupOpen(group.key, !this.openSourceGroupIds.has(group.key), true));
            this.elements.get(group.firstRowId)?.root.before(heading);
        }
        this.applySourceGroupVisibility();
    }

    protected updateSourceBand(): void {
        if (!this.sourceBand) return;
        this.sourceBand.replaceChildren();
        const sources = this.editSources;
        const rowIds = this.rowSourceIdsForDisplay();
        const visibleIds = visibleSourceIds(rowIds, this.hiddenSourceIds);
        const main = document.createElement('div'); main.className = 'akari-daihon-source-main';
        const toggle = document.createElement('button'); toggle.type = 'button';
        toggle.className = 'akari-daihon-source-toggle';
        const toggleArrow = document.createElement('span'); toggleArrow.className = 'akari-daihon-source-toggle-arrow';
        toggleArrow.textContent = this.sourceChipsExpanded ? '▾' : '▸';
        toggle.append(toggleArrow, document.createTextNode(t('transcript.akariDaihonWidget.ui.sourceCountLabel', { count: sources.length })));
        toggle.setAttribute('aria-expanded', String(this.sourceChipsExpanded));
        toggle.addEventListener('click', () => {
            this.sourceChipsExpanded = !this.sourceChipsExpanded;
            this.saveSourceGroupState();
            this.updateSourceBand();
        });
        main.appendChild(toggle);
        const chips = document.createElement('div'); chips.className = 'akari-daihon-source-chips';
        chips.hidden = !this.sourceChipsExpanded;
        if (!sources.length) {
            const name = document.createElement('span'); name.className = 'akari-daihon-source-name';
            name.textContent = t('transcript.akariDaihonWidget.ui.noSourceLabel'); chips.appendChild(name);
        }
        for (const source of sources) {
            const hasRows = rowIds.includes(source.id);
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'akari-daihon-source-chip';
            chip.style.setProperty('--daihon-source-color', this.sourceColors.get(source.id) ?? '');
            chip.setAttribute('aria-pressed', String(hasRows && visibleIds.includes(source.id)));
            chip.disabled = !hasRows || (visibleIds.length === 1 && visibleIds[0] === source.id);
            chip.title = hasRows ? source.path : t('transcript.daihon.editor.notTranscribedWithValueTooltip', { value1: source.path });
            const syncName = this.syncedVideoNames.get(source.id);
            if (syncName) chip.title = t('transcript.daihon.editor.syncedWithValuesTooltip', { value1: chip.title, value2: syncName });
            if (!hasRows) chip.classList.add('untranscribed');
            const dot = document.createElement('span'); dot.className = 'akari-daihon-source-dot';
            const name = document.createElement('span'); name.className = 'akari-daihon-source-chip-name';
            name.textContent = sourceBadgeName(source);
            chip.append(dot, name);
            if (syncName) {
                const sync = document.createElement('span');
                sync.textContent = t('transcript.daihon.editor.syncedWithValueText', { value1: syncName });
                sync.style.cssText = 'font-size:10px;white-space:nowrap;color:var(--akari-muted)';
                chip.append(sync);
            }
            if (this.sourceCaptions.some(caption => caption.src === source.id)
                || (sources.length === 1 && this.sourceCaptions.length > 0)) {
                const done = document.createElement('span');
                done.className = 'akari-daihon-source-chip-done';
                done.textContent = '✓'; done.title = t('transcript.daihon.editor.transcribedTooltip');
                chip.appendChild(done);
            }
            chip.addEventListener('click', () => {
                const nextVisible = toggleSourceId(rowIds, visibleSourceIds(rowIds, this.hiddenSourceIds), source.id);
                this.hiddenSourceIds = rowIds.filter(id => !nextVisible.includes(id));
                this.updateSourceBand();
                void this.preferences.set(DAIHON_HIDDEN_SOURCES_PREFERENCE, this.hiddenSourceIds, PreferenceScope.Workspace)
                    .catch(error => this.notifyError(this.errorMessage(error)));
            });
            chips.appendChild(chip);
        }
        const lines = document.createElement('span');
        lines.className = 'akari-daihon-source-lines';
        lines.textContent = t('transcript.daihon.editor.linesWithCountText', { value1: this.rows.length, n: this.rows.length });
        const grow = document.createElement('span'); grow.className = 'grow';
        const allOpen = document.createElement('button'); allOpen.type = 'button';
        allOpen.className = 'akari-daihon-source-all'; allOpen.textContent = t('transcript.akariDaihonWidget.ui.openAllAction');
        allOpen.addEventListener('click', () => {
            for (const group of this.sourceGroups) {
                this.openSourceGroupIds.add(group.key);
                this.savedOpenSourceGroupIds.add(group.key);
            }
            this.applySourceGroupVisibility(); this.saveSourceGroupState();
        });
        const allClose = document.createElement('button'); allClose.type = 'button';
        allClose.className = 'akari-daihon-source-all'; allClose.textContent = t('transcript.akariDaihonWidget.ui.closeAllAction');
        allClose.addEventListener('click', () => {
            if (this.selectionRevealFrame) cancelAnimationFrame(this.selectionRevealFrame);
            this.selectionRevealFrame = 0;
            this.selectionRevealInterrupted = true;
            this.playbackPendingInitialRowId = null;
            this.openSourceGroupIds.clear(); this.savedOpenSourceGroupIds.clear();
            this.applySourceGroupVisibility(); this.saveSourceGroupState();
        });
        const label = document.createElement('label');
        const check = document.createElement('input'); check.type = 'checkbox'; check.checked = this.showCutMarks;
        check.addEventListener('change', () => {
            this.showCutMarks = check.checked;
            this.renderRows(buildDaihonRows(this.daihonCaptionsForDisplay(), this.segments), true);
            void this.preferences.set(DAIHON_SHOW_CUT_MARKS_PREFERENCE, this.showCutMarks, PreferenceScope.User)
                .catch(error => this.notifyError(this.errorMessage(error)));
        });
        label.append(check, document.createTextNode(t('transcript.akariDaihonWidget.ui.cutCandidateMarksLabel')));
        main.append(lines, grow, allOpen, allClose, label);
        this.sourceBand.append(main, chips);
        this.applyQcFilter();
    }

    protected openMorePop(anchor: HTMLElement): void {
        const pop = this.openPop(anchor, 220);
        pop.append(
            this.popButton(t('transcript.daihon.editor.ongoingNarrateAllAction'), () => {
                this.closePop();
                void this.commands.executeCommand('akari.caption.readAloud',
                    { captionIds: this.sourceCaptions.map(caption => caption.id) }, this.editUri?.toString());
            }),
            this.popButton(t('transcript.daihon.editor.ongoingAlignSpeechAction'), () => { this.closePop(); void this.retimeCaptions(); }),
            this.popButton(t('transcript.daihon.editor.editHistoryAction'), () => { void this.openHistoryPop(anchor); })
        );
    }

    protected readSelectedRowsAloud(): void {
        const captionIds = [...this.selection.selected];
        if (!captionIds.length) return;
        void this.commands.executeCommand('akari.caption.readAloud',
            { captionIds }, this.editUri?.toString());
    }

    protected renderActionBar(): void {
        const bar = this.actionBar;
        if (!bar) return;
        bar.replaceChildren();
        const add = (label: string, run: () => void): HTMLButtonElement => {
            const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
            button.addEventListener('click', event => { event.stopPropagation(); this.closePop(); run(); });
            bar.append(button);
            return button;
        };
        const title = document.createElement('strong');
        if (this.candidateBar) {
            title.textContent = this.candidateBar.title; bar.append(title);
            for (const action of this.candidateBar.actions) {
                const button = add(action.label, () => {
                    action.run();
                    if (!action.keepOpen) {
                        this.candidateBar = undefined;
                        this.renderActionBar();
                    }
                });
                button.disabled = !!action.disabledReason;
                if (action.disabledReason) button.title = action.disabledReason;
            }
        } else if (this.wordRanges.length) {
            const summary = wordRangeSummary(this.selectionRows(), this.wordRanges);
            title.textContent = wordSelectionHeading(summary.text, bar.clientWidth > 480 ? 7 : 4);
            title.title = summary.text; bar.append(title);
            add(t('transcript.daihon.editor.editLabel'), () => {
                const row = this.rows.find(item => item.id === this.wordRanges[0]?.row);
                if (row) this.startEdit(row);
            });
            const wordLook = add(t('transcript.daihon.editor.selectedWordsOnlyShortAction'), () => this.openRowDock('emphasis'));
            wordLook.title = t('transcript.daihon.editor.selectedWordsOnlyAction');
            wordLook.setAttribute('aria-label', wordLook.title);
            const wordCut = add(t('transcript.daihon.editor.cutCutVideoLabel'), () => this.openCutRangeEditorForSelection());
            const wordCutRow = this.rows.find(item => item.id === this.wordRanges[0]?.row);
            const wordCutReason = wordCutRow && this.audioOnlyCutReason(wordCutRow);
            wordCut.disabled = !!wordCutReason;
            if (wordCutReason) wordCut.title = wordCutReason;
            add(t('transcript.daihon.editor.removeOnlyFromCaptionsKeepAudioLabel'), () => void this.removeSelectedCaptionWords());
            add(t('transcript.daihon.editor.addPauseLabel'), () => {
                const range = this.wordRanges[0]; const row = this.rows.find(item => item.id === range?.row);
                if (row && range) void this.insertPause(row, range.a);
            });
        } else if (this.selection.selected.length) {
            title.textContent = t('transcript.daihon.editor.linesSelectedWithCountText', { value1: this.selection.selected.length, n: this.selection.selected.length }); bar.append(title);
            add(t('transcript.daihon.editor.narrationLabel'), () => this.readSelectedRowsAloud());
            const voiceRows = this.rows.filter(item => this.selection.selected.includes(item.id) && item.outStart !== null)
                .sort((left, right) => left.outStart! - right.outStart!);
            const voice = add(t('transcript.daihon.editor.microphoneVoiceoverLabel'), () => {
                if (!voiceRows.length) return;
                void this.commands.executeCommand('akari.voice.record', {
                    editUri: this.editUri?.toString(),
                    script: { text: voiceRows.map(row => row.text).join('\n'), start: voiceRows[0].outStart!,
                        ...(voiceRows[voiceRows.length - 1].outEnd === null ? {} : { end: voiceRows[voiceRows.length - 1].outEnd! }),
                        ...(voiceRows.length === 1 ? { captionId: voiceRows[0].id } : {}) }
                });
            });
            voice.disabled = !voiceRows.length;
            voice.setAttribute('data-akari-ui', 'daihon:voice-record');
            voice.setAttribute('data-akari-ui-label', t('transcript.daihon.editor.voiceoverLabel'));
            add(t('transcript.daihon.editor.paletteAppearanceLabel'), () => this.openRowDock('template'));
            add(t('transcript.daihon.editor.addTextLabel'), () => void this.placeTextFromSelection());
            const rowCut = add(t('transcript.daihon.editor.cutCutLabel'), () => void this.cutSelectedRows());
            const rowCutReason = this.rows.filter(item => this.selection.selected.includes(item.id))
                .map(item => this.audioOnlyCutReason(item)).find(Boolean);
            rowCut.disabled = !!rowCutReason;
            if (rowCutReason) rowCut.title = rowCutReason;
            const selected = this.selection.selected;
            const rowIndex = this.rows.findIndex(item => item.id === selected[0]);
            const next = this.rows[rowIndex + 1];
            const merge = selected.length === 1
                ? next ? canMergeRows(this.rows, [selected[0], next.id]) : undefined
                : canMergeRows(this.rows, selected);
            const mergeButton = add(t('transcript.daihon.editor.mergeLabel'), () => void (selected.length === 1
                ? this.mergeSelectedRowWithNext() : this.mergeSelectedRows()));
            mergeButton.disabled = !merge?.ok;
            mergeButton.title = merge?.ok ? (selected.length === 1 ? t('transcript.daihon.editor.mergeNextLineTooltip') : t('transcript.daihon.editor.mergeSelectedLinesTooltip'))
                : merge && 'reason' in merge ? merge.reason : t('transcript.daihon.editor.cannotMergeBecauseThereNoNextLineError');
            const more = add('⋯', () => {
                const row = this.rows.find(item => item.id === this.selection.selected[0]);
                if (!row) return;
                const rect = bar.getBoundingClientRect();
                this.openRowMenu(new MouseEvent('click', { clientX: rect.left + 20, clientY: rect.top }), row, true);
            });
            more.title = t('transcript.daihon.editor.moreActionsAriaLabel'); more.setAttribute('aria-label', t('transcript.daihon.editor.moreActionsAriaLabel'));
        }
        if (bar.children.length) {
            const close = add('✕', () => {
            this.candidateBar = undefined;
            this.wordRanges = []; this.renderWordSelection();
            this.setSelection(clearSelection()); this.renderActionBar();
            });
            close.classList.add('close');
            close.title = t('transcript.daihon.editor.clearSelectionAriaLabel'); close.setAttribute('aria-label', t('transcript.daihon.editor.clearSelectionAriaLabel'));
        }
        const visible = bar.children.length > 0;
        bar.classList.toggle('visible', visible);
        if (this.footer) this.footer.hidden = visible;
        this.updateToastPlacement();
    }

    protected updateToastPlacement(): void {
        if (!this.node?.getBoundingClientRect || !this.rowsRegion?.getBoundingClientRect) return;
        const panelBottom = this.node.getBoundingClientRect().bottom;
        if (!panelBottom) return;
        const dockOpen = this.placedEditor?.classList.contains('open');
        const boundary = dockOpen && typeof this.placedEditor.offsetHeight === 'number'
            ? this.rowsRegion.getBoundingClientRect().bottom - this.placedEditor.offsetHeight
            : this.actionBar?.classList.contains('visible') && this.actionBar.getBoundingClientRect
                ? this.actionBar.getBoundingClientRect().top : this.footer?.getBoundingClientRect?.().top;
        if (boundary === undefined) return;
        this.node.style.setProperty('--akari-daihon-toast-bottom', `${Math.max(0, panelBottom - boundary + 8)}px`);
    }

    protected showCandidateBar(title: string, target: DaihonCutCandidate,
        actions: DaihonCandidateBar['actions']): void {
        this.closePop();
        this.wordRanges = [];
        this.emitWordSelection();
        this.rowsNode.querySelectorAll('.akari-daihon-word.wordsel').forEach(node => node.classList.remove('wordsel'));
        this.candidateBar = { title, target, actions };
        this.renderActionBar();
    }

    protected gapChipFor(row: DaihonRow): HTMLSpanElement | undefined {
        if (!this.showCutMarks && !this.cutSpanFor(row.id, 'silence')) return undefined;
        const gap = this.rowGaps.find(candidate => candidate.prevId === row.id
            && (this.cutCandidates.some(cut => cut.id === `silence:${candidate.prevId}:${candidate.nextId}`)
                || this.cutSpans.some(span => span.rowId === row.id && span.kind === 'silence')));
        if (!gap) return undefined;
        const chip = document.createElement('span');
        chip.className = 'akari-daihon-gapchip';
        chip.dataset.source = gap.source ?? 'gap';
        const cutSpan = this.cutSpans.find(span => span.rowId === row.id && span.kind === 'silence'
            && span.in === gap.start && span.out === gap.end);
        chip.textContent = t('transcript.daihon.editor.secWithValuesText', { value1: gap.span.toFixed(2), value2: cutSpan ? ` → ${(gap.span - cutSpan.removedSeconds).toFixed(2)}` : '' });
        if (cutSpan) chip.classList.add('iscut');
        chip.title = gap.source === 'silence'
            ? t('transcript.daihon.editor.detectedSilenceWaveformTooltip', { value1: gap.span.toFixed(2), value2: gap.start.toFixed(2), value3: gap.end.toFixed(2) })
            : t('transcript.daihon.editor.silenceWaveformTooltip', { value1: gap.span.toFixed(2) });
        chip.addEventListener('click', event => {
            event.stopPropagation();
            if (cutSpan) this.openCutSpanPop(chip, row, cutSpan);
            else {
                const target = this.cutCandidates.find(candidate => candidate.id === `silence:${gap.prevId}:${gap.nextId}`);
                if (!target) return;
                this.showCandidateBar(t('transcript.daihon.editor.silenceSecWithCountLabel', { value1: gap.span.toFixed(2) }), target, [
                    { label: t('transcript.daihon.editor.playListenLabel'), keepOpen: true, run: () => void this.seek(sourceToOutput(this.segments, gap.start)) },
                    { label: t('transcript.daihon.editor.cutSelectRangeCutLabel'), run: () => this.openCutRangeEditor(row, { kind: 'silence', gap }),
                        disabledReason: this.audioOnlyCutReason(row) }
                ]);
            }
        });
        return chip;
    }

    protected refreshRowGapChips(): void {
        this.rowGaps = this.rowGapsForRows(this.rows);
        for (const row of this.rows) {
            const root = this.elements.get(row.id)?.root;
            if (!root) continue;
            root.querySelectorAll('.akari-daihon-gapchip').forEach(node => node.remove());
            const text = root.querySelector('.akari-daihon-row-text');
            const chip = this.gapChipFor(row);
            if (text && chip) text.appendChild(chip);
        }
    }

    protected renderRows(next: DaihonRow[], refreshCutMarks = false, changedWordMarks = new Set<string>()): void {
        next = next.map(row => {
            const override = this.captionEditQueue?.reconcile(row.id, row.text);
            return override ? { ...row, text: override.text, words: null } : row;
        });
        this.closeCutRangeEditor();
        this.rowsNode.querySelectorAll('.akari-daihon-source-heading').forEach(node => node.remove());
        this.rowsNode.querySelectorAll('.akari-daihon-gapzone').forEach(node => node.remove());
        this.rowsNode.querySelectorAll('.akari-daihon-gapdraft').forEach(node => node.remove());
        const previousActiveSourceIds = this.activeSourceIds;
        this.activeSourceIds = rowSourceIds(this.editSources,
            next.map(row => ({ ...row, src: this.displaySourceIdForRow(row) ?? null })));
        const previousDuplicates = this.duplicateRowIds;
        this.duplicateRowIds = duplicateSpeechPairs(next.map(row => ({
            id: row.id, src: this.displaySourceIdForRow(row) ?? null,
            start: row.start, outStart: row.outStart, text: row.text
        })));
        this.rowGaps = this.rowGapsForRows(next);
        this.speakerColors = speakerColorMap(next);
        if (this.speakerFilter !== null && !this.speakerColors.has(this.speakerFilter)) this.speakerFilter = null;
        const plan = planDaihonUpdate(this.rows, next);
        const changedPresets = new Set(changedWordPresetRowIds(this.renderedWordPresetByRowId, this.wordPresetByRowId));
        const sourceSetChanged = previousActiveSourceIds.join('\0') !== this.activeSourceIds.join('\0');
        const previousRows = new Map(this.rows.map(row => [row.id, row]));
        for (const row of next) {
            if ((changedWordMarks.has(row.id) || sourceSetChanged || changedPresets.has(row.id) || previousRows.get(row.id)?.src !== row.src
                || previousDuplicates.get(row.id) !== this.duplicateRowIds.get(row.id))
                && !plan.create.some(candidate => candidate.id === row.id)
                && !plan.update.some(candidate => candidate.id === row.id)) plan.update.push(row);
        }
        if (refreshCutMarks) for (const row of next) {
            if (!plan.create.some(candidate => candidate.id === row.id) && !plan.update.some(candidate => candidate.id === row.id))
                plan.update.push(row);
        }
        const previousById = new Map(this.rows.map(row => [row.id, row]));
        for (const row of next) {
            const previous = previousById.get(row.id);
            if (previous && previous.speaker !== row.speaker && !plan.update.some(candidate => candidate.id === row.id)) {
                plan.update.push(row);
            }
        }
        for (const id of plan.remove) {
            if (this.editing?.id === id) this.editing = undefined;
            this.elements.get(id)?.root.remove();
            this.elements.delete(id);
        }
        for (const row of plan.create) {
            const elements = this.createRow(row);
            this.elements.set(row.id, elements);
            this.rowsNode.appendChild(elements.root);
        }
        for (const row of plan.update) {
            if (this.editing?.id === row.id) continue;
            const previous = this.elements.get(row.id);
            const elements = this.createRow(row);
            if (previous) {
                previous.root.replaceWith(elements.root);
            } else {
                this.rowsNode.appendChild(elements.root);
            }
            this.elements.set(row.id, elements);
        }
        this.renderedWordPresetByRowId = new Map([...this.wordPresetByRowId].map(([id, presets]) => [id, [...presets]]));
        let anchor: ChildNode | null = null;
        for (let index = plan.order.length - 1; index >= 0; index--) {
            const node = this.elements.get(plan.order[index])?.root;
            if (node && node.nextSibling !== anchor) this.rowsNode.insertBefore(node, anchor);
            if (node) anchor = node;
        }
        for (let index = 0; index < next.length - 1; index++) {
            const previous = next[index];
            const following = next[index + 1];
            const root = this.elements.get(previous.id)?.root;
            if (root) root.after(this.createGapZone(previous, following));
        }
        if (next.length > 0) this.rowsNode.querySelector('.akari-daihon-empty')?.remove();
        this.rows = next;
        this.renderSourceGroups();
        this.updateSourceBand();
        for (const row of next) {
            const chip = this.elements.get(row.id)?.root.querySelector<HTMLButtonElement>('.akari-daihon-speaker');
            if (!chip || !row.speaker) continue;
            const color = this.speakerColors.get(row.speaker) ?? '#62d6c5';
            chip.textContent = speakerLabel(row.speaker, this.speakerDictionary);
            chip.style.color = color;
            chip.style.borderColor = color;
            chip.style.backgroundColor = `${color}18`;
        }
        this.wordRanges = normalizeWordRanges(this.wordRanges.filter(range => {
            const row = next.find(candidate => candidate.id === range.row);
            return !!row?.words?.[range.a] && !!row.words[range.b];
        }), plan.order);
        this.renderWordSelection();
        this.setSelection(pruneSelection(this.selection, plan.order));
        this.updateQcSummary();
        this.applyQcFilter();
        this.renderPlacedText();
        this.renderScriptLines();
    }

    protected renderScriptLines(): void {
        if (this.scriptTextInput) {
            this.scriptRenderPending = true;
            return;
        }
        this.scriptRenderPending = false;
        this.rowsNode.querySelectorAll('.akari-daihon-script-line').forEach(node => node.remove());
        this.rowsNode.classList?.toggle('show-script-lines', this.showScriptLines && (this.scriptDocument?.lines.length ?? 0) > 0);
        if (this.addMemoButton) {
            this.addMemoButton.disabled = !this.scriptUri;
            this.addMemoButton.hidden = !this.showScriptLines;
        }
        if (!this.showScriptLines || !this.scriptDocument.lines.length) return;
        this.rowsNode.querySelector('.akari-daihon-empty')?.remove();
        const captions = this.rows.map(row => ({ at: row.outStart ?? row.start, node: this.elements.get(row.id)?.root }))
            .filter((entry): entry is { at: number; node: HTMLDivElement } => !!entry.node);
        for (const line of this.scriptDocument.lines) {
            const node = this.createScriptLine(line);
            const following = firstCaptionAfter(captions, line.at)?.node;
            if (following) this.rowsNode.insertBefore(node, following);
            else this.rowsNode.appendChild(node);
        }
    }

    protected createScriptLine(line: ScriptLine): HTMLDivElement {
        const root = document.createElement('div');
        root.className = 'akari-daihon-script-line';
        root.dataset.kind = line.kind;
        root.dataset.scriptId = line.id;
        root.classList.toggle('is-done', line.kind === 'plan' && line.done === true);
        root.addEventListener('click', () => void this.seek(line.at));

        const head = document.createElement('div');
        head.className = 'akari-daihon-row-head';
        const kind = document.createElement('span');
        kind.className = 'akari-daihon-kind';
        kind.textContent = t(line.kind === 'plan' ? 'transcript.daihon.scriptLines.plan' : 'transcript.daihon.scriptLines.memo');
        const time = document.createElement('span');
        time.className = 'akari-daihon-tc';
        time.textContent = line.kind === 'plan' && line.duration
            ? `${formatScriptTime(line.at)}–${formatScriptTime(line.at + line.duration)}`
            : formatScriptTime(line.at);
        head.append(kind, time);
        if (line.kind === 'plan') {
            const done = document.createElement('input');
            done.type = 'checkbox';
            done.checked = line.done === true;
            done.title = t('transcript.daihon.scriptLines.done');
            done.setAttribute('aria-label', t('transcript.daihon.scriptLines.done'));
            done.addEventListener('click', event => event.stopPropagation());
            done.addEventListener('change', event => {
                event.stopPropagation();
                void this.mutateScript(document => toggleScriptPlanDone(document, line.id));
            });
            head.appendChild(done);
        }
        const menu = document.createElement('button');
        menu.type = 'button';
        menu.className = 'akari-daihon-script-menu';
        menu.textContent = '⋯';
        menu.title = t('transcript.daihon.scriptLines.actions');
        menu.addEventListener('click', event => {
            event.stopPropagation();
            this.openScriptLineMenu(menu, line, root);
        });
        head.appendChild(menu);
        const text = document.createElement('span');
        text.className = 'akari-daihon-row-text';
        text.textContent = line.text;
        text.title = t('transcript.daihon.scriptLines.edit');
        text.addEventListener('dblclick', event => {
            event.stopPropagation();
            this.editScriptLineText(line, root);
        });
        root.append(head, text);
        return root;
    }

    protected openScriptLineMenu(anchor: HTMLElement, line: ScriptLine, root: HTMLDivElement): void {
        const pop = this.openPop(anchor);
        pop.append(
            this.popButton(t('transcript.daihon.scriptLines.edit'), () => {
                this.closePop(); this.editScriptLineText(line, root);
            }),
            this.popButton(t('transcript.daihon.scriptLines.delete'), () => {
                this.closePop();
                void this.mutateScript(document => removeScriptLine(document, line.id));
            })
        );
    }

    protected editScriptLineText(line: ScriptLine, root: HTMLDivElement): void {
        const text = root.querySelector<HTMLElement>('.akari-daihon-row-text');
        if (!text || text.querySelector('input')) return;
        const input = document.createElement('input');
        input.type = 'text'; input.maxLength = 500; input.value = line.text;
        this.scriptTextInput = input;
        input.setAttribute('aria-label', t('transcript.daihon.scriptLines.edit'));
        input.addEventListener('click', event => event.stopPropagation());
        let finished = false;
        const finish = (save: boolean): void => {
            if (finished) return;
            finished = true;
            const value = input.value.trim();
            text.replaceChildren(document.createTextNode(line.text));
            if (this.scriptTextInput === input) this.scriptTextInput = undefined;
            if (save && value && value !== line.text) {
                void this.mutateScript(document => updateScriptLine(document, line.id, { text: value }))
                    .then(() => this.flushPendingScriptReload());
            } else {
                this.flushPendingScriptReload();
            }
        };
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.stopPropagation(); finish(true); }
            if (event.key === 'Escape') { event.stopPropagation(); finish(false); }
        });
        input.addEventListener('blur', () => finish(true));
        text.replaceChildren(input);
        input.focus(); input.select();
    }

    protected flushPendingScriptReload(): void {
        if (this.scriptRenderPending) this.renderScriptLines();
        if (this.scriptReloadPending) void this.reloadScriptLinesIfChanged();
    }

    protected async addMemoAtPlayhead(): Promise<void> {
        if (!this.scriptUri) return;
        const at = Math.max(0, Number.isFinite(this.lastOutputT) ? this.lastOutputT : 0);
        let id = '';
        await this.mutateScript(document => {
            id = nextScriptMemoId(document.lines);
            return addScriptLine(document, { id, kind: 'memo', at, text: t('transcript.daihon.scriptLines.newMemo'), author: 'user' });
        });
        const row = Array.from(this.rowsNode.querySelectorAll<HTMLDivElement>('.akari-daihon-script-line'))
            .find(candidate => candidate.dataset.scriptId === id);
        const line = this.scriptDocument.lines.find(candidate => candidate.id === id);
        if (row && line) this.editScriptLineText(line, row);
    }

    protected async mutateScript(change: (document: ScriptDocument) => ScriptDocument): Promise<void> {
        const uri = this.scriptUri;
        if (!uri) return;
        const write = async (): Promise<void> => {
            const source = await this.readText(uri).catch(error => {
                if (isMissingDaihonFile(error)) return undefined;
                throw error;
            });
            const current = source === undefined ? readScriptLines(null) : parseScriptLines(source);
            const next = change(current);
            const temporary = uri.parent.resolve(`script.json.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`);
            await this.fileService.createFolder(uri.parent);
            try {
                await this.fileService.writeFile(temporary, BinaryBuffer.fromString(`${JSON.stringify(next, null, 2)}\n`));
                await this.fileService.move(temporary, uri, { overwrite: true });
            } catch (error) {
                await this.fileService.delete(temporary).catch(() => undefined);
                throw error;
            }
            if (this.scriptUri?.toString() === uri.toString()) {
                this.scriptDocument = next;
                this.renderScriptLines();
            }
        };
        const pending = this.scriptWriteTail.then(write);
        this.scriptWriteTail = pending.catch(error => this.notifyError(this.errorMessage(error)));
        await this.scriptWriteTail;
    }

    protected placedRanges(): PlacedTextRange[] {
        return placedTextRanges(this.sourceCaptions.map(caption => ({ ...caption, style: caption.style ?? null })), this.rows);
    }

    protected setAttachmentMode(mode: AttachmentMode): void {
        this.attachmentMode = mode;
        this.updateAttachmentModeButtons();
        void this.preferences.set(DAIHON_ATTACHMENT_MODE_PREFERENCE, mode, PreferenceScope.User)
            .catch(error => this.notifyError(this.errorMessage(error)));
        this.renderPlacedText();
    }

    protected updateAttachmentModeButtons(): void {
        this.attachmentModeNode.querySelectorAll<HTMLButtonElement>('button[data-attachment-mode]').forEach(button => {
            const active = button.dataset.attachmentMode === this.attachmentMode;
            button.classList.toggle('active', active);
            button.setAttribute('aria-pressed', String(active));
        });
    }

    protected receivePlacedSelection(editUri: string | undefined, captionId: string | undefined): void {
        if (!editUri || editUri !== this.editUri?.normalizePath().toString()) return;
        const id = this.sourceCaptions.some(caption => caption.id === captionId && caption.timeDomain === 'output')
            ? captionId : undefined;
        if (id === this.placedSelection) return;
        if (id) {
            this.attachmentSelection = undefined;
            this.wordRanges = [];
            this.renderWordSelection();
            this.setSelection(clearSelection(), false);
        }
        this.placedSelection = id;
        if (id) this.dockTab = 'text';
        this.renderPlacedText();
    }

    protected async placeTextFromSelection(): Promise<void> {
        if (!this.editUri || this.placingText) return;
        const rows = this.rows.filter(row => this.selection.selected.includes(row.id)
            && row.outStart !== null && row.outEnd !== null)
            .sort((left, right) => left.outStart! - right.outStart!);
        const options = rows.length ? { start: rows[0].outStart!, end: rows[rows.length - 1].outEnd! } : {};
        this.placingText = true;
        try {
            const id = await this.commands.executeCommand<string | undefined>(
                PLACE_TEXT_COMMAND_ID, options, this.editUri.toString());
            if (id) {
                await this.reload();
                this.selectPlacedText(id);
            }
        } catch (error) {
            this.notifyError(this.errorMessage(error));
        } finally {
            this.placingText = false;
        }
    }

    protected selectPlacedText(captionId: string): void {
        this.closePop();
        this.attachmentSelection = undefined;
        this.wordRanges = [];
        this.renderWordSelection();
        this.setSelection(clearSelection(), false);
        this.placedSelection = captionId;
        this.dockTab = 'text';
        this.renderPlacedText();
        const editUri = this.editUri?.normalizePath().toString();
        if (!editUri) return;
        const payload = { editUri, captionIds: [captionId] };
        window.dispatchEvent(new CustomEvent(DAIHON_SELECTION_CHANGED_EVENT, { detail: payload }));
        void this.commands.executeCommand(TIMELINE_SELECT_CAPTIONS_COMMAND_ID, payload).catch(() => undefined);
        window.dispatchEvent(new CustomEvent(PREVIEW_CAPTION_SELECTED_EVENT, { detail: { editUri, captionId } }));
    }

    protected closePlacedEditor(): void {
        this.placedSelection = undefined;
        this.closePop();
        this.renderPlacedText();
    }

    /** A visible 4px bar body wins over a neighboring bar's transparent hit area. */
    protected placedBarBodyCaption(columns: HTMLElement, x: number, fallback: string): string {
        for (const bar of Array.from(columns.querySelectorAll<HTMLButtonElement>('.akari-daihon-placed-bar[data-caption-id]'))) {
            const rect = bar.getBoundingClientRect();
            if (x >= rect.left && x < rect.right) return bar.dataset.captionId ?? fallback;
        }
        return fallback;
    }

    protected placedBarBodyAttachment(columns: HTMLElement, x: number): string | undefined {
        for (const bar of Array.from(columns.querySelectorAll<HTMLButtonElement>('.akari-daihon-attachment-bar'))) {
            const rect = bar.getBoundingClientRect();
            if (x >= rect.left && x < rect.right) return bar.dataset.attachmentId;
        }
        return undefined;
    }

    protected renderPlacedText(): void {
        const preview = this.placedEdgeDrag;
        const allTextRanges = preview?.timing ? placedTextRanges(this.sourceCaptions.map(caption => ({
            ...caption, style: caption.style ?? null,
            ...(caption.id === preview.captionId ? preview.timing! : {})
        })), this.rows) : this.placedRanges();
        const ranges = this.attachmentMode === 'none' ? [] : allTextRanges;
        const attachmentPreview = this.attachmentEdgeDrag;
        const attachments = this.attachmentMode === 'all' ? (this.attachments ?? []).map(range => {
            if (range.id !== attachmentPreview?.id || !attachmentPreview.timing) return range;
            const { start, end } = attachmentPreview.timing;
            const overlapping = this.rows.flatMap((row, index) => row.outStart !== null && row.outEnd !== null
                && row.outStart < end && start < row.outEnd ? [index] : []);
            return overlapping.length ? { ...range, start, end, first: overlapping[0], last: overlapping[overlapping.length - 1] } : range;
        }) : [];
        const shared = visibleAttachmentRanges<PlacedTextRange | AttachmentRange>(this.attachmentMode, allTextRanges, attachments);
        const layout = placedTextLanes(shared.map(range => ({ ...range,
            id: 'captionId' in range ? `text:${range.captionId}` : `item:${range.id}` })));
        const shownLanes = visibleLaneCount(layout.count);
        if (!this.sourceCaptions.some(caption => caption.id === this.placedSelection && caption.timeDomain === 'output')) {
            this.placedSelection = undefined;
        }
        this.rowsNode.style.setProperty('--placed-width', `${shownLanes ? shownLanes * 4 + (shownLanes - 1) * 2 : 0}px`);
        this.rowsNode.classList.toggle('has-placed-bars', shownLanes > 0);
        this.rows.forEach((row, index) => {
            const root = this.elements.get(row.id)?.root;
            if (!root) return;
            root.querySelectorAll('.akari-daihon-placed-columns, .akari-daihon-placed-tags').forEach(node => node.remove());
            root.classList.toggle('has-placed-handle', ranges.some(range => range.captionId === this.placedSelection
                && range.last > range.first && (index === range.first || index === range.last))
                || attachments.some(range => range.id === this.attachmentSelection && range.last > range.first
                    && (index === range.first || index === range.last)));
            const columns = document.createElement('div');
            columns.className = 'akari-daihon-placed-columns';
            columns.dataset.laneCount = String(layout.count);
            const tags = document.createElement('div');
            tags.className = 'akari-daihon-placed-tags';
            const handles: HTMLSpanElement[] = [];
            for (const range of ranges) {
                const color = PLACED_TEXT_COLORS[range.colorIndex % PLACED_TEXT_COLORS.length];
                const makeButton = (className: string): HTMLButtonElement => {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.className = className;
                    button.dataset.captionId = range.captionId;
                    button.style.setProperty('--placed-color', color);
                    button.classList.toggle('selected', range.captionId === this.placedSelection);
                    button.setAttribute('aria-pressed', String(range.captionId === this.placedSelection));
                    button.title = range.text;
                    button.addEventListener('click', event => {
                        event.stopPropagation();
                        if (this.suppressPlacedClick) return;
                        const attachmentId = className === 'akari-daihon-placed-bar' && event.detail !== 0
                            ? this.placedBarBodyAttachment(columns, event.clientX) : undefined;
                        if (attachmentId) { void this.selectAttachment(attachmentId); return; }
                        const captionId = className === 'akari-daihon-placed-bar' && event.detail !== 0
                            ? this.placedBarBodyCaption(columns, event.clientX, range.captionId) : range.captionId;
                        const now = Date.now();
                        const doubleClick = event.detail >= 2 || (this.lastPlacedClick?.captionId === captionId
                            && now - this.lastPlacedClick.at < 400);
                        this.lastPlacedClick = { captionId, at: now };
                        if (doubleClick) { this.startPlacedEdit(captionId); return; }
                        this.selectPlacedText(captionId);
                    });
                    button.addEventListener('dblclick', event => {
                        event.preventDefault(); event.stopPropagation();
                        this.startPlacedEdit(className === 'akari-daihon-placed-bar'
                            ? this.placedBarBodyCaption(columns, event.clientX, range.captionId) : range.captionId);
                    });
                    button.addEventListener('contextmenu', event => {
                        event.preventDefault(); event.stopPropagation();
                        this.openPlacedMenu(className === 'akari-daihon-placed-bar'
                            ? this.placedBarBodyCaption(columns, event.clientX, range.captionId) : range.captionId);
                    });
                    return button;
                };
                const lane = layout.lanes.get(`text:${range.captionId}`);
                if (lane !== undefined && lane < shownLanes && index >= range.first && index <= range.last) {
                    const bar = makeButton('akari-daihon-placed-bar');
                    bar.dataset.lane = String(lane);
                    bar.style.left = `${lane * 6}px`;
                    bar.classList.toggle('first', index === range.first);
                    bar.classList.toggle('last', index === range.last);
                    bar.setAttribute('aria-label', t('transcript.daihon.editor.linesWithValuesAriaLabel', { value1: range.text, value2: range.first + 1, value3: range.last + 1 }));
                    if (range.captionId === this.placedSelection) {
                        if (index === range.first) {
                            const handle = this.createPlacedEdgeHandle(range, 'start');
                            handle.style.left = `${lane * 6 - 4}px`;
                            handles.push(handle);
                        }
                        if (index === range.last) {
                            const handle = this.createPlacedEdgeHandle(range, 'end');
                            handle.style.left = `${lane * 6 - 4}px`;
                            handles.push(handle);
                        }
                    }
                    columns.appendChild(bar);
                }
                if (index === range.first) {
                    if (this.placedEditing?.id === range.captionId && this.placedEditing.input.parentElement) {
                        tags.appendChild(this.placedEditing.input.parentElement);
                        continue;
                    }
                    const tag = makeButton('akari-daihon-placed-tag');
                    const suffix = range.first === 0 && range.last === this.rows.length - 1 ? t('transcript.daihon.editor.leadingEntireSelectionLabel')
                        : range.last > range.first ? t('transcript.daihon.editor.leadingLinesWithCountLabel', { value1: range.last - range.first + 1, n: range.last - range.first + 1 }) : '';
                    tag.textContent = `T ${range.text}${suffix}`;
                    if (lane !== undefined && lane >= shownLanes) {
                        const folded = document.createElement('span');
                        folded.className = 'akari-daihon-attachment-folded';
                        folded.textContent = `▮${lane + 1}`;
                        tag.appendChild(folded);
                    }
                    tag.addEventListener('pointerdown', event => this.startPlacedPointerDrag(event, range.captionId));
                    if (range.first === range.last && range.captionId === this.placedSelection) {
                        const single = document.createElement('span');
                        single.className = 'akari-daihon-placed-single';
                        single.append(tag, this.createPlacedEdgeHandle(range, 'start'), this.createPlacedEdgeHandle(range, 'end'));
                        tags.appendChild(single);
                    } else tags.appendChild(tag);
                }
            }
            for (const range of attachments) {
                const lane = layout.lanes.get(`item:${range.id}`);
                const color = PLACED_TEXT_COLORS[range.colorIndex % PLACED_TEXT_COLORS.length];
                if (lane !== undefined && lane < shownLanes && index >= range.first && index <= range.last) {
                    const bar = document.createElement('button');
                    bar.type = 'button'; bar.className = 'akari-daihon-placed-bar akari-daihon-attachment-bar';
                    bar.dataset.attachmentId = range.id; bar.dataset.attachmentKind = range.kind;
                    bar.dataset.lane = String(lane); bar.style.left = `${lane * 6}px`;
                    bar.style.setProperty('--placed-color', color);
                    bar.classList.toggle('selected', range.id === this.attachmentSelection);
                    bar.classList.toggle('first', index === range.first);
                    bar.classList.toggle('last', index === range.last);
                    bar.setAttribute('aria-pressed', String(range.id === this.attachmentSelection));
                    bar.setAttribute('aria-label', t('transcript.daihon.editor.linesWithValuesAriaLabel', { value1: range.name, value2: range.first + 1, value3: range.last + 1 }));
                    bar.title = range.name;
                    bar.addEventListener('click', event => {
                        event.stopPropagation();
                        if (event.detail === 0) { void this.selectAttachment(range.id); return; }
                        const captionId = this.placedBarBodyCaption(columns, event.clientX, '');
                        if (captionId) this.selectPlacedText(captionId);
                        else void this.selectAttachment(this.placedBarBodyAttachment(columns, event.clientX) ?? range.id);
                    });
                    columns.appendChild(bar);
                    if (range.id === this.attachmentSelection) {
                        if (index === range.first) handles.push(this.createAttachmentEdgeHandle(range, 'start', lane));
                        if (index === range.last) handles.push(this.createAttachmentEdgeHandle(range, 'end', lane));
                    }
                }
                if (index !== range.first) continue;
                const tag = document.createElement('button');
                tag.type = 'button'; tag.className = 'akari-daihon-placed-tag akari-daihon-attachment-tag';
                tag.dataset.attachmentId = range.id; tag.dataset.attachmentKind = range.kind;
                tag.style.setProperty('--placed-color', color);
                tag.classList.toggle('selected', range.id === this.attachmentSelection);
                tag.setAttribute('aria-pressed', String(range.id === this.attachmentSelection));
                tag.title = range.name;
                const icon = document.createElement(range.kind === 'image' ? 'img' : 'span');
                if (range.kind === 'image') {
                    icon.className = 'akari-daihon-attachment-thumb';
                    (icon as HTMLImageElement).src = this.editUri?.parent.resolve(range.path).normalizePath().toString() ?? '';
                    (icon as HTMLImageElement).alt = '';
                } else { icon.className = 'akari-daihon-attachment-icon'; icon.textContent = '<>'; }
                const name = document.createElement('span');
                const suffix = range.first === 0 && range.last === this.rows.length - 1 ? t('transcript.daihon.editor.leadingEntireSelectionLabel')
                    : range.last > range.first ? t('transcript.daihon.editor.leadingLinesWithCountLabel', { value1: range.last - range.first + 1, n: range.last - range.first + 1 }) : '';
                name.textContent = `${range.name}${suffix}`;
                tag.append(icon, name);
                if (lane !== undefined && lane >= shownLanes) {
                    const folded = document.createElement('span');
                    folded.className = 'akari-daihon-attachment-folded'; folded.textContent = `▮${lane + 1}`;
                    tag.appendChild(folded);
                }
                tag.addEventListener('click', event => {
                    event.stopPropagation();
                    if (this.suppressPlacedClick) return;
                    if (event.detail >= 2) void this.openAttachment(range);
                    else void this.selectAttachment(range.id);
                });
                tag.addEventListener('dblclick', event => { event.preventDefault(); event.stopPropagation(); void this.openAttachment(range); });
                tag.addEventListener('pointerdown', event => this.startAttachmentDrag(event, range.id));
                if (range.first === range.last && range.id === this.attachmentSelection) {
                    const single = document.createElement('span');
                    single.className = 'akari-daihon-placed-single';
                    const start = this.createAttachmentEdgeHandle(range, 'start', lane ?? 0);
                    const end = this.createAttachmentEdgeHandle(range, 'end', lane ?? 0);
                    start.style.left = '-12px'; end.style.left = '-12px';
                    single.append(tag, start, end);
                    tags.appendChild(single);
                } else tags.appendChild(tag);
            }
            columns.append(...handles);
            root.prepend(columns);
            if (tags.childElementCount) root.appendChild(tags);
        });
        this.renderPlacedEditor(ranges.find(range => range.captionId === this.placedSelection));
    }

    protected async selectAttachment(id: string): Promise<void> {
        this.closePop();
        this.wordRanges = [];
        this.renderWordSelection();
        this.setSelection(clearSelection(), false);
        this.placedSelection = undefined;
        this.attachmentSelection = id;
        this.renderPlacedText();
        try {
            await this.commands.executeCommand(FOCUS_TIMELINE_ITEM_COMMAND_ID,
                { itemId: id, seek: false, reveal: true });
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected async openAttachment(range: AttachmentRange): Promise<void> {
        if (this.attachmentOpening === range.id) return;
        this.attachmentOpening = range.id;
        try {
            await this.selectAttachment(range.id);
            if (!this.editUri) return;
            const opened = await open(this.opener, this.editUri.parent.resolve(range.path).normalizePath(), { mode: 'activate' });
            if (range.kind === 'image' && 'id' in opened && typeof opened.id === 'string') {
                await this.applicationShell.activateWidget(opened.id);
            }
        } catch (error) { this.notifyError(this.errorMessage(error)); }
        finally { this.attachmentOpening = undefined; }
    }

    protected createAttachmentEdgeHandle(range: AttachmentRange, edge: 'start' | 'end', lane: number): HTMLSpanElement {
        const handle = document.createElement('span');
        handle.className = `akari-daihon-placed-handle ${edge === 'start' ? 'top' : 'bot'}`;
        handle.dataset.edge = edge;
        handle.dataset.attachmentId = range.id;
        handle.style.left = `${lane * 6 - 4}px`;
        handle.setAttribute('aria-label', t('transcript.daihon.editor.changePositionWithValuesAriaLabel', { value1: range.name, value2: edge === 'start' ? t('transcript.daihon.editor.rangeStart') : t('transcript.daihon.editor.rangeEnd') }));
        handle.addEventListener('pointerdown', event => {
            event.preventDefault(); event.stopPropagation();
            if (event.button !== 0 || this.placedBusy) return;
            this.suppressPlacedClick = true;
            this.rowsNode.setPointerCapture(event.pointerId);
            this.attachmentEdgeDrag = { id: range.id, pointerId: event.pointerId, edge, y: event.clientY, range, timing: null };
        });
        handle.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
        return handle;
    }

    protected handleAttachmentEdgeMove(event: PointerEvent): void {
        const drag = this.attachmentEdgeDrag;
        if (!drag || drag.pointerId !== event.pointerId || Math.abs(event.clientY - drag.y) < 3) return;
        const index = this.placedEdgeIndex(event.clientY);
        const timing = index === null ? null : placedTextEdgeTiming({ ...drag.range, captionId: drag.id, text: drag.range.name },
            this.rows, drag.edge, index);
        if (timing?.start === drag.timing?.start && timing?.end === drag.timing?.end) return;
        drag.timing = timing;
        this.renderPlacedText();
    }

    protected handleAttachmentEdgeUp(event: PointerEvent): void {
        const drag = this.attachmentEdgeDrag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        this.attachmentEdgeDrag = undefined;
        if (this.rowsNode.hasPointerCapture(event.pointerId)) this.rowsNode.releasePointerCapture(event.pointerId);
        this.suppressRowClick = true;
        setTimeout(() => { this.suppressPlacedClick = false; this.suppressRowClick = false; }, 0);
        if (event.type === 'pointercancel' || !drag.timing) { this.renderPlacedText(); return; }
        const at = Math.round(drag.timing.start * this.editFps);
        const duration = Math.round(drag.timing.end * this.editFps) - at;
        void this.writeAttachmentTiming(drag.id, at, duration, t('transcript.daihon.editor.changeRangeLabel'));
    }

    protected startAttachmentDrag(event: PointerEvent, id: string): void {
        if (event.button !== 0 || this.placedBusy) return;
        event.stopPropagation();
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
        this.attachmentDrag = { id, pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    }

    protected handleAttachmentPointerMove(event: PointerEvent): void {
        const drag = this.attachmentDrag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
        drag.moved = true;
        const index = this.placedDropIndex(event.clientX, event.clientY);
        this.rows.forEach(row => this.elements.get(row.id)?.root.classList.remove('placed-drop-target'));
        if (index !== null && this.rows[index].outStart !== null) {
            this.elements.get(this.rows[index].id)?.root.classList.add('placed-drop-target');
        }
    }

    protected handleAttachmentPointerUp(event: PointerEvent): void {
        const drag = this.attachmentDrag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        this.attachmentDrag = undefined;
        this.rows.forEach(row => this.elements.get(row.id)?.root.classList.remove('placed-drop-target'));
        if (!drag.moved) return;
        this.suppressPlacedClick = true;
        this.suppressRowClick = true;
        setTimeout(() => { this.suppressPlacedClick = false; this.suppressRowClick = false; }, 0);
        if (event.type === 'pointercancel') return;
        const range = this.attachments.find(item => item.id === drag.id);
        const index = this.placedDropIndex(event.clientX, event.clientY);
        const at = index === null ? null : this.rows[index].outStart;
        if (range && at !== null && at !== undefined && index !== range.first) {
            void this.writeAttachmentTiming(drag.id, Math.round(at * this.editFps), range.durationFrames, t('transcript.daihon.editor.moveLineLabel'));
        }
    }

    protected async writeAttachmentTiming(id: string, at: number, duration: number, label: string): Promise<void> {
        if (this.placedBusy || !this.editUri || !this.rootUri) return;
        this.placedBusy = true;
        try {
            await this.withHistory(t('transcript.daihon.editor.attachmentWithValueLabel', { value1: label }), async () => {
                const source = await this.readText(this.editUri!);
                const edit = JSON.parse(source) as Record<string, unknown>;
                if (!isAttachmentItem(edit as unknown as Parameters<typeof isAttachmentItem>[0], id)) {
                    throw new Error(t('transcript.daihon.editor.attachmentNotFoundWithIdError', { value1: id }));
                }
                const editSource = stringifyEditV2(updateItem(edit, { itemId: id, patch: { at, duration } }));
                await this.annotationsService.writeEditSnapshot({ editUri: this.editUri!.toString(),
                    projectRootUri: this.rootUri!.toString(), editSource });
            });
            await this.reload();
        } catch (error) { await this.reload(); this.notifyError(this.errorMessage(error)); }
        finally { this.placedBusy = false; this.renderPlacedText(); }
    }

    protected renderPlacedEditor(range: PlacedTextRange | undefined): void {
        if (!range) {
            if (this.dockKind === 'placed') this.closeDock();
            return;
        }
        this.dockKind = 'placed';
        if (!dockTabs('placed').includes(this.dockTab)) this.dockTab = 'text';
        this.placedEditor.dataset.captionId = range.captionId;
        this.renderDock();
    }

    protected restoreDockHeight(): void {
        const panelHeight = this.node.getBoundingClientRect().height;
        const rowsHeight = this.rowsRegion.getBoundingClientRect().height;
        if (panelHeight <= 0 || rowsHeight <= 0) return;
        let saved: string | null = null;
        try { saved = localStorage.getItem('akari.daihon.dockHeight'); } catch { /* storage can be disabled */ }
        const height = readDockHeight(saved, panelHeight, rowsHeight)
            ?? clampDockHeight(panelHeight * .5, panelHeight, rowsHeight);
        this.node.style.setProperty('--dockmax', `${Math.min(panelHeight * .8, rowsHeight)}px`);
        this.node.style.setProperty('--dockh', `${height}px`);
        this.updateToastPlacement();
    }

    protected startDockResize(event: PointerEvent): void {
        event.preventDefault(); event.stopPropagation();
        const grip = this.dockGrip;
        grip.setPointerCapture(event.pointerId);
        const move = (next: PointerEvent): void => {
            const panel = this.node.getBoundingClientRect();
            const rows = this.rowsRegion.getBoundingClientRect();
            const height = clampDockHeight(rows.bottom - next.clientY, panel.height, rows.height);
            this.node.style.setProperty('--dockh', `${height}px`);
            try { localStorage.setItem('akari.daihon.dockHeight', `${height}px`); } catch { /* storage can be disabled */ }
        };
        const up = (): void => {
            grip.removeEventListener('pointermove', move);
            grip.removeEventListener('pointerup', up);
            grip.removeEventListener('pointercancel', up);
        };
        grip.addEventListener('pointermove', move);
        grip.addEventListener('pointerup', up);
        grip.addEventListener('pointercancel', up);
    }

    protected closeDock(): void {
        this.dockKind = undefined;
        this.placedSelection = undefined;
        this.placedEditor.classList.remove('open');
        this.rowsNode.classList.remove('docked');
        if (this.actionBar && this.footer) this.node.insertBefore(this.actionBar, this.footer);
        this.updateToastPlacement();
        delete this.placedEditor.dataset.captionId;
        this.renderPlacedText();
    }

    protected dismissDock(): void {
        const rowDock = this.dockKind === 'row';
        this.closeDock();
        if (rowDock) this.setSelection(clearSelection());
    }

    protected openRowDock(tab: DockTab): void {
        if (!this.selection.selected.length) return;
        this.dockKind = 'row';
        this.dockTab = tab;
        delete this.placedEditor.dataset.captionId;
        this.renderDock();
        this.scheduleSelectionReveal();
    }

    protected dockTargetIds(): string[] {
        return this.dockKind === 'placed' ? (this.placedSelection ? [this.placedSelection] : [])
            : selectedRowIds(this.rowOrder(), this.selection, this.altAll);
    }

    protected renderDock(): void {
        const kind = this.dockKind;
        if (!kind) return;
        const ids = this.dockTargetIds();
        if (!ids.length) { this.closeDock(); return; }
        const placed = kind === 'placed' ? this.placedRanges().find(item => item.captionId === ids[0]) : undefined;
        const row = this.rows.find(item => item.id === ids[0]);
        this.dockTitle.textContent = kind === 'placed' ? `T ${placed?.text ?? ''}`
            : this.wordRanges?.length ? t('transcript.akariDaihonWidget.ui.selectingWordText', { text: wordRangeSummary(this.selectionRows(), this.wordRanges).text.slice(0, 16) })
                : t('transcript.akariDaihonWidget.ui.rowText', { text: rowDockTitle(ids.length, row?.text ?? '') });
        this.dockSelectionHint.hidden = kind !== 'row';
        this.dockSelectionHint.textContent = this.wordRanges?.length ? t('transcript.akariDaihonWidget.ui.selectingWordsShiftRangeAddText')
            : t('transcript.akariDaihonWidget.ui.selectingRowsShiftRangeAddText');
        this.dockTabsNode.replaceChildren();
        const labels: Record<DockTab, string> = { text: t('transcript.daihon.editor.textLabel'), template: t('transcript.daihon.editor.templateLabel'), look: t('transcript.daihon.editor.appearanceLabel'),
            anim: t('transcript.daihon.editor.animationLabel'), emphasis: t('transcript.daihon.editor.selectedWordsOnlyLabel'), time: t('transcript.daihon.editor.timeLabel') };
        for (const tab of dockTabs(kind)) {
            const button = document.createElement('button'); button.type = 'button';
            button.dataset.dockTab = tab; button.textContent = labels[tab];
            button.classList.toggle('active', this.dockTab === tab);
            button.addEventListener('click', () => { this.dockTab = tab; this.renderDock(); this.focusRows(); });
            this.dockTabsNode.appendChild(button);
        }
        this.dockBody.replaceChildren();
        switch (this.dockTab) {
            case 'text': if (placed) this.renderDockText(placed); break;
            case 'template': this.renderDockTemplates(ids); break;
            case 'look': this.renderDockLook(ids); break;
            case 'anim': this.renderDockAnimation(ids); break;
            case 'emphasis': this.renderDockEmphasis(); break;
            case 'time': if (row) this.renderDockTime(row); break;
        }
        this.placedEditor.classList.add('open');
        if (this.actionBar && this.dockGrip) this.placedEditor.insertBefore(this.actionBar, this.dockGrip);
        this.placedEditor.hidden = false;
        this.rowsNode.classList.add('docked');
        this.updateToastPlacement();
        this.scheduleSelectionReveal();
    }

    protected renderDockText(range: PlacedTextRange): void {
        const edit = this.popButton(t('transcript.daihon.editor.editTextAction'), () => this.startPlacedEdit(range.captionId));
        const all = this.popButton(t('transcript.daihon.editor.applyAllLinesAction'), () => void this.editPlacedText(range.captionId, 'all', t('transcript.daihon.editor.applyAllLinesAction')));
        all.disabled = this.placedBusy || !placedTextTiming(range, this.rows, 'all');
        const note = document.createElement('div'); note.className = 'akari-daihon-placed-help';
        note.textContent = t('transcript.daihon.editor.dragEndsBarLeftChangeRangeText');
        this.dockBody.append(edit, all, note);
    }

    protected renderDockTemplates(ids: string[]): void {
        const presets = orderPresetsForPicker(TEXTSTYLE_CATALOG);
        const categories = [['all', t('transcript.daihon.editor.allTemplateCategoriesLabel')], ['subtitle', t('transcript.daihon.editor.captionsLabel')], ['emphasis', t('transcript.daihon.editor.emphasisLabel')],
            ['title', t('transcript.daihon.editor.headingLabel')], ['price', t('transcript.daihon.editor.priceLabel')], ['decorative', t('transcript.daihon.editor.varietyLabel')]];
        const cats = document.createElement('div'); cats.className = 'akari-daihon-dock-cats';
        for (const [category, label] of categories) {
            const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
            button.dataset.dockCategory = category; button.classList.toggle('active', this.dockCategory === category);
            button.addEventListener('click', () => { this.dockCategory = category; this.renderDock(); });
            cats.appendChild(button);
        }
        const grid = document.createElement('div'); grid.className = 'akari-daihon-dock-grid';
        if (this.dockCategory === 'all') {
            const none = document.createElement('button'); none.type = 'button';
            none.className = 'akari-daihon-tplcard'; none.dataset.presetId = '';
            none.textContent = t('transcript.daihon.editor.noTemplateText');
            none.addEventListener('click', () => void this.applyPreset(ids, null, t('transcript.daihon.editor.noTemplateLabel'), true));
            grid.appendChild(none);
        }
        for (const item of presets.filter(preset => this.dockCategory === 'all' || preset.category === this.dockCategory)) {
            const card = document.createElement('button'); card.type = 'button';
            card.className = 'akari-daihon-tplcard'; card.dataset.presetId = item.id;
            const preview = document.createElement('span'); preview.className = 'tprev'; preview.textContent = catalogText('inspector.captionPanels.sample.captionText', {}, getLanguage());
            Object.assign(preview.style, presetCardStyle(item.style));
            const name = document.createElement('span'); name.className = 'tname'; name.textContent = localizedPresetText(TEXTSTYLE_CATALOG[item.id], 'name', getLanguage()) ?? item.name;
            card.append(preview, name);
            card.addEventListener('click', () => void this.applyPreset(ids, item.id, name.textContent ?? item.name, true));
            grid.appendChild(card);
        }
        this.dockBody.append(cats, grid);
    }

    protected renderDockLook(ids: string[]): void {
        const colors = ['#ffffff', '#111111', '#facc15', '#ff5a5a', '#38bdf8', '#34d399'];
        const look = this.dockLookState(ids);
        const field = (key: LookField, label: string): HTMLDivElement => {
            const div = document.createElement('div'); div.className = 'akari-daihon-look-field'; div.dataset.lookField = key;
            const title = document.createElement('label'); title.textContent = label; div.appendChild(title);
            this.dockBody.appendChild(div); return div;
        };
        const options = (key: LookField, label: string, values: Array<[string, string | number]>): void => {
            const div = field(key, label);
            const current = key === 'color' || key === 'background'
                ? key === 'color' ? look.textColor : look.backgroundColor : undefined;
            for (const [name, value] of values) {
                const button = document.createElement('button'); button.type = 'button';
                button.dataset.lookValue = String(value);
                if (key === 'color' || key === 'background') {
                    button.className = 'akari-daihon-look-swatch';
                    button.title = `${label}: ${name}`;
                    button.setAttribute('aria-label', button.title);
                    const selected = current?.toLowerCase() === String(value).toLowerCase();
                    button.classList.toggle('selected', selected);
                    button.setAttribute('aria-pressed', String(selected));
                    if (value === 'none') button.classList.add('none');
                    else button.style.backgroundColor = String(value);
                } else button.textContent = name;
                button.addEventListener('click', () => void this.saveDockLook(ids, key, value));
                div.appendChild(button);
            }
        };
        options('color', t('transcript.daihon.editor.textColorLabel'), colors.map(color => [color, color]));
        options('background', t('transcript.daihon.editor.backgroundColorLabel'), [[t('transcript.daihon.editor.noneLabel'), 'none'], ...colors.map(color => [color, color] as [string, string])]);
        const fitField = field('fit', t('transcript.daihon.editor.backgroundWidthLabel'));
        for (const [label, value] of [[t('transcript.daihon.editor.fitTextLabel'), 'text'], [t('transcript.daihon.editor.screenWidthLabel'), 'frame']] as const) {
            const button = document.createElement('button'); button.type = 'button';
            button.textContent = label; button.dataset.lookValue = value;
            button.disabled = look.fitDisabled;
            button.setAttribute('aria-pressed', String(look.fit === value));
            button.addEventListener('click', () => void this.saveDockLook(ids, 'fit', value));
            fitField.appendChild(button);
        }
        options('size', t('transcript.daihon.editor.sizeLabel'), [[t('transcript.daihon.editor.smallLabel'), 28], [t('transcript.daihon.editor.mediumLabel'), 38], [t('transcript.daihon.editor.largeLabel'), 56], [t('transcript.daihon.editor.extraLargeLabel'), 72]]);
        options('spacing', t('transcript.daihon.editor.letterSpacingLabel'), [[t('transcript.daihon.editor.tightLabel'), -0.05], [t('transcript.daihon.editor.normalLabel'), 0], [t('transcript.daihon.editor.wideLabel'), 0.12]]);
        options('stroke', t('transcript.daihon.editor.outlineLabel'), [[t('transcript.daihon.editor.noneLabel'), 0], [t('transcript.daihon.editor.thinLabel'), 1.5], [t('transcript.daihon.editor.thickLabel'), 3]]);
        const detail = document.createElement('button'); detail.type = 'button';
        detail.className = 'akari-daihon-look-detail'; detail.dataset.dockDetail = 'inspector';
        detail.textContent = t('transcript.daihon.editor.moreOptionsOpenInspectorDescription');
        detail.addEventListener('click', () => void this.focusCaptionInspector(ids[0]));
        this.dockBody.appendChild(detail);
    }

    protected dockLookState(ids: string[]): DockLookState {
        return dockLookState(ids.map(id => {
            const caption = this.sourceCaptions.find(item => item.id === id);
            return {
                textStyle: caption?.textStyle,
                presetStyle: caption?.stylePreset ? TEXTSTYLE_CATALOG[caption.stylePreset]?.style : undefined
            };
        }), this.defaultCaptionTextStyle);
    }

    protected refreshDockLook(): void {
        if (!shouldRefreshLookDock(this.dockKind, this.dockTab, this.placedEditor.classList.contains('open'))) return;
        const look = this.dockLookState(this.dockTargetIds());
        for (const [field, selected] of [
            ['color', look.textColor], ['background', look.backgroundColor], ['fit', look.fit]
        ] as const) {
            const buttons = this.dockBody.querySelectorAll<HTMLButtonElement>(
                `.akari-daihon-look-field[data-look-field="${field}"] button[data-look-value]`
            );
            buttons.forEach(button => {
                const pressed = selected?.toLowerCase() === button.dataset.lookValue?.toLowerCase();
                button.setAttribute('aria-pressed', String(pressed));
                if (field === 'fit') button.disabled = look.fitDisabled;
                else button.classList.toggle('selected', pressed);
            });
        }
    }

    protected async saveDockLook(ids: string[], field: LookField, value: string | number): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        try {
            if (field === 'size') {
                const result = await this.runCaptionCommand(t('transcript.daihon.editor.changeCaptionAppearanceLabel'),
                    context => this.annotationsService.setCaptionSize({ ...context.request, input: {
                        targets: ids.map(caption_id => ({ caption_id })), size_px: Number(value)
                    } }));
                if (result?.ok) this.notify(result.written.length
                    ? t('transcript.daihon.editor.captionAppearanceChangedNotice')
                    : t('transcript.daihon.editor.noChangesChangedNotice'));
                return;
            }
            await this.withHistory(t('transcript.daihon.editor.changeCaptionAppearanceLabel'), async () => {
                for (const captionId of ids) {
                    const caption = this.sourceCaptions.find(item => item.id === captionId);
                    const presetStyle = caption?.stylePreset ? TEXTSTYLE_CATALOG[caption.stylePreset]?.style : undefined;
                    await this.annotationsService.setCaptionTextStyle({
                        captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(), captionId,
                        textStyle: lookPatch(field, value, presetStyle, this.defaultCaptionTextStyle) as
                            Parameters<AkariAnnotationsService['setCaptionTextStyle']>[0]['textStyle']
                    });
                }
            });
            await this.reload();
            this.notify(t('transcript.daihon.editor.captionAppearanceChangedNotice'));
        } catch (error) { await this.reload(); this.notifyError(this.errorMessage(error)); }
    }

    protected renderDockAnimation(ids: string[]): void {
        const grid = document.createElement('div'); grid.className = 'akari-daihon-dock-grid';
        for (const preset of DAIHON_GEAR_ANIM_PRESETS) {
            const button = document.createElement('button'); button.type = 'button'; button.className = 'akari-daihon-tplcard';
            button.dataset.animId = preset.id ?? ''; button.textContent = preset.label;
            button.addEventListener('click', () => void this.saveDockAnimation(ids, preset.id));
            grid.appendChild(button);
        }
        this.dockBody.appendChild(grid);
    }

    protected async saveDockAnimation(ids: string[], animationId: string | null): Promise<void> {
        if (ids.length === 1) { await this.saveCaptionAnimation(ids[0], animationId); return; }
        if (!this.captionsUri || !this.rootUri) return;
        try {
            await this.withHistory(t('transcript.daihon.editor.changeCaptionAnimationLabel'), async () => {
                for (const captionId of ids) await this.annotationsService.setCaptionTextStyle({
                    captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(), captionId,
                    textStyle: { animation: animationId === null ? null : { in: { id: animationId }, out: { id: animationId } } }
                });
            });
        } catch (error) { await this.reload(); this.notifyError(this.errorMessage(error)); }
    }

    protected renderDockEmphasis(): void {
        const spans = this.selectedRangeSpans();
        const label = document.createElement('div'); label.textContent = spans.map(span => span.word).join(t('transcript.daihon.editor.leadingMiddleDotTrailingText')) || t('transcript.daihon.editor.selectWordsForStyleText');
        const grid = document.createElement('div'); grid.className = 'akari-daihon-dock-grid';
        for (const item of this.wordPresetCards()) {
            const button = document.createElement('button'); button.type = 'button'; button.className = 'akari-daihon-tplcard';
            button.dataset.emphasisPreset = item.id; button.disabled = !spans.length;
            const preview = document.createElement('span'); preview.className = 'tprev';
            preview.textContent = spans.map(span => span.word).join(t('transcript.daihon.editor.leadingMiddleDotTrailingText')).slice(0, 9) || catalogText('inspector.captionPanels.sample.captionText', {}, getLanguage());
            Object.assign(preview.style, presetCardStyle(item.style));
            const name = document.createElement('span'); name.className = 'tname'; name.textContent = item.name;
            button.append(preview, name);
            button.addEventListener('click', () => void this.applyWordPreset(item.id)); grid.appendChild(button);
        }
        const clear = this.popButton(t('transcript.daihon.editor.restoreSelectedWordsAction'), () => void this.clearWordPreset()); clear.disabled = !spans.length;
        this.dockBody.append(label, grid, clear);
    }

    protected renderDockTime(row: DaihonRow): void {
        for (const [name, key, value] of [[t('transcript.daihon.editor.startLabel'), 'start', row.start], [t('transcript.daihon.editor.endLabel'), 'end', row.end]] as const) {
            const field = document.createElement('div'); field.className = 'akari-daihon-look-field';
            const label = document.createElement('label'); label.textContent = name;
            const input = document.createElement('input'); input.type = 'number'; input.min = '0'; input.step = '0.01';
            input.value = String(value); input.dataset.dockTime = key;
            input.addEventListener('change', () => void this.saveDockTime(row, key, Number(input.value)));
            field.append(label, input); this.dockBody.appendChild(field);
        }
    }

    protected async saveDockTime(row: DaihonRow, key: 'start' | 'end', value: number): Promise<void> {
        if (!this.captionsUri || !this.rootUri || !Number.isFinite(value) || value < 0) return;
        const start = key === 'start' ? value : row.start;
        const end = key === 'end' ? value : row.end;
        if (end <= start) { this.notifyError(t('transcript.daihon.editor.endMustAfterStartError')); return; }
        try {
            await this.withHistory(t('transcript.daihon.editor.changeCaptionTimingLabel'), () => this.annotationsService.setCaptionTiming({
                captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                captionId: row.id, start, end, edited: true
            }).then(() => undefined));
            await this.queueCaptionReloadIfChanged();
        } catch (error) { await this.requestReload(); this.notifyError(this.errorMessage(error)); }
    }

    protected openPlacedMenu(captionId: string): void {
        if (this.placedSelection !== captionId) this.selectPlacedText(captionId);
        const range = this.placedRanges().find(candidate => candidate.captionId === captionId);
        if (!range) return;
        const anchor = this.rowsNode.querySelector<HTMLElement>(`.akari-daihon-placed-tag[data-caption-id="${CSS.escape(captionId)}"]`);
        if (!anchor) return;
        const pop = this.openPop(anchor);
        pop.classList.add('akari-daihon-placed-menu');
        const actions = dockActions('placed', { all: !!placedTextTiming(range, this.rows, 'all'), delete: true });
        for (const action of actions) {
            if (action !== 'all' && action !== 'delete') continue;
            const label = action === 'all' ? t('transcript.daihon.editor.applyAllLinesAction') : t('transcript.daihon.editor.deleteAction');
            const button = document.createElement('button');
            button.type = 'button'; button.dataset.action = action; button.textContent = label;
            button.disabled = this.placedBusy;
            if (action === 'delete') button.classList.add('danger');
            button.addEventListener('click', click => {
                click.stopPropagation();
                this.closePop();
                void this.editPlacedText(captionId, action, label);
            });
            pop.appendChild(button);
        }
    }

    protected openRowMenu(event: MouseEvent, row: DaihonRow, remainingOnly = false): void {
        this.closePop();
        this.candidateBar = undefined;
        if (this.dockKind && !remainingOnly) this.closeDock();
        if (!this.selection.selected.includes(row.id)) this.setSelection({ selected: [row.id], anchorId: row.id });
        const multiple = this.selection.selected.length > 1;
        const next = this.rows[this.rows.findIndex(item => item.id === row.id) + 1];
        const merge = multiple ? canMergeRows(this.rows, this.selection.selected) : undefined;
        const available = {
            cut: multiple || row.outStart !== null && row.outEnd !== null,
            split: !multiple && canSplitRow(row),
            'merge-selected': multiple,
            'merge-next': !multiple && !!next && canMergeRows(this.rows, [row.id, next.id]).ok,
            'speech-tight': true,
            'insert-below': !multiple && !!next && next.start - row.end >= .35,
            delete: !multiple
        };
        const menu = document.createElement('div'); menu.className = 'akari-daihon-pop akari-daihon-row-menu';
        menu.style.left = `${Math.min(event.clientX, window.innerWidth - 190)}px`;
        menu.style.top = `${Math.min(event.clientY, window.innerHeight - 220)}px`;
        const labels = { cut: multiple ? t('transcript.daihon.editor.cutSelectedLinesLabel') : t('transcript.daihon.editor.cutLineLabel'), split: t('transcript.daihon.editor.splitLabel'),
            'merge-selected': t('transcript.daihon.editor.mergeSelectedLinesLabel'), 'merge-next': t('transcript.daihon.editor.mergeNextLineLabel'),
            'speech-tight': t('transcript.daihon.editor.matchSpeechExactlyLabel'), 'insert-below': t('transcript.daihon.editor.addLineBelowLabel'), delete: t('transcript.daihon.editor.deleteLabel'),
            all: t('transcript.daihon.editor.applyAllLinesLabel'), duplicate: t('transcript.daihon.editor.duplicateLabel') };
        for (const action of dockActions('row', available)) {
            if (remainingOnly && !(['split', 'speech-tight', 'insert-below', 'delete'] as string[]).includes(action)) continue;
            const button = this.popButton(labels[action], () => {
                this.closePop();
                switch (action) {
                    case 'cut': void this.cutSelectedRows(); break;
                    case 'split': this.enterSplitMode(row); break;
                    case 'merge-selected': void this.mergeSelectedRows(); break;
                    case 'merge-next': void this.mergeSelectedRowWithNext(); break;
                    case 'speech-tight': void this.applySpeechTightToSelection(); break;
                    case 'insert-below': {
                        const zone = this.rowsNode.querySelector<HTMLElement>(`.akari-daihon-gapzone[data-prev-row-id="${CSS.escape(row.id)}"]`);
                        if (zone && next) this.openGapDraft(zone, row, next);
                        break;
                    }
                    case 'delete': void this.deleteDockRow(row.id); break;
                }
            });
            button.dataset.rowAction = action;
            if (action === 'cut') {
                const reason = this.rows.filter(item => this.selection.selected.includes(item.id))
                    .map(item => this.audioOnlyCutReason(item)).find(Boolean);
                button.disabled = !!reason;
                if (reason) button.title = reason;
            }
            if (action === 'merge-selected') {
                button.disabled = !merge?.ok;
                button.title = merge?.ok ? t('transcript.daihon.editor.mergeSelectedAdjacentLinesTooltip')
                    : merge && 'reason' in merge ? merge.reason : t('transcript.daihon.editor.couldNotMergeSelectedLinesError');
            }
            if (action === 'speech-tight') button.title = t('transcript.daihon.editor.showCaptionsOnlyDuringSpokenWordRangeSelectedLinesTooltip');
            menu.appendChild(button);
        }
        document.body.appendChild(menu);
    }

    protected enterSplitMode(row: DaihonRow): void {
        this.splitModeRowId = row.id;
        this.replaceRenderedRow(row);
    }

    protected async deleteDockRow(captionId: string): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        try {
            await this.withHistory(t('transcript.daihon.editor.deleteCaptionLineLabel'), () => this.annotationsService.removeCaption({
                captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(), captionId
            }).then(() => undefined));
            this.closeDock();
            await this.reload();
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected startPlacedEdit(captionId: string): void {
        if (this.placedEditing || this.placedBusy || !this.captionsUri || !this.rootUri) return;
        const range = this.placedRanges().find(candidate => candidate.captionId === captionId);
        if (!range) return;
        this.closePop();
        if (this.placedSelection !== captionId) this.selectPlacedText(captionId);
        const tag = this.rowsNode.querySelector<HTMLElement>(`.akari-daihon-placed-tag[data-caption-id="${CSS.escape(captionId)}"]`);
        if (!tag) return;
        const editor = document.createElement('div');
        editor.className = 'akari-daihon-row-edit akari-daihon-placed-inline-edit';
        const input = document.createElement('input');
        input.value = range.text;
        input.setAttribute('aria-label', t('transcript.daihon.editor.textPlacedByWithValueAriaLabel', { value1: captionId }));
        editor.appendChild(input);
        tag.replaceWith(editor);
        const state: EditingState = { id: captionId, input, original: range.text, cancelled: false, committing: false };
        this.placedEditing = state;
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
            else if (event.key === 'Escape') { event.preventDefault(); state.cancelled = true; input.blur(); }
        });
        input.addEventListener('blur', () => void this.finishPlacedEdit(state));
        input.focus(); input.select();
    }

    protected async finishPlacedEdit(state: EditingState): Promise<void> {
        if (state.committing || this.placedEditing !== state) return;
        state.committing = true;
        const value = state.input.value;
        if (state.cancelled || value === state.original || !value.trim()) {
            if (!state.cancelled && !value.trim()) this.notifyError(t('transcript.daihon.editor.captionTextCannotEmptyError'));
            this.placedEditing = undefined;
            this.renderPlacedText();
            return;
        }
        state.input.disabled = true;
        try {
            await this.withHistory(t('transcript.daihon.editor.placedTextEditTextLabel'), async () => {
                await this.setCaptionFieldsWithNotice({
                    captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    captionId: state.id, text: value
                });
            });
            this.placedEditing = undefined;
            await this.reload();
            this.notify(t('transcript.daihon.editor.placedTextUpdatedNotice'));
        } catch (error) {
            this.placedEditing = undefined;
            this.renderPlacedText();
            this.notifyError(this.errorMessage(error));
        }
    }

    protected createPlacedEdgeHandle(range: PlacedTextRange, edge: 'start' | 'end'): HTMLSpanElement {
        const handle = document.createElement('span');
        handle.className = `akari-daihon-placed-handle ${edge === 'start' ? 'top' : 'bot'}`;
        handle.dataset.edge = edge;
        handle.setAttribute('aria-label', t('transcript.daihon.editor.changePositionWithValuesAriaLabel', { value1: range.text, value2: edge === 'start' ? t('transcript.daihon.editor.rangeStart') : t('transcript.daihon.editor.rangeEnd') }));
        handle.addEventListener('pointerdown', event => {
            event.preventDefault();
            event.stopPropagation();
            if (event.button !== 0 || this.placedEditing || this.placedBusy) return;
            this.suppressPlacedClick = true;
            this.rowsNode.setPointerCapture(event.pointerId);
            this.placedEdgeDrag = { captionId: range.captionId, pointerId: event.pointerId, edge,
                y: event.clientY, range: this.placedRanges().find(item => item.captionId === range.captionId) ?? range,
                timing: null };
        });
        handle.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); });
        return handle;
    }

    protected placedEdgeIndex(y: number): number | null {
        if (!this.rows.length) return null;
        for (let index = 0; index < this.rows.length; index++) {
            const root = this.elements.get(this.rows[index].id)?.root;
            if (root && y < root.getBoundingClientRect().bottom) return index;
        }
        return this.rows.length - 1;
    }

    protected handlePlacedEdgeMove(event: PointerEvent): void {
        const drag = this.placedEdgeDrag;
        if (!drag || drag.pointerId !== event.pointerId || Math.abs(event.clientY - drag.y) < 3) return;
        const index = this.placedEdgeIndex(event.clientY);
        const timing = index === null ? null : placedTextEdgeTiming(drag.range, this.rows, drag.edge, index);
        if (timing?.start === drag.timing?.start && timing?.end === drag.timing?.end) return;
        drag.timing = timing;
        this.renderPlacedText();
    }

    protected handlePlacedEdgeUp(event: PointerEvent): void {
        const drag = this.placedEdgeDrag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        this.placedEdgeDrag = undefined;
        if (this.rowsNode.hasPointerCapture(event.pointerId)) this.rowsNode.releasePointerCapture(event.pointerId);
        const timing = event.type === 'pointercancel' ? null : drag.timing;
        this.suppressRowClick = true;
        setTimeout(() => { this.suppressPlacedClick = false; this.suppressRowClick = false; }, 0);
        if (timing) void this.movePlacedText(drag.captionId, timing, t('transcript.daihon.editor.changeRangeLabel'));
        else this.renderPlacedText();
    }

    protected startPlacedPointerDrag(event: PointerEvent, captionId: string): void {
        if (event.button !== 0 || this.placedEditing || this.placedBusy) return;
        event.stopPropagation();
        (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
        this.placedDrag = { captionId, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
            moved: false, targetIndex: null };
    }

    protected placedDropIndex(x: number, y: number): number | null {
        const row = document.elementFromPoint(x, y)?.closest<HTMLElement>('.akari-daihon-row');
        if (!row || !this.rowsNode.contains(row)) return null;
        const index = this.rows.findIndex(candidate => candidate.id === row.dataset.captionId);
        return index < 0 ? null : index;
    }

    protected handlePlacedPointerMove(event: PointerEvent): void {
        const drag = this.placedDrag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return;
        drag.moved = true;
        const range = this.placedRanges().find(candidate => candidate.captionId === drag.captionId);
        const index = this.placedDropIndex(event.clientX, event.clientY);
        const target = range && index !== null && placedTextDropTiming(range, this.rows, index) ? index : null;
        if (drag.targetIndex === target) return;
        this.rows.forEach(row => this.elements.get(row.id)?.root.classList.remove('placed-drop-target'));
        drag.targetIndex = target;
        if (target !== null) this.elements.get(this.rows[target].id)?.root.classList.add('placed-drop-target');
    }

    protected handlePlacedPointerUp(event: PointerEvent): void {
        const drag = this.placedDrag;
        if (!drag || drag.pointerId !== event.pointerId) return;
        this.placedDrag = undefined;
        this.rows.forEach(row => this.elements.get(row.id)?.root.classList.remove('placed-drop-target'));
        if (!drag.moved) return;
        this.lastPlacedClick = undefined;
        this.suppressPlacedClick = true;
        this.suppressRowClick = true;
        setTimeout(() => { this.suppressPlacedClick = false; this.suppressRowClick = false; }, 0);
        if (event.type === 'pointercancel') return;
        const range = this.placedRanges().find(candidate => candidate.captionId === drag.captionId);
        const index = this.placedDropIndex(event.clientX, event.clientY);
        const timing = range && index !== null ? placedTextDropTiming(range, this.rows, index) : null;
        if (timing) void this.movePlacedText(drag.captionId, timing);
    }

    protected async movePlacedText(captionId: string, timing: { start: number; end: number }, label = t('transcript.daihon.editor.moveLineLabel')): Promise<void> {
        if (this.placedBusy || !this.captionsUri || !this.rootUri) return;
        this.placedBusy = true;
        try {
            await this.withHistory(t('transcript.daihon.editor.placedTextWithValueLabel', { value1: label }), async () => {
                await this.annotationsService.setCaptionTiming({
                    captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    captionId, ...timing, edited: true
                });
            });
            await this.reload();
            this.notify(t('transcript.daihon.editor.placedTextWithValueNotice', { value1: label }));
        } catch (error) {
            await this.reload();
            this.notifyError(this.errorMessage(error));
        } finally {
            this.placedBusy = false;
            this.renderPlacedText();
        }
    }

    protected async editPlacedText(captionId: string, action: PlacedTextAction | 'delete', label: string): Promise<void> {
        if (this.placedBusy || !this.captionsUri || !this.rootUri) return;
        const range = this.placedRanges().find(candidate => candidate.captionId === captionId);
        if (!range) return;
        const timing = action === 'delete' ? null : placedTextTiming(range, this.rows, action);
        if (action !== 'delete' && !timing) return;
        this.placedBusy = true;
        this.renderPlacedEditor(range);
        try {
            await this.withHistory(t('transcript.daihon.editor.placedTextWithValueLabel', { value1: label }), async () => {
                const target = { captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(), captionId };
                if (action === 'delete') await this.annotationsService.removeCaption(target);
                else await this.annotationsService.setCaptionTiming({ ...target, ...timing!, edited: true });
            });
            await this.reload();
            this.notify(t('transcript.daihon.editor.placedTextWithValueNotice', { value1: label }));
        } catch (error) {
            await this.reload();
            this.notifyError(this.errorMessage(error));
        } finally {
            this.placedBusy = false;
            this.renderPlacedText();
        }
    }

    protected createRow(row: DaihonRow): RowElements {
        const root = document.createElement('div');
        root.className = 'akari-daihon-row';
        root.classList.toggle('unsaved', !!this.captionEditQueue?.get(row.id)?.unsaved);
        root.dataset.captionId = row.id;
        if (row.id === 'c-0001') root.setAttribute('data-akari-onboarding-target', 'daihon-first-row');
        if (this.handEditedCaptionIds.has(row.id)) root.style.borderLeft = '3px solid #6fa8ff';
        root.classList.toggle('iscut', row.outStart === null);
        root.classList.toggle('splitting', this.splitModeRowId === row.id);
        root.classList.toggle('selected', this.altAll || this.selection.selected.includes(row.id));
        root.classList.toggle('qc-hidden', this.qcFilter
            && rowIssues(row, this.captionOverflowUnitsById.get(row.id)).length === 0);
        root.addEventListener('click', event => {
            const cutSpan = this.cutSpanFor(row.id, 'row');
            if (cutSpan && !event.shiftKey && !event.metaKey && !event.ctrlKey
                && !(event.target as Element).closest(INTERACTIVE_SELECTOR)) {
                event.stopPropagation();
                this.openCutSpanPop(event.target as HTMLElement, row, cutSpan);
                return;
            }
            this.handleRowClick(event, row.id);
        });
        root.addEventListener('pointerdown', event => this.handleRowPointerDown(event, row.id));
        root.addEventListener('contextmenu', event => {
            if ((event.target as Element).closest('.akari-daihon-placed-tag, .akari-daihon-placed-bar')) return;
            event.preventDefault();
            this.openRowMenu(event, row);
        });

        const head = document.createElement('div');
        head.className = 'akari-daihon-row-head';
        const kind = document.createElement('span');
        kind.className = 'akari-daihon-kind';
        kind.textContent = t('transcript.daihon.scriptLines.caption');
        head.appendChild(kind);
        const sourceId = this.displaySourceIdForRow(row);
        const dotColor = rowSourceDotColor(this.sourceColors, this.activeSourceIds, sourceId);
        if (dotColor && sourceId) {
            const dot = document.createElement('span');
            dot.className = 'akari-daihon-source-dot';
            dot.style.setProperty('--daihon-source-color', dotColor);
            dot.title = sourceBadgeName(this.editSources.find(candidate => candidate.id === sourceId)!);
            head.appendChild(dot);
        }
        if (row.speaker) {
            const speaker = document.createElement('button');
            const color = this.speakerColors.get(row.speaker) ?? '#62d6c5';
            speaker.type = 'button';
            speaker.className = 'akari-daihon-speaker';
            speaker.dataset.speaker = row.speaker;
            speaker.textContent = speakerLabel(row.speaker, this.speakerDictionary);
            speaker.title = t('transcript.daihon.editor.showOnlySpeakerLinesTooltip');
            speaker.style.color = color;
            speaker.style.borderColor = color;
            speaker.style.backgroundColor = `${color}18`;
            speaker.addEventListener('click', event => {
                event.stopPropagation();
                this.speakerFilter = this.speakerFilter === row.speaker ? null : row.speaker;
                this.applyQcFilter();
            });
            speaker.addEventListener('contextmenu', event => {
                event.preventDefault(); event.stopPropagation();
                void this.openSpeakerPersonPop(speaker, row.speaker!);
            });
            head.appendChild(speaker);
        }
        const tc = document.createElement('button');
        tc.type = 'button';
        tc.className = 'akari-daihon-tc';
        tc.textContent = `${this.formatTime(row.start)} – ${this.formatTime(row.end)}`;
        tc.title = row.outStart === null
            ? (this.cutSpanFor(row.id, 'row') ? t('transcript.daihon.editor.restoreCutLabel') : t('transcript.daihon.editor.lineDoesNotAppearOutputMessage'))
            : t('transcript.daihon.editor.seekStartLineLabel');
        tc.addEventListener('click', event => {
            if (row.outStart === null) {
                const cutSpan = this.cutSpanFor(row.id, 'row');
                if (cutSpan) this.openCutSpanPop(tc, row, cutSpan);
                else this.notifyUnrestorableRow();
                event.stopPropagation();
            } else void this.seek(row.outStart);
        });
        head.appendChild(tc);
        const duplicateId = this.duplicateRowIds.get(row.id);
        if (duplicateId) {
            const badge = document.createElement('button');
            badge.type = 'button';
            badge.className = 'akari-daihon-duplicate';
            badge.textContent = t('transcript.daihon.editor.sameSpeechAppearsTwoLinesText');
            badge.title = t('transcript.daihon.editor.clickGoOtherLineTooltip');
            badge.addEventListener('click', event => {
                event.stopPropagation();
                const other = this.rows.find(candidate => candidate.id === duplicateId);
                const otherSourceId = other && this.displaySourceIdForRow(other);
                if (otherSourceId && this.hiddenSourceIds.includes(otherSourceId)) {
                    this.hiddenSourceIds = this.hiddenSourceIds.filter(id => id !== otherSourceId);
                    this.updateSourceBand();
                    void this.preferences.set(DAIHON_HIDDEN_SOURCES_PREFERENCE, this.hiddenSourceIds, PreferenceScope.Workspace)
                        .catch(error => this.notifyError(this.errorMessage(error)));
                }
                if (other && (this.qcFilter || this.speakerFilter !== null)) {
                    this.qcFilter = false;
                    this.speakerFilter = null;
                    this.applyQcFilter();
                }
                const target = this.elements.get(duplicateId)?.root;
                if (!target) return;
                this.revealSourceGroupForRow(duplicateId);
                target.scrollIntoView({ block: 'center', behavior: 'smooth' });
                target.classList.add('duplicate-flash');
                window.setTimeout(() => target.classList.remove('duplicate-flash'), 1200);
            });
            head.appendChild(badge);
        }
        const cut = document.createElement('button');
        cut.type = 'button';
        cut.className = 'akari-daihon-cut';
        cut.textContent = '✂';
        cut.title = t('transcript.daihon.editor.cutLineVideoTooltip');
        const cutReason = this.audioOnlyCutReason(row);
        cut.disabled = row.outStart === null || !!cutReason;
        if (cutReason) cut.title = cutReason;
        cut.addEventListener('click', event => {
            event.stopPropagation();
            void this.cutRows([row]);
        });
        head.appendChild(cut);
        const split = document.createElement('button');
        split.type = 'button';
        split.className = 'akari-daihon-split';
        split.textContent = '⧉';
        split.disabled = !canSplitRow(row);
        split.title = split.disabled ? t('transcript.daihon.editor.onlyUncutLinesLeastTwoWordsCanSplitTooltip') : t('transcript.daihon.editor.splitLineWordBoundaryTooltip');
        split.classList.toggle('selected', this.splitModeRowId === row.id);
        split.addEventListener('click', event => {
            event.stopPropagation();
            this.splitModeRowId = this.splitModeRowId === row.id ? undefined : row.id;
            this.replaceRenderedRow(row);
        });
        head.appendChild(split);
        const voice = document.createElement('button');
        voice.type = 'button';
        voice.className = 'akari-daihon-voice-record';
        voice.textContent = '🎙';
        voice.title = row.outStart === null ? t('transcript.daihon.editor.cutLinesCannotRecordedTooltip')
            : this.captionRecordings?.get(row.id)?.some(recording => recording.engine === 'microphone')
                ? t('transcript.daihon.editor.recordAgainVoiceoverLabel') : t('transcript.daihon.editor.recordLineVoiceoverLabel');
        voice.setAttribute('aria-label', voice.title);
        voice.setAttribute('data-akari-ui', 'daihon:voice-record');
        voice.setAttribute('data-akari-ui-label', t('transcript.daihon.editor.voiceoverLabel'));
        voice.disabled = row.outStart === null;
        voice.addEventListener('click', event => {
            event.stopPropagation();
            if (row.outStart === null) return;
            void this.commands.executeCommand('akari.voice.record', {
                editUri: this.editUri?.toString(),
                script: { text: row.text, captionId: row.id, start: row.outStart,
                    ...(row.outEnd === null ? {} : { end: row.outEnd }) }
            });
        });
        head.appendChild(voice);
        const gear = document.createElement('button');
        gear.type = 'button';
        gear.className = 'akari-daihon-gear';
        gear.textContent = '⚙';
        gear.title = t('transcript.daihon.editor.captionSettingsStyleTimingAnimationTooltip');
        gear.addEventListener('click', event => {
            event.stopPropagation();
            this.openGearPop(gear, row);
        });
        head.appendChild(gear);
        const recordingBadge = recordedBadge(this.captionRecordings.get(row.id), row.text);
        if (recordingBadge) {
            const badge = document.createElement('button');
            badge.type = 'button';
            badge.className = `akari-daihon-badge-recorded${recordingBadge.stale ? ' is-stale' : ''}`;
            badge.textContent = recordingBadge.label;
            badge.title = recordingBadge.title;
            badge.setAttribute('data-akari-ui', 'daihon:recorded');
            badge.setAttribute('data-akari-ui-label', t('transcript.daihon.editor.recordedLabel'));
            badge.addEventListener('click', event => {
                event.stopPropagation();
                this.seek(recordingBadge.atSec);
            });
            head.appendChild(badge);
        }
        if (row.edited) {
            const badge = document.createElement('span');
            badge.className = 'akari-daihon-badge-edited';
            badge.textContent = t('transcript.daihon.editor.editedText');
            head.appendChild(badge);
        }
        const manualFragments = this.captionExtraById.get(row.id)?.displayFragments;
        if (manualFragments && manualFragments.length > 1) {
            const badge = document.createElement('span');
            badge.className = 'akari-daihon-badge-breaklock';
            badge.textContent = t('transcript.daihon.editor.manualLineBreakText');
            head.appendChild(badge);
        }
        if (row.stylePreset) {
            const preset = TEXTSTYLE_CATALOG[row.stylePreset];
            const badge = document.createElement('span');
            badge.className = 'akari-daihon-badge-tpl';
            badge.textContent = `🎨 ${preset ? localizedPresetText(preset, 'name', getLanguage()) ?? preset.name : `${row.stylePreset}?`}`;
            if (!preset) badge.title = t('transcript.daihon.editor.templateIdMissingFromCatalogEditLintWarningTooltip');
            head.appendChild(badge);
        }
        for (const issue of rowIssues(row, this.captionOverflowUnitsById.get(row.id))) {
            const badge = document.createElement('span');
            badge.className = 'akari-daihon-badge-qc';
            badge.textContent = issue.label;
            badge.title = issue.kind === 'karaoke-unhealthy'
                ? t('transcript.daihon.editor.mayOldTranscriptDataTranscribeAgainFixWithValueMessage', { value1: issue.label })
                : issue.label;
            head.appendChild(badge);
        }

        const text = document.createElement('div');
        text.className = 'akari-daihon-row-text';
        const words: HTMLSpanElement[] = [];
        const useKaraokeWords = shouldUseKaraokeWords(row.text, row.words);
        const unknowns = placeUnrecognized(useKaraokeWords ? row.words : null, row.unrecognized);
        if (row.words && useKaraokeWords) {
            const extras = this.captionExtraById.get(row.id);
            const manualBreaks = extras?.displayFragments?.length
                ? new Set(fragmentBoundaries(row.words, extras.displayFragments))
                : undefined;
            const breaks = manualBreaks
                ?? new Set(row.fragmentBreakWordIndices);
            row.words.forEach((word, index) => {
                if (index > 0) {
                    if (this.splitModeRowId === row.id && splitWordBoundaries(row).includes(index)) {
                        const marker = document.createElement('span');
                        marker.className = 'akari-daihon-splitmark';
                        marker.dataset.rowId = row.id;
                        marker.dataset.splitIndex = String(index);
                        marker.addEventListener('click', event => {
                            event.stopPropagation();
                            void this.splitRow(row, index);
                        });
                        text.appendChild(marker);
                    }
                    if (this.showBreaks && breaks.has(index)) {
                        text.appendChild(this.slash(manualBreaks ? 'manual' : 'auto', row, {
                            wordIndex: index,
                            characterOffset: row.words.slice(0, index).reduce((sum, item) => sum + item.text.length, 0)
                        }));
                    }
                    const gap = document.createElement('span');
                    gap.className = 'akari-daihon-wgap';
                    gap.dataset.rowId = row.id;
                    gap.dataset.gapIndex = String(index);
                    gap.addEventListener('click', event => { event.stopPropagation(); this.openWordGapMenu(gap, row, index); });
                    text.appendChild(gap);
                }
                for (const placement of unknowns.filter(item => item.beforeWordIndex === index)) {
                    if (this.cutSpans.some(span => span.rowId === row.id && span.kind === 'unrecognized'
                        && span.in === placement.span.start && span.out === placement.span.end)
                        || (this.showCutMarks && this.cutCandidates.some(candidate => candidate.kind === 'unrecognized'
                            && candidate.rowId === row.id && candidate.start === placement.span.start && candidate.end === placement.span.end)))
                        text.appendChild(this.unkChip(placement.span, row));
                }
                const span = this.word(word.text, index, row.id, this.wordPresetByRowId.get(row.id)?.[index]);
                const cutSpan = this.cutSpanFor(row.id, 'word', index) ?? this.cutSpanFor(row.id, 'row');
                if (cutSpan) { span.classList.add('iscut'); span.title = t('transcript.daihon.editor.cutClickRestoreTooltip'); }
                const redo = this.showCutMarks && this.cutCandidates.find(candidate => candidate.kind === 'redo'
                    && candidate.rowId === row.id && candidate.start < word.end && word.start < candidate.end);
                const filler = this.showCutMarks && this.cutCandidates.some(candidate => candidate.id === `filler:${row.id}:${index}`);
                if (filler) {
                    span.classList.add('akari-daihon-word-filler');
                    span.title = t('transcript.daihon.editor.fillerWordClickDeleteMenuTooltip');
                }
                if (redo) { span.classList.add('akari-daihon-word-redo'); span.title = t('transcript.daihon.editor.repeatedSpeechClickActionsTooltip'); }
                span.addEventListener('click', event => {
                    event.stopPropagation();
                    if (this.suppressWordClick) { this.suppressWordClick = false; return; }
                    if (cutSpan) { this.openCutSpanPop(span, row, cutSpan); return; }
                    if (row.outStart === null) {
                        const rowCutSpan = this.cutSpanFor(row.id, 'row');
                        if (rowCutSpan) this.openCutSpanPop(span, row, rowCutSpan);
                        else this.notifyUnrestorableRow();
                        return;
                    }
                    if (redo) { this.openRedoPop(span, row, redo); return; }
                    if (filler) {
                        this.openFillerPop(span, row, index);
                        return;
                    }
                    const output = row.timeDomain === 'output'
                        ? word.start : sourceToOutput(this.segments, word.start);
                    void this.seek(output);
                    this.setSelection({ selected: [row.id], anchorId: row.id });
                    this.openWordBar();
                });
                span.addEventListener('contextmenu', event => {
                    event.preventDefault(); event.stopPropagation();
                    this.openWordMenu(event, row, index);
                });
                words.push(span);
                text.appendChild(span);
            });
            for (const placement of unknowns.filter(item => item.beforeWordIndex === null)) {
                if (this.cutSpans.some(span => span.rowId === row.id && span.kind === 'unrecognized'
                    && span.in === placement.span.start && span.out === placement.span.end)
                    || (this.showCutMarks && this.cutCandidates.some(candidate => candidate.kind === 'unrecognized'
                        && candidate.rowId === row.id && candidate.start === placement.span.start && candidate.end === placement.span.end)))
                    text.appendChild(this.unkChip(placement.span, row));
            }
        } else {
            const span = this.word('', 0, row.id);
            const splits = row.fragmentBreakCharacterOffsets;
            if (splits.length > 0) {
                const manual = (this.captionExtraById.get(row.id)?.displayFragments?.length ?? 0) > 0;
                let offset = 0;
                for (const split of splits) {
                    span.append(document.createTextNode(row.text.slice(offset, split)));
                    if (this.showBreaks) span.append(this.slash(manual ? 'manual' : 'auto', row, { characterOffset: split }));
                    offset = split;
                }
                span.append(document.createTextNode(row.text.slice(offset)));
            } else {
                span.textContent = row.text;
            }
            span.addEventListener('click', event => {
                event.stopPropagation();
                const cutSpan = this.cutSpanFor(row.id, 'row');
                if (cutSpan) { this.openCutSpanPop(span, row, cutSpan); return; }
                if (row.outStart === null) { this.notifyUnrestorableRow(); return; }
                void this.seek(row.outStart);
                this.setSelection({ selected: [row.id], anchorId: row.id });
            });
            // 不一致の words の時刻で本文にカラオケ強調を付けない。
            if (!row.words?.length) words.push(span);
            text.appendChild(span);
            for (const placement of unknowns) {
                if (this.cutSpans.some(span => span.rowId === row.id && span.kind === 'unrecognized'
                    && span.in === placement.span.start && span.out === placement.span.end)
                    || (this.showCutMarks && this.cutCandidates.some(candidate => candidate.kind === 'unrecognized'
                        && candidate.rowId === row.id && candidate.start === placement.span.start && candidate.end === placement.span.end)))
                    text.appendChild(this.unkChip(placement.span, row));
            }
        }
        if (this.showCutMarks) for (const candidate of this.cutCandidates.filter(item => item.kind === 'redo' && item.rowId === row.id)) {
            if (useKaraokeWords && row.words?.some(word => word.start < candidate.end && candidate.start < word.end)) continue;
            const redo = document.createElement('span');
            redo.className = 'akari-daihon-word-redo';
            redo.textContent = t('transcript.daihon.editor.leadingRepeatedSpeechText');
            redo.title = t('transcript.daihon.editor.repeatedSpeechClickActionsTooltip');
            redo.addEventListener('click', event => { event.stopPropagation(); this.openRedoPop(redo, row, candidate); });
            text.append(redo);
        }
        const chip = this.gapChipFor(row);
        if (chip) text.appendChild(chip);
        text.addEventListener('dblclick', event => {
            event.preventDefault();
            this.wordRanges = [];
            this.renderWordSelection();
            this.closePop();
            this.startEdit(row);
        });
        root.append(head, text);
        return { root, words };
    }

    protected createGapZone(previous: DaihonRow, following: DaihonRow): HTMLDivElement {
        const zone = document.createElement('div');
        zone.className = 'akari-daihon-gapzone';
        zone.dataset.prevRowId = previous.id;
        zone.dataset.nextRowId = following.id;
        const gap = following.start - previous.end;
        if (gap < 0.35) {
            zone.classList.add('tight');
            zone.title = t('transcript.daihon.editor.almostNoGapHereTrySplitTooltip');
            zone.addEventListener('click', event => {
                event.stopPropagation();
                this.notify(t('transcript.daihon.editor.almostNoGapHereTrySplitNotice'));
            });
            return zone;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = '+';
        button.title = t('transcript.daihon.editor.insertCaptionBetweenTheseLinesTooltip');
        button.addEventListener('click', event => {
            event.stopPropagation();
            this.openGapDraft(zone, previous, following);
        });
        zone.appendChild(button);
        return zone;
    }

    protected openGapDraft(zone: HTMLElement, previous: DaihonRow, following: DaihonRow): void {
        const draft = document.createElement('div');
        draft.className = 'akari-daihon-gapdraft';
        draft.dataset.prevRowId = previous.id;
        draft.dataset.nextRowId = following.id;
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = t('transcript.daihon.editor.captionInsertPlaceholder');
        input.setAttribute('aria-label', t('transcript.daihon.editor.insertCaptionBetweenWithValuesAriaLabel', { value1: previous.id, value2: following.id }));
        draft.appendChild(input);
        zone.replaceWith(draft);
        let cancelled = false;
        let committing = false;
        const finish = async (): Promise<void> => {
            if (committing) return;
            committing = true;
            const value = input.value.normalize('NFC').trim();
            if (cancelled || !value || !this.captionsUri || !this.rootUri) {
                draft.replaceWith(this.createGapZone(previous, following));
                return;
            }
            input.disabled = true;
            try {
                await this.withHistory(t('transcript.daihon.editor.insertCaptionLabel'), async () => {
                    await this.annotationsService.insertCaption({
                        captionsUri: this.captionsUri!.toString(),
                        projectRootUri: this.rootUri!.toString(),
                        caption: {
                            id: nextDaihonCaptionId(this.rows.map(row => row.id)),
                            start: previous.end + 0.06,
                            end: following.start - 0.06,
                            text: value,
                            speaker: null,
                            sourceRef: null,
                            edited: true
                        },
                        label: t('transcript.daihon.editor.insertCaptionLabel')
                    });
                });
                if (draft.isConnected) draft.replaceWith(this.createGapZone(previous, following));
                await this.reload();
                this.notify(t('transcript.daihon.editor.captionInsertedNotice'));
            } catch (error) {
                draft.replaceWith(this.createGapZone(previous, following));
                this.notifyError(this.errorMessage(error));
            }
        };
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
            else if (event.key === 'Escape') { event.preventDefault(); cancelled = true; input.blur(); }
        });
        input.addEventListener('blur', () => void finish());
        input.focus();
    }

    protected async splitRow(row: DaihonRow, wordIndex: number): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        const sourceWordIndex = this.wordUnit === 'word'
            ? this.wordUnitsByRowId.get(row.id)?.[wordIndex]?.tokenFrom ?? wordIndex
            : wordIndex;
        try {
            await this.withHistory(t('transcript.daihon.editor.splitCaptionLabel'), async () => {
                await this.annotationsService.splitCaption({
                    captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    captionId: row.id, wordIndex: sourceWordIndex,
                    newCaptionId: nextDaihonCaptionId(this.rows.map(item => item.id))
                });
            });
            this.splitModeRowId = undefined;
            await this.reload();
            this.notify(t('transcript.daihon.editor.splitIntoTwoLinesWordBoundaryTimingPreservesPausesNotice'));
        } catch (error) {
            this.notifyError(this.errorMessage(error));
        }
    }

    protected async mergeSelectedRows(): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        const result = canMergeRows(this.rows, this.selection.selected);
        if (!result.ok) { this.notifyError('reason' in result ? result.reason : t('transcript.daihon.editor.couldNotMergeSelectedLinesError')); return; }
        try {
            await this.withHistory(t('transcript.daihon.editor.mergeCaptionsLabel'), async () => {
                await this.annotationsService.mergeCaptions({ captionsUri: this.captionsUri!.toString(),
                    projectRootUri: this.rootUri!.toString(), captionIds: result.orderedIds });
            });
            const count = result.orderedIds.length;
            this.setSelection(clearSelection());
            await this.reload();
            this.notify(t('transcript.daihon.editor.mergedLinesWithCountNotice', { value1: count, n: count }));
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected async mergeSelectedRowWithNext(): Promise<void> {
        if (!this.captionsUri || !this.rootUri || this.selection.selected.length !== 1) return;
        const rowIndex = this.rows.findIndex(row => row.id === this.selection.selected[0]);
        const row = this.rows[rowIndex];
        const next = this.rows[rowIndex + 1];
        if (!row || !next) return;
        const result = canMergeRows(this.rows, [row.id, next.id]);
        if (!result.ok) { this.notifyError('reason' in result ? result.reason : t('transcript.daihon.editor.cannotMergeNextLineError')); return; }
        try {
            await this.withHistory(t('transcript.daihon.editor.mergeCaptionsLabel'), async () => {
                await this.annotationsService.mergeCaptions({
                    captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    captionIds: [row.id, next.id]
                });
            });
            this.setSelection(clearSelection());
            await this.reload();
            this.notify(t('transcript.daihon.editor.mergedTwoLinesNotice'));
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected openFillerPop(anchor: HTMLElement, row: DaihonRow, wordIndex: number): void {
        const word = row.words?.[wordIndex];
        if (!word) return;
        const target = this.cutCandidates.find(candidate => candidate.id === `filler:${row.id}:${wordIndex}`);
        if (!target) return;
        this.showCandidateBar(t('transcript.daihon.editor.fillerWithValueLabel', { value1: normalizeFillerWord(word.text) }), target, [
            { label: t('transcript.daihon.editor.playListenLabel'), keepOpen: true, run: () => void this.seek(row.timeDomain === 'output'
                ? word.start : sourceToOutput(this.segments, word.start)) },
            { label: t('transcript.daihon.editor.removeOnlyFromCaptionsKeepAudioLabel'), run: () => void this.removeFillerCaption(row, wordIndex) },
            { label: t('transcript.daihon.editor.cutCutVideoLabel'), run: () => void this.cutFiller(row, wordIndex),
                disabledReason: this.audioOnlyCutReason(row) }
        ]);
    }

    protected openRedoPop(anchor: HTMLElement, row: DaihonRow, candidate: DaihonCutCandidate): void {
        this.showCandidateBar(t('transcript.daihon.editor.repeatedSpeechWithValuesLabel', { value1: this.formatTime(candidate.start), value2: this.formatTime(candidate.end) }), candidate, [
            { label: t('transcript.daihon.editor.playListenLabel'), keepOpen: true,
                run: () => void this.seek(sourceToOutputForSource(this.segments, candidate.sourceId, candidate.start)) },
            { label: t('transcript.daihon.editor.cutCutVideoLabel'), disabledReason: this.audioOnlyCutReason(row), run: () => {
                void this.applyCutEntries([{
                    rowId: row.id, range: { in: candidate.start, out: candidate.end, kind: 'row',
                        captionId: candidate.sourceId ?? row.id, label: candidate.text }
                }], t('transcript.daihon.editor.cutRepeatedSpeechVideoLabel'));
            } }
        ]);
    }

    protected gearField(label: string, control: HTMLElement): HTMLDivElement {
        const field = document.createElement('div');
        field.className = 'akari-daihon-gearfield';
        const fieldLabel = document.createElement('span');
        fieldLabel.className = 'akari-daihon-gearlabel';
        fieldLabel.textContent = label;
        control.addEventListener('click', event => event.stopPropagation());
        field.append(fieldLabel, control);
        return field;
    }

    protected openGearPop(anchor: HTMLElement, row: DaihonRow): void {
        const pop = this.openPop(anchor, 260);
        const title = document.createElement('div');
        title.className = 'akari-daihon-pttl';
        title.textContent = t('transcript.daihon.editor.captionSettingsWithValueText', { value1: row.id });

        const style = document.createElement('select');
        const globalKaraoke = getCaptionDisplayWordStyle(this.displayRootForWrite()) === 'karaoke';
        for (const [value, label] of [['karaoke', t('transcript.daihon.editor.karaokeFollowsSpeechLabel')], ['plain', t('transcript.daihon.editor.normalDisplayNoKaraokeLabel')]]) {
            const option = new Option(label, value);
            style.add(option);
        }
        style.value = row.style === 'plain' || row.style === 'karaoke' ? row.style
            : globalKaraoke ? 'karaoke' : 'plain';
        style.addEventListener('change', () => {
            const nextStyle = style.value === (globalKaraoke ? 'karaoke' : 'plain')
                ? null : style.value === 'karaoke' ? 'karaoke' : 'plain';
            const updated = setCaptionDisplayRowStyle(this.displayRootForWrite(), row.id,
                nextStyle);
            const changed = (updated.captions as Array<{ id: string; style?: string }>).find(item => item.id === row.id);
            void this.saveCaptionFields(row.id, { style: changed?.style === 'karaoke' || changed?.style === 'plain'
                ? changed.style : null },
                t('transcript.daihon.editor.changeKaraokeDisplayLabel'));
        });

        const timing = document.createElement('select');
        timing.add(new Option(t('transcript.daihon.editor.showWholeLineTailLabel'), 'full'));
        timing.add(new Option(t('transcript.daihon.editor.matchSpeechExactlyLabel'), 'speech-tight'));
        const initialTiming = this.captionExtraById.get(row.id)?.displayTiming ?? 'full';
        timing.value = initialTiming;
        if (gearSpeechWindow(row.words, row.start, row.end) === null && initialTiming !== 'speech-tight') {
            timing.disabled = true;
            timing.title = t('transcript.daihon.editor.unavailableWithoutWordTimingDataTooltip');
        }
        timing.addEventListener('change', () => void this.saveCaptionFields(row.id,
            { displayTiming: readDisplayTiming(timing.value) }, t('transcript.daihon.editor.changeCaptionDisplayTimingLabel')));

        const animation = document.createElement('select');
        for (const preset of DAIHON_GEAR_ANIM_PRESETS) animation.add(new Option(preset.label, preset.id ?? ''));
        animation.value = this.captionExtraById.get(row.id)?.animationInId ?? '';
        animation.addEventListener('change', () => void this.saveCaptionAnimation(row.id, animation.value || null));

        pop.append(title, this.gearField(t('transcript.daihon.editor.styleText'), style), this.gearField(t('transcript.daihon.editor.displayText'), timing));
        const trim = gearSpeechTrimSeconds(row.words, row.start, row.end);
        if (trim) {
            const note = document.createElement('div');
            note.className = 'akari-daihon-gearnote';
            note.textContent = t('transcript.daihon.editor.trimSecBeforeSecAfterWithValuesText', { value1: trim.head.toFixed(2), value2: trim.tail.toFixed(2) });
            pop.appendChild(note);
        }
        pop.append(this.gearField(t('transcript.daihon.editor.animationText'), animation),
            this.popButton(t('transcript.daihon.editor.openInspectorAction'), () => void this.focusCaptionInspector(row.id)));
    }

    protected async saveCaptionFields(
        captionId: string,
        fields: { style?: string | null; displayTiming?: DaihonDisplayTiming },
        label: string
    ): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        try {
            await this.withHistory(label, async () => {
                await this.setCaptionFieldsWithNotice({
                    captionsUri: this.captionsUri!.toString(),
                    projectRootUri: this.rootUri!.toString(),
                    captionId,
                    ...fields
                });
            });
            this.notify(label);
        } catch (error) {
            await this.reload();
            this.notifyError(this.errorMessage(error));
        }
    }

    protected async saveCaptionAnimation(captionId: string, animationId: string | null): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        try {
            await this.withHistory(t('transcript.daihon.editor.changeCaptionAnimationLabel'), async () => {
                await this.annotationsService.setCaptionTextStyle({
                    captionsUri: this.captionsUri!.toString(),
                    projectRootUri: this.rootUri!.toString(),
                    captionId,
                    textStyle: {
                        animation: animationId === null ? null : { in: { id: animationId }, out: { id: animationId } }
                    }
                });
            });
            this.notify(animationId === null ? t('transcript.daihon.editor.captionAnimationRemovedNotice') : t('transcript.daihon.editor.captionAnimationChangedNotice'));
        } catch (error) {
            await this.reload();
            this.notifyError(this.errorMessage(error));
        }
    }

    protected async focusCaptionInspector(captionId: string): Promise<void> {
        const editUri = this.editUri?.normalizePath().toString();
        if (!editUri) return;
        this.closePop();
        try {
            await this.commands.executeCommand(INSPECTOR_OPEN_COMMAND_ID);
        } catch (error) {
            this.notifyError(t('transcript.daihon.editor.couldNotOpenInspectorWithDetailError', { value1: this.errorMessage(error) }));
        }
        window.dispatchEvent(new CustomEvent(PREVIEW_CAPTION_SELECTED_EVENT, { detail: { editUri, captionId } }));
    }

    protected async applySpeechTightToSelection(): Promise<void> {
        const ids = new Set(selectedRowIds(this.rowOrder(), this.selection, this.altAll));
        const rows = this.rows.filter(row => ids.has(row.id)).map(row => ({
            ...row,
            displayTiming: this.captionExtraById.get(row.id)?.displayTiming ?? 'full' as const
        }));
        await this.applyDisplayTiming(rows, 'speech-tight', false);
    }

    protected async applyDisplayTiming(
        rows: readonly (DaihonRow & { displayTiming?: DaihonDisplayTiming })[],
        timing: DaihonDisplayTiming,
        allRows: boolean
    ): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        const plannedRows = rows.map(row => ({
            ...row,
            displayTiming: this.captionExtraById.get(row.id)?.displayTiming ?? 'full' as const
        }));
        const plan = planSpeechTightApply(plannedRows, timing);
        if (plan.targets.length === 0) {
            this.notify(t('transcript.daihon.editor.noLinesNeedChangesWordTimingRequiredNotice'));
            return;
        }
        try {
            await this.withHistory(t('transcript.daihon.editor.changeCaptionDisplayTimingLabel'), async () => {
                for (const captionId of plan.targets) {
                    await this.setCaptionFieldsWithNotice({
                        captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                        captionId, displayTiming: timing
                    });
                }
            });
            if (allRows) {
                this.notify(t('transcript.daihon.editor.updatedAllLinesSkippedWithValuesNotice', { value1: plan.targets.length, n: plan.targets.length, value2: timing === 'speech-tight' ? t('transcript.daihon.editor.timingSpeechTight') : t('transcript.daihon.editor.timingFull'), value3: plan.skipped.length }));
            } else {
                this.notify(t('transcript.daihon.editor.matchedLinesSpeechSkippedWithoutWordTimingWithValuesNotice', { value1: plan.targets.length, value2: plan.skipped.length }));
            }
        } catch (error) {
            await this.reload();
            this.notifyError(this.errorMessage(error));
        }
    }

    protected unkChip(span: DaihonUnrecognizedSpan, row: DaihonRow): HTMLSpanElement {
        const chip = document.createElement('span');
        chip.className = 'akari-daihon-word-unk';
        chip.textContent = '??';
        chip.title = t('transcript.daihon.editor.unrecognizedAudioActionsTooltip');
        chip.dataset.unkStart = String(span.start);
        chip.dataset.unkEnd = String(span.end);
        const cutSpan = this.cutSpans.find(candidate => candidate.rowId === row.id
            && candidate.kind === 'unrecognized' && candidate.in === span.start && candidate.out === span.end);
        if (cutSpan) chip.classList.add('iscut');
        chip.addEventListener('click', event => {
            event.stopPropagation();
            if (cutSpan) this.openCutSpanPop(chip, row, cutSpan);
            else {
                const target = this.cutCandidates.find(candidate => candidate.kind === 'unrecognized'
                    && candidate.rowId === row.id && candidate.start === span.start && candidate.end === span.end);
                if (!target) return;
                this.showCandidateBar(t('transcript.daihon.editor.unrecognizedUnrecognizedSoundLabel'), target, [
                    { label: t('transcript.daihon.editor.playListenLabel'), keepOpen: true, run: () => void this.seek(row.timeDomain === 'output'
                        ? span.start : sourceToOutput(this.segments, span.start)) },
                    { label: t('transcript.daihon.editor.editLabel'), run: () => this.openUnkPop(chip, row, span) },
                    { label: t('transcript.daihon.editor.cutCutVideoLabel'), run: () => void this.cutUnrecognized(row, span),
                        disabledReason: this.audioOnlyCutReason(row) }
                ]);
            }
        });
        return chip;
    }

    protected openUnkPop(anchor: HTMLElement, row: DaihonRow, span: DaihonUnrecognizedSpan): void {
        const pop = this.openPop(anchor);
        const title = document.createElement('div');
        title.className = 'akari-daihon-pttl';
        title.textContent = t('transcript.daihon.editor.unrecognizedAudioRangeLabel', { value1: this.formatTime(span.start), value2: this.formatTime(span.end) });
        const seek = this.popButton(t('transcript.daihon.editor.playSeekHereAction'), () => {
            const output = row.timeDomain === 'output'
                ? span.start : sourceToOutput(this.segments, span.start);
            void this.seek(output);
        });
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = t('transcript.daihon.editor.recognizedTextPlaceholder');
        const replace = this.popButton(t('transcript.daihon.editor.replaceAction'), () => void this.replaceUnrecognized(row, span, input.value), 'primary');
        const replacement = this.fieldRow('', input, '');
        replacement.appendChild(replace);
        input.addEventListener('keydown', event => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            void this.replaceUnrecognized(row, span, input.value);
        });
        const cut = this.popButton(t('transcript.daihon.editor.cutCutVideoAction'), () => void this.cutUnrecognized(row, span), 'danger');
        const cutReason = this.audioOnlyCutReason(row);
        cut.disabled = !!cutReason;
        if (cutReason) cut.title = cutReason;
        pop.append(title, seek, replacement, cut);
        input.focus();
    }

    protected async replaceUnrecognized(
        row: DaihonRow,
        span: DaihonUnrecognizedSpan,
        value: string
    ): Promise<void> {
        const inserted = value.normalize('NFC').trim();
        if (!inserted || !this.captionsUri || !this.rootUri) return;
        const placement = this.findUnrecognizedPlacement(row, span);
        const at = this.unrecognizedTextInsertionIndex(row, placement);
        const text = row.text.slice(0, at) + inserted + row.text.slice(at);
        this.closePop();
        try {
            await this.setCaptionFieldsWithNotice({
                captionsUri: this.captionsUri.toString(),
                projectRootUri: this.rootUri.toString(),
                captionId: row.id,
                text,
                unrecognized: this.withoutUnrecognized(row, span)
            });
            this.notify(t('transcript.daihon.editor.unrecognizedReplacedTextNotice'));
        } catch (error) {
            this.notifyError(this.errorMessage(error));
        }
    }

    protected async cutUnrecognized(row: DaihonRow, span: DaihonUnrecognizedSpan): Promise<void> {
        this.closePop();
        if (!this.editUri || !this.rootUri) return;
        const range: DaihonCutRange = {
            in: span.start, out: span.end, kind: 'unrecognized', captionId: this.sourceIdForRow(row) ?? undefined, label: '??'
        };
        await this.applyCutEntries([{ rowId: row.id, range }], t('transcript.daihon.editor.unrecognizedCutVideoMessage'));
    }

    protected findUnrecognizedPlacement(row: DaihonRow, span: DaihonUnrecognizedSpan): PlacedUnrecognized {
        return placeUnrecognized(row.words, row.unrecognized).find(item =>
            item.span.start === span.start && item.span.end === span.end
        ) ?? { beforeWordIndex: null, span };
    }

    protected unrecognizedTextInsertionIndex(row: DaihonRow, placement: PlacedUnrecognized): number {
        if (!row.words?.length || placement.beforeWordIndex === 0) return 0;
        const lastWordIndex = placement.beforeWordIndex === null
            ? row.words.length - 1 : placement.beforeWordIndex - 1;
        let cursor = 0;
        for (let index = 0; index <= lastWordIndex; index++) {
            const at = row.text.indexOf(row.words[index].text, cursor);
            if (at < 0) return cursor;
            cursor = at + row.words[index].text.length;
        }
        return cursor;
    }

    protected withoutUnrecognized(
        row: DaihonRow,
        span: DaihonUnrecognizedSpan
    ): { start: number; end: number }[] {
        const index = row.unrecognized.findIndex(candidate =>
            candidate.start === span.start && candidate.end === span.end
        );
        return index < 0 ? [...row.unrecognized] : row.unrecognized.filter((_candidate, at) => at !== index);
    }

    protected async removeFillerCaption(row: DaihonRow, wordIndex: number): Promise<void> {
        this.closePop();
        if (!this.captionsUri || !this.rootUri) return;
        try {
            await this.setCaptionFieldsWithNotice({
                captionsUri: this.captionsUri.toString(),
                projectRootUri: this.rootUri.toString(),
                captionId: row.id,
                text: this.textWithoutWord(row, wordIndex)
            });
            this.notify(t('transcript.daihon.editor.fillerRemovedFromCaptionsAudioKeptNotice'));
        } catch (error) {
            this.notifyError(this.errorMessage(error));
        }
    }

    protected async cutFiller(row: DaihonRow, wordIndex: number): Promise<void> {
        this.closePop();
        const word = row.words?.[wordIndex];
        if (!word || !this.editUri || !this.rootUri) return;
        const range: DaihonCutRange = {
            in: word.start, out: word.end, kind: 'filler', captionId: this.sourceIdForRow(row) ?? undefined,
            label: normalizeFillerWord(word.text)
        };
        await this.applyCutEntries([{ rowId: row.id, range }], t('transcript.daihon.editor.cutFillerVideoLabel'));
    }

    protected textWithoutWord(row: DaihonRow, wordIndex: number): string {
        const word = row.words?.[wordIndex];
        if (!word) return row.text;
        const expected = row.words!.slice(0, wordIndex).reduce((length, current) => length + current.text.length, 0);
        const at = row.text.startsWith(word.text, expected) ? expected : row.text.indexOf(word.text);
        return at < 0 ? row.text : row.text.slice(0, at) + row.text.slice(at + word.text.length);
    }

    protected async cutRows(rows: readonly DaihonRow[]): Promise<void> {
        if (!this.editUri || !this.rootUri || rows.length === 0) return;
        const entries = rows.flatMap(row => {
            const index = this.rows.findIndex(candidate => candidate.id === row.id);
            if (index < 0) return [];
            const sourceId = this.sourceIdForRow(row);
            const sameSource = (candidate: DaihonRow): boolean => this.sourceIdForRow(candidate) === sourceId;
            const previous = this.rows.slice(0, index).reverse().find(sameSource);
            const next = this.rows.slice(index + 1).find(sameSource);
            return [{ rowId: row.id, source: 'wholeRow' as const, range: { ...clampRowCutRange(row, previous, next),
                captionId: sourceId } }];
        });
        await this.applyCutEntries(entries, rows.length === 1 ? t('transcript.daihon.editor.cutLineVideoLabel') : t('transcript.daihon.editor.cutSelectedLinesVideoLabel'));
    }

    protected async cutSelectedRows(): Promise<void> {
        const selected = new Set(this.selection.selected);
        await this.cutRows(this.rows.filter(row => selected.has(row.id)));
    }

    protected async applyCutEntries(entries: CutEntry[], label: string): Promise<void> {
        if (!this.editUri || !this.rootUri || entries.length === 0) return;
        const disabledReason = entries.map(entry => {
            const row = this.rows.find(candidate => candidate.id === entry.rowId);
            return row && this.audioOnlyCutReason(row);
        }).find((reason): reason is string => typeof reason === 'string');
        if (disabledReason) {
            this.notify(disabledReason);
            return;
        }
        try {
            const ranges = normalizeCutRanges(entries.map(entry => entry.range));
            let removedFrames = 0;
            let cutWarnings: string[] = [];
            let cutBefore = '';
            await this.withHistory(label, async () => {
                const result = await this.annotationsService.applyCutRanges({
                    editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(), ranges, label
                });
                removedFrames = result.removedFrames;
                cutWarnings = result.warnings ?? [];
                if (removedFrames > 0) this.refreshCutTimeline();
                cutBefore = result.beforeSource;
            }, true);
            if (removedFrames === 0) { this.notifyError(cutWarnings[0] ?? t('transcript.daihon.editor.noCuttableRangeFoundError')); return; }
            await this.reload();
            const only = entries[0];
            const rowText = this.rows.find(row => row.id === only?.rowId)?.text.trim();
            const rowCharacters = Array.from(rowText ?? '');
            const rowLabel = rowCharacters.length > 12 ? `${rowCharacters.slice(0, 12).join('')}…` : rowText;
            const cutLabel = only?.source === 'wholeRow'
                ? rowLabel || t('transcript.daihon.editor.thisLineLabel') : only?.range.label ?? t('transcript.daihon.editor.locationLabel');
            const outcome = assessCutOutcome(cutBefore, ranges);
            const refused = outcome?.refused ?? 0;
            const cutCount = outcome?.cutCount ?? entries.length;
            this.showCutToast(entries.length === 1 ? t('transcript.daihon.editor.cutWithValueLabel', { value1: cutLabel }) : t('transcript.daihon.editor.cutItemsWithCountMessage', { value1: cutCount, n: cutCount }),
                () => void this.historyService.undo());
            if (refused) this.notify(t('transcript.daihon.editor.didNotCutLocationsWithValuesNotice', { value1: refused, n: refused,
                value2: outcome?.syncVideoMissing ? t('transcript.daihon.cutOutcome.syncedVideoMissingReason') : cutWarnings[0] ?? t('transcript.daihon.cutOutcome.reviewReason') }));
            if (outcome?.partial)
                this.notify(t('transcript.daihon.editor.onlyPortionsVideoCutNotice'));
        } catch (error) {
            const message = this.errorMessage(error);
            this.notifyError(/^(TypeError|ReferenceError|Error):/u.test(message)
                ? t('transcript.akariDaihonWidget.ui.couldNotCutRangeCheckEditDataError') : message);
        }
    }

    protected cutSpanFor(rowId: string, kind: DaihonCutSpan['kind'], index?: number): DaihonCutSpan | undefined {
        return this.cutSpans.find(span => span.rowId === rowId && span.kind === kind
            && (index === undefined || span.index === index));
    }

    protected openCutSpanPop(anchor: HTMLElement, row: DaihonRow, selected: DaihonCutSpan): void {
        const span = this.cutSpans.find(candidate => sameCutSpanIdentity(candidate, selected));
        if (!span) return;
        const pop = this.openPop(anchor);
        const title = document.createElement('div');
        title.className = 'akari-daihon-pttl';
        title.textContent = t('transcript.daihon.editor.cutWithValuesText', { value1: this.formatTime(span.in), value2: this.formatTime(span.out) });
        const hear = this.popButton(t('transcript.daihon.editor.playListenAroundCutAction'), () => {
            void this.playCutRange({ from: span.in, to: span.out },
                { start: Math.max(0, span.in - 1), end: span.out + 1 }, 'intact', span.sourceId ?? undefined);
        });
        let reason: string | undefined;
        try {
            reason = span.restoreRange
                ? canRestoreCutRange(this.cutEditSource, span.restoreRange)
                : t('transcript.daihon.editor.cutHasNoRestoreDataUseHistoryRestoreMessage');
        } catch {
            reason = t('transcript.daihon.editor.locationCannotRestoredFromCurrentEditDataUseHistoryMessage');
        }
        const restore = this.popButton(t('transcript.daihon.editor.restoreRestoreAction'), () => void this.restoreCutSpan(span), 'primary');
        restore.disabled = !!reason;
        if (reason) restore.title = reason;
        pop.append(title, hear, restore);
        const impact = restoreImpact(this.cutSpans, span, this.editFps);
        if (!reason && impact.wider && span.restoreRange) {
            const notice = document.createElement('div');
            notice.textContent = t('transcript.daihon.editor.willAlsoRestoredWithValueText', { value1: impact.otherCount > 0 ? t('transcript.daihon.editor.restoreNearbyCount', { n: impact.otherCount }) : t('transcript.daihon.editor.restoreNearby') })
                + `（${this.formatTime(span.restoreRange.in)}〜${this.formatTime(span.restoreRange.out)}）`;
            pop.append(notice);
        }
        if (span.restoreRange && !reason) {
            const gap = span.kind === 'silence' ? this.rowGaps.find(candidate => candidate.prevId === row.id) : undefined;
            const target: CutRangeEditorTarget = gap ? { kind: 'silence', gap }
                : { kind: 'word', from: span.in, to: span.out, label: span.restoreRange.label ?? t('transcript.daihon.editor.locationLabel') };
            pop.append(this.popButton(t('transcript.daihon.editor.adjustRangeAction'), () => this.openCutRangeEditor(row, target,
                { range: span.restoreRange as CutRangeWithReason })));
        }
        if (reason) {
            const note = document.createElement('div');
            note.textContent = reason;
            pop.append(note);
        }
    }

    protected async restoreCutSpan(span: DaihonCutSpan): Promise<void> {
        if (!span.restoreRange || !this.editUri || !this.rootUri) return;
        try {
            await this.withHistory(t('transcript.daihon.editor.restoreCutLabel'), async () => {
                const result = await this.annotationsService.restoreCutRange({
                    editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    range: span.restoreRange!, label: t('transcript.daihon.editor.restoreCutLabel')
                });
                if (!result.restored) throw new Error(result.reason);
                this.refreshCutTimeline();
            }, true);
            this.closePop();
            await this.reload();
            this.refreshCutTimeline();
            this.showCutToast(t('transcript.daihon.editor.cutRestoredMessage'), () => void this.historyService.undo());
        } catch (error) {
            this.notifyError(this.errorMessage(error));
        }
    }

    protected refreshCutTimeline(): void {
        window.dispatchEvent(new Event('akari.daihon.refreshTimeline'));
    }

    protected showCutToast(message: string, undo: () => void): void {
        this.pendingUndoAt = 0;
        this.cutToastCleanup?.();
        const toast = this.showToast(message, false, undo);
        const button = toast.querySelector('button');
        const changed = this.historyService?.onDidChange(() => button.remove());
        this.cutToastCleanup = () => { changed?.dispose(); this.cutToastCleanup = undefined; };
    }

    protected showToast(message: string, error = false, undo?: () => void): HTMLDivElement {
        let stack = this.node.querySelector<HTMLDivElement>('.akari-daihon-toast-stack');
        if (error) {
            const existing = Array.from(stack?.querySelectorAll<HTMLDivElement>('.akari-daihon-toast.error') ?? [])
                .find(candidate => candidate.dataset.message === message);
            if (existing && stack) {
                stack.append(existing);
                return existing;
            }
        }
        if (!error) {
            this.cutToastCleanup?.();
            this.node.querySelector('.akari-daihon-toast:not(.error)')?.remove();
            if (this.toastTimer) clearTimeout(this.toastTimer);
        }
        const toast = document.createElement('div');
        toast.className = `akari-daihon-toast${error ? ' error' : ''}`;
        toast.dataset.message = message;
        toast.setAttribute('role', error ? 'alert' : 'status');
        toast.append(document.createTextNode(message));
        if (!stack) {
            stack = document.createElement('div');
            stack.className = 'akari-daihon-toast-stack';
            this.node.append(stack);
        }
        const removeToast = (): void => {
            toast.remove();
            if (stack.childElementCount === 0) stack.remove();
        };
        if (undo) {
            const button = document.createElement('button'); button.type = 'button';
            button.textContent = t('transcript.daihon.editor.undoText');
            button.addEventListener('click', () => { removeToast(); this.cutToastCleanup?.(); undo(); });
            toast.append(button);
        }
        if (error) {
            const close = document.createElement('button'); close.type = 'button'; close.textContent = '✕';
            close.setAttribute('aria-label', t('transcript.daihon.editor.dismissNotificationAriaLabel'));
            close.addEventListener('click', removeToast); toast.append(close);
        } else this.toastTimer = setTimeout(() => { removeToast(); this.cutToastCleanup?.(); }, 4500);
        stack.append(toast);
        while (stack.childElementCount > 3) {
            const oldest = stack.firstElementChild;
            if (!oldest) break;
            if (oldest.className === 'akari-daihon-toast') {
                if (this.toastTimer) clearTimeout(this.toastTimer);
                this.toastTimer = undefined;
                this.cutToastCleanup?.();
            }
            oldest.remove();
        }
        return toast;
    }

    protected openCutRangeEditor(row: DaihonRow, target: CutRangeEditorTarget, existing?: CutRangeEdit): void {
        if (this.audioOnlyCutReason(row)) return;
        this.revealSourceGroupForRow(row.id);
        const rowElement = this.elements.get(row.id)?.root;
        if (!rowElement || !this.editUri) return;
        this.closeCutRangeEditor();
        this.closePop();
        const openedAt = performance.now();
        const previousRow = target.kind === 'silence'
            ? this.rows.find(candidate => candidate.id === target.gap.prevId)
            : undefined;
        const nextRow = target.kind === 'silence'
            ? this.rows.find(candidate => candidate.id === target.gap.nextId)
            : undefined;
        const neighborRows = this.rows.map(candidate => ({ ...candidate, src: this.sourceIdForRow(candidate) ?? null }));
        const neighborRow = neighborRows.find(candidate => candidate.id === row.id)
            ?? { ...row, src: this.sourceIdForRow(row) ?? null };
        const neighborWords = neighborWordsForRow(neighborRows, neighborRow);
        const model: DaihonCutRangeTarget = target.kind === 'silence'
            ? { kind: 'silence', start: target.gap.start, end: target.gap.end,
                limitStart: previousRow?.start ?? target.gap.start - CUT_RANGE_PAD_SEC,
                limitEnd: nextRow?.end ?? target.gap.end + CUT_RANGE_PAD_SEC }
            : { kind: 'word', start: target.from, end: target.to, limitStart: row.start, limitEnd: row.end };
        const naturalWindow = cutRangeWindow(model, neighborWords);
        const waveWindow = cutRangeWaveWindow(model, neighborWords);
        const silences = silencesInWindow(this.silencesForRow(row), waveWindow);
        const magnets = cutRangeMagnets(silences, neighborWords);
        let zoomSpan: number | undefined;
        let viewWindow = naturalWindow;
        let bounds = cutRangeWindowBounds(viewWindow);
        let lastMagnet: ReturnType<typeof snapToMagnet>['magnet'] = null;
        let lastShift = false;
        let selection: DaihonCutRangeSelection = existing
            ? clampCutRange({ from: existing.range.in, to: existing.range.out }, bounds)
            : defaultCutRange(model, DAIHON_SILENCE_DEFAULTS.keepSec);
        const root = document.createElement('div');
        root.className = 'akari-daihon-cutrange';
        const heading = document.createElement('div');
        heading.className = 'h';
        const headingText = document.createElement('span');
        headingText.textContent = target.kind === 'silence'
            ? t('transcript.daihon.editor.silenceSecWithCountLabel', { value1: (target.gap.end - target.gap.start).toFixed(2) })
            : t('transcript.daihon.editor.cutVideoWithValueLabel', { value1: target.label });
        heading.appendChild(headingText);
        const zoom = document.createElement('span');
        zoom.className = 'zoom';
        const zoomReadout = document.createElement('span');
        zoomReadout.className = 'span';
        zoom.appendChild(zoomReadout);
        heading.appendChild(zoom);
        const wave = document.createElement('div');
        wave.className = 'wave';
        const canvas = document.createElement('canvas');
        const silenceBands = document.createElement('span');
        silenceBands.className = 'sils';
        const bands = document.createElement('span');
        bands.className = 'bands';
        const range = document.createElement('span');
        range.className = 'rng';
        const fromHandle = document.createElement('span');
        fromHandle.className = 'hnd f';
        const toHandle = document.createElement('span');
        toHandle.className = 'hnd t';
        const playhead = document.createElement('span');
        playhead.className = 'ph';
        playhead.hidden = true;
        wave.append(canvas, silenceBands, bands, range, fromHandle, toHandle, playhead);
        const ticks = document.createElement('div');
        ticks.className = 'ticks';
        const foot = document.createElement('div');
        foot.className = 'foot';
        const readout = document.createElement('span');
        readout.className = 'read';
        heading.appendChild(readout);
        const intact = this.cutRangeButton(t('transcript.daihon.editor.playListenWithoutCutLabel'), () => void this.playCutRange(selection, naturalWindow, 'intact'));
        const tightened = this.cutRangeButton(t('transcript.daihon.editor.playListenAfterTrimmingLabel'), () => void this.playCutRange(selection, naturalWindow, 'tightened'));
        const apply = this.cutRangeButton(existing ? t('transcript.daihon.editor.cutAdjustTrimLabel') : t('transcript.daihon.editor.cutTrimLabel'), () => {
            void this.applyCutRangeEditor(row, target, selection, existing);
        }, 'primary');
        const close = this.cutRangeButton('✕', () => this.closeCutRangeEditor());
        foot.append(intact, tightened, apply, close);
        root.append(heading, wave, ticks, foot);
        this.closeDock();
        rowElement.after(root);
        this.cutRangeEditor = { root, window: viewWindow, playhead };
        requestAnimationFrame(() => { if (root.isConnected) root.scrollIntoView({ block: 'center', behavior: 'auto' }); });

        let peaks: number[] | undefined;
        let waveformStatus: 'loading' | 'ready' | 'unavailable' = 'loading';
        let openMs = 0;
        const updateMetrics = (labels: string[]): void => {
            const windowSec = viewWindow.end - viewWindow.start;
            root.dataset.windowSec = windowSec.toFixed(2);
            (window as any).__akariDaihonCutRangeMetrics = {
                openMs: openMs || performance.now() - openedAt,
                waveform: waveformStatus,
                buckets: peaks?.length ?? 0,
                kind: target.kind,
                window: { ...viewWindow },
                windowSec,
                bounds: { ...bounds },
                target: { start: model.start, end: model.end },
                silences: silencesInWindow(silences, viewWindow).map(silence => ({ ...silence })),
                magnets: magnets.map(magnet => ({ ...magnet })),
                magnet: lastMagnet ? { ...lastMagnet } : null,
                shift: lastShift,
                intrusion: cutRangeWordIntrusion(selection, neighborWords, silences),
                source: target.kind === 'silence' ? (target.gap.source ?? 'gap') : 'word',
                labels,
                ticks: cutRangeTicks(viewWindow).length,
                selection: { ...selection }
            };
        };
        const redraw = (): void => {
            const from = cutRangeRatio(selection.from, viewWindow) * 100;
            const to = cutRangeRatio(selection.to, viewWindow) * 100;
            range.style.left = `${from}%`;
            range.style.width = `${to - from}%`;
            fromHandle.style.left = `${from}%`;
            toHandle.style.left = `${to}%`;
            readout.lastChild?.remove();
            readout.append(document.createTextNode(cutRangeReadout(model, selection, neighborWords, silences)));
            zoomReadout.textContent = t('transcript.daihon.editor.windowSecWithCountText', { value1: (viewWindow.end - viewWindow.start).toFixed(1) });
            const visibleBands = cutRangeWordBands(model, neighborWords, viewWindow);
            const viewWidth = viewWindow.end - viewWindow.start;
            silenceBands.replaceChildren(...silencesInWindow(silences, viewWindow).map(silence => {
                const clippedStart = Math.max(silence.start, viewWindow.start);
                const clippedEnd = Math.min(silence.end, viewWindow.end);
                const band = document.createElement('span');
                band.className = 'sil';
                band.style.left = `${(clippedStart - viewWindow.start) / viewWidth * 100}%`;
                band.style.width = `${(clippedEnd - clippedStart) / viewWidth * 100}%`;
                band.title = t('transcript.daihon.editor.silenceWithValuesTooltip', { value1: silence.start.toFixed(2), value2: silence.end.toFixed(2) });
                return band;
            }));
            bands.replaceChildren(...visibleBands.map(item => {
                const band = document.createElement('span');
                band.className = `band${item.role === 'target' ? ' tgt' : ''}`;
                band.style.left = `${item.ratio * 100}%`;
                band.style.width = `${item.widthRatio * 100}%`;
                band.textContent = wave.clientWidth * item.widthRatio >= 14 ? item.text : '';
                band.title = `${item.text} (${item.start.toFixed(2)}–${item.end.toFixed(2)})`;
                return band;
            }));
            ticks.replaceChildren(...cutRangeTicks(viewWindow).map(item => {
                const tick = document.createElement('span');
                tick.className = `tick${item.major ? ' mj' : ''}`;
                tick.style.left = `${item.ratio * 100}%`;
                if (item.label) {
                    const label = document.createElement('i');
                    label.textContent = item.label;
                    tick.appendChild(label);
                }
                return tick;
            }));
            this.drawCutRangeWaveform(canvas, peaks, waveWindow, selection, viewWindow, silences, visibleBands);
            updateMetrics(visibleBands.map(item => item.text));
        };
        const zoomBy = (direction: 'in' | 'out'): void => {
            const currentSpan = viewWindow.end - viewWindow.start;
            const nextSpan = cutRangeZoomSpan(currentSpan, direction);
            if (zoomSpan === nextSpan && Math.abs(currentSpan - nextSpan) < 1e-6) return;
            zoomSpan = nextSpan;
            const zoomed = cutRangeWindow(model, neighborWords, { zoom: zoomSpan });
            viewWindow = { start: Math.min(zoomed.start, selection.from), end: Math.max(zoomed.end, selection.to) };
            bounds = cutRangeWindowBounds(viewWindow);
            this.cutRangeEditor!.window = viewWindow;
            redraw();
        };
        const zoomOut = this.cutRangeButton('−', () => zoomBy('out'));
        zoomOut.title = t('transcript.daihon.editor.zoomOutTooltip');
        const zoomIn = this.cutRangeButton('+', () => zoomBy('in'));
        zoomIn.title = t('transcript.daihon.editor.zoomTooltip');
        zoom.prepend(zoomOut, zoomIn);
        const drag = (handle: HTMLElement, edge: 'from' | 'to'): void => {
            handle.addEventListener('pointerdown', event => {
                event.preventDefault();
                handle.setPointerCapture(event.pointerId);
            });
            handle.addEventListener('pointermove', event => {
                if (!handle.hasPointerCapture(event.pointerId)) return;
                const rect = wave.getBoundingClientRect();
                const ratio = rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0;
                const raw = cutRangeTime(ratio, viewWindow);
                const snapped = snapToMagnet(raw, magnets, CUT_RANGE_MAGNET_TOL_SEC, event.shiftKey);
                lastMagnet = snapped.magnet;
                lastShift = event.shiftKey;
                selection = moveCutRangeEdge(selection, edge, snapped.seconds, bounds);
                redraw();
            });
        };
        drag(fromHandle, 'from');
        drag(toHandle, 'to');
        wave.addEventListener('wheel', event => {
            event.preventDefault();
            if (event.deltaY === 0) return;
            zoomBy(event.deltaY < 0 ? 'in' : 'out');
        }, { passive: false });
        redraw();
        void this.loadCutRangeWaveform(model, waveWindow, row).then(result => {
            if (!root.isConnected) return;
            peaks = result.peaks;
            waveformStatus = result.status;
            if (result.status === 'unavailable') {
                const unavailable = document.createElement('small');
                unavailable.className = 'nowave';
                unavailable.textContent = t('transcript.daihon.editor.noWaveformText');
                readout.prepend(unavailable);
            }
            openMs = performance.now() - openedAt;
            root.dataset.openMs = openMs.toFixed(1);
            redraw();
        });
    }

    protected cutRangeButton(label: string, action: () => void, className?: string): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button'; button.textContent = label;
        if (className) button.className = className;
        button.addEventListener('click', event => { event.stopPropagation(); action(); });
        return button;
    }

    protected async loadCutRangeWaveform(
        target: DaihonCutRangeTarget,
        viewWindow: DaihonCutRangeWindow,
        row?: { id: string; src?: string | null }
    ): Promise<{ status: 'ready' | 'unavailable'; peaks?: number[] }> {
        if (!this.editUri) return { status: 'unavailable' };
        const rowSourceId = row ? this.sourceIdForRow(row) : undefined;
        const bySource = rowSourceId
            ? this.editSources.find(candidate => candidate.id === rowSourceId)
            : undefined;
        const segment = this.segments.find(candidate => candidate.kind === 'src'
            && (candidate.in ?? Number.POSITIVE_INFINITY) <= target.start
            && (candidate.out ?? Number.NEGATIVE_INFINITY) >= target.end);
        const source = bySource
            ?? this.editSources.find(candidate => candidate.id === segment?.src)
            ?? this.editSources[0];
        if (!source) return { status: 'unavailable' };
        try {
            return await this.annotationsService.getClipWaveform({
                projectRootUri: this.editUri.parent.toString(),
                videoUri: this.editUri.parent.resolve(source.path).normalizePath().toString(),
                startSeconds: viewWindow.start, endSeconds: viewWindow.end, bucketCount: 480
            });
        } catch {
            return { status: 'unavailable' };
        }
    }

    protected drawCutRangeWaveform(
        canvas: HTMLCanvasElement,
        peaks: readonly number[] | undefined,
        waveWindow: DaihonCutRangeWindow,
        selection: DaihonCutRangeSelection,
        viewWindow: DaihonCutRangeWindow,
        silences: readonly DaihonSilenceSpan[],
        visibleBands: readonly DaihonCutRangeBand[]
    ): void {
        const ratio = window.devicePixelRatio || 1;
        const width = Math.max(1, canvas.clientWidth);
        const height = 110;
        canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
        const context = canvas.getContext('2d');
        if (!context) return;
        context.scale(ratio, ratio);
        context.fillStyle = 'rgba(150,158,172,.14)';
        for (const silence of silencesInWindow(silences, viewWindow)) {
            const start = cutRangeRatio(silence.start, viewWindow) * width;
            const end = cutRangeRatio(silence.end, viewWindow) * width;
            context.fillRect(start, 0, Math.max(1, end - start), height);
        }
        context.fillStyle = 'rgba(83,209,188,.10)';
        for (const band of visibleBands) {
            context.fillRect(band.ratio * width, 0, Math.max(1, band.widthRatio * width), height);
        }
        context.strokeStyle = '#2a303a'; context.lineWidth = 1;
        context.beginPath(); context.moveTo(0, height / 2); context.lineTo(width, height / 2); context.stroke();
        if (!peaks?.length) return;
        const count = Math.max(1, Math.min(peaks.length, Math.round(width / 2)));
        const sampled = resampleCutRangePeaks(peaks, waveWindow, viewWindow, count);
        const barWidth = width / sampled.length;
        sampled.forEach((peak, index) => {
            const seconds = viewWindow.start + (index + 0.5) / sampled.length * (viewWindow.end - viewWindow.start);
            context.fillStyle = selection.from <= seconds && seconds <= selection.to
                ? 'rgba(255,138,91,.85)'
                : cutRangeIsSpeech(seconds, visibleBands) ? '#53d1bc' : '#3a4356';
            const barHeight = Math.max(1, Math.min(1, Math.abs(peak)) * (height - 4));
            context.fillRect(index * barWidth, (height - barHeight) / 2, Math.max(1, barWidth - 1), barHeight);
        });
    }

    protected async playCutRange(
        selection: DaihonCutRangeSelection,
        viewWindow: DaihonCutRangeWindow,
        mode: 'intact' | 'tightened', sourceId?: string | null
    ): Promise<void> {
        if (!this.editUri) return;
        const spans = cutRangePreviewSpans(selection, viewWindow, mode).flatMap(span => {
            const from = sourceToOutputForSource(this.segments, sourceId, span.from);
            const to = sourceToOutputForSource(this.segments, sourceId, span.to);
            return from !== null && to !== null && to > from ? [{ from, to }] : [];
        });
        if (!spans.length) return;
        this.cutRangePlayback = { spans, index: 0, stopAt: spans[0].to };
        const editUri = this.editUri.normalizePath().toString();
        const visible = await this.commands.executeCommand<string>(ENSURE_PREVIEW_VISIBLE_COMMAND_ID, { editUri });
        if (visible === 'unavailable') {
            this.cutRangePlayback = undefined;
            this.notifyError(t('transcript.daihon.editor.couldNotOpenPreviewError'));
            return;
        }
        await this.commands.executeCommand<string>(SEEK_OUTPUT_PREVIEW_COMMAND_ID, { editUri, time: spans[0].from });
        if (!this.previewPlaying) {
            await this.commands.executeCommand<string>(TOGGLE_PREVIEW_PLAYBACK_COMMAND_ID, { editUri });
        }
    }

    protected async applyCutRangeEditor(
        row: DaihonRow,
        target: CutRangeEditorTarget,
        selection: DaihonCutRangeSelection,
        existing?: CutRangeEdit
    ): Promise<void> {
        if (!this.editUri || !this.rootUri) return;
        const range: CutRangeWithReason = target.kind === 'silence'
            ? { in: selection.from, out: selection.to, kind: 'silence', captionId: this.sourceIdForRow(row) ?? undefined,
                reason: 'silence', label: t('transcript.daihon.editor.silenceLabel') }
            : { in: selection.from, out: selection.to, kind: 'row', captionId: this.sourceIdForRow(row) ?? undefined,
                reason: 'word', label: target.label };
        const entry: CutEntry = { rowId: row.id, range, target };
        if (!existing) {
            await this.applyCutEntries([entry], target.kind === 'silence' ? t('transcript.daihon.editor.trimSilenceLabel') : t('transcript.daihon.editor.cutSelectedWordsVideoLabel'));
            this.closeCutRangeEditor();
            return;
        }
        try {
            await this.withHistory(t('transcript.daihon.editor.adjustCutRangeLabel'), async () => {
                const restored = await this.annotationsService.restoreCutRange({
                    editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    range: existing.range, label: t('transcript.daihon.editor.adjustCutRangeLabel')
                });
                if (!restored.restored) throw new Error(restored.reason);
                const applied = await this.annotationsService.applyCutRanges({
                    editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(), ranges: [range],
                    label: t('transcript.daihon.editor.adjustCutRangeLabel')
                });
                if (applied.removedFrames === 0) throw new Error(applied.warnings?.[0] ?? t('transcript.daihon.editor.couldNotCutNewRangeError'));
            }, true, true);
            await this.reload();
            this.refreshCutTimeline();
            this.showCutToast(t('transcript.daihon.editor.cutRangeAdjustedMessage'), () => void this.historyService.undo());
            this.closeCutRangeEditor();
        } catch (error) {
            this.refreshCutTimeline();
            await this.reload();
            this.closeCutRangeEditor();
            this.notifyError(this.errorMessage(error));
        }
    }

    protected closeCutRangeEditor(): void {
        this.cutRangeEditor?.root.remove();
        this.cutRangeEditor = undefined;
        this.cutRangePlayback = undefined;
    }

    async openCutDialog(request?: { candidateId?: string }): Promise<boolean> {
        if (!this.configured) await this.configure();
        await this.reloadTail;
        const candidates = this.cuttableCandidates(this.collectCutCandidates(this.rows));
        const dialog = new AkariDaihonCutDialog(candidates, candidate => cutCandidateContext(this.rows, candidate), (candidate, cut) => {
            const selection = { from: candidate.start, to: candidate.end };
            const window = { start: Math.max(0, candidate.start - 1), end: candidate.end + 1 };
            void this.playCutRange(selection, window, cut ? 'tightened' : 'intact', candidate.sourceId);
        }, async selected => {
            if (!this.editUri || !this.rootUri || !this.captionsUri) return false;
            const entries: CutEntry[] = selected.map(candidate => ({ rowId: candidate.rowId, range: {
                in: candidate.start, out: candidate.end, kind: candidate.kind === 'redo' ? 'row' : candidate.kind,
                captionId: candidate.sourceId ?? candidate.rowId, label: candidate.text
            } }));
            const before = await this.readText(this.editUri);
            let removedFrames = 0;
            let warnings: string[] = [];
            await this.withHistory(t('transcript.daihon.editor.refineCutsLabel'), async () => {
                const result = await this.annotationsService.applyCutRanges({
                    editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    ranges: normalizeCutRanges(entries.map(entry => entry.range)), label: t('transcript.daihon.editor.refineCutsLabel')
                });
                removedFrames = result.removedFrames;
                warnings = result.warnings ?? [];
                if (removedFrames > 0) this.refreshCutTimeline?.();
            }, true);
            const changed = before !== await this.readText(this.editUri);
            if (changed) {
                if (removedFrames === 0) this.refreshCutTimeline?.();
                await this.reload();
            }
            const seconds = removedFrames / this.editFps;
            const outcome = assessCutOutcome(before, normalizeCutRanges(entries.map(entry => entry.range)));
            const refused = outcome?.refused ?? 0;
            return { changed, count: outcome?.cutCount ?? selected.length, seconds, refused,
                refusal: refused ? outcome?.syncVideoMissing ? t('transcript.daihon.cutOutcome.syncedVideoMissingReason')
                    : warnings[0] ?? t('transcript.daihon.cutOutcome.reviewReason') : undefined,
                partial: outcome?.partial ?? false };
        }, () => this.historyService.undo(), async (min, keep) => {
            this.silenceMin = min; this.silenceKeep = keep;
            await Promise.all([
                this.preferences.set(DAIHON_SILENCE_MIN_PREFERENCE, min, PreferenceScope.Workspace),
                this.preferences.set(DAIHON_SILENCE_KEEP_PREFERENCE, keep, PreferenceScope.Workspace)
            ]);
            this.cutCandidates = this.collectCutCandidates(this.rows);
            this.updateCutsButton();
            this.refreshRowGapChips();
            return this.cuttableCandidates(this.cutCandidates);
        }, this.silenceMin, this.silenceKeep, request?.candidateId,
        this.editSources.map(source => source.path.replace(/\\/gu, '/').split('/').pop() || source.path),
        this.segments.reduce((end, segment) => Math.max(end, segment.outEnd), 0),
        (candidate, seconds) => sourceToOutputForSource(this.segments, candidate.sourceId, seconds));
        void dialog.open().catch(error => this.showError(error));
        return request?.candidateId ? candidates.some(candidate => candidate.id === request.candidateId
            || candidate.id.endsWith(`:${request.candidateId}`)) : true;
    }

    protected async applyPreset(
        captionIds: string[],
        presetId: string | null,
        name: string,
        selected: boolean
    ): Promise<void> {
        const available = new Set(this.sourceCaptions.map(caption => caption.id));
        captionIds = captionIds.filter(id => available.has(id));
        if (!this.captionsUri || !this.rootUri || captionIds.length === 0) return;
        try {
            const result = await this.runCaptionCommand(t('transcript.daihon.editor.applyCaptionTemplateLabel'), context => {
                const targets = captionIds.map(caption_id => ({ caption_id }));
                if (presetId === null) return this.annotationsService.clearCaptionStyle({ ...context.request,
                    input: { targets, mode: 'range' } });
                const preset = TEXTSTYLE_CATALOG[presetId];
                if (!preset) throw new Error(t('transcript.daihon.editor.styleUnavailableNotice'));
                const { animation, ...look } = preset.style;
                return this.annotationsService.applyCaptionStyle({ ...context.request, input: {
                    targets, parts: { look, motion: animation && typeof animation === 'object'
                        ? animation as Record<string, unknown> : {} }, source: { kind: 'builtin', id: presetId }
                } });
            });
            if (!result?.ok) return;
            const changed = result.written.length
                ? new Set(result.changed.flatMap(path => /^captions\[(\d+)\]/u.exec(path)?.[1] ?? [])).size : 0;
            if (changed === 0) {
                this.notify(t('transcript.daihon.editor.noChangesChangedNotice'));
            } else if (presetId === null) {
                this.notify(t('transcript.daihon.editor.removeTemplateLinesWithCountNotice', { value1: changed, n: changed }));
            } else {
                this.notify(t('transcript.daihon.editor.appliedLinesWithValuesNotice', { value1: name, value2: selected ? t('transcript.daihon.editor.scopeSelected') : t('transcript.daihon.editor.scopeAll'), value3: changed, n: changed }));
            }
        } catch (error) {
            this.notifyError(this.errorMessage(error));
        }
    }

    protected updateDisplayButton(): void {
        this.displayButton.textContent = t('transcript.daihon.editor.dropdownDisplayText');
        this.displayButton.title = t('transcript.daihon.editor.changeAttachmentCaptionDisplayTooltip');
    }

    protected displayRootForWrite(): Record<string, unknown> {
        const root = Array.isArray(this.captionsRoot) ? { captions: this.captionsRoot }
            : this.captionsRoot && typeof this.captionsRoot === 'object'
                ? this.captionsRoot as Record<string, unknown> : {};
        return { ...root, display_policy: daihonDisplayPolicyForWrite(root, this.displayKnobs) };
    }

    protected async saveDisplayWordStyle(style: 'none' | 'karaoke'): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        try {
            const updated = setCaptionDisplayWordStyle(this.displayRootForWrite(), style);
            await this.withHistory(t('transcript.daihon.editor.changeKaraokeDisplayLabel'), async () => {
                await this.annotationsService.setCaptionDisplayPolicy({
                    captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    displayPolicy: updated.display_policy as CaptionDisplayPolicy
                });
            });
            this.captionsRoot = updated;
            this.renderRows(buildDaihonRows(this.daihonCaptionsForDisplay(), this.segments), true);
            this.notify(style === 'karaoke' ? t('transcript.daihon.editor.karaokeDisplayTurnedNotice') : t('transcript.daihon.editor.karaokeDisplayTurnedOffNotice'));
        } catch (error) {
            await this.reload();
            this.notifyError(this.errorMessage(error));
        }
    }

    protected previewDisplayKnobs(next: DaihonDisplayKnobs): void {
        this.displayKnobs = next;
        this.updateDisplayButton();
        this.renderRows(buildDaihonRows(this.daihonCaptionsForDisplay(next), this.segments));
    }

    protected async saveDisplayKnobs(next: DaihonDisplayKnobs): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        this.previewDisplayKnobs(next);
        try {
            await this.withHistory(t('transcript.daihon.editor.changeCaptionDisplaySettingsLabel'), async () => {
                await this.annotationsService.setCaptionDisplayPolicy({
                    captionsUri: this.captionsUri!.toString(),
                    projectRootUri: this.rootUri!.toString(),
                    displayPolicy: daihonDisplayPolicyForWrite(this.captionsRoot, next)
                });
            });
            this.notify(t('transcript.daihon.editor.displayChangedCharactersLinesWithValuesNotice', { value1: next.maxLineUnits, value2: next.lines, value3: next.wrap === 'multi' ? t('transcript.daihon.editor.wrapSimultaneous') : t('transcript.daihon.editor.wrapFold') }));
        } catch (error) {
            await this.reload();
            this.notifyError(this.errorMessage(error));
        }
    }

    protected openDisplayPop(anchor: HTMLElement): void {
        const pop = this.openPop(anchor, 300);
        const scriptToggle = this.popButton(this.showScriptLines
            ? t('transcript.daihon.scriptLines.checkedShow')
            : t('transcript.daihon.scriptLines.show'), () => {
            this.showScriptLines = !this.showScriptLines;
            this.renderScriptLines();
            void this.preferences.set(DAIHON_SHOW_SCRIPT_LINES_PREFERENCE, this.showScriptLines, PreferenceScope.Workspace)
                .then(() => this.openDisplayPop(anchor))
                .catch(error => this.notifyError(this.errorMessage(error)));
        });
        scriptToggle.classList.toggle('selected', this.showScriptLines);
        pop.appendChild(scriptToggle);
        const attachmentGroup = document.createElement('div');
        attachmentGroup.className = 'akari-daihon-displaygroup';
        const attachmentLabel = document.createElement('div');
        attachmentLabel.className = 'akari-daihon-displaylabel'; attachmentLabel.textContent = t('transcript.daihon.editor.attachmentsText');
        attachmentGroup.append(attachmentLabel, this.attachmentModeNode);

        const wordUnitGroup = document.createElement('div');
        wordUnitGroup.className = 'akari-daihon-displaygroup';
        const wordUnitLabel = document.createElement('div');
        wordUnitLabel.className = 'akari-daihon-displaylabel';
        wordUnitLabel.textContent = t('transcript.daihon.editor.selectionUnitText');
        const wordUnitSegments = document.createElement('div');
        wordUnitSegments.className = 'akari-daihon-segments';
        const selectWordUnit = (wordUnit: 'word' | 'token'): void => {
            if (wordUnit === this.wordUnit) return;
            this.wordRanges = [];
            this.wordUnit = wordUnit;
            const captions = this.daihonCaptionsForDisplay();
            const previousWordMarks = this.wordPresetByRowId;
            this.wordPresetByRowId = this.resolveWordPresets(this.captionsRoot, captions);
            this.renderRows(buildDaihonRows(captions, this.segments), false,
                changedWordMarkRows(previousWordMarks, this.wordPresetByRowId));
            void this.preferences.set(DAIHON_WORD_UNIT_PREFERENCE, wordUnit, PreferenceScope.User)
                .then(() => this.openDisplayPop(anchor))
                .catch(error => this.notifyError(this.errorMessage(error)));
        };
        const word = this.popButton(t('transcript.daihon.editor.wordsDefaultAction'), () => selectWordUnit('word'));
        const token = this.popButton(t('transcript.daihon.editor.recognitionTokensAction'), () => selectWordUnit('token'));
        word.classList.toggle('selected', this.wordUnit === 'word');
        token.classList.toggle('selected', this.wordUnit === 'token');
        wordUnitSegments.append(word, token);
        wordUnitGroup.append(wordUnitLabel, wordUnitSegments);

        const breaksGroup = document.createElement('div');
        breaksGroup.className = 'akari-daihon-displaygroup';
        const breaksLabel = document.createElement('div');
        breaksLabel.className = 'akari-daihon-displaylabel';
        breaksLabel.textContent = t('transcript.daihon.editor.breaksText');
        const breaksToggle = this.popButton(this.showBreaks ? t('transcript.daihon.editor.checkedShowBreaksAction') : t('transcript.daihon.editor.showBreaksAction'), () => {
            this.showBreaks = !this.showBreaks;
            this.renderRows(buildDaihonRows(this.daihonCaptionsForDisplay(), this.segments));
            void this.preferences.set(DAIHON_SHOW_BREAKS_PREFERENCE, this.showBreaks, PreferenceScope.User)
                .then(() => this.openDisplayPop(anchor))
                .catch(error => this.notifyError(this.errorMessage(error)));
        });
        breaksToggle.classList.toggle('selected', this.showBreaks);
        breaksGroup.append(breaksLabel, breaksToggle);

        const timingGroup = document.createElement('div');
        timingGroup.className = 'akari-daihon-displaygroup';
        const timingLabel = document.createElement('div');
        timingLabel.className = 'akari-daihon-displaylabel';
        timingLabel.textContent = t('transcript.daihon.editor.displayTimingText');
        const timingSegments = document.createElement('div');
        timingSegments.className = 'akari-daihon-segments';
        const allSpeechTight = readCaptionShape(this.captionsRoot).timing === 'speech-tight';
        const full = this.popButton(t('transcript.daihon.editor.tailAction'), () => {
            void this.applyDisplayTiming(this.rows, 'full', true).then(() => this.openDisplayPop(anchor));
        });
        const tight = this.popButton(t('transcript.daihon.editor.matchSpeechAction'), () => {
            void this.applyDisplayTiming(this.rows, 'speech-tight', true).then(() => this.openDisplayPop(anchor));
        });
        full.classList.toggle('selected', !allSpeechTight);
        tight.classList.toggle('selected', allSpeechTight);
        timingSegments.append(full, tight);
        const timingNote = document.createElement('div');
        timingNote.className = 'akari-daihon-displaynote';
        timingNote.textContent = t('transcript.daihon.editor.eachLineSettingTakesPrecedenceText');
        timingGroup.append(timingLabel, timingSegments, timingNote);

        const karaokeGroup = document.createElement('div');
        karaokeGroup.className = 'akari-daihon-displaygroup';
        const karaokeLabel = document.createElement('div');
        karaokeLabel.className = 'akari-daihon-displaylabel';
        karaokeLabel.textContent = t('transcript.daihon.editor.karaokeDisplayText');
        const karaokeSegments = document.createElement('div');
        karaokeSegments.className = 'akari-daihon-segments';
        const karaokeOn = getCaptionDisplayWordStyle(this.displayRootForWrite()) === 'karaoke';
        for (const [style, label] of [['karaoke', 'ON'], ['none', 'OFF']] as const) {
            const choice = this.popButton(label, () => {
                void this.saveDisplayWordStyle(style).then(() => this.openDisplayPop(anchor));
            });
            choice.classList.toggle('selected', karaokeOn === (style === 'karaoke'));
            karaokeSegments.append(choice);
        }
        const karaokeNote = document.createElement('div');
        karaokeNote.className = 'akari-daihon-displaynote';
        karaokeNote.textContent = t('transcript.daihon.editor.textColorChangesSpeechText');
        karaokeGroup.append(karaokeLabel, karaokeSegments, karaokeNote);

        const unitsGroup = document.createElement('div');
        unitsGroup.className = 'akari-daihon-displaygroup';
        const unitsLabel = document.createElement('div');
        unitsLabel.className = 'akari-daihon-displaylabel';
        unitsLabel.textContent = t('transcript.daihon.editor.charactersPerLineText');
        const rangeRow = document.createElement('div');
        rangeRow.className = 'akari-daihon-displayrange';
        const range = document.createElement('input');
        range.type = 'range'; range.min = '5'; range.max = '28'; range.step = '1';
        range.value = String(this.displayKnobs.maxLineUnits);
        const rangeValue = document.createElement('span');
        rangeValue.className = 'akari-daihon-displayvalue';
        rangeValue.textContent = t('transcript.daihon.editor.charactersWithCountText', { value1: range.value, n: range.value });
        const overflowCount = document.createElement('div');
        overflowCount.className = 'akari-daihon-displaynote';
        const updateOverflowCount = (): void => {
            overflowCount.textContent = t('transcript.daihon.editor.linesDoNotFitWithValueText', { value1: this.captionOverflowUnitsById.size });
        };
        updateOverflowCount();
        range.addEventListener('input', event => {
            event.stopPropagation();
            const next = { ...this.displayKnobs, maxLineUnits: Number(range.value) };
            rangeValue.textContent = t('transcript.daihon.editor.charactersWithCountText', { value1: range.value, n: range.value });
            this.previewDisplayKnobs(next);
            updateOverflowCount();
        });
        range.addEventListener('change', event => {
            event.stopPropagation();
            void this.saveDisplayKnobs({ ...this.displayKnobs, maxLineUnits: Number(range.value) });
        });
        rangeRow.append(range, rangeValue);
        unitsGroup.append(unitsLabel, rangeRow);

        const linesGroup = document.createElement('div');
        linesGroup.className = 'akari-daihon-displaygroup';
        const linesLabel = document.createElement('div');
        linesLabel.className = 'akari-daihon-displaylabel';
        linesLabel.textContent = t('transcript.daihon.editor.lineCountSettingLabel');
        const lineSegments = document.createElement('div');
        lineSegments.className = 'akari-daihon-segments';
        const selectLines = (lines: number): void => {
            const next = { ...this.displayKnobs, lines };
            void this.saveDisplayKnobs(next);
            this.openDisplayPop(anchor);
        };
        for (const lines of [1, 2]) {
            const button = this.popButton(String(lines), () => selectLines(lines));
            button.classList.toggle('selected', this.displayKnobs.lines === lines);
            lineSegments.appendChild(button);
        }
        linesGroup.append(linesLabel, lineSegments);

        const wrapGroup = document.createElement('div');
        wrapGroup.className = 'akari-daihon-displaygroup';
        const wrapLabel = document.createElement('div');
        wrapLabel.className = 'akari-daihon-displaylabel';
        wrapLabel.textContent = t('transcript.daihon.editor.howShowTwoMoreLinesText');
        const wrapSegments = document.createElement('div');
        wrapSegments.className = 'akari-daihon-segments';
        const multi = this.popButton(t('transcript.daihon.editor.showFragmentsOnceAction'), () => {
            void this.saveDisplayKnobs({ ...this.displayKnobs, wrap: 'multi' });
            this.openDisplayPop(anchor);
        });
        const fold = this.popButton(t('transcript.daihon.editor.wrapOneFragmentIntoLinesAction'), () => {
            void this.saveDisplayKnobs({ ...this.displayKnobs, wrap: 'fold' });
            this.openDisplayPop(anchor);
        });
        multi.classList.toggle('selected', this.displayKnobs.wrap === 'multi');
        fold.classList.toggle('selected', this.displayKnobs.wrap === 'fold');
        multi.disabled = this.displayKnobs.lines === 1;
        fold.disabled = this.displayKnobs.lines === 1;
        wrapSegments.append(multi, fold);
        wrapGroup.append(wrapLabel, wrapSegments);

        const note = document.createElement('div');
        note.className = 'akari-daihon-displaynote';
        note.append(document.createTextNode(t('transcript.daihon.editor.captionTextSourceText')), document.createElement('br'),
            document.createTextNode(t('transcript.daihon.editor.manuallyPlacedSlashesDoNotMoveMessage')));
        pop.append(attachmentGroup, wordUnitGroup, breaksGroup, timingGroup, karaokeGroup,
            unitsGroup, linesGroup, wrapGroup, overflowCount, note);
        const speakers = [...new Set(this.rows.map(row => row.speaker).filter((value): value is string => !!value))];
        if (speakers.length) {
            const group = document.createElement('div'); group.className = 'akari-daihon-displaygroup';
            const label = document.createElement('div'); label.className = 'akari-daihon-displaylabel';
            label.textContent = t('transcript.daihon.editor.filterBySpeakerText'); group.append(label);
            for (const speaker of ['', ...speakers]) {
                const choice = this.popButton(speaker ? speakerLabel(speaker, this.speakerDictionary) : t('transcript.daihon.editor.allAction'), () => {
                    this.speakerFilter = speaker || null; this.applyQcFilter(); this.openDisplayPop(anchor);
                });
                choice.classList.toggle('selected', this.speakerFilter === (speaker || null));
                group.append(choice);
            }
            pop.append(group);
        }
    }

    protected fieldRow(prefix: string, input: HTMLInputElement, suffix: string): HTMLDivElement {
        const row = document.createElement('div');
        row.className = 'akari-daihon-fieldrow';
        row.append(document.createTextNode(prefix), input, document.createTextNode(suffix));
        return row;
    }

    protected popButton(label: string, action: () => void, className?: string): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        if (className) button.className = className;
        button.addEventListener('click', event => {
            event.stopPropagation();
            action();
        });
        return button;
    }

    protected async openSpeakerPersonPop(anchor: HTMLElement, speakerId: string): Promise<void> {
        if (!this.editUri) return;
        const project = this.editUri.parent;
        const location = channelPeopleLocation(project.toString());
        let people: ChannelPerson[] = [];
        if (location) {
            try { people = orderChannelPeople(parseChannelPeople(await this.readText(new URI(location.peopleUri)))); }
            catch { /* 人物の登録前は名前だけ付けられる */ }
        }
        const pop = this.openPop(anchor, 250);
        const title = document.createElement('div');
        title.className = 'akari-daihon-pttl'; title.textContent = t('transcript.daihon.editor.ongoingLinkPersonText'); pop.append(title);
        for (const person of people) {
            const button = this.popButton(`${person.hasVoiceSample ? '♪ ' : ''}${person.name}`, () => {
                void this.writeSpeakerPerson(speakerId, { name: person.name,
                    person: `${location!.channel}/${person.id}` });
            });
            pop.append(button);
        }
        const input = document.createElement('input'); input.type = 'text';
        input.placeholder = t('transcript.daihon.editor.nameOnlyAriaLabel'); input.setAttribute('aria-label', t('transcript.daihon.editor.nameOnlyAriaLabel'));
        input.value = speakerLabel(speakerId, this.speakerDictionary) === speakerId
            ? '' : speakerLabel(speakerId, this.speakerDictionary);
        Object.assign(input.style, { padding: '5px 8px', margin: '2px 4px', minWidth: '0',
            background: 'var(--akari-elevated)', color: 'var(--akari-ink)',
            border: '1px solid var(--akari-line)' });
        const save = () => { if (input.value.trim()) void this.writeSpeakerPerson(speakerId, { name: input.value.trim() }); };
        input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.stopPropagation(); save(); } });
        pop.append(input, this.popButton(t('transcript.daihon.editor.nameOnlyAction'), save));
        if (location) {
            pop.append(this.popButton(t('transcript.daihon.editor.removeLinkAction'), () => void this.writeSpeakerPerson(speakerId, undefined)));
            const note = document.createElement('div'); note.className = 'akari-daihon-pttl';
            note.textContent = t('transcript.daihon.editor.voiceMatchingComingSoonNotice');
            pop.append(note);
        }
    }

    protected async writeSpeakerPerson(speakerId: string, value: { name: string; person?: string } | undefined): Promise<void> {
        if (!this.editUri) return;
        const folder = this.editUri.parent.resolve('.akari');
        const dictionary = folder.resolve('dictionary.json');
        try {
            const source = await this.readText(dictionary).catch(() => '');
            const merged = mergeSpeakerDictionary(source, speakerId, value);
            if (!(await this.fileService.exists(folder))) await this.fileService.createFolder(folder);
            await this.fileService.writeFile(dictionary, BinaryBuffer.fromString(merged));
            this.speakerDictionary = parseSpeakerDictionary(merged);
            this.rowsNode.querySelectorAll<HTMLButtonElement>('.akari-daihon-speaker').forEach(chip => {
                if (chip.dataset.speaker === speakerId) chip.textContent = speakerLabel(speakerId, this.speakerDictionary);
            });
            this.closePop();
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected async openHistoryPop(anchor: HTMLElement): Promise<void> {
        const pop = this.openPop(anchor, 360);
        pop.classList.add('akari-daihon-historylist');
        const title = document.createElement('div');
        title.className = 'akari-daihon-pttl';
        title.textContent = t('transcript.daihon.editor.editHistoryNewestFirstText');
        const loading = document.createElement('div');
        loading.className = 'akari-daihon-historyempty';
        loading.textContent = t('transcript.daihon.editor.ongoingLoadingHistoryText');
        pop.append(title, loading);
        const projectRootUri = this.editUri?.parent.toString();
        if (!projectRootUri) {
            loading.textContent = t('transcript.daihon.editor.noProjectOpenText');
            return;
        }
        try {
            const entries = await this.annotationsService.listEditHistory({ projectRootUri });
            if (!pop.isConnected) return;
            loading.remove();
            if (entries.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'akari-daihon-historyempty';
                empty.textContent = t('transcript.daihon.editor.noHistoryYetText');
                pop.appendChild(empty);
            } else {
                for (const entry of entries) pop.appendChild(this.historyRow(entry, projectRootUri, anchor));
            }
            this.positionPop(pop, anchor, 360);
        } catch (error) {
            loading.textContent = t('transcript.daihon.editor.couldNotLoadHistoryWithDetailError', { value1: this.errorMessage(error) });
        }
    }

    protected historyRow(entry: EditHistoryEntry, projectRootUri: string, anchor: HTMLElement): HTMLDivElement {
        const row = document.createElement('div');
        row.className = 'akari-daihon-historyrow';
        row.dataset.historyId = entry.id;
        const meta = document.createElement('div');
        meta.className = 'akari-daihon-historymeta';
        const label = document.createElement('span');
        label.className = 'akari-daihon-historylabel';
        label.textContent = entry.label.startsWith('restore-from-') ? t('transcript.daihon.editor.undoneText') : entry.label;
        const time = document.createElement('time');
        time.className = 'akari-daihon-historytime';
        time.dateTime = entry.at;
        time.textContent = this.historyTime(entry.at);
        meta.append(label, time);
        const chips = document.createElement('div');
        chips.className = 'akari-daihon-historyfiles';
        for (const file of entry.files) {
            const chip = document.createElement('span');
            chip.className = 'akari-daihon-historychip';
            chip.textContent = file;
            chips.appendChild(chip);
        }
        const restore = this.popButton(t('transcript.daihon.editor.restoreRestoreHereAction'), () => {
            restore.disabled = true;
            void this.restoreHistoryEntry(projectRootUri, entry, anchor);
        }, 'akari-daihon-historyrestore');
        row.append(meta, chips, restore);
        return row;
    }

    protected historyTime(value: string): string {
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) return value;
        return formatDate(date, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    }

    protected async restoreHistoryEntry(projectRootUri: string, entry: EditHistoryEntry, anchor: HTMLElement): Promise<void> {
        try {
            await this.annotationsService.restoreEditHistory({ projectRootUri, id: entry.id });
            this.historyService.clear();
            await this.reload();
            this.notify(t('transcript.daihon.editor.restoredUndoHistoryResetWithValueNotice', { value1: entry.label }));
            if (anchor.isConnected) await this.openHistoryPop(anchor);
        } catch (error) {
            this.notifyError(t('transcript.daihon.editor.couldNotRestoreHistoryWithDetailError', { value1: this.errorMessage(error) }));
            if (anchor.isConnected) await this.openHistoryPop(anchor);
        }
    }

    protected openPop(anchor: HTMLElement, width?: number): HTMLDivElement {
        this.closePop();
        this.popOpenedAt = Date.now();
        const pop = document.createElement('div');
        pop.className = 'akari-daihon-pop';
        if (width) pop.style.width = `${width}px`;
        document.body.appendChild(pop);
        this.positionPop(pop, anchor, width);
        // 呼び出し側は openPop の直後に中身を同期で append する。マイクロタスクなら
        // その append 後・描画前に走るので、実寸を測って置き直しても瞬きが出ない
        // （字幕テンプレのピッカーは 13 枚 2 列 = 実測 450px 級で、決め打ちの高さでは
        //  画面外へはみ出して選べなかった — オーナー報告 2026-09-04）。
        queueMicrotask(() => {
            if (pop.isConnected) this.positionPop(pop, anchor, width);
        });
        return pop;
    }

    /**
     * ポップを画面内に収める。下に入り切らなければ上へ出し、それでも足りなければ
     * 広い側へ出して max-height でスクロールさせる（はみ出したまま掴めない状態を作らない）。
     */
    protected positionPop(pop: HTMLDivElement, anchor: HTMLElement, width?: number): void {
        const margin = 8;
        const gap = 4;
        const anchorRect = anchor.getBoundingClientRect();
        pop.style.boxSizing = 'border-box';
        pop.style.maxWidth = `${Math.max(0, window.innerWidth - margin * 2)}px`;
        const popWidth = pop.getBoundingClientRect().width || pop.offsetWidth || width || 190;
        pop.style.left = `${Math.max(margin, Math.min(window.innerWidth - popWidth - margin, anchorRect.left))}px`;
        const spaceBelow = window.innerHeight - anchorRect.bottom - gap - margin;
        const spaceAbove = anchorRect.top - gap - margin;
        // max-height を外した素の高さを測る（前回の測定結果に引きずられないため）。
        pop.style.maxHeight = '';
        const wanted = pop.offsetHeight;
        const openUp = wanted > spaceBelow && spaceAbove > spaceBelow;
        const available = Math.max(120, openUp ? spaceAbove : spaceBelow);
        pop.style.maxHeight = `${available}px`;
        const height = Math.min(wanted, available);
        pop.style.top = `${Math.max(margin, openUp
            ? anchorRect.top - gap - height
            : Math.min(anchorRect.bottom + gap, window.innerHeight - margin - height))}px`;
    }

    protected closePop(): void {
        document.querySelectorAll('.akari-daihon-pop').forEach(node => node.remove());
    }

    protected wordHit(event: PointerEvent): { span: HTMLElement; row: string; index: number } | undefined {
        const span = (event.target as Element | null)?.closest<HTMLElement>('.akari-daihon-word');
        const row = span?.dataset.rowId; const index = Number(span?.dataset.wordIndex);
        return span && row && Number.isInteger(index) ? { span, row, index } : undefined;
    }

    protected handleWordDoubleClickPointerDown(event: PointerEvent): void {
        const previous = this.lastWordPress;
        this.lastWordPress = undefined;
        this.suppressWordDoubleClick = false;
        const press = { time: event.timeStamp, x: event.clientX, y: event.clientY, button: event.button,
            altKey: event.altKey, ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey };
        if (previous && !this.wordDrag?.moved && matchWordDoublePress(previous, press)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            this.wordDrag = undefined;
            this.suppressWordDoubleClick = true;
            this.wordRanges = [];
            this.renderWordSelection();
            this.closePop();
            const row = this.rows.find(item => item.id === previous.row);
            if (row) this.startEdit(row, previous.index);
            return;
        }
    }

    protected handleWordPointerDown(event: PointerEvent): void {
        const hit = this.wordHit(event);
        if (event.button !== 0 || event.detail >= 2 || !hit) return;
        if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
            this.lastWordPress = { time: event.timeStamp, x: event.clientX, y: event.clientY,
                row: hit.row, index: hit.index };
        }
        event.preventDefault();
        event.stopPropagation();
        const add = event.metaKey || event.ctrlKey;
        if (event.shiftKey) this.wordRanges = extendWordRange(this.wordRanges, hit, this.rowOrder());
        else if (add && this.wordRanges.some(range => range.row === hit.row && range.a <= hit.index && hit.index <= range.b)) {
            this.wordRanges = removeWordRange(this.wordRanges, hit, this.rowOrder());
        } else if (add) this.wordRanges = addWordRange(this.wordRanges, { row: hit.row, a: hit.index, b: hit.index }, this.rowOrder());
        else this.wordRanges = [{ row: hit.row, a: hit.index, b: hit.index }];
        this.wordDrag = { row: hit.row, a: hit.index, b: hit.index, moved: false, add: add || event.shiftKey };
        this.setSelection({ selected: [hit.row], anchorId: hit.row });
        this.renderWordSelection();
        this.focusRows();
    }

    protected handleWordPointerMove(event: PointerEvent): void {
        if (!this.wordDrag || !(event.buttons & 1)) return;
        const hit = this.wordHit(event);
        if (!hit || hit.row !== this.wordDrag.row || hit.index === this.wordDrag.b) return;
        this.wordDrag.b = hit.index; this.wordDrag.moved = true;
        this.lastWordPress = undefined;
        const range = { row: hit.row, a: Math.min(this.wordDrag.a, hit.index), b: Math.max(this.wordDrag.a, hit.index) };
        const other = this.wordRanges.filter(current => !(current.row === hit.row
            && current.a <= this.wordDrag!.a && this.wordDrag!.a <= current.b));
        this.wordRanges = this.wordDrag.add ? addWordRange(other, range, this.rowOrder()) : [range];
        this.renderWordSelection();
    }

    protected handleWordDoubleClickMouseEvent(event: MouseEvent): void {
        if (!this.suppressWordDoubleClick) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.type === 'dblclick') this.suppressWordDoubleClick = false;
    }

    protected renderWordSelection(): void {
        this.rowsNode.querySelectorAll('.akari-daihon-word.wordsel').forEach(node => node.classList.remove('wordsel'));
        for (const range of this.wordRanges) for (let index = range.a; index <= range.b; index++) {
            this.elements.get(range.row)?.words[index]?.classList.add('wordsel');
        }
        this.renderActionBar();
        if (this.dockKind === 'row' && this.dockTab === 'emphasis') this.renderDock();
    }

    protected focusRows(): void {
        if (this.selection?.selected.length || this.wordRanges?.length) this.rowsNode?.focus?.({ preventScroll: true });
    }

    protected handleSelectedTyping(event: KeyboardEvent): void {
        const compositionStart = isDaihonCompositionStart(event.key, event.keyCode);
        if ((!compositionStart && !isPrintableDaihonKey(event.key, event.isComposing,
            event.altKey, event.ctrlKey, event.metaKey))
            || this.editing || (!this.wordRanges.length && !this.selection.selected.length)) return;
        const target = event.target;
        if (!(target instanceof Element) || !this.node.contains(target)
            || target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), .akari-daihon-source-heading, .akari-daihon-source-toggle, .akari-daihon-source-all')) return;
        const range = this.wordRanges[0];
        const row = this.rows.find(item => item.id === (range?.row ?? this.selection.selected[0]));
        if (!row) return;
        if (!compositionStart) event.preventDefault();
        event.stopPropagation();
        this.startEdit(row);
        const input = this.editing?.input;
        if (!input) return;
        const edit = selectedDaihonEdit(row.text, row.words,
            this.wordRanges.length === 1 ? range : undefined,
            compositionStart ? undefined : event.key);
        input.value = edit.value;
        input.setSelectionRange(edit.start, edit.end);
        if (this.editing?.input === input && this.editing.lifecycle?.isEditing) {
            seedDaihonCaptionEdit(this.editing.session!, edit.value, compositionStart);
        }
        this.emitWordSelection();
    }

    protected emitWordSelection(): void {
        const editUri = this.editUri?.normalizePath?.().toString() ?? this.editUri?.toString();
        if (!editUri || typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
        const sourceRows = Array.isArray(this.captionsRoot)
            ? this.captionsRoot : (this.captionsRoot as { captions?: unknown[] } | undefined)?.captions;
        const captions = Array.isArray(sourceRows) ? sourceRows as Array<{ id?: string; text: string;
            display_text?: string; words?: Array<{ text: string }> }> : [];
        const byId = new Map(captions.map(caption => [caption.id, caption]));
        const reasons = { words: '', display: '', empty: '' };
        const ranges = this.wordRanges.flatMap(selection => {
            const caption = byId.get(selection.row);
            const units = this.wordUnitsByRowId.get(selection.row);
            if (!caption || !units) return [];
            const result = wordSelectionToCaptionRange(caption, units, selection, reasons);
            return 'range' in result ? [{ captionId: selection.row, ...result.range }] : [];
        });
        const payload = { editUri, ranges };
        const serialized = JSON.stringify(payload);
        if (serialized === this.lastWordSelectionPayload) return;
        this.lastWordSelectionPayload = serialized;
        window.dispatchEvent(new CustomEvent(DAIHON_WORD_SELECTION_CHANGED_EVENT, { detail: payload }));
    }

    protected selectionRows(): Array<{ id: string; words: readonly { text: string; start: number; end: number }[] }> {
        return this.rows.flatMap(row => row.words ? [{ id: row.id, words: row.words }] : []);
    }

    protected openWordBar(): void {
        if (!this.wordRanges.length) return;
        const first = this.wordRanges[0];
        this.setSelection({ selected: [first.row], anchorId: first.row });
        this.candidateBar = undefined;
        this.renderActionBar();
    }

    protected wordPresetCards(): Array<{ id: string; name: string; style: Record<string, unknown> }> {
        const fixed = ['neon', 'glitch', 'title-impact', 'emphasis-red', 'news-yellow-label'];
        const all = orderPresetsForPicker(TEXTSTYLE_CATALOG);
        const ids = [...fixed, ...all.filter(preset => preset.category !== 'subtitle' && !fixed.includes(preset.id)).map(preset => preset.id).slice(0, 1)];
        return ids.flatMap(id => { const preset = TEXTSTYLE_CATALOG[id]; return preset ? [{ id, name: localizedPresetText(preset, 'name', getLanguage()) ?? preset.name, style: preset.style }] : []; });
    }

    protected selectedRangeSpans(): Array<{ row: DaihonRow; src?: string; t_start: number; t_end: number; word: string }> {
        return this.wordRanges.flatMap(range => {
            const row = this.rows.find(candidate => candidate.id === range.row);
            const selected = row?.words?.slice(range.a, range.b + 1);
            const src = row ? this.sourceIdForRow(row) : undefined;
            return row && selected?.length ? [{ row, ...(src ? { src } : {}), t_start: selected[0].start,
                t_end: selected[selected.length - 1].end, word: selected.map(value => value.text).join('') }] : [];
        });
    }

    protected async seekSelectedFirst(): Promise<void> {
        const first = wordsOf(this.selectionRows(), this.wordRanges)[0];
        const row = first && this.rows.find(candidate => candidate.id === first.row);
        if (first && row) await this.seek(row.timeDomain === 'output' ? first.start : sourceToOutput(this.segments, first.start));
    }

    protected async withHistory(label: string, operation: () => Promise<void>, refreshTimeline = false,
        recordOnFailure = false): Promise<void> {
        if (!this.editUri || !this.captionsUri || !this.rootUri) return;
        const [editBefore, captionsBefore] = await Promise.all([this.readText(this.editUri), this.readText(this.captionsUri)]);
        const motionBefore = refreshTimeline ? await this.readCutMotionSnapshots(editBefore) : new Map<string, string>();
        let failed = false;
        let failure: unknown;
        try { await operation(); } catch (error) {
            if (!recordOnFailure) throw error;
            failed = true;
            failure = error;
        }
        const [editAfter, captionsAfter] = await Promise.all([this.readText(this.editUri), this.readText(this.captionsUri)]);
        if (editBefore !== editAfter || captionsBefore !== captionsAfter) {
            const motionAfter = refreshTimeline ? await this.readCutMotionSnapshots(editAfter) : new Map<string, string>();
            const write = async (editSource: string, captionsSource: string,
                motion: ReadonlyMap<string, string>, expectedEdit: string, expectedCaptions: string): Promise<void> => {
                for (const [path, source] of motion) {
                    const uri = this.editUri!.parent.resolve(path);
                    await this.fileService.createFolder(uri.parent);
                    await this.fileService.writeFile(uri, BinaryBuffer.fromString(source));
                }
                const request = { editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    captionsUri: this.captionsUri!.toString(), editSource, captionsSource,
                    editBaseSource: expectedEdit, captionsBaseSource: expectedCaptions };
                const result = await this.annotationsService.writeEditSnapshot(request);
                if (result?.conflict) throw new Error(result.message);
                if (refreshTimeline) this.refreshCutTimeline();
                await this.reload();
            };
            const history = daihonHistoryService();
            history?.push({ label, undo: () => write(editBefore, captionsBefore, motionBefore, editAfter, captionsAfter),
                redo: () => write(editAfter, captionsAfter, motionAfter, editBefore, captionsBefore) });
            if (history) this.pendingUndoAt = Date.now();
        }
        if (failed) throw failure;
    }

    protected async readCutMotionSnapshots(editSource: string): Promise<Map<string, string>> {
        const snapshots = new Map<string, string>();
        if (!this.editUri) return snapshots;
        const edit = JSON.parse(editSource) as { tracks?: unknown };
        await Promise.all(cutMotionReferencePaths(edit).map(async path => {
            try { snapshots.set(path, await this.readText(this.editUri!.parent.resolve(path))); }
            catch { /* A missing bag is rejected if a cut tries to use it. */ }
        }));
        return snapshots;
    }

    protected async runCaptionCommand(label: string, command: (context: {
        captions: string; edit: string; request: { expectedHashes: { captions: string; edit: string };
            projectRootUri: string; captionsUri: string; editUri: string }
    }) => Promise<CaptionCommandResult | undefined>): Promise<CaptionCommandResult | undefined> {
        if (!this.captionsUri || !this.editUri || !this.rootUri) return undefined;
        const [captions, edit] = await Promise.all([this.readText(this.captionsUri), this.readText(this.editUri)]);
        const destination = { projectRootUri: this.rootUri.toString(), captionsUri: this.captionsUri.toString(),
            editUri: this.editUri.toString() };
        const result = await command({ captions, edit, request: { ...destination,
            expectedHashes: { captions: projectFileContentHash(captions), edit: projectFileContentHash(edit) } } });
        if (!result) return undefined;
        await settleCaptionCommand(result, { reload: async () => { await this.reload(); }, notify: message => this.notifyError(message),
            conflictNotice: t('transcript.daihon.editor.reloadAfterConflictNotice'), record: saved => {
                const history = daihonHistoryService();
                history?.push(captionCommandHistory({ ...saved,
                    roles: { captions: this.captionsUri.path.base, edit: this.editUri.path.base } }, label, destination,
                request => this.annotationsService.writeEditSnapshot(request), async () => { await this.reload(); }));
                if (history) this.pendingUndoAt = Date.now();
            } });
        return result;
    }

    protected async applyWordPreset(presetId: string): Promise<void> {
        const preset = TEXTSTYLE_CATALOG[presetId];
        if (!preset || !this.wordRanges.length) return;
        try {
            let selectedText = '';
            const result = await this.runCaptionCommand(t('transcript.daihon.editor.changeSelectedWordsLookLabel'), async context => {
                const selected = this.captionTargetsForWords(context.captions);
                if ('reason' in selected) throw new Error(selected.reason);
                selectedText = selected.text;
                const look = { ...preset.style };
                delete look.animation;
                return this.annotationsService.applyCaptionStyle({ ...context.request, input: {
                    targets: selected.targets, parts: { look }, source: { kind: 'builtin', id: presetId }
                } });
            });
            if (result?.ok) {
                const message = result.written.length
                    ? t('transcript.daihon.editor.rangesWithValuesNotice', { value1: selectedText,
                        value2: localizedPresetText(preset, 'name', getLanguage()) ?? preset.name, value3: this.wordRanges.length })
                    : t('transcript.daihon.editor.noChangesChangedNotice');
                const notices = captionNoticeTexts(result.notice_codes ?? [], (key, values) => t(key, values),
                    code => console.warn('[akari-daihon] unrecognized caption notice', code.code));
                this.notify([message, ...notices].join(' '));
            }
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected async clearWordPreset(): Promise<void> {
        try {
            const result = await this.runCaptionCommand(t('transcript.daihon.editor.restoreSelectedWordsLookLabel'), async context => {
                const selected = this.captionTargetsForWords(context.captions);
                if ('reason' in selected) throw new Error(selected.reason);
                const root = selected.root;
                const rows = Array.isArray(root) ? root : root.captions;
                const byId = new Map(rows.map(row => [row.id, row]));
                const hasLook = selected.targets.some(target => {
                    const row = byId.get(target.caption_id);
                    return row && (row.runs?.some(run => run.from < target.range.to && run.to > target.range.from)
                        || (!Array.isArray(root) && root.emphasis_words?.some(emphasis =>
                            captionEmphasisOverlapsRange(row, target.range, emphasis))));
                });
                if (!hasLook) return undefined;
                const targets = selected.targets.map(target => {
                    const row = byId.get(target.caption_id)!;
                    return { ...target, range: expandCaptionRangeToAdjacentWhitespace(
                        row.display_text ?? row.text, target.range) };
                });
                return this.annotationsService.clearCaptionStyle({ ...context.request,
                    input: { targets, mode: 'range' } });
            });
            if (!result) this.notify(t('transcript.daihon.editor.noSelectedWordStyleNotice'));
            else if (result.ok) this.notify(result.written.length
                ? t('transcript.daihon.editor.selectedWordsRestoredNotice')
                : t('transcript.daihon.editor.noSelectedWordStyleNotice'));
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected captionTargetsForWords(source: string): { targets: Array<{ caption_id: string;
        range: { from: number; to: number } }>; text: string;
        root: SelectedCaptionRoot } | { reason: string } {
        const root = JSON.parse(source) as SelectedCaptionRoot;
        const rows = Array.isArray(root) ? root : root && typeof root === 'object'
            && Array.isArray((root as { captions?: unknown }).captions) ? (root as { captions: unknown[] }).captions : [];
        const byId = new Map(rows.flatMap(value => value && typeof value === 'object'
            && typeof (value as { id?: unknown }).id === 'string'
            ? [[(value as { id: string }).id, value as { id: string; text: string; display_text?: string;
                start: number; end: number;
                words?: Array<{ text: string; start: number; end: number }> }] as const] : []));
        const previousById = new Map(this.sourceCaptions.map(caption => [caption.id, caption]));
        const targets: Array<{ caption_id: string; range: { from: number; to: number } }> = [];
        const labels: string[] = [];
        const reasons = { words: t('transcript.daihon.editor.wordMappingChangedNotice'),
            display: t('transcript.daihon.editor.wordDisplayUnmappedNotice'),
            empty: t('transcript.daihon.editor.wordSelectionEmptyNotice') };
        for (const selection of this.wordRanges) {
            const caption = byId.get(selection.row);
            const previous = previousById.get(selection.row);
            if (!caption || !previous || previous.text !== caption.text || previous.displayText !== caption.display_text)
                return { reason: reasons.words };
            // Match the units shown by toDaihonCaption, including rows without stored words.
            const selectable = selectableCaptionWords(caption.text, caption.start, caption.end, caption.words);
            const units = this.wordUnit === 'token'
                ? selectable.map((word, index) => ({ ...word, tokenFrom: index, tokenTo: index }))
                : groupTokensIntoWords(caption.text, selectable);
            const oldUnits = this.wordUnitsByRowId?.get(selection.row);
            if (oldUnits && oldUnits.slice(selection.a, selection.b + 1).map(unit => unit.text).join('')
                !== units.slice(selection.a, selection.b + 1).map(unit => unit.text).join('')) return { reason: reasons.words };
            const mapped = wordSelectionToCaptionRange({ ...caption, words: selectable }, units, selection, reasons);
            if ('reason' in mapped) return mapped;
            targets.push({ caption_id: selection.row, range: mapped.range });
            labels.push(mapped.text);
        }
        return targets.length ? { targets, text: labels.join(t('transcript.shared.list.separator')), root }
            : { reason: reasons.empty };
    }

    protected openCutRangeEditorForSelection(): void {
        const spans = this.selectedRangeSpans();
        const span = spans[0];
        if (!span) return;
        const reason = this.audioOnlyCutReason(span.row);
        if (reason) { this.notify(reason); return; }
        if (spans.length > 1) this.notify(t('transcript.daihon.editor.rangeEditorOpensOneLocationTimeOpeningFirstRangeNotice'));
        this.closePop();
        this.openCutRangeEditor(span.row, {
            kind: 'word', from: span.t_start, to: span.t_end, label: span.word
        });
    }

    protected textWithoutRanges(row: DaihonRow): string {
        const indexes = new Set(this.wordRanges.filter(range => range.row === row.id)
            .flatMap(range => Array.from({ length: range.b - range.a + 1 }, (_value, offset) => range.a + offset)));
        if (!row.words) return row.text;
        const removals: Array<{ start: number; end: number }> = [];
        let cursor = 0;
        row.words.forEach((word, index) => {
            const at = row.text.indexOf(word.text, cursor);
            if (at < 0) return;
            if (indexes.has(index)) removals.push({ start: at, end: at + word.text.length });
            cursor = at + word.text.length;
        });
        return removals.sort((left, right) => right.start - left.start)
            .reduce((text, removal) => text.slice(0, removal.start) + text.slice(removal.end), row.text);
    }

    protected async removeSelectedCaptionWords(): Promise<void> {
        if (!this.captionsUri || !this.rootUri) return;
        await this.withHistory(t('transcript.daihon.editor.deleteSelectedWordsFromCaptionsLabel'), async () => {
            for (const row of this.rows.filter(candidate => this.wordRanges.some(range => range.row === candidate.id))) {
                await this.setCaptionFieldsWithNotice({ captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                    captionId: row.id, text: this.textWithoutRanges(row) });
            }
        });
        this.notify(t('transcript.daihon.editor.removedSelectedWordsOnlyFromCaptionsNotice'));
    }

    protected async toggleWordBreak(row: DaihonRow, index: number): Promise<void> {
        if (!this.editUri || !this.captionsUri || !this.rootUri || !row.words) return;
        const at = row.words.slice(0, index).reduce((sum, word) => sum + word.text.length, 0);
        await this.toggleDisplayBoundary(row, at);
    }

    protected rowDisplayFragments(row: DaihonRow): string[] | undefined {
        const offsets = row.fragmentBreakCharacterOffsets.length
            ? row.fragmentBreakCharacterOffsets
            : row.fragmentBreakWordIndices.map(index => row.words?.slice(0, index)
                .reduce((sum, word) => sum + word.text.length, 0) ?? 0);
        if (!offsets.length) return undefined;
        let cursor = 0;
        return [...offsets, row.text.length].map(end => {
            const fragment = row.text.slice(cursor, end);
            cursor = end;
            return fragment;
        });
    }

    protected async toggleDisplayBoundary(
        row: DaihonRow,
        characterOffset: number,
        freezeCurrent = false
    ): Promise<void> {
        if (!this.editUri || !this.captionsUri || !this.rootUri) return;
        let fragments: string[] | undefined;
        await this.withHistory(t('transcript.daihon.editor.changeDisplayLineBreakLabel'), async () => {
            const source = await this.readText(this.captionsUri!);
            const manual = this.captionExtraById.get(row.id)?.displayFragments;
            const baseline = manual ?? (freezeCurrent ? this.rowDisplayFragments(row) : undefined);
            fragments = freezeCurrent && baseline
                ? freezeAndRemoveCaptionBoundary(baseline, row.text, characterOffset)
                : toggleFragmentBoundaryAtOffset(baseline, row.text, characterOffset);
            const captionsSource = setCaptionDisplayFragmentsInSource(source, row.id, fragments);
            await writeCaptionSnapshot(this.annotationsService, { editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(),
                captionsUri: this.captionsUri!.toString(), captionsSource, captionsBaseSource: source });
        });
        const extras = this.captionExtraById.get(row.id) ?? {};
        if (fragments?.length) {
            extras.displayFragments = fragments;
            extras.hasDisplayFragments = true;
        } else {
            delete extras.displayFragments;
            delete extras.hasDisplayFragments;
        }
        this.captionExtraById.set(row.id, extras);
        const sourceCaption = this.sourceCaptions.find(caption => caption.id === row.id);
        if (sourceCaption) {
            const [nextRow] = buildDaihonRows([
                this.toDaihonCaption(sourceCaption, extras, daihonDisplayPolicyForWrite(this.captionsRoot, this.displayKnobs))
            ], this.segments);
            const rowIndex = this.rows.findIndex(candidate => candidate.id === row.id);
            if (rowIndex >= 0) this.rows[rowIndex] = nextRow;
            this.replaceRenderedRow(nextRow);
        }
        this.notify(t('transcript.daihon.editor.displayBreakChangedNotice'));
    }

    protected async insertPause(row: DaihonRow, wordIndex: number): Promise<void> {
        if (!this.editUri || !this.rootUri || !row.words?.[wordIndex]) return;
        const source = await this.readText(this.editUri);
        const doc = JSON.parse(source) as any;
        if (doc.version !== 2) { this.notifyError(t('transcript.daihon.editor.pausesCannotAddedEditFileError')); return; }
        const sourceT = row.words[wordIndex].start;
        const track = doc.tracks?.find((candidate: any) => candidate.lane === 'visual'
            && candidate.items?.some((item: any) => item.source?.kind === 'media' && item.source.in <= sourceT && sourceT < item.source.out));
        const item = track?.items?.find((candidate: any) => candidate.source?.kind === 'media'
            && candidate.source.in <= sourceT && sourceT < candidate.source.out);
        if (!item) { this.notifyError(t('transcript.daihon.editor.pausesCannotAddedEditFileError')); return; }
        await this.withHistory(t('transcript.daihon.editor.add0point5SecPauseLabel'), async () => {
            const fps = doc.output?.fps ?? 30; const speed = item.speed ?? 1;
            const playback = (item.source.out - item.source.in) / speed;
            const atSec = Math.max(0, Math.min(playback, (sourceT - item.source.in) / speed));
            const next = updateItemDurationAndShiftFollowing(doc, { itemId: item.id, patch: {
                duration: Math.round((playback + 0.5) * fps), source: { freeze: { at_sec: atSec, duration_sec: 0.5 } }
            } });
            await this.annotationsService.writeEditSnapshot({ editUri: this.editUri!.toString(), projectRootUri: this.rootUri!.toString(), editSource: stringifyEditV2(next) });
        });
        this.notify(t('transcript.daihon.editor.added0point5SecPauseBeforeWithValueNotice', { value1: row.words[wordIndex].text }));
    }

    protected openWordMenu(event: MouseEvent, row: DaihonRow, index: number): void {
        if (!this.wordRanges.some(range => range.row === row.id && range.a <= index && index <= range.b)) {
            this.wordRanges = [{ row: row.id, a: index, b: index }]; this.renderWordSelection();
        }
        this.closePop();
        const summary = wordRangeSummary(this.selectionRows(), this.wordRanges);
        const selectedRange = this.wordRanges.find(range => range.row === row.id && range.a <= index && index <= range.b);
        const afterWordIndex = selectedRange ? Math.max(selectedRange.a, selectedRange.b) : index;
        const previousRow = this.rows[this.rows.findIndex(candidate => candidate.id === row.id) - 1];
        const nextRow = this.rows[this.rows.findIndex(candidate => candidate.id === row.id) + 1];
        const groups = wordContextMenuGroups({ rangeCount: summary.rangeCount, wordCount: summary.wordCount,
            text: summary.text, nextWordText: row.words?.[Math.min(index + 1, row.words.length - 1)]?.text ?? '',
            splitAvailable: canSplitRow(row) && new Set(this.wordRanges.map(range => range.row)).size === 1,
            mergeAvailable: !!previousRow && canMergeRows(this.rows, [previousRow.id, row.id]).ok,
            mergeNextAvailable: !!nextRow && canMergeRows(this.rows, [row.id, nextRow.id]).ok,
            wordInsertAvailable: this.wordInsertAvailable(row, afterWordIndex), itemCaptionsAvailable: false,
            cutDisabledReason: this.audioOnlyCutReason(row) });
        openWordContextMenu({ x: event.clientX, y: event.clientY, groups,
            onAction: action => {
                if (action.kind !== 'insert-word') this.closePop();
                void this.handleWordAction(action, row, action.kind === 'insert-word' ? afterWordIndex : index);
            } });
    }

    protected async handleWordAction(action: WordMenuAction, row: DaihonRow, index: number): Promise<void> {
        try {
            switch (action.kind) {
                case 'play': await this.seekSelectedFirst(); break;
                case 'edit': this.startEdit(row); break;
                case 'cut-video': this.openCutRangeEditorForSelection(); break;
                case 'caption-only': await this.removeSelectedCaptionWords(); break;
                case 'pause': await this.insertPause(row, index); break;
                case 'break': await this.toggleWordBreak(row, Math.max(1, index)); break;
                case 'mark': await this.markWords(action.color); break;
                case 'split': index === 0 ? this.notifyError(t('transcript.daihon.editor.cannotSplitStartLineError')) : await this.splitRow(row, index); break;
                case 'merge-prev': {
                    const rowIndex = this.rows.findIndex(candidate => candidate.id === row.id);
                    const previous = this.rows[rowIndex - 1];
                    if (!previous || !this.captionsUri || !this.rootUri) break;
                    const result = canMergeRows(this.rows, [previous.id, row.id]);
                    if (!result.ok) { this.notifyError('reason' in result ? result.reason : t('transcript.daihon.editor.cannotMergePreviousLineError')); break; }
                    await this.withHistory(t('transcript.daihon.editor.mergeCaptionsLabel'), async () => this.annotationsService.mergeCaptions({
                        captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(), captionIds: result.orderedIds
                    }).then(() => undefined));
                    await this.reload();
                    this.notify(t('transcript.daihon.editor.mergedTwoLinesNotice'));
                    break;
                }
                case 'merge-next': {
                    const rowIndex = this.rows.findIndex(candidate => candidate.id === row.id);
                    const next = this.rows[rowIndex + 1];
                    if (!next || !this.captionsUri || !this.rootUri) break;
                    const result = canMergeRows(this.rows, [row.id, next.id]);
                    if (!result.ok) { this.notifyError('reason' in result ? result.reason : t('transcript.daihon.editor.nextLineMergeUnavailableError')); break; }
                    await this.withHistory(t('transcript.daihon.editor.mergeCaptionsLabel'), async () => this.annotationsService.mergeCaptions({
                        captionsUri: this.captionsUri!.toString(), projectRootUri: this.rootUri!.toString(),
                        captionIds: [row.id, next.id]
                    }).then(() => undefined));
                    await this.reload();
                    this.notify(t('transcript.daihon.editor.mergedTwoLinesNotice'));
                    break;
                }
                case 'insert-word': this.openWordInsertInput(row, index); break;
            }
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected runWordOperation(operation: () => Promise<void>): void {
        void operation().catch(error => this.notifyError(this.errorMessage(error)));
    }

    protected async markWords(color: string): Promise<void> {
        if (!this.rootUri) return;
        const spans = this.selectedRangeSpans(); const first = spans[0]; const last = spans[spans.length - 1];
        if (!first || !last) return;
        try {
            await this.annotationsService.createAnnotation({ reviewUri: this.rootUri.resolve('review.json').toString(),
                projectRootUri: this.rootUri.toString(), src: null, sourceT: first.t_start,
                sourceRange: [first.t_start, last.t_end], timelineT: null, target: null, targetKind: 'range',
                intent: 'mark', text: t('transcript.daihon.editor.markWithValuesLabel', { value1: color, value2: spans.map(span => span.word).join(t('transcript.shared.list.separator')) }) });
            this.notify(t('transcript.daihon.editor.addedMarkAnnotationsTabNotice'));
        } catch (error) { this.notifyError(this.errorMessage(error)); }
    }

    protected openWordGapMenu(anchor: HTMLElement, row: DaihonRow, index: number): void {
        const pop = this.openPop(anchor);
        const has = !!row.words && fragmentBoundaries(row.words, this.captionExtraById.get(row.id)?.displayFragments).includes(index);
        const insert = this.wordInsertButton(t('transcript.daihon.editor.addWordLabel'), row.id, index - 1, pop);
        pop.append(
            this.popButton(has ? t('transcript.daihon.editor.removeLineBreakHereAction') : t('transcript.daihon.editor.breakHereDisplayOnlyAction'), () => this.runWordOperation(() => this.toggleWordBreak(row, index))),
            insert,
            this.popButton(t('transcript.daihon.editor.addPauseAction'), () => this.runWordOperation(() => this.insertPause(row, index)))
        );
    }

    protected wordInsertAvailable(row: DaihonRow, afterWordIndex: number): boolean {
        const previous = row.words?.[afterWordIndex];
        if (!previous) return false;
        const nextStart = row.words?.[afterWordIndex + 1]?.start ?? row.end;
        return nextStart - previous.end >= MIN_WORD_INSERT_GAP_SEC;
    }

    protected wordInsertButton(label: string, rowId: string, afterWordIndex: number, pop: HTMLElement): HTMLButtonElement {
        const row = this.rows.find(candidate => candidate.id === rowId);
        const button = this.popButton(label, () => row && this.openWordInsertInput(row, afterWordIndex, pop));
        button.disabled = !row || !this.wordInsertAvailable(row, afterWordIndex);
        button.title = button.disabled ? t('transcript.daihon.editor.noGapLeast0point1SecAvailableInsertWordTooltip') : t('transcript.daihon.editor.insertWordAfterSelectionTooltip');
        return button;
    }

    protected openWordInsertInput(row: DaihonRow, afterWordIndex: number, existingPop?: HTMLElement): void {
        const pop = existingPop ?? document.querySelector<HTMLElement>('.akari-daihon-pop');
        if (!pop || !this.wordInsertAvailable(row, afterWordIndex)) {
            this.notifyError(t('transcript.daihon.editor.noGapLeast0point1SecAvailableInsertWordError'));
            return;
        }
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = t('transcript.daihon.editor.wordInsertPlaceholder');
        input.setAttribute('aria-label', t('transcript.daihon.editor.wordInsertAriaLabel'));
        pop.replaceChildren(input);
        let cancelled = false;
        const commit = async (): Promise<void> => {
            if (cancelled || input.disabled) return;
            const inserted = input.value.normalize('NFC').trim();
            const result = insertWordIntoText(row, afterWordIndex, inserted);
            if ('error' in result) { this.notifyError(result.error); return; }
            if (!this.captionsUri || !this.rootUri) return;
            input.disabled = true;
            try {
                await this.withHistory(t('transcript.daihon.editor.insertWordLabel'), async () => {
                    await this.setCaptionFieldsWithNotice({ captionsUri: this.captionsUri!.toString(),
                        projectRootUri: this.rootUri!.toString(), captionId: row.id, text: result.text });
                });
                this.closePop();
                this.wordRanges = [];
                this.renderWordSelection();
                await this.reload();
                this.notify(t('transcript.daihon.editor.insertedWithValueNotice', { value1: inserted }));
            } catch (error) { input.disabled = false; this.notifyError(this.errorMessage(error)); }
        };
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); void commit(); }
            else if (event.key === 'Escape') { event.preventDefault(); cancelled = true; this.closePop(); }
        });
        input.focus();
    }

    protected notifyUnrestorableRow(): void {
        this.notify(t('transcript.daihon.editor.outputHiddenLineRestoreUnavailableNotice'));
    }

    protected handleRowClick(event: MouseEvent, id: string): void {
        if ((event.target as Element | null)?.closest(INTERACTIVE_SELECTOR)) return;
        if (this.suppressRowClick) {
            this.suppressRowClick = false;
            return;
        }
        const row = this.rows.find(item => item.id === id);
        if (row?.outStart === null && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
            const cutSpan = this.cutSpanFor(id, 'row');
            if (cutSpan) this.openCutSpanPop(event.target as HTMLElement, row, cutSpan);
            else this.notifyUnrestorableRow();
            return;
        }
        this.candidateBar = undefined;
        const action = planRowClick({
            shift: event.shiftKey,
            meta: event.metaKey || event.ctrlKey
        });
        if (this.wordRanges.length) {
            this.wordRanges = [];
            this.renderWordSelection();
        }
        if (action.kind === 'seek') {
            void this.seek(row?.outStart ?? null);
            this.setSelection({ selected: [id], anchorId: id });
            this.renderActionBar();
            return;
        }
        this.setSelection(applySelectionClick(this.selection, this.rowOrder(), id, action.modifiers));
        this.renderActionBar();
    }

    protected handleRowPointerDown(event: PointerEvent, id: string): void {
        if (event.button !== 0 || (event.target as Element | null)?.closest(INTERACTIVE_SELECTOR)) return;
        this.rowDrag = { anchorId: id, targetId: id, moved: false };
        this.rowsNode.focus({ preventScroll: true });
    }

    protected handleRowButtonMouseDown(event: MouseEvent): void {
        if (event.button !== 0 || !(event.target instanceof Element)
            || !event.target.closest(ROW_BUTTON_FOCUS_SELECTOR)) return;
        event.preventDefault();
        this.rowsNode.focus({ preventScroll: true });
    }

    protected handleRowPointerOver(event: PointerEvent): void {
        if (!this.rowDrag || !(event.buttons & 1)) return;
        const row = (event.target as Element | null)?.closest<HTMLElement>('.akari-daihon-row');
        const id = row?.dataset.captionId;
        if (!id || !this.rowsNode.contains(row) || id === this.rowDrag.targetId) return;
        this.rowDrag.targetId = id;
        this.rowDrag.moved = true;
        this.setSelection(applyDragRange(
            this.selection, this.rowOrder(), this.rowDrag.anchorId, id
        ));
    }

    protected rowOrder(): string[] {
        return this.rows.filter(row => {
            const root = this.elements?.get(row.id)?.root;
            return !root || !root.classList.contains('qc-hidden')
                && !root.classList.contains('speaker-hidden') && !root.classList.contains('source-hidden');
        }).map(row => row.id);
    }

    protected handleRowShortcut(action: 'selectAll' | 'clear'): void {
        if (action === 'selectAll') {
            this.setSelection(selectAll(this.rowOrder()));
            this.renderActionBar();
        }
        else if (action === 'clear') {
            this.wordRanges = [];
            this.candidateBar = undefined;
            this.renderWordSelection();
            this.setSelection(clearSelection());
            this.renderActionBar();
            if (this.dockKind && this.placedEditor.classList.contains('open')) this.closeDock();
        }
    }

    protected applyRowSelectionClasses(): void {
        const ids = new Set(selectedRowIds(this.rowOrder(), this.selection, this.altAll));
        for (const [id, elements] of this.elements) {
            elements.root.classList.toggle('selected', ids.has(id));
        }
        this.rowsNode.classList.toggle('akari-daihon-altall', this.altAll);
    }

    protected setAltAll(on: boolean): void {
        if (this.altAll === on) return;
        this.altAll = on;
        this.applyRowSelectionClasses();
    }

    protected setSelection(next: DaihonSelection, sync = true): void {
        if (next.selected.length && this.placedSelection) {
            this.placedSelection = undefined;
            this.renderPlacedText();
        }
        const previous = this.selection;
        const plan = planSelectionUpdate(previous, next);
        const changed = previous.anchorId !== next.anchorId || plan.add.length > 0 || plan.remove.length > 0;
        if (!changed) return;
        this.revealSourceGroupForRow(next.anchorId ?? next.selected[0]);
        if (this.selectionRevealFrame) cancelAnimationFrame(this.selectionRevealFrame);
        this.selectionRevealFrame = 0;
        this.selectionRevealInterrupted = false;
        const localSingleTarget = next.selected.length === 1 && next.anchorId === next.selected[0]
            ? next.selected[0] : undefined;
        this.selectionRevealTargetId = localSingleTarget;
        this.selection = next;
        if (next.selected.length && this.candidateBar) this.candidateBar = undefined;
        if (!this.altAll) {
            for (const id of plan.add) this.elements.get(id)?.root.classList.add('selected');
            for (const id of plan.remove) this.elements.get(id)?.root.classList.remove('selected');
        }
        if (this.dockKind === 'row') {
            if (next.selected.length === 0) this.closeDock();
            else this.renderDock();
        }
        this.renderActionBar();
        if (localSingleTarget) this.scheduleSelectionReveal(localSingleTarget);
        if (!sync) return;
        const payload = selectionSyncPayload(this.editUri?.normalizePath().toString() ?? '', next);
        window.dispatchEvent(new CustomEvent(DAIHON_SELECTION_CHANGED_EVENT, { detail: payload }));
        void this.commands.executeCommand(TIMELINE_SELECT_CAPTIONS_COMMAND_ID,
            { ...payload, primaryCaptionId: next.anchorId ?? next.selected[0] ?? null,
                origin: 'daihon' }).catch(() => undefined);
    }

    protected updateQcSummary(): void {
        const summary = summarizeQc(this.rows, this.captionOverflowUnitsById);
        const hasIssues = summary.issueCount > 0;
        this.qcButton.className = `akari-daihon-qc ${hasIssues ? 'warn' : 'ok'}`;
        this.qcButton.textContent = hasIssues ? `QC ⚠ ${summary.issueCount}` : 'QC ✓';
        this.qcButton.setAttribute('aria-pressed', String(this.qcFilter));
    }

    protected applyQcFilter(): void {
        this.qcButton.setAttribute('aria-pressed', String(this.qcFilter));
        let visible = 0;
        const activeSources = this.rowSourceIdsForDisplay();
        const visibleSources = visibleSourceIds(activeSources, this.hiddenSourceIds ?? []);
        const sourceVisibleByRowId = new Map<string, boolean>();
        for (const row of this.rows) {
            const showQc = !this.qcFilter
                || rowIssues(row, this.captionOverflowUnitsById.get(row.id)).length > 0;
            const showSpeaker = this.speakerFilter === null || row.speaker === this.speakerFilter;
            const sourceId = this.displaySourceIdForRow(row);
            const showSource = sourceRowVisible(activeSources, visibleSources, sourceId);
            sourceVisibleByRowId.set(row.id, showSource);
            const root = this.elements.get(row.id)?.root;
            root?.classList.toggle('qc-hidden', !showQc);
            root?.classList.toggle('speaker-hidden', !showSpeaker);
            root?.classList.toggle('source-hidden', !showSource);
            if (showQc && showSpeaker && showSource) visible++;
        }
        this.rowsNode?.querySelectorAll<HTMLElement>('.akari-daihon-gapzone').forEach(zone => {
            zone.classList.toggle('source-hidden', sourceVisibleByRowId.get(zone.dataset.prevRowId ?? '') === false
                || sourceVisibleByRowId.get(zone.dataset.nextRowId ?? '') === false);
        });
        for (const group of this.sourceGroups) {
            const heading = this.rowsNode.querySelector<HTMLElement>(`.akari-daihon-source-heading[data-first-row-id="${CSS.escape(group.firstRowId)}"]`);
            heading?.classList.toggle('filter-hidden', !group.rowIds.some(id => {
                const root = this.elements.get(id)?.root;
                return root && !root.classList.contains('qc-hidden')
                    && !root.classList.contains('speaker-hidden') && !root.classList.contains('source-hidden');
            }));
        }
        const filtered = this.qcFilter || this.speakerFilter !== null || visibleSources.length < activeSources.length;
        this.sourceBand.title = this.speakerFilter !== null
            ? t('transcript.daihon.editor.speakerLinesWithValuesLabel', { value1: speakerLabel(this.speakerFilter, this.speakerDictionary), value2: visible, n: visible })
            : filtered ? t('transcript.daihon.editor.linesWithValuesLabel', { value1: visible, value2: this.rows.length, n: this.rows.length }) : t('transcript.daihon.editor.visibleLineCountLabel', { value1: this.rows.length, n: this.rows.length });
        const lines = this.sourceBand.querySelector<HTMLElement>('.akari-daihon-source-lines');
        if (lines) lines.textContent = filtered
            ? t('transcript.daihon.editor.linesWithValuesLabel', { value1: visible, value2: this.rows.length, n: this.rows.length }) : t('transcript.daihon.editor.sourceVisibleLineCountLabel', { value1: this.rows.length, n: this.rows.length });
    }

    protected word(text: string, index: number, rowId: string,
        preset?: string | { color?: string; background?: string }): HTMLSpanElement {
        const span = document.createElement('span');
        span.className = 'akari-daihon-word';
        span.dataset.wordIndex = String(index);
        span.dataset.rowId = rowId;
        if (preset) {
            span.dataset.emphasisPreset = typeof preset === 'string' ? preset : 'run';
            const color = typeof preset === 'string' ? TEXTSTYLE_CATALOG[preset]?.style.color : preset.color;
            const background = typeof preset !== 'string' ? preset.background : undefined;
            if (background) {
                span.dataset.markBackground = 'true';
                span.style.setProperty('--daihon-word-preset-bg', background);
                if (typeof color === 'string') span.style.setProperty('--daihon-word-preset-color', color);
            } else if (typeof color === 'string') {
                let backgroundNode: HTMLElement | null = this.rowsNode;
                let editorBackground = '';
                while (backgroundNode) {
                    editorBackground = getComputedStyle(backgroundNode).backgroundColor;
                    if (editorBackground && editorBackground !== 'transparent'
                        && !/^rgba\([^)]*,\s*0\s*\)$/u.test(editorBackground)) break;
                    backgroundNode = backgroundNode.parentElement;
                }
                if (readableWordMarkColor(color, editorBackground)) {
                    span.dataset.readableColor = 'true';
                    span.style.setProperty('--daihon-word-preset-color', color);
                }
            }
        }
        span.textContent = text;
        return span;
    }

    protected slash(
        kind: 'auto' | 'manual',
        row: DaihonRow,
        boundary: { wordIndex?: number; characterOffset: number }
    ): HTMLSpanElement {
        const slash = document.createElement('span');
        slash.className = `akari-daihon-slash ${kind}`;
        slash.textContent = '/';
        slash.title = kind === 'manual' ? t('transcript.daihon.editor.manuallyFixedDisplayBreakTooltip') : t('transcript.daihon.editor.displayBreakBasedCharacterCountTooltip');
        slash.dataset.rowId = row.id;
        slash.dataset.characterOffset = String(boundary.characterOffset);
        if (boundary.wordIndex !== undefined) slash.dataset.wordIndex = String(boundary.wordIndex);
        slash.addEventListener('click', event => {
            event.preventDefault();
            event.stopPropagation();
            const pop = this.openPop(slash);
            const remove = this.popButton(t('transcript.daihon.editor.removeRemoveBreakAction'), () => this.runWordOperation(() =>
                this.toggleDisplayBoundary(row, boundary.characterOffset, true)));
            const add = this.popButton(t('transcript.daihon.editor.breakHereAction'), () => undefined);
            add.disabled = true;
            add.title = t('transcript.daihon.editor.breakAlreadyExistsPositionTooltip');
            pop.append(remove, add);
        });
        return slash;
    }

    protected handlePlaybackTick(detail: PreviewPlaybackTick | undefined): void {
        if (!detail || !this.editUri || detail.videoUri !== this.editUri.normalizePath().toString()
            || !Number.isFinite(detail.time) || typeof detail.playing !== 'boolean') return;
        this.previewPlaying = detail.playing;
        const sourceT = outputToSource(this.segments, detail.time!).sourceT;
        if (this.cutRangeEditor && sourceT !== null) {
            this.cutRangeEditor.playhead.hidden = false;
            this.cutRangeEditor.playhead.style.left = `${cutRangeRatio(sourceT, this.cutRangeEditor.window) * 100}%`;
        } else if (this.cutRangeEditor) {
            this.cutRangeEditor.playhead.hidden = true;
        }
        const playback = this.cutRangePlayback;
        if (playback && detail.playing && detail.time! >= playback.stopAt) {
            const editUri = this.editUri.normalizePath().toString();
            const next = playback.spans[playback.index + 1];
            if (next) {
                playback.index++;
                playback.stopAt = next.to;
                void this.commands.executeCommand<string>(SEEK_OUTPUT_PREVIEW_COMMAND_ID, { editUri, time: next.from });
            } else {
                this.cutRangePlayback = undefined;
                void this.commands.executeCommand<string>(TOGGLE_PREVIEW_PLAYBACK_COMMAND_ID, { editUri });
            }
        }
        if (this.wordDrag) return;
        const started = performance.now();
        this.lastOutputT = detail.time!;
        const next = resolveCurrent(this.rows, detail.time!);
        const openedGroup = shouldAutoExpandPlayback(this.playbackRowId, next.rowId, this.playbackWasPlaying,
            detail.playing, this.playbackRowInitialized, this.playbackPendingInitialRowId)
            && this.revealSourceGroupForRow(next.rowId);
        this.playbackPendingInitialRowId = !this.playbackRowInitialized && detail.playing ? next.rowId : null;
        this.playbackRowId = next.rowId;
        this.playbackWasPlaying = detail.playing;
        this.playbackRowInitialized = true;
        const plan = planHighlight(this.current, next);
        this.applyHighlight(plan.rowIds, next, detail.time!);
        this.current = next;
        const current = next.rowId ? this.elements.get(next.rowId)?.root : undefined;
        if (current && !current.classList.contains('qc-hidden')) {
            const openedVisibleGroup = openedGroup && !current.classList.contains('speaker-hidden')
                && !current.classList.contains('source-hidden');
            const visible = this.isRowVisible(current);
            if (openedVisibleGroup || shouldAutoScroll({
                playing: detail.playing,
                currentRowVisible: visible,
                userScrolledRecentlyMs: this.lastUserScrollAt === 0 ? Number.POSITIVE_INFINITY : Date.now() - this.lastUserScrollAt
            })) {
                this.selectionRevealInterrupted = true;
                this.autoScrolling = true;
                current.scrollIntoView({ block: 'nearest' });
                if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { this.autoScrolling = false; });
                else this.autoScrolling = false;
            }
        }
        const elapsed = performance.now() - started;
        const metrics = (window as any).__akariDaihonTickMetrics ?? { count: 0, totalMs: 0, maxMs: 0 };
        metrics.count++;
        metrics.totalMs += elapsed;
        metrics.maxMs = Math.max(metrics.maxMs, elapsed);
        metrics.averageMs = metrics.totalMs / metrics.count;
        (window as any).__akariDaihonTickMetrics = metrics;
    }

    protected applyHighlight(rowIds: readonly string[], next: DaihonHighlight, outputT: number): void {
        for (const id of rowIds) {
            const elements = this.elements.get(id);
            if (!elements) continue;
            const active = id === next.rowId;
            elements.root.classList.toggle('active', active);
            const row = this.rows.find(candidate => candidate.id === id);
            const passed = row?.outEnd !== null && row?.outEnd !== undefined && row.outEnd <= outputT;
            const fragment = row ? activeDaihonFragment(
                row.text,
                this.rowDisplayFragments(row),
                row.outStart,
                row.outEnd,
                outputT,
                daihonDisplayPolicyForWrite(this.captionsRoot, this.displayKnobs).minimum_fragment_duration_seconds
            ) : null;
            let characterOffset = 0;
            elements.words.forEach((word, index) => {
                const wordLength = row?.words?.[index]?.text.length ?? (index === 0 ? row?.text.length ?? 0 : 0);
                const wordFrom = characterOffset;
                const wordTo = characterOffset + wordLength;
                characterOffset = wordTo;
                word.classList.toggle('seen', !active && passed);
                word.classList.toggle('past', active && next.wordIndex !== null && index < next.wordIndex);
                word.classList.toggle('now', active && index === next.wordIndex);
                word.classList.toggle('nowfrag', active && fragment !== null
                    && wordFrom < fragment.to && fragment.from < wordTo);
            });
        }
    }

    protected isRowVisible(row: HTMLElement): boolean {
        const viewport = this.rowsNode.getBoundingClientRect();
        const rect = row.getBoundingClientRect();
        return rect.top >= viewport.top && rect.bottom <= viewport.bottom;
    }

    protected scheduleSelectionReveal(id: string | undefined = this.selectionRevealTargetId): void {
        if (!this.isVisible || !id || !this.selection.selected.includes(id)
            || this.selectionRevealFrame || this.selectionRevealInterrupted
            || typeof requestAnimationFrame !== 'function') return;
        this.selectionRevealFrame = requestAnimationFrame(() => {
            this.selectionRevealFrame = 0;
            if (this.selectionRevealInterrupted || !this.selection.selected.includes(id)) return;
            const row = this.elements.get(id)?.root;
            if (!row || row.classList.contains('qc-hidden') || row.classList.contains('speaker-hidden')) return;
            const viewport = this.rowsNode.getBoundingClientRect();
            const bottom = this.dockKind && this.placedEditor.classList.contains('open')
                ? Math.min(viewport.bottom, this.rowsRegion.getBoundingClientRect().bottom - this.placedEditor.offsetHeight)
                : viewport.bottom;
            const rect = row.getBoundingClientRect();
            const target = selectionScrollTop(rect.top, rect.bottom, viewport.top, bottom, this.rowsNode.scrollTop);
            if (target === null) return;
            this.autoScrolling = true;
            const behavior = this.rowsNode.style.scrollBehavior;
            this.rowsNode.style.scrollBehavior = 'auto';
            this.rowsNode.scrollTop = target;
            requestAnimationFrame(() => {
                this.rowsNode.style.scrollBehavior = behavior;
                this.autoScrolling = false;
            });
        });
    }

    protected async seek(time: number | null): Promise<void> {
        if (time === null || !this.editUri) {
            this.notifyError(t('transcript.daihon.editor.captionDoesNotAppearOutputSoCannotSeekedError'));
            return;
        }
        try {
            const editUri = this.editUri.normalizePath().toString();
            const visible = await this.commands.executeCommand<string>(ENSURE_PREVIEW_VISIBLE_COMMAND_ID, { editUri });
            if (visible === 'unavailable') {
                this.notifyError(t('transcript.daihon.editor.couldNotOpenPreviewError'));
                return;
            }
            const result = await this.commands.executeCommand<string>(SEEK_OUTPUT_PREVIEW_COMMAND_ID, { editUri, time });
            if (result !== 'seeked') this.notifyError(t('transcript.daihon.editor.couldNotSeekWithDetailError', { value1: this.formatTime(time) }));
        } catch (error) {
            this.notifyError(t('transcript.daihon.editor.couldNotSeekPreviewWithDetailError', { value1: this.errorMessage(error) }));
        }
    }

    protected startEdit(row: DaihonRow, wordIndex?: number): void {
        if (this.editing || !this.captionsUri || !this.rootUri) return;
        this.revealSourceGroupForRow(row.id);
        const elements = this.elements.get(row.id);
        const text = elements?.root.querySelector('.akari-daihon-row-text');
        if (!elements || !text) return;
        const editor = document.createElement('div');
        editor.className = 'akari-daihon-row-edit';
        const input = document.createElement('input');
        input.value = row.text;
        input.setAttribute('aria-label', t('transcript.daihon.editor.captionTextWithValueAriaLabel', { value1: row.id }));
        editor.appendChild(input);
        text.replaceWith(editor);
        const captionsFile = this.captionsUri;
        const captionsUri = this.captionsUri.toString();
        const projectRootUri = this.rootUri.toString();
        const before = this.captionEditQueue.readUntimed(() => this.readText(captionsFile));
        void before.catch(error => console.warn(t('transcript.akariDaihonWidget.ui.couldNotReadCaptionsError'), error));
        const session = new DaihonCaptionInput(row.text, value => {
            void this.captionEditQueue.write(row.id, value, async () => {
                await this.annotationsService.setCaptionFields({ captionsUri, projectRootUri,
                    captionId: row.id, text: value, draft: true });
            }).catch(() => undefined);
        });
        const state: EditingState = { id: row.id, input, original: row.text, cancelled: false, committing: false,
            session, before, lifecycle: new DaihonCaptionEditSession() };
        this.editing = state;
        input.addEventListener('compositionstart', () => { if (state.lifecycle!.isEditing) session.compositionStart(); });
        input.addEventListener('compositionend', () => { if (state.lifecycle!.isEditing) session.compositionEnd(input.value); });
        input.addEventListener('input', event => {
            if (state.lifecycle!.isEditing) session.input(input.value, (event as InputEvent).isComposing);
        });
        input.addEventListener('keydown', event => {
            if (!state.lifecycle!.isEditing) return;
            const action = daihonCaptionEditKey(event.key, event.isComposing, event.keyCode);
            if (action === 'commit') {
                event.preventDefault();
                event.stopPropagation();
                input.blur();
                void this.finishEdit(state);
            } else if (action === 'cancel') {
                event.preventDefault();
                event.stopPropagation();
                state.cancelled = true;
                input.blur();
                void this.finishEdit(state);
            }
        });
        input.addEventListener('blur', () => void this.finishEdit(state));
        input.focus();
        input.select();
        if (wordIndex !== undefined && row.words?.map(word => word.text).join('') === row.text) {
            const edit = selectedDaihonEdit(row.text, row.words, { a: wordIndex, b: wordIndex });
            input.setSelectionRange(edit.start, edit.end);
        }
    }

    protected restoreRowsFocusAfterEdit(): void {
        queueMicrotask(() => {
            if (document.activeElement === document.body) this.focusRows();
        });
    }

    protected finishEdit(state: EditingState): void {
        if (this.editing !== state || !state.lifecycle?.beginClose()) return;
        const row = this.rows.find(candidate => candidate.id === state.id);
        const value = state.input.value;
        state.session?.close();
        this.editing = undefined;
        state.lifecycle.finish();
        if (!row || !this.captionsUri || !this.rootUri || !this.editUri) {
            this.restoreRowsFocusAfterEdit();
            return;
        }
        const captionsFile = this.captionsUri;
        const captionsUri = this.captionsUri.toString();
        const projectRootUri = this.rootUri.toString();
        const editUri = this.editUri.toString();
        const decision = decideDaihonCaptionEdit(state.original, value, state.cancelled);
        row.text = decision.text;
        this.replaceRenderedRow(row);
        this.restoreRowsFocusAfterEdit();
        if (decision.emptyRejected) this.notifyError(t('transcript.akariDaihonWidget.ui.captionTextCannotEmptyError'));
        const restoreText = (source: string, expected: string): Promise<void> =>
            writeCaptionSnapshot(this.annotationsService, { editUri, projectRootUri, captionsUri,
                captionsSource: captionTextSnapshot(source, row.id), captionsBaseSource: captionTextSnapshot(expected, row.id) });
        const restore = async (source: string, expected: string): Promise<void> => {
            await this.captionEditQueue.read(() => restoreText(source, expected));
            await this.requestReload();
        };
        if (decision.committed) {
            const saving = this.captionEditQueue.write(row.id, value, async attempt => {
                if (attempt.abandoned) return;
                await this.setCaptionFieldsWithNotice({ captionsUri, projectRootUri, captionId: row.id, text: value },
                    () => !attempt.abandoned);
            }, true, async () => {
                try {
                    const before = await state.before!.catch(() => undefined);
                    if (before === undefined) return;
                    const after = await this.readText(captionsFile);
                    if (before !== after) this.historyService.push({ label: t('transcript.akariDaihonWidget.ui.changeCaptionText'),
                        undo: () => restore(before, after), redo: () => restore(after, before) });
                } catch (error) {
                    console.warn(t('transcript.akariDaihonWidget.ui.couldNotRecordEditHistoryAfterSavingError'), error);
                }
            });
            const revision = this.captionEditQueue.revisionFor(row.id);
            void saving.then(() => this.notify(t('transcript.akariDaihonWidget.ui.captionUpdatedMessage')))
                .catch(() => undefined);
            void saving.then(async () => {
                if (await this.requestReload() && this.captionEditQueue.clearSavedOverride(row.id, revision)) {
                    this.renderRows(buildDaihonRows(this.daihonCaptionsForDisplay(), this.segments, this.editFps));
                }
            }, () => { this.reloadQueue.resume(); });
        } else {
            let restoreSources: { before: string; after: string } | undefined;
            let needsDraftRestore = false;
            const saving = this.captionEditQueue.write(row.id, state.original, async attempt => {
                if (attempt.abandoned) return;
                if (restoreSources) {
                    await restoreText(restoreSources.before, restoreSources.after);
                } else if (needsDraftRestore) {
                    await this.annotationsService.setCaptionFields({ captionsUri, projectRootUri,
                        captionId: row.id, text: state.original, draft: true });
                }
            }, true, undefined, async () => {
                restoreSources = undefined;
                needsDraftRestore = false;
                const before = await state.before!.catch(() => undefined);
                if (before === undefined) needsDraftRestore = true;
                else {
                    const after = await this.readText(captionsFile);
                    if (before !== after) restoreSources = { before, after };
                }
            });
            const revision = this.captionEditQueue.revisionFor(row.id);
            void saving.catch(() => undefined);
            void saving.then(async () => {
                if (await this.requestReload() && this.captionEditQueue.clearSavedOverride(row.id, revision)) {
                    this.renderRows(buildDaihonRows(this.daihonCaptionsForDisplay(), this.segments, this.editFps));
                }
            }, () => { this.reloadQueue.resume(); });
        }
    }

    protected replaceRenderedRow(row: DaihonRow): void {
        const previous = this.elements.get(row.id);
        const next = this.createRow(row);
        previous?.root.replaceWith(next.root);
        this.elements.set(row.id, next);
        this.renderPlacedText();
    }

    protected showEmpty(message = t('transcript.akariDaihonWidget.ui.openProjectEditJsonSeeItsCaptionsHereMessage')): void {
        this.closePop();
        this.placedSelection = undefined;
        this.placedEditor.hidden = true;
        this.rows = [];
        this.sourceGroups = [];
        this.activeSourceIds = [];
        this.duplicateRowIds.clear();
        this.updateSourceBand();
        this.qcButton.className = 'akari-daihon-qc ok';
        this.qcButton.textContent = 'QC ✓';
        this.selection = EMPTY_SELECTION;
        this.wordRanges = [];
        this.emitWordSelection();
        this.candidateBar = undefined;
        this.renderActionBar();
        this.dockKind = undefined;
        this.placedEditor.classList.remove('open');
        this.rowsNode.classList.remove('docked');
        this.rowsNode.replaceChildren();
        this.elements.clear();
        const empty = document.createElement('div');
        empty.className = 'akari-daihon-empty';
        empty.textContent = message;
        this.rowsNode.appendChild(empty);
        this.renderScriptLines();
    }

    protected notifyError(message: string): void {
        this.notify(message, true);
    }

    protected updateUnsavedNotice(event: 'show' | 'clear'): void {
        if (event === 'show') {
            this.showToast(DAIHON_UNSAVED_NOTICE, true);
            return;
        }
        const stack = this.node.querySelector<HTMLDivElement>('.akari-daihon-toast-stack');
        const toast = Array.from(stack?.querySelectorAll<HTMLDivElement>('.akari-daihon-toast.error') ?? [])
            .find(candidate => candidate.dataset.message === DAIHON_UNSAVED_NOTICE);
        toast?.remove();
        if (stack && stack.childElementCount === 0) stack.remove();
    }

    protected notify(message: string, error = false): void {
        if (!message) return;
        if (error) this.pendingUndoAt = 0;
        const undoable = !error && this.pendingUndoAt > 0 && Date.now() - this.pendingUndoAt < 3000;
        if (undoable) {
            this.pendingUndoAt = 0;
            this.showCutToast(message, () => void this.historyService.undo());
        } else this.showToast(message, error);
    }

    protected formatTime(seconds: number): string {
        const minutes = Math.floor(seconds / 60);
        const rest = seconds % 60;
        return `${minutes}:${String(Math.floor(rest)).padStart(2, '0')}.${String(Math.floor((rest % 1) * 100)).padStart(2, '0')}`;
    }

    protected async findNamedFiles(directory: URI, name: string): Promise<URI[]> {
        const found: URI[] = [];
        const visit = async (uri: URI): Promise<void> => {
            let stat: FileStat;
            try { stat = await this.fileService.resolve(uri); } catch { return; }
            if (stat.isFile) {
                if (stat.resource.path.base === name) found.push(stat.resource);
                return;
            }
            const children = [...(stat.children ?? [])]
                .filter(child => !child.resource.path.base.startsWith('.') && child.resource.path.base !== 'node_modules')
                .sort((left, right) => left.resource.toString().localeCompare(right.resource.toString()));
            for (const child of children) await visit(child.resource);
        };
        await visit(directory);
        return found.sort((left, right) => left.toString().localeCompare(right.toString()));
    }

    protected async readText(uri: URI): Promise<string> {
        return (await this.fileService.readFile(uri)).value.toString();
    }

    protected waitForDaihonReadRetry(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    protected errorMessage(error: unknown): string {
        return error instanceof Error ? error.message : String(error);
    }
}
