/**
 * Fail when an extension's copy of a shared file differs from shared/, or when the bundled conversion code
 * no longer matches the extensions' sources (missing sibling repos are skipped).
 */
import fs from 'node:fs';
import path from 'node:path';
import { bundleCores, CORES_FILE, missingForBundle, NOTICES_FILE } from './build-cores.js';
import { SHARED_FILES, WORKSPACE } from './shared-files.js';

let failed = false;
for (const { name, source, copies } of SHARED_FILES) {
  const content = fs.readFileSync(source);
  const present = copies.filter(({ repo }) => fs.existsSync(repo));
  const drifted = present.filter(({ file }) => !fs.existsSync(file) || !content.equals(fs.readFileSync(file)));
  if (drifted.length) {
    failed = true;
    for (const { file } of drifted) process.stderr.write(`[FAIL] ${name}: ${path.relative(WORKSPACE, file)} differs from shared/; run npm run sync:shared\n`);
  } else {
    process.stdout.write(`[ok]   ${name}: ${present.length} of ${copies.length} extension copies match\n`);
  }
}

const missing = missingForBundle();
if (missing.length) {
  process.stdout.write(`[skip] cores.js: missing ${missing.join(', ')}\n`);
} else {
  const { code, notices } = await bundleCores();
  if (code === fs.readFileSync(CORES_FILE, 'utf8') && notices === fs.readFileSync(NOTICES_FILE, 'utf8')) {
    process.stdout.write('[ok]   cores.js: built from the current extension sources\n');
  } else {
    failed = true;
    process.stderr.write('[FAIL] cores.js: out of date; run npm run build:cores\n');
  }
}
if (failed) process.exit(1);
