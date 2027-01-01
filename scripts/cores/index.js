/**
 * What to-md-mcp takes from the three extensions: each function runs the extension's own conversion code,
 * so an offline read and a browser export produce the same Markdown.
 * Bundled into src/offline/cores.js by scripts/build-cores.js. Edit the extensions or this file, never the bundle.
 */
import { parseHTML } from 'linkedom';
import { exportArxivPaper } from '../../../arxiv-md/src/core/paper-export.js';
import { convertPaperHtml } from '../../../arxiv-md/src/core/converter/paper-markdown.js';
import { convertAr5ivDocument } from '../../../arxiv-md/src/core/markdown/markdown-convert.js';
import { renderFilename as arxivFilename } from '../../../arxiv-md/src/core/export-options.js';
import { createArticle, hasBody } from '../../../journal-md/src/core/article-ir.js';
import { parseJats } from '../../../journal-md/src/core/parsers/jats.js';
import { renderMarkdown } from '../../../journal-md/src/core/render/markdown.js';
import { buildFilename } from '../../../journal-md/src/core/filename.js';
import { NOTICE } from '../../../journal-md/src/core/errors.js';
import { escapeMarkdown, MISSING_FORMULA } from '../../../journal-md/src/core/render/inline.js';
import { detectSite } from '../../../journal-md/src/core/sites/registry.js';
import { DOM_ADAPTERS } from '../../../journal-md/src/core/export/pipeline.js';
import { FastXmlDOMParser } from './xml-dom.js';

export { exportArxivPaper, FastXmlDOMParser };
export { convertZhihuHtml } from './zhihu.js';

const asPage = (html) => (/(?:^\s*<!doctype\b|<html[\s>])/i.test(html) ? html : `<!doctype html><html><body>${html}</body></html>`);
const authorNames = (authors) => (Array.isArray(authors) ? authors : String(authors || '').split(/[,;]/)).map((a) => String(a).trim()).filter(Boolean);

/** arXiv or ar5iv HTML the caller already has */
export function convertArxivHtml({ html, arxivId = '', url = '', title = '', authors = [], year = '', options = {} }) {
  const page = convertPaperHtml({
    html: asPage(html),
    arxivId,
    source: 'arxiv-html',
    pageUrl: /\/html\//.test(url) ? url : `https://arxiv.org/html/${arxivId}`,
    paperInfo: { title, authors: authorNames(authors), year, url },
    includeMetadata: options.includeMetadata !== false,
    exportOptions: options,
  });
  return {
    title: page.title,
    authors: page.authors,
    filename: arxivFilename(options.filenameTemplate, { title: page.title, id: arxivId, authors: page.authors, year }),
    content: page.markdown,
    integrity: page.integrity,
  };
}

function renderArticle(ir, options) {
  const markdown = renderMarkdown(ir, options);
  const { meta } = ir;
  return {
    title: meta.title,
    filename: buildFilename(meta, options.filenameTemplate),
    content: options.includeMetadata === false ? markdown.replace(/^---\n[\s\S]*?\n---\n+/, '') : markdown,
    hasBody: hasBody(ir),
    metadata: {
      title: meta.title,
      authors: meta.authors.map((a) => a.name),
      journal: meta.journal,
      year: meta.year,
      doi: meta.doi,
      pmid: meta.pmid,
      pmcid: meta.pmcid,
      license: meta.license,
    },
    references: ir.refs.map((r, i) => ({
      index: i + 1,
      text: r.text.length ? refText(r) : '',
      doi: r.doi || null,
      arxivId: null,
      url: r.doi ? `https://doi.org/${r.doi}` : r.url || null,
    })),
  };
}

const refText = (r) => r.text.map(function plain(n) { return n.v ?? n.tex ?? (n.t === 'br' ? ' ' : (n.c || []).map(plain).join('')); }).join('').replace(/\s+/g, ' ').trim();

/** JATS XML (Europe PMC full text) */
export function convertJats({ xml, pmcid = '', url = '', options = {} }) {
  const ir = parseJats(xml, { pmcid, url, DOMParser: FastXmlDOMParser });
  if (!hasBody(ir)) ir.meta.abstractOnly = true;
  return renderArticle(ir, options);
}

/** An article page of a journal site journal-md knows, read with that site's own rules; null for any other page or one without the article text */
export function convertJournalHtml({ html, url = '', options = {} }) {
  const { supported, isArticle, site, ids } = detectSite(url);
  if (!supported || !isArticle || site.id === 'pubmed') return null;
  const ir = DOM_ADAPTERS[site.id](parseHTML(asPage(html)).document, url, ids);
  if (!ir.meta.title || !hasBody(ir)) return null;
  const article = renderArticle(ir, options);
  const warnings = missingFromPage(ir, article.content);
  return { ...article, source: 'journal', integrity: { complete: !warnings.length, warnings } };
}

/** What the page itself did not hold: the browser extension fetches these, a page on its own cannot */
function missingFromPage(ir, markdown) {
  const formulas = markdown.split(escapeMarkdown(MISSING_FORMULA)).length - 1;
  const tables = ir.tables.filter((t) => !t.rows.length && !t.src).length;
  return [
    formulas && `${formulas} formula(s) could not be read from this page and are marked [formula missing].`,
    ir.notices.includes(NOTICE.EQUATION_IMAGE) && 'Some formulas are pictures on this page and are kept as image links.',
    tables && `${tables} table(s) are on separate pages; the text links to them.`,
    ir.notices.includes(NOTICE.FIGURE_CUT) && 'Some figures are incomplete: an extra figure is missing, or a long caption is cut short.',
  ].filter(Boolean).map((w) => `${w} Convert the JATS XML, or export with the journal-md extension, to get them.`);
}

/** Title, bibliographic data and abstract only, marked the same way journal-md marks an abstract export */
export function convertArticleAbstract({ meta, abstract = '', options = {} }) {
  const plain = parseHTML(`<!doctype html><html><body><div>${abstract}</div></body></html>`).document.body.textContent.replace(/\s+/g, ' ').trim();
  return renderArticle(createArticle({
    meta: { ...meta, authors: authorNames(meta.authors).map((name) => ({ name, affiliations: [] })), abstractOnly: true },
    abstract: plain ? [{ title: null, blocks: [{ type: 'paragraph', inlines: [{ t: 'text', v: plain }] }], children: [] }] : [],
    sourceRoute: 'europepmc-abstract',
  }), options);
}

/** Any other HTML page: article body only, no site-specific rules */
export function convertWebHtml({ html, url = '', title = '', authors = [], year = '', journal = '', doi = '', options = {} }) {
  const { document } = parseHTML(asPage(html));
  const plain = (selector) => document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() || '';
  const name = title || plain('title') || plain('h1') || 'document';
  document.querySelectorAll('script, style, noscript, nav, svg, header, footer, aside').forEach((el) => el.remove());
  // The arXiv rules flatten unmarked tables holding math as layout; a table with header cells is data
  document.querySelectorAll('table').forEach((el) => { if (el.querySelector('th')) el.classList.add('ltx_tabular'); });
  const main = document.querySelector('article') || document.querySelector('main') || (document.body?.childNodes?.length ? document.body : document.documentElement);
  const body = convertAr5ivDocument(parseHTML(`<!doctype html><html><body>${main?.innerHTML || ''}</body></html>`).document, { assetPageUrl: url || undefined });
  const meta = { title: name, authors: authorNames(authors).map((a) => ({ name: a })), year: Number(year) || null, journal, doi, url };
  // An article with no sections renders as front matter, header and BibTeX; the body goes in between
  const [head, bibtex = ''] = renderMarkdown(createArticle({ meta, sourceRoute: 'web-html' }), { ...options, tags: ['web'] }).split(/\n+(?=## BibTeX\n)/);
  const frontMatter = /^---\n[\s\S]*?\n---\n/.exec(head)[0];
  return {
    title: name,
    filename: buildFilename(meta, options.filenameTemplate || '{title}'),
    content: `${[options.includeMetadata === false ? '' : frontMatter.trimEnd(), body.trim(), bibtex.trim()].filter(Boolean).join('\n\n')}\n`,
    metadata: { title: name, authors: authorNames(authors), year, journal, doi },
  };
}
