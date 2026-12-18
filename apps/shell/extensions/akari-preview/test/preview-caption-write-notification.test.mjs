import assert from 'node:assert/strict';
import test from 'node:test';

import { previewCaptionWrite } from '../lib/common/preview-caption-write.js';
import { readHandlerSource, sliceBetween } from './helpers/handler-source.mjs';

const host = readHandlerSource();

test('caption write notification carries the exact before and after bytes', () => {
    const before = '{"captions":[]}\r\n';
    const after = '{"captions": [ ]}\n';
    assert.deepEqual(previewCaptionWrite('file:///project/edit.json', 'file:///project/captions.json', before, after, '字幕を移動'), {
        editUri: 'file:///project/edit.json',
        captionsUri: 'file:///project/captions.json',
        before,
        after,
        label: '字幕を移動'
    });
    assert.equal(previewCaptionWrite('edit', 'captions', before, before, '字幕を移動'), undefined);
});

test('both host caption persistence paths notify after successful writes', () => {
    const captionWrite = sliceBetween('protected async handleCaptionWrite', 'protected async persistCaptionGroupZoneForWidget', { source: host });
    const zonePreset = sliceBetween('protected async persistCaptionGroupZoneForWidget', 'protected async handleHevcFallbackRequest', { source: host });
    for (const path of [captionWrite, zonePreset]) {
        assert.match(path, /saved = await this\.persistPreviewCaptionSnapshot\(widget, captionsUri, (?:originalText|source), candidateText\)/);
        assert.doesNotMatch(path, /this\.fileService\.writeFile\(captionsUri/);
        assert.match(path, /this\.queueCaptionsUpdate\(widget\);\s*if \(saved\) \{\s*this\.notifyCaptionWrite\(widget, captionsUri, saved\.before, saved\.after/);
    }
});
