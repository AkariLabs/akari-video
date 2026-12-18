import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { apiReadError } from '../public/preview-format.js';

const indexHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const appSource = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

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

test('index.html: #review-timer にインライン display:none が無く、非遮蔽の録音バッジと通知帯が #preview-message より前にある', () => {
  const timerTag = indexHtml.match(/<span id="review-timer"[^>]*>/u)?.[0];
  assert.ok(timerTag, '#review-timer が存在する');
  assert.doesNotMatch(timerTag, /display\s*:\s*none/iu, '#review-timer にインライン display:none を残さない');
  assert.match(indexHtml, /#review-timer\s*\{[^}]*display:\s*none/u);
  assert.match(indexHtml, /#review-timer\.is-active\s*\{[^}]*display:\s*inline/u);

  const badgeIndex = indexHtml.indexOf('id="review-recording-badge"');
  const bannerIndex = indexHtml.indexOf('id="write-error-banner"');
  const messageIndex = indexHtml.indexOf('id="preview-message"');
  assert.notEqual(badgeIndex, -1, '#review-recording-badge が存在する');
  assert.notEqual(bannerIndex, -1, '#write-error-banner が存在する');
  assert.ok(badgeIndex < messageIndex, '#review-recording-badge は #preview-message より前に置く');
  assert.ok(bannerIndex < messageIndex, '#write-error-banner は #preview-message より前に置く');
  assert.doesNotMatch(
    indexHtml.match(/\.write-error-banner\s*\{[^}]*\}/u)?.[0] ?? '',
    /inset\s*:\s*0/u,
    '通知帯は映像全面を覆わない',
  );
});

function createRecordingUiHarness({ fetchImpl, getUserMediaImpl } = {}) {
  const makeClassList = () => {
    const set = new Set();
    return {
      add: (...xs) => xs.forEach(x => set.add(x)),
      remove: (...xs) => xs.forEach(x => set.delete(x)),
      toggle: (x, force) => {
        const next = force === undefined ? !set.has(x) : Boolean(force);
        if (next) set.add(x); else set.delete(x);
        return next;
      },
      contains: x => set.has(x),
    };
  };
  const reviewRecordBtn = {
    attrs: { 'aria-pressed': 'false' },
    classList: makeClassList(),
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
  };
  const reviewTimer = { textContent: '0:00', classList: makeClassList() };
  const reviewRecordingBadge = { hidden: true };
  const reviewRecordingBadgeTime = { textContent: '0:00' };
  const writeErrorBanner = { hidden: true };
  const writeErrorMessage = { textContent: '' };
  const previewMessage = { hidden: true, title: '', style: {} };
  const previewMessageText = { textContent: '' };

  let nowMs = 1000;
  let stoppedTracks = 0;
  let lastRecorder = null;

  class FakeMediaRecorder {
    constructor(stream, opts) {
      this.stream = stream;
      this.opts = opts;
      this.state = 'inactive';
      this.ondataavailable = null;
      this.onstop = null;
      lastRecorder = this;
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: { size: 4 } });
      this.stopPromise = Promise.resolve(this.onstop?.());
    }
  }

  const context = vm.createContext({
    Blob: class FakeBlob {
      constructor(parts, opts) { this.parts = parts; this.type = opts?.type || ''; }
    },
    MediaRecorder: FakeMediaRecorder,
    navigator: {
      mediaDevices: {
        getUserMedia: getUserMediaImpl || (async () => ({
          getTracks: () => [{ stop: () => { stoppedTracks += 1; } }],
        })),
      },
    },
    fetch: fetchImpl,
    apiReadError,
    performance: { now: () => nowMs },
    requestAnimationFrame: () => 42,
    cancelAnimationFrame: () => {},
    outputTime: 1.25,
    isPlaying: false,
    reviewRecordBtn,
    reviewTimer,
    reviewRecordingBadge,
    reviewRecordingBadgeTime,
    writeErrorBanner,
    writeErrorMessage,
    previewMessage,
    previewMessageText,
    showHint: () => {},
    window: {},
  });

  const code = [
    'let reviewSession = null; let reviewRecorder = null; let reviewStream = null;',
    'let reviewRecStart = 0; let reviewTimerRAF = 0; let reviewEvents = []; let reviewStartEditHash = null; let reviewStopState = null;',
    extractFunction(appSource, 'showMessage'),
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
  ].join('\n');
  vm.runInContext(code, context);

  return {
    context,
    reviewRecordBtn,
    reviewTimer,
    reviewRecordingBadge,
    reviewRecordingBadgeTime,
    writeErrorBanner,
    writeErrorMessage,
    previewMessage,
    previewMessageText,
    getStoppedTracks: () => stoppedTracks,
    getLastRecorder: () => lastRecorder,
    advanceSeconds(sec) { nowMs += sec * 1000; },
  };
}

test('録音中は全面カードを出さず、小さなバッジと経過タイマーを更新する', async () => {
  const calls = [];
  const h = createRecordingUiHarness({
    fetchImpl: async (url) => {
      calls.push(url);
      if (url === '/api/review/start') return { ok: true, status: 200, json: async () => ({ id: 's-0001' }) };
      if (url.endsWith('/snapshot')) return { ok: true, status: 200, json: async () => ({ ok: true, editHash: 'sha256:abc' }) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await vm.runInContext('toggleReviewRecording()', h.context);
  assert.equal(h.previewMessage.hidden, true, '録音中に全面メッセージカードで映像を覆わない');
  assert.equal(h.reviewRecordingBadge.hidden, false, '録音中バッジが表示される');
  assert.equal(h.reviewTimer.classList.contains('is-active'), true, 'タイマーが is-active になる');
  assert.equal(h.reviewRecordBtn.getAttribute('aria-pressed'), 'true');

  h.advanceSeconds(65);
  vm.runInContext('updateReviewTimer()', h.context);
  assert.equal(h.reviewTimer.textContent, '1:05');
  assert.equal(h.reviewRecordingBadgeTime.textContent, '1:05');

  await vm.runInContext('toggleReviewRecording()', h.context);
  await h.getLastRecorder().stopPromise;
  assert.equal(h.reviewRecordingBadge.hidden, true, '録音停止でバッジが閉じる');
  assert.equal(h.reviewTimer.classList.contains('is-active'), false);
  assert.equal(h.reviewRecordBtn.getAttribute('aria-pressed'), 'false');
  assert.equal(h.writeErrorBanner.hidden, true);
  assert.equal(h.getStoppedTracks(), 1);
  assert.ok(calls.includes('/api/review/s-0001/audio'));
  assert.ok(calls.includes('/api/review/s-0001/end'));
});

test('録音送信の HTTP 失敗（!res.ok）を検知し、停止処理の末尾で消さずに非遮蔽通知へ残す', async () => {
  const h = createRecordingUiHarness({
    fetchImpl: async (url) => {
      if (url === '/api/review/start') return { ok: true, status: 200, json: async () => ({ id: 's-0002' }) };
      if (url.endsWith('/snapshot')) return { ok: true, status: 200, json: async () => ({ ok: true, editHash: 'sha256:abc' }) };
      if (url.endsWith('/audio')) {
        return { ok: false, status: 500, json: async () => ({ error: '音声ファイルの変換に失敗しました' }) };
      }
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  await vm.runInContext('toggleReviewRecording()', h.context);
  await vm.runInContext('toggleReviewRecording()', h.context);
  await h.getLastRecorder().stopPromise;

  assert.equal(h.previewMessage.hidden, true, 'エラー時も全面カードで映像を覆わない');
  assert.equal(h.writeErrorBanner.hidden, false, '停止完了後もエラー通知が消されず残る');
  assert.match(h.writeErrorMessage.textContent, /音声ファイルの変換に失敗しました/u);

  vm.runInContext('clearWriteError()', h.context);
  assert.equal(h.writeErrorBanner.hidden, true);

  // /api/review/start 失敗でもトラックを解放し、全面カードではなく非遮蔽通知に残す
  const hStartFail = createRecordingUiHarness({
    fetchImpl: async () => ({ ok: false, status: 500, json: async () => ({ error: 'セッション作成不可' }) }),
  });
  await vm.runInContext('toggleReviewRecording()', hStartFail.context);
  assert.equal(hStartFail.previewMessage.hidden, true);
  assert.equal(hStartFail.reviewRecordingBadge.hidden, true);
  assert.equal(hStartFail.writeErrorBanner.hidden, false);
  assert.match(hStartFail.writeErrorMessage.textContent, /セッション作成不可/u);
  assert.equal(hStartFail.getStoppedTracks(), 1);

  // /events と /end の HTTP 失敗も !res.ok で検知して非遮蔽通知に残す
  for (const [failPath, msg] of [['/events', 'イベント保存失敗'], ['/end', 'セッション終了失敗']]) {
    const hStep = createRecordingUiHarness({
      fetchImpl: async (url) => {
        if (url === '/api/review/start') return { ok: true, status: 200, json: async () => ({ id: 's-0003' }) };
        if (url.endsWith('/snapshot')) return { ok: true, status: 200, json: async () => ({ ok: true, editHash: 'sha256:abc' }) };
        if (url.endsWith(failPath)) return { ok: false, status: 500, json: async () => ({ error: msg }) };
        return { ok: true, status: 200, json: async () => ({ ok: true }) };
      },
    });
    await vm.runInContext('toggleReviewRecording()', hStep.context);
    vm.runInContext("logReviewEvent('play')", hStep.context);
    await vm.runInContext('toggleReviewRecording()', hStep.context);
    await hStep.getLastRecorder().stopPromise;
    assert.equal(hStep.writeErrorBanner.hidden, false);
    assert.match(hStep.writeErrorMessage.textContent, new RegExp(msg, 'u'));
  }
});
