import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { resolveSelectedRoots } from '../dist/selected-roots.js';

test('accepts project, state, and version folders selected by the user', async (t) => {
  const project = await mkdtemp(path.join(os.tmpdir(), 'wrangler-selected-root-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const state = path.join(project, '.wrangler', 'state');
  const v3 = path.join(state, 'v3');
  const v4 = path.join(state, 'v4');
  await mkdir(v3, { recursive: true });
  await mkdir(v4, { recursive: true });

  assert.deepEqual(await resolveSelectedRoots(project), [v3, v4]);
  assert.deepEqual(await resolveSelectedRoots(state), [v3, v4]);
  assert.deepEqual(await resolveSelectedRoots(v3), [v3]);
});
