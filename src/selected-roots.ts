import { readdir } from 'node:fs/promises';
import * as path from 'node:path';

import { discoverStateRoots } from './state-scanner';

export async function resolveSelectedRoots(selectedPath: string): Promise<string[]> {
  const resolved = path.resolve(selectedPath);
  if (/^v\d+$/i.test(path.basename(resolved)) && path.basename(path.dirname(resolved)) === 'state') {
    return [resolved];
  }
  if (path.basename(resolved) === 'state' && path.basename(path.dirname(resolved)) === '.wrangler') {
    let entries;
    try {
      entries = await readdir(resolved, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isDirectory() && /^v\d+$/i.test(entry.name))
      .map((entry) => path.join(resolved, entry.name))
      .sort((left, right) => left.localeCompare(right));
  }
  return await discoverStateRoots([resolved]);
}
