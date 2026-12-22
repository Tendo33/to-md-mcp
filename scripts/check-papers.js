/**
 * Compare the extensions with the offline gateway on real papers: same input, same Markdown.
 *   arXiv    the built arxiv-md service worker (dist/background.js), run without DOM globals as Chrome does
 *   journal  journal-md's export pipeline with a browser DOMParser, on a page that only carries the PMCID
 * Needs network and the sibling repositories with `npm ci` done and arxiv-md built. The papers are fetched,
 * not committed: 1706.03762 is not openly licensed.
 *   npm run check:papers [-- --out <dir>]
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import vm from 'node:vm';
import { fetchArxivOffline, fetchJournalOffline } from '../src/offline/fallbacks.js';
import { WORKSPACE } from './shared-files.js';

const ARXIV = ['1706.03762', '2106.09685', '2412.19437'];
const PMC = ['PMC4302049', 'PMC7095418', 'PMC8371605'];
const outAt = process.argv.indexOf('--out');
const outDir = outAt > 0 ? process.argv[outAt + 1] : '';

const pages = new Map();
/** Both sides read the same bytes, and each page is fetched once */
async function cachedFetch(url) {
  const key = String(url);
  if (!pages.has(key)) {
    let res;
    let body;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (attempt) await new Promise((r) => setTimeout(r, 3000 * attempt));
      res = await fetch(key, { headers: { 'User-Agent': 'to-md-mcp-check' }, signal: AbortSignal.timeout(60000) }).catch(() => null);
      body = await res?.text().catch(() => null);
      if (body != null && res.status !== 429 && res.status < 500) break;
    }
    if (body == null) throw new Error(`Cannot reach ${key}`);
    pages.set(key, { status: res.status, url: res.url, type: res.headers.get('content-type') || '', body });
  }
  const { status, url: finalUrl, type, body } = pages.get(key);
  return { ok: status >= 200 && status < 300, status, url: finalUrl, headers: new Headers({ 'content-type': type }), text: async () => body };
}

function startArxivWorker() {
  const listeners = [];
  const event = () => ({ addListener() {}, removeListener() {}, hasListener: () => false });
  const area = { get: async (_, done) => (done ? done({}) : {}), set: async () => {}, remove: async () => {} };
  const chrome = new Proxy({
    runtime: { id: 'ext', lastError: null, getManifest: () => ({ version: '0' }), getURL: (p) => `chrome-extension://ext/${p}`, onMessage: { addListener: (fn) => listeners.push(fn) }, onInstalled: event(), onStartup: event(), sendMessage: async () => {} },
    storage: { local: area, sync: area, session: area, onChanged: event() },
    i18n: { getUILanguage: () => 'en', getMessage: () => '' },
  }, {
    get: (target, name) => target[name] ?? new Proxy({}, { get: (_, key) => (/^on[A-Z]/.test(String(key)) ? event() : async () => []) }),
  });
  const quiet = () => {};
  const context = vm.createContext({
    chrome, fetch: cachedFetch, URL, URLSearchParams, Headers, AbortController, TextEncoder, TextDecoder, Blob, crypto, btoa, atob,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval: quiet, structuredClone, performance,
    console: { log: quiet, info: quiet, debug: quiet, warn: quiet, error: quiet },
  });
  vm.runInContext('globalThis.self = globalThis;', context);
  vm.runInContext(fs.readFileSync(path.join(WORKSPACE, 'arxiv-md/dist/background.js'), 'utf8'), context);
  const sender = { id: 'ext', url: 'https://arxiv.org/abs/1706.03762', tab: { id: 1, url: 'https://arxiv.org/abs/1706.03762' } };
  return (message) => new Promise((resolve) => { listeners.forEach((fn) => fn(message, sender, resolve)); });
}

const require = createRequire(path.join(WORKSPACE, 'zhihu-md/package.json'));
async function loadJournalPipeline() {
  const { build } = require('esbuild');
  const root = path.join(WORKSPACE, 'journal-md');
  const { outputFiles } = await build({
    entryPoints: [path.join(root, 'src/core/export/pipeline.js')], bundle: true, write: false, format: 'cjs', platform: 'neutral',
    alias: { '@pdf-core': path.join(root, 'vendor/pdf-parse-core/src'), '@core': path.join(root, 'src/core'), '@utils': path.join(root, 'src/utils'), '@config': path.join(root, 'src/config') },
  });
  const { JSDOM } = createRequire(path.join(root, 'package.json'))('jsdom');
  globalThis.DOMParser = new JSDOM('').window.DOMParser;
  const module = { exports: {} };
  new Function('module', 'exports', outputFiles[0].text)(module, module.exports);
  return { exportArticle: module.exports.exportArticle, JSDOM };
}

const structure = (md) => ({
  headings: (md.match(/^#{1,6} /gm) || []).length,
  images: (md.match(/!\[/g) || []).length,
  displayMath: (md.match(/^\$\$$/gm) || []).length / 2,
  inlineMath: (md.replace(/\$\$[\s\S]*?\$\$/g, '').match(/(?<!\\)\$[^$\n]+\$/g) || []).length,
  citations: (md.match(/\[\^\d+\](?!:)/g) || []).length,
  references: (md.match(/^\[\^\d+\]:/gm) || []).length,
  authors: /^authors?: (.*)$/m.exec(md)?.[1].split(',').length || 0,
});
// The export time is the only thing allowed to differ
const comparable = (md) => md.replace(/^exported: .*$/m, 'exported:');

let failed = false;
function report(id, extension, gateway) {
  const same = comparable(extension) === comparable(gateway);
  const s = structure(gateway);
  const lost = Object.entries(s).filter(([key, n]) => !n && ['headings', 'images', 'citations', 'references', 'authors'].includes(key)).map(([key]) => key);
  if (!same || lost.length) failed = true;
  process.stdout.write(`${same && !lost.length ? '[ok]  ' : '[FAIL]'} ${id}: ${same ? 'identical' : 'DIFFERENT'}${lost.length ? `, no ${lost.join(', ')}` : ''} ${JSON.stringify(s)}\n`);
  if (outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, `${id}.extension.md`), extension);
    fs.writeFileSync(path.join(outDir, `${id}.gateway.md`), gateway);
  }
}

const send = startArxivWorker();
for (const arxivId of ARXIV) {
  const gateway = await fetchArxivOffline(arxivId, {}, { fetchImpl: cachedFetch });
  const { title, authors, year } = { title: gateway.title, authors: gateway.authors, year: gateway.year };
  const reply = await send({ type: 'CONVERT_PAPER', data: { arxivId, title, authors, year, copyOnly: true } });
  report(arxivId, reply?.data?.markdown || `extension: ${JSON.stringify(reply).slice(0, 300)}`, gateway.content);
}
const { exportArticle, JSDOM } = await loadJournalPipeline();
for (const pmcid of PMC) {
  const gateway = await fetchJournalOffline({ kind: 'pmcid', id: pmcid, raw: pmcid }, {}, { fetchImpl: cachedFetch });
  const url = `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`;
  const { document } = new JSDOM(`<main><article><h1>${gateway.title}</h1></article></main>`, { url }).window;
  const fetchJats = async (id) => ({ ok: true, xml: await (await cachedFetch(`https://www.ebi.ac.uk/europepmc/webservices/rest/${id}/fullTextXML`)).text() });
  const page = await exportArticle({ doc: document, url, settings: {}, fetchJats });
  report(pmcid, page.markdown || `extension: ${JSON.stringify(page).slice(0, 300)}`, gateway.content);
}
process.exit(failed ? 1 : 0); // the worker's timers would keep Node alive
