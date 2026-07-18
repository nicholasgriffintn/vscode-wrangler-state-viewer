import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { createEntryPreview } from '../dist/content-preview.js';

function entry(filePath, overrides = {}) {
  return {
    id: path.basename(filePath),
    service: 'r2',
    resource: 'bucket',
    kind: 'object',
    name: path.basename(filePath),
    path: filePath,
    relativePath: path.basename(filePath),
    size: 0,
    modified: 0,
    previewKind: 'text',
    ...overrides,
  };
}

test('pretty prints JSON previews and reports truncation', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wrangler-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'blob');
  await writeFile(filePath, '{"name":"Wrangler","items":[1,2,3]}');

  const full = await createEntryPreview(entry(filePath, { previewKind: 'json', size: 37 }), 1024);
  assert.equal(full.kind, 'json');
  assert.match(full.text, /\n  "name": "Wrangler"/);
  assert.equal(full.truncated, false);

  const truncated = await createEntryPreview(entry(filePath, { previewKind: 'json', size: 37 }), 10);
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.text.length > 0, true);
});

test('decompresses gzip text using object metadata', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wrangler-gzip-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'blob');
  await writeFile(filePath, gzipSync('<html><body>Saved response</body></html>'));

  const preview = await createEntryPreview(entry(filePath, {
    previewKind: 'archive',
    contentType: 'text/html; charset=utf-8',
    contentEncoding: 'gzip',
    size: 45,
  }), 1024);
  assert.equal(preview.kind, 'text');
  assert.equal(preview.language, 'html');
  assert.match(preview.text, /Saved response/);
});

test('bounds decompressed gzip previews by the configured limit', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wrangler-gzip-limit-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'blob');
  await writeFile(filePath, gzipSync('x'.repeat(100_000)));

  const preview = await createEntryPreview(entry(filePath, {
    previewKind: 'archive',
    contentType: 'text/plain',
    contentEncoding: 'gzip',
    size: 132,
  }), 32);
  assert.equal(preview.truncated, true);
  assert.equal(preview.text, 'x'.repeat(32));
  assert.equal(preview.loadedBytes, 32);
});

test('formats binary data as a bounded hexadecimal preview', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wrangler-hex-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filePath = path.join(directory, 'blob');
  await writeFile(filePath, Buffer.from([0x00, 0x01, 0x41, 0xff]));

  const preview = await createEntryPreview(entry(filePath, { previewKind: 'binary', size: 4 }), 1024);
  assert.equal(preview.kind, 'binary');
  assert.match(preview.text, /^00000000  00 01 41 ff/);
});
