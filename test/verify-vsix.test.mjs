import assert from 'node:assert/strict';
import test from 'node:test';

import { validateVsixContents } from '../scripts/verify-vsix.mjs';

const requiredEntries = [
  'extension/package.json',
  'extension/readme.md',
  'extension/changelog.md',
  'extension/LICENSE.txt',
  'extension/dist/extension.js',
  'extension/media/main.mjs',
  'extension/media/ui-model.mjs',
  'extension/media/styles.css',
  'extension/media/wrangler-state.svg',
  'extension/media/icon.png',
  'extension/media/vendor/sqljs/sql-wasm.js',
  'extension/media/vendor/sqljs/sql-wasm.wasm',
  'extension/media/vendor/sqljs/LICENSE.sql.js',
];

const manifest = { version: '0.1.0', main: './dist/extension.js', description: 'Viewer', icon: 'media/icon.png' };

test('accepts a complete packaged extension', () => {
  assert.deepEqual(validateVsixContents({
    entries: requiredEntries,
    manifest,
    expectedManifest: manifest,
    sizeBytes: 500_000,
    expectedRuntimeHashes: { 'dist/extension.js': 'current' },
    packagedRuntimeHashes: { 'dist/extension.js': 'current' },
    expectedManifestHash: 'manifest-current',
    packagedManifestHash: 'manifest-current',
  }), []);
});

test('rejects a stale packaged manifest even when version and entrypoint match', () => {
  const failures = validateVsixContents({
    entries: requiredEntries,
    manifest,
    expectedManifest: manifest,
    sizeBytes: 500_000,
    expectedManifestHash: 'fresh-manifest',
    packagedManifestHash: 'stale-manifest',
  });
  assert.equal(failures.includes('Stale packaged manifest: package.json'), true);
});

test('rejects stale packaged runtime files', () => {
  const failures = validateVsixContents({
    entries: requiredEntries,
    manifest,
    expectedManifest: manifest,
    sizeBytes: 500_000,
    expectedRuntimeHashes: { 'dist/content-preview.js': 'fresh-hash' },
    packagedRuntimeHashes: { 'dist/content-preview.js': 'stale-hash' },
  });
  assert.equal(failures.some((failure) => failure.includes('Stale packaged runtime file: dist/content-preview.js')), true);
});

test('rejects missing runtime files and packaged development sources', () => {
  const failures = validateVsixContents({
    entries: [
      ...requiredEntries.filter((entry) => !entry.endsWith('sql-wasm.wasm')),
      'extension/src/extension.ts',
      'extension/.claude/command-history.log',
    ],
    manifest,
    expectedManifest: manifest,
    sizeBytes: 500_000,
  });
  assert.equal(failures.some((failure) => failure.includes('sql-wasm.wasm')), true);
  assert.equal(failures.some((failure) => failure.includes('Development file packaged: extension/src/extension.ts')), true);
  assert.equal(failures.some((failure) => failure.includes('Development file packaged: extension/.claude/command-history.log')), true);
});
