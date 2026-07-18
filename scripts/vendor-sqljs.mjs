import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const checkOnly = process.argv.includes('--check');
const sourceDirectory = path.resolve('node_modules/sql.js');
const targetDirectory = path.resolve('media/vendor/sqljs');
const files = [
  ['dist/sql-wasm.js', 'sql-wasm.js'],
  ['dist/sql-wasm.wasm', 'sql-wasm.wasm'],
  ['LICENSE', 'LICENSE.sql.js'],
];

if (!checkOnly) await mkdir(targetDirectory, { recursive: true });
for (const [sourceName, targetName] of files) {
  const source = path.join(sourceDirectory, sourceName);
  const target = path.join(targetDirectory, targetName);
  if (checkOnly) {
    let sourceBytes;
    let targetBytes;
    try {
      [sourceBytes, targetBytes] = await Promise.all([readFile(source), readFile(target)]);
    } catch {
      throw new Error(`Missing vendored SQL.js file: ${path.relative(process.cwd(), target)}`);
    }
    if (digest(sourceBytes) !== digest(targetBytes)) {
      throw new Error(`Vendored SQL.js file is stale: ${path.relative(process.cwd(), target)}`);
    }
  } else {
    await copyFile(source, target);
  }
}
console.log(checkOnly ? 'Verified vendored SQL.js runtime.' : 'Vendored SQL.js runtime.');

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}
