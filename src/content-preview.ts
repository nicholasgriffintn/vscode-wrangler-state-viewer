import { createReadStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';

import type { StateEntry } from './model';

export type EntryPreview = {
  kind: 'image' | 'json' | 'text' | 'binary' | 'database';
  title: string;
  text?: string;
  imagePath?: string;
  language?: string;
  truncated: boolean;
  loadedBytes: number;
  totalBytes: number;
};

export async function createEntryPreview(entry: StateEntry, maxBytes: number): Promise<EntryPreview> {
  const limit = Math.max(1, Math.floor(maxBytes));
  if (entry.previewKind === 'image') {
    return basePreview(entry, { kind: 'image', imagePath: entry.path, loadedBytes: 0 });
  }
  if (entry.previewKind === 'database') {
    return basePreview(entry, {
      kind: 'database',
      text: 'Open this SQLite file to inspect it with your configured database editor.',
      loadedBytes: 0,
    });
  }

  const decoded = await readDecodedBytes(entry, limit);
  const contentKind = resolveContentKind(entry, decoded.bytes);
  if (contentKind === 'json') {
    const raw = decoded.bytes.toString('utf8');
    let text = raw;
    if (!decoded.truncated) {
      try {
        text = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        // Keep the original text when content-type metadata is wrong or JSON is incomplete.
      }
    }
    return basePreview(entry, {
      kind: 'json',
      text,
      language: 'json',
      loadedBytes: decoded.bytes.length,
      truncated: decoded.truncated,
    });
  }
  if (contentKind === 'text') {
    return basePreview(entry, {
      kind: 'text',
      text: decoded.bytes.toString('utf8'),
      language: languageFromContentType(entry.contentType),
      loadedBytes: decoded.bytes.length,
      truncated: decoded.truncated,
    });
  }
  return basePreview(entry, {
    kind: 'binary',
    text: formatHex(decoded.bytes),
    language: 'hex',
    loadedBytes: decoded.bytes.length,
    truncated: decoded.truncated,
  });
}

async function readDecodedBytes(entry: StateEntry, limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  const paths = entry.partPaths?.length ? entry.partPaths : [entry.path];
  if (entry.contentEncoding?.toLowerCase() === 'gzip') {
    return await readGzipPrefix(paths, limit);
  }
  return await readFilePrefix(paths, limit, entry.size);
}

async function readFilePrefix(paths: string[], limit: number, totalBytes: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  const chunks: Buffer[] = [];
  let collected = 0;
  for (const filePath of paths) {
    if (collected > limit) break;
    const handle = await open(filePath, 'r');
    try {
      const remaining = limit + 1 - collected;
      const buffer = Buffer.alloc(remaining);
      const { bytesRead } = await handle.read(buffer, 0, remaining, 0);
      chunks.push(buffer.subarray(0, bytesRead));
      collected += bytesRead;
    } finally {
      await handle.close();
    }
  }
  const bytes = Buffer.concat(chunks);
  return {
    bytes: bytes.subarray(0, limit),
    truncated: bytes.length > limit || totalBytes > limit,
  };
}

async function readGzipPrefix(paths: string[], limit: number): Promise<{ bytes: Buffer; truncated: boolean }> {
  const stream = Readable.from(readParts(paths)).pipe(createGunzip());
  const chunks: Buffer[] = [];
  let collected = 0;
  for await (const value of stream) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    const remaining = limit + 1 - collected;
    if (remaining <= 0) break;
    const prefix = chunk.subarray(0, remaining);
    chunks.push(prefix);
    collected += prefix.length;
    if (collected > limit) break;
  }
  const bytes = Buffer.concat(chunks);
  return { bytes: bytes.subarray(0, limit), truncated: bytes.length > limit };
}

async function* readParts(paths: string[]): AsyncGenerator<Buffer> {
  for (const filePath of paths) {
    for await (const chunk of createReadStream(filePath)) {
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
  }
}

function resolveContentKind(entry: StateEntry, bytes: Uint8Array): 'json' | 'text' | 'binary' {
  const contentType = entry.contentType?.toLowerCase() ?? '';
  if (contentType.includes('json')) return 'json';
  if (contentType.startsWith('text/') || contentType.includes('xml') || contentType.includes('javascript')) return 'text';
  if (entry.previewKind === 'json') return 'json';
  if (entry.previewKind === 'text' || isProbablyText(bytes)) return 'text';
  return 'binary';
}

function languageFromContentType(contentType: string | undefined): string {
  const normalized = contentType?.toLowerCase() ?? '';
  if (normalized.includes('html')) return 'html';
  if (normalized.includes('css')) return 'css';
  if (normalized.includes('javascript')) return 'javascript';
  if (normalized.includes('xml')) return 'xml';
  if (normalized.includes('markdown')) return 'markdown';
  return 'plaintext';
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

function formatHex(value: Uint8Array): string {
  const lines: string[] = [];
  for (let offset = 0; offset < value.length; offset += 16) {
    const chunk = value.subarray(offset, offset + 16);
    const hexadecimal = [...chunk].map((byte) => byte.toString(16).padStart(2, '0')).join(' ')
      .padEnd(47, ' ');
    const ascii = [...chunk].map((byte) => byte >= 0x20 && byte <= 0x7e ? String.fromCharCode(byte) : '.').join('');
    lines.push(`${offset.toString(16).padStart(8, '0')}  ${hexadecimal}  |${ascii}|`);
  }
  return lines.join('\n');
}

function basePreview(
  entry: StateEntry,
  values: Partial<EntryPreview> & Pick<EntryPreview, 'kind' | 'loadedBytes'>,
): EntryPreview {
  return {
    title: entry.key ?? entry.name,
    truncated: false,
    totalBytes: entry.size,
    ...values,
  };
}
