import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { validateSaveDestination } from '../dist/save-destination.js';

test('rejects overwriting source state and any destination inside a state root', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'wrangler-save-destination-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const stateRoot = path.join(temporary, 'project', '.wrangler', 'state', 'v3');
  const source = path.join(stateRoot, 'r2', 'bucket', 'blobs', 'abc');
  await mkdir(path.dirname(source), { recursive: true });

  assert.match(await validateSaveDestination(source, source, [stateRoot]), /source file/i);
  assert.match(await validateSaveDestination(path.join(stateRoot, 'copy.bin'), source, [stateRoot]), /Wrangler state/i);
  assert.equal(await validateSaveDestination(path.join(temporary, 'export', 'copy.bin'), source, [stateRoot]), undefined);
});

test('rejects a destination whose existing symlinked parent resolves into Wrangler state', async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), 'wrangler-save-symlink-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const stateRoot = path.join(temporary, 'project', '.wrangler', 'state', 'v3');
  const outside = path.join(temporary, 'outside');
  await mkdir(stateRoot, { recursive: true });
  await mkdir(outside, { recursive: true });
  const link = path.join(outside, 'state-link');
  await symlink(stateRoot, link, process.platform === 'win32' ? 'junction' : 'dir');

  const source = path.join(stateRoot, 'r2', 'source.bin');
  const destination = path.join(link, 'copy.bin');
  assert.match(await validateSaveDestination(destination, source, [stateRoot]), /Wrangler state/i);
});
