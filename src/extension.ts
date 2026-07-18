import * as vscode from 'vscode';

import { WranglerStateViewProvider } from './state-view-provider';

export function activate(context: vscode.ExtensionContext): WranglerStateViewProvider {
  const provider = new WranglerStateViewProvider(context);
  const watcher = vscode.workspace.createFileSystemWatcher('**/.wrangler/state/**');

  context.subscriptions.push(
    provider,
    watcher,
    vscode.window.registerWebviewViewProvider(WranglerStateViewProvider.viewId, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand('wranglerStateViewer.open', () => provider.open()),
    vscode.commands.registerCommand('wranglerStateViewer.refresh', () => provider.refresh()),
    vscode.commands.registerCommand('wranglerStateViewer.chooseFolder', () => provider.chooseFolder()),
    watcher.onDidCreate(() => provider.scheduleRefresh()),
    watcher.onDidChange(() => provider.scheduleRefresh()),
    watcher.onDidDelete(() => provider.scheduleRefresh()),
  );

  return provider;
}

export function deactivate(): void {}
