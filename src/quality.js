/**
 * Unified QualityReport contract for to-md-mcp.
 * Normalizes completeness, truncation, abstract-only, image failure, and integrity
 * signals across zhihu-md, arxiv-md, journal-md, and offline fallback pipelines.
 */

function pushWarning(list, seen, msg) {
  const s = String(msg ?? '').trim();
  if (!s || seen.has(s)) return;
  seen.add(s);
  list.push(s);
}

/** The journal extension reports notices as codes. lost: something the reader needs is not in the text */
const NOTICES = {
  formula_missing: { lost: true, text: (n) => `${n.count || 'Some'} formula(s) could not be read; they are marked [formula missing].` },
  table_missing: { lost: true, text: (n) => `${n.count || 'Some'} table(s) could not be fetched; the text links to them.` },
  figure_cut: { lost: true, text: () => 'Some figures are incomplete: an extra figure is missing or a long caption is cut short.' },
  equation_image: { lost: true, text: () => 'Some equations only exist as images and are not readable in the text.' },
  table_image: { lost: true, text: (n) => `${n.count || 'Some'} table(s) only exist as images and are not readable in the text.` },
  abstract_only: { text: (n) => { const free = n.openVersions?.[0]; return free ? `Only the abstract is available here. A free full text is at ${free.pdfUrl || free.url}` : n.looked === 'network' ? 'Only the abstract is available. The search for a free full text could not connect; try again.' : 'Only the abstract is available.'; } },
  open_version: { text: (n) => `The full text is ${n.kind === 'preprint' ? 'a preprint' : n.version === 'acceptedVersion' ? 'the author manuscript' : 'a free copy'} and may differ from the published article${n.url ? `: ${n.url}` : '.'}` },
  // where the text came from is in `route`; nothing is wrong
  jats_fallback: {}, pubmed_fulltext: {}, elsevier_fulltext: {}, elsevier_fallback: {},
};

function readNotice(notice) {
  const n = typeof notice === 'string' ? { code: notice } : notice || {};
  const known = Object.hasOwn(NOTICES, n.code || '') ? NOTICES[n.code] : null;
  return { lost: Boolean(known?.lost), text: known ? known.text?.(n) : typeof notice === 'string' ? notice : n.message || n.code };
}

/**
 * Build a standardized QualityReport from an extension or offline export result.
 * @param {Record<string, any>} [result]
 * @param {{ source?: string, mode?: string, fallbackUsed?: boolean, fallbackReason?: string | null }} [ctx]
 */
export function buildQualityReport(result = {}, ctx = {}) {
  const res = result && typeof result === 'object' ? result : {};
  const mode = ctx.mode || res.mode || 'extension';
  const integrity = res.integrity && typeof res.integrity === 'object' ? res.integrity : null;
  const partialObj = res.partial && typeof res.partial === 'object' ? res.partial : null;

  const abstractOnly = Boolean(
    res.abstractOnly
    || res.hasBody === false
    || res.source === 'arxiv-abstract'
    || res.sourceRoute === 'offline:arxiv_abstract'
    || res.sourceRoute === 'offline:europe_pmc_abstract'
    || partialObj?.reason === 'no_html'
    || partialObj?.reason === 'no_body'
    || partialObj?.reason === 'abstract_only',
  );

  const notices = (Array.isArray(res.notices) ? res.notices : []).map(readNotice);
  const incomplete = Boolean(
    res.incomplete
    || notices.some((n) => n.lost)
    || integrity?.incomplete
    || integrity?.isIncomplete
    || integrity?.complete === false,
  );

  const truncated = Boolean(res.truncated);
  const partial = Boolean(res.partial || abstractOnly || incomplete || truncated);
  const complete = !partial;

  const failedImages = Number.isFinite(Number(res.failedImages)) ? Math.max(0, Number(res.failedImages)) : 0;
  const keptImages = Number.isFinite(Number(res.keptImages)) ? Math.max(0, Number(res.keptImages)) : 0;

  const route = String(
    res.sourceRoute
    || (res.route ? `${mode}:${res.route}` : '')
    || (res.source && mode === 'extension' ? `${mode}:${res.source}` : '')
    || mode,
  );

  const fallbackUsed = Boolean(ctx.fallbackUsed || res.fallbackUsed);
  const fallbackReason = ctx.fallbackReason || res.fallbackReason || null;

  const warnings = [];
  const seen = new Set();

  if (fallbackUsed && fallbackReason) {
    pushWarning(warnings, seen, `Fell back to offline conversion: ${fallbackReason}`);
  }
  if (abstractOnly) {
    pushWarning(warnings, seen, partialObj?.message || 'Only abstract/metadata was exported; full text was unavailable.');
  } else if (partialObj?.message) {
    pushWarning(warnings, seen, partialObj.message);
  }
  if (truncated) {
    const truncMsg = typeof res.truncated === 'object' && res.truncated.message
      ? res.truncated.message
      : typeof res.truncated === 'string'
        ? res.truncated
        : 'Content was truncated during export (e.g. answer or scroll limit reached).';
    pushWarning(warnings, seen, truncMsg);
  }
  if (incomplete) {
    pushWarning(warnings, seen, 'Document conversion may be incomplete (missing sections or truncated source).');
  }
  for (const n of notices) pushWarning(warnings, seen, n.text);
  if (Array.isArray(integrity?.warnings)) {
    for (const w of integrity.warnings) pushWarning(warnings, seen, w);
  }
  if (Array.isArray(integrity?.missingSections) && integrity.missingSections.length > 0) {
    pushWarning(warnings, seen, `Missing sections: ${integrity.missingSections.join(', ')}`);
  }
  if (failedImages > 0) {
    pushWarning(warnings, seen, `${failedImages} image(s) failed to download and kept original URLs.`);
  }

  const attempts = Array.isArray(ctx.attempts)
    ? ctx.attempts
    : Array.isArray(res.attempts)
      ? res.attempts
      : undefined;

  return {
    complete,
    partial,
    abstractOnly,
    truncated,
    incomplete,
    route,
    fallbackUsed,
    fallbackReason,
    failedImages,
    keptImages,
    warnings,
    integrity,
    ...(attempts ? { attempts } : {}),
  };
}

/**
 * Numeric quality rank for comparing acquisition candidates (higher is better).
 */
export function scoreQualityReport(report) {
  if (!report) return 0;
  let score = 100;
  if (report.abstractOnly) score -= 60;
  if (report.incomplete) score -= 25;
  if (report.truncated) score -= 20;
  if (report.partial && !report.abstractOnly && !report.incomplete && !report.truncated) score -= 15;
  score -= Math.min(10, report.failedImages || 0);
  return Math.max(0, score);
}
