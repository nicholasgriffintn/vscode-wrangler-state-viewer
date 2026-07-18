import assert from 'node:assert/strict';
import test from 'node:test';

import { createWebviewHtml } from '../dist/webview-html.js';

test('creates a nonce-protected webview document with local scripts and styles', () => {
  const webview = {
    cspSource: 'vscode-webview://test',
    asWebviewUri(uri) {
      return { toString: () => `webview:${uri.path}` };
    },
  };
  const extensionUri = { path: '/extension' };
  const html = createWebviewHtml(webview, extensionUri, 'fixed-nonce');

  assert.match(html, /default-src 'none'/);
  assert.match(html, /script-src 'nonce-fixed-nonce'/);
  assert.match(html, /style-src vscode-webview:\/\/test/);
  assert.match(html, /webview:\/extension\/media\/main\.mjs/);
  assert.match(html, /webview:\/extension\/media\/styles\.css/);
});
