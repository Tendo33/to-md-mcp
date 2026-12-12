/**
 * Zero-dependency HTML / JATS XML -> Markdown utilities, YAML Front Matter,
 * and BibTeX generation for offline fallback conversions.
 */

const NAMED_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  times: '×',
  plusmn: '±',
  le: '≤',
  ge: '≥',
  ne: '≠',
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  mu: 'μ',
  pi: 'π',
  sigma: 'σ',
});

export function decodeEntities(str) {
  return String(str ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, body) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    if (body.startsWith('#')) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? m;
  });
}

export function stripTags(html) {
  return decodeEntities(String(html ?? '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function yamlScalar(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (!s) return '""';
  if (/[:#[\]{}&*!|>'"%@`]|^\s|\s$/.test(s) || /^(true|false|null|~|\d+(\.\d+)?)$/i.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

/**
 * Build YAML Front Matter supporting 'standard' and 'obsidian' presets.
 */
export function buildFrontMatter({
  title = '',
  source = '',
  url = '',
  authors = [],
  year = '',
  journal = '',
  doi = '',
  arxivId = '',
  pmcid = '',
  style = 'standard',
  customTags = '',
} = {}) {
  const authorList = Array.isArray(authors)
    ? authors.map((a) => String(a).trim()).filter(Boolean)
    : String(authors || '').split(/[,;]/).map((a) => a.trim()).filter(Boolean);

  const extraTags = String(customTags || '')
    .split(/[,，\s]+/)
    .map((t) => t.replace(/^#/, '').trim())
    .filter(Boolean);

  const baseTags = source ? [source] : [];
  const tags = Array.from(new Set([...baseTags, ...extraTags]));
  const today = new Date().toISOString().slice(0, 10);

  const lines = ['---'];
  if (title) lines.push(`title: ${yamlScalar(title)}`);
  if (style === 'obsidian') {
    if (url) lines.push(`source: ${yamlScalar(url)}`);
    if (authorList.length > 0) {
      lines.push('authors:');
      for (const a of authorList) lines.push(`  - ${yamlScalar(a)}`);
    }
    if (year) lines.push(`year: ${yamlScalar(year)}`);
    if (journal) lines.push(`journal: ${yamlScalar(journal)}`);
    if (arxivId) lines.push(`arxiv_id: ${yamlScalar(arxivId)}`);
    if (doi) lines.push(`doi: ${yamlScalar(doi)}`);
    if (pmcid) lines.push(`pmcid: ${yamlScalar(pmcid)}`);
    lines.push(`created: ${today}`);
    if (tags.length > 0) {
      lines.push('tags:');
      for (const t of tags) lines.push(`  - ${yamlScalar(t)}`);
    }
  } else {
    if (authorList.length > 0) lines.push(`author: ${yamlScalar(authorList.join(', '))}`);
    if (url) lines.push(`url: ${yamlScalar(url)}`);
    if (year) lines.push(`year: ${yamlScalar(year)}`);
    if (journal) lines.push(`journal: ${yamlScalar(journal)}`);
    if (arxivId) lines.push(`arxiv_id: ${yamlScalar(arxivId)}`);
    if (doi) lines.push(`doi: ${yamlScalar(doi)}`);
    if (pmcid) lines.push(`pmcid: ${yamlScalar(pmcid)}`);
    lines.push(`date: ${today}`);
    if (tags.length > 0) {
      lines.push(`tags: [${tags.map(yamlScalar).join(', ')}]`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

/**
 * Format a clean BibTeX block for academic papers.
 */
export function buildBibtex({
  citekey = '',
  title = '',
  authors = [],
  year = '',
  journal = '',
  doi = '',
  arxivId = '',
  url = '',
} = {}) {
  const authorList = Array.isArray(authors)
    ? authors.filter(Boolean)
    : String(authors || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean);
  const firstSurname = (authorList[0] || 'paper')
    .trim()
    .split(/\s+/)
    .pop()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '') || 'paper';
  const yr = String(year || '').match(/\d{4}/)?.[0] || 'nd';
  const titleWord = String(title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .find((w) => w.length > 3 && !['with', 'from', 'that', 'this', 'into', 'over'].includes(w)) || 'work';
  const key = citekey || `${firstSurname}${yr}${titleWord}`;
  const entryType = journal ? 'article' : 'misc';

  const fields = [];
  if (title) fields.push(`  title = {${title.replace(/[{}]/g, '')}}`);
  if (authorList.length > 0) fields.push(`  author = {${authorList.join(' and ')}}`);
  if (yr !== 'nd') fields.push(`  year = {${yr}}`);
  if (journal) fields.push(`  journal = {${journal}}`);
  if (doi) fields.push(`  doi = {${doi}}`);
  if (arxivId) {
    fields.push(`  eprint = {${arxivId}}`);
    fields.push('  archivePrefix = {arXiv}');
  }
  if (url) fields.push(`  url = {${url}}`);

  return `## BibTeX\n\n\`\`\`bibtex\n@${entryType}{${key},\n${fields.join(',\n')}\n}\n\`\`\``;
}

function cleanTableCell(cellHtml) {
  return decodeEntities(
    String(cellHtml ?? '')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\|/g, '\\|');
}

function convertHtmlTable(tableInner) {
  const captionMatch = tableInner.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i);
  const caption = captionMatch ? stripTags(captionMatch[1]) : '';

  const rows = [];
  const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
  let rm;
  while ((rm = rowRe.exec(tableInner)) !== null) {
    const cells = [];
    const cellRe = /<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
    let cm;
    while ((cm = cellRe.exec(rm[1])) !== null) {
      const text = cleanTableCell(cm[3]);
      cells.push(text);
      const spanMatch = cm[2].match(/\bcolspan=["']?(\d+)["']?/i);
      const span = spanMatch ? Math.min(20, Math.max(1, Number.parseInt(spanMatch[1], 10))) : 1;
      for (let i = 1; i < span; i++) cells.push('');
    }
    if (cells.length > 0) rows.push(cells);
  }

  if (rows.length === 0) return '';
  const maxCols = Math.max(...rows.map((r) => r.length));
  if (maxCols === 0) return '';

  const padRow = (r) => {
    const out = r.slice(0, maxCols);
    while (out.length < maxCols) out.push('');
    return `| ${out.join(' | ')} |`;
  };

  const lines = [
    padRow(rows[0]),
    `| ${Array(maxCols).fill('---').join(' | ')} |`,
    ...rows.slice(1).map(padRow),
  ];
  const prefix = caption ? `*${caption}*\n\n` : '';
  return `\n\n${prefix}${lines.join('\n')}\n\n`;
}

/**
 * Convert HTML (including ar5iv / arXiv HTML LaTeXML math annotations) to clean Markdown.
 */
export function htmlToMarkdown(rawHtml, { baseUrl = '' } = {}) {
  let html = String(rawHtml ?? '');

  // Strip non-content elements
  html = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, '')
    .replace(/<style\b[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, '')
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  // Extract main article body if full HTML document
  const articleMatch = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)
    || html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)
    || html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  if (articleMatch) {
    html = articleMatch[1];
  }

  // Preserve LaTeX math from MathML <math> blocks (arXiv HTML / ar5iv)
  html = html.replace(/<math\b([^>]*)>([\s\S]*?)<\/math>/gi, (_m, attrs, inner) => {
    const texMatch = inner.match(/<annotation[^>]*encoding=["']application\/x-tex["'][^>]*>([\s\S]*?)<\/annotation>/i);
    const altMatch = attrs.match(/\balttext=["']([^"']+)["']/i);
    const tex = decodeEntities((texMatch ? texMatch[1] : altMatch ? altMatch[1] : stripTags(inner)).trim());
    if (!tex) return '';
    const isDisplay = /display=["']block["']/i.test(attrs);
    return isDisplay ? `\n\n$$\n${tex}\n$$\n\n` : `$${tex}$`;
  });

  // Preserve pre/code blocks with placeholders
  const codeBlocks = [];
  html = html.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, inner) => {
    const langMatch = inner.match(/class=["'][^"']*language-([a-z0-9_+-]+)/i);
    const lang = langMatch ? langMatch[1] : '';
    const code = decodeEntities(inner.replace(/<[^>]+>/g, '')).replace(/^\n+|\n+$/g, '');
    const token = `@@CODEBLOCK_${codeBlocks.length}@@`;
    codeBlocks.push(`\n\n\`\`\`${lang}\n${code}\n\`\`\`\n\n`);
    return token;
  });

  // Inline code
  html = html.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, inner) => {
    const text = decodeEntities(inner.replace(/<[^>]+>/g, '')).trim();
    return text ? `\`${text.replace(/`/g, '\\`')}\`` : '';
  });

  // Headings
  html = html.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl, inner) => {
    const text = stripTags(inner);
    return text ? `\n\n${'#'.repeat(Number(lvl))} ${text}\n\n` : '';
  });

  // Images
  html = html.replace(/<img\b([^>]*)>/gi, (_m, attrs) => {
    const srcMatch = attrs.match(/\b(?:data-original|data-actualsrc|src)=["']([^"']+)["']/i);
    if (!srcMatch) return '';
    let src = decodeEntities(srcMatch[1]);
    if (baseUrl && !/^https?:\/\//i.test(src) && !src.startsWith('data:')) {
      try { src = new URL(src, baseUrl).toString(); } catch { /* keep relative */ }
    }
    const altMatch = attrs.match(/\balt=["']([^"']*)["']/i);
    const alt = decodeEntities(altMatch ? altMatch[1] : '').replace(/[\[\]]/g, '');
    return `![${alt}](${src})`;
  });

  // Links
  html = html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_m, attrs, inner) => {
    const hrefMatch = attrs.match(/\bhref=["']([^"']+)["']/i);
    const text = stripTags(inner);
    if (!hrefMatch) return text;
    let href = decodeEntities(hrefMatch[1]);
    if (baseUrl && !/^(https?:|mailto:|#)/i.test(href)) {
      try { href = new URL(href, baseUrl).toString(); } catch { /* keep */ }
    }
    return text ? `[${text}](${href})` : href;
  });

  // Emphasis & strong
  html = html.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, (_m, inner) => {
    const t = inner.trim();
    return t ? `**${t}**` : '';
  });
  html = html.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, (_m, inner) => {
    const t = inner.trim();
    return t ? `*${t}*` : '';
  });

  // Convert HTML tables to GFM tables with placeholders (handle innermost first)
  const tables = [];
  for (let pass = 0; pass < 4; pass++) {
    let replaced = false;
    html = html.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi, (_m, inner) => {
      replaced = true;
      const mdTable = convertHtmlTable(inner);
      if (!mdTable) return '';
      const token = `@@TABLEBLOCK_${tables.length}@@`;
      tables.push(mdTable);
      return token;
    });
    if (!replaced) break;
  }

  // Blockquotes
  html = html.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner) => {
    const lines = stripTags(inner).split('\n').map((l) => `> ${l.trim()}`);
    return `\n\n${lines.join('\n')}\n\n`;
  });

  // List items & paragraphs
  html = html.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner) => `\n- ${stripTags(inner)}`);
  html = html.replace(/<br\s*\/?>/gi, '\n');
  html = html.replace(/<\/(?:p|div|section|figure|figcaption|tr|ul|ol|table)>/gi, '\n\n');
  html = html.replace(/<\/(?:td|th)>/gi, ' | ');

  // Strip remaining tags & decode entities
  let md = decodeEntities(html.replace(/<[^>]+>/g, ''));

  // Restore code blocks and tables
  md = md.replace(/@@TABLEBLOCK_(\d+)@@/g, (_m, idx) => tables[Number(idx)] || '');
  md = md.replace(/@@CODEBLOCK_(\d+)@@/g, (_m, idx) => codeBlocks[Number(idx)] || '');

  // Normalize whitespace
  md = md
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return md;
}

/**
 * Convert JATS XML (Europe PMC / PMC Open Access) into structured Markdown + extracted metadata.
 */
export function jatsXmlToMarkdown(xml) {
  const src = String(xml ?? '');

  const titleMatch = src.match(/<article-title\b[^>]*>([\s\S]*?)<\/article-title>/i);
  const title = titleMatch ? stripTags(titleMatch[1]) : '';

  const journalMatch = src.match(/<journal-title\b[^>]*>([\s\S]*?)<\/journal-title>/i);
  const journal = journalMatch ? stripTags(journalMatch[1]) : '';

  const doiMatch = src.match(/<article-id[^>]*pub-id-type=["']doi["'][^>]*>([^<]+)<\/article-id>/i);
  const doi = doiMatch ? decodeEntities(doiMatch[1].trim()) : '';

  const pmcMatch = src.match(/<article-id[^>]*pub-id-type=["']pmc["'][^>]*>([^<]+)<\/article-id>/i);
  const pmcid = pmcMatch ? `PMC${pmcMatch[1].replace(/^PMC/i, '').trim()}` : '';

  const yearMatch = src.match(/<pub-date\b[\s\S]*?<year>(\d{4})<\/year>/i);
  const year = yearMatch ? yearMatch[1] : '';

  const authors = [];
  const contribRe = /<contrib[^>]*contrib-type=["']author["'][^>]*>([\s\S]*?)<\/contrib>/gi;
  let cm;
  while ((cm = contribRe.exec(src)) !== null) {
    const surname = cm[1].match(/<surname>([\s\S]*?)<\/surname>/i)?.[1];
    const given = cm[1].match(/<given-names>([\s\S]*?)<\/given-names>/i)?.[1];
    const full = [given ? stripTags(given) : '', surname ? stripTags(surname) : ''].filter(Boolean).join(' ');
    if (full) authors.push(full);
  }

  const parts = [];
  if (title) parts.push(`# ${title}`);

  const abstractMatch = src.match(/<abstract\b[^>]*>([\s\S]*?)<\/abstract>/i);
  if (abstractMatch) {
    const absText = formatJatsFragment(abstractMatch[1]);
    if (absText) parts.push(`## Abstract\n\n${absText}`);
  }

  const bodyMatch = src.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const bodyText = bodyMatch ? formatJatsFragment(bodyMatch[1]) : '';
  const hasBody = Boolean(bodyText && bodyText.trim().length > 0);
  if (hasBody) {
    parts.push(bodyText);
  }

  const references = extractJatsReferences(src);
  if (references.length > 0) {
    const refLines = references.map((ref, idx) => {
      const num = ref.label || String(idx + 1);
      const suffix = ref.doi ? ` (DOI: https://doi.org/${ref.doi})` : ref.pmid ? ` (PMID: ${ref.pmid})` : '';
      return `${idx + 1}. ${num !== String(idx + 1) ? `[${num}] ` : ''}${ref.text}${suffix}`;
    });
    parts.push(`## References\n\n${refLines.join('\n')}`);
  }

  return {
    metadata: { title, journal, doi, pmcid, year, authors },
    references,
    hasBody,
    body: parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim(),
  };
}

function extractJatsReferences(xml) {
  const backMatch = String(xml ?? '').match(/<back\b[^>]*>([\s\S]*?)<\/back>/i);
  const scope = backMatch ? backMatch[1] : String(xml ?? '');
  const refListMatch = scope.match(/<ref-list\b[^>]*>([\s\S]*?)<\/ref-list>/i);
  if (!refListMatch) return [];

  const refs = [];
  const refRe = /<ref\b[^>]*>([\s\S]*?)<\/ref>/gi;
  let m;
  while ((m = refRe.exec(refListMatch[1])) !== null) {
    const block = m[1];
    const labelRaw = block.match(/<label\b[^>]*>([\s\S]*?)<\/label>/i)?.[1];
    const label = labelRaw ? stripTags(labelRaw).replace(/^[[\](]+|[[\]).]+$/g, '').trim() : '';

    const doiRaw = block.match(/<pub-id[^>]*pub-id-type=["']doi["'][^>]*>([\s\S]*?)<\/pub-id>/i)?.[1];
    const doi = doiRaw ? stripTags(doiRaw) : '';
    const pmidRaw = block.match(/<pub-id[^>]*pub-id-type=["']pmid["'][^>]*>([\s\S]*?)<\/pub-id>/i)?.[1];
    const pmid = pmidRaw ? stripTags(pmidRaw) : '';

    const mixedMatch = block.match(/<mixed-citation\b[^>]*>([\s\S]*?)<\/mixed-citation>/i);
    let text = '';
    if (mixedMatch) {
      text = stripTags(mixedMatch[1].replace(/<pub-id\b[\s\S]*?<\/pub-id>/gi, ''));
    } else {
      const elemMatch = block.match(/<element-citation\b[^>]*>([\s\S]*?)<\/element-citation>/i);
      const citeXml = elemMatch ? elemMatch[1] : block.replace(/<label\b[\s\S]*?<\/label>/gi, '');
      const names = [];
      const nameRe = /<name\b[^>]*>([\s\S]*?)<\/name>/gi;
      let nm;
      while ((nm = nameRe.exec(citeXml)) !== null) {
        const sn = nm[1].match(/<surname>([\s\S]*?)<\/surname>/i)?.[1];
        const gn = nm[1].match(/<given-names>([\s\S]*?)<\/given-names>/i)?.[1];
        const full = [sn ? stripTags(sn) : '', gn ? stripTags(gn) : ''].filter(Boolean).join(' ');
        if (full) names.push(full);
      }
      const yr = citeXml.match(/<year>([\s\S]*?)<\/year>/i)?.[1];
      const artTitle = citeXml.match(/<article-title\b[^>]*>([\s\S]*?)<\/article-title>/i)?.[1];
      const source = citeXml.match(/<source\b[^>]*>([\s\S]*?)<\/source>/i)?.[1];
      const vol = citeXml.match(/<volume>([\s\S]*?)<\/volume>/i)?.[1];
      const fpage = citeXml.match(/<fpage>([\s\S]*?)<\/fpage>/i)?.[1];
      const lpage = citeXml.match(/<lpage>([\s\S]*?)<\/lpage>/i)?.[1];
      const pages = fpage && lpage ? `${stripTags(fpage)}-${stripTags(lpage)}` : fpage ? stripTags(fpage) : '';
      const structured = [
        names.length ? `${names.slice(0, 6).join(', ')}${names.length > 6 ? ', et al.' : ''}` : '',
        yr ? `(${stripTags(yr)})` : '',
        artTitle ? `${stripTags(artTitle)}.` : '',
        source ? `*${stripTags(source)}*` : '',
        vol ? `${stripTags(vol)}${pages ? `:${pages}` : ''}` : pages,
      ].filter(Boolean).join(' ').trim();
      text = structured || stripTags(citeXml);
    }

    if (text) {
      refs.push({ label, text, doi, pmid });
    }
  }
  return refs;
}

function formatJatsFragment(xml) {
  let s = String(xml ?? '');
  // Convert TeX math inside JATS
  s = s.replace(/<disp-formula\b[\s\S]*?<tex-math\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/tex-math>[\s\S]*?<\/disp-formula>/gi, (_m, tex) => {
    return `\n\n$$\n${decodeEntities(tex).trim()}\n$$\n\n`;
  });
  s = s.replace(/<inline-formula\b[\s\S]*?<tex-math\b[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/tex-math>[\s\S]*?<\/inline-formula>/gi, (_m, tex) => {
    return `$${decodeEntities(tex).trim()}$`;
  });
  // Section titles
  s = s.replace(/<title\b[^>]*>([\s\S]*?)<\/title>/gi, (_m, inner) => {
    const t = stripTags(inner);
    return t ? `\n\n## ${t}\n\n` : '';
  });
  // Italic / Bold / Inline refs
  s = s.replace(/<bold\b[^>]*>([\s\S]*?)<\/bold>/gi, '**$1**');
  s = s.replace(/<italic\b[^>]*>([\s\S]*?)<\/italic>/gi, '*$1*');
  // Tables inside JATS XML
  const jatsTables = [];
  s = s.replace(/<table\b[^>]*>((?:(?!<table\b)[\s\S])*?)<\/table>/gi, (_m, inner) => {
    const mdTable = convertHtmlTable(inner);
    if (!mdTable) return '';
    const token = `@@JATSTABLE_${jatsTables.length}@@`;
    jatsTables.push(mdTable);
    return token;
  });
  s = s.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_m, inner) => `\n\n${stripTags(inner)}\n\n`);
  s = s.replace(/<list-item\b[^>]*>([\s\S]*?)<\/list-item>/gi, (_m, inner) => `\n- ${stripTags(inner)}`);

  return decodeEntities(s.replace(/<[^>]+>/g, ''))
    .replace(/@@JATSTABLE_(\d+)@@/g, (_m, idx) => jatsTables[Number(idx)] || '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
