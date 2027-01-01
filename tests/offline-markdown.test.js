import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { convertOfflineContent, fetchArxivOffline, fetchJournalOffline } from '../src/offline/fallbacks.js';
import { FastXmlDOMParser } from '../src/offline/cores.js';
import { indexMarkdownDocument } from '../src/document-index.js';

const PAPERS = new URL('./fixtures/papers/', import.meta.url);
const atom = (id) => `<feed><entry><id>http://arxiv.org/abs/${id}</id><published>2024-02-28T00:00:00Z</published>
  <title>API title</title><summary>API abstract.</summary><author><name>Ada Lovelace</name></author><author><name>Łukasz K&#225;iser</name></author></entry></feed>`;

/** Serves the fixtures at their public addresses */
async function fixtureFetch(url) {
  const respond = (body, type) => {
    const res = new Response(body, { headers: { 'content-type': type } });
    Object.defineProperty(res, 'url', { value: url });
    return res;
  };
  const id = /(\d{4}\.\d{5}|PMC\d+)/.exec(url)[1];
  if (url.includes('id_list=')) return respond(atom(id), 'application/atom+xml');
  if (url.includes('fullTextXML')) return respond(gunzipSync(fs.readFileSync(new URL(`${id}.xml.gz`, PAPERS))), 'application/xml');
  if (url.startsWith('https://arxiv.org/html/')) return respond(fs.readFileSync(new URL(`${id}.html`, PAPERS)), 'text/html');
  return new Response('', { status: 404 });
}

const comparable = (md) => md.replace(/^exported: .*$/m, 'exported:');

for (const id of ['2305.18290', '2402.18762', '2402.19469', 'PMC4302049', 'PMC7095418', 'PMC8371605']) {
  test(`${id}: offline export matches the extension's`, async () => {
    const paper = id.startsWith('PMC')
      ? await fetchJournalOffline({ kind: 'pmcid', id, raw: id }, {}, { fetchImpl: fixtureFetch })
      : await fetchArxivOffline(id, {}, { fetchImpl: fixtureFetch });
    const expected = new URL(`${id}.md`, PAPERS);
    if (process.env.UPDATE_PAPERS) fs.writeFileSync(expected, comparable(paper.content));
    assert.equal(comparable(paper.content), fs.readFileSync(expected, 'utf8'));

    // Every citation resolves, and the indexer sees the same references
    const defined = new Set([...paper.content.matchAll(/^\[\^([\w-]+)\]: \S/gm)].map((m) => m[1]));
    const cited = [...paper.content.matchAll(/\[\^([\w-]+)\](?!:)/g)].map((m) => m[1]);
    assert.ok(cited.length > 0);
    assert.deepEqual(cited.filter((n) => !defined.has(n)), []);
    const references = [...defined].filter((n) => /^\d+$/.test(n)).length;
    assert.equal(indexMarkdownDocument(paper.content).references.length, references);
  });
}

test('arXiv images resolve against the page the HTML came from, not the abstract page', async () => {
  const { content } = await fetchArxivOffline('2305.18290', {}, { fetchImpl: fixtureFetch });
  const images = [...content.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(images.length > 0);
  images.forEach((src) => assert.match(src, /^https:\/\/arxiv\.org\/html\/2305\.18290/));
});

test('a paper without HTML comes back as an abstract that says so; a busy server is retried', async () => {
  let busy = 0;
  const only = (fallback) => async (url) => (url.includes('id_list=') ? new Response(atom('2401.00001')) : fallback(url));
  const none = await fetchArxivOffline('2401.00001', {}, { fetchImpl: only(() => new Response('', { status: 404 })) });
  assert.equal(none.abstractOnly, true);
  assert.equal(none.partial.reason, 'no_html');
  assert.match(none.content, /API abstract\./);
  await fetchArxivOffline('2401.00001', {}, { fetchImpl: only(() => { busy += 1; return new Response('', { status: 503 }); }) });
  assert.equal(busy, 4); // two sources, two attempts each
  await assert.rejects(fetchArxivOffline('2401.00001', {}, { fetchImpl: async () => new Response('', { status: 404 }) }), /Offline arXiv fetch failed/);
});

test('an abstract-only journal record is marked, and only returned when asked for', async () => {
  const search = JSON.stringify({ resultList: { result: [{ title: 'Paywalled', authorString: 'Lin W, Zhao Q.', pubYear: '2024', journalTitle: 'J Test', doi: '10.1000/x', abstractText: '<h4>Aim</h4>To <i>test</i>.' }] } });
  const target = { kind: 'doi', id: '10.1000/x', raw: '10.1000/x', normalized: 'https://doi.org/10.1000/x' };
  const fetchImpl = async () => new Response(search);
  await assert.rejects(fetchJournalOffline(target, {}, { fetchImpl }), /allow_abstract/);
  const paper = await fetchJournalOffline(target, { allowAbstract: true }, { fetchImpl });
  assert.equal(paper.abstractOnly, true);
  assert.match(paper.content, /^authors: \[Lin W, Zhao Q\]$/m);
  assert.match(paper.content, /^abstract_only: true$/m);
  assert.match(paper.content, /Abstract only \/ 仅摘要/);
});

test('plain web HTML keeps headings, tables, math and code without site-specific rules', () => {
  const { title, content } = convertOfflineContent({
    url: 'https://example.com/a/post',
    authors: 'Ada, Bob',
    content: `<html><head><title>A post</title></head><body><nav>Menu</nav><article><h1>A post</h1><h2>Data</h2>
      <table><thead><tr><th>Model</th><th>Score</th></tr></thead><tbody><tr><td>A | B</td><td><math alttext="x^2"><mi>x</mi></math></td></tr></tbody></table>
      <img src="pic.png" alt="Plot"><pre>price = $5</pre><p>It costs $5 or $6.</p></article></body></html>`,
  });
  assert.equal(title, 'A post');
  assert.match(content, /^---\ntitle: A post\nauthors: \[Ada, Bob\]\n/);
  assert.match(content, /## Data/);
  assert.match(content, /\| A \\\| B \| \$x\^2\$ \|/);
  assert.match(content, /!\[Plot\]\(https:\/\/example\.com\/a\/pic\.png\)/);
  assert.match(content, /price = \$5\n/);
  assert.match(content, /costs \\\$5 or \\\$6/);
  assert.doesNotMatch(content, /Menu/);
});

test('a journal page is read with the rules of its site, and says what the page did not hold', () => {
  const page = (math) => `<html xmlns:xlink="x"><head><title>Tab title</title></head><body><main><h1 class="content-header__title">Neurons</h1><div class="main-content-grid"><section class="article-section"><h2>Results</h2>
    <article xmlns:xlink="x"></article><div class="article-section__body"><p>At ${math} it fires.</p></div></section></div></main></body></html>`;
  const url = 'https://elifesciences.org/articles/95607';
  const whole = convertOfflineContent({ url, content: page('<math><mi>t</mi><mo>=</mo><mn>5</mn></math>') });
  assert.deepEqual([whole.title, whole.source, whole.metadata.doi], ['Neurons', 'journal', '10.7554/eLife.95607']);
  assert.match(whole.content, /## Results[\s\S]*At \$t=5\$ it fires\./);
  assert.deepEqual(whole.integrity, { complete: true, warnings: [] });
  const drawn = convertOfflineContent({ url, content: page('<mjx-container class="MathJax" jax="CHTML"><mjx-math><mjx-c>t</mjx-c></mjx-math></mjx-container>') });
  assert.equal(drawn.integrity.complete, false);
  assert.match(drawn.integrity.warnings[0], /^1 formula\(s\) could not be read/);
  // A page with no article text on it still goes through the general rules
  assert.match(convertOfflineContent({ url, content: '<html><body><p>Not found here</p></body></html>' }).content, /Not found here/);
});

test('saved Zhihu HTML uses the extension rules for title, author, math and code', () => {
  const { title, content, filename } = convertOfflineContent({
    format: 'zhihu_html',
    url: 'https://zhuanlan.zhihu.com/p/999',
    frontMatterStyle: 'obsidian',
    content: `<h1 class="Post-Title">离线转换文章</h1><div class="AuthorInfo"><span class="AuthorInfo-name">测试者</span></div>
      <div class="Post-RichText"><p>公式 <span class="ztext-math" data-tex="E=mc^2">E=mc^2</span></p><pre><code class="language-js">f(1);</code></pre></div>`,
  });
  assert.deepEqual([title, filename], ['离线转换文章', '离线转换文章.md']);
  assert.match(content, /测试者/);
  assert.match(content, /\$E=mc\^2\$/);
  assert.match(content, /```js\nf\(1\);\n```/);
});

test('the JATS XML parser resolves prefixes and internal entities, and rejects malformed input', () => {
  const parse = (xml) => new FastXmlDOMParser().parseFromString(xml);
  const doc = parse(`<!DOCTYPE article [<!ENTITY lab "Lab &amp; Co">]>
    <article xmlns:xl="http://www.w3.org/1999/xlink"><graphic xl:href="f1.jpg"/><p>&lab; &#945;<![CDATA[<x>]]></p></article>`);
  const [graphic, p] = doc.documentElement.childNodes.filter((n) => n.nodeType === 1);
  assert.equal(graphic.getAttributeNS('http://www.w3.org/1999/xlink', 'href'), 'f1.jpg');
  assert.equal(p.textContent, 'Lab & Co α<x>');
  for (const bad of ['<article><p></article>', '<article a=1/>', '<article></article><article/>', 'text']) {
    assert.equal(parse(bad).getElementsByTagName('parsererror').length, 1, bad);
  }
});

test('a page with a canvas on it converts offline', () => {
  const html = `<html><head><title>A title</title></head><body><article><h1>A title</h1><h2>Results</h2><p>${'Words that matter. '.repeat(40)}</p><canvas id="chart"></canvas><p>After the chart.</p></article></body></html>`;
  assert.match(convertOfflineContent({ content: html, url: 'https://www.mdpi.com/2227-7390/11/12/2608' }).content, /Words that matter[\s\S]*After the chart/);
});
