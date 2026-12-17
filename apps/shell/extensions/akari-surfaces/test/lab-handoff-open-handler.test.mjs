import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setLanguage } from '@akari-video/i18n';
import { AkariLabHandoffOpenHandler, LabHandoffExecutionGate } from '../lib/browser/akari-lab-handoff-open-handler.js';
import { StartProjectDialog } from '../lib/browser/home/start-project-dialog.js';
import { labHandoffErrorMessage, mergePlaybooksWithHandoff } from '../lib/browser/home/start-project-model.js';
import { contractExample } from './playbook-contract-example.mjs';

const require = createRequire(import.meta.url);
const URI = require('@theia/core/lib/common/uri').default;
const React = require('@theia/core/shared/react');
const { renderToStaticMarkup } = require('react-dom/server');

const VALID_CODE = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE';

test('canHandle returns 500 only for akari-video scheme and 0 for file, https, and theia', () => {
    const handler = new AkariLabHandoffOpenHandler();
    assert.equal(handler.canHandle(new URI(`akari-video://lab/project?h=${VALID_CODE}`)), 500);
    assert.equal(handler.canHandle(new URI(`AKARI-VIDEO://LAB/project?h=${VALID_CODE}`)), 500);
    assert.equal(handler.canHandle(new URI('file:///example/video.mp4')), 0);
    assert.equal(handler.canHandle(new URI('https://akari.video/lab')), 0);
    assert.equal(handler.canHandle(new URI(`theia://lab/project?h=${VALID_CODE}`)), 0);
});

test('unknown akari-video URLs are ignored without calling openLabHandoff or leaking the code in logs', async () => {
    const openedCodes = [];
    let revealCount = 0;
    const handler = new AkariLabHandoffOpenHandler();
    handler.homeOpener = {
        revealHome: async () => {
            revealCount++;
            return {
                openLabHandoff: async code => {
                    openedCodes.push(code);
                }
            };
        }
    };

    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(' '));
    try {
        for (const bad of [
            `akari-video://lab/other?h=${VALID_CODE}`,
            'akari-video://lab/project?h=too-short',
            `akari-video://evil/project?h=${VALID_CODE}`,
            `akari-video://lab/project?h=${VALID_CODE}&x=1`
        ]) {
            const res = await handler.open(new URI(bad));
            assert.equal(res, undefined);
        }
        assert.equal(revealCount, 0);
        assert.deepEqual(openedCodes, []);
        assert.equal(warnings.length, 4);
        for (const line of warnings) {
            assert.match(line, /^akari-video link ignored: [a-z-]+$/);
            assert.equal(line.includes(VALID_CODE), false);
        }

        // Valid URI triggers revealHome and openLabHandoff with the exact code.
        await handler.open(new URI(`akari-video://lab/project?h=${VALID_CODE}`));
        assert.equal(revealCount, 1);
        assert.deepEqual(openedCodes, [VALID_CODE]);
    } finally {
        console.warn = originalWarn;
    }
});

test('duplicate concurrent invocations run fetchLabHandoff only once', async () => {
    let fetchCalls = 0;
    let releaseFetch;
    const fetchBarrier = new Promise(resolve => { releaseFetch = resolve; });

    const gate = new LabHandoffExecutionGate();
    const simulateHomeOpenLabHandoff = async code => {
        if (gate.isRunning) return;
        await gate.run(async () => {
            fetchCalls++;
            assert.equal(code, VALID_CODE);
            await fetchBarrier;
        });
    };

    const handler = new AkariLabHandoffOpenHandler();
    handler.homeOpener = {
        revealHome: async () => ({ openLabHandoff: simulateHomeOpenLabHandoff })
    };

    const uri = new URI(`akari-video://lab/project?h=${VALID_CODE}`);
    const first = handler.open(uri);
    const second = handler.open(uri);
    const directDuplicate = simulateHomeOpenLabHandoff(VALID_CODE);

    await Promise.resolve();
    assert.equal(fetchCalls, 1);

    releaseFetch();
    await Promise.all([first, second, directDuplicate]);
    assert.equal(fetchCalls, 1);

    // Once finished, a subsequent link can run normally.
    await handler.open(uri);
    assert.equal(fetchCalls, 2);
});

test('StartProjectDialog shows Lab handoff notice and suspect warning, and mergePlaybooksWithHandoff retains the entry', () => {
    const handoffEntry = {
        dir: '/staging/lab-pmxrv5n911',
        source: 'lab',
        playbook: { ...contractExample, id: 'lab-pmxrv5n911', name: '受け取った作り方' }
    };
    const localEntry = {
        dir: '/local/example',
        source: 'local',
        playbook: contractExample
    };

    assert.deepEqual(
        mergePlaybooksWithHandoff([localEntry], handoffEntry).map(item => item.dir),
        ['/staging/lab-pmxrv5n911', '/local/example']
    );
    assert.deepEqual(
        mergePlaybooksWithHandoff([handoffEntry, localEntry], handoffEntry).map(item => item.dir),
        ['/staging/lab-pmxrv5n911', '/local/example']
    );

    setLanguage('ja');
    try {
        const baseProps = {
            name: handoffEntry.playbook.name,
            channel: 'A',
            channels: ['A'],
            channelMenu: false,
            step: 'playbooks',
            playbooks: [handoffEntry, localEntry],
            selected: handoffEntry,
            source: 'all',
            busy: false,
            tools: { platform: 'win32', checkedAt: '', tools: [] },
            onName() {}, onChannelMenu() {}, onChannel() {}, onNewChannel() {}, onStandalone() {},
            onStep() {}, onCategory() {}, onSource() {}, onSelect() {}, onBlank() {}, onRead() {}, onApply() {}, onClose() {}
        };

        const normalHtml = renderToStaticMarkup(React.createElement(StartProjectDialog, {
            ...baseProps,
            handoff: { dir: handoffEntry.dir, warnings: [] }
        }));
        assert.match(normalHtml, /Lab から受け取った作り方です/);
        assert.doesNotMatch(normalHtml, /AI への指示のような文/);

        const suspectHtml = renderToStaticMarkup(React.createElement(StartProjectDialog, {
            ...baseProps,
            handoff: { dir: handoffEntry.dir, warnings: ['suspect'] }
        }));
        assert.match(suspectHtml, /Lab から受け取った作り方です/);
        assert.match(suspectHtml, /AI への指示のような文が含まれています/);

        const otherSelectedHtml = renderToStaticMarkup(React.createElement(StartProjectDialog, {
            ...baseProps,
            selected: localEntry,
            handoff: { dir: handoffEntry.dir, warnings: ['suspect'] }
        }));
        assert.doesNotMatch(otherSelectedHtml, /Lab から受け取った作り方です/);
        assert.doesNotMatch(otherSelectedHtml, /AI への指示のような文/);

        assert.match(labHandoffErrorMessage('expired'), /10 分/);
        assert.match(labHandoffErrorMessage('used'), /もう使われています/);
        assert.match(labHandoffErrorMessage('not-found'), /受け渡しが見つかりません/);
        assert.match(labHandoffErrorMessage('rate-limited'), /少し待ってから/);
        assert.match(labHandoffErrorMessage('network'), /通信を確かめて/);
        assert.match(labHandoffErrorMessage('too-large'), /大きすぎます/);
        assert.match(labHandoffErrorMessage('invalid'), /形が正しくない/);
    } finally {
        setLanguage(undefined);
    }
});
