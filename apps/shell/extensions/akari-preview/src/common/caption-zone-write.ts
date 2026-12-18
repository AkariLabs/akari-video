import { t } from './preview-text';
import { applyCaptionTextEdit, captionStyleFitsFrame, rebaseCaptionRuns, TEXTSTYLE_CATALOG, updateCaptionRunsInSource,
    type CaptionRunEdit, type CaptionTextEditRecord } from '@akari-video/edit-store';

export const PREVIEW_CAPTION_ZONES = [
    'top-left', 'top', 'top-right',
    'left', 'center', 'right',
    'bottom-left', 'bottom', 'bottom-right'
] as const;

export type PreviewCaptionZone = typeof PREVIEW_CAPTION_ZONES[number];

export interface CaptionZoneLintResult {
    pass: boolean;
    errors: readonly string[];
}

export interface PersistCaptionZoneOptions {
    source: string;
    captionId: string;
    zone: PreviewCaptionZone;
    lint: (candidate: string) => Promise<CaptionZoneLintResult>;
    write: (candidate: string) => Promise<void>;
}

export interface PersistCaptionTextOptions {
    source: string;
    captionId: string;
    text: string;
    lint: (candidate: string) => Promise<CaptionZoneLintResult>;
    write: (candidate: string) => Promise<void>;
}

export type CaptionPositionAnchor = 'tl' | 'tc' | 'tr' | 'ml' | 'mc' | 'mr' | 'bl' | 'bc' | 'br';

export interface CaptionCuePosition {
    anchor: CaptionPositionAnchor;
    position: { x?: number; y: number };
}

export type CaptionGroupPosition = CaptionCuePosition;

/** Keep frame-width plates centered even when a caller supplies a visual left edge. */
export function frameFitCuePosition(root: unknown, caption: unknown, value: CaptionCuePosition): CaptionCuePosition {
    const document = root && typeof root === 'object' ? root as Record<string, unknown> : {};
    const cue = caption && typeof caption === 'object' ? caption as Record<string, unknown> : {};
    const preset = typeof cue.style_preset === 'string' ? TEXTSTYLE_CATALOG[cue.style_preset]?.style : undefined;
    const cueStyle = cue.text_style && typeof cue.text_style === 'object' ? cue.text_style : undefined;
    const background = Object.assign({}, ...[document.default_text_style, preset, cueStyle].map(style =>
        style && typeof style === 'object' && 'background' in style
            && style.background && typeof style.background === 'object' ? style.background : {}));
    if (!captionStyleFitsFrame({ background })) return value;
    return { anchor: `${value.anchor[0]}c` as CaptionPositionAnchor, position: { y: value.position.y } };
}

export interface CaptionPlateRect {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export interface CaptionFrameRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

export interface PersistCaptionGroupPositionOptions {
    source: string;
    value: CaptionGroupPosition;
    lint: (candidate: string) => Promise<CaptionZoneLintResult>;
    write: (candidate: string) => Promise<void>;
}

export interface PersistCaptionCuePositionOptions {
    source: string;
    captionId: string;
    value: CaptionCuePosition;
    lint: (candidate: string) => Promise<CaptionZoneLintResult>;
    write: (candidate: string) => Promise<void>;
}

export interface PersistCaptionCuePositionResetOptions {
    source: string;
    captionId: string;
    lint: (candidate: string) => Promise<CaptionZoneLintResult>;
    write: (candidate: string) => Promise<void>;
}

export interface PersistCaptionGroupZoneOptions {
    source: string;
    zone: PreviewCaptionZone;
    lint: (candidate: string) => Promise<CaptionZoneLintResult>;
    write: (candidate: string) => Promise<void>;
}

function captionList(root: unknown): unknown[] {
    const list = Array.isArray(root)
        ? root
        : root && typeof root === 'object' && Array.isArray((root as { captions?: unknown }).captions)
            ? (root as { captions: unknown[] }).captions
            : undefined;
    if (!list) {
        throw new Error(t('preview.captionEditor.validation.invalidCaptionsJsonFormatExpectedArrayObjectCaptionsError'));
    }
    return list;
}

function captionIndex(list: readonly unknown[], captionId: string): number {
    const index = list.findIndex(value =>
        !!value && typeof value === 'object' && !Array.isArray(value)
        && (value as { id?: unknown }).id === captionId
    );
    if (index < 0) {
        throw new Error(t('preview.captionEditor.validation.zoneCaptionNotFoundError', { p1: (captionId) }));
    }
    return index;
}

function captionObjectRoot(source: string): Record<string, unknown> {
    const parsed: unknown = JSON.parse(source);
    if (Array.isArray(parsed)) {
        return { captions: parsed };
    }
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { captions?: unknown }).captions)) {
        throw new Error(t('preview.captionEditor.validation.invalidCaptionsJsonFormatExpectedArrayObjectCaptionsError'));
    }
    return parsed as Record<string, unknown>;
}

function defaultTextStyle(root: Record<string, unknown>): Record<string, unknown> {
    const current = root.default_text_style;
    const style = current && typeof current === 'object' && !Array.isArray(current)
        ? current as Record<string, unknown> : {};
    root.default_text_style = style;
    return style;
}

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

/** Invert a center-origin scale/rotation of the ink rectangle after snapping.
 * Rotation changes the visible bounding-box size, but never its center. The
 * untransformed ink size is measured from layout, so even a 90° rotation is
 * invertible without dividing by cos(2θ). */
export function captionPositionFromVisualRect(
    visual: CaptionPlateRect,
    layout: CaptionPlateRect,
    frame: CaptionFrameRect,
    options: {
        anchor: CaptionPositionAnchor;
        clamp: boolean;
        timeDomain?: 'source' | 'output';
        scale?: number;
        rotate?: number;
    }
): CaptionCuePosition {
    if (!(frame.width > 0) || !(frame.height > 0)) {
        throw new Error(t('preview.previewWindow.canvas.outputFrameWidthHeightMustPositiveNumbersError'));
    }
    // Exact legacy arithmetic and rounding for an untransformed caption.
    if ((options.scale ?? 1) === 1 && (options.rotate ?? 0) === 0) {
        if (options.timeDomain === 'output') {
            const width = (visual.right - visual.left) / frame.width;
            const height = (visual.bottom - visual.top) / frame.height;
            let x = (visual.left - frame.x) / frame.width;
            let top = (visual.top - frame.y) / frame.height;
            if (![x, top, width, height].every(Number.isFinite)) {
                throw new Error(t('preview.previewWindow.canvas.captionPositionMustFiniteNumberError'));
            }
            if (options.clamp) {
                x = Math.min(Math.max(0, 1 - width), Math.max(0, x));
                top = Math.min(Math.max(0, 1 - height), Math.max(0, top));
            }
            const vertical = options.anchor[0];
            const y = top + (vertical === 'b' ? height : vertical === 'm' ? height / 2 : 0);
            return { anchor: options.anchor, position: {
                x: Math.round(x * 10000) / 10000,
                y: Math.round(y * 10000) / 10000
            } };
        }
        const topRatio = (visual.top - frame.y) / frame.height;
        const anchor = options.anchor ?? (topRatio < 1 / 3 ? 'tc' : 'bc');
        let x = (visual.left - frame.x) / frame.width;
        const plateH = visual.bottom - visual.top;
        let y = topRatio + (anchor[0] === 'b' ? plateH / frame.height
            : anchor[0] === 'm' ? plateH / frame.height / 2 : 0);
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
            throw new Error(t('preview.previewWindow.canvas.captionPositionMustFiniteNumberError'));
        }
        if (options.clamp) {
            const plateW = visual.right - visual.left;
            const maxX = 1 - plateW / frame.width;
            if (maxX < 0) {
                x = 0;
            } else {
                x = Math.min(maxX, Math.max(0, x));
            }
            if (anchor[0] === 'b') {
                const minY = plateH / frame.height;
                y = minY > 1 ? 1 : Math.min(1, Math.max(minY, y));
            } else if (anchor[0] === 't') {
                const maxY = 1 - plateH / frame.height;
                y = maxY < 0 ? 0 : Math.min(maxY, Math.max(0, y));
            } else {
                const half = plateH / frame.height / 2;
                y = Math.min(1 - half, Math.max(half, y));
            }
        }
        return { anchor, position: {
            x: Math.round(x * 10_000) / 10_000,
            y: Math.round(y * 10_000) / 10_000
        } };
    }
    const width = layout.right - layout.left;
    const height = layout.bottom - layout.top;
    const visualWidth = visual.right - visual.left;
    const visualHeight = visual.bottom - visual.top;
    let left = visual.left;
    let top = visual.top;
    if (![width, height, visualWidth, visualHeight, left, top].every(Number.isFinite)
        || width < 0 || height < 0 || visualWidth < 0 || visualHeight < 0) {
        throw new Error(t('preview.previewWindow.canvas.captionPositionMustFiniteNumberError'));
    }
    if (options.clamp) {
        // Clamp the transformed bounds by their top-left edge. Oversized ink
        // keeps that edge at the frame origin, as the existing drag clamp does.
        left = visualWidth > frame.width ? frame.x
            : Math.min(frame.x + frame.width - visualWidth, Math.max(frame.x, left));
        top = visualHeight > frame.height ? frame.y
            : Math.min(frame.y + frame.height - visualHeight, Math.max(frame.y, top));
    }
    const centerX = left + visualWidth / 2;
    const centerY = top + visualHeight / 2;
    const vertical = options.anchor[0];
    const x = (centerX - width / 2 - frame.x) / frame.width;
    const y = (centerY + (vertical === 'b' ? height / 2 : vertical === 't' ? -height / 2 : 0)
        - frame.y) / frame.height;
    return { anchor: options.anchor, position: {
        x: Math.round(x * 10_000) / 10_000,
        y: Math.round(y * 10_000) / 10_000
    } };
}

/** Resolve the deterministic group position represented by a dragged caption plate. */
export function captionGroupPositionFromRects(
    plate: CaptionPlateRect,
    frame: CaptionFrameRect,
    anchor: CaptionPositionAnchor = 'bc'
): CaptionGroupPosition {
    return captionCuePositionFromRects(plate, frame, { anchor, clamp: false });
}

/** Resolve one cue position represented by a dragged caption plate. */
export function captionCuePositionFromRects(
    plate: CaptionPlateRect,
    frame: CaptionFrameRect,
    options: { clamp: boolean; anchor?: CaptionPositionAnchor }
): CaptionCuePosition {
    if (!(frame.width > 0) || !(frame.height > 0)) {
        throw new Error(t('preview.previewWindow.canvas.outputFrameWidthHeightMustPositiveNumbersError'));
    }
    const topRatio = (plate.top - frame.y) / frame.height;
    const anchor = options.anchor ?? (topRatio < 1 / 3 ? 'tc' : 'bc');
    let x = (plate.left - frame.x) / frame.width;
    const height = (plate.bottom - plate.top) / frame.height;
    let y = topRatio + (anchor[0] === 'b' ? height : anchor[0] === 'm' ? height / 2 : 0);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error(t('preview.previewWindow.canvas.captionPositionMustFiniteNumberError'));
    }
    if (options.clamp) {
        const plateW = plate.right - plate.left;
        const plateH = plate.bottom - plate.top;
        const maxX = 1 - plateW / frame.width;
        if (maxX < 0) {
            x = 0;
        } else {
            x = Math.min(maxX, Math.max(0, x));
        }
        if (anchor[0] === 'b') {
            const minY = plateH / frame.height;
            y = minY > 1 ? 1 : Math.min(1, Math.max(minY, y));
        } else if (anchor[0] === 't') {
            const maxY = 1 - plateH / frame.height;
            y = maxY < 0 ? 0 : Math.min(maxY, Math.max(0, y));
        } else {
            const half = plateH / frame.height / 2;
            y = Math.min(1 - half, Math.max(half, y));
        }
    }
    return { anchor, position: { x: round4(x), y: round4(y) } };
}

/** Placed text keeps its anchor. Explicit x is the left edge in the caption renderer,
 * while y addresses the top, middle or bottom according to the vertical anchor. */
export function placedCaptionPositionFromRects(
    plate: CaptionPlateRect,
    frame: CaptionFrameRect,
    options: { anchor: CaptionPositionAnchor; clamp: boolean }
): CaptionCuePosition {
    if (!(frame.width > 0) || !(frame.height > 0)) {
        throw new Error(t('preview.previewWindow.canvas.outputFrameWidthHeightMustPositiveNumbersError'));
    }
    const width = (plate.right - plate.left) / frame.width;
    const height = (plate.bottom - plate.top) / frame.height;
    let x = (plate.left - frame.x) / frame.width;
    let top = (plate.top - frame.y) / frame.height;
    if (![x, top, width, height].every(Number.isFinite)) {
        throw new Error(t('preview.previewWindow.canvas.captionPositionMustFiniteNumberError'));
    }
    if (options.clamp) {
        x = Math.min(Math.max(0, 1 - width), Math.max(0, x));
        top = Math.min(Math.max(0, 1 - height), Math.max(0, top));
    }
    const vertical = options.anchor[0];
    const y = top + (vertical === 'b' ? height : vertical === 'm' ? height / 2 : 0);
    return { anchor: options.anchor, position: {
        x: Math.round(x * 10000) / 10000,
        y: Math.round(y * 10000) / 10000
    } };
}

/** Replace the group default zone with an anchor/position without touching cue styles. */
export function updateCaptionGroupPositionSource(source: string, value: CaptionGroupPosition): string {
    const root = captionObjectRoot(source);
    const style = defaultTextStyle(root);
    const position = frameFitCuePosition(root, undefined, value);
    style.text_anchor = position.anchor;
    style.position = position.position.x === undefined
        ? { y: position.position.y }
        : { x: position.position.x, y: position.position.y };
    delete style.zone;
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Replace one cue's zone with an anchor/position without touching group defaults or other cues. */
export function updateCaptionCuePositionSource(
    source: string,
    captionId: string,
    value: CaptionCuePosition
): string {
    const root: unknown = JSON.parse(source);
    const list = captionList(root);
    const caption = list[captionIndex(list, captionId)] as Record<string, unknown>;
    const currentStyle = caption.text_style && typeof caption.text_style === 'object'
        && !Array.isArray(caption.text_style) ? caption.text_style as Record<string, unknown> : {};
    const position = frameFitCuePosition(root, caption, value);
    currentStyle.text_anchor = position.anchor;
    currentStyle.position = position.position.x === undefined
        ? { y: position.position.y }
        : { x: position.position.x, y: position.position.y };
    delete currentStyle.zone;
    caption.text_style = currentStyle;
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Commit one drag's cue positions as one captions.json document update. */
export function updateCaptionCuePositionsSource(
    source: string,
    positions: readonly { captionId: string; value: CaptionCuePosition }[]
): string {
    const root: unknown = JSON.parse(source);
    const list = captionList(root);
    const seen = new Set<string>();
    for (const { captionId, value } of positions) {
        if (seen.has(captionId)) throw new Error(t('preview.captionEditor.validation.duplicateCaptionIdError', { p1: (captionId) }));
        seen.add(captionId);
        const caption = list[captionIndex(list, captionId)] as Record<string, unknown>;
        const current = caption.text_style;
        const style = current && typeof current === 'object' && !Array.isArray(current)
            ? current as Record<string, unknown> : {};
        const position = frameFitCuePosition(root, caption, value);
        style.text_anchor = position.anchor;
        style.position = position.position.x === undefined
            ? { y: position.position.y }
            : { x: position.position.x, y: position.position.y };
        delete style.zone;
        caption.text_style = style;
    }
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Remove one cue's explicit anchor/position, retaining any unrelated cue style fields. */
export function clearCaptionCuePositionSource(source: string, captionId: string): string {
    const root: unknown = JSON.parse(source);
    const list = captionList(root);
    const caption = list[captionIndex(list, captionId)] as Record<string, unknown>;
    const currentStyle = caption.text_style && typeof caption.text_style === 'object'
        && !Array.isArray(caption.text_style) ? caption.text_style as Record<string, unknown> : undefined;
    if (currentStyle) {
        delete currentStyle.text_anchor;
        delete currentStyle.position;
        if (Object.keys(currentStyle).length === 0) delete caption.text_style;
    }
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Remove cue-only placement and transform values so the group defaults apply again. */
export function resetCaptionCueGeometrySource(source: string, captionIds: readonly string[]): string {
    const root: unknown = JSON.parse(source);
    const list = captionList(root);
    for (const id of new Set(captionIds)) {
        const caption = list[captionIndex(list, id)] as Record<string, unknown>;
        const style = caption.text_style && typeof caption.text_style === 'object'
            && !Array.isArray(caption.text_style)
            ? caption.text_style as Record<string, unknown> : undefined;
        if (!style) continue;
        delete style.text_anchor;
        delete style.position;
        delete style.scale;
        delete style.rotate;
        if (Object.keys(style).length === 0) delete caption.text_style;
    }
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

export type CaptionToolStylePatch =
    | { field: 'font_weight'; value: number | null }
    | { field: 'color' | 'stroke.color' | 'background.color'; value: string }
    | { field: 'background.opacity'; value: number };

/** Apply a mini-panel style change to precisely the selected cue IDs. */
export function updateCaptionToolStyleSource(
    source: string, captionIds: readonly string[], patch: CaptionToolStylePatch
): string {
    const root: unknown = JSON.parse(source);
    const list = captionList(root);
    for (const id of new Set(captionIds)) {
        const caption = list[captionIndex(list, id)] as Record<string, unknown>;
        const style = caption.text_style && typeof caption.text_style === 'object'
            && !Array.isArray(caption.text_style)
            ? caption.text_style as Record<string, unknown> : {};
        const [parent, child] = patch.field.split('.');
        if (child) {
            const nested = style[parent] && typeof style[parent] === 'object'
                && !Array.isArray(style[parent])
                ? style[parent] as Record<string, unknown> : {};
            nested[child] = patch.value;
            style[parent] = nested;
            if (patch.field === 'background.color' && nested.opacity === 0) nested.opacity = 0.75;
        } else {
            if (patch.field === 'font_weight') {
                if (patch.value === null) {
                    delete style.font_weight;
                    delete style.weight;
                } else {
                    style.font_weight = patch.value;
                    style.weight = patch.value;
                }
            } else {
                style[parent] = patch.value;
            }
        }
        caption.text_style = style;
    }
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Replace the group default anchor/position with a 3x3 preset without touching cue styles. */
export function updateCaptionGroupZoneSource(source: string, zone: PreviewCaptionZone): string {
    const root = captionObjectRoot(source);
    const style = defaultTextStyle(root);
    style.zone = zone;
    delete style.text_anchor;
    delete style.position;
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Update one cue's zone without disturbing the root shape or unrelated cue fields. */
export function updateCaptionZoneSource(source: string, captionId: string, zone: PreviewCaptionZone): string {
    const root: unknown = JSON.parse(source);
    const list = captionList(root);
    const caption = list[captionIndex(list, captionId)] as Record<string, unknown>;
    const currentStyle = caption.text_style && typeof caption.text_style === 'object'
        && !Array.isArray(caption.text_style) ? caption.text_style as Record<string, unknown> : {};
    caption.text_style = { ...currentStyle, zone };
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

export function captionTextFields(source: string, captionId: string): { text: string; display: string } {
    const list = captionList(JSON.parse(source));
    const caption = list[captionIndex(list, captionId)] as CaptionTextEditRecord;
    return { text: caption.text, display: caption.display_text ?? caption.text };
}

/** Inline editing works on visible text. A display override must keep its raw text. */
export function updateCaptionEditorTextSource(source: string, captionId: string, text: string,
    expected?: { text: string; display: string }): string {
    const current = captionTextFields(source, captionId);
    if (expected && (current.text !== expected.text || current.display !== expected.display)) {
        throw new Error(t('preview.webUi.write.conflict'));
    }
    if (text.normalize('NFC').trim() === current.display.normalize('NFC').trim()) return source;
    if (current.text !== current.display) throw new Error(t('preview.previewWindow.canvas.editDisplayOverrideInScript'));
    return updateCaptionTextSource(source, captionId, text);
}

export type CaptionRangeEdit = Extract<CaptionRunEdit, { kind: 'style' | 'role' }>;
export type CaptionRangeOperation = { edit: CaptionRangeEdit; display: string };

/** Replay the user's range operations on the original cue, including its existing runs. */
export function replayCaptionRangeOperations(source: string, captionId: string,
    operations: readonly CaptionRangeOperation[]): string {
    const { display } = captionTextFields(source, captionId);
    for (const operation of operations) {
        const edit = operation.edit;
        const range = operation.display === display ? edit
            : rebaseCaptionRuns(operation.display, display, [{ from: edit.from, to: edit.to }]).runs[0];
        // A range on text that was subsequently removed has no target in the original cue.
        if (!range) continue;
        if ('needs_review' in range && range.needs_review) throw new Error(t('preview.webUi.write.conflict'));
        source = updateCaptionRunsInSource(source, captionId, { ...edit, from: range.from, to: range.to });
    }
    return source;
}

/** Update one cue's text. Blank text removes that cue because captions.schema forbids blank text. */
export function updateCaptionTextSource(source: string, captionId: string, text: string, expectedText?: string): string {
    const root: unknown = JSON.parse(source);
    const list = captionList(root);
    const index = captionIndex(list, captionId);
    const caption = list[index] as CaptionTextEditRecord;
    if (expectedText !== undefined && caption.text !== expectedText) {
        throw new Error(t('preview.webUi.write.conflict'));
    }
    const normalizedText = text.normalize('NFC').trim();
    if (normalizedText.length === 0) {
        list.splice(index, 1);
    } else {
        list[index] = applyCaptionTextEdit(caption, normalizedText).record;
    }
    return `${JSON.stringify(root, undefined, 2)}\n`;
}

/** Lint and persist one zone change as the same candidate bytes. */
export async function persistCaptionZone(options: PersistCaptionZoneOptions): Promise<CaptionZoneLintResult> {
    const candidate = updateCaptionZoneSource(options.source, options.captionId, options.zone);
    const lintResult = await options.lint(candidate);
    if (!lintResult.pass) {
        return lintResult;
    }
    await options.write(candidate);
    return lintResult;
}

/** Lint and persist one text change as the same candidate bytes. */
export async function persistCaptionText(options: PersistCaptionTextOptions): Promise<CaptionZoneLintResult> {
    const candidate = updateCaptionTextSource(options.source, options.captionId, options.text);
    const lintResult = await options.lint(candidate);
    if (!lintResult.pass) {
        return lintResult;
    }
    await options.write(candidate);
    return lintResult;
}

/** Lint and persist a group anchor/position as the same candidate bytes. */
export async function persistCaptionGroupPosition(
    options: PersistCaptionGroupPositionOptions
): Promise<CaptionZoneLintResult> {
    const candidate = updateCaptionGroupPositionSource(options.source, options.value);
    const lintResult = await options.lint(candidate);
    if (!lintResult.pass) return lintResult;
    await options.write(candidate);
    return lintResult;
}

/** Lint and persist one cue anchor/position as the same candidate bytes. */
export async function persistCaptionCuePosition(
    options: PersistCaptionCuePositionOptions
): Promise<CaptionZoneLintResult> {
    const candidate = updateCaptionCuePositionSource(options.source, options.captionId, options.value);
    const lintResult = await options.lint(candidate);
    if (!lintResult.pass) return lintResult;
    await options.write(candidate);
    return lintResult;
}

/** Lint and persist removal of one cue's explicit anchor/position. */
export async function persistCaptionCuePositionReset(
    options: PersistCaptionCuePositionResetOptions
): Promise<CaptionZoneLintResult> {
    const candidate = clearCaptionCuePositionSource(options.source, options.captionId);
    const lintResult = await options.lint(candidate);
    if (!lintResult.pass) return lintResult;
    await options.write(candidate);
    return lintResult;
}

/** Lint and persist a group zone preset as the same candidate bytes. */
export async function persistCaptionGroupZone(
    options: PersistCaptionGroupZoneOptions
): Promise<CaptionZoneLintResult> {
    const candidate = updateCaptionGroupZoneSource(options.source, options.zone);
    const lintResult = await options.lint(candidate);
    if (!lintResult.pass) return lintResult;
    await options.write(candidate);
    return lintResult;
}
