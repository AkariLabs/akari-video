import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { validateEditV2 } from '../src/lint/edit-v2.mjs';
import { lintProject } from '../src/edit-lint.mjs';

function baseEdit() {
  return {
    version: 2,
    output: { width: 1920, height: 1080, fps: 30 },
    sources: [{ id: 'main', path: 'assets/talk.mp4' }],
    tracks: [
      { id: 'v1', lane: 'visual', items: [
        { id: 'slot-a', name: 'A [video]', at: 0, duration: 30, source: { kind: 'slot' },
          slot: { intent: 'a', expects: { kind: 'video' }, frame: { x: 0, y: 0, w: 0.5, h: 0.5 } } },
        { id: 'slot-b', name: 'B [image]', at: 30, duration: 30, source: { kind: 'slot', standin: 'assets/standin.png' },
          slot: { intent: 'b', expects: { kind: 'image' }, depends: [{ slot: 'slot-a', as: 'reference' }] } },
      ] },
      { id: 'a1', lane: 'audio', items: [] },
    ],
  };
}

function lint(edit) {
  const findings = [];
  validateEditV2(edit, findings);
  return findings;
}

test('slot lint accepts the valid declaration', () => {
  assert.deepEqual(lint(baseEdit()).filter(finding => finding.check.startsWith('v2.slot')), [
    { severity: 'warning', check: 'v2.slot-unfilled', message: '空の仮枠が 1 件あります（仮枠のまま書き出すビデオコンテは別票）', path: 'edit.json#tracks' },
  ]);
});

test('slot lint stops broken frame range, lane, depends reference, self and cycle', () => {
  const cases = [
    ['v2.slot-invalid', edit => { edit.tracks[0].items[0].slot.frame = { x: 0.9, y: 0, w: 0.2, h: 0.2 }; }],
    ['v2.slot-invalid', edit => { edit.tracks[0].items[0].slot.frame = { x: 0, y: 0, w: 0, h: 0.2 }; }],
    ['v2.slot-invalid', edit => { edit.tracks[0].items[0].slot.route = 'teleport'; }],
    ['v2.slot-invalid', edit => { edit.tracks[0].items[0].slot.expects.kind = 'hologram'; }],
    ['v2.slot-invalid', edit => { edit.tracks[0].items[0].slot.notes = [{ id: 'n', by: 'robot', text: 'x' }]; }],
    ['v2.slot-lane', edit => { edit.tracks[0].items[0].slot.expects.kind = 'audio'; }],
    ['v2.slot-dependency-ref', edit => { edit.tracks[0].items[1].slot.depends[0].slot = 'missing'; }],
    ['v2.slot-self-dependency', edit => { edit.tracks[0].items[1].slot.depends[0].slot = 'slot-b'; }],
  ];
  for (const [check, change] of cases) {
    const edit = baseEdit();
    change(edit);
    assert.ok(lint(edit).some(finding => finding.check === check && finding.severity === 'error'),
      `${check}: ${JSON.stringify(lint(edit))}`);
  }
  const cycle = baseEdit();
  cycle.tracks[0].items[0].slot.depends = [{ slot: 'slot-b', as: 'reference' }];
  cycle.tracks[0].items[1].slot.depends = [{ slot: 'slot-a', as: 'reference' }];
  assert.ok(lint(cycle).some(finding => finding.check === 'v2.slot-dependency-cycle'));
});

test('slot lint warns when the name suffix and expects.kind disagree, and --fix resolves it', async () => {
  const edit = baseEdit();
  edit.tracks[0].items[0].name = 'A [image]';
  const finding = lint(edit).find(item => item.check === 'v2.slot-name-kind');
  assert.equal(finding.severity, 'warning');
  const { applyFixes } = await import('../src/fix.mjs');
  const result = applyFixes(edit, [finding]);
  assert.equal(edit.tracks[0].items[0].slot.expects.kind, 'image');
  assert.equal(result.changes[0].noteKey, 'slotExpectsKind');
});

test('slot lint reports missing standin files as errors and missing drafts as warnings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'edit-lint-slot-'));
  try {
    const edit = baseEdit();
    edit.tracks[0].items[0].slot.drafts = { shoot: { ref: 'drafts/missing.md' } };
    await mkdir(join(root, 'assets'), { recursive: true });
    await writeFile(join(root, 'assets', 'talk.mp4'), '');
    await writeFile(join(root, 'edit.json'), `${JSON.stringify(edit, null, 2)}\n`, 'utf8');
    const result = await lintProject(root, { media: false, writeReports: false });
    const standin = result.findings.find(finding => finding.check === 'v2.slot-standin-missing');
    assert.equal(standin.severity, 'error', JSON.stringify(result.findings));
    assert.equal(standin.message, 'standin のファイルが見つかりません: assets/standin.png');
    const draft = result.findings.find(finding => finding.check === 'v2.slot-draft-missing');
    assert.equal(draft.severity, 'warning', JSON.stringify(result.findings));
    assert.equal(draft.message, '下書きの参照先が見つかりません: drafts/missing.md');
    // 生の i18n キーが画面へ出ない（カタログの実キー `lint-messages.slot.v1.*` を引く）。
    for (const finding of result.findings.filter(entry => entry.check.startsWith('v2.slot'))) {
      assert.doesNotMatch(finding.message, /lint-messages\./u, finding.check);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
