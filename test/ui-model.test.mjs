import assert from 'node:assert/strict';
import test from 'node:test';

import { formatBytes, getServiceCards, getVisibleEntries, isCurrentPreview, normalizeFilters } from '../media/ui-model.mjs';

const entries = [
  { id: '1', service: 'r2', resource: 'assets', key: 'images/logo.png', name: 'images/logo.png', size: 1024, internal: false },
  { id: '2', service: 'r2', resource: 'archive', key: 'reports/2026.json', name: 'reports/2026.json', size: 2048, internal: false },
  { id: '3', service: 'r2', resource: 'internal', name: 'metadata.sqlite', size: 4096, internal: true },
];

const snapshot = {
  services: {
    r2: { id: 'r2', label: 'R2', entries, totalBytes: 3072, resources: ['archive', 'assets'] },
    kv: { id: 'kv', label: 'KV', entries: [], totalBytes: 0, resources: [] },
  },
};

test('filters entries by service, resource, and case-insensitive key search', () => {
  assert.deepEqual(
    getVisibleEntries(snapshot, { service: 'r2', resource: 'assets', query: 'LOGO' }).map((entry) => entry.id),
    ['1'],
  );
  assert.deepEqual(getVisibleEntries(snapshot, { service: 'r2', resource: 'all', query: '' }).map((entry) => entry.id), ['1', '2']);
});

test('builds dashboard cards only for populated services', () => {
  assert.deepEqual(getServiceCards(snapshot), [
    { id: 'r2', label: 'R2', entryCount: 2, resourceCount: 2, totalBytes: 3072 },
  ]);
});

test('formats byte sizes for compact viewer labels', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1 KB');
  assert.equal(formatBytes(1536), '1.5 KB');
});

test('accepts only the current selected-entry preview response', () => {
  assert.equal(isCurrentPreview({ requestId: 3, entry: { id: '2' } }, '2', 3), true);
  assert.equal(isCurrentPreview({ requestId: 2, entry: { id: '2' } }, '2', 3), false);
  assert.equal(isCurrentPreview({ requestId: 3, entry: { id: '1' } }, '2', 3), false);
});

test('normalizes service and resource filters after switching state roots', () => {
  assert.deepEqual(normalizeFilters(snapshot, { service: 'kv', resource: 'missing', query: 'keep' }), {
    service: 'all',
    resource: 'all',
    query: 'keep',
  });
  assert.deepEqual(normalizeFilters(snapshot, { service: 'r2', resource: 'assets', query: '' }), {
    service: 'r2',
    resource: 'assets',
    query: '',
  });
});
