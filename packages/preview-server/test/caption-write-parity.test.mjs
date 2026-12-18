import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

import * as server from '../src/caption-write.mjs';
import * as client from '../public/caption-select.js';
import { resolveCaptionPlan } from '../../render-cut/src/caption-resolve.mjs';

const packageRoot = path.resolve(import.meta.dirname, '..');
const appCommon = path.resolve(packageRoot, '..', '..', 'apps', 'shell', 'extensions', 'akari-preview', 'src', 'common');

async function loadAppModule(file) {
  const built = await esbuild.build({
    entryPoints: [path.join(appCommon, file)],
    bundle: true,
    format: 'esm',
    platform: 'node',
    write: false,
  });
  return import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text, 'utf8').toString('base64')}`);
}

const loaders = {
  zone: () => loadAppModule('caption-zone-write.ts'),
  handles: () => loadAppModule('caption-plate-handles.ts'),
  wrapPosition: () => loadAppModule('caption-wrap-position.ts'),
  geometry: () => loadAppModule('caption-edit-geometry.ts'),
};
const cache = new Map();
function app(key) {
  if (!cache.has(key)) cache.set(key, loaders[key]());
  return cache.get(key);
}

const sourceObject = () => `${JSON.stringify({
  default_text_style: { size_px: 40, text_anchor: 'bc', position: { y: 0.9 } },
  emphasis_words: [
    { id: 'e-0001', t_start: 0, t_end: 1, word: 'alpha', emotion: 'emphasis' },
  ],
  captions: [
    {
      id: 'c-0001', start: 0, end: 2, text: 'alpha beta', display_text: 'alpha beta',
      speaker: null, sourceRef: null, edited: false, time_domain: 'output',
      words: [{ start: 0, end: 1, text: 'alpha' }, { start: 1, end: 2, text: 'beta' }],
      runs: [{ from: 0, to: 5, role: 'emphasis' }],
      text_style: { color: '#ffffff', zone: 'top', rotate: 4 },
    },
    { id: 'c-0002', start: 2, end: 4, text: 'second', speaker: null, sourceRef: null, edited: false },
  ],
}, null, 2)}\n`;

test('サーバーの字幕書き換えはアプリ版の実コードと同じ候補バイトを作る', async () => {
  const [appZone, appHandles] = await Promise.all([app('zone'), app('handles')]);
  const source = sourceObject();
  for (const value of ['alpha delta', 'alpha beta!', '  Cafe\u0301  ', '']) {
    assert.equal(
      server.updateCaptionTextSource(source, 'c-0001', value),
      appZone.updateCaptionTextSource(source, 'c-0001', value),
      `text edit mismatch for ${JSON.stringify(value)}`,
    );
  }
  assert.equal(
    server.updateCaptionTextSource(source, 'c-0002', 'changed'),
    appZone.updateCaptionTextSource(source, 'c-0002', 'changed'),
  );

  for (const [captionId, value] of [
    ['c-0001', { anchor: 'bc', position: { x: 0.2, y: 0.9 } }],
    ['c-0001', { anchor: 'tl', position: { x: 0.24, y: 0.31 } }],
    ['c-0002', { anchor: 'mc', position: { y: 0.5 } }],
  ]) {
    assert.equal(
      server.updateCaptionCuePositionSource(source, captionId, value),
      appZone.updateCaptionCuePositionSource(source, captionId, value),
      `cue position mismatch ${captionId}`,
    );
  }
  const positions = [
    { captionId: 'c-0001', value: { anchor: 'bc', position: { x: 0.2, y: 0.8 } } },
    { captionId: 'c-0002', value: { anchor: 'tc', position: { x: 0.4, y: 0.2 } } },
  ];
  assert.equal(
    server.updateCaptionCuePositionsSource(source, positions),
    appZone.updateCaptionCuePositionsSource(source, positions),
  );
  assert.equal(
    server.updateCaptionGroupPositionSource(source, { anchor: 'tl', position: { x: 0.1, y: 0.2 } }),
    appZone.updateCaptionGroupPositionSource(source, { anchor: 'tl', position: { x: 0.1, y: 0.2 } }),
  );
  assert.equal(
    server.updateCaptionGroupZoneSource(source, 'top-right'),
    appZone.updateCaptionGroupZoneSource(source, 'top-right'),
  );
  assert.equal(
    server.updateCaptionZoneSource(source, 'c-0002', 'center'),
    appZone.updateCaptionZoneSource(source, 'c-0002', 'center'),
  );
  assert.equal(
    server.clearCaptionCuePositionSource(source, 'c-0001'),
    appZone.clearCaptionCuePositionSource(source, 'c-0001'),
  );
  assert.equal(
    server.resetCaptionCueGeometrySource(source, ['c-0001', 'c-0002']),
    appZone.resetCaptionCueGeometrySource(source, ['c-0001', 'c-0002']),
  );

  for (const patch of [
    { scale: 1.35, rotate: -12 },
    { scale: 1, rotate: 0 },
    { wrapWidthPct: 25 },
    { backgroundPaddingPx: 0 },
  ]) {
    assert.equal(
      server.updateCaptionTransformSource(source, ['c-0001', 'c-0002'], patch),
      appHandles.updateCaptionTransformSource(source, ['c-0001', 'c-0002'], patch),
      `transform mismatch ${JSON.stringify(patch)}`,
    );
  }

  for (const sample of [
    { patch: { wrapWidthPct: 25 }, cuePosition: { captionId: 'c-0001', value: { anchor: 'tl', position: { x: 0.2, y: 0.4 } } } },
    { patch: { scale: 1.5, rotate: 15 }, cuePosition: { captionId: 'c-0001', value: { anchor: 'tl', position: { x: 0.3, y: 0.2 } } } },
  ]) {
    let appWritten = '';
    await appHandles.persistCaptionPlateTransform({
      source,
      captionIds: ['c-0001'],
      patch: sample.patch,
      cuePosition: sample.cuePosition,
      lint: async candidate => { appWritten = candidate; return { pass: true, errors: [] }; },
      write: async () => {},
    });
    assert.equal(
      server.updateCaptionPlateTransformSource(source, ['c-0001'], sample.patch, sample.cuePosition),
      appWritten,
      `combined transform mismatch ${JSON.stringify(sample)}`,
    );
  }

  const frameFitSource = `${JSON.stringify({
    default_text_style: { background: { fit: 'frame' } },
    captions: [{ id: 'c-frame', start: 0, end: 1, text: 'frame', speaker: null, sourceRef: null, edited: false }],
  }, null, 2)}\n`;
  assert.equal(
    server.updateCaptionCuePositionSource(frameFitSource, 'c-frame', { anchor: 'tl', position: { x: 0.3, y: 0.6 } }),
    appZone.updateCaptionCuePositionSource(frameFitSource, 'c-frame', { anchor: 'tl', position: { x: 0.3, y: 0.6 } }),
  );
  const transformed = server.updateCaptionPlateTransformSource(
    frameFitSource, ['c-frame'], { scale: 1.25, wrapWidthPct: 40 },
    { captionId: 'c-frame', value: { anchor: 'tl', position: { x: 0.3, y: 0.6 } } },
  );
  assert.deepEqual(JSON.parse(transformed).captions[0].text_style, {
    scale: 1.25, wrap_width_pct: 40, text_anchor: 'tc', position: { y: 0.6 },
  });
});

test('Web の座標計算はアプリ版の実コードと同じ値を返す', async () => {
  const [appZone, appHandles, appWrap, appGeometry] = await Promise.all([
    app('zone'), app('handles'), app('wrapPosition'), app('geometry'),
  ]);
  const frame = { x: 0, y: 0, width: 1280, height: 720 };
  const layout = { left: 200, right: 420, top: 560, bottom: 630, pivot: { x: 400, y: 600 } };
  for (const anchor of ['tl', 'tc', 'tr', 'ml', 'mc', 'mr', 'bl', 'bc', 'br']) {
    for (const clamp of [false, true]) {
      for (const timeDomain of ['source', 'output']) {
        for (const [scale, rotate, visual] of [
          [1, 0, { left: 200, right: 420, top: 560, bottom: 630 }],
          [1.5, 15, { left: 140, right: 500, top: 500, bottom: 680 }],
          [0.7, 90, { left: 260, right: 350, top: 500, bottom: 690 }],
          [1, 0, { left: -120, right: 120, top: -90, bottom: 45 }],
        ]) {
          const options = { anchor, clamp, timeDomain, scale, rotate };
          assert.deepEqual(
            client.captionPositionFromVisualRect(visual, layout, frame, options),
            appZone.captionPositionFromVisualRect(visual, layout, frame, options),
            `position ${anchor} ${clamp} ${timeDomain} ${scale} ${rotate}`,
          );
        }
        const rect = { left: 150, right: 380, top: 520, bottom: 610 };
        assert.deepEqual(
          client.captionCuePositionFromRects(rect, frame, { anchor, clamp }),
          appZone.captionCuePositionFromRects(rect, frame, { anchor, clamp }),
        );
        assert.deepEqual(
          client.placedCaptionPositionFromRects(rect, frame, { anchor, clamp }),
          appZone.placedCaptionPositionFromRects(rect, frame, { anchor, clamp }),
        );
      }
    }
  }
  assert.deepEqual(client.captionOrientedFrame(layout, 1.5, 15), appGeometry.captionOrientedFrame(layout, 1.5, 15));
  const start = { left: 200, right: 800, top: 100, bottom: 140 };
  for (const side of ['e', 'w']) {
    assert.deepEqual(
      client.captionWrapResize(side, start, { x: 80, y: -15 }, 15, 1.5, 1920),
      appGeometry.captionWrapResize(side, start, { x: 80, y: -15 }, 15, 1.5, 1920),
    );
    assert.deepEqual(
      client.captionWrapWidthDrag(side, start, side === 'e' ? 120 : -120, 1920),
      appHandles.captionWrapWidthDrag(side, start, side === 'e' ? 120 : -120, 1920),
    );
  }
  assert.deepEqual(
    client.captionWrapPosition(240, 320, 1920, 1080),
    appWrap.captionWrapPosition(240, 320, 1920, 1080),
  );
  const corners = client.captionOrientedFrame(layout, 1.5, 15).corners;
  const movedCorners = client.captionOrientedFrame(
    { left: 170, right: 390, top: 540, bottom: 610, pivot: layout.pivot }, 1.5, 15,
  ).corners;
  assert.deepEqual(
    client.captionWrapAnchorDelta(corners, movedCorners, 'w'),
    appGeometry.captionWrapAnchorDelta(corners, movedCorners, 'w'),
  );
  for (const kind of ['nw', 'ne', 'sw', 'se']) {
    const pointer = { x: 460, y: 670 };
    assert.deepEqual(
      client.captionCornerTransform(kind, layout, 1.2, 15, pointer, { x: 420, y: 630 }),
      appHandles.captionCornerTransform(kind, layout, 1.2, 15, pointer, { x: 420, y: 630 }),
    );
  }
  const cases = [
    { key: 'Enter', metaKey: false, ctrlKey: true, isComposing: false },
    { key: 'Enter', metaKey: true, ctrlKey: false, isComposing: false },
    { key: 'Enter', metaKey: true, ctrlKey: false, isComposing: true },
    { key: 'Enter', metaKey: false, ctrlKey: false, isComposing: false },
    { key: 'Escape', metaKey: false, ctrlKey: false, isComposing: false },
  ];
  for (const event of cases) {
    assert.equal(client.captionEditKeyAction(event, true), appGeometry.captionEditKeyAction(event, true));
    assert.equal(client.captionEditKeyAction(event, false), appGeometry.captionEditKeyAction(event, false));
  }
  for (const key of ['Home', 'End', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'a']) {
    assert.equal(client.captionEditingNavigationKey(true, key), appGeometry.captionEditingNavigationKey(true, key));
  }
  for (const value of ['前A後', '前AB後', '  Cafe\u0301  ', '', 'line1\nline2\n']) {
    assert.equal(client.captionEditorValue(value), appGeometry.captionEditorValue(value));
    assert.deepEqual(client.captionEditorLines(value), appGeometry.captionEditorLines(value));
  }
});

test('Web で保存した字幕の項目を書き出し側が読む', () => {
  const initial = `${JSON.stringify({
    default_text_style: { size_px: 40 },
    captions: [
      { id: 'c-0001', start: 0, end: 2, text: '最初の字幕', speaker: null, sourceRef: null, edited: false },
    ],
  }, null, 2)}\n`;
  let saved = server.updateCaptionTextSource(initial, 'c-0001', '書き出し確認');
  saved = server.updateCaptionCuePositionSource(saved, 'c-0001', { anchor: 'tl', position: { x: 0.25, y: 0.4 } });
  saved = server.updateCaptionPlateTransformSource(saved, ['c-0001'], {
    scale: 1.25, rotate: 10, wrapWidthPct: 35,
  }, { captionId: 'c-0001', value: { anchor: 'tl', position: { x: 0.25, y: 0.4 } } });
  const root = JSON.parse(saved);
  const cue = root.captions[0];
  assert.equal(cue.text, '書き出し確認');
  assert.deepEqual(cue.text_style, {
    scale: 1.25, rotate: 10, wrap_width_pct: 35, text_anchor: 'tl', position: { x: 0.25, y: 0.4 },
  });
  const plan = resolveCaptionPlan({
    captionsRoot: root,
    edit: {
      version: 1,
      cuts: [{ in: 0, out: 2 }],
      output: { width: 1280, height: 720, fps: 30 },
    },
  });
  assert.equal(plan.overlays.length, 1);
  const vars = plan.overlays[0].vars;
  assert.equal(vars['--caption-wrap-width'], '35%');
  assert.equal(vars['--caption-left'], '25%');
  assert.equal(vars['--caption-top'], '40%');
  assert.equal(vars['--caption-scale'], '1.25');
  assert.equal(vars['--caption-rotate'], '10deg');
  assert.equal(plan.overlays[0].html.includes('書き出し確認'), true);
});
