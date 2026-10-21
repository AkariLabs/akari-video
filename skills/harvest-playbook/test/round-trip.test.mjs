import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { lintProject } from '../../../packages/edit-lint/src/edit-lint.mjs';
import { validatePlaybookFiles } from '../../../packages/schemas/validate-playbook.mjs';
import { recordTemplate } from '../bin/record-playbook.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const { resolveLauncherAssets } = await import(join(repo, 'packages/akari-launcher/src/repo-assets.mjs'));
const { runNewCommand } = await import(join(repo, 'packages/akari-launcher/src/new-command.mjs'));

const INTAKE = { version: 1, tasks: [], target: { duration_s: 6, keep_length: false, taste: null },
  autonomy: 'checkpoint', status: 'draft', submitted_at: null, title: null };
const MEDIA_HTML = '<!doctype html><html><body><h1 data-akari-part="title">新商品の登場</h1></body></html>\n';

// slot を 2 つ（映像 1・音 1）埋めた小プロジェクト。HTML 部品 1・トランジション 1 も入れておく。
function filledProject() {
  return {
    version: 2,
    output: { width: 1080, height: 1920, fps: 30, look: { lut: 'presets/luts/warm.cube' },
      background: { type: 'color', value: '#112233' } },
    sources: [{ id: 'talk', path: 'assets/talk.mp4' }, { id: 'music', path: 'assets/audio/light-loop-01/music.mp3' }],
    tracks: [
      { id: 'v1', lane: 'visual', items: [
        { id: 'slot-main', at: 0, duration: 120, name: '商品の寄り [video]',
          slot: { intent: '商品の寄り', expects: { kind: 'video' }, role: 'broll',
            frame: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 }, fit: 'cover', on_audio: 'mute',
            on_short: 'freeze', look: 'presets/luts/warm.cube',
            notes: [{ id: 'n1', by: 'plan', text: '価格の吹き出しと重ならない右側に' },
              { id: 'n2', by: 'user', text: '自分のお気に入り' }] },
          source: { kind: 'media', src: 'talk', in: 0, out: 4, transition_out: { type: 'dissolve', duration: 0.4 } } }
      ] },
      { id: 'v2', lane: 'visual', items: [
        { id: 'badge', at: 120, duration: 60, name: '見出しの部品',
          source: { kind: 'html', path: 'assets/parts/badge/page.html', part: 'title' } }
      ] },
      { id: 'a1', lane: 'audio', items: [
        { id: 'slot-bed', at: 0, duration: 180, name: '軽い BGM', role: 'bgm', gain_db: -18, ducking: true, duck_db: -12,
          slot: { intent: '軽い BGM', expects: { kind: 'audio' } },
          source: { kind: 'media', src: 'music', in: 0, out: 6 } }
      ] }
    ]
  };
}

async function writeProject(root) {
  const write = async (relative, data) => {
    await mkdir(dirname(join(root, relative)), { recursive: true });
    await writeFile(join(root, relative), data);
  };
  await write('edit.json', JSON.stringify(filledProject(), null, 2));
  await write('.akari/intake.json', JSON.stringify(INTAKE, null, 2));
  await write('.akari/asset-references.json', JSON.stringify({ version: 0, references: [
    { category: 'audio', id: 'light-loop-01', source: 'lab', license: 'LicenseRef-AKARI-Assets-v0' },
    { category: 'parts', id: 'badge', source: 'builtin', license: 'CC0-1.0' }
  ] }));
  await write('assets/talk.mp4', 'dummy video bytes');
  await write('assets/audio/light-loop-01/music.mp3', 'dummy audio bytes');
  await write('assets/parts/badge/page.html', MEDIA_HTML);
}

const findItems = edit => edit.tracks.flatMap(track => track.items);

test('round trip: harvest a skeleton, start a new project with akari new --from, then lint passes', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'akari-round-trip-'));
  try {
    const project = join(scratch, 'finished');
    await writeProject(project);
    const harvested = await recordTemplate(project, { id: 'product-skeleton', name: '商品の骨組み',
      category: 'product', out: join(scratch, 'shelf') });
    assert.equal((await validatePlaybookFiles(join(harvested.dir, 'playbook.json'))).ok, true);

    const target = join(scratch, 'new-project');
    const logs = [];
    await runNewCommand([target, '--from', harvested.dir], { cwd: scratch, assets: resolveLauncherAssets(),
      log: line => logs.push(line), logError: line => logs.push(`ERROR ${line}`) });
    const edit = JSON.parse(await readFile(join(target, 'edit.json'), 'utf8'));
    const items = findItems(edit);
    // 空の仮枠 2 つ（frame / fit / on_audio / look / notes は保持）
    const main = items.find(item => item.id === 'slot-main');
    const bed = items.find(item => item.id === 'slot-bed');
    assert.equal(main.source.kind, 'slot');
    assert.equal(bed.source.kind, 'slot');
    // 次へのつなぎ（transition_out）は骨組みを経て新しいプロジェクトの仮枠の葉にも残る
    assert.deepEqual(main.source.transition_out, { type: 'dissolve', duration: 0.4 });
    assert.equal(bed.source.transition_out, undefined);
    assert.deepEqual(main.slot.frame, { x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
    assert.equal(main.slot.fit, 'cover');
    assert.equal(main.slot.on_audio, 'mute');
    assert.equal(main.slot.look, 'presets/luts/warm.cube');
    assert.deepEqual(main.slot.notes.map(note => note.by), ['plan']);
    assert.deepEqual(bed.slot.audio_defaults, { gain_db: -18, ducking: true, duck_db: -12 });
    // HTML 部品は中身ごと写る
    const badge = items.find(item => item.id === 'badge');
    assert.equal(badge.source.kind, 'html');
    assert.equal(badge.source.path, 'assets/templates/product-skeleton/page.html');
    assert.equal(await readFile(join(target, badge.source.path), 'utf8'), MEDIA_HTML);
    // 全体設定は新しいプロジェクトへ
    assert.deepEqual(edit.output.background, { type: 'color', value: '#112233' });
    // edit-lint は pass で、warning は v2.slot-unfilled だけ
    const lint = await lintProject(target);
    assert.equal(lint.verdict, 'pass', JSON.stringify(lint.findings));
    assert.deepEqual(lint.findings.filter(finding => finding.severity === 'warning').map(finding => finding.check), ['v2.slot-unfilled']);
    assert.match(lint.findings.find(finding => finding.check === 'v2.slot-unfilled').message, /2 件/);
    // 作り方の写しは depth 3 のまま残る
    const copied = JSON.parse(await readFile(join(target, 'planning', 'playbook.json'), 'utf8'));
    assert.equal(copied.depth, 3);
    assert.ok(copied.provenance.appliedFrom);
    assert.deepEqual(copied.template.slots.map(slot => slot.item), ['slot-main', 'slot-bed']);
    assert.ok((await stat(join(target, 'assets', 'templates', 'product-skeleton', 'page.html'))).isFile());
  } finally { await rm(scratch, { recursive: true, force: true }); }
});
