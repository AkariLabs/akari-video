import { isDeepStrictEqual } from 'util';
import { splitTopLevelElements } from '@akari-video/edit-store';
import { ConflictError } from '@akari-video/edit-store/lib/write-gate';

type RecordValue = Record<string, unknown>;
const isRecord = (value: unknown): value is RecordValue =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

function captionDocument(source: string): RecordValue {
    const root: unknown = JSON.parse(source.replace(/^\uFEFF/u, ''));
    return Array.isArray(root) ? { captions: root } : root as RecordValue;
}

function rowsById(value: unknown, conflict: ConflictError): Map<string, RecordValue> {
    if (!Array.isArray(value)) throw conflict;
    const rows = new Map<string, RecordValue>();
    for (const row of value) {
        if (!isRecord(row) || typeof row.id !== 'string' || rows.has(row.id)) throw conflict;
        rows.set(row.id, row);
    }
    return rows;
}

function mergeValue(base: unknown, wanted: unknown, latest: unknown, conflict: ConflictError): unknown {
    if (isDeepStrictEqual(base, wanted)) return latest;
    if (isDeepStrictEqual(base, latest) || isDeepStrictEqual(wanted, latest)) return wanted;
    if (isRecord(wanted) && isRecord(latest) && (base === undefined || isRecord(base))) {
        return mergeRecord(isRecord(base) ? base : {}, wanted, latest, conflict);
    }
    throw conflict;
}

function mergeRecord(base: RecordValue, wanted: RecordValue, latest: RecordValue, conflict: ConflictError): RecordValue {
    return Object.fromEntries([...new Set([...Object.keys(latest), ...Object.keys(base), ...Object.keys(wanted)])]
        .flatMap(key => {
            const value = mergeValue(base[key], wanted[key], latest[key], conflict);
            return value === undefined ? [] : [[key, value]];
        }));
}

// Ranges in runs and display fragments are tied to the text. A timing edit also
// needs a consistent start, end and time domain, even when it changes only one.
const dependentFields = [
    ['text', 'display_text', 'runs', 'words', 'display_fragments'],
    ['start', 'end', 'time_domain']
];
function assertCueDependencies(base: RecordValue, wanted: RecordValue, latest: RecordValue, conflict: ConflictError): void {
    for (const keys of dependentFields) {
        const values = keys.map(key => base[key]);
        const intended = keys.map(key => wanted[key]);
        const current = keys.map(key => latest[key]);
        if (!isDeepStrictEqual(values, intended) && !isDeepStrictEqual(values, current)
            && !isDeepStrictEqual(intended, current)) throw conflict;
    }
}

// Keep the latest source's layout and untouched values, including legacy array
// roots and compact one-line cues. Only rebuild the collections that changed.
function renderValue(source: string, current: unknown, next: unknown, key?: string): string {
    if (isDeepStrictEqual(current, next)) return source;
    const object = isRecord(current) && isRecord(next);
    if (!object && !(Array.isArray(current) && Array.isArray(next))) return JSON.stringify(next);

    const start = source.search(/\S/u);
    const end = source.trimEnd().length - 1;
    const inner = source.slice(start + 1, end);
    const elements = splitTopLevelElements(inner);
    const property = /^("(?:[^"\\]|\\.)*")\s*:\s*/u;
    const useIds = (key === 'captions' || key === 'emphasis_words')
        && [current, next].every(values => Array.isArray(values)
            && new Set(values.map(value => isRecord(value) && typeof value.id === 'string' ? value.id : undefined)).size
                === values.length && values.every(value => isRecord(value) && typeof value.id === 'string'));
    const entryKey = (value: unknown, index: number): string =>
        useIds ? (value as { id: string }).id : String(index);
    const existing = new Map(elements.map((element, index) => {
        const match = object ? property.exec(element.text)! : undefined;
        const prefix = match?.[0] ?? '';
        const name = match ? JSON.parse(match[1]) as string : entryKey((current as unknown[])[index], index);
        return [name, { element, index, prefix }] as const;
    }));
    const entries: Array<[string, unknown]> = object
        ? [...new Set([...existing.keys(), ...Object.keys(next as RecordValue)])]
            .filter(name => Object.prototype.hasOwnProperty.call(next, name))
            .map(name => [name, (next as RecordValue)[name]])
        : (next as unknown[]).map((value, index) => [entryKey(value, index), value]);
    const currentValues = object ? current as RecordValue
        : Object.fromEntries((current as unknown[]).map((value, index) => [entryKey(value, index), value]));

    const trailing = elements.length ? inner.slice(elements[elements.length - 1].end) : inner;
    const leading = elements.length ? inner.slice(0, elements[0].start) : trailing.includes('\n') ? `${trailing}  ` : trailing;
    const separator = elements.length > 1 ? inner.slice(elements[0].end, elements[1].start) : `,${leading}`;
    const colon = object && elements.length ? property.exec(elements[0].text)![0].replace(/^"(?:[^"\\]|\\.)*"/u, '') : ': ';
    let result = '';
    for (const [index, [name, value]] of entries.entries()) {
        const previous = existing.get(name);
        result += index === 0 ? leading : previous && previous.index > 0
            ? inner.slice(elements[previous.index - 1].end, previous.element.start) : separator;
        if (previous) {
            result += previous.prefix + renderValue(previous.element.text.slice(previous.prefix.length), currentValues[name], value,
                object ? name : undefined);
        } else {
            result += (object ? JSON.stringify(name) + colon : '') + JSON.stringify(value);
        }
    }
    return source.slice(0, start + 1) + result + trailing + source.slice(end);
}

/** Merge only the emphasis entries changed by this write, using their stable IDs. */
function mergeEmphasis(base: unknown, wanted: unknown, latest: unknown, conflict: ConflictError): unknown {
    if (isDeepStrictEqual(base, wanted)) return latest;
    // Validate the shape only when we need to merge two competing changes.
    if (isDeepStrictEqual(base, latest) || isDeepStrictEqual(wanted, latest)) return wanted;
    const before = rowsById(base ?? [], conflict);
    const next = rowsById(wanted ?? [], conflict);
    const current = rowsById(latest ?? [], conflict);
    const order = [...current.keys()];
    let previous: string | undefined;
    for (const [id, entry] of next) {
        const original = before.get(id);
        const existing = current.get(id);
        if (!isDeepStrictEqual(original, entry)) {
            // Word and timing describe the same range. Merging individual
            // fields from two versions could create an invalid interval.
            if (!isDeepStrictEqual(original, existing) && !isDeepStrictEqual(entry, existing)) throw conflict;
            current.set(id, entry);
            if (!existing) order.splice(previous === undefined ? 0 : order.indexOf(previous) + 1, 0, id);
        }
        if (current.has(id)) previous = id;
    }
    for (const [id, entry] of before) {
        if (next.has(id)) continue;
        const existing = current.get(id);
        if (existing && !isDeepStrictEqual(entry, existing)) throw conflict;
        current.delete(id);
    }
    const merged = order.filter(id => current.has(id)).map(id => current.get(id));
    return merged.length || wanted !== undefined ? merged : undefined;
}

/** Compare changes by cue ID. The caller can rerun an operation or use the merged snapshot. */
export function rebaseCaptionSource(base: string, wanted: string, latest: string, name: string,
    replayOperation = false): string {
    const conflict = new ConflictError([name]);
    const { captions: baseCues, ...baseRoot } = captionDocument(base);
    const { captions: wantedCues, ...wantedRoot } = captionDocument(wanted);
    const { captions: latestCues, ...latestRoot } = captionDocument(latest);
    const before = rowsById(baseCues, conflict);
    const next = rowsById(wantedCues, conflict);
    const current = rowsById(latestCues, conflict);
    const merged = new Map(current);
    for (const id of new Set([...before.keys(), ...next.keys()])) {
        const original = before.get(id);
        const intended = next.get(id);
        const existing = current.get(id);
        if (original && intended && existing) assertCueDependencies(original, intended, existing, conflict);
        if (!original && intended && existing && !isDeepStrictEqual(intended, existing)) throw conflict;
        const value = mergeValue(original, intended, existing, conflict);
        if (value === undefined) merged.delete(id);
        else merged.set(id, value as RecordValue);
    }
    const beforeIds = [...before.keys()];
    const nextIds = [...next.keys()];
    const currentIds = [...current.keys()];
    let order = currentIds;
    if (!isDeepStrictEqual(beforeIds, nextIds)) {
        if (!replayOperation && !isDeepStrictEqual(beforeIds, currentIds)
            && !isDeepStrictEqual(nextIds, currentIds)) throw conflict;
        order = [...nextIds, ...currentIds.filter(id => !next.has(id))];
    }
    const { emphasis_words: baseEmphasis, ...baseProperties } = baseRoot;
    const { emphasis_words: wantedEmphasis, ...wantedProperties } = wantedRoot;
    const { emphasis_words: latestEmphasis, ...latestProperties } = latestRoot;
    const root = mergeRecord(baseProperties, wantedProperties, latestProperties, conflict);
    const emphasis = mergeEmphasis(baseEmphasis, wantedEmphasis, latestEmphasis, conflict);
    if (emphasis !== undefined) root.emphasis_words = emphasis;
    const captions = order.filter(id => merged.has(id)).map(id => merged.get(id));
    if (replayOperation) return latest;
    if (latest.trimStart().startsWith('[')) {
        const array = renderValue(latest, latestCues, captions, 'captions');
        if (Object.keys(root).length === 0) return array;
        const start = array.search(/\S/u);
        const end = array.trimEnd().length;
        return array.slice(0, start) + JSON.stringify(root).slice(0, -1) + ',"captions":'
            + array.slice(start, end) + '}' + array.slice(end);
    }
    return renderValue(latest, { ...latestRoot, captions: latestCues }, { ...root, captions });
}
