import assert from 'node:assert/strict';
import test from 'node:test';

import {
  bindSlot, deriveSlotGeometry, planSlotDrop, replaceMaterial, resolveSlotTiming,
  slotExpectsKind, slotState, swapPlannedSlot, unbindSlot,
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

test('a normal canvas group named [video] is not rejected by the drop kind check', () => {
  // 分岐点 567dbf132 の planSlotDrop は plan 枠（group + canvas.origin: "plan"）だけを
  // 種別検査し、通常のキャンバスグループは insert だった。名前の末尾だけで拒否しない。
  const edit = {
    version: 2,
    output: { width: 1920, height: 1080, fps },
    sources: [{ id: 'still', path: 'assets/still/a.png' }],
    tracks: [{
      id: 'v1', lane: 'visual', items: [{
        id: 'group-1', name: '見出し [video]', at: 0, duration: 90,
        source: { kind: 'group', canvas: { origin: 'user', durationMode: 'fixed' } },
        items: [{ id: 'child', at: 0, duration: 90, source: { kind: 'media', src: 'still', in: 0, out: 3 } }],
      }],
    }],
  };
  assert.equal(planSlotDrop(edit, 'group-1', 'image').action, 'insert');
  assert.equal(planSlotDrop(edit, 'group-1', 'video').action, 'insert');
});

test('a filled slot still keeps its declared kind after the drop check', () => {
  const edit = baseEdit();
  const bound = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080 } },
  }).edit;
  assert.equal(planSlotDrop(bound, 'slot-1', 'video').action, 'swap');
  assert.equal(planSlotDrop(bound, 'slot-1', 'image').action, 'reject');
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

// 分岐点 567dbf132 の `replaceMaterial`（apps/shell/extensions/akari-annotations/src/common/
// material-replacement.ts）をテスト内へ写したもの。仮枠を使わない差し替えが同じ結果になることを
// 実装同士の突き合わせで固定する（fixture は下の replacementFixture）。
const BASELINE_IMAGE = /\.(png|jpe?g|webp|gif|avif|bmp|tiff?)$/i;
const BASELINE_VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const BASELINE_BROLL = /(?:^|\/)assets\/(broll|still)\//;

function baselineLocate(doc, itemId) {
  for (const track of doc.tracks ?? []) {
    const visit = (items, offset) => {
      for (const item of items) {
        if (item.id === itemId) return { item, track, siblings: items, at: offset + item.at };
        if (Array.isArray(item.items)) {
          const found = visit(item.items, offset + item.at);
          if (found) return found;
        }
      }
    };
    const found = visit(track.items ?? [], 0);
    if (found) return found;
  }
}

function baselinePlanReplacement({ actualDurationS, cutsDurationS }) {
  const round = value => Number(value.toFixed(6));
  const shorter = actualDurationS < cutsDurationS;
  return { in: 0, out: round(shorter ? actualDurationS : cutsDurationS),
    freeze: shorter ? { at_sec: round(actualDurationS), duration_sec: round(cutsDurationS - actualDurationS) } : null };
}

/** updateItem（merge patch）と同じ適用。この patch は source と duration だけを持つ。 */
function baselineApply(doc, itemId, patch) {
  const next = structuredClone(doc);
  const found = baselineLocate(next, itemId);
  const merged = { ...found.item.source };
  for (const [key, value] of Object.entries(patch.source)) {
    if (value === null || value === undefined) delete merged[key];
    else merged[key] = structuredClone(value);
  }
  found.item.source = merged;
  if (Object.prototype.hasOwnProperty.call(patch, 'duration')) found.item.duration = patch.duration;
  return next;
}

function baselineReplaceMaterial(doc, options) {
  const found = baselineLocate(doc, options.itemId);
  const path = doc.sources.find(source => source.id === found.item.source.src)?.path;
  const target = found.track.lane === 'audio'
    ? (found.item.role === 'bgm' ? undefined : { kind: 'audio' })
    : found.track.lane === 'visual' && typeof path === 'string'
      && (BASELINE_IMAGE.test(path) || (BASELINE_VIDEO.test(path) && BASELINE_BROLL.test(path)))
      ? { kind: 'visual' } : undefined;
  if (!target || (target.kind === 'audio') !== (options.kind === 'audio')) throw new Error('invalid target');
  if (found.track.locked) throw new Error('locked');
  if (!options.relativePath) throw new Error('missing path');
  const fps = Number(doc.output?.fps ?? 30);
  if (!Number.isFinite(fps) || fps <= 0) throw new Error('invalid fps');
  const sources = [...doc.sources];
  let source = sources.find(entry => entry.path === options.relativePath);
  if (!source) {
    let serial = 1;
    while (sources.some(entry => entry.id === `src-${serial}`)) serial++;
    source = { id: `src-${serial}`, path: options.relativePath };
    sources.push(source);
  }
  const patch = { source: { src: source.id, in: 0, freeze: null } };
  if (options.kind === 'image') {
    Object.assign(patch.source, { out: found.item.duration / fps, mute: null, speed: null });
  } else if (options.kind === 'audio') {
    const starts = [];
    const visit = (items, offset) => {
      for (const item of items) {
        const at = offset + item.at;
        if (Array.isArray(item.items)) visit(item.items, at);
        else if (item.id !== options.itemId && at >= found.at) starts.push(at);
      }
    };
    visit(found.track.items, 0);
    const nextStart = Math.min(Infinity, ...starts);
    const frames = Math.min(Math.max(1, Math.floor(options.actualDurationS * fps)), nextStart - found.at);
    if (frames <= 0) throw new Error('overlap');
    patch.duration = frames;
    patch.source.out = Math.min(options.actualDurationS, frames / fps);
  } else {
    const plan = baselinePlanReplacement({
      actualDurationS: options.actualDurationS,
      cutsDurationS: found.item.duration / fps
    });
    Object.assign(patch.source, { out: plan.out, freeze: plan.freeze });
  }
  return baselineApply({ ...doc, sources }, options.itemId, patch);
}

function replacementFixture() {
  return {
    version: 2, output: { width: 1920, height: 1080, fps },
    sources: [{ id: 'br', path: 'assets/broll/old/a.mp4' }, { id: 'au', path: 'audio/old.wav' }],
    tracks: [
      { id: 'v1', lane: 'visual', items: [{
        id: 'broll', at: 0, duration: 180, audio: false, transform: { scale: 1.5 },
        source: { kind: 'media', src: 'br', in: 8, out: 11, framing: { fit: 'cover' },
          transition_out: { type: 'dissolve', duration: 0.5 }, mute: false },
      }, {
        id: 'cut-img', at: 180, duration: 60,
        source: { kind: 'media', src: 'br', in: 2, out: 4, speed: 1.2 },
      }] },
      { id: 'a1', lane: 'audio', items: [{
        id: 'vo', at: 0, duration: 60, gain_db: -3,
        source: { kind: 'media', src: 'au', in: 1, out: 3 },
      }, {
        id: 'vo2', at: 90, duration: 30,
        source: { kind: 'media', src: 'au', in: 0, out: 1 },
      }] },
    ],
  };
}

test('replaceMaterial on a non-slot item matches the branch-point result exactly', () => {
  const cases = [
    ['audio:false の B-roll を 5 秒素材へ（in 8 秒）', {
      itemId: 'broll', relativePath: 'assets/broll/new/b.mp4', kind: 'video', actualDurationS: 5,
    }],
    ['画像への差し替え（mute / speed / freeze を消す）', {
      itemId: 'cut-img', relativePath: 'assets/still/new/still.png', kind: 'image',
    }],
    ['音声を 4 秒素材へ（次の葉の手前で切る）', {
      itemId: 'vo', relativePath: 'audio/new.wav', kind: 'audio', actualDurationS: 4,
    }],
  ];
  for (const [name, options] of cases) {
    const edit = replacementFixture();
    const expected = baselineReplaceMaterial(structuredClone(edit), options);
    const actual = replaceMaterial(structuredClone(edit), options);
    assert.deepEqual(actual, expected, name);
  }
});

test('replaceMaterial keeps audio:false, resets in to 0, and clears freeze on a non-slot B-roll', () => {
  const next = replaceMaterial(replacementFixture(), {
    itemId: 'broll', relativePath: 'assets/broll/new/b.mp4', kind: 'video', actualDurationS: 5,
  });
  const item = next.tracks[0].items[0];
  assert.equal(item.audio, false);
  assert.equal(item.duration, 180);
  assert.equal(item.source.in, 0);
  assert.equal(item.source.out, 5);
  assert.deepEqual(item.source.freeze, { at_sec: 5, duration_sec: 1 });
  assert.deepEqual(item.source.framing, { fit: 'cover' });
  assert.deepEqual(item.source.transition_out, { type: 'dissolve', duration: 0.5 });
  assert.equal(item.source.mute, false);
});

test('bindSlot leaves the existing audio field alone when on_audio is not declared', () => {
  const edit = baseEdit();
  edit.tracks[0].items[0].audio = false;
  const { edit: next } = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080, hasAudio: true } },
  });
  assert.equal(next.tracks[0].items[0].audio, false);
  edit.tracks[0].items[0].slot.on_audio = 'keep';
  const { edit: kept } = bindSlot(edit, {
    itemId: 'slot-1', material: { kind: 'media', path: 'assets/broll/clip.mp4',
      probe: { durationSeconds: 3, width: 1920, height: 1080, hasAudio: true } },
  });
  assert.equal(Object.hasOwn(kept.tracks[0].items[0], 'audio'), false);
});

test('swapPlannedSlot updates the media child of an old plan group and keeps the group shape', () => {
  const edit = {
    version: 2, output: { width: 1920, height: 1080, fps },
    sources: [{ id: 'old', path: 'assets/broll/old.mp4' }],
    tracks: [{
      id: 'v1', lane: 'visual', items: [{
        id: 'slot', name: 'シーン', at: 30, duration: 90,
        source: { kind: 'group', canvas: { origin: 'plan', durationMode: 'fixed', intent: 'video' } },
        items: [{
          id: 'child', at: 5, duration: 60,
          source: { kind: 'media', src: 'old', in: 2, out: 4, framing: { fit: 'cover' },
            transition_out: { type: 'dissolve', duration: 0.5 }, fx: [], gain_db: -3, mute: true,
            chroma_key: { color: '#00ff00', similarity: 0.2, smoothness: 0.1, spill: 0.1 } },
        }],
      }],
    }],
  };
  const { doc: next, short } = swapPlannedSlot(edit, {
    slotId: 'slot', relativePath: 'assets/broll/new.mp4', kind: 'video', actualDurationS: 2,
  });
  assert.equal(short, true);
  const group = next.tracks[0].items[0];
  assert.equal(group.id, 'slot');
  assert.equal(group.at, 30);
  assert.equal(group.duration, 90);
  assert.equal(group.source.kind, 'group');
  assert.deepEqual(group.source.canvas,
    { origin: 'plan', durationMode: 'fixed', intent: 'video' });
  assert.equal(group.items.length, 1);
  const child = group.items[0];
  assert.equal(child.id, 'child');
  assert.equal(child.at, 0);
  assert.equal(child.duration, 90);
  assert.equal(child.source.kind, 'media');
  assert.equal(child.source.src, 'src-1');
  assert.equal(child.source.in, 0);
  assert.equal(child.source.out, 2);
  assert.deepEqual(child.source.freeze, { at_sec: 2, duration_sec: 1 });
  assert.deepEqual(child.source.framing, { fit: 'cover' });
  assert.deepEqual(child.source.transition_out, { type: 'dissolve', duration: 0.5 });
  assert.deepEqual(child.source.fx, []);
  assert.equal(child.source.gain_db, -3);
  assert.equal(child.source.mute, true);
  assert.deepEqual(child.source.chroma_key,
    { color: '#00ff00', similarity: 0.2, smoothness: 0.1, spill: 0.1 });
  // media になった item に items が残らない（旧グループを media で上書きしない）。
  const visit = items => {
    for (const item of items) {
      if (item.source?.kind === 'media') assert.equal(Object.hasOwn(item, 'items'), false);
      if (Array.isArray(item.items)) visit(item.items);
    }
  };
  visit(next.tracks[0].items);
  assert.doesNotThrow(() => readEditV2(next));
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
