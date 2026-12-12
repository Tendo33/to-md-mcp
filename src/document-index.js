/**
 * Zero-dependency Markdown Document Indexer for progressive Agent reading.
 * Extracts section outline, GFM tables, display equations, and references
 * without corrupting fenced code blocks.
 */

import crypto from 'node:crypto';
import { estimateMarkdownStats } from './storage/file-writer.js';

const REFERENCE_HEADING_RE = /^(?:references|bibliography|works cited|参考文献|引用文献|参考资料)\b/i;
const DOI_IN_TEXT_RE = /\b(10\.\d{4,9}\/[^\s),;\]"']+)/i;
const ARXIV_IN_TEXT_RE = /\b(?:arXiv:\s*)?(\d{4}\.\d{4,5}(?:v\d+)?)\b/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s)>\]"']+/i;

/**
 * Compute a stable short document ID from a canonical key or content.
 * @param {string} key
 */
export function computeDocId(key) {
  const hash = crypto.createHash('sha256').update(String(key ?? '')).digest('hex').slice(0, 12);
  return `doc_${hash}`;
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
 */
export function indexMarkdownDocument(markdown) {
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
          caption = prev.replace(/^[*_]+|[*_]+$/g, '').trim();
        }
        break;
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

  // Pass 3: extract references from Reference/Bibliography section
  const references = [];
  const refSection = sections.find((s) => REFERENCE_HEADING_RE.test(s.title));
  if (refSection) {
    const refLines = lines.slice(refSection.startLine + 1, refSection.endLine + 1);
    let current = '';
    const flushRef = () => {
      const cleaned = current.replace(/^\s*(?:\d+[.)]\s*|[-*]\s*|\[\d+\]\s*)/, '').trim();
      current = '';
      if (!cleaned) return;
      const doi = cleaned.match(DOI_IN_TEXT_RE)?.[1]?.replace(/[.,;)]+$/, '') || null;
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
      } else if (/^(?:\d+[.)]\s+|[-*]\s+|\[\d+\]\s+)/.test(t)) {
        flushRef();
        current = t;
      } else {
        current = current ? `${current} ${t}` : t;
      }
    }
    flushRef();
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
 * and respecting a soft token budget.
 */
export function extractSectionMarkdown(markdown, index, {
  sectionId = null,
  heading = null,
  includeSubsections = true,
  maxTokens = null,
} = {}) {
  const sections = index?.sections || [];
  if (sections.length === 0) return null;

  let targetIdx = -1;
  if (sectionId) {
    const wanted = String(sectionId).trim().toLowerCase();
    targetIdx = sections.findIndex((s) => s.id.toLowerCase() === wanted || s.slug === wanted || String(s.index) === wanted);
  }
  if (targetIdx === -1 && heading) {
    const q = String(heading).trim().toLowerCase();
    targetIdx = sections.findIndex((s) => s.title.toLowerCase() === q);
    if (targetIdx === -1) {
      targetIdx = sections.findIndex((s) => s.title.toLowerCase().includes(q));
    }
  }
  if (targetIdx === -1) return null;

  const startSec = sections[targetIdx];
  let endLine = startSec.endLine;
  let lastIncludedIdx = targetIdx;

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
  let content = lines.slice(startSec.startLine, endLine + 1).join('\n').trim();
  let truncatedToBudget = false;
  if (Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0) {
    const maxChars = Math.max(200, Math.floor(Number(maxTokens) * 3.5));
    if (content.length > maxChars) {
      content = `${content.slice(0, maxChars).trimEnd()}\n\n...[truncated to ~${Math.floor(Number(maxTokens))} token budget]`;
      truncatedToBudget = true;
    }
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
    truncatedToBudget,
    nextSectionId: nextSection ? nextSection.id : null,
    nextSectionTitle: nextSection ? nextSection.title : null,
    markdown: content,
  };
}
