/**
 * Zero-dependency Markdown Document Indexer for progressive Agent reading.
 * Extracts section outline, GFM tables, display equations, and references
 * without corrupting fenced code blocks.
 */

import crypto from 'node:crypto';
import { cutAt, readBudget } from './budget.js';
import { normalizeDoiToken } from './router.js';
import { estimateMarkdownStats } from './storage/file-writer.js';

const REFERENCE_HEADING_RE = /^(?:(?:references|bibliography|works cited)\b|参考文献|引用文献|参考资料)/i;
const DOI_IN_TEXT_RE = /\b(10\.\d{4,9}\/[^\s,;\]"'<>]+)/i;
const ARXIV_IN_TEXT_RE = /\b(?:arXiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)\b/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s)>\]"']+/i;

/**
 * Compute a stable short logical document ID from a canonical key.
 * @param {string} key
 */
export function computeDocId(key) {
  const hash = crypto.createHash('sha256').update(String(key ?? '')).digest('hex').slice(0, 12);
  return `doc_${hash}`;
}

/**
 * Compute an immutable content-addressed snapshot ID from Markdown content + canonical
 * document identity metadata so identical-body documents from different targets never collide.
 * @param {string} markdown
 * @param {{ key?: string, source?: string, url?: string, route?: string, abstractOnly?: boolean } | null} [identity]
 */
export function computeSnapshotId(markdown, identity = null) {
  const hash = crypto.createHash('sha256');
  if (identity && typeof identity === 'object') {
    hash.update(JSON.stringify({
      key: String(identity.key || ''),
      source: String(identity.source || ''),
      url: String(identity.url || ''),
      route: String(identity.route || ''),
      abstractOnly: Boolean(identity.abstractOnly),
    }));
    hash.update('\0');
  }
  hash.update(String(markdown ?? ''));
  return `snap_${hash.digest('hex').slice(0, 12)}`;
}

function splitFrontMatter(markdown) {
  const text = String(markdown ?? '');
  if (!text.startsWith('---\n') && !text.startsWith('---\r\n')) {
    return { frontMatter: {}, bodyStartLine: 0, lines: text.split(/\r?\n/) };
  }
  const lines = text.split(/\r?\n/);
  let endIdx = -1;
  for (let i = 1; i < Math.min(lines.length, 120); i += 1) {
    if (lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }
  if (endIdx === -1) {
    return { frontMatter: {}, bodyStartLine: 0, lines };
  }
  const fm = {};
  for (let i = 1; i < endIdx; i += 1) {
    const m = lines[i].match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (m && m[2]) {
      fm[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
    }
  }
  return { frontMatter: fm, bodyStartLine: endIdx + 1, lines };
}

function parseTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  // Split on unescaped pipes
  const cells = [];
  let cur = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i += 1;
    } else if (trimmed[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += trimmed[i];
    }
  }
  cells.push(cur.trim());
  return cells;
}

function isTableSeparatorLine(line) {
  const t = line.trim();
  if (!t.includes('|') || !t.includes('-')) return false;
  const cells = parseTableRow(t);
  return cells.length >= 1 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function slugifyHeading(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/[`*_~[\]()]/g, '')
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'section';
}

/**
 * Index a Markdown document into sections, tables, display equations, and references.
 * @param {string} markdown
 * @param {{ structuredReferences?: Array<{ index: number, text: string, doi?: string | null, arxivId?: string | null, url?: string | null }> | null }} [options]
 */
export function indexMarkdownDocument(markdown, { structuredReferences = null } = {}) {
  const text = String(markdown ?? '');
  const { frontMatter, bodyStartLine, lines } = splitFrontMatter(text);
  const totalLines = lines.length;

  const headings = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  // Pass 1: find headings outside fenced code blocks
  for (let i = bodyStartLine; i < totalLines; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    const hMatch = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hMatch) {
      headings.push({
        level: hMatch[1].length,
        title: hMatch[2].trim(),
        line: i,
      });
    }
  }

  // Build sections list (including preamble if content precedes first heading)
  const sections = [];
  if (headings.length === 0) {
    const bodyText = lines.slice(bodyStartLine).join('\n').trim();
    const st = estimateMarkdownStats(bodyText);
    sections.push({
      id: 'sec-1',
      index: 1,
      level: 1,
      title: frontMatter.title || 'Document',
      slug: 'document',
      startLine: bodyStartLine,
      endLine: Math.max(bodyStartLine, totalLines - 1),
      charCount: bodyText.length,
      estimatedTokens: st.estimatedTokens,
      preview: bodyText.replace(/\s+/g, ' ').slice(0, 160),
    });
  } else {
    if (headings[0].line > bodyStartLine) {
      const preText = lines.slice(bodyStartLine, headings[0].line).join('\n').trim();
      if (preText) {
        const st = estimateMarkdownStats(preText);
        sections.push({
          id: 'sec-0',
          index: 0,
          level: 0,
          title: 'Preamble',
          slug: 'preamble',
          startLine: bodyStartLine,
          endLine: headings[0].line - 1,
          charCount: preText.length,
          estimatedTokens: st.estimatedTokens,
          preview: preText.replace(/\s+/g, ' ').slice(0, 160),
        });
      }
    }
    for (let h = 0; h < headings.length; h += 1) {
      const cur = headings[h];
      const endLine = h + 1 < headings.length ? headings[h + 1].line - 1 : totalLines - 1;
      const sliceText = lines.slice(cur.line, endLine + 1).join('\n').trim();
      const bodyOnly = lines.slice(cur.line + 1, endLine + 1).join('\n').trim();
      const st = estimateMarkdownStats(sliceText);
      const secIndex = h + 1;
      sections.push({
        id: `sec-${secIndex}`,
        index: secIndex,
        level: cur.level,
        title: cur.title,
        slug: slugifyHeading(cur.title),
        startLine: cur.line,
        endLine,
        charCount: sliceText.length,
        estimatedTokens: st.estimatedTokens,
        preview: bodyOnly.replace(/\s+/g, ' ').slice(0, 160),
      });
    }
  }

  function sectionIdForLine(lineNo) {
    let chosen = sections[0]?.id || 'sec-1';
    for (const s of sections) {
      if (lineNo >= s.startLine && lineNo <= s.endLine) {
        chosen = s.id;
        break;
      }
    }
    return chosen;
  }

  // Pass 2: extract GFM tables and display equations outside fenced code blocks
  const tables = [];
  const equations = [];
  inFence = false;
  fenceChar = '';
  fenceLen = 0;

  for (let i = bodyStartLine; i < totalLines; i += 1) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;

    // Display equation block $$ ... $$
    const trimmed = line.trim();
    if (trimmed.startsWith('$$')) {
      const sectionId = sectionIdForLine(i);
      if (trimmed.length > 4 && trimmed.endsWith('$$')) {
        const tex = trimmed.slice(2, -2).trim();
        if (tex) {
          equations.push({
            id: `eq-${equations.length + 1}`,
            index: equations.length + 1,
            sectionId,
            startLine: i,
            endLine: i,
            tex,
          });
        }
        continue;
      }
      let j = i + 1;
      while (j < totalLines && !lines[j].trim().endsWith('$$')) {
        j += 1;
      }
      if (j < totalLines) {
        const rawBlock = lines.slice(i, j + 1).join('\n').trim();
        const tex = rawBlock.replace(/^\$\$/, '').replace(/\$\$$/, '').trim();
        if (tex) {
          equations.push({
            id: `eq-${equations.length + 1}`,
            index: equations.length + 1,
            sectionId,
            startLine: i,
            endLine: j,
            tex,
          });
        }
        i = j;
        continue;
      }
    }

    // GFM table detection: header line + separator line
    if (i + 1 < totalLines && line.includes('|') && isTableSeparatorLine(lines[i + 1])) {
      const headers = parseTableRow(line);
      const rows = [];
      let j = i + 2;
      while (j < totalLines && lines[j].trim().includes('|') && !lines[j].trim().startsWith('#')) {
        rows.push(parseTableRow(lines[j]));
        j += 1;
      }
      // Check preceding non-empty line for italic caption `*Table 1: ...*`
      let caption = '';
      for (let k = i - 1; k >= Math.max(bodyStartLine, i - 3); k -= 1) {
        const prev = lines[k].trim();
        if (!prev) continue;
        if (/^(?:\*[^*]+\*|_[^_]+_|\*\*Table\b.*)$/i.test(prev) || /^Table\s+\d+/i.test(prev)) {
          caption = prev.replace(/\*\*/g, '').replace(/^[*_]+|[*_]+$/g, '').trim();
        }
        break;
      }
      // arXiv papers often put the caption below the table
      if (!caption) {
        const next = lines.slice(j, j + 3).map((l) => l.trim()).find(Boolean) || '';
        if (/^\*\*Table\s/i.test(next)) caption = next.replace(/\*\*/g, '').trim();
      }
      tables.push({
        id: `tbl-${tables.length + 1}`,
        index: tables.length + 1,
        sectionId: sectionIdForLine(i),
        startLine: i,
        endLine: j - 1,
        caption,
        headers,
        rowCount: rows.length,
        rows,
        markdown: lines.slice(i, j).join('\n'),
      });
      i = j - 1;
    }
  }

  // Pass 3: prefer pre-parsed structured references (e.g. JATS <ref-list>), else parse Markdown Reference section
  const references = [];
  if (Array.isArray(structuredReferences) && structuredReferences.length > 0) {
    for (let i = 0; i < structuredReferences.length; i += 1) {
      const r = structuredReferences[i];
      if (!r?.text) continue;
      references.push({
        index: references.length + 1,
        text: String(r.text),
        doi: r.doi ? normalizeDoiToken(r.doi) : null,
        arxivId: r.arxivId || null,
        url: r.url || (r.doi ? `https://doi.org/${normalizeDoiToken(r.doi)}` : null),
      });
    }
  } else {
    const refSection = sections.find((s) => REFERENCE_HEADING_RE.test(s.title));
    if (refSection) {
      const refLines = lines.slice(refSection.startLine + 1, refSection.endLine + 1);
      let current = '';
      const flushRef = () => {
        const cleaned = current.replace(/^\s*(?:\d+[.)]\s*|[-*]\s*|\[\^?\d+\]:?\s*)/, '').replace(/\\([_*[\]<>~`$#])/g, '$1').trim();
        current = '';
        if (!cleaned) return;
        const doiRaw = cleaned.match(DOI_IN_TEXT_RE)?.[1] || '';
        const doi = doiRaw ? normalizeDoiToken(doiRaw) : null;
        const arxivId = cleaned.match(ARXIV_IN_TEXT_RE)?.[1] || null;
        const url = cleaned.match(URL_IN_TEXT_RE)?.[0]?.replace(/[.,;)]+$/, '') || null;
        references.push({
          index: references.length + 1,
          text: cleaned,
          doi,
          arxivId,
          url,
        });
      };
      for (const rawLine of refLines) {
        const t = rawLine.trim();
        if (!t) {
          flushRef();
        } else if (/^\[\^note-/.test(t)) {
          flushRef(); // an author's or paper's own footnote, not a reference
          break;
        } else if (/^(?:\d+[.)]\s+|[-*]\s+|\[\^?\d+\]:?\s+)/.test(t)) {
          flushRef();
          current = t;
        } else {
          current = current ? `${current} ${t}` : t;
        }
      }
      flushRef();
    }
  }

  const fullStats = estimateMarkdownStats(text);
  return {
    frontMatter,
    stats: {
      totalChars: text.length,
      totalLines,
      estimatedTokens: fullStats.estimatedTokens,
      readingMinutes: fullStats.readingMinutes,
      sectionCount: sections.length,
      tableCount: tables.length,
      equationCount: equations.length,
      referenceCount: references.length,
    },
    sections,
    tables,
    equations,
    references,
  };
}

/**
 * Extract a section's Markdown text from a document, optionally including subsections
 * and respecting a resumable cursor + soft token budget. Without a section or a heading it is the whole document.
 */
export function extractSectionMarkdown(markdown, index, {
  sectionId = null,
  heading = null,
  includeSubsections = true,
  maxTokens = null,
  cursor = 0,
  exactIdOnly = false,
} = {}) {
  const sections = index?.sections || [];
  if (sections.length === 0) return null;

  let targetIdx = -1;
  if (sectionId) {
    const wanted = String(sectionId).trim().toLowerCase();
    // Always prefer exact canonical section ID first so a heading titled "sec-2" cannot shadow section #2
    targetIdx = sections.findIndex((s) => s.id.toLowerCase() === wanted);
    if (targetIdx === -1 && !exactIdOnly) {
      targetIdx = sections.findIndex((s) => s.slug === wanted || String(s.index) === wanted);
    }
  }
  if (targetIdx === -1 && heading) {
    const q = String(heading).trim().toLowerCase();
    targetIdx = sections.findIndex((s) => s.title.toLowerCase() === q);
    if (targetIdx === -1) {
      targetIdx = sections.findIndex((s) => s.title.toLowerCase().includes(q));
    }
  }
  const whole = !sectionId && !heading;
  if (targetIdx === -1 && !whole) return null;

  const startSec = whole ? { id: 'document', index: 0, level: 0, title: index.frontMatter?.title || sections.find((s) => s.level)?.title || '', startLine: 0, endLine: index.stats.totalLines - 1 } : sections[targetIdx];
  let endLine = startSec.endLine;
  let lastIncludedIdx = whole ? sections.length - 1 : targetIdx;

  if (includeSubsections && startSec.level > 0) {
    for (let i = targetIdx + 1; i < sections.length; i += 1) {
      if (sections[i].level > startSec.level) {
        endLine = sections[i].endLine;
        lastIncludedIdx = i;
      } else {
        break;
      }
    }
  }

  const lines = String(markdown ?? '').split(/\r?\n/);
  const fullContent = lines.slice(startSec.startLine, endLine + 1).join('\n').trim();
  const startOffset = Math.max(0, Math.min(fullContent.length, Number.parseInt(String(cursor ?? 0), 10) || 0));

  let content = fullContent.slice(startOffset);
  let truncatedToBudget = false;
  let nextCursor = null;
  let hasMore = false;

  const splitAt = cutAt(content, readBudget(maxTokens, Infinity));
  if (splitAt < content.length) {
    nextCursor = startOffset + splitAt;
    while (/\s/.test(fullContent[nextCursor] || '')) nextCursor += 1;
    content = content.slice(0, splitAt).trimEnd();
    hasMore = nextCursor < fullContent.length;
    if (!hasMore) nextCursor = null;
    truncatedToBudget = hasMore;
  }

  const nextSection = sections[lastIncludedIdx + 1] || null;
  const stats = estimateMarkdownStats(content);
  return {
    section: {
      id: startSec.id,
      index: startSec.index,
      level: startSec.level,
      title: startSec.title,
      startLine: startSec.startLine,
      endLine,
      estimatedTokens: stats.estimatedTokens,
    },
    cursor: startOffset,
    nextCursor,
    hasMore,
    remainingChars: hasMore && nextCursor !== null ? Math.max(0, fullContent.length - nextCursor) : 0,
    truncatedToBudget,
    nextSectionId: nextSection ? nextSection.id : null,
    nextSectionTitle: nextSection ? nextSection.title : null,
    markdown: content,
  };
}

/** One form for "experiment", "experiments", "experimented": a question rarely uses the word as the paper has it */
function stem(word) {
  if (word.length < 4 || !/^[a-z]+$/.test(word)) return word;
  let w = word;
  if (/(?:ss|sh|ch|x|z)es$/.test(w)) w = w.slice(0, -2);
  else if (/ies$/.test(w)) w = `${w.slice(0, -3)}y`;
  else if (/[^sui]s$/.test(w)) w = w.slice(0, -1);
  const root = w.replace(/(?:ed|ing)$/, '');
  if (root !== w && root.length >= 3 && /[aeiouy]/.test(root)) w = root.replace(/([^aeioulsz])\1$/, '$1');
  return w.length > 3 ? w.replace(/e$/, '').replace(/([^aeiou])y$/, '$1i') : w;
}

/**
 * Tokenize mixed English/CJK text for BM25 search:
 * - Lowercased Latin/alphanumeric words (>= 2 chars, plus single-digit numbers), without their endings
 *   (`asWritten`, if given, is told which words each one stands for)
 * - CJK unigrams AND adjacent CJK bigrams so Chinese phrases match accurately
 */
function tokenizeForSearch(text, asWritten = new Map()) {
  const s = String(text ?? '').toLowerCase();
  const tokens = [];
  const wordRe = /[a-z0-9]+(?:[-_][a-z0-9]+)*/g;
  let wm;
  while ((wm = wordRe.exec(s)) !== null) {
    if (wm[0].length >= 2 || /^\d$/.test(wm[0])) {
      const token = stem(wm[0]);
      tokens.push(token);
      if (!asWritten.has(token)) asWritten.set(token, new Set());
      asWritten.get(token).add(wm[0]);
    }
  }
  const cjkRe = /[\u4e00-\u9fff]+/g;
  let cm;
  while ((cm = cjkRe.exec(s)) !== null) {
    const run = cm[0];
    for (let i = 0; i < run.length; i += 1) {
      tokens.push(run[i]);
      if (i + 1 < run.length) tokens.push(run.slice(i, i + 2));
    }
  }
  return tokens;
}

/**
 * BM25-ranked in-document search across section-tagged paragraph/code/table blocks.
 * Returns top matching blocks with exact `sectionId` and `cursor` offset for instant
 * follow-up reading via `read_section`.
 */
export function searchDocumentChunks(markdown, index, {
  query = '',
  maxResults = 8,
  maxSnippetChars = 420,
} = {}) {
  const qRaw = String(query ?? '').trim();
  const qWords = new Map();
  const qTerms = Array.from(new Set(tokenizeForSearch(qRaw, qWords)));
  if (!qRaw || qTerms.length === 0) return [];

  const sections = index?.sections || [];
  if (sections.length === 0) return [];

  const lines = String(markdown ?? '').split(/\r?\n/);
  const blocks = [];

  for (const sec of sections) {
    const secLines = lines.slice(sec.startLine, sec.endLine + 1);
    const fullSecText = secLines.join('\n').trim();
    // Split section into paragraph/fenced blocks while tracking exact monotonic char offsets
    let blockStart = 0;
    let searchFrom = 0;
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    const flushBlock = (endIdx) => {
      if (endIdx < blockStart) return;
      const chunkText = secLines.slice(blockStart, endIdx + 1).join('\n').trim();
      if (!chunkText) return;
      const foundAt = fullSecText.indexOf(chunkText, searchFrom);
      const cursorPos = foundAt >= 0 ? foundAt : Math.max(0, fullSecText.indexOf(chunkText));
      if (foundAt >= 0) searchFrom = foundAt + chunkText.length;
      const words = new Map();
      const tokens = tokenizeForSearch(chunkText, words);
      if (tokens.length === 0) return;
      const tf = new Map();
      for (const tok of tokens) tf.set(tok, (tf.get(tok) || 0) + 1);
      blocks.push({
        sectionId: sec.id,
        sectionTitle: sec.title,
        startLine: sec.startLine + blockStart,
        endLine: sec.startLine + endIdx,
        cursor: cursorPos,
        text: chunkText,
        len: tokens.length,
        tf,
        words,
      });
    };

    for (let i = 0; i < secLines.length; i += 1) {
      const line = secLines[i];
      const fm = line.match(/^\s*(`{3,}|~{3,})/);
      if (fm) {
        const marker = fm[1];
        if (!inFence) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
          inFence = false;
        }
        continue;
      }
      if (!inFence && line.trim() === '') {
        flushBlock(i - 1);
        blockStart = i + 1;
      }
    }
    flushBlock(secLines.length - 1);
  }

  if (blocks.length === 0) return [];

  const N = blocks.length;
  const avgLen = blocks.reduce((sum, b) => sum + b.len, 0) / N;
  const df = new Map();
  for (const term of qTerms) {
    let count = 0;
    for (const b of blocks) if (b.tf.has(term)) count += 1;
    df.set(term, count);
  }

  const k1 = 1.2;
  const bParam = 0.75;
  const qLower = qRaw.toLowerCase();
  const scored = [];

  for (const blk of blocks) {
    let score = 0;
    const matchedTerms = [];
    for (const term of qTerms) {
      const freq = blk.tf.get(term) || 0;
      if (freq === 0) continue;
      const asked = qWords.get(term);
      matchedTerms.push(asked ? [...asked][0] : term);
      const docFreq = df.get(term) || 0;
      const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
      const num = freq * (k1 + 1);
      const den = freq + k1 * (1 - bParam + bParam * (blk.len / Math.max(1, avgLen)));
      score += idf * (num / den);
      if (asked && [...asked].some((word) => blk.words.get(term).has(word))) score += idf * 0.3; // the very word
    }
    if (score <= 0) continue;
    // Exact phrase boost
    if (blk.text.toLowerCase().includes(qLower)) score *= 1.35;
    // Heading relevance bonus
    if (blk.sectionTitle.toLowerCase().includes(qLower)) score += 0.5;

    const snippet = blk.text.length > maxSnippetChars
      ? `${blk.text.slice(0, maxSnippetChars).trimEnd()}…`
      : blk.text;
    scored.push({
      score: Math.round(score * 1000) / 1000,
      sectionId: blk.sectionId,
      sectionTitle: blk.sectionTitle,
      startLine: blk.startLine,
      endLine: blk.endLine,
      cursor: blk.cursor,
      matchedTerms,
      snippet,
    });
  }

  scored.sort((a, b) => b.score - a.score || a.startLine - b.startLine);
  const limit = Math.max(1, Math.min(25, Number(maxResults) || 8));
  return scored.slice(0, limit).map((item, i) => ({ rank: i + 1, ...item }));
}
