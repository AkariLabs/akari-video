// 仮枠の右パネルの純関数（common/slot-panel.ts）。
// 状態は edit-store の slotState で導出し、欄の写しは slotPanelPatch 1 本を通る。
//   npm run build && node --test test/slot-panel.test.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  SLOT_ROUTES, SLOT_STATE_LABEL_KEYS, SLOT_STATE_STEPS, SlotFieldError, addSlotDependency, addSlotNote,
  removeSlotDependency, removeSlotNote, slotChip, slotDraftPatch, slotNoteId, slotPanelModel, slotPanelPatch,
  slotRouteColor, slotStateStep
} = require('../lib/common/slot-panel.js');

const emptySlot = (extra = {}) => ({
  id: 'slot-1', at: 240, duration: 120, source: { kind: 'slot' },
  slot: { route: 'generate', expects: { kind: 'video' }, intent: '手触りが伝わる寄り', ...extra }
});

test('状態は slotState の導出（空 / 下書き / 埋まった / 確定）と 4 段の歩み', () => {
  assert.deepEqual(SLOT_STATE_STEPS, ['empty', 'draft', 'filled', 'locked']);
  const states = [
    [{ ...emptySlot() }, 'empty', 0],
    [{ ...emptySlot(), source: { kind: 'slot', standin: 'assets/standin.png' } }, 'draft', 1],
    [{ ...emptySlot(), source: { kind: 'media', src: 'src-1' } }, 'filled', 2],
    [{ ...emptySlot(), locked: true }, 'locked', 3]
  ];
  for (const [item, state, step] of states) {
    assert.equal(slotPanelModel(item).state, state);
    assert.equal(slotPanelModel(item).step, step);
    assert.equal(slotStateStep(state), step);
  }
  assert.deepEqual(SLOT_STATE_STEPS.map(state => SLOT_STATE_LABEL_KEYS[state]), [
    'annotations.slotPanel.label.stateEmpty', 'annotations.slotPanel.label.stateDraft',
    'annotations.slotPanel.label.stateFilled', 'annotations.slotPanel.label.stateLocked'
  ]);
});

test('作り方の 5 色はモックのまま。未知の route は未定の色へ落ちる', () => {
  assert.deepEqual(SLOT_ROUTES.map(entry => [entry.route, entry.color]), [
    ['shoot', '#a8b4c3'], ['import', '#a8b4c3'], ['author', '#4fd39a'],
    ['generate', '#b28dff'], ['external', '#ff9f3d'], ['undecided', '#ffcf5c']
  ]);
  assert.equal(slotRouteColor('generate'), '#b28dff');
  assert.equal(slotRouteColor('nope'), '#ffcf5c');
  assert.equal(slotRouteColor(undefined), '#ffcf5c');
});

test('パネルは slot 欄の値をそのまま読み、作り方は未定へ落ちる', () => {
  const item = emptySlot({
    frame: { x: 0.2, y: 0.1, w: 0.6, h: 0.6 }, fit: 'cover', on_audio: 'keep',
    on_short: 'freeze', on_long: 'trim_start', look: 'presets/looks/warm.json',
    depends: [{ slot: 'slot-hands', as: 'first_frame' }],
    notes: [{ id: 'n1', by: 'plan', text: '右側に' }],
    drafts: { generate: { ref: 'drafts/gen.json' } }, role: 'broll',
    audio_defaults: { gain_db: -18, ducking: true }
  });
  const model = slotPanelModel(item);
  assert.equal(model.intent, '手触りが伝わる寄り');
  assert.equal(model.expectsKind, 'video');
  assert.deepEqual(model.frame, { x: 0.2, y: 0.1, w: 0.6, h: 0.6 });
  assert.equal(model.fit, 'cover');
  assert.equal(model.onAudio, 'keep');
  assert.equal(model.onShort, 'freeze');
  assert.equal(model.onLong, 'trim_start');
  assert.equal(model.look, 'presets/looks/warm.json');
  assert.equal(model.role, 'broll');
  assert.deepEqual(model.depends, [{ slot: 'slot-hands', as: 'first_frame' }]);
  assert.deepEqual(model.notes, [{ id: 'n1', by: 'plan', text: '右側に' }]);
  assert.equal(model.draftRef, 'drafts/gen.json');
  assert.deepEqual(model.audioDefaults, { gain_db: -18, ducking: true });

  const undecided = slotPanelModel({ id: 's', at: 0, duration: 1, source: { kind: 'slot' }, slot: {} });
  assert.equal(undecided.route, 'undecided');
  assert.equal(undecided.routeColor, '#ffcf5c');
  assert.equal(undecided.intent, '');
  assert.deepEqual(undecided.notes, []);
  assert.equal(slotPanelModel(undefined).state, 'empty');
});

test('作り方を切り替えても、他の route の下書きは残る（§10 の「作り方別の欄」）', () => {
  const item = emptySlot({ drafts: { shoot: { ref: 'drafts/shoot.md' } } });
  const switched = slotPanelPatch(item, 'slot.route', 'author');
  assert.equal(switched.route, 'author');
  assert.deepEqual(switched.drafts, { shoot: { ref: 'drafts/shoot.md' } });
  const withDraft = slotDraftPatch({ slot: switched }, 'author', ' parts/title.html ');
  assert.deepEqual(withDraft.drafts, { shoot: { ref: 'drafts/shoot.md' }, author: { ref: 'parts/title.html' } });
  const cleared = slotDraftPatch({ slot: withDraft }, 'author', '');
  assert.deepEqual(cleared.drafts, { shoot: { ref: 'drafts/shoot.md' } });
  assert.equal(slotDraftPatch({ slot: withDraft }, 'author', '').drafts.author, undefined);
});

test('目的・受ける種類・設定の欄は消すと既定へ戻る', () => {
  const item = emptySlot({ fit: 'cover', on_audio: 'mute' });
  assert.equal('intent' in slotPanelPatch(item, 'slot.intent', '  '), false);
  assert.equal(slotPanelPatch(item, 'slot.intent', '新しい目的').intent, '新しい目的');
  assert.deepEqual(slotPanelPatch(item, 'slot.expects.kind', 'part').expects, { kind: 'part' });
  // 種類を外すと expects ごと消える（名前末尾 [video] の fallback に戻る）。
  assert.equal(slotPanelPatch(item, 'slot.expects.kind', null).expects, undefined);
  assert.equal(slotPanelPatch(item, 'slot.fit', '').fit, undefined);
  assert.equal(slotPanelPatch(item, 'slot.on_audio', null).on_audio, undefined);
  assert.equal(slotPanelPatch(item, 'slot.on_long', 'speed').on_long, 'speed');
  assert.equal(slotPanelPatch(item, 'slot.look', '').look, undefined);
  assert.equal(slotPanelPatch(item, 'slot.role', 'broll').role, 'broll');
});

test('frame は 0..1 の箱。壊れた値は i18n キー付きで弾く', () => {
  const item = emptySlot();
  assert.deepEqual(slotPanelPatch(item, 'slot.frame', { x: 0.1, y: 0.2, w: 0.3, h: 0.4 }).frame,
    { x: 0.1, y: 0.2, w: 0.3, h: 0.4 });
  assert.equal(slotPanelPatch(item, 'slot.frame', null).frame, undefined);
  for (const bad of [
    { x: 0.9, y: 0, w: 0.2, h: 0.5 }, { x: 0, y: 0.9, w: 0.1, h: 0.2 },
    { x: 0, y: 0, w: 0, h: 0.5 }, { x: -0.1, y: 0, w: 0.2, h: 0.5 }, { x: 0, y: 0, w: 'wide', h: 1 }
  ]) {
    assert.throws(() => slotPanelPatch(item, 'slot.frame', bad), (error) => {
      assert.ok(error instanceof SlotFieldError);
      assert.equal(error.key, 'annotations.slotPanel.message.invalidFrame');
      return true;
    });
  }
});

test('列挙の欄は既定値以外を弾く', () => {
  const item = emptySlot();
  const rejects = [
    ['slot.route', 'nope', 'annotations.slotPanel.message.invalidRoute'],
    ['slot.expects.kind', 'gif', 'annotations.slotPanel.message.invalidExpectsKind'],
    ['slot.fit', 'stretch', 'annotations.slotPanel.message.invalidFit'],
    ['slot.on_audio', 'loud', 'annotations.slotPanel.message.invalidOnAudio'],
    ['slot.on_short', 'loop', 'annotations.slotPanel.message.invalidOnShort'],
    ['slot.on_long', 'trim_end', 'annotations.slotPanel.message.invalidOnLong'],
    ['slot.notes', 'nope', 'annotations.slotPanel.message.invalidNote'],
    ['slot.depends', [{ slot: '' }], 'annotations.slotPanel.message.invalidDependency'],
    ['slot.audio_defaults', { gain_db: 'loud' }, 'annotations.slotPanel.message.invalidAudioDefaults'],
    ['slot.drafts', 'drafts/x.md', 'annotations.slotPanel.message.invalidDraft'],
    ['slot.unknown', 1, 'annotations.slotPanel.message.invalidField'],
    ['transform.x', 1, 'annotations.slotPanel.message.invalidField']
  ];
  for (const [path, value, key] of rejects) {
    assert.throws(() => slotPanelPatch(item, path, value), (error) => error instanceof SlotFieldError
      && error.key === key, `${path} = ${JSON.stringify(value)}`);
  }
});

test('メモと依存は足す・消すができ、依存の重複は増えない', () => {
  const item = emptySlot({ notes: [{ id: 'n1', by: 'plan', text: '右側に' }] });
  assert.equal(slotNoteId(item), 'n2');
  const added = addSlotNote(item, { id: 'n2', by: 'user', text: '木目が見える角度で' });
  assert.deepEqual(added.notes.map(note => note.id), ['n1', 'n2']);
  assert.deepEqual(removeSlotNote({ slot: added }, 'n1').notes.map(note => note.id), ['n2']);

  const withDependency = addSlotDependency(item, { slot: 'slot-hands', as: 'first_frame' });
  assert.deepEqual(withDependency.depends, [{ slot: 'slot-hands', as: 'first_frame' }]);
  assert.deepEqual(addSlotDependency({ slot: withDependency }, { slot: 'slot-hands', as: 'first_frame' }).depends,
    [{ slot: 'slot-hands', as: 'first_frame' }]);
  assert.equal(removeSlotDependency({ slot: withDependency }, 0).depends, undefined);
});

test('タイムラインの見た目: slot 欄が無ければ点線を出さない', () => {
  assert.deepEqual(slotChip({ id: 'clip', source: { kind: 'media' } }), { isSlot: false });
  assert.deepEqual(slotChip(undefined), { isSlot: false });
  assert.deepEqual(slotChip(emptySlot()), { isSlot: true, state: 'empty', route: 'generate', color: '#b28dff' });
  const filled = { ...emptySlot(), source: { kind: 'media', src: 'src-1' } };
  assert.deepEqual(slotChip(filled), { isSlot: true, state: 'filled', route: 'generate', color: '#b28dff' });
});
