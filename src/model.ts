export const serviceOrder = ['kv', 'r2', 'd1', 'do', 'cache', 'workflows', 'queues', 'other'] as const;

export type ServiceId = typeof serviceOrder[number];
export type EntryKind = 'blob' | 'database' | 'file' | 'object';
export type PreviewKind = 'image' | 'json' | 'text' | 'archive' | 'binary' | 'database';

export type StateEntry = {
  id: string;
  service: ServiceId;
  resource: string;
  kind: EntryKind;
  name: string;
  key?: string;
  path: string;
  relativePath: string;
  size: number;
  modified: number;
  blobId?: string;
  multipart?: boolean;
  partPaths?: string[];
  contentType?: string;
  contentEncoding?: string;
  previewKind: PreviewKind;
  metadata?: Record<string, unknown>;
  expiration?: number;
  uploaded?: number;
  etag?: string;
  hasWal?: boolean;
  internal?: boolean;
};

export type ServiceSnapshot = {
  id: ServiceId;
  label: string;
  entries: StateEntry[];
  resources: string[];
  totalBytes: number;
};

export type StateSnapshot = {
  rootPath: string;
  statePath: string;
  version: string;
  scannedAt: number;
  services: Record<ServiceId, ServiceSnapshot>;
  totalEntries: number;
  totalBytes: number;
  warnings: string[];
};

export type StateRoot = {
  path: string;
  label: string;
  workspacePath?: string;
};
