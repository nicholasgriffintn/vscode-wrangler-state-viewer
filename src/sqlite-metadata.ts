import { readFile } from 'node:fs/promises';
import * as path from 'node:path';

import { type StateEntry, type StateSnapshot, serviceOrder } from './model';

const MAX_METADATA_DATABASE_BYTES = 64 * 1024 * 1024;

export type SqlJsStatement = {
  step(): boolean;
  getAsObject(): Record<string, unknown>;
  free(): void;
};

export type SqlJsDatabase = {
  prepare(sql: string): SqlJsStatement;
  close(): void;
};

export type SqlJsStatic = {
  Database: new (data?: Uint8Array) => SqlJsDatabase;
};

type MetadataRecord = {
  service: 'kv' | 'cache' | 'r2';
  key: string;
  blobId?: string;
  partBlobIds?: string[];
  size?: number;
  expiration?: number;
  uploaded?: number;
  etag?: string;
  contentType?: string;
  contentEncoding?: string;
  metadata?: Record<string, unknown>;
};

export async function enrichSnapshotWithMetadata(
  snapshot: StateSnapshot,
  SQL: SqlJsStatic,
): Promise<StateSnapshot> {
  const blobEntries = new Map<string, StateEntry>();
  for (const service of ['kv', 'cache', 'r2'] as const) {
    for (const entry of snapshot.services[service].entries) {
      if (entry.kind === 'blob' && entry.blobId) blobEntries.set(`${service}:${entry.blobId}`, entry);
    }
  }

  for (const service of ['kv', 'cache', 'r2'] as const) {
    const serviceSnapshot = snapshot.services[service];
    for (const databaseEntry of serviceSnapshot.entries.filter((entry) => entry.kind === 'database')) {
      if (path.basename(databaseEntry.path) === 'metadata.sqlite') {
        databaseEntry.internal = true;
        continue;
      }
      if (databaseEntry.hasWal) {
        snapshot.warnings.push(`${databaseEntry.relativePath} has a non-empty WAL sidecar; recently written metadata may not be visible until Wrangler checkpoints it.`);
      }
      if (databaseEntry.size > MAX_METADATA_DATABASE_BYTES) {
        snapshot.warnings.push(`Skipped ${databaseEntry.relativePath}: metadata database exceeds the 64 MB safety limit.`);
        continue;
      }
      try {
        const databaseBytes = await readFile(databaseEntry.path);
        const database = new SQL.Database(databaseBytes);
        try {
          const records = readMetadataRecords(database, service);
          databaseEntry.internal = true;
          for (const record of records) {
            if (record.blobId) {
              const blob = blobEntries.get(`${service}:${record.blobId}`);
              if (!blob) continue;
              applyMetadataRecord(blob, record);
              databaseEntry.resource = blob.resource;
              continue;
            }
            if (service !== 'r2' || !record.partBlobIds?.length) continue;
            const partEntries = record.partBlobIds
              .map((blobId) => blobEntries.get(`r2:${blobId}`))
              .filter((entry): entry is StateEntry => Boolean(entry));
            const missingPartCount = record.partBlobIds.length - partEntries.length;
            if (missingPartCount > 0) {
              snapshot.warnings.push(`Multipart object ${record.key} is missing ${missingPartCount} part file(s) and cannot be previewed, opened, or saved.`);
              continue;
            }
            for (const partEntry of partEntries) partEntry.internal = true;
            const firstPart = partEntries[0];
            const multipartEntry: StateEntry = {
              ...firstPart,
              id: `logical:${databaseEntry.id}:${record.key}`,
              kind: 'object',
              name: record.key,
              key: record.key,
              size: record.size ?? partEntries.reduce((sum, entry) => sum + entry.size, 0),
              modified: Math.max(...partEntries.map((entry) => entry.modified)),
              multipart: true,
              partPaths: partEntries.map((entry) => entry.path),
              blobId: undefined,
              internal: false,
            };
            applyMetadataRecord(multipartEntry, record);
            serviceSnapshot.entries.push(multipartEntry);
            databaseEntry.resource = multipartEntry.resource;
          }
        } finally {
          database.close();
        }
      } catch (error) {
        snapshot.warnings.push(`Could not read ${databaseEntry.relativePath}: ${getErrorMessage(error)}`);
      }
    }
  }

  recomputeSnapshotTotals(snapshot);
  return snapshot;
}

export async function loadSqlJs(extensionPath: string): Promise<SqlJsStatic> {
  const sqlJsPath = path.join(extensionPath, 'media', 'vendor', 'sqljs', 'sql-wasm.js');
  const wasmDirectory = path.dirname(sqlJsPath);
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const initialize = require(sqlJsPath) as (options: {
    locateFile: (file: string) => string;
  }) => Promise<SqlJsStatic>;
  return await initialize({ locateFile: (file) => path.join(wasmDirectory, file) });
}

function readMetadataRecords(database: SqlJsDatabase, service: 'kv' | 'cache' | 'r2'): MetadataRecord[] {
  if (service === 'r2') {
    const partBlobIds = new Map<string, string[]>();
    tryForEachRow(database, `
      SELECT object_key, blob_id, part_number
      FROM _mf_multipart_parts
      ORDER BY object_key, part_number
    `, (row) => {
      const objectKey = String(row.object_key ?? '');
      const blobId = optionalString(row.blob_id);
      if (!objectKey || !blobId) return;
      const parts = partBlobIds.get(objectKey) ?? [];
      parts.push(blobId);
      partBlobIds.set(objectKey, parts);
    });
    return mapRows(database, `
      SELECT key, blob_id, size, uploaded, etag, http_metadata, custom_metadata
      FROM _mf_objects
      ORDER BY key
    `, (row) => {
      const key = String(row.key ?? '');
      const httpMetadata = parseJsonObject(row.http_metadata);
      return {
        service,
        key,
        blobId: optionalString(row.blob_id),
        partBlobIds: partBlobIds.get(key),
        size: optionalNumber(row.size),
        uploaded: optionalNumber(row.uploaded),
        etag: optionalString(row.etag),
        contentType: optionalString(httpMetadata.contentType),
        contentEncoding: optionalString(httpMetadata.contentEncoding),
        metadata: parseJsonObject(row.custom_metadata),
      };
    });
  }

  return mapRows(database, `
    SELECT key, blob_id, expiration, metadata
    FROM _mf_entries
    ORDER BY key
  `, (row) => {
    const metadata = parseJsonObject(row.metadata);
    return {
      service,
      key: String(row.key ?? ''),
      blobId: optionalString(row.blob_id),
      expiration: optionalNumber(row.expiration),
      contentType: findHeader(metadata, 'content-type'),
      contentEncoding: findHeader(metadata, 'content-encoding'),
      metadata,
    };
  });
}

function mapRows<T>(
  database: SqlJsDatabase,
  sql: string,
  map: (row: Record<string, unknown>) => T,
): T[] {
  const rows: T[] = [];
  forEachRow(database, sql, (row) => rows.push(map(row)));
  return rows;
}

function forEachRow(
  database: SqlJsDatabase,
  sql: string,
  visit: (row: Record<string, unknown>) => void,
): void {
  const statement = database.prepare(sql);
  try {
    while (statement.step()) visit(statement.getAsObject());
  } finally {
    statement.free();
  }
}

function tryForEachRow(
  database: SqlJsDatabase,
  sql: string,
  visit: (row: Record<string, unknown>) => void,
): void {
  try {
    forEachRow(database, sql, visit);
  } catch {
    // Older Miniflare metadata databases do not have multipart tables.
  }
}

function applyMetadataRecord(entry: StateEntry, record: MetadataRecord): void {
  entry.kind = 'object';
  entry.name = record.key;
  entry.key = record.key;
  entry.contentType = record.contentType;
  entry.contentEncoding = record.contentEncoding;
  entry.expiration = record.expiration;
  entry.uploaded = record.uploaded;
  entry.etag = record.etag;
  entry.metadata = record.metadata;
  entry.previewKind = previewKindFromContentType(record.contentType, entry.previewKind);
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || value.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

function findHeader(metadata: Record<string, unknown>, headerName: string): string | undefined {
  if (!Array.isArray(metadata.headers)) return undefined;
  for (const pair of metadata.headers) {
    if (!Array.isArray(pair) || pair.length < 2) continue;
    if (String(pair[0]).toLowerCase() === headerName) return String(pair[1]);
  }
  return undefined;
}

function previewKindFromContentType(
  contentType: string | undefined,
  fallback: StateEntry['previewKind'],
): StateEntry['previewKind'] {
  const normalized = contentType?.toLowerCase() ?? '';
  if (normalized.startsWith('image/')) return 'image';
  if (normalized.includes('json')) return 'json';
  if (normalized.startsWith('text/') || normalized.includes('xml') || normalized.includes('javascript')) return 'text';
  if (normalized.includes('gzip') || normalized.includes('zip')) return 'archive';
  return fallback;
}

function recomputeSnapshotTotals(snapshot: StateSnapshot): void {
  let totalEntries = 0;
  let totalBytes = 0;
  for (const serviceId of serviceOrder) {
    const service = snapshot.services[serviceId];
    service.entries.sort((left, right) => left.resource.localeCompare(right.resource) ||
      (left.key ?? left.name).localeCompare(right.key ?? right.name));
    const visibleEntries = service.entries.filter((entry) => !entry.internal);
    service.resources = [...new Set(visibleEntries.map((entry) => entry.resource))]
      .sort((left, right) => left.localeCompare(right));
    service.totalBytes = visibleEntries.reduce((sum, entry) => sum + entry.size, 0);
    totalEntries += visibleEntries.length;
    totalBytes += service.totalBytes;
  }
  snapshot.totalEntries = totalEntries;
  snapshot.totalBytes = totalBytes;
}

function optionalString(value: unknown): string | undefined {
  return value === null || value === undefined || value === '' ? undefined : String(value);
}

function optionalNumber(value: unknown): number | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? number : undefined;
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
