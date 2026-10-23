import { setLanguage } from '@akari-video/i18n';
import { after } from 'node:test';
setLanguage('ja');
after(() => setLanguage(undefined));
import { readHandlerCompiled } from './helpers/handler-source.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const previewJa = require('../../../../../packages/i18n/locales/ja/preview.json');
const extensionRoot = resolve(here, '..');
const compiledHandler = readHandlerCompiled();

function extractTemplate(methodName) {
    const methodAt = compiledHandler.lastIndexOf(`${methodName}()`);
    assert.notEqual(methodAt, -1, `${methodName}() が compiled lib に見つからない`);
    const tick = compiledHandler.indexOf('`', methodAt);
    assert.notEqual(tick, -1, `${methodName}() のテンプレートリテラルが見つからない`);
    let index = tick + 1;
    let output = '';
    while (index < compiledHandler.length) {
        const character = compiledHandler[index];
        if (character === '\\') {
            const next = compiledHandler[index + 1];
            if (next === 'n') output += '\n';
            else if (next === 't') output += '\t';
            else if (next === 'r') output += '\r';
            else output += next;
            index += 2;
            continue;
        }
        if (character === '`') break;
        if (character === '$' && compiledHandler[index + 1] === '{') {
            let braces = 1;
            index += 2;
            while (index < compiledHandler.length && braces > 0) {
                const nested = compiledHandler[index];
                if (nested === '\\') { index += 2; continue; }
                if (nested === '{') braces += 1;
                else if (nested === '}') braces -= 1;
                index += 1;
            }
            output += '0';
            continue;
        }
        output += character;
        index += 1;
    }
    return output;
}

const watchdog = extractTemplate('frameEngineWatchdogScript');

test('initial frame-engine timeline receives planned groups from the summary', () => {
    const bootstrap = extractTemplate('frameEngineBootstrapScript');
    const start = bootstrap.indexOf('let timeline = ((summary) => engine.buildResolvedTimelinePlan(');
    const end = bootstrap.indexOf('let visualDuration = timeline.totalDuration;', start);
    assert.ok(start >= 0 && end > start);
    const build = new Function('engine', 'normalizedCuts', 'fps', 'engineLayers', 'engineSummary', 'placeholderPlanOptions',
        `${bootstrap.slice(start, end)} return timeline;`);
    const groups = [{ id: 'visual' }];
    const timeline = build({
        collectPlanPlaceholderCards: tracks => tracks.map(track => track.id),
        buildResolvedTimelinePlan: (_cuts, options) => options
    }, [], 30, [], { overlays: [], placeholderTracks: groups }, () => ({}));
    assert.deepEqual(timeline.placeholders, ['visual']);
});

test('startup applies pending model before the restored frame and ready event', () => {
    const bootstrap = extractTemplate('frameEngineBootstrapScript');
    const startup = bootstrap.slice(bootstrap.indexOf('const pendingSummary = window.akari && window.akari.frameEnginePendingSummary'));
    assert.doesNotMatch(bootstrap, /renderFrame\(0, 'seek'/u);
    assert.equal([...startup.matchAll(/renderFrame\(restoredPosition/gu)].length, 1);
    const ordered = [
        'position = Math.round(Math.max(0,',
        'await clock.updateModel(pendingSummary)',
        'audioSupply.prime()',
        'const restoredPosition = clock.seek(',
        'await waitForRender()',
        "const operation = renderFrame(restoredPosition, 'seek', performance.now())",
        'rendering = operation',
        'await operation',
        'if (rendering === operation) rendering = null',
        "root.dataset.frameEngineReady = 'true'",
        "window.dispatchEvent(new Event('akari-frame-engine-ready'))",
        'scheduler.primeHeaders()',
        'scheduler.warmupNextBoundary(restoredPosition)',
        'startBackgroundSources()'
    ];
    let previous = -1;
    for (const token of ordered) {
        const at = startup.indexOf(token);
        assert.ok(at > previous, `${token} must follow the previous startup step`);
        previous = at;
    }
});

test('pending startup summary draws its first frame at the rounded restored position', async () => {
    const bootstrap = extractTemplate('frameEngineBootstrapScript');
    const start = bootstrap.indexOf('const pendingSummary = window.akari && window.akari.frameEnginePendingSummary;');
    const end = bootstrap.indexOf('// 非同期 mount 中に受け取った A/B', start);
    assert.ok(start >= 0 && end > start);
    const startup = bootstrap.slice(start, end);
    const drawn = [];
    const summary = { cuts: [{ sourceWidth: 1920, sourceHeight: 1080 }] };
    const window = { akari: { frameEnginePendingSummary: summary } };
    const clock = { updateModel: async applied => {
        assert.equal(applied, summary);
        drawn.push({ time: positionAtUpdate(), width: applied.cuts[0].sourceWidth });
    } };
    let positionAtUpdate = () => 0;
    const run = new Function('window', 'initial', 'fps', 'clock', 'setPositionReader',
        `return (async () => { let position = 0; setPositionReader(() => position); ${startup} return position; })();`);
    const restored = await run(window, { initialSeekTime: 2.43 }, 30, clock,
        reader => { positionAtUpdate = reader; });
    assert.equal(restored, 73 / 30);
    assert.deepEqual(drawn, [{ time: 73 / 30, width: 1920 }]);
    assert.equal(drawn.some(frame => frame.time === 0), false);
    assert.equal(window.akari.frameEnginePendingSummary, undefined);
    const noPending = await run({ akari: {} }, { initialSeekTime: 2.43 }, 30,
        { updateModel: () => { throw new Error('unexpected update'); } }, () => {});
    assert.equal(noPending, 0);
});

function executeWatchdog({ error, rejection, engine = {}, root = null, engineErrorText = '' } = {}) {
    const listeners = new Map();
    let timeoutCallback;
    const nodes = new Map();
    const parent = {
        append(node) {
            nodes.set(node.id, node);
            node.parentElement = this;
        }
    };
    nodes.set('preview-message', { id: 'preview-message', parentElement: parent });
    if (root) nodes.set('frame-engine-preview', root);
    if (engineErrorText) nodes.set('frame-engine-error', { textContent: engineErrorText });
    nodes.set('akari-preview-text', { textContent: JSON.stringify(previewJa) });
    const document = {
        documentElement: { dataset: {}, lang: 'ja' },
        getElementById: id => nodes.get(id) ?? null,
        createElement: () => ({
            dataset: {},
            setAttribute() {},
            addEventListener() {},
            append(...children) { this.children = children; },
            remove() { nodes.delete(this.id); }
        })
    };
    const window = {
        __akariPreview: {},
        AkariFrameEngine: engine,
        addEventListener: (type, listener) => listeners.set(type, listener),
        setTimeout: callback => { timeoutCallback = callback; }
    };
    window.window = window;
    vm.runInNewContext(watchdog, { window, document, Number, String, Boolean, JSON });
    if (error) listeners.get('error')(error);
    if (rejection) listeners.get('unhandledrejection')(rejection);
    timeoutCallback();
    return { dataset: document.documentElement.dataset, nodes };
}

test('frame-engine scripts は watchdog、bundle、bootstrap の順で注入する', () => {
    const start = compiledHandler.indexOf('const frameEngineScripts =');
    const watch = compiledHandler.indexOf('frameEngineWatchdogScript)()', start);
    const bundle = compiledHandler.indexOf('this.externalScriptTag(assets.frameEngineJavaScriptUrl)', start);
    const bootstrap = compiledHandler.indexOf('frameEngineBootstrapScript)()', start);
    assert.ok(start >= 0 && start < watch && watch < bundle && bundle < bootstrap);
    assert.match(compiledHandler.slice(start, bootstrap), /preview_text_1\.webviewScriptText/u);
});

test('frame-engine flag off では watchdog を含む注入全体が空文字になる', () => {
    assert.match(
        compiledHandler,
        /const frameEngineScripts = frameEngineEnabled && assets\.frameEngineJavaScript[\s\S]*?: '';/u
    );
});

test('fallback message は widget を opt-out して旧経路で強制再構築する', () => {
    assert.match(compiledHandler, /message\?\.type === 'akari-preview-frame-engine-fallback'/u);
    assert.match(compiledHandler, /widget\.akariPreviewFrameEngineOptOut = true;/u);
    assert.match(
        compiledHandler,
        /queueRefresh\(widget, identityUri, kind, widget\.akariPreviewLastKnownTime, true\)/u
    );
    assert.match(
        compiledHandler,
        /kind === 'output'\s*&& widget\.akariPreviewFrameEngineOptOut !== true\s*&& await this\.resolveFrameEngineEnabled\(\)/u
    );
    assert.match(
        compiledHandler,
        /requestFrameEngineFallback = \(\) => vscode\.postMessage\(\{ type: 'akari-preview-frame-engine-fallback' \}\)/u
    );
});

test('watchdog timeout は既定 15000 ms で環境変数の有限正数を initial state へ渡す', () => {
    assert.match(watchdog, /: 15000;/u);
    assert.match(compiledHandler, /getValue\('AKARI_FRAME_ENGINE_READY_TIMEOUT_MS'\)/u);
    assert.match(compiledHandler, /Number\.isFinite\(value\) && value > 0 \? value : undefined/u);
    assert.match(
        compiledHandler,
        /frameEngineReadyTimeoutMs === undefined \? \{\} : \{ frameEngineReadyTimeoutMs \}/u
    );
});

test('watchdog は boot 失敗を捕捉し、見える fallback カードを作る', () => {
    assert.match(watchdog, /addEventListener\('error', recordError, true\)/u);
    assert.match(watchdog, /addEventListener\('unhandledrejection', recordRejection, true\)/u);
    assert.match(watchdog, /frame-engine-boot-error/u);
    assert.match(watchdog, /data\.frameEngineBootFailure|dataset\.frameEngineBootFailure/u);
    assert.match(watchdog, /preview\.frameEngine\.watchdog\.reopenLegacyPreviewAction/u);
    assert.equal(previewJa['preview.frameEngine.watchdog.reopenLegacyPreviewAction'], '旧経路で開き直す');
    assert.match(watchdog, /target\.length >= 5/u);
});

test('watchdog 原因は error を優先し rejection だけなら補足へ回す', () => {
    const both = executeWatchdog({
        error: { message: 'bootstrap syntax', filename: 'webview.html', lineno: 42, colno: 7 },
        rejection: { reason: new Error('unrelated pressure observer') }
    });
    assert.equal(
        both.dataset.frameEngineBootFailure,
        '最初のエラー: bootstrap syntax (webview.html:42)'
    );

    const rejectionOnly = executeWatchdog({
        rejection: { reason: new Error('unrelated pressure observer') }
    });
    assert.equal(
        rejectionOnly.dataset.frameEngineBootFailure,
        '初期化スクリプトが実行されていません (#frame-engine-preview 未生成)'
            + '（未処理の Promise 拒否: unrelated pressure observer）'
    );

    const engineError = executeWatchdog({
        root: { dataset: { frameEngineReady: 'false' } },
        engineErrorText: 'Frame engine: decoder failed'
    });
    assert.equal(
        engineError.dataset.frameEngineBootFailure,
        '初期化が 15000 ms 以内に完了しませんでした (data-frame-engine-ready=false)'
            + ' / engine エラー: Frame engine: decoder failed'
    );

    // あとから出た別の例外が「最初のエラー」になっても、画面に出ている engine の失敗を落とさない。
    const laterError = executeWatchdog({
        error: { message: 'Uncaught ReferenceError: later timer', filename: 'webview.html', lineno: 679, colno: 1 },
        root: { dataset: { frameEngineReady: 'false' } },
        engineErrorText: 'Frame engine: decoder failed'
    });
    assert.equal(
        laterError.dataset.frameEngineBootFailure,
        '最初のエラー: Uncaught ReferenceError: later timer (webview.html:679)'
            + ' / engine エラー: Frame engine: decoder failed'
    );
});

test('watchdog は error と rejection を区別した診断 JSON を dataset へ載せる', () => {
    const result = executeWatchdog({
        error: { message: 'syntax', filename: 'webview.html', lineno: 3, colno: 9 },
        rejection: { reason: new Error('pressure observer') }
    });
    const diagnostics = JSON.parse(result.dataset.frameEngineBootErrors);
    assert.deepEqual(
        diagnostics.events.map(event => event.type),
        ['error', 'rejection']
    );
    assert.ok(result.dataset.frameEngineBootErrors.length <= 2000);
});
