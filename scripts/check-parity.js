/** Fail when an extension's copy of a shared file differs from shared/ (missing sibling repos are skipped). */
import fs from 'node:fs';
import path from 'node:path';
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
if (failed) process.exit(1);
