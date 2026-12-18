import { writeCaptionSnapshot } from '../lib/browser/caption-snapshot-write.js';
import { projectFileContentHash } from '@akari-video/edit-store/lib/caption-hash';
import { setLanguage, t as annotationT, setLanguage as setAnnotationLanguage } from '@akari-video/i18n';
import * as annotationI18n from '@akari-video/i18n';
import { readInspectorSource } from './helpers/inspector-source.mjs';
import './timeline-harness-dependencies.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';




import { parsePreviewCaptions } from '../../akari-preview/lib/browser/akari-preview-captions.js';


import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { after as resetLanguageAfter } from 'node:test';
setLanguage('ja');
resetLanguageAfter(() => setLanguage(undefined));
const { CAPTION_WORD_STYLES, CAPTION_EMPHASIS_STYLES, readCaptionMotionCue, captionWordStyleWrite, readCaptionBagMotionContext, readOwnerMotion, upsertCaptionEmphasis, upsertCaptionKaraoke } = await import('../lib/browser/inspector/caption-motion-document.js');
const { captionMotionComboWrites } = await import('../lib/browser/inspector/caption-motion-cards.js');
const { withCaptionMultiTargets } = await import('../lib/browser/inspector/caption-multi-targets.js');
const { replaceMyStylePartsInSource } = await import('../lib/browser/my-style-look.js');
const { CAPTION_BAG_MOTION_SECTION } = await import('../lib/browser/inspector/sections/caption-sections.js');
const { AkariEditHistoryService } = await import('../lib/browser/akari-edit-history-service.js');


const ja = JSON.parse(readFileSync(new URL('../../../../../packages/i18n/locales/ja/annotations.json', import.meta.url), 'utf8'));
setAnnotationLanguage('ja');
globalThis.t = annotationT;
globalThis.i18n_1 = annotationI18n;
test.beforeEach(() => { setAnnotationLanguage('ja'); globalThis.t = annotationT; globalThis.i18n_1 = annotationI18n; });
test.after(() => { setAnnotationLanguage(undefined); delete globalThis.t; delete globalThis.i18n_1; });

const cue = { id: 'c-0001', start: 1, end: 3, text: 'とても良い', speaker: null, sourceRef: null,
    edited: false, src: 'main', words: [
        { start: 1.1, end: 1.5, text: 'とても' }, { start: 1.5, end: 2.1, text: '良い' }
    ] };

test('語の表示 4 種と強調 9 種は描画側の語彙に一致する', () => {
    assert.deepEqual(CAPTION_WORD_STYLES.map(item => item.id), ['karaoke', 'pop', 'reveal', 'reveal-word']);
    assert.deepEqual(CAPTION_EMPHASIS_STYLES.map(item => item.id), [
        'one-char-bang', 'one-char-jumble', 'size-pulse', 'color-accent', 'color-only',
        'outline-bold', 'danger', 'positive', 'highlight'
    ]);
});

test('語チップは字幕の words[] の実測 source 秒を使い、配列ルートを object に包む', () => {
    const source = JSON.stringify([cue]);
    assert.deepEqual(readCaptionMotionCue(source, cue.id).words, cue.words);
    const result = JSON.parse(upsertCaptionEmphasis(source, cue.id, 1, 'danger'));
    assert.deepEqual(result.captions, [cue]);
    assert.deepEqual(result.emphasis_words, [{ id: 'e-0001', word: '良い',
        t_start: 1.5, t_end: 2.1, src: 'main', emotion: 'anger', style_hint: 'danger' }]);
});

test('同じ語の強調は上書きし、無関係の強調と既存 id を保つ', () => {
    const existing = { id: 'e-0003', word: '別の語', t_start: 5, t_end: 6,
        emotion: 'joy', style_hint: 'positive' };
    const source = JSON.stringify({ default_text_style: { color: '#ffffff' },
        captions: [cue], emphasis_words: [existing] });
    const first = upsertCaptionEmphasis(source, cue.id, 0, 'one-char-jumble');
    const second = JSON.parse(upsertCaptionEmphasis(first, cue.id, 0, 'highlight'));
    assert.equal(second.emphasis_words.length, 2);
    assert.deepEqual(second.emphasis_words[0], existing);
    assert.equal(second.emphasis_words[1].id, 'e-0001');
    assert.equal(second.emphasis_words[1].style_hint, 'highlight');
    assert.deepEqual(second.default_text_style, { color: '#ffffff' });
});

test('words[] の無い字幕と output 時刻の字幕では強調を書かない', () => {
    assert.throws(() => upsertCaptionEmphasis(JSON.stringify([{ ...cue, words: [] }]), cue.id, 0, 'positive'), /語/u);
    assert.throws(() => upsertCaptionEmphasis(JSON.stringify([{ ...cue, time_domain: 'output' }]),
        cue.id, 0, 'positive'), /source/u);
});

test('袋の尺は fps に関係なく v2 のフレーム値で読み、組は字幕 animation に書く', () => {
    const edit = JSON.stringify({ output: { fps: 24 }, tracks: [{ id: 't1', items: [{ id: 'bag-1',
        duration: 72, motion: { loop: { preset: 'blink', period: 60 } }, source: { kind: 'captions' } }] }] });
    const owner = readOwnerMotion(edit, 'bag-1', 2);
    assert.equal(owner.durationFrames, 72);
    const requests = captionMotionComboWrites(cue.id, 'smart');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].kind, 'caption-style-my-style');
    assert.equal(requests[0].id, cue.id);
    assert.deepEqual(requests[0].value.parts[0].animation, {
        in: { id: 'slide-up', duration_sec: .4 },
        out: { id: 'slide-up', duration_sec: .27 },
        loop: { id: 'float', duration_sec: 3 }
    });
    assert.deepEqual(owner.motion, { loop: { preset: 'blink', period: 60 } });
});

test('袋の複数行へ組を一度で書き、袋の motion を残したまま一手で戻す', async () => {
    const edit = { tracks: [{ items: [{ id: 'bag-1', source: { kind: 'captions' },
        motion: { in: { preset: 'fade', duration: 12 } } }] }] };
    const before = JSON.stringify({ captions: [
        { id: 'c-1', text_style: { color: '#ffffff' } },
        { id: 'c-2', text_style: { animation: { out: { id: 'pop' } } } }
    ] });
    const request = withCaptionMultiTargets(captionMotionComboWrites('c-1', 'smart')[0],
        [{ kind: 'caption', id: 'c-1' }, { kind: 'caption', id: 'c-2' }]);
    assert.deepEqual(request.targets.map(target => target.id), ['c-1', 'c-2']);
    let source = replaceMyStylePartsInSource(before, request.targets.map(target => target.id),
        request.value.parts, { motionDelta: request.value.multi_motion_delta });
    const rows = JSON.parse(source).captions;
    assert.deepEqual(rows.map(row => row.text_style.animation.in.id), ['slide-up', 'slide-up']);
    assert.deepEqual(rows.map(row => row.text_style.animation.loop.id), ['float', 'float']);
    assert.deepEqual(edit.tracks[0].items[0].motion, { in: { preset: 'fade', duration: 12 } });
    const history = new AkariEditHistoryService();
    history.push({ label: '字幕の動きを変更', undo: async () => { source = before; },
        redo: async () => { source = replaceMyStylePartsInSource(before,
            request.targets.map(target => target.id), request.value.parts,
            { motionDelta: request.value.multi_motion_delta }); } });
    await history.undo();
    assert.equal(source, before);
    assert.equal(history.canUndo, false);
});

test('組を書いた字幕は出力プレビューのパーサでも各行の登場と退場を読める', () => {
    const before = JSON.stringify({ captions: [
        { id: 'c-1', start: 0, end: 1, text: '一行目' },
        { id: 'c-2', start: 1, end: 2, text: '二行目' }
    ] });
    const request = withCaptionMultiTargets(captionMotionComboWrites('c-1', 'smart')[0],
        [{ kind: 'caption', id: 'c-1' }, { kind: 'caption', id: 'c-2' }]);
    const after = replaceMyStylePartsInSource(before, request.targets.map(target => target.id),
        request.value.parts, { motionDelta: request.value.multi_motion_delta });
    const parsed = parsePreviewCaptions(after);
    assert.deepEqual(parsed.map(row => [row.textStyle.animation.in.id, row.textStyle.animation.out.id]), [
        ['slide-up', 'slide-up'], ['slide-up', 'slide-up']
    ]);
});

test('字幕袋の対象は exclude を除いた全行で、共通 animation を行から読む', () => {
    const edit = JSON.stringify({ tracks: [{ items: [{ id: 'bag', source: {
        kind: 'captions', exclude: ['c-3'] }, motion: { in: { preset: 'fade', duration: 12 } }
    }] }] });
    const captions = JSON.stringify({ captions: [
        { id: 'c-1', start: 0, end: 1, text: '一', text_style: { animation: { in: { id: 'wipe-right' } } } },
        { id: 'c-2', start: 1, end: 2, text: '二', text_style: { animation: { in: { id: 'wipe-right' } } } },
        { id: 'c-3', start: 2, end: 3, text: '三' }
    ] });
    const context = readCaptionBagMotionContext(edit, captions, 'bag');
    assert.deepEqual(context.ids, ['c-1', 'c-2']);
    assert.equal(context.snapshot.textStyle.animation.in.id, 'wipe-right');
    assert.equal(context.snapshot.animatorOwner.id, 'bag');
});

test('袋を選んだ動きパネルは全行に一書き込み・一履歴で当て、Undo で全行を戻す', async () => {
    class Element {
        constructor(tag) {
            this.tag = tag; this.children = []; this.dataset = {}; this.attributes = {};
            this.events = {}; this.style = { setProperty() {} };
        }
        appendChild(child) { this.children.push(child); }
        append(...children) { children.forEach(child => this.appendChild(child)); }
        replaceChildren(...children) { this.children = children; }
        setAttribute(key, value) { this.attributes[key] = value; }
        getAttribute(key) { return this.attributes[key]; }
        addEventListener(key, callback) { this.events[key] = callback; }
        querySelectorAll() { return this.children.flatMap(child => [child, ...child.querySelectorAll()]); }
    }
    const previousDocument = globalThis.document;
    const previousWindow = globalThis.window;
    globalThis.document = { createElement: tag => new Element(tag) };
    globalThis.window = { dispatchEvent: () => {} };
    try {
        const edit = JSON.stringify({ tracks: [{ items: [{ id: 'bag', source: { kind: 'captions', exclude: ['c-3'] },
            motion: { in: { preset: 'fade', duration: 12 } } }] }] });
        let captions = JSON.stringify({ captions: [
            { id: 'c-1', start: 0, end: 1, text: '一' },
            { id: 'c-2', start: 1, end: 2, text: '二' },
            { id: 'c-3', start: 2, end: 3, text: '三' }
        ] });
        const before = captions;
        const history = new AkariEditHistoryService();
        let writes = 0;
        const section = CAPTION_BAG_MOTION_SECTION(
            async () => readCaptionBagMotionContext(edit, captions, 'bag'),
            async request => {
                writes++;
                const previous = captions;
                captions = replaceMyStylePartsInSource(captions, request.targets.map(target => target.id),
                    request.value.parts, { motionDelta: request.value.multi_motion_delta });
                const next = captions;
                history.push({ label: '字幕の動きを変更', undo: async () => { captions = previous; },
                    redo: async () => { captions = next; } });
                return { ok: true };
            }, () => ({ loadCue: async () => ({ id: 'c-1', words: [] }) }));
        const host = section.body();
        host.isConnected = true;
        await Promise.resolve();
        const smart = host.querySelectorAll().find(node => node.dataset.motionKind === 'combo'
            && node.dataset.motionId === 'smart');
        assert.ok(smart);
        smart.events.click();
        await Promise.resolve();
        assert.equal(writes, 1);
        assert.deepEqual(JSON.parse(captions).captions.map(row => row.text_style?.animation?.in?.id),
            ['slide-up', 'slide-up', undefined]);
        assert.deepEqual(JSON.parse(edit).tracks[0].items[0].motion,
            { in: { preset: 'fade', duration: 12 } });
        await history.undo();
        assert.equal(captions, before);
        assert.equal(history.canUndo, false);
    } finally {
        if (previousDocument === undefined) delete globalThis.document;
        else globalThis.document = previousDocument;
        if (previousWindow === undefined) delete globalThis.window;
        else globalThis.window = previousWindow;
    }
});

test('語の時刻がない行はカラオケ・ポップ・1 語ずつの書き込み対象から除外する', () => {
    const source = JSON.stringify({ captions: [
        { ...cue, id: 'timed' }, { ...cue, id: 'untimed-1', words: [] },
        { ...cue, id: 'untimed-2', words: [] }
    ] });
    for (const style of ['karaoke', 'pop', 'reveal-word']) {
        const result = captionWordStyleWrite(source, ['timed', 'untimed-1', 'untimed-2'], style);
        assert.equal(result.applied, 1);
        assert.equal(result.skipped, 2);
        assert.deepEqual(JSON.parse(result.source).captions.map(row => row.style), [style, undefined, undefined]);
        assert.throws(() => captionWordStyleWrite(source, ['untimed-1', 'untimed-2'], style),
            /語の時刻がない字幕/u);
    }
    const karaoke = captionWordStyleWrite(source, ['timed', 'untimed-1'], 'karaoke', { fill: 'char' });
    assert.equal(JSON.parse(karaoke.source).captions[1].text_style, undefined);
});

test('編集パネルは語の表示と強調の保存先、カラオケ未終了色を接続する', () => {
    const widget = readInspectorSource();
    const panel = readFileSync(new URL('../src/browser/inspector/caption-motion-panel.ts', import.meta.url), 'utf8');
    assert.match(widget, /layerAudioService\.setCaptionFields\(/u);
    assert.match(widget, /captionsSource = upsertCaptionEmphasis/u);
    assert.match(widget, /layerAudioService\.writeEditSnapshot\(/u);
    assert.match(panel, /kind: 'caption-style-color'/u);
    assert.match(panel, /inspector\.captionMotionPanel\.text\.colorCharactersEndedSinging/u);
    assert.match(panel, /inspector\.captionMotionPanel\.label\.perCharacter/u);
    assert.match(panel, /inspector\.captionMotionPanel\.action\.startPosition/u);
    assert.match(panel, /#fb923c.*#ffd94a.*#f87171.*#4ade80.*#60a5fa/u);
    assert.match(panel, /button\.akari-caption-motion-swatch\{[^}]*width:22px;height:22px/u);
    assert.match(panel, /button\.akari-caption-motion-swatch\[aria-pressed=[^\]]+\]\{outline:2px solid/u);
    assert.match(panel, /swatch\.className = 'akari-caption-motion-swatch'/u);
    assert.match(panel, /inspector\.captionMotionPanel\.text\.nowColorChangesWords/u);
    assert.match(panel, /setKaraoke\(\{ done_color: '#fb923c', fill: 'char' \}, true\)/u);
    assert.match(panel, /play\('karaoke', 'word-style'\)/u);
    assert.doesNotMatch(panel, /固定の黄色/u);
    assert.match(panel, /inspector\.captionMotionPanel\.error\.captionEmphasisRequiresWordTimingsWords/u);
    assert.match(panel, /inspector\.captionMotionPanel\.text\.noTimeWordsNoKaraokePopOne/u);
    const timelineWidget = readFileSync(new URL('../src/browser/akari-annotations-widget.ts', import.meta.url), 'utf8');
    assert.match(timelineWidget, /request\.path === 'motion'[\s\S]*?raw\.source\?\.kind === 'captions'[\s\S]*?t\('annotations\.timeline\.text\.pleaseChangeTheSubtitleMovementFromTheSettings'\)/u);
    assert.equal(ja['annotations.timeline.text.pleaseChangeTheSubtitleMovementFromTheSettings'], '字幕の動きは各行の設定から変更してください。');
});

test('inspector のカラオケは 1 操作 1 履歴で undo/redo でき、外部変更を拒否する', async () => {
    const source = readInspectorSource();
    const ast = ts.createSourceFile('inspector.ts', source, ts.ScriptTarget.Latest, true);
    const widget = ast.statements.find(node => ts.isClassDeclaration(node)
        && node.name?.text === 'AkariInspectorWidget');
    const method = widget.members.find(node => node.name?.getText(ast) === 'captionMotionServices');
    assert.ok(method);
    const compiled = ts.transpileModule(`class Harness { ${method.getText(ast)} }`, {
        compilerOptions: { target: ts.ScriptTarget.ES2021 }
    }).outputText;
    const Harness = new Function('readCaptionMotionCue', 'readOwnerMotion', 'upsertCaptionEmphasis', 'captionWordStyleWrite',
        'writeCaptionSnapshot', 'projectFileContentHash', `${compiled}; return Harness;`)(
        readCaptionMotionCue, readOwnerMotion, upsertCaptionEmphasis, captionWordStyleWrite,
        writeCaptionSnapshot, projectFileContentHash);
    const instance = new Harness();
    const root = { toString: () => 'project', resolve: name => ({ toString: () => `project/${name}` }) };
    let captionSource = JSON.stringify([cue]);
    const editSource = JSON.stringify({ output: { fps: 30 }, tracks: [{ items: [{ id: 'bag-1',
        duration: 60, source: { kind: 'captions' } }] }] });
    const calls = [];
    const renders = [];
    const pushed = [];
    instance.workspaceService = { tryGetRoots: () => [{ resource: root }] };
    instance.model = { snapshot: { kind: 'caption', id: cue.id } };
    instance.render = () => { renders.push(captionSource); };
    instance.history = new AkariEditHistoryService();
    instance.history.onDidPush(entry => pushed.push(entry));
    instance.fileService = { readFile: async uri => ({ value: {
        toString: () => uri.toString().endsWith('captions.json') ? captionSource : editSource
    } }) };
    instance.layerAudioService = {
        setCaptionFields: async request => { calls.push(['style', request]); return { committed: true }; },
        writeEditSnapshot: async request => {
            calls.push(['snapshot', request]);
            captionSource = request.captionsSource;
            return { committed: true };
        }
    };
    const services = instance.captionMotionServices({ id: cue.id, sourceStart: 1, sourceEnd: 3,
        animatorOwner: { id: 'bag-1' } });
    assert.equal((await services.loadCue()).words.length, 2);
    assert.deepEqual(await services.setWordStyle('karaoke'), { ok: true });
    assert.deepEqual(calls[0][1], { captionsUri: 'project/captions.json', projectRootUri: 'project',
        captionId: cue.id, style: 'karaoke' });
    assert.deepEqual(await services.setEmphasis(1, 'positive'), { ok: true });
    assert.equal(calls[1][1].editUri, 'project/edit.json');
    assert.equal(JSON.parse(calls[1][1].captionsSource).emphasis_words[0].style_hint, 'positive');
    const before = captionSource;
    assert.deepEqual(await services.setKaraoke({ done_color: '#fb923c', fill: 'char' }, true), { ok: true });
    assert.equal(calls.length, 3);
    assert.equal(calls[2][1].expectedHashes.captions, projectFileContentHash(before));
    assert.deepEqual(JSON.parse(calls[2][1].captionsSource).captions[0].text_style.karaoke,
        { done_color: '#fb923c', fill: 'char' });
    assert.equal(JSON.parse(calls[2][1].captionsSource).captions[0].style, 'karaoke');
    const after = captionSource;
    assert.equal(pushed.length, 1);
    assert.equal(pushed[0].label, 'カラオケの選択');
    assert.equal(pushed[0].before, before);
    assert.equal(pushed[0].after, after);
    await instance.history.undo();
    assert.equal(captionSource, before);
    await instance.history.redo();
    assert.equal(captionSource, after);
    assert.deepEqual(renders, [before, after]);
    assert.deepEqual(await services.setKaraoke({ fill: 'smooth' }), { ok: true });
    assert.equal(pushed.length, 2);
    assert.equal(pushed[1].label, 'カラオケの設定の変更');
    await instance.history.undo();
    assert.equal(captionSource, after);
    captionSource = 'external edit\n';
    await assert.rejects(instance.history.undo(), /字幕ファイルが後から変更されています/u);
    assert.equal(captionSource, 'external edit\n');
    assert.equal(renders.length, 3);
    assert.equal((await services.readOwner()).durationFrames, 60);
});

test('複数行と袋の語表示は時刻なしを除外して件数を通知し、全行なしなら書かない', async () => {
    const source = readInspectorSource();
    const ast = ts.createSourceFile('inspector.ts', source, ts.ScriptTarget.Latest, true);
    const widget = ast.statements.find(node => ts.isClassDeclaration(node)
        && node.name?.text === 'AkariInspectorWidget');
    const method = widget.members.find(node => node.name?.getText(ast) === 'captionMotionServices');
    const compiled = ts.transpileModule(`class Harness { ${method.getText(ast)} }`, {
        compilerOptions: { target: ts.ScriptTarget.ES2021 }
    }).outputText;
    const Harness = new Function('readCaptionMotionCue', 'readOwnerMotion', 'upsertCaptionEmphasis', 'captionWordStyleWrite',
        'writeCaptionSnapshot', 'projectFileContentHash', `${compiled}; return Harness;`)(
        readCaptionMotionCue, readOwnerMotion, upsertCaptionEmphasis, captionWordStyleWrite,
        writeCaptionSnapshot, projectFileContentHash);
    const instance = new Harness();
    const root = { toString: () => 'project', resolve: name => ({ toString: () => `project/${name}` }) };
    let captionSource = JSON.stringify({ captions: [
        { ...cue, id: 'timed' }, { ...cue, id: 'untimed-1', words: [] },
        { ...cue, id: 'untimed-2', words: [] }
    ] });
    let writes = 0;
    const pushed = [];
    instance.workspaceService = { tryGetRoots: () => [{ resource: root }] };
    instance.fileService = { readFile: async uri => ({ value: {
        toString: () => uri.toString().endsWith('captions.json') ? captionSource : '{}'
    } }) };
    instance.layerAudioService = { writeEditSnapshot: async request => {
        writes++;
        captionSource = request.captionsSource;
    } };
    instance.history = new AkariEditHistoryService();
    instance.history.onDidPush(entry => pushed.push(entry));
    instance.model = { snapshot: { kind: 'multi' } };
    const services = instance.captionMotionServices({ id: 'timed' }, ['timed', 'untimed-1', 'untimed-2']);
    assert.equal((await services.loadCues()).length, 3);
    assert.deepEqual(await services.setWordStyle('pop'), {
        ok: true, message: '語の時刻がない 2 行には当てていません'
    });
    assert.deepEqual(JSON.parse(captionSource).captions.map(row => row.style), ['pop', undefined, undefined]);
    assert.equal(writes, 1);
    assert.equal(pushed.length, 1);
    await instance.history.undo();
    assert.deepEqual(JSON.parse(captionSource).captions.map(row => row.style), [undefined, undefined, undefined]);
    const bagEdit = JSON.stringify({ tracks: [{ items: [{ id: 'bag', source: { kind: 'captions' } }] }] });
    const bagIds = readCaptionBagMotionContext(bagEdit, captionSource, 'bag').ids;
    const bagServices = instance.captionMotionServices({ id: 'timed', animatorOwner: { id: 'bag' } }, bagIds);
    assert.deepEqual(await bagServices.setKaraoke({ fill: 'char' }, true), {
        ok: true, message: '語の時刻がない 2 行には当てていません'
    });
    assert.deepEqual(JSON.parse(captionSource).captions.map(row => row.style), ['karaoke', undefined, undefined]);
    const before = writes;
    const empty = instance.captionMotionServices({ id: 'untimed-1' }, ['untimed-1', 'untimed-2']);
    assert.deepEqual(await empty.setWordStyle('reveal-word'), {
        ok: false, message: '語の時刻がない字幕では、カラオケ・ポップ・1 語ずつは動きません'
    });
    assert.equal(writes, before);
});

test('karaoke writer preserves unrelated fields and default inheritance', () => {
    const source = JSON.stringify({ default_text_style: { karaoke: { done_color: '#ffd94a', fill: 'word' } },
        captions: [{ ...cue, text_style: { color: '#ffffff' } }] });
    assert.deepEqual(readCaptionMotionCue(source, cue.id).text_style.karaoke,
        { done_color: '#ffd94a', fill: 'word' });
    const updated = JSON.parse(upsertCaptionKaraoke(source, cue.id, { fill: 'smooth', start_index: 2 }));
    assert.deepEqual(updated.default_text_style.karaoke, { done_color: '#ffd94a', fill: 'word' });
    assert.deepEqual(updated.captions[0].text_style,
        { color: '#ffffff', karaoke: { fill: 'smooth', start_index: 2 } });
});
