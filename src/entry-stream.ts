import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import type { StateEntry } from './model';

export function entrySourcePaths(entry: StateEntry): string[] {
  return entry.partPaths?.length ? entry.partPaths : [entry.path];
}

export function createEntryReadStream(entry: StateEntry): Readable {
  return Readable.from(readParts(entrySourcePaths(entry)));
}

export async function materializeEntry(entry: StateEntry, destinationPath: string): Promise<void> {
  await mkdir(path.dirname(destinationPath), { recursive: true });
  await pipeline(createEntryReadStream(entry), createWriteStream(destinationPath));
}

async function* readParts(paths: string[]): AsyncGenerator<Buffer> {
  for (const sourcePath of paths) {
    for await (const chunk of createReadStream(sourcePath)) {
      yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    }
  }
}
