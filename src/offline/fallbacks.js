/**
 * Offline conversion & fallback fetchers for arXiv and Open-Access Journals.
 * Allows `to-md-mcp` to work out-of-the-box on public arXiv / PMC / Europe PMC papers
 * even when the browser extension is not connected.
 */

import { sanitizeFilenameSegment } from '../storage/file-writer.js';
import {
  buildBibtex,
  buildFrontMatter,
  decodeEntities,
  htmlToMarkdown,
  jatsXmlToMarkdown,
  stripTags,
} from './markdown-utils.js';

const USER_AGENT = 'to-md-mcp/0.2.1 (+https://github.com/Tendo33/to-md-mcp)';
const MAX_RESPONSE_BYTES = 15 * 1024 * 1024;
const RETRYABLE_HTTP = new Set([408, 429, 502, 503, 504]);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchText(url, { fetchImpl = fetch, timeoutMs = 20000, maxAttempts = 2 } = {}) {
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
        const err = new Error(`HTTP ${res.status} fetching ${url}`);
        if (RETRYABLE_HTTP.has(res.status) && attempt < maxAttempts) {
          lastError = err;
          await delay(300 * attempt);
          continue;
        }
        err.nonRetryable = true;
        throw err;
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
      return text;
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

/**
 * Convert raw HTML or JATS XML string directly into Markdown without network calls.
 */
export function convertOfflineContent({
  format = 'html',
  content = '',
  url = '',
  title = '',
  authors = [],
  year = '',
  journal = '',
  doi = '',
  arxivId = '',
  pmcid = '',
  frontMatterStyle = 'standard',
  customTags = '',
  includeMetadata = true,
  appendBibtex = false,
} = {}) {
  const raw = String(content ?? '');
  if (!raw.trim()) {
    throw new Error('content is required for offline conversion');
  }

  let meta = { title, authors, year, journal, doi, arxivId, pmcid };
  let body = '';
  let sourceTag = 'web';
  let hasBody = true;
  let structuredReferences = null;

  if (format === 'jats_xml' || (!format && /<article\b[^>]*xmlns:xlink|<article-meta>/i.test(raw))) {
    const parsed = jatsXmlToMarkdown(raw);
    meta = {
      title: title || parsed.metadata.title,
      authors: (Array.isArray(authors) && authors.length > 0) ? authors : parsed.metadata.authors,
      year: year || parsed.metadata.year,
      journal: journal || parsed.metadata.journal,
      doi: doi || parsed.metadata.doi,
      pmcid: pmcid || parsed.metadata.pmcid,
      arxivId,
    };
    body = parsed.body;
    hasBody = parsed.hasBody;
    structuredReferences = parsed.references.length > 0
      ? parsed.references.map((r, i) => ({
        index: i + 1,
        text: r.text,
        doi: r.doi || null,
        arxivId: null,
        url: r.doi ? `https://doi.org/${r.doi}` : null,
      }))
      : null;
    sourceTag = 'journal';
  } else {
    const extractedTitle = title
      || decodeEntities(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').trim()
      || stripTags(raw.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || '');
    meta.title = extractedTitle;
    body = htmlToMarkdown(raw, { baseUrl: url });
    sourceTag = format === 'arxiv_html' ? 'arxiv' : format === 'zhihu_html' ? 'zhihu' : 'web';
  }

  const sections = [];
  if (includeMetadata) {
    sections.push(
      buildFrontMatter({
        ...meta,
        source: sourceTag,
        url,
        style: frontMatterStyle,
        customTags,
      }).trimEnd(),
    );
  }
  sections.push(body);
  if (appendBibtex) {
    sections.push(buildBibtex({ ...meta, url }));
  }

  const markdown = sections.filter(Boolean).join('\n\n') + '\n';
  const stem = sanitizeFilenameSegment(meta.title || meta.arxivId || meta.pmcid || 'document', 80) || 'document';
  return {
    filename: `${stem}.md`,
    title: meta.title || stem,
    content: markdown,
    metadata: meta,
    hasBody,
    ...(hasBody ? {} : {
      abstractOnly: true,
      partial: {
        reason: 'no_body',
        message: 'JATS XML contains no <body> full text; only abstract/metadata was extracted.',
      },
    }),
    ...(structuredReferences ? { references: structuredReferences } : {}),
    mode: 'offline',
  };
}

/**
 * Fetch and convert a public arXiv paper offline (arXiv HTML -> ar5iv HTML -> Atom metadata).
 */
export async function fetchArxivOffline(arxivId, options = {}, { fetchImpl = fetch } = {}) {
  if (!arxivId) {
    throw new Error('Valid arXiv ID is required for offline arXiv fetch');
  }
  const canonicalUrl = `https://arxiv.org/abs/${arxivId}`;

  // 1. Fetch Atom API metadata for reliable title/authors/year/abstract
  let meta = { title: '', authors: [], year: '', abstract: '' };
  try {
    const atom = await fetchText(
      `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`,
      { fetchImpl, timeoutMs: 12000 },
    );
    const entry = atom.match(/<entry>([\s\S]*?)<\/entry>/i)?.[1] || '';
    if (entry) {
      meta.title = stripTags(entry.match(/<title>([\s\S]*?)<\/title>/i)?.[1] || '');
      meta.abstract = stripTags(entry.match(/<summary>([\s\S]*?)<\/summary>/i)?.[1] || '');
      meta.year = entry.match(/<published>(\d{4})-/i)?.[1] || '';
      const authorRe = /<author>\s*<name>([\s\S]*?)<\/name>/gi;
      let am;
      while ((am = authorRe.exec(entry)) !== null) {
        meta.authors.push(stripTags(am[1]));
      }
    }
  } catch {
    // Metadata best-effort; HTML may still succeed
  }

  // 2. Try official arXiv HTML, then ar5iv HTML
  for (const [htmlUrl, routeName] of [
    [`https://arxiv.org/html/${arxivId}`, 'offline:arxiv_html'],
    [`https://ar5iv.labs.arxiv.org/html/${arxivId}`, 'offline:ar5iv_html'],
  ]) {
    try {
      const html = await fetchText(htmlUrl, { fetchImpl, timeoutMs: 25000 });
      if (html && html.length > 500 && !/No HTML available/i.test(html)) {
        const converted = convertOfflineContent({
          format: 'arxiv_html',
          content: html,
          url: canonicalUrl,
          arxivId,
          title: meta.title,
          authors: meta.authors,
          year: meta.year,
          frontMatterStyle: options.frontMatterStyle,
          customTags: options.customTags,
          includeMetadata: options.includeMetadata !== false,
          appendBibtex: Boolean(options.appendBibtex),
        });
        converted.sourceRoute = routeName;
        return converted;
      }
    } catch {
      // Try next mirror
    }
  }

  // 3. Fallback to Atom abstract if HTML unavailable
  if (meta.title || meta.abstract) {
    const fallbackHtml = `<article><h1>${meta.title || arxivId}</h1><h2>Abstract</h2><p>${meta.abstract}</p></article>`;
    const converted = convertOfflineContent({
      format: 'arxiv_html',
      content: fallbackHtml,
      url: canonicalUrl,
      arxivId,
      title: meta.title,
      authors: meta.authors,
      year: meta.year,
      frontMatterStyle: options.frontMatterStyle,
      customTags: options.customTags,
      includeMetadata: options.includeMetadata !== false,
      appendBibtex: Boolean(options.appendBibtex),
    });
    converted.partial = {
      reason: 'no_html',
      message: 'arXiv HTML unavailable offline; returned Atom metadata and abstract.',
    };
    converted.abstractOnly = true;
    converted.sourceRoute = 'offline:arxiv_abstract';
    return converted;
  }

  throw new Error(
    `Offline arXiv fetch failed for "${arxivId}". Connect the arxiv-md browser extension for full PDF/HTML export.`,
  );
}

/**
 * Fetch and convert an open-access journal article offline via Europe PMC JATS API.
 */
export async function fetchJournalOffline(target, options = {}, { fetchImpl = fetch } = {}) {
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
        authors: (hit.authorString || '').split(/,\s*/).filter(Boolean),
        year: String(hit.pubYear || ''),
        journal: hit.journalTitle || '',
        doi: hit.doi || (isDoiLike ? target.id : ''),
        abstract: hit.abstractText || '',
      };
    }
  }

  if (pmcid) {
    const xmlUrl = `https://www.ebi.ac.uk/europepmc/webservices/rest/${encodeURIComponent(pmcid)}/fullTextXML`;
    try {
      const xml = await fetchText(xmlUrl, { fetchImpl, timeoutMs: 25000 });
      if (xml && xml.includes('<article')) {
        const converted = convertOfflineContent({
          format: 'jats_xml',
          content: xml,
          url: target.normalized || `https://pmc.ncbi.nlm.nih.gov/articles/${pmcid}/`,
          pmcid,
          frontMatterStyle: options.frontMatterStyle,
          customTags: options.customTags,
          includeMetadata: options.includeMetadata !== false,
          appendBibtex: Boolean(options.appendBibtex),
        });
        converted.sourceRoute = 'offline:europe_pmc_jats';
        return converted;
      }
    } catch {
      // Fall through to abstract check if allowed
    }
  }

  if (options.allowAbstract && metaFallback && (metaFallback.title || metaFallback.abstract)) {
    const html = `<article><h1>${metaFallback.title}</h1><h2>Abstract</h2><p>${metaFallback.abstract}</p></article>`;
    const converted = convertOfflineContent({
      format: 'html',
      content: html,
      url: target.normalized,
      title: metaFallback.title,
      authors: metaFallback.authors,
      year: metaFallback.year,
      journal: metaFallback.journal,
      doi: metaFallback.doi,
      pmcid: pmcid || '',
      frontMatterStyle: options.frontMatterStyle,
      customTags: options.customTags,
      includeMetadata: options.includeMetadata !== false,
      appendBibtex: Boolean(options.appendBibtex),
    });
    converted.partial = {
      reason: 'abstract_only',
      message: 'Open-Access full text unavailable offline; returned Europe PMC metadata and abstract.',
    };
    converted.abstractOnly = true;
    converted.sourceRoute = 'offline:europe_pmc_abstract';
    return converted;
  }

  throw new Error(
    `Offline Open-Access full text is unavailable for "${target.raw}". `
    + 'Connect the journal-md browser extension (or pass allow_abstract: true) to export via your browser session.',
  );
}
