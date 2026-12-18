import { isDeepStrictEqual } from 'util';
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
    const root = mergeRecord(baseRoot, wantedRoot, latestRoot, conflict);
    const captions = order.filter(id => merged.has(id)).map(id => merged.get(id));
    return `${JSON.stringify(latest.trimStart().startsWith('[') && Object.keys(root).length === 0
        ? captions : { ...root, captions }, null, 2)}\n`;
}
