/**
 * Cross-repository byte-parity guard for the to-Markdown suite.
 * Verifies shared files stay byte-identical across to-md-mcp, zhihu-md, arxiv-md,
 * and journal-md when sibling repos are present: the WebSocket frame codec, the
 * extension-side MCP protocol/connection modules, and the v3 UI stylesheet.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE = path.resolve(ROOT, '..');

const GROUPS = [
  {
    name: 'ws-frame.js',
    files: [
      path.join(ROOT, 'src/bridge/ws-frame.js'),
      path.join(WORKSPACE, 'zhihu-md/mcp/ws-frame.js'),
      path.join(WORKSPACE, 'arxiv-md/mcp/ws-frame.js'),
      path.join(WORKSPACE, 'journal-md/mcp/ws-frame.js'),
    ],
  },
  {
    name: 'mcp-protocol.js',
    files: [
      path.join(WORKSPACE, 'zhihu-md/lib/mcp-protocol.js'),
      path.join(WORKSPACE, 'arxiv-md/src/utils/mcp-protocol.js'),
      path.join(WORKSPACE, 'journal-md/src/utils/mcp-protocol.js'),
    ],
  },
  {
    name: 'mcp-connection.js',
    files: [
      path.join(WORKSPACE, 'zhihu-md/lib/mcp-connection.js'),
      path.join(WORKSPACE, 'arxiv-md/src/utils/mcp-connection.js'),
      path.join(WORKSPACE, 'journal-md/src/utils/mcp-connection.js'),
    ],
  },
  {
    name: 'ui-v3.css',
    files: [
      path.join(WORKSPACE, 'zhihu-md/lib/ui-v3.css'),
      path.join(WORKSPACE, 'arxiv-md/src/ui/shared/ui-v3.css'),
      path.join(WORKSPACE, 'journal-md/src/ui/shared/ui-v3.css'),
    ],
  },
];

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

let failed = false;

for (const group of GROUPS) {
  const present = group.files.filter((f) => fs.existsSync(f));
  if (present.length < 2) {
    process.stdout.write(`[skip] ${group.name}: fewer than 2 sibling repos present\n`);
    continue;
  }
  const hashes = present.map((f) => ({ rel: path.relative(WORKSPACE, f), hash: sha256(f) }));
  const unique = new Set(hashes.map((h) => h.hash));
  if (unique.size === 1) {
    process.stdout.write(`[ok]   ${group.name}: ${present.length} files identical (${hashes[0].hash.slice(0, 12)})\n`);
  } else {
    failed = true;
    process.stderr.write(`[FAIL] ${group.name}: drift detected across repositories!\n`);
    for (const h of hashes) {
      process.stderr.write(`       ${h.hash.slice(0, 12)}  ${h.rel}\n`);
    }
  }
}

if (failed) process.exit(1);
