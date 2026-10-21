import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyPlaybook, applyPlaybookToExisting, placeTemplateTracks } from '../src/index.mjs';
import bookSample from './fixtures/playbook-sample/playbook.json' with { type: 'json' };

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==', 'base64');
const sha = value => createHash('sha256').update(value).digest('hex');

function tracksTemplate(slotNotes = []) {
  return {
    ...bookSample, id: 'skeleton', name: '骨組み', depth: 3, license: 'CC0-1.0',
    placeholders: [
      { id: 'main', role: '商品の寄り', kind: 'video', durationHintSec: 2 },
      { id: 'bed', role: '軽い BGM', kind: 'audio', durationHintSec: 2 }
    ],
    template: {
      fps: 30, width: 1080, height: 1920, durationSec: 2,
      slots: [{ placeholder: 'main', item: 'slot-main' }, { placeholder: 'bed', item: 'slot-bed' }],
      media: [{ path: 'template/media/page.html', sha256: sha(PNG), license: 'CC0-1.0', source: 'builtin' }],
      settings: { output: { background: { type: 'color', value: '#112233' }, look: { lut: 'presets/luts/warm.cube' } }, lut: 'presets/luts/warm.cube' },
      reuse_notes: [{ id: 'n1', text: '右側に', by: 'plan', slot: 'slot-main' }],
      tracks: [
        { id: 'v1', lane: 'visual', items: [
          { id: 'slot-main', at: 0, duration: 60, name: '商品の寄り [video]',
            slot: { intent: '商品の寄り', expects: { kind: 'video' }, frame: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, fit: 'cover',
              notes: slotNotes, depends: [{ slot: 'slot-bed', as: 'reference' }] },
            source: { kind: 'slot' } }
        ] },
        { id: 'v2', lane: 'visual', items: [
          { id: 'badge', at: 60, duration: 30, name: '見出し',
            source: { kind: 'html', path: 'template/media/page.html', part: 'title' } }
        ] },
        { id: 'a1', lane: 'audio', items: [
          { id: 'slot-bed', at: 0, duration: 90, name: '軽い BGM', role: 'bgm', link: 'slot-main',
            slot: { intent: '軽い BGM', expects: { kind: 'audio' }, audio_defaults: { ducking: true, duck_db: -12 },
              drafts: { generate: { ref: 'template/drafts/gen.json' } } },
            source: { kind: 'slot' } }
        ] }
      ]
    }
  };
}

const emptyEdit = (extra = {}) => ({ version: 2, output: { width: 1080, height: 1920, fps: 30 }, sources: [], tracks: [], ...extra });

test('placeTemplateTracks writes every template track and keeps slot leaves empty', () => {
  const book = tracksTemplate();
  const result = placeTemplateTracks(emptyEdit(), book, { at: 15 });
  assert.deepEqual(result.tracks.map(track => [track.from, track.id, track.lane]), [['v1', 'v1', 'visual'], ['v2', 'v2', 'visual'], ['a1', 'a1', 'audio']]);
  const [visual, , audio] = result.edit.tracks;
  assert.deepEqual(visual.items.map(item => [item.id, item.at, item.duration]), [['slot-main', 15, 60]]);
  assert.equal(audio.items[0].source.kind, 'slot');
  assert.deepEqual(audio.items[0].slot.audio_defaults, { ducking: true, duck_db: -12 });
  assert.equal(result.edit.output.width, 1080);
  assert.deepEqual(result.slots, book.template.slots);
});

test('placeTemplateTracks rewires ids, depends, link and slots with one mapping table', () => {
  const book = tracksTemplate();
  const existing = emptyEdit({ tracks: [
    { id: 'v1', lane: 'visual', items: [{ id: 'slot-main', at: 0, duration: 10, name: '既存', slot: { intent: '既存' }, source: { kind: 'slot' } }] },
    { id: 'a1', lane: 'audio', items: [{ id: 'slot-bed', at: 0, duration: 10, name: '既存音', slot: { intent: '既存音', expects: { kind: 'audio' } }, source: { kind: 'slot' } }] }
  ] });
  const result = placeTemplateTracks(existing, book, { at: 0 });
  const placedVisual = result.edit.tracks[2];
  const placedAudio = result.edit.tracks[4];
  assert.equal(placedVisual.id, 'v1-2');
  assert.equal(placedAudio.id, 'a1-2');
  const main = placedVisual.items[0];
  const bed = placedAudio.items[0];
  assert.equal(main.id, 'slot-main-2');
  assert.equal(main.slot.from, 'slot-main');
  assert.equal(bed.id, 'slot-bed-2');
  assert.equal(bed.slot.from, 'slot-bed');
  assert.deepEqual(main.slot.depends, [{ slot: 'slot-bed-2', as: 'reference' }]);
  assert.equal(bed.link, 'slot-main-2');
  assert.deepEqual(result.slots, [{ placeholder: 'main', item: 'slot-main-2' }, { placeholder: 'bed', item: 'slot-bed-2' }]);
});

test('applyPlaybook copies tracks, media, drafts and settings into a new project', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'akari-template-tracks-'));
  try {
    const project = path.join(root, 'project'); const playbook = path.join(root, 'playbook');
    await fs.mkdir(path.join(playbook, 'template', 'media'), { recursive: true });
    await fs.mkdir(path.join(playbook, 'template', 'drafts'), { recursive: true });
    await fs.mkdir(path.join(project, '.akari', 'reports'), { recursive: true });
    await fs.mkdir(path.join(project, 'planning'), { recursive: true });
    await fs.writeFile(path.join(playbook, 'template', 'media', 'page.html'), PNG);
    await fs.writeFile(path.join(playbook, 'template', 'drafts', 'gen.json'), '{"prompt":"x"}');
    const book = tracksTemplate();
    await fs.writeFile(path.join(playbook, 'playbook.json'), JSON.stringify(book));
    await fs.writeFile(path.join(playbook, 'playbook.md'), (await fs.readFile(new URL('./fixtures/playbook-sample/playbook.md', import.meta.url), 'utf8'))
      .replace(/^# .+$/m, '# 骨組み'));
    await fs.writeFile(path.join(project, 'edit.json'), JSON.stringify(emptyEdit()));
    await fs.writeFile(path.join(project, '.akari', 'intake.json'), JSON.stringify({ target: { duration_s: null } }));
    const applied = await applyPlaybook({ projectDir: project, playbookDir: playbook });
    assert.equal(applied.placeholdersAdded, 0);
    const edit = JSON.parse(await fs.readFile(path.join(project, 'edit.json'), 'utf8'));
    assert.deepEqual(edit.tracks.map(track => [track.id, track.lane]), [['v1', 'visual'], ['v2', 'visual'], ['a1', 'audio']]);
    assert.equal(edit.tracks[0].items[0].source.kind, 'slot');
    assert.equal(edit.tracks[1].items[0].source.path, 'assets/templates/skeleton/page.html');
    assert.ok((await fs.stat(path.join(project, 'assets/templates/skeleton/page.html'))).isFile());
    assert.equal(edit.tracks[2].items[0].slot.drafts.generate.ref, 'assets/templates/skeleton/gen.json');
    assert.ok((await fs.stat(path.join(project, 'assets/templates/skeleton/gen.json'))).isFile());
    assert.deepEqual(edit.output.background, { type: 'color', value: '#112233' });
    assert.deepEqual(edit.output.look, { lut: 'presets/luts/warm.cube' });
    const ledger = JSON.parse(await fs.readFile(path.join(project, '.akari', 'asset-references.json'), 'utf8'));
    assert.deepEqual(ledger.references.map(ref => `${ref.category}/${ref.id}`), ['templates/skeleton']);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('applying a tracks template twice suffixes ids and remaps the copied slots', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'akari-template-tracks-twice-'));
  try {
    const project = path.join(root, 'project'); const playbook = path.join(root, 'playbook');
    await fs.mkdir(path.join(playbook, 'template', 'media'), { recursive: true });
    await fs.mkdir(path.join(playbook, 'template', 'drafts'), { recursive: true });
    await fs.mkdir(path.join(project, '.akari', 'reports'), { recursive: true });
    await fs.mkdir(path.join(project, 'planning'), { recursive: true });
    await fs.writeFile(path.join(playbook, 'template', 'media', 'page.html'), PNG);
    await fs.writeFile(path.join(playbook, 'template', 'drafts', 'gen.json'), '{"prompt":"x"}');
    await fs.writeFile(path.join(playbook, 'playbook.json'), JSON.stringify(tracksTemplate()));
    await fs.writeFile(path.join(playbook, 'playbook.md'), (await fs.readFile(new URL('./fixtures/playbook-sample/playbook.md', import.meta.url), 'utf8'))
      .replace(/^# .+$/m, '# 骨組み'));
    await fs.writeFile(path.join(project, 'edit.json'), JSON.stringify(emptyEdit()));
    await fs.writeFile(path.join(project, '.akari', 'intake.json'), JSON.stringify({ target: { duration_s: null } }));
    await applyPlaybookToExisting({ projectDir: project, playbookDir: playbook });
    const second = await applyPlaybookToExisting({ projectDir: project, playbookDir: playbook });
    const edit = JSON.parse(await fs.readFile(path.join(project, 'edit.json'), 'utf8'));
    const ids = edit.tracks.flatMap(track => track.items.map(item => item.id));
    assert.deepEqual([...new Set(ids)].length, ids.length);
    assert.ok(ids.includes('slot-main-2'));
    const secondTrack = edit.tracks.find(track => track.id === 'v1-2');
    assert.equal(secondTrack.items[0].slot.from, 'slot-main');
    assert.equal(secondTrack.items[0].slot.depends[0].slot, 'slot-bed-2');
    assert.match(second.playbookJsonPath, /playbook-skeleton\.json$/);
    const copied = JSON.parse(await fs.readFile(second.playbookJsonPath, 'utf8'));
    assert.deepEqual(copied.template.slots, [{ placeholder: 'main', item: 'slot-main-2' }, { placeholder: 'bed', item: 'slot-bed-2' }]);
    assert.deepEqual(copied.template.reuse_notes, [{ id: 'n1', text: '右側に', by: 'plan', slot: 'slot-main-2' }]);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
