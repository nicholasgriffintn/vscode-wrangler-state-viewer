import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import initSqlJs from 'sql.js';

import { createEntryPreview } from '../dist/content-preview.js';
import { enrichSnapshotWithMetadata } from '../dist/sqlite-metadata.js';
import { scanStateRoot } from '../dist/state-scanner.js';

const SQL = await initSqlJs({
  locateFile: (file) => path.resolve('node_modules/sql.js/dist', file),
});

test('replaces hashed R2 blobs with logical objects from Miniflare metadata', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'wrangler-r2-metadata-'));
  const root = path.join(temporary, 'v3');
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const blobId = 'blob-identifier';
  const blobDirectory = path.join(root, 'r2', 'assets', 'blobs');
  const databaseDirectory = path.join(root, 'r2', 'miniflare-R2BucketObject');
  await mkdir(blobDirectory, { recursive: true });
  await mkdir(databaseDirectory, { recursive: true });
  await writeFile(path.join(blobDirectory, blobId), Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const database = new SQL.Database();
  database.run(`CREATE TABLE _mf_objects (
    key TEXT, blob_id TEXT, version TEXT, size INTEGER, etag TEXT, uploaded INTEGER,
    checksums TEXT, http_metadata TEXT, custom_metadata TEXT
  )`);
  database.run(
    'INSERT INTO _mf_objects VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ['images/logo.png', blobId, 'version-1', 4, 'etag-1', 1700000000000, '{}',
      '{"contentType":"image/png","contentEncoding":"identity"}', '{"owner":"test"}'],
  );
  await writeFile(path.join(databaseDirectory, 'bucket.sqlite'), database.export());
  database.close();

  const snapshot = await enrichSnapshotWithMetadata(await scanStateRoot(root), SQL);
  const object = snapshot.services.r2.entries.find((entry) => entry.kind === 'object');
  assert.ok(object);
  assert.equal(object.key, 'images/logo.png');
  assert.equal(object.resource, 'assets');
  assert.equal(object.contentType, 'image/png');
  assert.equal(object.etag, 'etag-1');
  assert.deepEqual(object.metadata, { owner: 'test' });
});

test('maps KV metadata and cache response headers onto blob entries', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'wrangler-kv-metadata-'));
  const root = path.join(temporary, 'v3');
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const blobId = 'kv-blob';
  const blobDirectory = path.join(root, 'kv', 'namespace-id', 'blobs');
  const databaseDirectory = path.join(root, 'kv', 'miniflare-KVNamespaceObject');
  await mkdir(blobDirectory, { recursive: true });
  await mkdir(databaseDirectory, { recursive: true });
  await writeFile(path.join(blobDirectory, blobId), '{"ok":true}');

  const database = new SQL.Database();
  database.run('CREATE TABLE _mf_entries (key TEXT, blob_id TEXT, expiration INTEGER, metadata TEXT)');
  database.run('INSERT INTO _mf_entries VALUES (?, ?, ?, ?)', [
    'settings/current', blobId, 1800000000000,
    '{"headers":[["content-type","application/json"]],"tag":"active"}',
  ]);
  await writeFile(path.join(databaseDirectory, 'namespace.sqlite'), database.export());
  database.close();

  const snapshot = await enrichSnapshotWithMetadata(await scanStateRoot(root), SQL);
  const object = snapshot.services.kv.entries.find((entry) => entry.kind === 'object');
  assert.ok(object);
  assert.equal(object.key, 'settings/current');
  assert.equal(object.expiration, 1800000000000);
  assert.equal(object.contentType, 'application/json');
  assert.equal(object.metadata?.tag, 'active');
});

test('assembles multipart R2 objects from ordered Miniflare part blobs', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'wrangler-r2-multipart-'));
  const root = path.join(temporary, 'v3');
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const blobDirectory = path.join(root, 'r2', 'uploads', 'blobs');
  const databaseDirectory = path.join(root, 'r2', 'miniflare-R2BucketObject');
  await mkdir(blobDirectory, { recursive: true });
  await mkdir(databaseDirectory, { recursive: true });
  await writeFile(path.join(blobDirectory, 'part-b'), 'world');
  await writeFile(path.join(blobDirectory, 'part-a'), 'hello ');

  const database = new SQL.Database();
  database.run(`CREATE TABLE _mf_objects (
    key TEXT, blob_id TEXT, version TEXT, size INTEGER, etag TEXT, uploaded INTEGER,
    checksums TEXT, http_metadata TEXT, custom_metadata TEXT
  )`);
  database.run(`CREATE TABLE _mf_multipart_parts (
    upload_id TEXT, part_number INTEGER, blob_id TEXT, size INTEGER, etag TEXT,
    checksum_md5 TEXT, object_key TEXT
  )`);
  database.run('INSERT INTO _mf_objects VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)', [
    'multipart/greeting.txt', 'version-1', 11, 'etag-multipart', 1700000000000, '{}',
    '{"contentType":"text/plain"}', '{}',
  ]);
  database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['upload-1', 2, 'part-b', 5, 'b', '', 'multipart/greeting.txt']);
  database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['upload-1', 1, 'part-a', 6, 'a', '', 'multipart/greeting.txt']);
  await writeFile(path.join(databaseDirectory, 'bucket.sqlite'), database.export());
  database.close();

  const snapshot = await enrichSnapshotWithMetadata(await scanStateRoot(root), SQL);
  const object = snapshot.services.r2.entries.find((entry) => entry.key === 'multipart/greeting.txt');
  assert.ok(object);
  assert.equal(object.multipart, true);
  assert.deepEqual(object.partPaths.map((partPath) => path.basename(partPath)), ['part-a', 'part-b']);
  assert.equal(snapshot.services.r2.entries.filter((entry) => entry.kind === 'blob' && !entry.internal).length, 0);
  const preview = await createEntryPreview(object, 1024);
  assert.equal(preview.text, 'hello world');
});

test('does not expose incomplete multipart R2 objects as valid logical copies', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'wrangler-r2-incomplete-multipart-'));
  const root = path.join(temporary, 'v3');
  t.after(() => rm(temporary, { recursive: true, force: true }));

  const blobDirectory = path.join(root, 'r2', 'uploads', 'blobs');
  const databaseDirectory = path.join(root, 'r2', 'miniflare-R2BucketObject');
  await mkdir(blobDirectory, { recursive: true });
  await mkdir(databaseDirectory, { recursive: true });
  await writeFile(path.join(blobDirectory, 'partial-a'), 'available');

  const database = new SQL.Database();
  database.run(`CREATE TABLE _mf_objects (
    key TEXT, blob_id TEXT, version TEXT, size INTEGER, etag TEXT, uploaded INTEGER,
    checksums TEXT, http_metadata TEXT, custom_metadata TEXT
  )`);
  database.run(`CREATE TABLE _mf_multipart_parts (
    upload_id TEXT, part_number INTEGER, blob_id TEXT, size INTEGER, etag TEXT,
    checksum_md5 TEXT, object_key TEXT
  )`);
  for (const [key, size] of [['multipart/partial.txt', 16], ['multipart/missing.txt', 12]]) {
    database.run('INSERT INTO _mf_objects VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)', [
      key, 'version-1', size, 'etag', 1700000000000, '{}', '{"contentType":"text/plain"}', '{}',
    ]);
  }
  database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['upload-1', 1, 'partial-a', 9, 'a', '', 'multipart/partial.txt']);
  database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['upload-1', 2, 'partial-b', 7, 'b', '', 'multipart/partial.txt']);
  database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['upload-2', 1, 'missing-a', 6, 'a', '', 'multipart/missing.txt']);
  database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['upload-2', 2, 'missing-b', 6, 'b', '', 'multipart/missing.txt']);
  await writeFile(path.join(databaseDirectory, 'bucket.sqlite'), database.export());
  database.close();

  const snapshot = await enrichSnapshotWithMetadata(await scanStateRoot(root), SQL);
  assert.equal(snapshot.services.r2.entries.some((entry) => entry.key === 'multipart/partial.txt'), false);
  assert.equal(snapshot.services.r2.entries.some((entry) => entry.key === 'multipart/missing.txt'), false);
  assert.equal(snapshot.services.r2.entries.some((entry) => entry.blobId === 'partial-a' && !entry.internal), true);
  assert.equal(snapshot.warnings.some((warning) => warning.includes('multipart/partial.txt') && warning.includes('1 part')), true);
  assert.equal(snapshot.warnings.some((warning) => warning.includes('multipart/missing.txt') && warning.includes('2 part')), true);
});
