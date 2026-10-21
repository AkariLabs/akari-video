import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { validateScript } from '../../../packages/schemas/validate-script.mjs';
import { buildSlotEdit, buildSlotScript, SlotPlanError } from '../bin/scaffold-slots.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const fixture = join(repo, 'skills', 'plan-edit', 'test', 'fixtures', 'slot-plan-10.json');
const cli = join(repo, 'skills', 'plan-edit', 'bin', 'scaffold-slots.mjs');

const readPlan = async () => JSON.parse(await readFile(fixture, 'utf8'));
const itemsOf = (edit, lane) => edit.tracks.filter(track => track.lane === lane).flatMap(track => track.items);

test('the 10-slot dialogue builds seven visual slots, three audio slots, and one dependency', async () => {
  const plan = await readPlan();
  const edit = buildSlotEdit(plan);
  assert.equal(edit.version, 2);
  assert.deepEqual(edit.output, { width: 1920, height: 1080, fps: 30 });
  const visual = itemsOf(edit, 'visual');
  const audio = itemsOf(edit, 'audio');
  assert.equal(visual.length, 7);
  assert.equal(audio.length, 3);
  assert.deepEqual(edit.tracks.map(track => [track.id, track.lane]), [
    ['v-main', 'visual'], ['v-broll', 'visual'], ['a-bgm', 'audio'], ['a-sfx', 'audio'], ['a-vo', 'audio']
  ]);
  assert.ok([...visual, ...audio].every(item => item.source.kind === 'slot' && item.slot.intent));
  assert.ok([...visual, ...audio].every(item => !/\[(?:video|image|audio)\]$/u.test(item.name)));

  const solution = visual.find(item => item.id === 'slot-solution');
  assert.deepEqual(solution.slot.depends, [{ slot: 'slot-keyvisual', as: 'first_frame' }]);
  assert.equal(solution.slot.route, 'generate');
  assert.equal(solution.slot.on_short, 'freeze');
  assert.equal(solution.slot.on_long, 'trim_start');
  assert.equal(solution.slot.notes[0].by, 'plan');

  const cta = visual.find(item => item.id === 'slot-cta');
  assert.equal(cta.slot.expects.kind, 'part');
  assert.equal(cta.slot.route, 'author');

  const bgm = audio.find(item => item.id === 'slot-bgm');
  assert.equal(bgm.role, 'bgm');
  assert.deepEqual(bgm.slot.audio_defaults, { gain_db: -18, ducking: true, duck_db: -12, fade_in: 0.5, fade_out: 1 });

  const bare = buildSlotEdit({ slots: [{ id: 'slot-bare', lane: 'visual', at: 0, duration: 30, intent: 'Decide later', expects: { kind: 'video' } }] });
  assert.equal(bare.tracks[0].items[0].slot.route, 'undecided');

  const script = buildSlotScript(edit, { extraLines: plan.scriptLines });
  assert.equal(validateScript(script).ok, true);
  assert.equal(script.lines.filter(line => line.kind === 'plan').length, 10);
  const slotIds = new Set([...visual, ...audio].map(item => item.id));
  assert.ok(script.lines.filter(line => line.kind === 'plan').every(line => slotIds.has(line.slot)));
  assert.deepEqual(script.lines.map(line => line.id), [...script.lines].sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1)).map(line => line.id));
});

test('the builder rejects malformed slots instead of writing a broken edit.json', async () => {
  const plan = await readPlan();
  const selfDependency = structuredClone(plan);
  selfDependency.slots[0].depends = [{ slot: 'slot-hook', as: 'first_frame' }];
  assert.throws(() => buildSlotEdit(selfDependency), error => error instanceof SlotPlanError
    && error.errors.some(message => /cannot depend on itself/u.test(message)));

  const laneMismatch = structuredClone(plan);
  laneMismatch.slots[7].lane = 'visual';
  assert.throws(() => buildSlotEdit(laneMismatch), error => error instanceof SlotPlanError
    && error.errors.some(message => /audio requires lane audio/u.test(message)));

  const missingIntent = structuredClone(plan);
  delete missingIntent.slots[0].intent;
  assert.throws(() => buildSlotEdit(missingIntent), error => error instanceof SlotPlanError
    && error.errors.some(message => /intent/u.test(message)));
});

test('the CLI writes edit.json and script.json that pass edit-lint, validate-script, and render-cut --plan-only', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'akari-scaffold-slots-'));
  try {
    const project = join(scratch, 'project');
    const plan = await readPlan();
    await mkdir(join(project, '.akari'), { recursive: true });
    await mkdir(join(project, 'planning'), { recursive: true });
    await writeFile(join(project, 'planning', 'slot-plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
    for (const slot of plan.slots) {
      for (const draft of Object.values(slot.drafts ?? {})) {
        const target = join(project, draft.ref);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, '# draft\n');
      }
    }

    const run = (script, args) => spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' });
    const generated = run(cli, [join(project, 'planning', 'slot-plan.json'), '--project', project]);
    assert.equal(generated.status, 0, generated.stderr + generated.stdout);
    assert.match(generated.stdout, /slots: 10/u);
    const edit = JSON.parse(await readFile(join(project, 'edit.json'), 'utf8'));
    assert.equal(edit.tracks.reduce((total, track) => total + track.items.length, 0), 10);
    const script = JSON.parse(await readFile(join(project, 'planning', 'script.json'), 'utf8'));
    assert.equal(script.lines.length, 12);

    const refused = run(cli, [join(project, 'planning', 'slot-plan.json'), '--project', project]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /refusing to overwrite/u);

    const lint = run(join(repo, 'packages', 'edit-lint', 'bin', 'edit-lint.mjs'), [project]);
    assert.equal(lint.status, 0, lint.stderr + lint.stdout);
    const report = JSON.parse(await readFile(join(project, '.akari', 'lint.json'), 'utf8'));
    assert.equal(report.verdict, 'pass');
    assert.deepEqual(report.findings.filter(finding => finding.severity === 'warning').map(finding => finding.check), ['v2.slot-unfilled']);
    assert.equal(report.findings.filter(finding => finding.severity === 'error').length, 0);
    assert.equal(report.exportGate.slots.length, 10);

    const scriptCheck = run(join(repo, 'packages', 'schemas', 'validate-script.mjs'), [join(project, 'planning', 'script.json')]);
    assert.equal(scriptCheck.status, 0, scriptCheck.stderr + scriptCheck.stdout);
    assert.match(scriptCheck.stdout, /^OK:/u);

    const render = run(join(repo, 'packages', 'render-cut', 'bin', 'render-cut.mjs'), [project, '--plan-only']);
    assert.equal(render.status, 0, render.stderr + render.stdout);
    assert.match(render.stdout, /^PLAN:/mu);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
