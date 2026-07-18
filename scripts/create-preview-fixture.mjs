import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';
import initSqlJs from 'sql.js';

const projectRoot = process.cwd();
const workspaceRoot = path.join(projectRoot, '.tmp', 'wrangler-preview-workspace');
const primaryRoot = path.join(workspaceRoot, '.wrangler', 'state', 'v3');
const secondaryRoot = path.join(workspaceRoot, 'apps', 'secondary-worker', '.wrangler', 'state', 'v3');
const SQL = await initSqlJs({
  locateFile: (file) => path.join(projectRoot, 'node_modules', 'sql.js', 'dist', file),
});

await rm(workspaceRoot, { recursive: true, force: true });
await createPrimaryState(primaryRoot);
await createSecondaryState(secondaryRoot);
await writeFile(path.join(workspaceRoot, 'DEBUG-PREVIEW.md'), `# Wrangler State Viewer debug preview

This generated workspace contains two Wrangler state roots. Open the **Wrangler State** Activity Bar icon to inspect the primary fixture, switch roots, filter services, and preview each object type.
`);
console.log(`Created Wrangler preview workspace at ${workspaceRoot}`);

async function createPrimaryState(root) {
  await createKvFixture(root);
  await createR2Fixture(root);
  await createCacheFixture(root);
  await createDatabase(path.join(root, 'd1', 'miniflare-D1DatabaseObject', `${'d'.repeat(64)}.sqlite`), (database) => {
    database.run('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL)');
    database.run("INSERT INTO users (name, role) VALUES ('Ada', 'admin'), ('Linus', 'viewer'), ('Grace', 'editor')");
  });
  await createDatabase(path.join(root, 'do', 'preview-Counter', `${'e'.repeat(64)}.sqlite`), (database) => {
    database.run('CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB)');
    database.run('INSERT INTO _cf_KV VALUES (?, ?)', ['count', new Uint8Array([0, 0, 0, 42])]);
  });
  await createDatabase(path.join(root, 'workflows', 'miniflare-workflows-preview', `${'f'.repeat(64)}.sqlite`), (database) => {
    database.run('CREATE TABLE states (id TEXT, timestamp INTEGER, event TEXT)');
    database.run("INSERT INTO states VALUES ('preview-run', 1700000000000, 'started'), ('preview-run', 1700000001000, 'completed')");
  });
  await write(path.join(root, 'queues', 'preview-queue', 'messages.json'), JSON.stringify([
    { id: 'message-1', body: { task: 'generate-preview' } },
    { id: 'message-2', body: { task: 'verify-state' } },
  ], null, 2));
  await write(path.join(root, 'debug-notes.txt'), 'Unclassified state file for the Other service preview.\n');
}

async function createKvFixture(root) {
  const namespace = 'preview-kv';
  const blobs = [
    ['kv-json', Buffer.from(JSON.stringify({ feature: 'wrangler-state-viewer', enabled: true, environments: ['local', 'preview'] }))],
    ['kv-text', Buffer.from('Plain text stored in local KV.')],
    ['kv-binary', Buffer.from([0x00, 0x01, 0x02, 0x7f, 0x80, 0xff])],
  ];
  for (const [blobId, content] of blobs) await write(path.join(root, 'kv', namespace, 'blobs', blobId), content);
  await createDatabase(path.join(root, 'kv', 'miniflare-KVNamespaceObject', `${'a'.repeat(64)}.sqlite`), (database) => {
    database.run('CREATE TABLE _mf_entries (key TEXT, blob_id TEXT, expiration INTEGER, metadata TEXT)');
    database.run('INSERT INTO _mf_entries VALUES (?, ?, ?, ?)', ['settings/app.json', 'kv-json', 1893456000000, '{"headers":[["content-type","application/json"]],"stage":"preview"}']);
    database.run('INSERT INTO _mf_entries VALUES (?, ?, NULL, ?)', ['messages/welcome.txt', 'kv-text', '{"headers":[["content-type","text/plain"]]}']);
    database.run('INSERT INTO _mf_entries VALUES (?, ?, NULL, NULL)', ['binary/sample.bin', 'kv-binary']);
  });
}

async function createR2Fixture(root) {
  const bucket = 'preview-assets';
  const html = '<!doctype html><html><body><h1>Wrangler State Preview</h1><p>Gzip content decoded locally.</p></body></html>';
  const blobs = [
    ['r2-image', createPreviewPng(320, 180)],
    ['r2-json', Buffer.from(JSON.stringify({ kind: 'R2 object', tags: ['json', 'preview'], nested: { ready: true } }))],
    ['r2-gzip', gzipSync(html)],
    ['r2-binary', Buffer.from([0x50, 0x52, 0x45, 0x56, 0x49, 0x45, 0x57, 0x00, 0xff])],
    ['r2-part-1', Buffer.from('Multipart preview assembled ')],
    ['r2-part-2', Buffer.from('from two parts.')],
  ];
  for (const [blobId, content] of blobs) await write(path.join(root, 'r2', bucket, 'blobs', blobId), content);
  await createDatabase(path.join(root, 'r2', 'miniflare-R2BucketObject', `${'b'.repeat(64)}.sqlite`), (database) => {
    database.run(`CREATE TABLE _mf_objects (
      key TEXT, blob_id TEXT, version TEXT, size INTEGER, etag TEXT, uploaded INTEGER,
      checksums TEXT, http_metadata TEXT, custom_metadata TEXT
    )`);
    database.run(`CREATE TABLE _mf_multipart_parts (
      upload_id TEXT, part_number INTEGER, blob_id TEXT, size INTEGER, etag TEXT,
      checksum_md5 TEXT, object_key TEXT
    )`);
    insertR2(database, 'images/preview.png', 'r2-image', blobs[0][1].length, 'image/png');
    insertR2(database, 'data/preview.json', 'r2-json', blobs[1][1].length, 'application/json');
    insertR2(database, 'documents/preview.html.gz', 'r2-gzip', blobs[2][1].length, 'text/html; charset=utf-8', 'gzip');
    insertR2(database, 'binary/preview.bin', 'r2-binary', blobs[3][1].length, 'application/octet-stream');
    const multipartSize = blobs[4][1].length + blobs[5][1].length;
    database.run('INSERT INTO _mf_objects VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?)', [
      'multipart/preview.txt', 'preview-version', multipartSize, 'multipart-etag', 1700000005000,
      '{}', '{"contentType":"text/plain"}', '{"fixture":"multipart"}',
    ]);
    database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['preview-upload', 1, 'r2-part-1', blobs[4][1].length, 'part-1', '', 'multipart/preview.txt']);
    database.run('INSERT INTO _mf_multipart_parts VALUES (?, ?, ?, ?, ?, ?, ?)', ['preview-upload', 2, 'r2-part-2', blobs[5][1].length, 'part-2', '', 'multipart/preview.txt']);
  });
}

async function createCacheFixture(root) {
  const content = Buffer.from(JSON.stringify({ cached: true, path: '/api/preview', status: 200 }));
  await write(path.join(root, 'cache', 'default', 'blobs', 'cache-json'), content);
  await createDatabase(path.join(root, 'cache', 'miniflare-CacheObject', `${'c'.repeat(64)}.sqlite`), (database) => {
    database.run('CREATE TABLE _mf_entries (key TEXT, blob_id TEXT, expiration INTEGER, metadata TEXT)');
    database.run('INSERT INTO _mf_entries VALUES (?, ?, ?, ?)', [
      'http://localhost:8787/api/preview', 'cache-json', 1893456000000,
      JSON.stringify({ headers: [['content-type', 'application/json'], ['cache-control', 'max-age=3600']], status: 200 }),
    ]);
  });
}

async function createSecondaryState(root) {
  await write(path.join(root, 'kv', 'secondary-kv', 'blobs', 'secondary-value'), 'Secondary worker state root.');
  await createDatabase(path.join(root, 'kv', 'miniflare-KVNamespaceObject', `${'1'.repeat(64)}.sqlite`), (database) => {
    database.run('CREATE TABLE _mf_entries (key TEXT, blob_id TEXT, expiration INTEGER, metadata TEXT)');
    database.run('INSERT INTO _mf_entries VALUES (?, ?, NULL, ?)', ['secondary/message', 'secondary-value', '{"source":"secondary-worker"}']);
  });
}

function insertR2(database, key, blobId, size, contentType, contentEncoding) {
  database.run('INSERT INTO _mf_objects VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
    key, blobId, 'preview-version', size, `${blobId}-etag`, 1700000000000,
    '{}', JSON.stringify({ contentType, ...(contentEncoding ? { contentEncoding } : {}) }),
    JSON.stringify({ fixture: true }),
  ]);
}

function createPreviewPng(width, height) {
  const rowBytes = width * 4 + 1;
  const pixels = Buffer.alloc(rowBytes * height);
  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * rowBytes;
    pixels[rowOffset] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = rowOffset + 1 + x * 4;
      const accent = (x > 28 && x < width - 28 && y > 28 && y < height - 28) ? 1 : 0;
      pixels[offset] = accent ? 246 : 24 + Math.floor(28 * x / width);
      pixels[offset + 1] = accent ? 133 + Math.floor(60 * y / height) : 30 + Math.floor(35 * y / height);
      pixels[offset + 2] = accent ? 27 : 45 + Math.floor(45 * x / width);
      pixels[offset + 3] = 255;
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(pixels)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length, 0);
  typeBytes.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), data.length + 8);
  return chunk;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function createDatabase(filePath, populate) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const database = new SQL.Database();
  try {
    populate(database);
    await writeFile(filePath, database.export());
  } finally {
    database.close();
  }
}

async function write(filePath, content) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, content);
}
