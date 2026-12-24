import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.mjs';
import { apply, durationFrames, findItem } from '../src/operations.mjs';

const media = { a: { name: 'a.mp4', path: 'media/a.mp4', kind: 'video', duration: 6 } };
const add = [{ type: 'add-media', src: 'a' }];

/** 保存先の代わり。failSet: 'lost' = 届かず失敗 / 'late' = 届いたのに失敗と返る */
function fakeDb() {
  const state = { data: null, failSet: null, listeners: [] };
  const snapshot = () => ({ exists: Boolean(state.data), data: () => structuredClone(state.data), metadata: {} });
  const ref = {
    get: async () => snapshot(),
    set: async value => {
      const mode = state.failSet;
      state.failSet = null;
      if (mode !== 'lost') state.data = structuredClone(value);
      if (mode) throw new Error(mode);
    },
    onSnapshot: listener => { state.listeners.push(listener); listener(snapshot()); return () => {}; },
  };
  return { state, notify: () => state.listeners.forEach(listener => listener(snapshot())), doc: () => ref };
}

function open(db, clientId = 'me') {
  const notices = [];
  const session = new Session({ id: 'p', name: '名前', db, clientId, media, onChange() {}, onNotice: notice => notices.push(notice) });
  session.start();
  return { session, notices };
}
const finish = session => session.stop();

test('変更を保存し、開き直すと同じ編集に戻る', async () => {
  const db = fakeDb();
  const { session } = open(db);
  session.commit(add, { note: '追加' });
  await session.flush();
  assert.equal(session.status, 'saved');
  assert.equal(db.state.data.rev, 1);
  assert.equal(db.state.data.log[0].note, '追加');
  finish(session);
  const { session: again } = open(db);
  assert.deepEqual(again.edit, session.edit);
  finish(again);
});

test('先に入ったほかの変更を消さず、その上に自分の操作を当てる', async () => {
  const db = fakeDb();
  const { session, notices } = open(db);
  session.commit(add);
  await session.flush();
  const other = apply(db.state.data.edit, [{ type: 'add-text', text: 'AI の題名', at: 0, duration: 90 }], media).edit;
  db.state.data = { ...db.state.data, edit: other, rev: 2, clientId: 'claude', updatedBy: 'ai', log: [{ at: 1, by: 'ai', note: '題名' }] };
  session.commit([{ type: 'set', id: 'cut-1', opacity: 0.5 }]);
  await session.flush();
  assert.equal(db.state.data.rev, 3);
  assert.equal(findItem(db.state.data.edit, 'cut-1').item.opacity, 0.5);
  assert.ok(findItem(db.state.data.edit, 'title-1'));
  assert.equal(notices.length, 1);
  finish(session);
});

for (const mode of ['lost', 'late']) {
  test(`保存が失敗と返ったとき（${mode}）も、操作は 1 回だけ保存される`, async () => {
    const db = fakeDb();
    const { session } = open(db);
    db.state.failSet = mode;
    session.commit(add);
    const { warn } = console;
    console.warn = () => {};
    await session.flush();
    console.warn = warn;
    assert.equal(session.status, 'offline');
    await session.flush();
    assert.equal(session.status, 'saved');
    assert.equal(durationFrames(db.state.data.edit), 180);
    assert.deepEqual(session.edit, db.state.data.edit);
    finish(session);
  });
}

test('取り消しとやり直し。続けて打った文字は 1 回で戻る', () => {
  const { session } = open(null);
  session.commit([{ type: 'add-text', text: '題', at: 0, duration: 90 }]);
  for (const text of ['題名', '題名です']) session.commit([{ type: 'set-text', id: 'title-1', text }], { key: 'text:title-1' });
  const title = () => findItem(session.edit, 'title-1').item.source.params.title;
  assert.equal(title(), '題名です');
  session.undo();
  assert.equal(title(), '題');
  session.redo();
  assert.equal(title(), '題名です');
  finish(session);
});
