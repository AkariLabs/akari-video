import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validatePlaybookFiles } from '../../../packages/schemas/validate-playbook.mjs';
import { recordPlaybook, recordTemplate } from '../bin/record-playbook.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const INTAKE = { version: 1, tasks: [], target: { duration_s: 6, keep_length: false, taste: null },
  autonomy: 'checkpoint', status: 'draft', submitted_at: null, title: null };

const MEDIA_HTML = '<!doctype html><html><body><h1 data-akari-part="title">新商品の登場</h1></body></html>\n';

async function writeProject(root, edit) {
  const write = async (relative, data) => {
    await mkdir(dirname(join(root, relative)), { recursive: true });
    await writeFile(join(root, relative), data);
  };
  await write('edit.json', JSON.stringify(edit, null, 2));
  await write('.akari/intake.json', JSON.stringify(INTAKE, null, 2));
  await write('.akari/asset-references.json', JSON.stringify({ version: 0, references: [
    { category: 'audio', id: 'light-loop-01', source: 'lab', license: 'LicenseRef-AKARI-Assets-v0' },
    { category: 'parts', id: 'badge', source: 'builtin', license: 'CC0-1.0' }
  ] }));
  await write('assets/talk.mp4', 'dummy video bytes');
  await write('assets/audio/light-loop-01/music.mp3', 'dummy audio bytes');
  await write('assets/parts/badge/page.html', MEDIA_HTML);
  await write('drafts/gen.json', JSON.stringify({ prompt: 'a hand holding the product', model: 'seedance-1.0-pro', seed: 42,
    job: { id: 'job-abc', status: 'failed' }, status: 'failed', adopted: true, history: [{ at: '2026-10-01' }],
    inputs: [{ path: 'assets/first-frame.png', as: 'first_frame' }] }, null, 2));
  await write('assets/first-frame.png', 'first frame');
}

// slot を 2 つ埋めた小プロジェクト（映像 1・音 1・HTML 部品 1・トランジション 1）。
function filledProject() {
  return {
    version: 2,
    output: { width: 1080, height: 1920, fps: 30, look: { lut: 'presets/luts/warm.cube' }, background: { type: 'color', value: '#112233' } },
    sources: [{ id: 'talk', path: 'assets/talk.mp4' }, { id: 'music', path: 'assets/audio/light-loop-01/music.mp3' },
      { id: 'frame', path: 'assets/first-frame.png' }],
    tracks: [
      { id: 'v1', lane: 'visual', items: [
        { id: 'slot-main', at: 0, duration: 120, name: '商品の寄り [video]', locked: true,
          slot: { intent: '商品の寄り', expects: { kind: 'video' }, role: 'broll', frame: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, fit: 'cover',
            on_audio: 'mute', on_short: 'freeze', look: 'presets/luts/warm.cube',
            notes: [{ id: 'n1', by: 'plan', text: '価格の吹き出しと重ならない右側に' }, { id: 'n2', by: 'user', text: '自分のお気に入り' }],
            depends: [{ slot: 'slot-bed', as: 'reference' }] },
          source: { kind: 'media', src: 'talk', in: 0, out: 4, transition_out: { type: 'dissolve', duration: 0.4 } } },
        { id: 'frame-input', at: 0, duration: 30, name: '最初のコマ [image]',
          slot: { intent: '最初のコマ', expects: { kind: 'image' } }, source: { kind: 'media', src: 'frame', in: 0, out: 1 } }
      ] },
      { id: 'v2', lane: 'visual', items: [
        { id: 'badge', at: 120, duration: 60, name: '見出しの部品',
          source: { kind: 'html', path: 'assets/parts/badge/page.html', part: 'title' } }
      ] },
      { id: 'a1', lane: 'audio', items: [
        { id: 'slot-bed', at: 0, duration: 180, name: '軽い BGM', role: 'bgm', gain_db: -18, ducking: true, duck_db: -12,
          slot: { intent: '軽い BGM', expects: { kind: 'audio' }, route: 'generate', drafts: { generate: { ref: 'drafts/gen.json' } } },
          source: { kind: 'media', src: 'music', in: 0, out: 6 } }
      ] }
    ]
  };
}

test('harvest-playbook --template keeps the skeleton: empty slots, settings, code parts and recipes', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'akari-record-template-'));
  try {
    const project = join(scratch, 'project');
    await writeProject(project, filledProject());
    const result = await recordTemplate(project, { id: 'product-skeleton', name: '商品の骨組み', category: 'product', out: join(scratch, 'shelf') });
    const book = result.playbook;
    assert.equal(book.depth, 3);
    assert.equal(book.template.item, undefined);
    assert.deepEqual(book.placeholders.map(item => item.kind), ['video', 'image', 'audio']);
    assert.deepEqual(book.template.slots.map(slot => slot.item), ['slot-main', 'frame-input', 'slot-bed']);
    assert.equal(book.placeholders[0].role, 'broll');
    const [visual, overlay, audio] = book.template.tracks;
    const main = visual.items[0];
    // 差し替え対象は空の仮枠になり、目的・frame / fit・設定・依存・次へのつなぎは残る
    assert.deepEqual(main.source, { kind: 'slot', transition_out: { type: 'dissolve', duration: 0.4 } });
    assert.equal(main.locked, undefined);
    assert.equal(main.slot.fit, 'cover');
    assert.equal(main.slot.on_audio, 'mute');
    assert.equal(main.slot.frame.w, 0.8);
    assert.equal(main.slot.look, 'presets/luts/warm.cube');
    assert.deepEqual(main.slot.notes, [{ id: 'n1', by: 'plan', text: '価格の吹き出しと重ならない右側に' }]);
    assert.deepEqual(main.slot.depends, [{ slot: 'slot-bed', as: 'reference' }]);
    // 生成はレシピと入力の依存を残し、出力・ジョブ ID・失敗状態・採用済みは持ち越さない
    const bed = audio.items[0];
    assert.equal(bed.source.kind, 'slot');
    assert.deepEqual(bed.slot.audio_defaults, { gain_db: -18, ducking: true, duck_db: -12 });
    // 入力画像は依存として残す（前案件のパスを残すだけにしない）
    assert.deepEqual(bed.slot.depends, [{ slot: 'frame-input', as: 'first_frame' }]);
    assert.equal(bed.slot.drafts.generate.ref, 'template/drafts/gen.json');
    const recipe = JSON.parse(await readFile(join(result.dir, 'template/drafts/gen.json'), 'utf8'));
    assert.deepEqual(Object.keys(recipe).sort(), ['inputs', 'model', 'prompt', 'seed']);
    // コード部品は中身ごと同梱する
    assert.equal(overlay.items[0].source.kind, 'html');
    assert.equal(overlay.items[0].source.path, 'template/media/page.html');
    assert.equal(await readFile(join(result.dir, 'template/media/page.html'), 'utf8'), MEDIA_HTML);
    // 全体設定と再利用メモ
    assert.deepEqual(book.template.settings.output, { background: { type: 'color', value: '#112233' }, look: { lut: 'presets/luts/warm.cube' } });
    assert.deepEqual(book.template.settings.audio, { bgm: { ducking: true, duck_db: -12 } });
    assert.equal(book.template.settings.lut, 'presets/luts/warm.cube');
    assert.deepEqual(book.template.reuse_notes.map(note => [note.id, note.slot]), [['n1', 'slot-main']]);
    // トランジションは仮枠の葉に残す（外したことを告げる FINDINGS は出さない）
    assert.equal(result.findings.some(finding => finding.kind === 'transition'), false);
    assert.match(result.findings.map(finding => finding.message).join('\n'), /パラメータ化候補/);
    assert.equal((await validatePlaybookFiles(join(result.dir, 'playbook.json'))).ok, true);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

test('harvest-playbook --template keeps user notes only with --keep-user-notes', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'akari-record-template-notes-'));
  try {
    const project = join(scratch, 'project');
    await writeProject(project, filledProject());
    const result = await recordTemplate(project, { id: 'product-skeleton', name: '商品の骨組み', category: 'product',
      out: join(scratch, 'shelf'), keepUserNotes: true });
    assert.deepEqual(result.playbook.template.tracks[0].items[0].slot.notes.map(note => note.id), ['n1', 'n2']);
    assert.deepEqual(result.playbook.template.reuse_notes.map(note => note.id), ['n1', 'n2']);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

test('role aggregation counts nested group children as well', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'akari-record-nested-'));
  try {
    const project = join(scratch, 'project');
    const edit = {
      version: 2, output: { width: 1080, height: 1920, fps: 30 },
      sources: [{ id: 'talk', path: 'assets/talk.mp4' }],
      tracks: [{ id: 'v1', lane: 'visual', items: [
        { id: 'g1', at: 0, duration: 150, name: 'まとまり',
          source: { kind: 'group', canvas: { origin: 'user', durationMode: 'fixed' } },
          items: [{ id: 'c1', at: 0, duration: 60, source: { kind: 'media', src: 'talk', in: 0, out: 2 } },
            { id: 'c2', at: 60, duration: 90, source: { kind: 'media', src: 'talk', in: 0, out: 3 } }] }
      ] }]
    };
    await writeProject(project, edit);
    const book = await recordPlaybook(project, { name: '入れ子', category: 'explainer' });
    // 直下だけを数えると 0 秒になる（入れ子の子まで走査する）
    assert.equal(book.placeholders.find(item => item.role.startsWith('映像')).durationHintSec, 5);
  } finally { await rm(scratch, { recursive: true, force: true }); }
});

// --- テンプレートの読み取りはプロジェクトの中だけ（`..`・絶対パス・外を指す symlink） ---

async function unsafeReferenceProject(t) {
  const scratch = await mkdtemp(join(tmpdir(), 'akari-record-unsafe-'));
  t.after(() => rm(scratch, { recursive: true, force: true }));
  const project = join(scratch, 'project');
  const outside = join(scratch, 'outside');
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, 'secret.html'), '<h1 data-akari-part="title">外部の秘密</h1>\n');
  await writeFile(join(outside, 'recipe.json'), JSON.stringify({ prompt: 'outside recipe' }));
  const edit = filledProject();
  await writeProject(project, edit);
  return { scratch, project, outside, edit };
}

const TEMPLATE_OPTIONS = { id: 'unsafe-reference', name: '外を指す参照', category: 'product', licenseOwn: 'CC0-1.0' };

for (const [label, setPath] of [
  ['a parent-relative part path', (edit) => { edit.tracks[1].items[0].source.path = '../outside/secret.html'; }],
  ['an absolute part path', (edit, outside) => { edit.tracks[1].items[0].source.path = join(outside, 'secret.html'); }],
]) {
  test(`--template refuses ${label} instead of copying the file outside the project`, async (t) => {
    const { scratch, project, outside, edit } = await unsafeReferenceProject(t);
    setPath(edit, outside);
    await writeProject(project, edit);
    await assert.rejects(recordTemplate(project, { ...TEMPLATE_OPTIONS, out: join(scratch, 'shelf') }),
      /プロジェクト外/u);
    await assert.rejects(stat(join(scratch, 'shelf')), { code: 'ENOENT' });
  });
}

test('--template refuses a part that is a symlink outside the project', async (t) => {
  const { scratch, project, outside, edit } = await unsafeReferenceProject(t);
  edit.tracks[1].items[0].source.path = 'assets/parts/link.html';
  await writeProject(project, edit);
  await mkdir(join(project, 'assets', 'parts'), { recursive: true });
  await symlink(join(outside, 'secret.html'), join(project, 'assets', 'parts', 'link.html'));
  await assert.rejects(recordTemplate(project, { ...TEMPLATE_OPTIONS, out: join(scratch, 'shelf') }),
    /プロジェクト外/u);
  await assert.rejects(stat(join(scratch, 'shelf')), { code: 'ENOENT' });
});

for (const [label, setRef] of [
  ['a parent-relative draft ref', (edit) => { edit.tracks[2].items[0].slot.drafts.generate.ref = '../outside/recipe.json'; }],
  ['an absolute draft ref', (edit, outside) => { edit.tracks[2].items[0].slot.drafts.generate.ref = join(outside, 'recipe.json'); }],
]) {
  test(`--template refuses ${label} instead of bundling the recipe`, async (t) => {
    const { scratch, project, outside, edit } = await unsafeReferenceProject(t);
    setRef(edit, outside);
    await writeProject(project, edit);
    await assert.rejects(recordTemplate(project, { ...TEMPLATE_OPTIONS, out: join(scratch, 'shelf') }),
      /プロジェクト外/u);
    await assert.rejects(stat(join(scratch, 'shelf')), { code: 'ENOENT' });
  });
}

test('--template refuses a draft ref that is a symlink outside the project', async (t) => {
  const { scratch, project, outside, edit } = await unsafeReferenceProject(t);
  edit.tracks[2].items[0].slot.drafts.generate.ref = 'drafts/link.json';
  await writeProject(project, edit);
  await mkdir(join(project, 'drafts'), { recursive: true });
  await symlink(join(outside, 'recipe.json'), join(project, 'drafts', 'link.json'));
  await assert.rejects(recordTemplate(project, { ...TEMPLATE_OPTIONS, out: join(scratch, 'shelf') }),
    /プロジェクト外/u);
  await assert.rejects(stat(join(scratch, 'shelf')), { code: 'ENOENT' });
});
