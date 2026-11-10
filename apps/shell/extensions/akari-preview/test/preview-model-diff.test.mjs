import assert from 'node:assert/strict';
import test from 'node:test';

import {
    classifyPreviewModelUpdate,
    isOverlayOnlyPreviewModelUpdate,
    isPreviewModelResourceChange,
    previewModelUpdateAction
} from '../lib/common/preview-model-diff.js';

const base = () => ({
    sourceUris: ['main=file:///project/source.mp4'],
    assetUris: ['file:///project/layer.mov', 'file:///project/bgm.wav'],
    overlayUris: ['file:///project/overlay.html'],
    output: { width: 1920, height: 1080, fps: 30 },
    overlayRuntimeAssets: ['three', 'three-text', 'three-runtime', 'runtime', 'interaction', 'css', 'kernel', 'font'],
    captions: [{ id: 'c1', start: 0, end: 1, text: 'before' }],
    summary: {
        output: { width: 1920, height: 1080, fps: 30 },
        overlays: [{ id: 'title', html: '<div>title</div>' }],
        indicators: [],
        cuts: [{ src: 'main', in: 0, out: 5, at: 0, track: 0, opacity: 1 }],
        layers: [{ id: 'pip', src: 'stream://layer', kind: 'video', isImage: false, proxyMissing: false,
            t: 0, duration: 5, track: 0, transform: { x: 0, y: 0, scale: 1 }, opacity: 1 }],
        audio: { bgm: { src: 'stream://bgm', gainDb: -8 }, sfx: [], narration: [] },
        tracks: { cuts: [{}], layers: [{}], audio: [{}] },
        timelineTracks: [{ kind: 'cuts', ref: 0 }, { kind: 'layers', ref: 0 }]
    }
});

test('初回だけは全再構築になる', () => {
    assert.equal(classifyPreviewModelUpdate(undefined, base()), 'rebuild');
});

test('同一モデルは更新メッセージも不要になる', () => {
    const model = base();
    assert.equal(classifyPreviewModelUpdate(model, structuredClone(model)), 'none');
});

test('cut/layer の時刻・track・transform・opacity・crop と tracks/audio 配置は差分更新になる', () => {
    const previous = base();
    const next = structuredClone(previous);
    Object.assign(next.summary.cuts[0], { in: 1, out: 7, at: 2, track: 2, opacity: 0.7,
        transform: { x: 20, y: -10, scale: 1.2 } });
    Object.assign(next.summary.layers[0], { t: 3, duration: 2, track: 4, opacity: 0.5,
        transform: { x: 100, y: 40, scale: 0.8 }, crop: { x: 0.1, y: 0.2, w: 0.7, h: 0.6 } });
    next.summary.timelineTracks.reverse();
    next.summary.tracks.layers[0].hidden = true;
    next.summary.audio.bgm.gainDb = -12;
    next.summary.audio.sfx.push({ id: 'hit', src: 'stream://bgm', t: 4, track: 1, gainDb: -3 });
    assert.equal(classifyPreviewModelUpdate(previous, next), 'incremental');
});

test('ソース URI の追加は差分、削除・既存行の変更・出力条件の変更は全再構築になる', () => {
    const previous = base();
    const added = structuredClone(previous);
    added.sourceUris.push('alt=file:///project/alt.mp4');
    assert.equal(classifyPreviewModelUpdate(previous, added), 'incremental');
    for (const mutate of [
        model => model.sourceUris.pop(),
        model => { model.sourceUris[0] = 'main=file:///project/replaced.mp4'; },
        model => { model.output.fps = 60; },
        model => { model.output.width = 1080; },
        model => { model.overlayRuntimeAssets[3] = 'runtime-v2'; }
    ]) {
        const previous = base();
        const next = structuredClone(previous);
        mutate(next);
        assert.equal(classifyPreviewModelUpdate(previous, next), 'rebuild');
    }
});

test('参照資産、cut source、layer DOM 構造の変更は全再構築になる', () => {
    for (const mutate of [
        model => model.assetUris.push('file:///project/new.wav'),
        model => { model.captions[0].text = 'after'; },
        model => { model.summary.cuts[0].src = 'alternate'; },
        model => { model.summary.layers[0].src = 'stream://replacement'; },
        model => { model.summary.layers[0].id = 'replacement'; }
    ]) {
        const previous = base();
        const next = structuredClone(previous);
        mutate(next);
        assert.equal(classifyPreviewModelUpdate(previous, next), 'rebuild');
    }
});

test('overlay の html / transform / keyframes / opacity 変更は再 mount 用の差分更新になる', () => {
    for (const mutate of [
        model => { model.summary.overlays[0].html = '<div>changed</div>'; },
        model => { model.summary.overlays[0].transform = { x: 40 }; },
        model => { model.summary.overlays[0].keyframes = [{ t: 0 }, { t: 30, transform: { x: 100 } }]; },
        model => { model.summary.overlays[0].opacity = 0.5; }
    ]) {
        const previous = base();
        const next = structuredClone(previous);
        mutate(next);
        assert.equal(classifyPreviewModelUpdate(previous, next), 'incremental');
        assert.equal(isOverlayOnlyPreviewModelUpdate(previous, next), true);
    }
});

test('overlay と media summary が同時に変わる更新は frame-engine の overlay-only 更新ではない', () => {
    const previous = base();
    const next = structuredClone(previous);
    next.summary.overlays[0].keyframes = [{ t: 0 }, { t: 30 }];
    next.summary.cuts[0].at = 2;
    assert.equal(classifyPreviewModelUpdate(previous, next), 'incremental');
    assert.equal(isOverlayOnlyPreviewModelUpdate(previous, next), false);
});

test('mask の追加・変更・削除は audio / overlay のみと判定せず frame-engine 再構築経路へ送る', () => {
    for (const [before, after] of [
        [undefined, 'stream://maskgrad'],
        ['stream://maskgrad', 'stream://maskalt'],
        ['stream://maskgrad', undefined]
    ]) {
        const previous = base();
        // Both mask assets may already be retained by other layers, so URI sets can stay unchanged.
        previous.assetUris.push('file:///project/maskgrad.mp4', 'file:///project/maskalt.mp4');
        if (before) previous.summary.layers[0].mask = before;
        const next = structuredClone(previous);
        if (after) next.summary.layers[0].mask = after;
        else delete next.summary.layers[0].mask;
        next.summary.audio.bgm.gainDb = -12;
        next.summary.overlays[0].html = '<div>changed</div>';
        const kind = classifyPreviewModelUpdate(previous, next);
        assert.equal(kind, 'incremental');
        assert.equal(isOverlayOnlyPreviewModelUpdate(previous, next), false);
        assert.equal(previewModelUpdateAction(kind, true), 'frame-engine-incremental');
    }
});

test('frame-engine 有効時の incremental は再構築ではなく差分メッセージ経路へ入る', () => {
    assert.equal(previewModelUpdateAction('incremental', true), 'frame-engine-incremental');
    assert.equal(previewModelUpdateAction('incremental', false), 'legacy-incremental');
    assert.equal(previewModelUpdateAction('none', true), 'none');
    assert.equal(previewModelUpdateAction('rebuild', true), 'rebuild');
});

test('overlay と audio の揮発計測値だけが変わる更新は frame-engine でも差分適用できる', () => {
    const previous = base();
    previous.summary.audio.embeddedSpeech = [{
        id: 'voice', sidecar: { path: 'stream://voice', durationSec: 5, bytes: 1024, generatedMs: 71 }
    }];
    const next = structuredClone(previous);
    next.summary.overlays[0].keyframes = [{ t: 0 }, { t: 30, transform: { x: 200 } }];
    next.summary.audio.embeddedSpeech[0].sidecar.generatedMs = 159;
    assert.equal(classifyPreviewModelUpdate(previous, next), 'incremental');
    assert.equal(isOverlayOnlyPreviewModelUpdate(previous, next), true);
});

test('motion 袋 URI はモデル資源として forceRebuild 対象から除外する', () => {
    const motionKeys = new Set(['file:///project/motion/s01.json']);
    const motionSuffixes = new Set(['/motion/s01.json']);
    assert.equal(isPreviewModelResourceChange(
        'file:///project/motion/s01.json', '/motion/s01.json',
        'file:///project/edit.json', '/edit.json', motionKeys, motionSuffixes
    ), true);
    assert.equal(isPreviewModelResourceChange(
        'file:///project/overlays/card.html', '/overlays/card.html',
        'file:///project/edit.json', '/edit.json', motionKeys, motionSuffixes
    ), false);
});

test('assetUris / overlayUris は登録順が違っても同じ資源集合なら変更扱いにしない（並列解決で順序が揺れる）', () => {
    const previous = base();
    const next = {
        ...base(),
        assetUris: [...base().assetUris].reverse(),
        overlayUris: [...base().overlayUris].reverse()
    };
    assert.equal(classifyPreviewModelUpdate(previous, next), 'none');
    const changed = { ...base(), assetUris: [...base().assetUris, 'file:///project/new.mov'] };
    assert.notEqual(classifyPreviewModelUpdate(previous, changed), 'none');
});

test('removing and reordering retained media layers updates incrementally', () => {
    const previous = base();
    previous.summary.layers.push({ ...previous.summary.layers[0], id: 'second', src: 'stream://second' });
    previous.assetUris.push('file:///project/second.mov');
    previous.summary.tree = [{ id: 'pip' }, { id: 'second' }];
    previous.summary.canvasDropTargets = ['pip', 'second'];
    previous.summary.indicators = ['two layers'];
    const reordered = structuredClone(previous);
    reordered.summary.layers.reverse();
    reordered.summary.itemStackZ = { pip: 2, second: 1 };
    reordered.summary.trackStackZ = { V1: 2, V2: 1 };
    assert.equal(classifyPreviewModelUpdate(previous, reordered), 'incremental');
    const removed = structuredClone(previous);
    removed.summary.layers.shift();
    removed.assetUris.shift();
    removed.summary.tree.shift();
    removed.summary.canvasDropTargets.shift();
    removed.summary.indicators = ['one layer'];
    assert.equal(classifyPreviewModelUpdate(previous, removed), 'incremental');
    const replaced = structuredClone(previous);
    replaced.summary.layers[0].src = 'stream://other';
    assert.equal(classifyPreviewModelUpdate(previous, replaced), 'rebuild');
});

test('deleting the final HTML overlay stays incremental while deleting a base cut rebuilds', () => {
    const previous = base();
    const withoutOverlay = structuredClone(previous);
    withoutOverlay.summary.overlays = [];
    withoutOverlay.overlayUris = [];
    assert.equal(classifyPreviewModelUpdate(previous, withoutOverlay), 'incremental');
    const withoutCut = structuredClone(previous);
    withoutCut.summary.cuts = [];
    assert.equal(classifyPreviewModelUpdate(previous, withoutCut), 'rebuild');
});

// 仮枠の移動・リサイズは slot.frame だけが変わる更新。再構築すると webview の選択状態が消えるため、
// 実際の v2 summary（placeholderTracks つき）の差分が増分になることを実関数で固定する。
const slotModel = () => {
    const model = base();
    model.summary.editVersion = 2;
    model.summary.placeholderTracks = [{
        id: 't-slots', lane: 'visual', z: 2,
        items: [{ id: 'slot-a', name: 'Alpha', at: 30, duration: 90,
            source: { kind: 'slot', standin: 'assets/standin.png', slot: { intent: 'intro', frame: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } } } }]
    }];
    model.summary.placeholderTrackScopes = { 't-slots': { scope: 'layers', ref: 3 } };
    model.summary.slotStandinUrls = { 'assets/standin.png': 'http://127.0.0.1:1/standin.png' };
    return model;
};

test('slot.frame だけが変わる更新は増分で、再構築しない', () => {
    const previous = slotModel();
    const next = structuredClone(previous);
    next.summary.placeholderTracks[0].items[0].source.slot.frame = { x: 0.3, y: 0.2, w: 0.5, h: 0.5 };
    assert.equal(classifyPreviewModelUpdate(previous, next), 'incremental');
    assert.equal(previewModelUpdateAction('incremental', true), 'frame-engine-incremental');
});

test('仮枠の追加・削除・尺の変更・段の隠し直しも増分になる', () => {
    const previous = slotModel();
    const added = structuredClone(previous);
    added.summary.placeholderTracks[0].items.push({ id: 'slot-b', name: 'Beta', at: 0, duration: 30,
        source: { kind: 'slot', slot: { intent: 'outro' } } });
    assert.equal(classifyPreviewModelUpdate(previous, added), 'incremental');
    assert.equal(classifyPreviewModelUpdate(added, previous), 'incremental');
    const longer = structuredClone(previous);
    longer.summary.placeholderTracks[0].items[0].duration = 120;
    assert.equal(classifyPreviewModelUpdate(previous, longer), 'incremental');
    const hidden = structuredClone(previous);
    hidden.summary.placeholderTracks[0].hidden = true;
    assert.equal(classifyPreviewModelUpdate(previous, hidden), 'incremental');
});

test('仮枠の差分がなければ none、出力設定が変われば従来どおり再構築', () => {
    const previous = slotModel();
    assert.equal(classifyPreviewModelUpdate(previous, structuredClone(previous)), 'none');
    const resized = structuredClone(previous);
    resized.output = { width: 1280, height: 720, fps: 30 };
    assert.equal(classifyPreviewModelUpdate(previous, resized), 'rebuild');
});
