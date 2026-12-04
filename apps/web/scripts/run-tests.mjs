import { spawnSync } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const sourceRoot = join(packageRoot, 'src');

const collectTests = async (directory) => {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collectTests(absolutePath));
    else if (entry.isFile() && entry.name.endsWith('.test.ts')) files.push(absolutePath);
  }
  return files;
};

const tests = (await collectTests(sourceRoot)).sort();
if (tests.length === 0) {
  console.error('[aetherion-test] No *.test.ts files were found under src/.');
  process.exit(1);
}

console.log(`[aetherion-test] Running ${tests.length} test files:`);
for (const file of tests) console.log(`  - ${relative(packageRoot, file)}`);

const result = spawnSync(process.execPath, [
  '--experimental-strip-types',
  '--disable-warning=ExperimentalWarning',
  '--test',
  ...tests,
], { cwd: packageRoot, stdio: 'inherit' });

if (result.error) {
  console.error('[aetherion-test] Unable to start Node test runner:', result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
