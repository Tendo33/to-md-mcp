/**
 * Fail when an extension's copy of a shared file differs from shared/, or when the bundled conversion code
 * no longer matches the extensions' sources (missing sibling repos are skipped).
 */
import fs from 'node:fs';
import path from 'node:path';
import { bundleCores, CORES_FILE, missingForBundle, NOTICES_FILE } from './build-cores.js';
import { SHARED_FILES, WORKSPACE } from './shared-files.js';

let failed = false;
const sharedRoot = path.dirname(SHARED_FILES[0].source);
const registeredShared = new Set(SHARED_FILES.map((item) => item.name));
for (const entry of fs.readdirSync(sharedRoot, { withFileTypes: true })) {
  if (entry.isFile() && !entry.name.startsWith('.') && !registeredShared.has(entry.name)) {
    failed = true;
    process.stderr.write(`[FAIL] shared/${entry.name}: not listed in scripts/shared-files.js\n`);
  }
}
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

const arxivRepo = path.join(WORKSPACE, 'arxiv-md');
const journalRepo = path.join(WORKSPACE, 'journal-md');
const arxivPdfCore = path.join(arxivRepo, 'packages/pdf-parse-core/src');
const journalPdfCore = path.join(journalRepo, 'vendor/pdf-parse-core/src');
if (!fs.existsSync(arxivRepo) || !fs.existsSync(journalRepo)) {
  const missingRepos = [!fs.existsSync(arxivRepo) && 'arxiv-md', !fs.existsSync(journalRepo) && 'journal-md'].filter(Boolean);
  process.stdout.write(`[skip] pdf-parse-core: missing ${missingRepos.join(', ')}\n`);
} else if (!fs.existsSync(arxivPdfCore) || !fs.existsSync(journalPdfCore)) {
  failed = true;
  if (!fs.existsSync(arxivPdfCore)) process.stderr.write('[FAIL] pdf-parse-core: missing arxiv-md/packages/pdf-parse-core/src\n');
  if (!fs.existsSync(journalPdfCore)) process.stderr.write('[FAIL] pdf-parse-core: missing journal-md/vendor/pdf-parse-core/src\n');
} else {
  const walkFiles = (dir, base = dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith('.')) return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return walkFiles(full, base);
    return entry.isFile() ? [path.relative(base, full)] : [];
  });
  const aFiles = new Set(walkFiles(arxivPdfCore));
  const jFiles = new Set(walkFiles(journalPdfCore));
  const all = [...new Set([...aFiles, ...jFiles])].sort();
  if (all.length === 0) {
    failed = true;
    process.stderr.write('[FAIL] pdf-parse-core: source directories are empty\n');
  } else {
    const pdfDrifted = [];
    for (const rel of all) {
      const aPath = path.join(arxivPdfCore, rel);
      const jPath = path.join(journalPdfCore, rel);
      if (!aFiles.has(rel) || !jFiles.has(rel) || !fs.readFileSync(aPath).equals(fs.readFileSync(jPath))) {
        pdfDrifted.push(rel);
      }
    }
    if (pdfDrifted.length) {
      failed = true;
      for (const rel of pdfDrifted) {
        process.stderr.write(`[FAIL] pdf-parse-core/${rel}: journal-md/vendor/pdf-parse-core/src differs from arxiv-md/packages/pdf-parse-core/src\n`);
      }
    } else {
      process.stdout.write(`[ok]   pdf-parse-core: ${all.length} files match between arxiv-md and journal-md\n`);
    }
  }
}
if (failed) process.exit(1);
