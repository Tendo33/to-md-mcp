import test from 'node:test';
import assert from 'node:assert/strict';
import { DOCUMENT_TOKENS, PART_TOKENS, cutAt, estimateTokens, replyText } from '../src/budget.js';
import { loadConfig } from '../src/config.js';
import { indexMarkdownDocument, searchDocumentChunks } from '../src/document-index.js';
import { createMcpServer } from '../src/mcp-server.js';

const CLIENT_LIMIT = 25000;
const formula = (i) => `$$\n\\sum_{i=1}^{N_{${i}}} \\frac{\\partial \\mathcal{L}(\\theta_{i})}{\\partial \\theta_{${i}}} = ${i}\n$$`;
const part = (i) => `## ${i} Part\n\n${`Words about part ${i} and its many details. `.repeat(60)}\n\n${formula(i)}\n\n### ${i}.1 Detail\n\n${formula(i + 1000)}\n\n${'More words here. '.repeat(120)}`;
const PAPER = ['# Long', ...Array.from({ length: 90 }, (_, i) => part(i + 1)), '## Scores', `| Model | Score |\n| --- | --- |\n${Array.from({ length: 2500 }, (_, i) => `| model ${i} | ${i}.5 |`).join('\n')}`].join('\n\n');
const flat = (text) => text.replace(/\s+/g, '');

function server() {
  const bridge = { isConnected: () => true, call: async () => ({ title: 'Long', content: PAPER, filename: 'a.md' }) };
  const config = { ...loadConfig({ flags: { config: '/nonexistent/x.json' }, env: {} }), cacheDir: '' };
  const mcp = createMcpServer({ bridgePool: { getBridge: () => bridge }, config });
  const said = async (name, args) => (await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result.content[0].text;
  return { ...mcp, said };
}

test('no reply about a long paper is larger than a client takes, whatever is called without a limit', async () => {
  assert.ok(estimateTokens(PAPER) > 3 * CLIENT_LIMIT);
  const { said, executeTool } = server();
  const { docId } = await executeTool('inspect_document', { url: '2401.99999' });
  for (const [name, args] of [['inspect_document', {}], ['read_section', { section_id: 'sec-1' }], ['read_section', {}], ['get_equation', {}], ['get_table', {}], ['get_table', { table_index: 1 }], ['search_document', { query: 'details' }]]) {
    const size = estimateTokens(await said(name, { doc_id: docId, ...args }));
    assert.ok(size < PART_TOKENS * 1.2, `${name}: ${size}`);
  }
  const whole = await said('read_url', { url: '2401.99999' });
  assert.ok(estimateTokens(whole) < DOCUMENT_TOKENS * 1.1);
  assert.match(whole, /Not the end\. Go on with read_section \{"doc_id": "snap_\w+", "cursor": \d+\}/);
});

test('read on to the end and nothing is missing or said twice: the text, a table, the equations', async () => {
  const { executeTool } = server();
  const first = await executeTool('read_url', { url: '2401.99999' });
  let text = first.markdown.replace(/\n\n\[Not the end.*$/, '');
  for (let cursor = first.nextCursor; cursor != null;) {
    const next = await executeTool('read_section', { doc_id: first.docId, cursor });
    text += next.markdown;
    cursor = next.nextCursor;
  }
  assert.equal(flat(text), flat(PAPER));

  const rows = [];
  for (let from = 0; from != null;) {
    const { table, nextRow } = await executeTool('get_table', { doc_id: first.docId, table_index: 1, row_offset: from });
    assert.ok(table.markdown.startsWith('| Model | Score |'));
    rows.push(...table.rows);
    from = nextRow;
  }
  assert.equal(rows.length, 2500);
  assert.equal(rows.at(-1)[0], 'model 2499');

  const ids = [];
  for (let offset = 0; offset != null;) {
    const listed = await executeTool('get_equation', { doc_id: first.docId, offset });
    ids.push(...listed.equations.map((e) => e.id));
    offset = listed.nextOffset;
  }
  assert.equal(new Set(ids).size, 180);
  assert.equal((await executeTool('get_equation', { doc_id: first.docId, section_id: 'sec-3' })).matchedCount, 1);
});

test('a larger budget is honoured, and a short document comes whole without a word added', async () => {
  const { executeTool } = server();
  const all = await executeTool('read_url', { url: '2401.99999', max_tokens: 1000000 });
  assert.equal(all.markdown, PAPER);
  assert.equal(all.nextCursor, undefined);
});

test('the outline says what a section brings along', async () => {
  const { executeTool } = server();
  const { outline } = await executeTool('inspect_document', { url: '2401.99999' });
  const [chapter, detail] = [outline.find((s) => s.title === '1 Part'), outline.find((s) => s.title === '1.1 Detail')];
  assert.equal(chapter.withSubsections, chapter.estimatedTokens + detail.estimatedTokens);
  assert.equal(detail.withSubsections, undefined);
});

test('a cut falls between paragraphs, and never inside a character', () => {
  const text = `${'one two three. '.repeat(40)}\n\n${'four five six. '.repeat(40)}`;
  assert.equal(text.slice(0, cutAt(text, estimateTokens(text) * 0.6)), `${'one two three. '.repeat(40)}`);
  const faces = '\u{1F600}'.repeat(500);
  for (const budget of [50, 51, 52, 53]) assert.doesNotMatch(faces.slice(0, cutAt(faces, budget)), /[\ud800-\udbff]$/);
  assert.ok(estimateTokens('\\frac{a}{b}') >= 6);
  const chinese = '中文内容'.repeat(500);
  assert.ok(cutAt(chinese, 800) < 1100); // not 3.5 characters to a token
});

test('a reply says what is wrong with a document, and nothing when nothing is', () => {
  const quality = { complete: true, partial: false, warnings: [], route: 'offline:arxiv_html', integrity: { complete: true }, attempts: [{ ok: true }] };
  assert.equal(JSON.stringify(JSON.parse(replyText({ docId: 'a', quality })).quality), '{"complete":true,"route":"offline:arxiv_html"}');
  const bad = JSON.parse(replyText({ docId: 'a', quality: { ...quality, complete: false, partial: true, warnings: ['Appendix missing'] } })).quality;
  assert.deepEqual([bad.complete, bad.partial, bad.warnings, bad.attempts.length], [false, true, ['Appendix missing'], 1]);
});

test('search finds a word in another form, and the very word first', () => {
  const text = '# T\n\n## A\n\nWe experimented with several studies of matched groups.\n\n## B\n\nAn experiment about one study in a single group was planned.\n\n## C\n\nNothing of the kind.';
  const index = indexMarkdownDocument(text);
  const sections = (query) => searchDocumentChunks(text, index, { query }).map((hit) => hit.sectionTitle);
  assert.deepEqual(sections('experiments').sort(), ['A', 'B']);
  assert.equal(sections('study')[0], 'B');
  assert.equal(sections('studies')[0], 'A');
  assert.deepEqual(searchDocumentChunks(text, index, { query: 'studies' })[0].matchedTerms, ['studies']);
});
