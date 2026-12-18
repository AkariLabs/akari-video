import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { apiReadError } from '../public/preview-format.js';
import { __testing } from '../src/server.mjs';
import {
  buildCutMap,
  buildTimelineTrace,
  buildUiTrace,
  parseEventsJsonl,
  resolveUtteranceReference,
} from '../../../skills/review-from-recording/bin/core/time-mapping.mjs';

const appSource = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

function extractFunction(source, name) {
  let at = source.indexOf(`async function ${name}(`);
  if (at === -1) at = source.indexOf(`function ${name}(`);
  assert.notEqual(at, -1, `${name} が public/app.js に見つからない`);
  const paramOpen = source.indexOf('(', at);
  let paramDepth = 0;
  let open = -1;
  for (let i = paramOpen; i < source.length; i += 1) {
    if (source[i] === '(') paramDepth += 1;
    else if (source[i] === ')') {
      paramDepth -= 1;
      if (paramDepth === 0) {
        open = source.indexOf('{', i);
        break;
      }
    }
  }
  assert.notEqual(open, -1, `${name} の関数本体の開始が見つからない`);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(at, i + 1);
    }
  }
  assert.fail(`${name} の関数本体を閉じられない`);
}

function makeMinimalWavBuffer() {
  const buf = Buffer.alloc(44);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16000, 24);
  buf.writeUInt32LE(32000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(0, 40);
  return buf;
}

function makeSampleV2Edit({ cut0Out = 5 } = {}) {
  return {
    version: 2,
    output: { width: 1280, height: 720, fps: 1 },
    sources: [{ id: 'main', path: 'assets/main.mp4', proxy: null }],
    tracks: [
      {
        id: 't-video',
        lane: 'visual',
        items: [
          {
            id: 'cut-0',
            at: 0,
            duration: cut0Out,
            source: { kind: 'media', src: 'main', in: 0, out: cut0Out },
          },
          {
            id: 'cut-1',
            at: cut0Out,
            duration: 5,
            source: { kind: 'media', src: 'main', in: 10, out: 15 },
          },
        ],
      },
    ],
  };
}

test('操作 0 回の Web 録音でも start/end 付き events.jsonl と正規 session.json が作られ time-mapping.mjs で解決できる', (t) => {
  assert.equal(typeof __testing.startReviewSession, 'function', 'startReviewSession が公開されている');
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-review-zero-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const initialEdit = makeSampleV2Edit({ cut0Out: 5 });
  const initialEditRaw = JSON.stringify(initialEdit, null, 2) + '\n';
  fs.writeFileSync(path.join(rootDir, 'edit.json'), initialEditRaw, 'utf8');

  const startedAt = '2026-12-18T00:00:00.000Z';
  const endedAt = '2026-12-18T00:00:04.200Z';
  const started = __testing.startReviewSession({
    rootDir,
    startedAt,
    timelineT: 2.5,
    playing: false,
  });
  assert.equal(started.id, 's-0001');

  const eventsRes = __testing.appendReviewSessionEvents({
    rootDir,
    sessionId: started.id,
    events: [],
  });
  assert.equal(eventsRes.status, 200);

  const audioRes = __testing.saveReviewSessionAudio({
    rootDir,
    sessionId: started.id,
    buffer: makeMinimalWavBuffer(),
    ffmpegAvailable: false,
  });
  assert.equal(audioRes.status, 200);

  const endRes = __testing.endReviewSession({
    rootDir,
    sessionId: started.id,
    endedAt,
    recT: 4.2,
    timelineT: 2.5,
  });
  assert.equal(endRes.status, 200);

  const sessionDir = path.join(rootDir, 'review', 'sessions', 's-0001');
  const sessionJson = JSON.parse(fs.readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
  const expectedHash = 'sha256:' + crypto.createHash('sha256').update(Buffer.from(initialEditRaw, 'utf8')).digest('hex');
  assert.deepEqual(sessionJson, {
    version: 1,
    id: 's-0001',
    startedAt,
    endedAt,
    audio: 'audio.wav',
    editSnapshot: 'edit.snapshot.json',
    editHash: expectedHash,
    status: 'recorded',
    compiledAnnotations: null,
  });

  const eventsSource = fs.readFileSync(path.join(sessionDir, 'events.jsonl'), 'utf8');
  const parsed = parseEventsJsonl(eventsSource);
  assert.deepEqual(parsed.warnings, []);
  assert.deepEqual(parsed.events, [
    { recT: 0, type: 'start', timelineT: 2.5, playing: false },
    { recT: 4.2, type: 'end', timelineT: 2.5 },
  ]);

  const snapshot = JSON.parse(fs.readFileSync(path.join(sessionDir, 'edit.snapshot.json'), 'utf8'));
  const trace = buildTimelineTrace(parsed.events);
  const cutMap = buildCutMap(snapshot);
  const uiTrace = buildUiTrace(parsed.events);
  const ref = resolveUtteranceReference({
    utterance: { recT: [1.0, 2.2], text: 'ここのテロップを少し大きくして' },
    trace,
    cutMap,
    uiClicks: uiTrace.clicks,
    overlays: cutMap.overlays,
  });
  assert.equal(ref.timelineT, 2.5);
  assert.equal(ref.sourceT, 2.5);
  assert.equal(ref.cutIndex, 0);
});

test('録音中に edit.json が変わっても開始時スナップショットを上書きせず、app.js のイベント列が time-mapping.mjs を通る', async (t) => {
  assert.equal(typeof __testing.startReviewSession, 'function');
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-review-snap-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  const startEdit = makeSampleV2Edit({ cut0Out: 5 });
  const startRaw = JSON.stringify(startEdit, null, 2) + '\n';
  fs.writeFileSync(path.join(rootDir, 'edit.json'), startRaw, 'utf8');

  let nowMs = 1000;
  let lastRecorder = null;
  const endpointCalls = [];

  class FakeMediaRecorder {
    constructor() {
      this.state = 'inactive';
      this.ondataavailable = null;
      this.onstop = null;
      lastRecorder = this;
    }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: makeMinimalWavBuffer() });
      this.stopPromise = Promise.resolve(this.onstop?.());
    }
  }

  const context = vm.createContext({
    Blob: class FakeBlob {
      constructor(parts) { this.parts = parts; }
    },
    MediaRecorder: FakeMediaRecorder,
    navigator: {
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }),
      },
    },
    apiReadError,
    performance: { now: () => nowMs },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    outputTime: 1.0,
    isPlaying: false,
    reviewRecordBtn: { classList: { toggle: () => {} }, setAttribute: () => {} },
    reviewTimer: { textContent: '0:00', classList: { toggle: () => {} } },
    reviewRecordingBadge: { hidden: true },
    reviewRecordingBadgeTime: { textContent: '0:00' },
    writeErrorBanner: { hidden: true },
    writeErrorMessage: { textContent: '' },
    showHint: () => {},
    window: {},
    fetch: async (url, opts = {}) => {
      endpointCalls.push(url);
      if (url === '/api/review/start') {
        const body = JSON.parse(opts.body);
        const started = __testing.startReviewSession({ rootDir, ...body });
        return { ok: true, status: 200, json: async () => started };
      }
      const m = url.match(/^\/api\/review\/(s-\d{4})\/(snapshot|audio|events|end)$/u);
      assert.ok(m, `unexpected url: ${url}`);
      const [, sessionId, action] = m;
      if (action === 'snapshot') {
        const r = __testing.snapshotReviewSession({ rootDir, sessionId });
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
      }
      if (action === 'audio') {
        const buf = Buffer.concat(opts.body.parts);
        const r = __testing.saveReviewSessionAudio({ rootDir, sessionId, buffer: buf, ffmpegAvailable: true });
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
      }
      if (action === 'events') {
        const r = __testing.appendReviewSessionEvents({ rootDir, sessionId, events: JSON.parse(opts.body) });
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
      }
      if (action === 'end') {
        const r = __testing.endReviewSession({ rootDir, sessionId, ...JSON.parse(opts.body) });
        return { ok: r.status < 400, status: r.status, json: async () => r.body };
      }
      throw new Error(`unreachable: ${action}`);
    },
  });

  vm.runInContext([
    'let reviewSession = null; let reviewRecorder = null; let reviewStream = null;',
    'let reviewRecStart = 0; let reviewTimerRAF = 0; let reviewEvents = []; let reviewStartEditHash = null; let reviewStopState = null;',
    extractFunction(appSource, 'formatPreviewSavePrefix'),
    extractFunction(appSource, 'showWriteError'),
    extractFunction(appSource, 'clearWriteError'),
    extractFunction(appSource, 'setReviewRecordingUiActive'),
    extractFunction(appSource, 'updateReviewTimer'),
    extractFunction(appSource, 'captureReviewStopState'),
    extractFunction(appSource, 'stopReviewRecording'),
    extractFunction(appSource, 'sendReviewAudio'),
    extractFunction(appSource, 'sendReviewEvents'),
    extractFunction(appSource, 'sendReviewEnd'),
    extractFunction(appSource, 'logReviewEvent'),
    extractFunction(appSource, 'toggleReviewRecording'),
  ].join('\n'), context);

  await vm.runInContext('toggleReviewRecording()', context);

  // 録音中に再生 → シーク → 一時停止し、さらにディスク上の edit.json を書き換える
  nowMs += 500;
  vm.runInContext("logReviewEvent('play'); isPlaying = true;", context);
  nowMs += 1500;
  vm.runInContext("outputTime = 6.0; logReviewEvent('seek', { from: 2.5, to: 6.0 });", context);
  nowMs += 1000;
  vm.runInContext("outputTime = 7.0; logReviewEvent('pause'); isPlaying = false;", context);
  fs.writeFileSync(
    path.join(rootDir, 'edit.json'),
    JSON.stringify(makeSampleV2Edit({ cut0Out: 2 }), null, 2) + '\n',
    'utf8',
  );
  // 仮に /snapshot が再度呼ばれても開始時点のスナップショットが保護されることも検証する
  __testing.snapshotReviewSession({ rootDir, sessionId: 's-0001' });

  nowMs += 1000;
  await vm.runInContext('toggleReviewRecording()', context);
  await lastRecorder.stopPromise;

  // 終了時に /snapshot を二度叩かない
  assert.equal(endpointCalls.filter(u => u.endsWith('/snapshot')).length, 1);

  const sessionDir = path.join(rootDir, 'review', 'sessions', 's-0001');
  const savedSnapshotRaw = fs.readFileSync(path.join(sessionDir, 'edit.snapshot.json'), 'utf8');
  assert.equal(savedSnapshotRaw, startRaw, '開始時点の edit.snapshot.json が保持される');

  const eventsSource = fs.readFileSync(path.join(sessionDir, 'events.jsonl'), 'utf8');
  const parsed = parseEventsJsonl(eventsSource);
  assert.deepEqual(parsed.warnings, []);
  assert.equal(parsed.events[0].type, 'start');
  assert.equal(parsed.events.at(-1).type, 'end');

  const trace = buildTimelineTrace(parsed.events);
  const cutMap = buildCutMap(JSON.parse(savedSnapshotRaw));
  const ref = resolveUtteranceReference({
    utterance: { recT: [3.1, 3.9], text: 'この後半カットの色味を明るく' },
    trace,
    cutMap,
    overlays: cutMap.overlays,
  });
  assert.equal(ref.cutIndex, 1);
  assert.equal(ref.timelineT, 7.0);
  assert.equal(ref.sourceT, 12.0);
});

test('ffmpeg 不在時は WebM バイトを audio.wav 名で保存せず audio.webm として保持し 422 エラーを返す', (t) => {
  assert.equal(typeof __testing.startReviewSession, 'function');
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-review-noff-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(rootDir, 'edit.json'), JSON.stringify(makeSampleV2Edit(), null, 2) + '\n', 'utf8');
  const started = __testing.startReviewSession({
    rootDir,
    startedAt: '2026-12-18T01:00:00.000Z',
    timelineT: 0,
    playing: false,
  });

  const webmBytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
  const audioRes = __testing.saveReviewSessionAudio({
    rootDir,
    sessionId: started.id,
    buffer: webmBytes,
    ffmpegAvailable: false,
  });
  assert.equal(audioRes.status, 422);
  assert.match(audioRes.body.error, /ffmpeg/u);

  __testing.endReviewSession({
    rootDir,
    sessionId: started.id,
    endedAt: '2026-12-18T01:00:03.000Z',
    recT: 3.0,
    timelineT: 0,
  });

  const sessionDir = path.join(rootDir, 'review', 'sessions', started.id);
  assert.equal(fs.existsSync(path.join(sessionDir, 'audio.wav')), false, 'WebM を audio.wav に偽装保存しない');
  assert.equal(fs.existsSync(path.join(sessionDir, 'audio.webm')), true, '実体拡張子 audio.webm で保持する');
  assert.deepEqual(fs.readFileSync(path.join(sessionDir, 'audio.webm')), webmBytes);

  const sessionJson = JSON.parse(fs.readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
  assert.equal(sessionJson.audio, 'audio.webm');
});

async function runStopScenario(t, { audioOk }) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akari-webui-review-stop-'));
  t.after(() => fs.rmSync(rootDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(rootDir, 'edit.json'), JSON.stringify(makeSampleV2Edit(), null, 2) + '\n', 'utf8');

  let nowMs = 1000;
  let lastRecorder = null;
  let context;
  class FakeMediaRecorder {
    constructor() { this.state = 'inactive'; this.ondataavailable = null; this.onstop = null; lastRecorder = this; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      const data = audioOk ? makeMinimalWavBuffer() : Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01]);
      this.ondataavailable?.({ data: Object.assign(data, { size: data.length }) });
      this.stopPromise = Promise.resolve(this.onstop?.());
    }
  }
  context = vm.createContext({
    Blob: class FakeBlob { constructor(parts) { this.parts = parts; } },
    MediaRecorder: FakeMediaRecorder,
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => {} }] }) } },
    apiReadError,
    performance: { now: () => nowMs },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    outputTime: 1.0,
    isPlaying: false,
    reviewRecordBtn: { classList: { toggle: () => {} }, setAttribute: () => {} },
    reviewTimer: { textContent: '0:00', classList: { toggle: () => {} } },
    reviewRecordingBadge: { hidden: true },
    reviewRecordingBadgeTime: { textContent: '0:00' },
    writeErrorBanner: { hidden: true },
    writeErrorMessage: { textContent: '' },
    showHint: () => {},
    window: {},
    fetch: async (url, opts = {}) => {
      if (url === '/api/review/start') {
        const started = __testing.startReviewSession({ rootDir, ...JSON.parse(opts.body) });
        return { ok: true, status: 200, json: async () => started };
      }
      const m = url.match(/^\/api\/review\/(s-\d{4})\/(snapshot|audio|events|end)$/u);
      assert.ok(m, `unexpected url: ${url}`);
      const [, sessionId, action] = m;
      let r;
      if (action === 'snapshot') r = __testing.snapshotReviewSession({ rootDir, sessionId });
      if (action === 'audio') {
        // 送信・変換に 6 秒かかり、その間に利用者が再生位置を動かす（audioOk でなければ ffmpeg が無いので 422）
        nowMs += 6000;
        context.outputTime = 9.0;
        vm.runInContext("logReviewEvent('seek', { from: 3, to: 9 })", context);
        r = __testing.saveReviewSessionAudio({ rootDir, sessionId, buffer: Buffer.concat(opts.body.parts), ffmpegAvailable: audioOk });
      }
      if (action === 'events') r = __testing.appendReviewSessionEvents({ rootDir, sessionId, events: JSON.parse(opts.body) });
      if (action === 'end') r = __testing.endReviewSession({ rootDir, sessionId, ...JSON.parse(opts.body) });
      const body = r.body;
      return { ok: r.status < 400, status: r.status, json: async () => body, text: async () => JSON.stringify(body),
        headers: { get: () => 'application/json' } };
    },
  });
  vm.runInContext([
    'let reviewSession = null; let reviewRecorder = null; let reviewStream = null;',
    'let reviewRecStart = 0; let reviewTimerRAF = 0; let reviewEvents = []; let reviewStartEditHash = null; let reviewStopState = null;',
    extractFunction(appSource, 'formatPreviewSavePrefix'),
    extractFunction(appSource, 'showWriteError'),
    extractFunction(appSource, 'clearWriteError'),
    extractFunction(appSource, 'setReviewRecordingUiActive'),
    extractFunction(appSource, 'updateReviewTimer'),
    ...(appSource.includes('function captureReviewStopState(') ? [extractFunction(appSource, 'captureReviewStopState')] : []),
    extractFunction(appSource, 'stopReviewRecording'),
    extractFunction(appSource, 'sendReviewAudio'),
    extractFunction(appSource, 'sendReviewEvents'),
    extractFunction(appSource, 'sendReviewEnd'),
    extractFunction(appSource, 'logReviewEvent'),
    extractFunction(appSource, 'toggleReviewRecording'),
  ].join('\n'), context);

  await vm.runInContext('toggleReviewRecording()', context);
  nowMs += 1000;
  vm.runInContext("outputTime = 3.0; logReviewEvent('seek', { from: 1, to: 3 });", context);
  nowMs += 2000; // 録音 3.0 秒で停止
  await vm.runInContext('toggleReviewRecording()', context);
  await lastRecorder.stopPromise;

  const sessionDir = path.join(rootDir, 'review', 'sessions', 's-0001');
  const parsed = parseEventsJsonl(fs.readFileSync(path.join(sessionDir, 'events.jsonl'), 'utf8'));
  const end = parsed.events.at(-1);
  assert.equal(end.type, 'end', '音声が失敗しても end が残る');
  assert.equal(end.recT, 3, '停止を押した時点の録音時間（送信・変換の 6 秒を混ぜない）');
  assert.equal(end.timelineT, 3, '停止を押した時点の再生位置');
  assert.equal(parsed.events.some(event => event.type === 'seek' && event.to === 9), false,
    '停止後の操作は録音に入れない');
  const session = JSON.parse(fs.readFileSync(path.join(sessionDir, 'session.json'), 'utf8'));
  assert.equal(session.status, 'recorded', 'セッションが閉じる');
  assert.equal(context.writeErrorBanner.hidden, audioOk, audioOk ? '成功なら通知帯は出ない' : '音声の失敗は通知帯に出す');
}

test('停止を押した時点の録音時間・再生位置・イベント列で閉じる（音声の送信・変換の時間と、その間の操作を混ぜない）', async (t) => {
  await runStopScenario(t, { audioOk: true });
});

test('音声の送信が失敗（ffmpeg 不在の 422）しても events と end を送ってセッションを閉じる', async (t) => {
  await runStopScenario(t, { audioOk: false });
});
