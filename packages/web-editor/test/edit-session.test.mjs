import assert from 'node:assert/strict';
import test from 'node:test';
import { EditSession } from '../src/client/edit-session.mjs';

/** 版の照合だけをまねたサーバー。 */
function fakeServer() {
  const state = { revision: 'r0', applied: [], serial: 0, beforeOperate: null };
  const project = () => ({ revision: state.revision, view: {} });
  const advance = () => { state.revision = `r${++state.serial}`; };
  return {
    state, advance,
    client: {
      project: async () => project(),
      operate: async (base, operations) => {
        const hook = state.beforeOperate;
        state.beforeOperate = null;
        hook?.();
        if (base !== state.revision) throw Object.assign(new Error('conflict'), { status: 409, code: 'conflict' });
        state.applied.push(...operations);
        advance();
        return { revision: state.revision, project: project() };
      },
    },
  };
}

async function open() {
  const server = fakeServer();
  const errors = [];
  const session = new EditSession({ client: server.client, onChange() {}, onError: message => errors.push(message) });
  await session.load();
  return { ...server, session, errors };
}
const settle = async session => {
  while (session.inFlight || ['pending', 'saving'].includes(session.status)) await new Promise(resolve => setTimeout(resolve, 1));
};

test('続けた変更は順に保存し、同じ key の入力は最後の内容にまとめる', async () => {
  const { session, state } = await open();
  session.apply(['a'], { key: 'k', delay: 5 });
  session.apply(['ab'], { key: 'k', delay: 5 });
  session.apply(['c']);
  await settle(session);
  assert.deepEqual(state.applied, ['ab', 'c']);
  assert.equal(session.status, 'saved');
});

test('入力中に入った AI の変更は競合になり、人が選ぶまで書かない', async () => {
  for (const [choice, expected] of [['reapply', ['mine']], ['latest', []]]) {
    const { session, state, advance } = await open();
    session.apply(['mine'], { key: 'k', delay: 20 });
    advance();
    await session.noticeRemote(state.revision);
    await settle(session);
    assert.equal(session.status, 'conflict');
    assert.deepEqual(state.applied, []);
    await session.resolveConflict(choice);
    await settle(session);
    assert.deepEqual(state.applied, expected);
    assert.equal(session.status, 'saved');
  }
});

test('書き出しの登録だけの変更では競合にしない', async () => {
  const { session, state, advance } = await open();
  session.apply(['mine'], { delay: 5 });
  advance();
  session.noticeSameContent('r0', state.revision);
  await settle(session);
  assert.deepEqual(state.applied, ['mine']);
});

test('保存中に届いた書き出しの登録は、送り直して保存する', async () => {
  const { session, state, advance } = await open();
  state.beforeOperate = () => { advance(); session.noticeSameContent('r0', state.revision); };
  session.apply(['mine']);
  await settle(session);
  assert.deepEqual(state.applied, ['mine']);
});
