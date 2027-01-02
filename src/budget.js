/**
 * How much text an AI client takes in one reply, and where to cut what is longer.
 * Clients refuse or hide replies above a limit of their own (Claude Code: 25,000 tokens), so a reply stays below it
 * unless more is asked for, and always says where to go on.
 */

/** A section, a table, a list */
export const PART_TOKENS = 10000;
/** A whole document */
export const DOCUMENT_TOKENS = 18000;

const PIECE = /[A-Za-z]+|\d+|[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]|[^\sA-Za-z\d\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uf900-\ufaff]+|\n+| {2,}/g;

/** About what a tokenizer makes of it. Counting words misses most of a formula: \frac{a}{b} is one word and eight tokens */
export function estimateTokens(text) {
  let sum = 0;
  for (const [piece] of String(text ?? '').matchAll(PIECE)) {
    const first = piece.charCodeAt(0);
    const { length } = piece;
    if (first === 10 || first === 32) sum += 1;
    else if (first >= 48 && first <= 57) sum += Math.ceil(length / 3);
    else if (/[A-Za-z]/.test(piece[0])) sum += length <= 7 ? 1 : Math.ceil(length / 5);
    else if (first >= 0x3040 && length === 1) sum += 0.8;
    else sum += Math.ceil(length / 1.7);
  }
  return Math.max(1, Math.round(sum));
}

/** The budget that was asked for; `fallback` when nothing usable was */
export function readBudget(value, fallback) {
  const wanted = Number(value);
  return value != null && Number.isFinite(wanted) && wanted > 0 ? wanted : fallback;
}

/**
 * The longest beginning of `text` within `budget`, cut between paragraphs if there is one to cut at, else between lines, else anywhere.
 * @returns {number} where it ends; `text.length` when all of it fits
 */
export function cutAt(text, budget) {
  if (text.length <= budget || estimateTokens(text) <= budget) return text.length;
  let low = 1;
  let high = text.length;
  while (high - low > 40) {
    const middle = (low + high) >> 1;
    if (estimateTokens(text.slice(0, middle)) <= budget) low = middle; else high = middle;
  }
  for (const gap of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(gap, low);
    if (at >= low * 0.6) return at;
  }
  const code = text.charCodeAt(low - 1);
  return code >= 0xd800 && code <= 0xdbff ? low + 1 : low; // not between the halves of one character
}

/** One item to a line: readable without the tokens that indenting costs */
const lines = (items) => (items.length ? `[\n${items.map((item) => JSON.stringify(item, (_, value) => value ?? undefined)).join(',\n')}\n]` : '[]');

/** What is wrong with it, and nothing when nothing is */
function shortQuality(quality) {
  const { complete, route, integrity, attempts, ...rest } = quality;
  const said = Object.fromEntries(Object.entries(rest).filter(([, value]) => (Array.isArray(value) ? value.length : value)));
  return { complete, route, ...said, ...(complete ? {} : { integrity: integrity || undefined, attempts }) };
}

/** A tool's result as the text an AI reads: no indenting, no second name for the same thing, Markdown as it is */
export function replyText(output) {
  if (typeof output === 'string') return output;
  if (!output || typeof output !== 'object') return JSON.stringify(output) ?? '';
  const { markdown, snapshotId, documentId, table, ...facts } = output;
  const body = typeof markdown === 'string' ? markdown : table?.markdown;
  if (snapshotId && !facts.docId) facts.docId = snapshotId;
  if (facts.quality) facts.quality = shortQuality(facts.quality);
  if (table) {
    const { rows, markdown: _own, startLine, endLine, headers, ...about } = table;
    facts.table = about;
  }
  const said = Object.entries(facts)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${JSON.stringify(key)}: ${Array.isArray(value) ? lines(value) : JSON.stringify(value)}`);
  return `{\n${said.join(',\n')}\n}${typeof body === 'string' ? `\n\n${body}` : ''}`;
}
