import { randomBytes } from 'node:crypto';
import type * as vscode from 'vscode';

export function createWebviewHtml(
  webview: Pick<vscode.Webview, 'cspSource' | 'asWebviewUri'>,
  extensionUri: vscode.Uri,
  suppliedNonce?: string,
): string {
  const nonce = suppliedNonce ?? randomBytes(16).toString('base64url');
  const styleUri = webview.asWebviewUri(joinUriPath(extensionUri, 'media/styles.css')).toString();
  const scriptUri = webview.asWebviewUri(joinUriPath(extensionUri, 'media/main.mjs')).toString();
  const source = escapeAttribute(webview.cspSource);
  const escapedNonce = escapeAttribute(nonce);

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${source} data:; style-src ${source}; script-src 'nonce-${escapedNonce}'; font-src ${source};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link rel="stylesheet" href="${escapeAttribute(styleUri)}">
  <title>Wrangler State Viewer</title>
</head>
<body>
  <main id="app" aria-live="polite"></main>
  <script nonce="${escapedNonce}" type="module" src="${escapeAttribute(scriptUri)}"></script>
</body>
</html>`;
}

function joinUriPath(base: vscode.Uri, relativePath: string): vscode.Uri {
  const joined = `${base.path.replace(/\/$/, '')}/${relativePath}`;
  if (typeof base.with === 'function') return base.with({ path: joined });
  return { ...base, path: joined } as vscode.Uri;
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
