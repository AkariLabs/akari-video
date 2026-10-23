import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { runVideoCommand } from '../../src/cli/video.mjs';

const fixture = new URL('../fixtures/cli-video/', import.meta.url);
const json = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

async function slotProject(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gen-slot-candidate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(fixture, root, { recursive: true });
  const edit = JSON.parse(await readFile(path.join(root, 'edit.json'), 'utf8'));
  edit.tracks[0].items.push({ id: 'slot-a', at: 0, duration: 180, source: { kind: 'slot' }, slot: { route: 'generate' } });
  await writeFile(path.join(root, 'edit.json'), JSON.stringify(edit));
  await mkdir(path.join(root, '.akari/generation'), { recursive: true });
  await writeFile(path.join(root, '.akari/generation/slot-a.inputs.json'), JSON.stringify({
    kind: 'video', status: 'planned', model: { id: 'fal:h3-i2v' },
    inputs: { prompt: 'A garden moves.', first_frame: null, reference_images: [], reference_videos: [], reference_audios: [], extra: {} },
    output: { resolution: '768P' }
  }));
  return root;
}

test('仮枠（slot の葉）は --candidate と --inputs で候補生成でき、尺は枠から、edit は変えない', async t => {
  const root = await slotProject(t);
  const before = await readFile(path.join(root, 'edit.json'));
  let body;
  const fetchImpl = async (url, init) => {
    if (init?.method === 'POST') { body = JSON.parse(init.body); return json({ request_id: 'r', status_url: 'https://queue.fal.run/status', response_url: 'https://queue.fal.run/response' }); }
    if (String(url).includes('/status')) return json({ status: 'COMPLETED' });
    if (String(url).includes('/response')) return json({ video: { url: 'https://queue.fal.run/video' } });
    if (String(url).includes('/video')) return new Response(Buffer.from('stub'));
    throw new Error('unexpected stub request');
  };
  const options = { fetchImpl, resolveFalKeyImpl: () => ({ key: 'stub', key_source: 'test' }),
    probeImpl: () => ({ duration_s_actual: 6, width: 64, height: 64, has_audio: false }),
    snapshotImpl: async () => { throw new Error('candidate must not snapshot'); }, log: () => {}, errorLog: () => {}, pollIntervalMs: 0 };
  const result = await runVideoCommand([root, '--item', 'slot-a', '--model', 'fal:h3-i2v', '--candidate',
    '--inputs', '.akari/generation/slot-a.inputs.json', '--yes'], options);
  assert.equal(result.exitCode, 0);
  const directory = path.join(root, 'assets/generated/candidates/slot-a');
  const names = (await readdir(directory)).filter(name => name.endsWith('.mp4.meta.json'));
  assert.equal(names.length, 1);
  const meta = JSON.parse(await readFile(path.join(directory, names[0])));
  assert.equal(meta.candidate_of, 'slot-a');
  assert.equal(meta.status, 'done');
  assert.equal(Object.hasOwn(meta, 'placeholder'), false);
  assert.equal(meta.output.duration_s, 6);
  assert.equal(meta.inputs.first_frame, null);
  assert.ok(body);
  assert.deepEqual(await readFile(path.join(root, 'edit.json')), before);
});

test('仮枠は候補以外・--inputs なしでは従来どおり受けない', async t => {
  const root = await slotProject(t);
  const errors = [];
  const options = { log: () => {}, errorLog: message => errors.push(message) };
  const plain = await runVideoCommand([root, '--item', 'slot-a', '--model', 'fal:h3-i2v', '--yes'], options);
  assert.notEqual(plain.exitCode, 0);
  assert.match(errors.at(-1), /media item が見つかりません/u);
  const noInputs = await runVideoCommand([root, '--item', 'slot-a', '--model', 'fal:h3-i2v', '--candidate', '--yes'], options);
  assert.notEqual(noInputs.exitCode, 0);
  assert.match(errors.at(-1), /--inputs/u);
});
