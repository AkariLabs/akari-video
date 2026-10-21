import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = join(packageRoot, '../..');
const expectedSources = [
  'adjust-css-approx.ts',
  'adjust-css-visual.ts',
  'audio-ownership.ts',
  'audio-schedule.ts',
  'canonical.ts',
  'caption-anchor-map.ts',
  'caption-clock.ts',
  'caption-display.ts',
  'caption-emphasis-match.ts',
  'caption-hash.ts',
  'caption-line-diff.ts',
  'caption-line-ops.ts',
  'caption-look-reader.ts',
  'caption-look-scale.ts',
  'caption-look-shape.ts',
  'caption-look-v1.ts',
  'caption-runs.ts',
  'caption-sample-text.ts',
  'caption-semantics.ts',
  'caption-store.ts',
  'caption-style-command.ts',
  'caption-style-preset.ts',
  'caption-style-write.ts',
  'caption-timeline.ts',
  'caption-window.ts',
  'caption-words-rederive.ts',
  'cut-adjacency.ts',
  'cut-audio-split-ops.ts',
  'cut-keyframe-references.ts',
  'cut-ranges.ts',
  'ducking.ts',
  'edit-store.ts',
  'edit-v2-item-write.ts',
  'edit-v2.ts',
  'empty-edit-v2.ts',
  'envelope.ts',
  'generation-meta-node.ts',
  'generation-meta.ts',
  'group-flatten.ts',
  'history-store.ts',
  'index.ts',
  'internal-model.ts',
  'item-anchor.ts',
  'legacy-audio-view.ts',
  'media-planes.ts',
  'motion-keyframe-replace.ts',
  'my-style-parts.ts',
  'project.ts',
  'retime.ts',
  'ripple.ts',
  'shape-bubble.ts',
  'shape-geometry.ts',
  'shape-markup-v1.ts',
  'shape-markup.ts',
  'shape-preset.ts',
  'shape-source-validation.ts',
  'slot.ts',
  'tasks-store.ts',
  'textstyle-catalog-merge.ts',
  'textstyle-library-node.ts',
  'timeline-map.ts',
  'track-order.ts',
  'track-transition-compatibility.ts',
  'track-z.ts',
  'transform-keyframe-edit.ts',
  'transform.ts',
  'transition-plan.ts',
  'transition-visual.ts',
  'transition-vocabulary.ts',
  'tree-ops.ts',
  'webview-kernel.ts',
  'write-gate.ts',
];

test('checked generated surfaces have the exact source list and deterministic bytes', async () => {
  assert.deepEqual((await readdir(join(packageRoot, 'src'))).filter(name => name.endsWith('.ts')).sort(), expectedSources);
  const expectedLibraryFiles = expectedSources.flatMap(name => {
    const stem = name.slice(0, -3);
    return [`${stem}.d.ts`, `${stem}.js`];
  }).sort();
  assert.deepEqual((await readdir(join(packageRoot, 'lib'))).filter(name => /\.(?:d\.ts|js)$/u.test(name)).sort(), expectedLibraryFiles);

  const temporary = await mkdtemp(join(tmpdir(), 'akari-edit-store-supply-'));
  try {
    const tscOut = join(temporary, 'tsc');
    execFileSync(process.execPath, [
      join(repositoryRoot, 'node_modules/typescript/bin/tsc'),
      '--project', join(packageRoot, 'tsconfig.json'),
      '--outDir', tscOut,
      '--incremental', 'false',
    ], { cwd: repositoryRoot, stdio: 'pipe' });

    for (const name of expectedLibraryFiles) {
      if (name === 'webview-kernel.js') continue;
      assert.equal(
        sha256(await readFile(join(tscOut, name))),
        sha256(await readFile(join(packageRoot, 'lib', name))),
        `${name} differs from a clean TypeScript generation`,
      );
    }

    const esbuild = join(repositoryRoot, 'node_modules/esbuild/bin/esbuild');
    const editStoreBundle = join(temporary, 'edit-store-webview.js');
    execFileSync(process.platform === 'win32' ? process.execPath : esbuild,
      [...(process.platform === 'win32' ? [esbuild] : []), 'src/webview-kernel.ts',
      '--bundle', '--format=iife', '--global-name=AkariEditKernel', `--outfile=${editStoreBundle}`,
      '--target=chrome122', '--platform=browser'], { cwd: packageRoot, stdio: 'pipe' });
    assert.equal(sha256(await readFile(editStoreBundle)), sha256(await readFile(join(packageRoot, 'lib/webview-kernel.js'))));

    // preview-server の ESM bundle は別所有の配布物であり、edit-store の変更単位では書き換えない。
    // この package が所有する IIFE bundle と tsc 出力の決定性だけをここで検証する。
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
});

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}
