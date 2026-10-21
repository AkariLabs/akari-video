import assert from 'node:assert/strict';
import test from 'node:test';

import {
  bindSlot, deriveSlotGeometry, planSlotDrop, replaceMaterial, resolveSlotTiming,
  slotExpectsKind, slotState, unbindSlot,
} from '../lib/slot.js';
import { readEditV2 } from '../lib/edit-v2.js';
import { readInternalEdit } from '../lib/internal-model.js';

const fps = 30;

function baseEdit(overrides = {}) {
  return {
    version: 2,
    output: { width: 1920, height: 1080, fps },
    sources: [{ id: 'main', path: 'assets/talk.mp4' }, { id: 'music', path: 'assets/music.wav' }],
    tracks: [
      {
        id: 'v1', lane: 'visual', items: [{
          id: 'slot-1', name: '商品の寄り [video]', at: 30, duration: 90,
          transform: { scale: 1.25 }, adjust: { basic: { exposure: 0.2 } },
          source: { kind: 'slot' },
          slot: {
            intent: '手触りが伝わる寄り', expects: { kind: 'video' },
            route: 'generate', on_short: 'freeze', on_long: 'trim_start',
            notes: [{ id: 'n1', by: 'plan', text: '右側に' }], from: 'legacy-1',
          },
        }],
      },
      { id: 'a1', lane: 'audio', items: [] },
    ],
    ...overrides,
  };
}

function withFrame(edit, frame, fit = 'contain') {
  edit.tracks[0].items[0].slot.frame = frame;
  edit.tracks[0].items[0].slot.fit = fit;
  return edit;
}

test('slot state is derived, not stored', () => {
  assert.equal(slotState({ source: { kind: 'slot' } }), 'empty');
  assert.equal(slotState({ source: { kind: 'slot', standin: 'assets/a.png' } }), 'draft');
  assert.equal(slotState({ source: { kind: 'media' } }), 'filled');
  assert.equal(slotState({ locked: true, source: { kind: 'slot' } }), 'locked');
  assert.equal(slotState(undefined), 'empty');
});

test('expects.kind wins over the [video] name suffix, and the suffix is the fallback', () => {
  assert.equal(slotExpectsKind({ name: 'x [image]', slot: { expects: { kind: 'video' } } }), 'video');
  assert.equal(slotExpectsKind({ name: 'x [image]', slot: {} }), 'image');
  assert.equal(slotExpectsKind({ name: 'x [audio]' }), 'audio');
  assert.equal(slotExpectsKind({ name: 'x' }), undefined);
});

test('timing: frame duration wins, in is preserved, short freezes and long trims', () => {
  assert.deepEqual(resolveSlotTiming({ frameSeconds: 3, inSeconds: 1, actualSeconds: 10 }), { in: 1, out: 4 });
  assert.deepEqual(resolveSlotTiming({ frameSeconds: 3, inSeconds: 0, actualSeconds: 1.5 }),
    { in: 0, out: 1.5, freeze: { at_sec: 1.5, duration_sec: 1.5 } });
  assert.deepEqual(resolveSlotTiming({ frameSeconds: 3, inSeconds: 1, actualSeconds: 2 }),
    { in: 1, out: 2, freeze: { at_sec: 2, duration_sec: 2 } });
  assert.deepEqual(resolveSlotTiming({ frameSeconds: 3, inSeconds: 1, actualSeconds: 10, onLong: 'trim_center' }),
    { in: 4, out: 7 });
  assert.deepEqual(resolveSlotTiming({ frameSeconds: 3, inSeconds: 1, actualSeconds: 10, onLong: 'speed' }),
    { in: 1, out: 10, speed: 3 });
  assert.deepEqual(resolveSlotTiming({ frameSeconds: 3, inSeconds: 0, actualSeconds: 1.5, onShort: 'speed' }),
    { in: 0, out: 1.5, speed: 0.5 });
});

test('geometry: contain centers and scales the box, cover adds a source crop', () => {
  const contain = deriveSlotGeometry({ frame: { x: 0.1, y: 0.2, w: 0.4, h: 0.4 },
    probe: { width: 1920, height: 1080 }, output: { width: 1920, height: 1080 } });
  assert.equal(contain.crop, undefined);
  assert.equal(contain.transform.x, -384);
  assert.equal(contain.transform.y, -108);
  assert.equal(contain.transform.scale, 0.4);
  const cover = deriveSlotGeometry({ frame: { x: 0, y: 0, w: 0.25, h: 0.5 }, fit: 'cover',
    probe: { width: 1920, height: 1080 }, output: { width: 1920, height: 1080 } });
  assert.equal(cover.transform.scale, 0.5);
  assert.deepEqual(cover.crop, { x: 0.25, y: 0, w: 0.5, h: 1, rotate: 0 });
  const source = deriveSlotGeometry({ frame: { x: 0, y: 0, w: 0.5, h: 0.5 },
    probe: { width: 1920, height: 1080 }, output: { width: 1920, height: 1080, geometry: 'source' } });
  assert.equal(source.transform.scale, 0.5);
  assert.match(deriveSlotGeometry({ frame: { x: 0, y: 0, w: 0.5, h: 0.5 },
    output: { width: 1920, height: 1080 } }).warning, /実寸/);
});

test('bindSlot keeps id/at/duration and the slot field while replacing only source', () => {
  const edit = baseEdit();
  const before = structuredClone(edit);
  const { edit: next, diagnostics } = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080, hasAudio: true } },
  });
  assert.deepEqual(edit, before, 'input is not mutated');
  const item = next.tracks[0].items[0];
  assert.equal(item.id, 'slot-1');
  assert.equal(item.at, 30);
  assert.equal(item.duration, 90);
  assert.equal(item.source.kind, 'media');
  assert.equal(item.source.out, 3);
  assert.deepEqual(item.slot, before.tracks[0].items[0].slot);
  assert.deepEqual(item.transform, { scale: 1.25 });
  assert.deepEqual(item.adjust, { basic: { exposure: 0.2 } });
  assert.deepEqual(diagnostics.filter(entry => entry.severity === 'error'), []);
  assert.equal(readEditV2(next).tracks[0].items[0].source.kind, 'media');
});

test('bindSlot reports kind errors and fit warnings without changing the source on an error', () => {
  const edit = baseEdit();
  const wrong = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/a.wav', probe: { durationSeconds: 2 } },
  });
  assert.equal(wrong.diagnostics[0].severity, 'error');
  assert.equal(wrong.edit.tracks[0].items[0].source.kind, 'slot');
  edit.tracks[0].items[0].slot.expects = { kind: 'video', aspect: '16:9', audio: 'required', color: 'rec709' };
  const warnings = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1280, height: 960, hasAudio: false, color: 'log' } },
  });
  assert.equal(warnings.edit.tracks[0].items[0].source.kind, 'media');
  assert.ok(warnings.diagnostics.some(entry => entry.code === 'slot.audio-required'));
  assert.ok(warnings.diagnostics.some(entry => entry.code === 'slot.color-mismatch'));
  assert.ok(warnings.diagnostics.some(entry => entry.code === 'slot.aspect-mismatch'));
});

test('bindSlot derives transform/crop from frame, and honors on_audio', () => {
  const edit = withFrame(baseEdit(), { x: 0.5, y: 0.25, w: 0.25, h: 0.5 }, 'cover');
  edit.tracks[0].items[0].slot.expects.audio = 'required';
  edit.tracks[0].items[0].slot.on_audio = 'mute';
  const { edit: next } = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080, hasAudio: true } },
  });
  const item = next.tracks[0].items[0];
  assert.equal(item.audio, false);
  assert.deepEqual(item.transform, { x: 240, y: 0, scale: 0.5 });
  assert.deepEqual(item.crop, { x: 0.25, y: 0, w: 0.5, h: 1, rotate: 0 });
});

test('bindSlot copies audio defaults to the audio-lane item fields and respects lane kind', () => {
  const edit = baseEdit();
  edit.tracks[1].items = [{
    id: 'a-slot', at: 0, duration: 60, source: { kind: 'slot' },
    slot: { expects: { kind: 'audio' }, route: 'import',
      audio_defaults: { gain_db: -6, fade_in: 0.2, ducking: true } },
  }];
  const { edit: next, diagnostics } = bindSlot(edit, {
    itemId: 'a-slot', material: { kind: 'media', path: 'assets/hit.wav', probe: { durationSeconds: 1 } },
  });
  const item = next.tracks[1].items[0];
  assert.equal(item.source.kind, 'media');
  assert.equal(item.gain_db, -6);
  assert.equal(item.fade_in, 0.2);
  assert.equal(item.ducking, true);
  assert.equal(item.slot.expects.kind, 'audio');
  assert.deepEqual(diagnostics.filter(entry => entry.severity === 'error'), []);
});

test('unbindSlot returns to an empty slot and keeps the slot field', () => {
  const edit = baseEdit();
  const bound = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080 } },
  }).edit;
  const { edit: unbound } = unbindSlot(bound, { itemId: 'slot-1' });
  const item = unbound.tracks[0].items[0];
  assert.equal(item.source.kind, 'slot');
  assert.deepEqual(item.slot, edit.tracks[0].items[0].slot);
  assert.equal(item.id, 'slot-1');
  assert.equal(item.at, 30);
  assert.equal(item.duration, 90);
  assert.equal(slotState(item), 'empty');
});

test('planSlotDrop prefers expects.kind over the name suffix', () => {
  const edit = baseEdit();
  edit.tracks[0].items[0].name = 'x [image]';
  edit.tracks[0].items[0].slot.expects.kind = 'video';
  assert.equal(planSlotDrop(edit, 'slot-1', 'video').action, 'insert');
  assert.equal(planSlotDrop(edit, 'slot-1', 'image').action, 'reject');
  const draft = structuredClone(edit);
  draft.tracks[0].items[0].source.standin = 'assets/a.png';
  assert.equal(planSlotDrop(draft, 'slot-1', 'video').action, 'swap');
});

test('replaceMaterial routes through bindSlot and stops overwriting in with 0', () => {
  const edit = {
    version: 2, output: { width: 1920, height: 1080, fps },
    sources: [{ id: 'old', path: 'assets/broll/old/a.mp4' }],
    tracks: [{ id: 'v', lane: 'visual', items: [{
      id: 'item', at: 30, duration: 180, transform: { scale: 1.5 },
      source: { kind: 'media', src: 'old', in: 1, out: 7 },
    }] }],
  };
  const next = replaceMaterial(edit, {
    itemId: 'item', relativePath: 'assets/broll/new.mp4', kind: 'video', actualDurationS: 4.9,
  });
  assert.equal(next.tracks[0].items[0].duration, 180);
  assert.equal(next.tracks[0].items[0].source.in, 1);
  assert.equal(next.tracks[0].items[0].source.out, 4.9);
  assert.deepEqual(next.tracks[0].items[0].source.freeze, { at_sec: 4.9, duration_sec: 2.1 });
});

test('bindSlot carries the slot transition_out to the media source and unbindSlot restores it', () => {
  const edit = baseEdit();
  edit.tracks[0].items[0].source.transition_out = { type: 'dissolve', duration: 0.4 };
  const { edit: bound, diagnostics } = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080 } },
  });
  assert.deepEqual(diagnostics.filter(entry => entry.severity === 'error'), []);
  const media = bound.tracks[0].items[0].source;
  assert.equal(media.kind, 'media');
  assert.deepEqual(media.transition_out, { type: 'dissolve', duration: 0.4 });
  const { edit: unbound } = unbindSlot(bound, { itemId: 'slot-1' });
  assert.deepEqual(unbound.tracks[0].items[0].source,
    { kind: 'slot', transition_out: { type: 'dissolve', duration: 0.4 } });
});

test('internal-model projects the slot transition_out onto the placeholder source and declaration', () => {
  const edit = baseEdit();
  edit.tracks[0].items[0].source.transition_out = { type: 'fade', duration: 0.3 };
  const internal = readInternalEdit(edit);
  const item = internal.tracks[0].items[0];
  assert.equal(item.source.kind, 'placeholder');
  assert.deepEqual(item.source.transition_out, { type: 'fade', duration: 0.3 });
  assert.deepEqual(item.declaration.transition_out, { type: 'fade', duration: 0.3 });
});

test('bindSlot leaves the material transition alone when the slot declares none, and keeps null explicit', () => {
  const edit = baseEdit();
  const { edit: bound } = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080 } },
  });
  assert.equal(Object.hasOwn(bound.tracks[0].items[0].source, 'transition_out'), false);
  const cleared = baseEdit();
  cleared.tracks[0].items[0].source.transition_out = null;
  const { edit: next } = bindSlot(cleared, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080 } },
  });
  assert.equal(next.tracks[0].items[0].source.transition_out, null);
});
