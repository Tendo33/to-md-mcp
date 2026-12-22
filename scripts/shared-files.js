/** Files every to-Markdown extension carries. `shared/` holds the only copy that is edited by hand. */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const WORKSPACE = path.resolve(ROOT, '..');

const EXTENSIONS = [
  { repo: 'zhihu-md', js: 'lib', css: 'lib' },
  { repo: 'arxiv-md', js: 'src/utils', css: 'src/ui/shared' },
  { repo: 'journal-md', js: 'src/utils', css: 'src/ui/shared' },
];

export const SHARED_FILES = ['mcp-protocol.js', 'mcp-connection.js', 'mcp-panel.js', 'ui-v3.css'].map((name) => ({
  name,
  source: path.join(ROOT, 'shared', name),
  copies: EXTENSIONS.map((e) => ({
    repo: path.join(WORKSPACE, e.repo),
    file: path.join(WORKSPACE, e.repo, name.endsWith('.css') ? e.css : e.js, name),
  })),
}));
