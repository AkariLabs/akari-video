import test from 'node:test';
import assert from 'node:assert/strict';
import {
    AKARI_URL_SCHEME,
    inspectLabHandoffLink,
    parseLabHandoffLink,
    sanitizeHandoffProjectName,
    sanitizeHandoffText,
    validateAndPrepareHandoffContent
} from '../lib/common/lab-handoff-link.js';

const CODE_43 = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-ABCDE';
const CODE_22 = 'A1b2C3d4E5f6G7h8I9j0_-';
const CODE_64 = 'A'.repeat(30) + 'b'.repeat(30) + '09_-';

test('parseLabHandoffLink accepts only valid akari-video://lab/project?h=<code> URLs', () => {
    assert.equal(AKARI_URL_SCHEME, 'akari-video');
    assert.equal(CODE_43.length, 43);
    assert.equal(CODE_22.length, 22);
    assert.equal(CODE_64.length, 64);

    assert.deepEqual(parseLabHandoffLink(`akari-video://lab/project?h=${CODE_43}`), { code: CODE_43 });
    assert.deepEqual(parseLabHandoffLink(`akari-video://lab/project?h=${CODE_22}`), { code: CODE_22 });
    assert.deepEqual(parseLabHandoffLink(`akari-video://lab/project?h=${CODE_64}`), { code: CODE_64 });
    assert.deepEqual(parseLabHandoffLink(`akari-video://lab/project/?h=${CODE_43}`), { code: CODE_43 });
    assert.deepEqual(parseLabHandoffLink(`AKARI-VIDEO://LAB/project?h=${CODE_43}`), { code: CODE_43 });
});

test('parseLabHandoffLink rejects malformed codes, extra params, wrong host/path/scheme, and oversized links', () => {
    const code21 = 'A'.repeat(21);
    const code65 = 'A'.repeat(65);
    const invalidLinks = [
        '',
        `akari-video://lab/project?h=${code21}`,
        `akari-video://lab/project?h=${code65}`,
        `akari-video://lab/project?h=${'A'.repeat(22)}+`,
        `akari-video://lab/project?h=${'A'.repeat(22)}/`,
        `akari-video://lab/project?h=${'A'.repeat(22)}=`,
        `akari-video://lab/project?h=${'A'.repeat(22)}.`,
        `akari-video://lab/project?h=${'A'.repeat(22)}%41`,
        `akari-video://lab/project?h=${'A'.repeat(22)}%`,
        `akari-video://lab/project?h=${CODE_22}&h=${CODE_22}`,
        `akari-video://lab/project?h=${CODE_22}&extra=1`,
        `akari-video://lab/project?extra=1&h=${CODE_22}`,
        `akari-video://lab/project?x=${CODE_43}`,
        'akari-video://lab/project?',
        'akari-video://lab/project',
        `akari-video://lab/projects?h=${CODE_43}`,
        `akari-video://lab/project/x?h=${CODE_43}`,
        `akari-video://lab/?h=${CODE_43}`,
        `akari-video://lab?h=${CODE_43}`,
        `akari-video://lab.evil/project?h=${CODE_43}`,
        `akari-video:///project?h=${CODE_43}`,
        `akari-video://lab/project?h=${CODE_43}#frag`,
        `akari-video://lab/project?h=${CODE_43}#`,
        `akari-video://user@lab/project?h=${CODE_43}`,
        `akari-video://user:pass@lab/project?h=${CODE_43}`,
        `akari-video://lab:8080/project?h=${CODE_43}`,
        `akari-video://lab/${'p'.repeat(230)}?h=${CODE_43}`,
        `akari-video:lab/project?h=${CODE_43}`,
        `theia://lab/project?h=${CODE_43}`,
        `https://lab/project?h=${CODE_43}`
    ];

    for (const raw of invalidLinks) {
        assert.equal(parseLabHandoffLink(raw), undefined, `expected undefined for: ${raw.slice(0, 80)}`);
        const inspection = inspectLabHandoffLink(raw);
        assert.equal(inspection.ok, false);
        if (!inspection.ok) {
            assert.equal(inspection.reason.includes(CODE_43), false, 'ignore reason must never leak the handoff code');
            assert.equal(inspection.reason.includes('akari-video://'), false, 'ignore reason must never leak the URL');
        }
    }
});

test('sanitizeHandoffText strips control, bidi/formatting, invisible separator, and tag chars without NFKC', () => {
    const forbidden = [
        '\u0000', '\u0001', '\u0008', '\u000b', '\u000c', '\u000e', '\u001f',
        '\u007f', '\u0085', '\u009f',
        '\u00ad', '\u061c', '\u180e',
        '\u200b', '\u200c', '\u200d', '\u200e', '\u200f',
        '\u2028', '\u2029',
        '\u202a', '\u202b', '\u202c', '\u202d', '\u202e',
        '\u2060', '\u2066', '\u2069', '\u206f',
        '\ufeff',
        '\u{e0000}', '\u{e0001}', '\u{e0020}', '\u{e0041}', '\u{e007e}', '\u{e007f}'
    ].join('');

    const input = `\ufeff見出し（１）：テスト${forbidden}\r\n\t次の行\n末尾`;
    const cleaned = sanitizeHandoffText(input);
    assert.equal(cleaned, '見出し（１）：テスト\n\t次の行\n末尾');
    assert.ok(cleaned.includes('（'));
    assert.ok(cleaned.includes('）'));
    assert.ok(cleaned.includes('：'));
    assert.ok(cleaned.includes('１'));
});

test('validateAndPrepareHandoffContent sanitizes nested playbook strings before checking limits', () => {
    const playbook = {
        version: 0,
        kind: 'akari-playbook',
        id: 'lab-sample\u200b',
        name: '確かめ（見本）：１\r\n',
        playbookVersion: 1,
        depth: 1,
        category: 'product',
        steps: [{ id: 'read', title: '読む\u0000', what: '進める\t確認' }],
        settings: { aspect: '9:16' },
        license: 'CC0-1.0',
        provenance: { fromProject: 'Lab', recordedAt: '2026-12-18T09:00:00.000Z', akariVersion: 'lab', recordedBy: 'Lab' }
    };
    const result = validateAndPrepareHandoffContent(playbook, '# 見出し\r\n本文\u202e\n');
    assert.equal(result.ok, true);
    if (result.ok) {
        assert.equal(result.playbook.id, 'lab-sample');
        assert.equal(result.playbook.name, '確かめ（見本）：１\n');
        assert.equal(result.playbook.steps[0].title, '読む');
        assert.equal(result.playbook.steps[0].what, '進める\t確認');
        assert.equal(result.playbookMd, '# 見出し\n本文\n');
    }
});

test('sanitizeHandoffProjectName drops forbidden folder chars and Windows reserved names', () => {
    assert.equal(sanitizeHandoffProjectName('確かめ用のプロジェクト'), '確かめ用のプロジェクト');
    assert.equal(sanitizeHandoffProjectName('商品紹介: 春の新作 *2026*?'), '商品紹介 春の新作 2026');
    assert.equal(sanitizeHandoffProjectName('A <B> "C" | D / E \\ F'), 'A B C  D  E  F');
    assert.equal(sanitizeHandoffProjectName('..動画.'), '動画');
    assert.equal(sanitizeHandoffProjectName('Contest 2026'), 'Contest 2026');
    for (const reserved of ['CON', 'con', 'CON.txt', 'PRN', 'AUX', 'nul.json', 'COM1', 'com9.md', 'LPT1', 'lpt9', 'COM\u00b9', 'CON:', ':*?<>|', '...', ' . ']) {
        assert.equal(sanitizeHandoffProjectName(reserved), '', `expected empty string for reserved/forbidden name "${reserved}"`);
    }
});
