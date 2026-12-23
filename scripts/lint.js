/**
 * Zero-dependency syntax, hygiene, and protocol-parity linter for to-md-mcp.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TARGET_DIRS = ['bin', 'src', 'shared', 'tests', 'scripts'];

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(full, out);
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

const files = TARGET_DIRS.flatMap((d) => walkJs(path.join(ROOT, d)));
const errors = [];

for (const file of files) {
  const rel = path.relative(ROOT, file);
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    errors.push(`[syntax] ${rel}: ${err.stderr?.toString('utf8') || err.message}`);
  }

  const content = fs.readFileSync(file, 'utf8');
  // MCP stdio server & core modules must never call console stdout methods (pollutes stdout JSON-RPC)
  if ((rel.startsWith('src/') || rel.startsWith('bin/')) && /\bconsole\.(?:log|info|debug|dir|table)\s*\(/.test(content)) {
    errors.push(`[stdio] ${rel}: console.log/info/debug/dir/table is forbidden in bin/ and src/ (pollutes MCP stdout)`);
  }
  if (rel === 'bin/to-md-mcp.js' && !content.startsWith('#!/usr/bin/env node\n')) {
    errors.push('[bin] bin/to-md-mcp.js must start with #!/usr/bin/env node');
  }
}

if (errors.length > 0) {
  for (const e of errors) process.stderr.write(`${e}\n`);
  process.exit(1);
}

process.stdout.write(`lint passed (${files.length} JS files checked)\n`);
