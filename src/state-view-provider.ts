import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';

import { createEntryPreview } from './content-preview';
import { materializeEntry } from './entry-stream';
import type { StateEntry, StateRoot, StateSnapshot } from './model';
import { validateSaveDestination, isPathInside } from './save-destination';
import { resolveSelectedRoots } from './selected-roots';
import { loadSqlJs, enrichSnapshotWithMetadata, type SqlJsStatic } from './sqlite-metadata';
import { discoverStateRoots, scanStateRoot } from './state-scanner';
import { createWebviewHtml } from './webview-html';

export class WranglerStateViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'wranglerStateViewer.explorer';

  private readonly disposables: vscode.Disposable[] = [];
  private readonly manuallyAddedRoots = new Set<string>();
  private view: vscode.WebviewView | undefined;
  private stateRoots: StateRoot[] = [];
  private activeRootPath: string | undefined;
  private currentSnapshot: StateSnapshot | undefined;
  private sqlPromise: Promise<SqlJsStatic> | undefined;
  private refreshGeneration = 0;
  private refreshTimer: NodeJS.Timeout | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  async resolveWebviewView(view: vscode.WebviewView): Promise<void> {
    this.view = view;
    this.updateWebviewOptions();
    view.webview.html = createWebviewHtml(view.webview, this.context.extensionUri);
    this.disposables.push(
      view.webview.onDidReceiveMessage((message: unknown) => void this.handleMessage(message)),
      view.onDidChangeVisibility(() => {
        if (view.visible) void this.refresh();
      }),
    );
    await this.refresh();
  }

  async open(): Promise<void> {
    await vscode.commands.executeCommand('workbench.view.extension.wranglerStateViewer');
    await this.refresh();
  }

  scheduleRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refresh();
    }, 350);
  }

  async refresh(): Promise<void> {
    const generation = ++this.refreshGeneration;
    await this.postMessage({ type: 'loading', loading: true });
    try {
      this.stateRoots = await this.findStateRoots();
      if (!this.activeRootPath || !this.stateRoots.some((root) => root.path === this.activeRootPath)) {
        this.activeRootPath = this.stateRoots[0]?.path;
      }
      if (!this.activeRootPath) {
        this.currentSnapshot = undefined;
        await this.postState(generation);
        return;
      }

      const snapshot = await scanStateRoot(this.activeRootPath);
      try {
        const SQL = await this.getSqlJs();
        await enrichSnapshotWithMetadata(snapshot, SQL);
      } catch (error) {
        snapshot.warnings.push(`SQLite metadata is unavailable: ${getErrorMessage(error)}`);
      }
      if (generation !== this.refreshGeneration) return;
      this.currentSnapshot = snapshot;
      this.updateWebviewOptions();
      await this.postState(generation);
    } catch (error) {
      if (generation !== this.refreshGeneration) return;
      this.currentSnapshot = undefined;
      await this.postMessage({
        type: 'error',
        message: `Could not scan Wrangler state: ${getErrorMessage(error)}`,
      });
    } finally {
      if (generation === this.refreshGeneration) {
        await this.postMessage({ type: 'loading', loading: false });
      }
    }
  }

  async chooseFolder(): Promise<void> {
    const selected = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: 'Open Wrangler state',
      title: 'Choose a project, .wrangler folder, state folder, or version folder',
    });
    const selectedPath = selected?.[0]?.fsPath;
    if (!selectedPath) return;

    const roots = await resolveSelectedRoots(selectedPath);
    if (roots.length === 0) {
      void vscode.window.showWarningMessage(`No Wrangler state versions were found below ${selectedPath}.`);
      return;
    }
    for (const root of roots) this.manuallyAddedRoots.add(root);
    this.activeRootPath = roots[0];
    await this.refresh();
  }

  dispose(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    for (const disposable of this.disposables) disposable.dispose();
  }

  private async handleMessage(rawMessage: unknown): Promise<void> {
    if (!rawMessage || typeof rawMessage !== 'object') return;
    const message = rawMessage as Record<string, unknown>;
    try {
      switch (message.type) {
        case 'ready':
          await this.refresh();
          return;
        case 'refresh':
          await this.refresh();
          return;
        case 'chooseFolder':
          await this.chooseFolder();
          return;
        case 'selectRoot':
          if (typeof message.rootPath === 'string' && this.stateRoots.some((root) => root.path === message.rootPath)) {
            this.activeRootPath = message.rootPath;
            await this.refresh();
          }
          return;
        case 'selectEntry':
          if (typeof message.entryId === 'string' && typeof message.requestId === 'number') {
            await this.previewEntry(message.entryId, message.requestId);
          }
          return;
        case 'openEntry':
          if (typeof message.entryId === 'string') await this.openEntry(message.entryId);
          return;
        case 'revealEntry':
          if (typeof message.entryId === 'string') await this.revealEntry(message.entryId);
          return;
        case 'saveEntry':
          if (typeof message.entryId === 'string') await this.saveEntryCopy(message.entryId);
          return;
      }
    } catch (error) {
      await this.postMessage({
        type: 'previewError',
        requestId: typeof message.requestId === 'number' ? message.requestId : undefined,
        message: getErrorMessage(error),
      });
    }
  }

  private async previewEntry(entryId: string, requestId: number): Promise<void> {
    const generation = this.refreshGeneration;
    const entry = this.findEntry(entryId);
    if (!entry) return;
    const configuredLimit = vscode.workspace.getConfiguration('wranglerStateViewer')
      .get<number>('maxPreviewBytes', 1_048_576);
    const preview = await createEntryPreview(entry, configuredLimit);
    if (generation !== this.refreshGeneration || this.findEntry(entryId) !== entry) return;
    let imagePath = preview.imagePath;
    if (imagePath && entry.multipart) imagePath = await this.materializeEntryForUse(entry);
    const imageUri = imagePath && this.view
      ? this.view.webview.asWebviewUri(vscode.Uri.file(imagePath)).toString()
      : undefined;
    await this.postMessage({
      type: 'preview',
      requestId,
      generation,
      entry,
      preview: { ...preview, imagePath: undefined, imageUri },
    });
  }

  private async openEntry(entryId: string): Promise<void> {
    const entry = this.findEntry(entryId);
    if (!entry) return;
    const entryPath = entry.multipart ? await this.materializeEntryForUse(entry) : entry.path;
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(entryPath));
  }

  private async revealEntry(entryId: string): Promise<void> {
    const entry = this.findEntry(entryId);
    if (!entry) return;
    const entryPath = entry.multipart ? await this.materializeEntryForUse(entry) : entry.path;
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(entryPath));
  }

  private async saveEntryCopy(entryId: string): Promise<void> {
    const entry = this.findEntry(entryId);
    if (!entry) return;
    const suggestedName = sanitizeFileName(path.basename(entry.key ?? entry.name)) || 'wrangler-state-object';
    const workspaceDirectory = vscode.workspace.workspaceFolders?.[0]?.uri;
    let saveDirectory = workspaceDirectory ?? vscode.Uri.file(homedir());
    if (saveDirectory.scheme === 'file' && this.stateRoots.some((root) => isPathInside(saveDirectory.fsPath, root.path))) {
      saveDirectory = vscode.Uri.file(homedir());
    }
    const destination = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.joinPath(saveDirectory, suggestedName),
      saveLabel: 'Save copy',
      title: `Save ${entry.key ?? entry.name}`,
    });
    if (!destination) return;
    if (destination.scheme === 'file') {
      const validationError = await validateSaveDestination(
        destination.fsPath,
        entry.path,
        this.stateRoots.map((root) => root.path),
      );
      if (validationError) {
        void vscode.window.showErrorMessage(validationError);
        return;
      }
      await materializeEntry(entry, destination.fsPath);
    } else {
      if (entry.multipart) throw new Error('Saving multipart objects requires a local file destination.');
      await vscode.workspace.fs.writeFile(destination, await readFile(entry.path));
    }
    void vscode.window.showInformationMessage(`Saved ${entry.key ?? entry.name}.`);
  }

  private async materializeEntryForUse(entry: StateEntry): Promise<string> {
    const extension = path.extname(entry.key ?? entry.name);
    const digest = createHash('sha256')
      .update(`${entry.id}:${entry.modified}:${entry.size}`)
      .digest('hex')
      .slice(0, 16);
    const destinationPath = path.join(this.context.globalStorageUri.fsPath, 'assembled', `${digest}${extension}`);
    await materializeEntry(entry, destinationPath);
    return destinationPath;
  }

  private findEntry(entryId: string): StateEntry | undefined {
    if (!this.currentSnapshot) return undefined;
    for (const service of Object.values(this.currentSnapshot.services)) {
      const entry = service.entries.find((candidate) => candidate.id === entryId);
      if (entry) return entry;
    }
    return undefined;
  }

  private async findStateRoots(): Promise<StateRoot[]> {
    const workspacePaths = (vscode.workspace.workspaceFolders ?? [])
      .filter((folder) => folder.uri.scheme === 'file')
      .map((folder) => folder.uri.fsPath);
    const discovered = await discoverStateRoots(workspacePaths);
    const paths = [...new Set([...discovered, ...this.manuallyAddedRoots])]
      .sort((left, right) => left.localeCompare(right));
    return paths.map((rootPath) => ({
      path: rootPath,
      label: buildRootLabel(rootPath, workspacePaths),
      workspacePath: workspacePaths.find((workspacePath) => isPathInside(rootPath, workspacePath)),
    }));
  }

  private updateWebviewOptions(): void {
    if (!this.view) return;
    const roots = [
      this.context.extensionUri,
      this.context.globalStorageUri,
      ...(vscode.workspace.workspaceFolders ?? []).map((folder) => folder.uri),
      ...this.stateRoots.map((root) => vscode.Uri.file(root.path)),
    ];
    this.view.webview.options = { enableScripts: true, localResourceRoots: roots };
  }

  private async postState(generation: number): Promise<void> {
    if (generation !== this.refreshGeneration) return;
    await this.postMessage({
      type: 'state',
      roots: this.stateRoots,
      activeRootPath: this.activeRootPath,
      snapshot: this.currentSnapshot,
    });
  }

  private async postMessage(message: unknown): Promise<void> {
    await this.view?.webview.postMessage(message);
  }

  private getSqlJs(): Promise<SqlJsStatic> {
    this.sqlPromise ??= loadSqlJs(this.context.extensionUri.fsPath);
    return this.sqlPromise;
  }
}

function buildRootLabel(rootPath: string, workspacePaths: string[]): string {
  const projectPath = path.dirname(path.dirname(path.dirname(rootPath)));
  const workspacePath = workspacePaths.find((candidate) => isPathInside(projectPath, candidate));
  const projectLabel = workspacePath
    ? path.relative(workspacePath, projectPath) || path.basename(projectPath)
    : path.basename(projectPath);
  return `${projectLabel} · ${path.basename(rootPath)}`;
}

function sanitizeFileName(value: string): string {
  return value.replace(/[\/:*?"<>|]/g, '-').trim();
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
