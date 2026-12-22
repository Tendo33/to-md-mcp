/** Copy shared/ into the sibling extension repositories. Run `npm run check:parity` to verify. */
import fs from 'node:fs';
import path from 'node:path';
import { SHARED_FILES, WORKSPACE } from './shared-files.js';

for (const { name, source, copies } of SHARED_FILES) {
  const content = fs.readFileSync(source);
  for (const { repo, file } of copies) {
    const rel = path.relative(WORKSPACE, file);
    if (!fs.existsSync(repo)) {
      process.stdout.write(`[skip] ${rel}: repository not present\n`);
    } else if (fs.existsSync(file) && content.equals(fs.readFileSync(file))) {
      process.stdout.write(`[ok]   ${rel}\n`);
    } else {
      fs.writeFileSync(file, content);
      process.stdout.write(`[sync] ${name} -> ${rel}\n`);
    }
  }
}
