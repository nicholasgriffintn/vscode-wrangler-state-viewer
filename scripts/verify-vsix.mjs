import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_VSIX_BYTES = 10 * 1024 * 1024;
const requiredFiles = [
  'package.json',
  'README.md',
  'CHANGELOG.md',
  'LICENSE.txt',
  'dist/extension.js',
  'media/main.mjs',
  'media/ui-model.mjs',
  'media/styles.css',
  'media/wrangler-state.svg',
  'media/icon.png',
  'media/vendor/sqljs/sql-wasm.js',
  'media/vendor/sqljs/sql-wasm.wasm',
  'media/vendor/sqljs/LICENSE.sql.js',
];

export function validateVsixContents({
  entries,
  manifest,
  expectedManifest,
  sizeBytes,
  expectedRuntimeHashes = {},
  packagedRuntimeHashes = {},
  expectedManifestHash,
  packagedManifestHash,
}) {
  const failures = [];
  const packagedFiles = new Set(entries.map((entry) => entry.toLowerCase()));
  for (const required of requiredFiles) {
    if (!packagedFiles.has(`extension/${required}`.toLowerCase())) failures.push(`Missing extension/${required}`);
  }
  if (!manifest.description?.trim()) failures.push('Packaged manifest description is empty');
  if (manifest.version !== expectedManifest.version) failures.push(`Packaged version ${manifest.version} does not match ${expectedManifest.version}`);
  if (manifest.main !== expectedManifest.main) failures.push(`Packaged entrypoint ${manifest.main} does not match ${expectedManifest.main}`);
  if (expectedManifestHash && packagedManifestHash !== expectedManifestHash) failures.push('Stale packaged manifest: package.json');
  if (sizeBytes > MAX_VSIX_BYTES) failures.push(`VSIX is ${(sizeBytes / 1024 / 1024).toFixed(1)} MB; limit is 10 MB`);
  for (const entry of entries) {
    if (/^extension\/(?:src|test|scripts|\.hermes|\.claude)\//.test(entry)) failures.push(`Development file packaged: ${entry}`);
  }
  for (const [runtimePath, expectedHash] of Object.entries(expectedRuntimeHashes)) {
    const packagedHash = packagedRuntimeHashes[runtimePath];
    if (!packagedHash) failures.push(`Missing packaged runtime hash: ${runtimePath}`);
    else if (packagedHash !== expectedHash) failures.push(`Stale packaged runtime file: ${runtimePath}`);
  }
  return failures;
}

export async function verifyVsix(vsixPath) {
  const archive = path.resolve(vsixPath);
  const entries = runUnzip(['-Z1', archive]).toString('utf8').trim().split('\n').map((entry) => entry.trim()).filter(Boolean);
  const manifest = JSON.parse(runUnzip(['-p', archive, 'extension/package.json']).toString('utf8'));
  const expectedManifest = JSON.parse(await readFile('package.json', 'utf8'));
  const packagedManifestHash = digest(Buffer.from(stableStringify(manifest)));
  const expectedManifestHash = digest(Buffer.from(stableStringify(expectedManifest)));
  const runtimePaths = await collectRuntimePaths(['dist', 'media']);
  const expectedRuntimeHashes = {};
  const packagedRuntimeHashes = {};
  for (const runtimePath of runtimePaths) {
    expectedRuntimeHashes[runtimePath] = digest(await readFile(runtimePath));
    packagedRuntimeHashes[runtimePath] = digest(runUnzip(['-p', archive, `extension/${runtimePath}`]));
  }
  const info = await stat(archive);
  const failures = validateVsixContents({
    entries,
    manifest,
    expectedManifest,
    sizeBytes: info.size,
    expectedRuntimeHashes,
    packagedRuntimeHashes,
    expectedManifestHash,
    packagedManifestHash,
  });
  if (failures.length > 0) throw new Error(`VSIX verification failed:\n- ${failures.join('\n- ')}`);
  console.log(`Verified ${path.relative(process.cwd(), archive)} (${(info.size / 1024 / 1024).toFixed(1)} MB, ${entries.length} entries, ${runtimePaths.length} runtime hashes).`);
}

async function collectRuntimePaths(directories) {
  const files = [];
  for (const directory of directories) await walk(directory, files);
  return files.sort((left, right) => left.localeCompare(right));
}

async function walk(directory, files) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(entryPath, files);
    else if (entry.isFile()) files.push(entryPath.split(path.sep).join('/'));
  }
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

function runUnzip(args) {
  const result = spawnSync('unzip', args, { encoding: null, maxBuffer: 20 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr?.toString('utf8') || `unzip exited with ${result.status}`);
  return result.stdout;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const vsixPath = process.argv[2];
  if (!vsixPath) throw new Error('Usage: node scripts/verify-vsix.mjs <path-to-vsix>');
  await verifyVsix(vsixPath);
}
