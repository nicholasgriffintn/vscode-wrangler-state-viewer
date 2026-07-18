import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import initSqlJs from 'sql.js';

import { createEntryPreview } from '../dist/content-preview.js';
import { materializeEntry } from '../dist/entry-stream.js';
import { enrichSnapshotWithMetadata } from '../dist/sqlite-metadata.js';
import { discoverStateRoots, scanStateRoot } from '../dist/state-scanner.js';

const execFileAsync = promisify(execFile);
const projectRoot = path.resolve(import.meta.dirname, '..');
const previewWorkspace = path.join(projectRoot, '.tmp', 'wrangler-preview-workspace');
const primaryRoot = path.join(previewWorkspace, '.wrangler', 'state', 'v3');

const SQL = await initSqlJs({
  locateFile: (file) => path.join(projectRoot, 'node_modules', 'sql.js', 'dist', file),
});

test('debug launch prepares and opens the generated Wrangler preview workspace', async () => {
  const launch = JSON.parse(await readFile(path.join(projectRoot, '.vscode', 'launch.json'), 'utf8'));
  const tasks = JSON.parse(await readFile(path.join(projectRoot, '.vscode', 'tasks.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(path.join(projectRoot, 'package.json'), 'utf8'));

  const configuration = launch.configurations.find(({ name }) => name === 'Launch Wrangler State Preview');
  assert.ok(configuration);
  assert.equal(configuration.type, 'extensionHost');
  assert.equal(configuration.preLaunchTask, 'Prepare Wrangler State Preview');
  assert.equal(configuration.args.includes('${workspaceFolder}/.tmp/wrangler-preview-workspace'), true);

  const prepareTask = tasks.tasks.find(({ label }) => label === 'Prepare Wrangler State Preview');
  assert.deepEqual(prepareTask.dependsOn, ['Vendor SQL.js', 'Compile', 'Create Wrangler Preview Fixture']);
  assert.equal(manifest.scripts['fixture:wrangler'], 'node scripts/create-preview-fixture.mjs');
});

test('generated preview workspace exercises every supported state service and preview type', async () => {
  await execFileAsync(process.execPath, ['scripts/create-preview-fixture.mjs'], { cwd: projectRoot });

  const roots = await discoverStateRoots([previewWorkspace]);
  assert.equal(roots.includes(primaryRoot), true);
  assert.equal(roots.some((root) => root.includes(path.join('apps', 'secondary-worker'))), true);

  const snapshot = await enrichSnapshotWithMetadata(await scanStateRoot(primaryRoot), SQL);
  assert.equal(snapshot.services.kv.entries.filter((entry) => entry.kind === 'object').length, 3);
  assert.equal(snapshot.services.kv.entries.find((entry) => entry.key === 'settings/app.json')?.contentType, 'application/json');
  assert.equal(snapshot.services.r2.entries.filter((entry) => entry.kind === 'object').length, 5);
  assert.equal(snapshot.services.cache.entries.filter((entry) => entry.kind === 'object').length, 1);
  for (const service of ['d1', 'do', 'workflows', 'queues', 'other']) {
    assert.equal(snapshot.services[service].entries.some((entry) => !entry.internal), true, `${service} fixture is missing`);
  }

  const multipart = snapshot.services.r2.entries.find((entry) => entry.key === 'multipart/preview.txt');
  assert.ok(multipart);
  assert.equal(multipart.multipart, true);
  assert.equal(multipart.partPaths.length, 2);
  const multipartPreview = await createEntryPreview(multipart, 1024);
  assert.equal(multipartPreview.kind, 'text');
  assert.equal(multipartPreview.text, 'Multipart preview assembled from two parts.');
  const assembledPath = path.join(projectRoot, '.tmp', 'assembled-preview-test.txt');
  await materializeEntry(multipart, assembledPath);
  assert.equal(await readFile(assembledPath, 'utf8'), 'Multipart preview assembled from two parts.');
  await rm(assembledPath, { force: true });

  const gzip = snapshot.services.r2.entries.find((entry) => entry.key === 'documents/preview.html.gz');
  assert.ok(gzip);
  const gzipPreview = await createEntryPreview(gzip, 1024);
  assert.equal(gzipPreview.kind, 'text');
  assert.equal(gzipPreview.language, 'html');
  assert.match(gzipPreview.text, /Wrangler State Preview/);

  const image = snapshot.services.r2.entries.find((entry) => entry.key === 'images/preview.png');
  assert.equal(image?.previewKind, 'image');
  assert.equal(image?.size > 1000, true);
});
