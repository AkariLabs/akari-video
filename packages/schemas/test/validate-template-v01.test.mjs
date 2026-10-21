import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validatePlaybook } from '../validate-playbook.mjs';
import sample from '../../project-scaffold/test/fixtures/playbook-sample/playbook.json' with { type: 'json' };

// template v0.1（contract-2026-10-16-template-v0.md の追記）: 複数トラック・slot の葉・設定・再利用メモ。
function tracksTemplate(media) {
  return {
    ...sample, depth: 3, license: 'CC0-1.0',
    placeholders: [
      { id: 'main', role: '商品の寄り', kind: 'video', durationHintSec: 1 },
      { id: 'bed', role: '軽い BGM', kind: 'audio', durationHintSec: 1 }
    ],
    template: {
      fps: 30, width: 1080, height: 1920, durationSec: 1,
      slots: [{ placeholder: 'main', item: 'slot-main' }, { placeholder: 'bed', item: 'slot-bed' }],
      media,
      settings: { output: { background: { type: 'color', value: '#112233' } }, audio: { bgm: { ducking: true } } },
      reuse_notes: [{ id: 'n1', text: '価格の吹き出しと重ならない右側に', by: 'plan', slot: 'slot-main' }],
      tracks: [
        { id: 'v1', lane: 'visual', items: [
          { id: 'slot-main', at: 0, duration: 30, name: '商品の寄り [video]',
            slot: { intent: '商品の寄り', expects: { kind: 'video' }, role: 'broll', frame: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
              fit: 'cover', on_audio: 'mute', look: 'presets/luts/warm.cube',
              notes: [{ id: 'n1', by: 'plan', text: '価格の吹き出しと重ならない右側に' }],
              depends: [{ slot: 'slot-bed', as: 'reference' }] },
            source: { kind: 'slot' } },
          { id: 'image', at: 0, duration: 30, source: { kind: 'media', src: 'template/media/image.png', in: 0, out: 1 } }
        ] },
        { id: 'a1', lane: 'audio', items: [
          { id: 'slot-bed', at: 0, duration: 30, name: '軽い BGM', role: 'bgm',
            slot: { intent: '軽い BGM', expects: { kind: 'audio' }, audio_defaults: { gain_db: -18, ducking: true } },
            source: { kind: 'slot' } }
        ] }
      ]
    }
  };
}

async function withTemplate(run) {
  const dir = await mkdtemp(path.join(tmpdir(), 'akari-template-v01-'));
  try {
    await mkdir(path.join(dir, 'template', 'media'), { recursive: true });
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==', 'base64');
    await writeFile(path.join(dir, 'template', 'media', 'image.png'), bytes);
    const media = [{ path: 'template/media/image.png', sha256: createHash('sha256').update(bytes).digest('hex'),
      license: 'CC0-1.0', source: 'own' }];
    await run({ dir, media });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

const templateOf = book => book.template.tracks;

test('template v0.1 accepts multiple tracks with slot leaves and no item.json', async () => {
  await withTemplate(async ({ dir, media }) => {
    const book = tracksTemplate(media);
    const result = await validatePlaybook(book, { baseDir: dir });
    assert.deepEqual(result.errors, []);
    assert.equal(result.ok, true);
    // item は tracks があるときは必須でない（旧形は item.json が正本のまま）
    assert.equal(book.template.item, undefined);
    const withItem = structuredClone(book);
    withItem.template.item = 'template/item.json';
    assert.match((await validatePlaybook(withItem, { baseDir: dir })).errors.join(' '), /item\.json を読めません/);
  });
});

test('template v0.1 rejects a lane mismatch, a missing slots[].item and a dangling depends', async () => {
  await withTemplate(async ({ dir, media }) => {
    const book = tracksTemplate(media);
    const lane = structuredClone(book);
    templateOf(lane)[1].items[0].slot.expects.kind = 'video';
    assert.match((await validatePlaybook(lane, { baseDir: dir })).errors.join(' '), /audio レーンに置けません/);
    const visualAudio = structuredClone(book);
    templateOf(visualAudio)[1].lane = 'visual';
    assert.match((await validatePlaybook(visualAudio, { baseDir: dir })).errors.join(' '), /audio レーンに置けません|表示|itemV2|source/);

    const missing = structuredClone(book);
    missing.template.slots[0].item = 'slot-nowhere';
    assert.match((await validatePlaybook(missing, { baseDir: dir })).errors.join(' '), /スロットの item は断片内の仮枠である必要があります: slot-nowhere/);

    const dangling = structuredClone(book);
    templateOf(dangling)[0].items[0].slot.depends = [{ slot: 'slot-ghost', as: 'first_frame' }];
    assert.match((await validatePlaybook(dangling, { baseDir: dir })).errors.join(' '), /depends の参照切れ: slot-ghost/);

    const duplicate = structuredClone(book);
    templateOf(duplicate)[1].items[0].id = 'slot-main';
    assert.match((await validatePlaybook(duplicate, { baseDir: dir })).errors.join(' '), /id が重複しています/);

    const unknownKey = structuredClone(book);
    templateOf(unknownKey)[0].items[0].unknown = true;
    assert.match((await validatePlaybook(unknownKey, { baseDir: dir })).errors.join(' '), /itemV2 にありません/);
  });
});

test('template v0.1 still validates media bundles and keeps depth 1/2 free of template', async () => {
  await withTemplate(async ({ dir, media }) => {
    const missingMedia = tracksTemplate([]);
    assert.match((await validatePlaybook(missingMedia, { baseDir: dir })).errors.join(' '), /template.media に未掲載の素材/);
    const site = tracksTemplate([{ ...media[0], source: 'site' }]);
    assert.match((await validatePlaybook(site, { baseDir: dir })).errors.join(' '), /site の素材はテンプレに入れられません/);
    const checksum = tracksTemplate([{ ...media[0], sha256: '0'.repeat(64) }]);
    assert.match((await validatePlaybook(checksum, { baseDir: dir })).errors.join(' '), /sha256 が一致しません/);
    const depthTwo = { ...tracksTemplate(media), depth: 2, template: undefined };
    assert.equal((await validatePlaybook(depthTwo, { baseDir: dir })).ok, true);
    const depthOne = { ...tracksTemplate(media), depth: 1, template: undefined, placeholders: undefined, parts: undefined };
    assert.equal((await validatePlaybook(depthOne, { baseDir: dir })).ok, true);
  });
});
