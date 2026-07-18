import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const manifest = JSON.parse(await readFile('package.json', 'utf8'));

test('contributes a Wrangler State activity-bar webview and commands', () => {
  assert.equal(manifest.main, './dist/extension.js');
  assert.deepEqual(manifest.contributes.views.wranglerStateViewer, [{
    type: 'webview',
    id: 'wranglerStateViewer.explorer',
    name: 'State Explorer',
    icon: 'media/wrangler-state.svg',
  }]);
  assert.equal(manifest.icon, 'media/icon.png');
  const commands = new Set(manifest.contributes.commands.map(({ command }) => command));
  assert.equal(commands.has('wranglerStateViewer.open'), true);
  assert.equal(commands.has('wranglerStateViewer.refresh'), true);
  assert.equal(commands.has('wranglerStateViewer.chooseFolder'), true);
});

test('does not claim SQLite file ownership and keeps local state read-only', () => {
  assert.equal(manifest.contributes.customEditors, undefined);
  assert.equal(manifest.capabilities.untrustedWorkspaces.supported, true);
  assert.equal(manifest.capabilities.virtualWorkspaces.supported, false);
  assert.equal(manifest.contributes.configuration.properties['wranglerStateViewer.maxPreviewBytes'].default, 1048576);
});
