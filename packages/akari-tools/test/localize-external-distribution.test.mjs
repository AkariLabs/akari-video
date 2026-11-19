// アプリ同梱版（apps/shell の extraResources）に `akari tools localize-external` の spawn 先が入ることを、
// tools.mjs の spawn 記述と shell の filter を突き合わせて固定する。
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const toolsSource = readFileSync(join(repoRoot, 'packages', 'akari-tools', 'bin', 'tools.mjs'), 'utf8');
const shell = JSON.parse(readFileSync(join(repoRoot, 'apps', 'shell', 'package.json'), 'utf8'));

function matchesFilter(pattern, relativePath) {
  if (pattern === relativePath) return true;
  if (pattern.endsWith('/**/*')) return relativePath.startsWith(`${pattern.slice(0, -'/**/*'.length)}/`);
  return false;
}

test('the localize-external spawn target is included in the packaged shell Resources', () => {
  // tools.mjs は `argv[0] === 'localize-external'` の分岐で ./localize-external.mjs を spawn する。
  const branch = toolsSource.slice(toolsSource.indexOf("argv[0] === 'localize-external'"));
  const spawn = /new URL\('\.\/([^']+)', import\.meta\.url\)/u.exec(branch);
  assert.ok(spawn, 'tools.mjs has no spawn target for localize-external');
  const relativePath = `bin/${spawn[1]}`;
  assert.ok(existsSync(join(repoRoot, 'packages', 'akari-tools', relativePath)),
    `${relativePath} does not exist`);

  const entry = (shell.build?.extraResources ?? [])
    .find((resource) => resource?.to === 'packages/akari-tools');
  assert.ok(entry, 'apps/shell has no extraResources entry for packages/akari-tools');
  const patterns = entry.filter ?? ['**/*'];
  assert.ok(patterns.some((pattern) => matchesFilter(pattern, relativePath)),
    `${relativePath} is not in the akari-tools filter: ${patterns.join(', ')}`);
});
