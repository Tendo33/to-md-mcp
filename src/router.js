/**
 * URL and academic identifier router for zhihu-md, arxiv-md, and journal-md.
 * Pure, deterministic classification with normalization for bare IDs
 * (arXiv ID, DOI, PMCID, PMID).
 */

const ARXIV_MODERN_ID_RE = /^(?:arxiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)(?:\.pdf)?$/i;
const ARXIV_LEGACY_ID_RE = /^(?:arxiv:\s*)?([a-z-]+(?:\.[a-z-]+)?\/\d{7}(?:v\d+)?)(?:\.pdf)?$/i;
const ARXIV_URL_ID_RE = /\/(?:abs|pdf|html|e-print|src)\/((?:[a-z-]+(?:\.[a-z-]+)?\/\d{7}|\d{4}\.\d{4,5})(?:v\d+)?)(?:\.pdf)?/i;

const PMCID_STRICT_RE = /^(?:pmcid[:\s]+(?:PMC)?(\d+)|(PMC\d+))$/i;
const PMID_PREFIX_RE = /^PMID[:\s]*(\d{5,9})$/i;
const DOI_PREFIX_RE = /^(?:doi[:\s]*|https?:\/\/(?:dx\.)?doi\.org\/)(10\.\d{4,9}\/[^\s?#]+)(?:[?#][^\s]*)?$/i;
const BARE_DOI_RE = /^(10\.\d{4,9}\/[^\s?#]+)$/i;

const ARXIV_HOSTS = new Set([
  'arxiv.org',
  'www.arxiv.org',
  'export.arxiv.org',
  'ar5iv.org',
  'ar5iv.labs.arxiv.org',
]);

const PREPRINT_HOST_SUFFIXES = [
  'biorxiv.org',
  'medrxiv.org',
];

const JOURNAL_HOST_SUFFIXES = [
  'pmc.ncbi.nlm.nih.gov',
  'ncbi.nlm.nih.gov',
  'pubmed.ncbi.nlm.nih.gov',
  'europepmc.org',
  'ebi.ac.uk',
  'link.springer.com',
  'springer.com',
  'biomedcentral.com',
  'springeropen.com',
  'nature.com',
  'frontiersin.org',
  'mdpi.com',
  'plos.org',
  'elifesciences.org',
  'onlinelibrary.wiley.com',
  'cell.com',
  'academic.oup.com',
  'tandfonline.com',
  'sciencedirect.com',
  'doi.org',
  'dx.doi.org',
  'pnas.org',
  'science.org',
  'thelancet.com',
  'nejm.org',
  'bmj.com',
  'jamanetwork.com',
  'acs.org',
  'rsc.org',
  'ieee.org',
  'dl.acm.org',
];

function hostMatches(hostname, suffix) {
  const h = hostname.toLowerCase();
  return h === suffix || h.endsWith(`.${suffix}`);
}

/**
 * Strip trailing sentence punctuation from a DOI while preserving balanced
 * parentheses/brackets that legitimately belong inside the DOI (e.g. `10.1000/x(1)`).
 */
export function normalizeDoiToken(rawDoi) {
  let doi = String(rawDoi ?? '').trim();
  while (doi.length > 0) {
    const last = doi[doi.length - 1];
    if (last === '.' || last === ',' || last === ';' || last === '"' || last === "'" || last === '>') {
      doi = doi.slice(0, -1);
      continue;
    }
    if (last === ')') {
      const opens = (doi.match(/\(/g) || []).length;
      const closes = (doi.match(/\)/g) || []).length;
      if (closes > opens) {
        doi = doi.slice(0, -1);
        continue;
      }
    }
    if (last === ']') {
      const opens = (doi.match(/\[/g) || []).length;
      const closes = (doi.match(/\]/g) || []).length;
      if (closes > opens) {
        doi = doi.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return doi;
}

/**
 * Extract normalized arXiv ID from a URL or bare identifier.
 * @param {string} input
 * @returns {string | null}
 */
export function extractArxivId(input) {
  const trimmed = String(input ?? '').trim();
  if (!trimmed) return null;

  const modern = trimmed.match(ARXIV_MODERN_ID_RE);
  if (modern) return modern[1];

  const legacy = trimmed.match(ARXIV_LEGACY_ID_RE);
  if (legacy) return legacy[1];

  try {
    const parsed = new URL(trimmed);
    if (ARXIV_HOSTS.has(parsed.hostname.toLowerCase())) {
      const m = parsed.pathname.match(ARXIV_URL_ID_RE);
      if (m) return m[1].replace(/\.pdf$/i, '');
    }
  } catch {
    // Not a URL
  }
  return null;
}

/**
 * Classify an input URL or academic identifier to a target extension source.
 * @param {string} rawInput
 * @param {{ hint?: 'zhihu' | 'arxiv' | 'journal' }} [options]
 * @returns {{
 *   source: 'zhihu' | 'arxiv' | 'journal' | null,
 *   kind: string,
 *   normalized: string,
 *   id: string | null,
 *   raw: string
 * }}
 */
export function classifyTarget(rawInput, { hint } = {}) {
  const raw = String(rawInput ?? '').trim();
  if (!raw) {
    return { source: null, kind: 'empty', normalized: '', id: null, raw: '' };
  }

  // 1. Bare arXiv IDs (e.g. 1706.03762, arXiv:2301.07041v2, hep-th/9901001)
  const modernArxiv = raw.match(ARXIV_MODERN_ID_RE);
  if (modernArxiv) {
    const id = modernArxiv[1];
    return {
      source: 'arxiv',
      kind: 'arxiv_id',
      normalized: `https://arxiv.org/abs/${id}`,
      id,
      raw,
    };
  }
  const legacyArxiv = raw.match(ARXIV_LEGACY_ID_RE);
  if (legacyArxiv) {
    const id = legacyArxiv[1];
    return {
      source: 'arxiv',
      kind: 'arxiv_id',
      normalized: `https://arxiv.org/abs/${id}`,
      id,
      raw,
    };
  }

  // 2. Bare journal identifiers: PMCID, PMID, DOI
  const pmcid = raw.match(PMCID_STRICT_RE);
  if (pmcid) {
    const id = pmcid[2] ? pmcid[2].toUpperCase() : `PMC${pmcid[1]}`;
    return {
      source: 'journal',
      kind: 'pmcid',
      normalized: `https://pmc.ncbi.nlm.nih.gov/articles/${id}/`,
      id,
      raw,
    };
  }

  const pmid = raw.match(PMID_PREFIX_RE);
  if (pmid) {
    const id = pmid[1];
    return {
      source: 'journal',
      kind: 'pmid',
      normalized: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
      id,
      raw,
    };
  }

  const doiPrefixed = raw.match(DOI_PREFIX_RE);
  if (doiPrefixed) {
    const doi = normalizeDoiToken(doiPrefixed[1]);
    return {
      source: 'journal',
      kind: 'doi',
      normalized: `https://doi.org/${doi}`,
      id: doi,
      raw,
    };
  }

  const bareDoi = raw.match(BARE_DOI_RE);
  if (bareDoi) {
    const doi = normalizeDoiToken(bareDoi[1]);
    return {
      source: 'journal',
      kind: 'doi',
      normalized: `https://doi.org/${doi}`,
      id: doi,
      raw,
    };
  }

  // 3. Full HTTP(S) URLs
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    if (hint && ['zhihu', 'arxiv', 'journal'].includes(hint)) {
      return { source: hint, kind: 'hint', normalized: raw, id: null, raw };
    }
    return { source: null, kind: 'unknown', normalized: raw, id: null, raw };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { source: null, kind: 'unsupported_protocol', normalized: raw, id: null, raw };
  }

  const host = parsed.hostname.toLowerCase();

  // Zhihu
  if (hostMatches(host, 'zhihu.com')) {
    return {
      source: 'zhihu',
      kind: 'zhihu_url',
      normalized: parsed.toString(),
      id: null,
      raw,
    };
  }

  // arXiv / ar5iv
  if (ARXIV_HOSTS.has(host)) {
    const id = extractArxivId(parsed.toString());
    return {
      source: 'arxiv',
      kind: 'arxiv_url',
      normalized: parsed.toString(),
      id,
      raw,
    };
  }

  // Preprints (bioRxiv / medRxiv): journal-md marks them PLANNED, so mark extensionSupported=false
  // and extract the 10.1101/... DOI for Europe PMC offline resolution while preserving version.
  for (const suffix of PREPRINT_HOST_SUFFIXES) {
    if (hostMatches(host, suffix)) {
      const preprintDoiMatch = parsed.pathname.match(/\/content\/(?:early\/\d+\/\d+\/\d+\/)?(10\.1101\/[^/?#]+)/i);
      const rawToken = preprintDoiMatch ? preprintDoiMatch[1] : '';
      const versionMatch = rawToken.match(/(v\d+)(?:\.(?:full(?:\.pdf)?|abstract|article-info))?$/i);
      const version = versionMatch ? versionMatch[1].toLowerCase() : null;
      const rawPreprintDoi = rawToken
        ? rawToken.replace(/(?:v\d+)?(?:\.(?:full(?:\.pdf)?|abstract|article-info))?$/i, '')
        : '';
      const doi = rawPreprintDoi ? normalizeDoiToken(rawPreprintDoi) : null;
      return {
        source: 'journal',
        kind: 'preprint_url',
        normalized: parsed.toString(),
        id: doi,
        version,
        extensionSupported: false,
        raw,
      };
    }
  }

  // Journals / PMC / PubMed / DOI
  for (const suffix of JOURNAL_HOST_SUFFIXES) {
    if (hostMatches(host, suffix)) {
      const pmcMatch = parsed.pathname.match(/\/(PMC\d+)/i);
      const pmidMatch = host.includes('pubmed') ? parsed.pathname.match(/^\/(\d{5,9})\/?/) : null;
      const doiInPath = parsed.pathname.match(/\/doi\/(?:(?:full|abs|abstract|pdf|epdf)\/)?(10\.\d{4,9}\/[^?#]+)/i)
        || (hostMatches(host, 'doi.org') ? parsed.pathname.match(/^\/(10\.\d{4,9}\/[^?#]+)/i) : null);
      const extractedDoi = doiInPath ? normalizeDoiToken(decodeURIComponent(doiInPath[1])) : null;
      return {
        source: 'journal',
        kind: pmcMatch ? 'pmcid_url' : pmidMatch ? 'pmid_url' : extractedDoi ? 'doi_url' : 'journal_url',
        normalized: parsed.toString(),
        id: pmcMatch ? pmcMatch[1].toUpperCase() : pmidMatch ? pmidMatch[1] : extractedDoi,
        raw,
      };
    }
  }

  if (hint && ['zhihu', 'arxiv', 'journal'].includes(hint)) {
    return { source: hint, kind: 'hint_url', normalized: parsed.toString(), id: null, raw };
  }

  return { source: null, kind: 'unknown_url', normalized: parsed.toString(), id: null, raw };
}
