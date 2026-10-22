// Station 8-h: group の子 media が cuts の通し番号を消費しても、タイムラインの
// cutItemIds が互換ビュー view.cuts と 1:1 の密な配列になることを固定する。
// fixture は当該プロジェクトの構造だけを写した架空パス（12 トラック・cuts 3 件・
// group の子 media 11 件）。実パス・実名は使わない。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { createRequire } from 'node:module';
import { computeCutTrackSegments, projectLegacyEdit, readInternalEdit } from '@akari-video/edit-store';

const require = createRequire(import.meta.url);
const { computeCutBoundaryCandidates } = require('../lib/common/cut-boundaries.js');
const { buildSlotItem, insertSlotItem, nextSlotItemId } = require('../lib/common/slot-creation.js');

const fixture = JSON.parse(readFileSync(
    new URL('./fixtures/group-media-cuts/edit.json', import.meta.url), 'utf8'));

// ウィジェット本体は Theia の widget なので、対象メソッドだけを transpile して
// メソッド単体の振る舞いを確かめる（既存の widget AST テストと同じ作法）。
const widgetSource = ts.createSourceFile('widget.ts',
    readFileSync(new URL('../src/browser/akari-annotations-widget.ts', import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest, true);
const widgetClass = widgetSource.statements.find(node => ts.isClassDeclaration(node)
    && node.name?.text === 'AkariAnnotationsWidget');
const widgetMethod = name => {
    const member = widgetClass?.members.find(node => node.name?.getText(widgetSource) === name);
    assert.ok(member, `AkariAnnotationsWidget.${name} が見つかりません`);
    return member;
};
const harnessCode = ts.transpileModule(`class Harness {
    ${widgetMethod('cutItemIdsFor').getText(widgetSource)}
    ${widgetMethod('transitionBoundaryInputs').getText(widgetSource)}
}`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const Harness = new Function(`${harnessCode}\nreturn Harness;`)();

function readFixture(source = fixture) {
    const internal = readInternalEdit(JSON.stringify(source), { hasCaptions: false, captions: [] });
    return { internal, view: projectLegacyEdit(internal) };
}

test('fixture の前提: 12 トラック・cuts は 3 件で legacy.index は 0 / 12 / 13 と飛ぶ', () => {
    const { internal, view } = readFixture();
    assert.equal(internal.tracks.length, 12);
    assert.equal(view.cuts.length, 3);
    const topLevelCutIndexes = internal.tracks.flatMap(track => track.items)
        .filter(item => item.legacy.collection === 'cuts')
        .map(item => ({ id: item.id, index: item.legacy.index }));
    assert.deepEqual(topLevelCutIndexes, [
        { id: 'bg-dusk', index: 0 }, { id: 'frame-1', index: 12 }, { id: 'frame-2', index: 13 }
    ]);
    // group の子 11 件は通し番号を消費するが、互換ビューの cuts には出ない。
    const photos = internal.tracks.find(track => track.id === 'v-photos');
    const group = photos.items.find(item => item.id === 'g-1');
    assert.equal(group.children.length, 11);
    // 子は通し番号を消費している（1..11）が、互換ビューの cuts には 1 件も出ない。
    assert.deepEqual(group.children.map(child => child.legacy.index), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.ok(group.children.every(child => child.legacy.collection === 'cuts'));
    assert.deepEqual(view.cuts.map(cut => cut.at), [0, 6, 8]);

    // 通し番号をそのまま添字にすると疎になる（旧実装の再現）。
    const sparse = [];
    for (const track of internal.tracks) for (const item of track.items) {
        if (item.legacy.collection === 'cuts') sparse[item.legacy.index] = item.id;
    }
    assert.equal(sparse.length, 14);
    assert.equal(1 in sparse, false);
    assert.equal(sparse[12], 'frame-1');
});

test('cutItemIds は互換ビュー view.cuts と同じ並びの密な配列になる', () => {
    const { internal, view } = readFixture();
    const context = new Harness();
    const ids = context.cutItemIdsFor(internal, view);
    assert.equal(ids.length, view.cuts.length);
    assert.deepEqual(ids, ['bg-dusk', 'frame-1', 'frame-2']);
    assert.ok(ids.every(Boolean));

    // 遷移境界の入力も同じ添字で itemId が埋まり、描画経路が throw しない。
    context.cutItemIds = ids;
    context.segments = computeCutTrackSegments(view.cuts)
        .map(segment => ({ ...segment, tlStart: segment.at, tlEnd: segment.end }));
    context.isTrackLocked = () => false;
    context.trackIdOfItem = () => 'v-photos';
    context.unsupportedTransitionTrack = () => undefined;
    const inputs = context.transitionBoundaryInputs();
    assert.equal(inputs.length, 3);
    assert.deepEqual(inputs.map(input => input.itemId), ids);
    const candidates = computeCutBoundaryCandidates(inputs, 30, 1);
    assert.equal(candidates.length, 2);
    assert.deepEqual(candidates.map(candidate => candidate.ref), [
        { earlierItemId: 'bg-dusk', laterItemId: 'frame-1' },
        { earlierItemId: 'frame-1', laterItemId: 'frame-2' }
    ]);
});

test('対応の取れないクリップがあっても境界入力は throw せず、そのクリップだけ落とす', () => {
    const { view } = readFixture();
    const context = new Harness();
    context.cutItemIds = ['bg-dusk', 'frame-2'];
    context.segments = computeCutTrackSegments(view.cuts)
        .map(segment => ({ ...segment, tlStart: segment.at, tlEnd: segment.end }));
    context.isTrackLocked = () => false;
    context.trackIdOfItem = () => 'v-photos';
    context.unsupportedTransitionTrack = () => undefined;
    const inputs = context.transitionBoundaryInputs();
    assert.equal(inputs.length, 2);
    assert.deepEqual(inputs.map(input => input.itemId), ['bg-dusk', 'frame-2']);
});

test('「＋ 仮枠」を 1 件置いても cutItemIds は密なまま（slot は items 扱い）', () => {
    const { internal, view } = readFixture();
    const context = new Harness();
    const before = context.cutItemIdsFor(internal, view);

    const document = structuredClone(fixture);
    const slot = buildSlotItem({
        route: 'undecided', id: nextSlotItemId(document), at: 300, duration: 60
    });
    const { doc: withSlot } = insertSlotItem(document, slot);
    const after = readFixture(withSlot);
    assert.equal(after.view.cuts.length, 3);
    const afterIds = context.cutItemIdsFor(after.internal, after.view);
    assert.equal(afterIds.length, after.view.cuts.length);
    assert.deepEqual(afterIds, before);
    assert.equal(afterIds.includes(slot.id), false);
    const placed = after.internal.tracks.flatMap(track => track.items)
        .find(item => item.id === slot.id);
    assert.ok(placed);
    assert.equal(placed.source.kind, 'placeholder');
    assert.equal(placed.legacy.collection, 'items');
});
