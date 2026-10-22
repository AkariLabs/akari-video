import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('GPU mounts every 3D scene before the table-driven ready wait', () => {
  const source = readFileSync(new URL('../src/page-runtime.js', import.meta.url), 'utf8');
  const loopStart = source.indexOf('for (const value of config.spriteManifest.three)');
  const loopEnd = source.indexOf('for (const value of config.spriteManifest.vgpu', loopStart);
  assert.ok(loopStart >= 0 && loopEnd > loopStart);
  const threeLoop = source.slice(loopStart, loopEnd);
  // mount は render(container, 0) までで、待ちは表の ready を見る 1 か所（mount ループの後）へ寄せる。
  assert.ok(threeLoop.includes('if (threeRuntime.inspect(container)?.status === "disposed") threeRuntime.render(container, 0);'));
  assert.doesNotMatch(threeLoop, /waitForThreeReady|waitForRuntimeReady/u);

  const mountStart = source.indexOf('for (const runtime of runtimeDescriptors) {', source.indexOf('const runtimeHooks ='));
  const mountEnd = source.indexOf('let verifyModule = null;', mountStart);
  assert.ok(mountStart >= 0 && mountEnd > mountStart);
  const mountLoop = source.slice(mountStart, mountEnd);
  const mount = mountLoop.indexOf('if (runtime.hooks?.mount) await runtimeHooks[runtime.hooks.mount](runtime);');
  const wait = mountLoop.indexOf('if (runtimeWaitsForReady(runtime)) await waitForRuntimeRecords(runtime);');
  assert.ok(mount >= 0 && wait > mount, 'the ready wait must run after mount');
});
