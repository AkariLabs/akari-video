import assert from 'node:assert/strict';
import test from 'node:test';
import { collectSlotStandinPaths, placeholderTrackScopes } from '../lib/common/slot-preview-model.js';
import { slotCardProjection } from '../lib/common/slot-card-projection.js';

test('placeholderTrackScopes maps each declared track to its hide namespace and ref, skipping captions and audio', () => {
  assert.deepEqual(placeholderTrackScopes([
    { id: 'v1', legacy: { kind: 'layers', ref: 2 } },
    { id: 'html', legacy: { kind: 'overlays', ref: 0 } },
    { id: 'cut', legacy: { kind: 'cuts', ref: 1 } },
    { id: 'cap', legacy: { kind: 'captions' } },
    { id: 'a1', legacy: { kind: 'audio', ref: 0 } },
    { id: 'noref', legacy: { kind: 'layers' } }
  ]), { v1: { scope: 'layers', ref: 2 }, html: { scope: 'overlays', ref: 0 }, cut: { scope: 'cuts', ref: 1 } });
});

test('collectSlotStandinPaths gathers still-image standins from slot leaves, including inside groups, once each', () => {
  const tracks = [
    { id: 't1', items: [
      { id: 'a', source: { kind: 'slot', standin: 'assets/a.png' } },
      { id: 'b', source: { kind: 'slot', standin: 'assets/a.png' } },
      { id: 'v', source: { kind: 'slot', standin: 'assets/clip.mp4' } },
      { id: 'm', source: { kind: 'media', standin: 'assets/ignored.png' } },
      { id: 'g', source: { kind: 'group' }, items: [{ id: 'c', source: { kind: 'slot', standin: 'assets/c.JPG' } }] }
    ] },
    { id: 't2', items: [{ id: 'd', source: { kind: 'slot' } }] },
    null
  ];
  assert.deepEqual(collectSlotStandinPaths(tracks), ['assets/a.png', 'assets/c.JPG']);
  assert.deepEqual(collectSlotStandinPaths(undefined), []);
});

test('the projection carries a standin through and no longer a route', () => {
  const [card] = slotCardProjection([{ id: 's', at: 0, duration: 2, track: 0, standin: 'assets/a.png', route: 'x' }],
    [{ id: 'v1' }], 1, { width: 100, height: 50 }, () => 3);
  assert.equal(card.standin, 'assets/a.png');
  assert.equal('route' in card, false);
});
