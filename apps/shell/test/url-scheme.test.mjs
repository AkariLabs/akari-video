import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const shellRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('URL scheme in apps/shell/package.json matches AKARI_URL_SCHEME in lab-handoff-link.ts', async () => {
    const [pkgText, linkSource] = await Promise.all([
        readFile(path.join(shellRoot, 'package.json'), 'utf8'),
        readFile(path.join(shellRoot, 'extensions', 'akari-surfaces', 'src', 'common', 'lab-handoff-link.ts'), 'utf8')
    ]);
    const pkg = JSON.parse(pkgText);
    const constantMatch = /export\s+const\s+AKARI_URL_SCHEME\s*=\s*'([^']+)'/.exec(linkSource);
    assert.ok(constantMatch, 'AKARI_URL_SCHEME constant must be exported in lab-handoff-link.ts');
    const expectedScheme = constantMatch[1];
    assert.equal(expectedScheme, 'akari-video');

    assert.equal(pkg.theia?.frontend?.config?.electron?.uriScheme, expectedScheme);
    assert.equal(pkg.theia?.frontend?.config?.uriScheme, undefined);

    const protocols = pkg.build?.protocols;
    assert.ok(Array.isArray(protocols) && protocols.length > 0, 'build.protocols must be configured');
    const allSchemes = protocols.flatMap(entry => Array.isArray(entry?.schemes) ? entry.schemes : []);
    assert.ok(allSchemes.includes(expectedScheme), `build.protocols[*].schemes must include ${expectedScheme}`);
});
