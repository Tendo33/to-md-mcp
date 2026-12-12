import test from 'node:test';
import assert from 'node:assert/strict';
import { htmlToMarkdown, jatsXmlToMarkdown } from '../src/offline/markdown-utils.js';

test('htmlToMarkdown renders GFM tables with headers, colspan, inline formatting, and escaped pipes', () => {
  const html = `
    <article>
      <h2>Results</h2>
      <table>
        <caption>Benchmark Summary</caption>
        <thead>
          <tr><th>Model</th><th>Score</th><th>Notes</th></tr>
        </thead>
        <tbody>
          <tr>
            <td><strong>Alpha</strong></td>
            <td><code>94.2</code></td>
            <td>A | B</td>
          </tr>
          <tr>
            <td colspan="2">Combined row</td>
            <td><math alttext="x^2"><annotation encoding="application/x-tex">x^2</annotation></math></td>
          </tr>
        </tbody>
      </table>
    </article>
  `;

  const md = htmlToMarkdown(html);
  assert.match(md, /\*Benchmark Summary\*/);
  assert.match(md, /\| Model \| Score \| Notes \|/);
  assert.match(md, /\| --- \| --- \| --- \|/);
  assert.match(md, /\| \*\*Alpha\*\* \| `94\.2` \| A \\\| B \|/);
  assert.match(md, /\| Combined row \|  \| \$x\^2\$ \|/);
});

test('jatsXmlToMarkdown preserves JATS tables as GFM Markdown', () => {
  const xml = `
    <article>
      <front>
        <article-meta>
          <title-group><article-title>Sample JATS Paper</article-title></title-group>
        </article-meta>
      </front>
      <body>
        <sec>
          <title>Data</title>
          <p>Overview paragraph.</p>
          <table>
            <tr><th>Metric</th><th>Value</th></tr>
            <tr><td>Accuracy</td><td>0.98</td></tr>
          </table>
        </sec>
      </body>
    </article>
  `;

  const { body } = jatsXmlToMarkdown(xml);
  assert.match(body, /## Data/);
  assert.match(body, /\| Metric \| Value \|/);
  assert.match(body, /\| --- \| --- \|/);
  assert.match(body, /\| Accuracy \| 0\.98 \|/);
});
