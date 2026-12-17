import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { setLanguage, t } from '@akari-video/i18n';
import { AkariLabHandoffOpenHandler, LabHandoffExecutionGate } from '../lib/browser/akari-lab-handoff-open-handler.js';
import { StartProjectDialog } from '../lib/browser/home/start-project-dialog.js';
import * as startProjectModel from '../lib/browser/home/start-project-model.js';
import { defaultProjectTitle } from '../lib/browser/home/project-templates.js';
import { contractExample } from './playbook-contract-example.mjs';

const { labHandoffErrorMessage, mergePlaybooksWithHandoff } = startProjectModel;

const require = createRequire(import.meta.url);
const URI = require('@theia/core/lib/common/uri').default;
const React = require('@theia/core/shared/react');
const { renderToStaticMarkup } = require('react-dom/server');

const VALID_CODE = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE';

function buildRealHomeHarness(overrides = {}) {
    const source = readFileSync(new URL('../src/browser/akari-home-widget.tsx', import.meta.url), 'utf8');
    const ast = ts.createSourceFile('akari-home-widget.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const helperNames = new Set(['newProjectNameStem', 'safeProjectFolderName', 'newProjectDisplayTitle', 'newProjectDisplayTitleFor']);
    const helperCode = ast.statements
        .filter(node => ts.isFunctionDeclaration(node) && node.name && helperNames.has(node.name.text))
        .map(node => node.getText(ast))
        .join('\n');

    const widgetDecl = ast.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'AkariHomeWidget');
    const memberNames = [
        'startingNewProject',
        'newProjectOriginRect',
        'homeDialog',
        'startName',
        'startDefaultName',
        'startChannel',
        'startChannelMenu',
        'startStep',
        'startPlaybooks',
        'startSelected',
        'startCategory',
        'startSource',
        'startTools',
        'startPlaybookLoadId',
        'startHandoffEntry',
        'startHandoffWarnings',
        'labHandoffGate',
        'startChannelCreation',
        'startStandaloneFlow',
        'pendingCreatePlaybook',
        'pendingCreateTitle',
        'channels',
        'startDialogSuspendedForRead',
        'startDialogReadReadyToResume',
        'onActivateRequest',
        'onAfterShow',
        'openStoreSettings',
        'reserveNewProjectName',
        'startNewProject',
        'openLabHandoff',
        'loadStartPlaybooks',
        'submitStartProject',
        'createAndOpenProject',
        'closeHomeDialog',
        'readPlaybookFromStartDialog',
        'resumeStartDialogAfterRead',
        'renderHomeDialog'
    ];
    const membersCode = memberNames
        .map(name => widgetDecl.members.find(member => member.name?.getText(ast) === name)?.getText(ast))
        .filter(Boolean)
        .join('\n');

    const transpiled = ts.transpileModule(
        `${helperCode}\nclass HomeBase { onActivateRequest(_msg) {} onAfterShow(_msg) {} }\nclass Home extends HomeBase {\n${membersCode}\n}`,
        {
            compilerOptions: {
                target: ts.ScriptTarget.ES2022,
                module: ts.ModuleKind.CommonJS,
                jsx: ts.JsxEmit.React
            }
        }
    ).outputText;

    const HomeScrimStub = props => React.createElement('div', { 'data-scrim': props.kind, onClose: props.onClose }, props.children);
    let openHandler = overrides.open ?? (async () => ({ disposed: { connect() {} } }));

    const scopeVars = {
        React,
        t,
        URI,
        open: (...args) => openHandler(...args),
        HomeScrim: HomeScrimStub,
        StartProjectDialog,
        defaultProjectTitle,
        LabHandoffExecutionGate,
        CREATOR_ROOT_DEFAULT_CHANNEL: 'main',
        CREATOR_ROOT_CHANNELS_DIRNAME: 'channels',
        CREATOR_ROOT_VIDEOS_DIRNAME: 'videos',
        AKARI_COMMANDS: { openProject: 'akari.home.openProject' },
        readProjectView: () => 'cards',
        readProjectSort: () => 'updated',
        checkForShellUpdatesOnHomeShow: () => {},
        document: { activeElement: null },
        ...startProjectModel
    };
    const keys = Object.keys(scopeVars).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) && k !== 'default' && k !== '__esModule');
    const values = keys.map(k => scopeVars[k]);
    const HomeClass = new Function(...keys, `${transpiled}\nreturn Home;`)(...values);

    const infoCalls = [];
    const warnCalls = [];
    const errorCalls = [];
    const executedCommands = [];
    const createdFromPlaybook = [];
    const createdBlank = [];

    let infoActionResolver = () => undefined;
    const home = new HomeClass();
    home.node = { contains: () => true, focus() {}, tabIndex: -1 };
    home.update = () => {};
    home.syncCreatorRootContext = () => {};
    home.channelContext = { setListVisible() {} };
    home.resolveElectronUpdaterApi = () => undefined;
    home.refreshWelcomeMode = async () => {};
    home.refreshHomeFlow = async () => {};
    home.refreshCurrentLocation = async () => {};
    home.loadCreatorRootProjects = async () => {};
    home.loadStandaloneProjects = async () => {};
    home.loadCurrentBand = async () => {};
    home.resolveCreatorRootDir = async () => new URI('file:///creator-root');
    home.resolveManifestChannels = async () => ['main'];
    home.listChannel = () => 'main';
    home.reportNewProjectError = err => { errorCalls.push(err); };
    home.openers = {};
    home.fileService = { exists: async () => false };
    home.commands = {
        executeCommand: async (id, arg) => {
            executedCommands.push({ id, arg });
        }
    };
    home.messages = {
        info: async (message, ...actions) => {
            infoCalls.push({ message, actions });
            return infoActionResolver(message, actions);
        },
        warn: async message => {
            warnCalls.push({ message });
            return undefined;
        },
        error: async message => {
            errorCalls.push({ message });
            return undefined;
        }
    };
    home.newProjectService = {
        fetchLabHandoff: overrides.fetchLabHandoff ?? (async () => ({ status: 'not-connected' })),
        listPlaybooks: overrides.listPlaybooks ?? (async () => []),
        checkTools: async () => ({ platform: 'win32', checkedAt: '', tools: [] }),
        ensureCreatorRoot: async () => 'file:///creator-root',
        createProjectFromPlaybook: async (dest, playbookDir, title) => {
            createdFromPlaybook.push({ dest, playbookDir, title });
        },
        createProject: async (dest, title) => {
            createdBlank.push({ dest, title });
        }
    };

    return {
        home,
        infoCalls,
        warnCalls,
        errorCalls,
        executedCommands,
        createdFromPlaybook,
        createdBlank,
        setInfoActionResolver(fn) {
            infoActionResolver = fn;
        },
        setOpenHandler(fn) {
            openHandler = fn;
        },
        getStartDialogProps() {
            const tree = home.renderHomeDialog();
            if (!tree) return undefined;
            const child = tree.props?.children;
            return child?.type === StartProjectDialog ? child.props : undefined;
        }
    };
}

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
        const rejectedThroughTheiaUri = [
            `akari-video://lab/other?h=${VALID_CODE}`,
            'akari-video://lab/project?h=too-short',
            `akari-video://evil/project?h=${VALID_CODE}`,
            `akari-video://lab/project?h=${VALID_CODE}&x=1`,
            `akari-video://lab/%70roject?h=${VALID_CODE}`,
            `akari-video://lab/project?%68=${VALID_CODE}`,
            `akari-video://lab/project?h=${VALID_CODE}#`
        ];
        for (const bad of rejectedThroughTheiaUri) {
            const res = await handler.open(new URI(bad));
            assert.equal(res, undefined, `expected Theia URI to be rejected: ${bad}`);
        }
        assert.equal(revealCount, 0);
        assert.deepEqual(openedCodes, []);
        assert.equal(warnings.length, rejectedThroughTheiaUri.length);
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

    const harness = buildRealHomeHarness({
        fetchLabHandoff: async code => {
            fetchCalls++;
            assert.equal(code, VALID_CODE);
            await fetchBarrier;
            return { status: 'not-connected' };
        }
    });

    const handler = new AkariLabHandoffOpenHandler();
    handler.homeOpener = {
        revealHome: async () => harness.home
    };

    const uri = new URI(`akari-video://lab/project?h=${VALID_CODE}`);
    const first = handler.open(uri);
    const second = handler.open(uri);
    const directDuplicate = harness.home.openLabHandoff(VALID_CODE);

    await Promise.resolve();
    assert.equal(fetchCalls, 1);

    releaseFetch();
    await Promise.all([first, second, directDuplicate]);
    assert.equal(fetchCalls, 1);
    assert.equal(harness.infoCalls.length, 1);

    // Once finished, a subsequent link can run normally.
    await handler.open(uri);
    assert.equal(fetchCalls, 2);
    assert.equal(harness.infoCalls.length, 2);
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

test('real AkariHomeWidget.openLabHandoff displays the right guidance for every non-ok status and exception', async () => {
    setLanguage('ja');
    const originalError = console.error;
    console.error = () => {};
    try {
        // 1. not-connected & reconnect -> info message with "つなぐ" button; clicking opens account settings.
        for (const [status, clickConnect] of [['not-connected', true], ['reconnect', false]]) {
            const harness = buildRealHomeHarness({
                fetchLabHandoff: async () => ({ status })
            });
            harness.setInfoActionResolver((_msg, actions) => (clickConnect ? actions[0] : undefined));
            await harness.home.openLabHandoff(VALID_CODE);
            await Promise.resolve();

            assert.equal(harness.home.startingNewProject, false);
            assert.equal(harness.home.homeDialog, undefined);
            assert.equal(harness.warnCalls.length, 0);
            assert.equal(harness.infoCalls.length, 1, `expected info guidance for ${status}`);
            assert.match(harness.infoCalls[0].message, /AKARI Video をアカウントにつないでから/);
            assert.deepEqual(harness.infoCalls[0].actions, ['つなぐ']);
            if (clickConnect) {
                assert.deepEqual(harness.executedCommands, [{ id: 'akari.settings.open', arg: { section: 'account' } }]);
            } else {
                assert.deepEqual(harness.executedCommands, []);
            }
        }

        // 2. Every warning status -> warn message with the contract guidance text.
        const warnExpectations = [
            ['expired', /10 分/],
            ['used', /もう使われています/],
            ['not-found', /受け渡しが見つかりません/],
            ['rate-limited', /少し待ってから/],
            ['network', /通信を確かめて/],
            ['too-large', /大きすぎます/],
            ['invalid', /形が正しくない/]
        ];
        for (const [status, pattern] of warnExpectations) {
            const harness = buildRealHomeHarness({
                fetchLabHandoff: async () => ({ status })
            });
            await harness.home.openLabHandoff(VALID_CODE);
            assert.equal(harness.home.startingNewProject, false);
            assert.equal(harness.home.homeDialog, undefined);
            assert.equal(harness.infoCalls.length, 0);
            assert.equal(harness.warnCalls.length, 1, `expected warn guidance for ${status}`);
            assert.match(harness.warnCalls[0].message, pattern);
        }

        // 3. Thrown RPC exception -> warn message with network failure guidance.
        const throwingHarness = buildRealHomeHarness({
            fetchLabHandoff: async () => { throw new Error('rpc-disconnected'); }
        });
        await throwingHarness.home.openLabHandoff(VALID_CODE);
        assert.equal(throwingHarness.home.startingNewProject, false);
        assert.equal(throwingHarness.warnCalls.length, 1);
        assert.match(throwingHarness.warnCalls[0].message, /通信を確かめて/);
    } finally {
        console.error = originalError;
        setLanguage(undefined);
    }
});

test('clicking Read on a received Lab handoff preserves the entry and returns to the confirmation sheet until closed, replaced, or imported', async () => {
    setLanguage('ja');
    try {
        const handoffEntry = {
            dir: '/staging/lab-pmxrv5n911',
            source: 'lab',
            playbook: { ...contractExample, id: 'lab-pmxrv5n911', name: '疑い確認用の作り方' }
        };
        const localEntry = {
            dir: '/local/other-playbook',
            source: 'local',
            playbook: { ...contractExample, id: 'local-other', name: '別の作り方' }
        };

        let openedUris = [];
        let disposeCallbacks = [];
        const harness = buildRealHomeHarness({
            fetchLabHandoff: async () => ({ status: 'ok', entry: handoffEntry, warnings: ['suspect'] }),
            listPlaybooks: async () => [localEntry],
            open: async (_openers, uri) => {
                openedUris.push(uri.toString());
                return {
                    disposed: {
                        connect(cb) {
                            disposeCallbacks.push(cb);
                        }
                    }
                };
            }
        });

        await harness.home.openLabHandoff(VALID_CODE);
        assert.equal(harness.home.homeDialog, 'start');
        assert.equal(harness.home.startStep, 'playbooks');
        assert.equal(harness.home.startSelected?.dir, handoffEntry.dir);
        assert.deepEqual(harness.home.startHandoffWarnings, ['suspect']);

        // Press "Read" as instructed by the suspect warning.
        const propsBeforeRead = harness.getStartDialogProps();
        assert.ok(propsBeforeRead);
        assert.deepEqual(propsBeforeRead.handoff, { dir: handoffEntry.dir, warnings: ['suspect'] });
        propsBeforeRead.onRead(handoffEntry);
        await Promise.resolve();

        assert.equal(openedUris.length, 1);
        assert.match(openedUris[0], /playbook\.md$/);
        // The modal scrim hides while reading playbook.md, but the received handoff must NOT be discarded.
        assert.equal(harness.home.homeDialog, undefined);
        assert.equal(harness.home.startHandoffEntry?.dir, handoffEntry.dir);
        assert.deepEqual(harness.home.startHandoffWarnings, ['suspect']);

        // Returning to Home (e.g. closing playbook.md tab) restores the confirmation sheet.
        assert.equal(disposeCallbacks.length, 1);
        disposeCallbacks[0]();
        assert.equal(harness.home.homeDialog, 'start');
        const propsAfterRead = harness.getStartDialogProps();
        assert.ok(propsAfterRead);
        assert.equal(propsAfterRead.selected?.dir, handoffEntry.dir);
        assert.deepEqual(propsAfterRead.handoff, { dir: handoffEntry.dir, warnings: ['suspect'] });

        // Reading a second time and returning via Home tab activation (`onAfterShow`) also restores the sheet.
        propsAfterRead.onRead(handoffEntry);
        await Promise.resolve();
        assert.equal(harness.home.homeDialog, undefined);
        harness.home.onAfterShow({});
        assert.equal(harness.home.homeDialog, 'start');
        assert.equal(harness.home.startHandoffEntry?.dir, handoffEntry.dir);

        // Reading a third time and returning via `onActivateRequest` or `startNewProject` also restores the sheet.
        harness.getStartDialogProps().onRead(handoffEntry);
        await Promise.resolve();
        assert.equal(harness.home.homeDialog, undefined);
        harness.home.onActivateRequest({});
        assert.equal(harness.home.homeDialog, 'start');

        harness.getStartDialogProps().onRead(handoffEntry);
        await Promise.resolve();
        assert.equal(harness.home.homeDialog, undefined);
        await harness.home.startNewProject();
        assert.equal(harness.home.homeDialog, 'start');
        assert.equal(harness.home.startHandoffEntry?.dir, handoffEntry.dir);

        // Explicitly closing the confirmation sheet finally clears the received handoff.
        harness.getStartDialogProps().onClose();
        assert.equal(harness.home.homeDialog, undefined);
        assert.equal(harness.home.startHandoffEntry, undefined);

        // Choosing another playbook and importing it also clears the received handoff.
        await harness.home.openLabHandoff(VALID_CODE);
        assert.equal(harness.home.startHandoffEntry?.dir, handoffEntry.dir);
        await harness.getStartDialogProps().onApply(localEntry);
        assert.equal(harness.home.startHandoffEntry, undefined);
        assert.equal(harness.createdFromPlaybook.at(-1)?.playbookDir, localEntry.dir);
    } finally {
        setLanguage(undefined);
    }
});

test('external playbook name strips forbidden folder characters and Windows reserved names before populating startName', async () => {
    setLanguage('ja');
    try {
        for (const [incomingName, expectedCheck] of [
            ['商品紹介: 春の新作 *2026*?', value => value === '商品紹介 春の新作 2026'],
            ['CON', value => value !== 'CON' && !/^con$/i.test(value) && value === defaultProjectTitle(t('surfaces.home.startDefaultName.label'), new Date()) || (!/^con(?:\..*)?$/i.test(value) && value.length > 0)],
            ['nul.txt', value => !/^nul(?:\..*)?$/i.test(value) && value.length > 0],
            [':*?<>|', value => !/[:*?<>|]/.test(value) && value.length > 0]
        ]) {
            const entry = {
                dir: '/staging/lab-pmxrv5n911',
                source: 'lab',
                playbook: { ...contractExample, id: 'lab-pmxrv5n911', name: incomingName }
            };
            const harness = buildRealHomeHarness({
                fetchLabHandoff: async () => ({ status: 'ok', entry, warnings: [] })
            });
            await harness.home.openLabHandoff(VALID_CODE);
            assert.equal(/[/\\<>:"|?*]/.test(harness.home.startName), false, `forbidden char remained in startName: ${harness.home.startName}`);
            assert.equal(/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i.test(harness.home.startName.trim()), false, `reserved name remained in startName: ${harness.home.startName}`);
            assert.equal(expectedCheck(harness.home.startName), true, `unexpected startName "${harness.home.startName}" for "${incomingName}"`);
        }
    } finally {
        setLanguage(undefined);
    }
});
