export const AKARI_URL_SCHEME = 'akari-video';

export const LAB_HANDOFF_SCHEMA = 'akari-lab-handoff/v0';
export const LAB_HANDOFF_CODE_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
export const LAB_HANDOFF_PLAYBOOK_ID_PATTERN = /^lab-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const LAB_HANDOFF_MAX_LINK_LENGTH = 256;
export const LAB_HANDOFF_MAX_BODY_BYTES = 1024 * 1024;
export const LAB_HANDOFF_MAX_MD_BYTES = 512 * 1024;
export const LAB_HANDOFF_MAX_PLAYBOOK_BYTES = 64 * 1024;
export const LAB_HANDOFF_MAX_ID_LENGTH = 64;
export const LAB_HANDOFF_MAX_NAME_LENGTH = 80;
export const LAB_HANDOFF_MAX_STRING_LENGTH = 500;
export const LAB_HANDOFF_MAX_BEATS = 100;
export const LAB_HANDOFF_MAX_STEPS = 50;

const FULL_HANDOFF_LINK_PATTERN = /^akari-video:\/\/lab\/project\/?\?h=([A-Za-z0-9_-]{22,64})$/i;
const MAX_OBJECT_DEPTH = 20;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const utf8Encoder = new TextEncoder();

export type LabHandoffLinkIgnoreReason =
    | 'invalid-url'
    | 'too-long'
    | 'wrong-scheme'
    | 'unknown-host'
    | 'unknown-path'
    | 'unexpected-fragment'
    | 'invalid-query'
    | 'invalid-code';

export type LabHandoffLinkInspection =
    | { ok: true; code: string }
    | { ok: false; reason: LabHandoffLinkIgnoreReason };

/**
 * Inspect a raw deep-link URL without relying on environment-dependent WHATWG URL
 * behavior for non-special schemes or automatic percent-decoding of query values.
 */
export function inspectLabHandoffLink(raw: string): LabHandoffLinkInspection {
    if (typeof raw !== 'string' || raw.length === 0) {
        return { ok: false, reason: 'invalid-url' };
    }
    if (raw.length > LAB_HANDOFF_MAX_LINK_LENGTH) {
        return { ok: false, reason: 'too-long' };
    }
    const schemeMatch = /^([A-Za-z][A-Za-z0-9+.-]*):([\s\S]*)$/.exec(raw);
    if (!schemeMatch) {
        return { ok: false, reason: 'invalid-url' };
    }
    if (schemeMatch[1].toLowerCase() !== AKARI_URL_SCHEME) {
        return { ok: false, reason: 'wrong-scheme' };
    }
    const afterColon = schemeMatch[2];
    if (!afterColon.startsWith('//')) {
        return { ok: false, reason: 'invalid-url' };
    }
    if (afterColon.includes('#')) {
        return { ok: false, reason: 'unexpected-fragment' };
    }
    const afterSlashes = afterColon.slice(2);
    let authorityEnd = afterSlashes.length;
    for (let i = 0; i < afterSlashes.length; i++) {
        const ch = afterSlashes[i];
        if (ch === '/' || ch === '?') {
            authorityEnd = i;
            break;
        }
    }
    const authority = afterSlashes.slice(0, authorityEnd);
    if (authority.toLowerCase() !== 'lab') {
        return { ok: false, reason: 'unknown-host' };
    }
    const pathAndQuery = afterSlashes.slice(authorityEnd);
    const queryIndex = pathAndQuery.indexOf('?');
    const pathname = queryIndex >= 0 ? pathAndQuery.slice(0, queryIndex) : pathAndQuery;
    if (pathname !== '/project' && pathname !== '/project/') {
        return { ok: false, reason: 'unknown-path' };
    }
    if (queryIndex < 0) {
        return { ok: false, reason: 'invalid-query' };
    }
    const query = pathAndQuery.slice(queryIndex + 1);
    if (!query.startsWith('h=') || query.includes('&')) {
        return { ok: false, reason: 'invalid-query' };
    }
    const code = query.slice(2);
    if (!LAB_HANDOFF_CODE_PATTERN.test(code)) {
        return { ok: false, reason: 'invalid-code' };
    }
    if (!FULL_HANDOFF_LINK_PATTERN.test(raw)) {
        return { ok: false, reason: 'invalid-url' };
    }
    return { ok: true, code };
}

export function parseLabHandoffLink(raw: string): { code: string } | undefined {
    const result = inspectLabHandoffLink(raw);
    return result.ok ? { code: result.code } : undefined;
}

/**
 * Remove control, formatting, invisible separator, and Unicode tag characters while keeping `\n`, `\t`,
 * and full-width characters. Normalize `\r\n` to `\n` without applying NFKC normalization.
 */
export function sanitizeHandoffText(value: string): string {
    // eslint-disable-next-line no-control-regex
    return value.replace(/\r\n/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}\r]/gu, '');
}

// eslint-disable-next-line no-control-regex
const FORBIDDEN_FOLDER_NAME_CHARS = /[/\\<>:"|?*\u0000-\u001f\u007f]/gu;
const WINDOWS_RESERVED_FOLDER_NAME = /^(?:con|prn|aux|nul|clock\$|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\..*)?$/iu;

/**
 * Strip characters that cannot be used in folder names and Windows reserved device names
 * from an external playbook name before seeding the project name field.
 */
export function sanitizeHandoffProjectName(value: string): string {
    if (typeof value !== 'string') {
        return '';
    }
    const cleaned = sanitizeHandoffText(value)
        .replace(/[\t\n]+/gu, ' ')
        .replace(FORBIDDEN_FOLDER_NAME_CHARS, '')
        .replace(/^[.\s]+|[.\s]+$/gu, '');
    if (cleaned.length === 0 || cleaned === '.' || cleaned === '..' || WINDOWS_RESERVED_FOLDER_NAME.test(cleaned)) {
        return '';
    }
    return cleaned;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const proto = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

function sanitizePlaybookNode(value: unknown, depth: number): { ok: true; value: unknown } | { ok: false } {
    if (depth > MAX_OBJECT_DEPTH) {
        return { ok: false };
    }
    if (typeof value === 'string') {
        return { ok: true, value: sanitizeHandoffText(value) };
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? { ok: true, value } : { ok: false };
    }
    if (typeof value === 'boolean' || value === null) {
        return { ok: true, value };
    }
    if (Array.isArray(value)) {
        const items: unknown[] = [];
        for (const item of value) {
            const sanitized = sanitizePlaybookNode(item, depth + 1);
            if (!sanitized.ok) {
                return { ok: false };
            }
            items.push(sanitized.value);
        }
        return { ok: true, value: items };
    }
    if (isPlainObject(value)) {
        const record: Record<string, unknown> = {};
        for (const key of Object.keys(value)) {
            if (FORBIDDEN_KEYS.has(key)) {
                return { ok: false };
            }
            const cleanKey = sanitizeHandoffText(key);
            if (cleanKey !== key || cleanKey.length === 0 || cleanKey.length > LAB_HANDOFF_MAX_STRING_LENGTH) {
                return { ok: false };
            }
            const child = value[key];
            if (child === undefined) {
                continue;
            }
            const sanitized = sanitizePlaybookNode(child, depth + 1);
            if (!sanitized.ok) {
                return { ok: false };
            }
            record[cleanKey] = sanitized.value;
        }
        return { ok: true, value: record };
    }
    return { ok: false };
}

function stringsWithinLimit(value: unknown, isRootObject: boolean): boolean {
    if (typeof value === 'string') {
        return value.length <= LAB_HANDOFF_MAX_STRING_LENGTH;
    }
    if (Array.isArray(value)) {
        return value.every(item => stringsWithinLimit(item, false));
    }
    if (isPlainObject(value)) {
        for (const [key, child] of Object.entries(value)) {
            if (isRootObject && key === 'name') {
                continue;
            }
            if (!stringsWithinLimit(child, false)) {
                return false;
            }
        }
    }
    return true;
}

export type PreparedHandoffContentResult =
    | { ok: true; playbook: Record<string, unknown>; playbookMd: string }
    | { ok: false; status: 'too-large' | 'invalid' };

/**
 * Sanitize and validate `(playbook, playbookMd)` before staging on disk.
 * Kept independent of store transport so local archive import can reuse the same rules.
 */
export function validateAndPrepareHandoffContent(
    playbookInput: unknown,
    playbookMdInput: unknown
): PreparedHandoffContentResult {
    if (!isPlainObject(playbookInput) || typeof playbookMdInput !== 'string') {
        return { ok: false, status: 'invalid' };
    }
    const playbookMd = sanitizeHandoffText(playbookMdInput);
    if (utf8Encoder.encode(playbookMd).byteLength > LAB_HANDOFF_MAX_MD_BYTES) {
        return { ok: false, status: 'too-large' };
    }
    const sanitizedNode = sanitizePlaybookNode(playbookInput, 0);
    if (!sanitizedNode.ok || !isPlainObject(sanitizedNode.value)) {
        return { ok: false, status: 'invalid' };
    }
    const playbook = sanitizedNode.value;
    if (utf8Encoder.encode(JSON.stringify(playbook)).byteLength > LAB_HANDOFF_MAX_PLAYBOOK_BYTES) {
        return { ok: false, status: 'too-large' };
    }
    if (Object.prototype.hasOwnProperty.call(playbookInput, 'template')
        || Object.prototype.hasOwnProperty.call(playbook, 'template')) {
        return { ok: false, status: 'invalid' };
    }
    delete playbook.preview;

    if (typeof playbook.id !== 'string'
        || playbook.id.length > LAB_HANDOFF_MAX_ID_LENGTH
        || !LAB_HANDOFF_PLAYBOOK_ID_PATTERN.test(playbook.id)) {
        return { ok: false, status: 'invalid' };
    }
    if (playbook.depth !== 1 && playbook.depth !== 2) {
        return { ok: false, status: 'invalid' };
    }
    if (playbook.beats !== undefined) {
        if (!Array.isArray(playbook.beats) || playbook.beats.length > LAB_HANDOFF_MAX_BEATS) {
            return { ok: false, status: 'invalid' };
        }
    }
    if (!Array.isArray(playbook.steps) || playbook.steps.length === 0 || playbook.steps.length > LAB_HANDOFF_MAX_STEPS) {
        return { ok: false, status: 'invalid' };
    }
    if (typeof playbook.name !== 'string' || playbook.name.length === 0 || playbook.name.length > LAB_HANDOFF_MAX_NAME_LENGTH) {
        return { ok: false, status: 'invalid' };
    }
    if (!stringsWithinLimit(playbook, true)) {
        return { ok: false, status: 'invalid' };
    }
    return { ok: true, playbook, playbookMd };
}

export function parseAndValidateHandoffEnvelope(envelope: unknown): PreparedHandoffContentResult {
    if (!isPlainObject(envelope) || envelope.schema !== LAB_HANDOFF_SCHEMA) {
        return { ok: false, status: 'invalid' };
    }
    return validateAndPrepareHandoffContent(envelope.playbook, envelope.playbookMd);
}
