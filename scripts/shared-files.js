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

const SHARED = [
  'mcp-protocol.js', 'mcp-connection.js', 'mcp-panel.js',
  'folder-store.js', 'obsidian-uri.js', 'export-jobs.js', 'cancel.js', 'remedy.js', 'save-panel.js', 'recent-exports.js',
  'diagnostics.js', 'welcome.js',
  'blob-download.js', 'offscreen-download.js', 'clipboard.js', 'sender-guards.js',
  'unzip.js', 'parsed-pdf.js', 'fetch-timeout.js', 'mathml-to-latex.js',
  'note-parts.js', 'note-ask.js', 'ai-sites.js', 'ask-box.js', 'unasked.js', 'first-asks.js', 'passage.js', 'passage-button.js', 'page-ask.js', 'ask-many.js', 'popup-fit.js', 'note-render.js', 'note-addresses.js', 'wide-tables.js', 'column-widths.js', 'table-notes.js', 'cites.js', 'named-refs.js', 'find-ref.js', 'inline-math.js', 'cell-points.js', 'pdf-formula.js', 'pdf-pages.js', 'front-lines.js', 'math-words.js', 'formula-glyphs.js', 'formula-spacing.js', 'picture-grid.js', 'formula-lines.js', 'preview-page.js',
  'ui-dom.js', 'time-left.js', 'page-ui.js', 'toolbar.js', 'popup-app.js', 'settings-app.js',
  'ui.css', 'popup.css', 'settings.css', 'preview.css', 'welcome.css',
];
const NOT_USED_BY = {
  'zhihu-md': new Set(['unzip.js', 'parsed-pdf.js', 'mathml-to-latex.js']), // Zhihu has no PDFs, and its formulas carry their TeX
  'journal-md': new Set(['fetch-timeout.js']), // its services already carry their own time limits
};
// Part of the conversion itself, which may not import from utils
const PLACED = {
  'mathml-to-latex.js': { 'arxiv-md': 'src/core/markdown', 'journal-md': 'src/core/math' },
};

export const SHARED_FILES = SHARED.map((name) => ({
  name,
  source: path.join(ROOT, 'shared', name),
  copies: EXTENSIONS.filter((e) => !NOT_USED_BY[e.repo]?.has(name)).map((e) => ({
    repo: path.join(WORKSPACE, e.repo),
    file: path.join(WORKSPACE, e.repo, PLACED[name]?.[e.repo] ?? (name.endsWith('.css') ? e.css : e.js), name),
  })),
}));
