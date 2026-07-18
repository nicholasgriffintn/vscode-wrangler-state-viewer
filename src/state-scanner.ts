import type { Dirent } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import * as path from 'node:path';

import {
  type ServiceId,
  type ServiceSnapshot,
  type StateEntry,
  type StateSnapshot,
  serviceOrder,
} from './model';

const MAX_CONCURRENT_FILE_OPERATIONS = 32;

const ignoredDirectoryNames = new Set([
  '.git', '.hg', '.svn', '.turbo', '.next', '.cache', 'coverage', 'dist', 'build', 'node_modules',
]);

const serviceLabels: Record<ServiceId, string> = {
  kv: 'KV',
  r2: 'R2',
  d1: 'D1',
  do: 'Durable Objects',
  cache: 'Cache',
  workflows: 'Workflows',
  queues: 'Queues',
  other: 'Other',
};

export async function discoverStateRoots(workspaceRoots: string[]): Promise<string[]> {
  const found = new Set<string>();
  const limiter = new AsyncLimiter(MAX_CONCURRENT_FILE_OPERATIONS);
  for (const workspaceRoot of workspaceRoots) {
    await walkForStateRoots(path.resolve(workspaceRoot), found, limiter);
  }
  return [...found].sort((left, right) => left.localeCompare(right));
}

async function walkForStateRoots(directory: string, found: Set<string>, limiter: AsyncLimiter): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await limiter.run(async () => await readdir(directory, { withFileTypes: true }));
  } catch {
    return;
  }

  if (path.basename(directory) === '.wrangler') {
    const stateDirectory = path.join(directory, 'state');
    let versions: Dirent[];
    try {
      versions = await limiter.run(async () => await readdir(stateDirectory, { withFileTypes: true }));
    } catch {
      return;
    }
    for (const version of versions) {
      if (version.isDirectory() && /^v\d+$/i.test(version.name)) {
        found.add(path.join(stateDirectory, version.name));
      }
    }
    return;
  }

  await Promise.all(entries
    .filter((entry) => entry.isDirectory() && !ignoredDirectoryNames.has(entry.name))
    .map((entry) => walkForStateRoots(path.join(directory, entry.name), found, limiter)));
}

export async function scanStateRoot(rootPath: string): Promise<StateSnapshot> {
  const resolvedRoot = path.resolve(rootPath);
  const services = createEmptyServices();
  const warnings: string[] = [];
  const limiter = new AsyncLimiter(MAX_CONCURRENT_FILE_OPERATIONS);
  const files = await listFiles(resolvedRoot, limiter, warnings);
  const fileSizes = new Map(files.map((file) => [file.path, file.size]));

  for (const file of files) {
    if (file.path.endsWith('-wal') || file.path.endsWith('-shm')) continue;
    const relativePath = path.relative(resolvedRoot, file.path);
    const segments = relativePath.split(path.sep);
    const service = normalizeService(segments[0]);
    const kind = getEntryKind(segments, file.path);
    const resource = getResourceName({ segments, service, kind, filePath: file.path });
    const previewKind = kind === 'database' ? 'database' : detectPreviewKind(file.head);
    const entry: StateEntry = {
      id: relativePath.split(path.sep).join('/'),
      service,
      resource,
      kind,
      name: path.basename(file.path),
      path: file.path,
      relativePath: relativePath.split(path.sep).join('/'),
      size: file.size,
      modified: file.modified,
      blobId: kind === 'blob' ? path.basename(file.path) : undefined,
      previewKind,
      hasWal: kind === 'database' ? (fileSizes.get(`${file.path}-wal`) ?? 0) > 0 : undefined,
      internal: path.basename(file.path) === 'metadata.sqlite',
    };
    services[service].entries.push(entry);
  }

  let totalEntries = 0;
  let totalBytes = 0;
  for (const service of serviceOrder) {
    const snapshot = services[service];
    snapshot.entries.sort(compareEntries);
    const visibleEntries = snapshot.entries.filter((entry) => !entry.internal);
    snapshot.resources = [...new Set(visibleEntries.map((entry) => entry.resource))]
      .sort((left, right) => left.localeCompare(right));
    snapshot.totalBytes = visibleEntries.reduce((sum, entry) => sum + entry.size, 0);
    totalEntries += visibleEntries.length;
    totalBytes += snapshot.totalBytes;
  }

  return {
    rootPath: resolvedRoot,
    statePath: path.dirname(resolvedRoot),
    version: path.basename(resolvedRoot),
    scannedAt: Date.now(),
    services,
    totalEntries,
    totalBytes,
    warnings,
  };
}

type ScannedFile = { path: string; size: number; modified: number; head: Uint8Array };

async function listFiles(directory: string, limiter: AsyncLimiter, warnings: string[]): Promise<ScannedFile[]> {
  let entries: Dirent[];
  try {
    entries = await limiter.run(async () => await readdir(directory, { withFileTypes: true }));
  } catch (error) {
    warnings.push(`Could not read ${directory}: ${getErrorMessage(error)}`);
    return [];
  }
  const nested = await Promise.all(entries.map(async (entry): Promise<ScannedFile[]> => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return await listFiles(entryPath, limiter, warnings);
    if (!entry.isFile()) return [];
    try {
      return await limiter.run(async () => {
        const info = await stat(entryPath);
        const handle = await open(entryPath, 'r');
        try {
          const head = Buffer.alloc(Math.min(32, info.size));
          if (head.length > 0) await handle.read(head, 0, head.length, 0);
          return [{ path: entryPath, size: info.size, modified: info.mtimeMs, head }];
        } finally {
          await handle.close();
        }
      });
    } catch (error) {
      warnings.push(`Could not inspect ${entryPath}: ${getErrorMessage(error)}`);
      return [];
    }
  }));
  return nested.flat();
}

function createEmptyServices(): Record<ServiceId, ServiceSnapshot> {
  const services = {} as Record<ServiceId, ServiceSnapshot>;
  for (const id of serviceOrder) {
    services[id] = {
      id,
      label: serviceLabels[id],
      entries: [],
      resources: [],
      totalBytes: 0,
    };
  }
  return services;
}

function normalizeService(segment: string | undefined): ServiceId {
  const value = segment?.toLowerCase();
  if (value === 'kv' || value === 'r2' || value === 'd1' || value === 'do' || value === 'cache' || value === 'workflows' || value === 'queues') {
    return value;
  }
  return 'other';
}

function getEntryKind(segments: string[], filePath: string): StateEntry['kind'] {
  if (segments.at(-2) === 'blobs') return 'blob';
  if (/\.(?:sqlite|sqlite3|db)$/i.test(filePath)) return 'database';
  return 'file';
}

function getResourceName({
  segments,
  service,
  kind,
  filePath,
}: {
  segments: string[];
  service: ServiceId;
  kind: StateEntry['kind'];
  filePath: string;
}): string {
  if (kind === 'blob' && segments.length >= 3) return segments.at(-3) ?? serviceLabels[service];
  if ((service === 'do' || service === 'workflows') && segments[1]) return segments[1];
  if (kind === 'database' && !/^miniflare-/i.test(segments[1] ?? '')) return segments[1] ?? path.basename(filePath);
  if (kind === 'database') return path.basename(filePath).replace(/\.(?:sqlite|sqlite3|db)$/i, '');
  return segments[1] ?? serviceLabels[service];
}

function detectPreviewKind(head: Uint8Array): StateEntry['previewKind'] {
  if (matches(head, [0x89, 0x50, 0x4e, 0x47]) || matches(head, [0xff, 0xd8, 0xff]) ||
      asciiStartsWith(head, 'GIF87a') || asciiStartsWith(head, 'GIF89a') ||
      asciiStartsWith(head, 'RIFF') && asciiAt(head, 8, 'WEBP')) return 'image';
  if (matches(head, [0x1f, 0x8b]) || matches(head, [0x50, 0x4b, 0x03, 0x04])) return 'archive';
  const text = Buffer.from(head).toString('utf8').trimStart();
  if (text.startsWith('{') || text.startsWith('[')) return 'json';
  if (isProbablyText(head)) return 'text';
  return 'binary';
}

function matches(value: Uint8Array, prefix: number[]): boolean {
  return prefix.every((byte, index) => value[index] === byte);
}

function asciiStartsWith(value: Uint8Array, prefix: string): boolean {
  return asciiAt(value, 0, prefix);
}

function asciiAt(value: Uint8Array, offset: number, expected: string): boolean {
  return Buffer.from(value.subarray(offset, offset + expected.length)).toString('ascii') === expected;
}

function isProbablyText(value: Uint8Array): boolean {
  if (value.length === 0) return true;
  let suspicious = 0;
  for (const byte of value) {
    if (byte === 0) return false;
    if (byte < 0x09 || byte > 0x0d && byte < 0x20) suspicious += 1;
  }
  return suspicious / value.length < 0.1;
}

function compareEntries(left: StateEntry, right: StateEntry): number {
  return left.resource.localeCompare(right.resource) ||
    (left.key ?? left.name).localeCompare(right.key ?? right.name);
}

class AsyncLimiter {
  private active = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async run<T>(operation: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await operation();
    } finally {
      this.release();
    }
  }

  private async acquire(): Promise<void> {
    if (this.active < this.limit) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiting.push(() => {
        this.active += 1;
        resolve();
      });
    });
  }

  private release(): void {
    this.active -= 1;
    this.waiting.shift()?.();
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
