import { realpath } from 'node:fs/promises';
import * as path from 'node:path';

export async function validateSaveDestination(
  destinationPath: string,
  sourcePath: string,
  stateRoots: string[],
): Promise<string | undefined> {
  try {
    const destination = await canonicalizePotentialPath(destinationPath);
    const source = await canonicalizePotentialPath(sourcePath);
    const canonicalRoots = await Promise.all(stateRoots.map(async (root) => await canonicalizePotentialPath(root)));
    if (samePath(destination, source)) return 'Choose a destination other than the source file.';
    if (canonicalRoots.some((root) => isPathInside(destination, root))) {
      return 'Choose a destination outside Wrangler state. Save copy never writes into an active state root.';
    }
    return undefined;
  } catch (error) {
    return `Could not verify that the destination is outside Wrangler state: ${getErrorMessage(error)}`;
  }
}

export function isPathInside(candidate: string, parent: string): boolean {
  const relative = path.relative(normalizeForComparison(parent), normalizeForComparison(candidate));
  return relative === '' || !relative.startsWith('..') && !path.isAbsolute(relative);
}

async function canonicalizePotentialPath(value: string): Promise<string> {
  const resolved = path.resolve(value);
  const missingSegments: string[] = [];
  let current = resolved;
  while (true) {
    try {
      const canonical = await realpath(current);
      return path.join(canonical, ...missingSegments);
    } catch (error) {
      if (!isMissingPathError(error)) throw error;
      const parent = path.dirname(current);
      if (parent === current) return resolved;
      missingSegments.unshift(path.basename(current));
      current = parent;
    }
  }
}

function samePath(left: string, right: string): boolean {
  return normalizeForComparison(left) === normalizeForComparison(right);
}

function normalizeForComparison(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === 'win32' || process.platform === 'darwin'
    ? resolved.toLocaleLowerCase()
    : resolved;
}

function isMissingPathError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
