/**
 * Offline conversion and public-source fetchers for arXiv and open-access journals, for when no
 * browser extension is connected. The conversion itself is the extensions' own code (./cores.js).
 */

import { createRequire } from 'node:module';
import {
  convertArticleAbstract,
  convertArxivHtml,
  convertJats,
  convertJournalHtml,
  convertWebHtml,
  convertZhihuHtml,
  exportArxivPaper,
} from './cores.js';

const { version } = createRequire(import.meta.url)('../../package.json');
const USER_AGENT = `to-md-mcp/${version} (+https://github.com/Tendo33/to-md-mcp)`;
const MAX_RESPONSE_BYTES = 15 * 1024 * 1024;
const RETRYABLE_HTTP = new Set([408, 429, 502, 503, 504]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * GET with timeout, one retry for busy servers and a size limit. Returns the parts of a Response the
 * conversion code reads; a plain error status is returned, not thrown.
 */
async function fetchPage(url, { fetchImpl = fetch, timeoutMs = 20000, maxAttempts = 2 } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    timer.unref?.();
    try {
      const res = await fetchImpl(url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xml,application/json;q=0.9,*/*;q=0.8' },
        signal: controller.signal,
      });
      if (!res.ok) {
        await res.body?.cancel?.().catch(() => {});
        if (RETRYABLE_HTTP.has(res.status) && attempt < maxAttempts) {
          await delay(300 * attempt);
          continue;
        }
        return { ok: false, status: res.status, url: res.url || url, headers: res.headers, text: async () => '' };
      }
      const declared = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
        await res.body?.cancel?.().catch(() => {});
        const err = new Error(`Response from ${url} exceeds ${MAX_RESPONSE_BYTES} byte safety limit`);
        err.nonRetryable = true;
        throw err;
      }
      const text = await res.text();
      if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
        const err = new Error(`Response from ${url} exceeds ${MAX_RESPONSE_BYTES} byte safety limit`);
        err.nonRetryable = true;
        throw err;
      }
      return { ok: true, status: res.status ?? 200, url: res.url || url, headers: res.headers, text: async () => text };
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && !err?.nonRetryable) {
        await delay(300 * attempt);
        continue;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error(`Failed fetching ${url}`);
}

async function fetchText(url, options) {
  const res = await fetchPage(url, options);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

const PARTIAL = {
  no_body: 'The JATS XML has no <body>; only metadata and abstract were extracted.',
  abstract_only: 'Open-access full text is unavailable offline; returned Europe PMC metadata and abstract.',
};
const partial = (reason) => ({ abstractOnly: true, partial: { reason, message: PARTIAL[reason] } });

const ARXIV_ID_IN_URL = /arxiv(?:\.labs\.arxiv)?\.org\/(?:abs|html|pdf)\/([\w.-]+(?:\/\d{7})?(?:v\d+)?)/i;

/**
 * Convert HTML or JATS XML the caller already has, without network access.
 */
export function convertOfflineContent({ format = '', content = '', ...input } = {}) {
  const raw = String(content ?? '');
  if (!raw.trim()) throw new Error('content is required for offline conversion');
  const { url = '', title = '', authors = [], year = '', journal = '', doi = '', pmcid = '' } = input;
  const options = {
    frontMatterStyle: input.frontMatterStyle,
    customTags: input.customTags,
    filenameTemplate: input.filenameTemplate,
    includeImages: input.includeImages,
    includeMetadata: input.includeMetadata !== false,
    appendBibtex: Boolean(input.appendBibtex),
  };

  if (format === 'jats_xml' || (!format && !/<html[\s>]/i.test(raw) && /<article\b[^>]*xmlns:xlink|<article-meta>/i.test(raw))) {
    const converted = convertJats({ xml: raw, pmcid, url, options });
    return { ...converted, mode: 'offline', ...(converted.hasBody ? {} : partial('no_body')) };
  }
  if (format === 'zhihu_html') {
    return { ...convertZhihuHtml({ html: raw, url, title, author: String(authors || ''), ...options }), mode: 'offline' };
  }
  if (format === 'arxiv_html') {
    const arxivId = input.arxivId || ARXIV_ID_IN_URL.exec(url)?.[1] || '';
    return { ...convertArxivHtml({ html: raw, arxivId, url, title, authors, year, options }), mode: 'offline' };
  }
  const article = convertJournalHtml({ html: raw, url, options });
  if (article) return { ...article, mode: 'offline' };
  return { ...convertWebHtml({ html: raw, url, title, authors, year, journal, doi, options }), mode: 'offline' };
}

/**
 * Fetch and convert a public arXiv paper: official HTML, then ar5iv, then the abstract from the arXiv API.
 */
export async function fetchArxivOffline(arxivId, options = {}, { fetchImpl = fetch } = {}) {
  if (!arxivId) throw new Error('Valid arXiv ID is required for offline arXiv fetch');
  let paper;
  try {
    paper = await exportArxivPaper({ arxivId, options, fetchImpl: (url) => fetchPage(url, { fetchImpl, timeoutMs: 25000 }) });
  } catch (error) {
    throw new Error(`Offline arXiv fetch failed for "${arxivId}": ${error.message}. The arxiv-md browser extension can also parse the PDF.`);
  }
  const abstractOnly = paper.source === 'arxiv-abstract';
  return {
    ...paper,
    mode: 'offline',
    metadata: { title: paper.title, authors: paper.authors, year: paper.year, arxivId },
    sourceRoute: { 'arxiv-html': 'offline:arxiv_html', ar5iv: 'offline:ar5iv_html' }[paper.source] || 'offline:arxiv_abstract',
    ...(abstractOnly ? { abstractOnly } : {}),
  };
}

/**
 * Fetch and convert an open-access journal article offline via Europe PMC JATS API.
 */
export async function fetchJournalOffline(target, options = {}, { fetchImpl = fetch } = {}) {
  let hasOnlyAbstract = false;
  let pmcid = target.kind === 'pmcid' || target.kind === 'pmcid_url' ? target.id : null;
  let metaFallback = null;

  // Resolve PMID or DOI (including preprint/publisher URLs with extracted DOI) to PMCID via Europe PMC search API
  const isDoiLike = target.kind === 'doi' || target.kind === 'doi_url' || target.kind === 'preprint_url';
  if (!pmcid && target.id && (target.kind === 'pmid' || target.kind === 'pmid_url' || isDoiLike)) {
    const query = isDoiLike
      ? `DOI:"${target.id}"`
      : `EXT_ID:${target.id}`;
    const searchUrl = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(query)}&format=json&resultType=core&pageSize=1`;
    const jsonText = await fetchText(searchUrl, { fetchImpl, timeoutMs: 15000 });
    const parsed = JSON.parse(jsonText);
    const hit = parsed?.resultList?.result?.[0];
    if (hit) {
      pmcid = hit.pmcid || null;
      metaFallback = {
        title: hit.title || '',
        authors: (hit.authorString || '').replace(/\.$/, '').split(/,\s*/).filter(Boolean),
        year: String(hit.pubYear || ''),
        journal: hit.journalTitle || '',
        doi: hit.doi || (isDoiLike ? target.id : ''),
        abstract: hit.abstractText || '',
      };
    }
  }

  const url = target.normalized || (pmcid ? `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/` : '');
  if (pmcid) {
    try {
      const xml = await fetchText(
        `https://www.ebi.ac.uk/europepmc/webservices/rest/${encodeURIComponent(pmcid)}/fullTextXML`,
        { fetchImpl, timeoutMs: 25000 },
      );
      if (/<article[\s>]/.test(xml)) {
        const converted = convertOfflineContent({ ...options, format: 'jats_xml', content: xml, url, pmcid });
        if (converted.hasBody || options.allowAbstract) return { ...converted, sourceRoute: 'offline:europe_pmc_jats' };
        hasOnlyAbstract = true;
      }
    } catch {
      // Not in the open-access subset or unreachable: the abstract may still be allowed
    }
  }

  if (options.allowAbstract && metaFallback?.title) {
    const { abstract, ...meta } = metaFallback;
    return {
      ...convertArticleAbstract({ meta: { ...meta, pmcid: pmcid || '', url }, abstract, options }),
      mode: 'offline',
      sourceRoute: 'offline:europe_pmc_abstract',
      ...partial('abstract_only'),
    };
  }

  if (hasOnlyAbstract) throw new Error(`Only the abstract of "${target.raw}" is available offline and allow_abstract is false.`);
  throw new Error(
    `Offline open-access full text is unavailable for "${target.raw}". `
    + 'Connect the journal-md browser extension (or pass allow_abstract: true) to export via your browser session.',
  );
}
