import test from 'node:test';
import assert from 'node:assert/strict';
import { backMatter, childrenOf, joinNote, outsideCode, splitNote } from '../shared/note-parts.js';

const PAPER = `---
title: "# not a heading"
---

# Paper

Lead [^1].

## 1 Method

Text [^2] and a note [^note-4].

\`\`\`sh
# a comment, not a heading
\`\`\`

##### Encoder:

$$
# also math
$$

### 1.1 Data

Rows.

## References

[^1]: First.
[^2]: Second.

[^note-4]: A real author note.
`;

test('splitting and joining everything returns the same text', () => {
  const note = splitNote(PAPER);
  assert.deepEqual(note.parts.map((p) => [p.depth, p.title]), [[0, ''], [0, '1 Method'], [1, 'Encoder:'], [1, '1.1 Data'], [0, 'References']]);
  assert.equal(joinNote(note, new Set(note.parts.map((p) => p.id))), PAPER);
  assert.equal(joinNote(splitNote('no heading at all'), new Set([0])), 'no heading at all');
  assert.deepEqual(splitNote('').parts, []);
});

test('dropping the reference list keeps author notes and leaves no dangling footnotes', () => {
  const note = splitNote(PAPER);
  const back = backMatter(note.parts);
  const kept = new Set(note.parts.map((p) => p.id).filter((id) => !back.has(id)));
  const text = joinNote(note, kept);
  assert.match(text, /Text \[2\] and a note \[\^note-4\]/);
  assert.match(text, /\n\[\^note-4\]: A real author note\.\n$/);
  assert.doesNotMatch(text, /References|\[\^[12]\]/);
  assert.match(text, /^---\ntitle:/);
});

test('entries keep the headings inside their body', () => {
  const answers = '# Q\n\n---\n\n## Ann · 9\n\n**作者**: Ann\n\n## Inside\n\nx\n\n# Loud\n\ny\n\n---\n\n## Bob\n\n**作者**: Bob\n\nz\n';
  const note = splitNote(answers, { isEntry: (body) => /^\s*\*\*作者\*\*/.test(body) });
  assert.deepEqual(note.parts.map((p) => [p.depth, p.title]), [[0, 'Ann · 9'], [1, 'Inside'], [1, 'Loud'], [0, 'Bob']]);
  assert.deepEqual(childrenOf(note.parts, 0), [1, 2]);
  assert.equal(joinNote(note, new Set([0, 1, 2])), answers.slice(0, answers.indexOf('\n\n---\n\n## Bob')) + '\n');
});

test('a note without a title of its own: the opening can be left out', () => {
  const answer = '---\ntitle: A\n---\n\nOpening.\n\n## One\n\nx\n\n## Two\n\ny\n';
  const note = splitNote(answer);
  assert.deepEqual(note.parts.map((p) => p.title), ['', 'One', 'Two']);
  assert.equal(joinNote(note, new Set([2])), '---\ntitle: A\n---\n## Two\n\ny\n');
});

test('a remark above the title does not turn the title into a part', () => {
  const note = splitNote('---\ntitle: "A: b"\n---\n\n> Abstract only\n\n# A: b\n\n## One\n\nx\n');
  assert.deepEqual(note.parts.map((p) => [p.depth, p.title]), [[0, 'One']]);
  assert.match(note.head, /Abstract only[\s\S]*# A: b/);
  assert.deepEqual(splitNote('---\ntitle: Q\n---\n\nOpening.\n\n# Section\n\nx\n').parts.map((p) => p.title), ['', 'Section']);
});

test('a line about the entries stays with the title', () => {
  const list = '# L\n\n> 共导出 1 条内容\n\n---\n\n## 1. A\n\n**作者**: Ann\n\na\n';
  const note = splitNote(list, { isEntry: (body) => /^\s*\*\*作者\*\*/.test(body) });
  assert.deepEqual(note.parts.map((p) => p.title), ['1. A']);
  assert.match(note.head, /共导出/);
});

test('a feed starts with an entry, not with a title', () => {
  const feed = '---\ndate: x\n---\n\n---\n\n# 1. A\n\n**作者**: Ann\n\na\n\n---\n\n# 2. B\n\n**作者**: Bob\n\nb\n';
  const note = splitNote(feed, { isEntry: (body) => /^\s*\*\*作者\*\*/.test(body) });
  assert.deepEqual(note.parts.map((p) => [p.title, p.entry]), [['1. A', true], ['2. B', true]]);
  assert.doesNotMatch(joinNote(note, new Set([1])), /Ann|1\. A/);
});

test('code is never read as headings, math or footnotes, and never rewritten', () => {
  const text = '# T\n\n## A\n\nuse `$$` and `[^x]`\n\n```md\n```js\n# no\n[^x]\n```\n\n## B\n\ny[^x]\n\n## C\n\n[^x]: z\n';
  const note = splitNote(text);
  assert.deepEqual(note.parts.map((p) => p.title), ['A', 'B', 'C']);
  assert.equal(joinNote(note, new Set([0, 1])), text.slice(0, text.indexOf('\n\n## C')).replace('y[^x]', 'y[x]') + '\n');
  assert.equal(outsideCode('a ``b`` c', (prose) => prose.toUpperCase()), 'A ``b`` C');
});

test('headings inside an entry keep their own order', () => {
  const note = splitNote('# Q\n\n## Ann\n\n**作者**: Ann\n\n## Methods\n\nx\n\n### Details\n\ny\n', { isEntry: (body) => /^\s*\*\*作者\*\*/.test(body) });
  assert.deepEqual(note.parts.map((p) => [p.title, p.depth]), [['Ann', 0], ['Methods', 1], ['Details', 2]]);
});

test('brackets that only look like footnotes stay as they are', () => {
  const note = splitNote('# T\n\n## A\n\n$[^{18}\\mathrm{F}]$ and [^1]\n\n## References\n\n[^1]: x\n');
  assert.equal(joinNote(note, new Set([0])), '# T\n\n## A\n\n$[^{18}\\mathrm{F}]$ and [1]\n');
});

test('a lone $$ in a sentence does not swallow the next answers', () => {
  const answer = (n) => `## U${n}\n\n**作者**: U${n}\n\nPID 用 $$ 表示\n\n`;
  assert.deepEqual(splitNote(`# Q\n\n${answer(0)}${answer(1)}${answer(2)}`).parts.map((p) => p.title), ['U0', 'U1', 'U2']);
});

test('main text keeps chapters that merely mention ethics or funding', () => {
  const back = (titles) => backMatter(titles.map((title, id) => ({ id, title, depth: 0 }))).size;
  assert.equal(back(['AI Ethics Principles', 'Machine Ethics', 'Research Funding and Growth', 'Funding and Growth', 'Peer Review at Scale', 'Reference Models']), 0);
  assert.equal(back(['Online Appendix', 'Technical Appendix', 'Internet Appendix B', 'S1 Appendix', 'Electronic supplementary material', 'Ethics Considerations', 'Selected References', 'Funding/Support']), 8);
  assert.equal(back(['Data availability', 'Code availability', 'Data and code availability', 'Availability of data and materials']), 4);
  assert.equal(back(['Data', 'Code generation', 'High availability systems']), 0);
  assert.equal(back(['Supplementary', 'Supplementary Material', 'Supplemental Information', 'Supplementary Data 1', 'Supplementary Table S2', 'B. Supplemental Experiments', 'Supplementary online material']), 7);
  assert.equal(back(['Supplemental oxygen therapy', 'Supplementary motor area', 'Supplementary feeding in infants']), 0);
  assert.equal(back(['The Vermiform Appendix', 'Technical Details', 'Online Learning']), 0);
  assert.equal(back(['7 References', 'A. Appendix', 'Appendix B Proofs', 'Funding', 'Funding Statement', 'Ethics declarations', 'Competing interests', 'Conflict of Interest', 'VII. Acknowledgments', '参考文献', 'References and notes']), 11);
  assert.equal(back(['Contributors', 'Provenance and peer review', 'Patient consent for publication', 'Institutional Review Board Statement', 'Clinical trial number', 'Declaration of generative AI and AI-assisted technologies in the writing process']), 6);
  assert.equal(back(['Contributors to soil health', 'Open access and equity', 'Informed consent in practice', 'Patient and public involvement']), 0);
});

test('an author note with a formula comes along whole', () => {
  const note = '[^note-2]: To make this precise, let\n\n    $$\n    a=b.\n    $$\n\n    Then $b>0$.';
  const parts = splitNote(`# Paper\n\n## 1 Method\n\nText [^note-2].\n\n## References\n\n[^1]: Smith.\n${note}\n[^note-3]: Other.\n`);
  const out = joinNote(parts, new Set([parts.parts[0].id]));
  assert.ok(out.endsWith(`${note}\n`));
  assert.doesNotMatch(out, /Smith|Other/);
});
