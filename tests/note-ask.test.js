import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASKS, PRESETS, askText, leftOut, partsFor, rolesOf } from '../shared/note-ask.js';
import { joinNote, splitNote } from '../shared/note-parts.js';

const long = (words) => `${words}. ${'Filler text about nothing in particular. '.repeat(500)}`;
const PAPER = splitNote([
  '# A paper', '## Abstract', 'Short.', '## 1 Introduction', long('We begin'),
  '## 2 Method', 'Two steps.', '### 2.1 Reward model', long('The reward model'), '### 2.2 Accuracy of the solver', long('Solver'),
  '## 3 Experiments', long('We test'), '### 3.1 Knot theory', long('Signature of knots'),
  '## 4 Limitations', long('It is slow'), '## References', long('[1] Someone'),
  '## Appendix A Training details', long('Learning rate 1e-4, batch size 64'), '## Appendix B More pictures', long('Pictures of knots'),
].join('\n\n'));
const names = (kept) => PAPER.parts.filter((part) => kept.has(part.id)).map((part) => part.title);

test('a method subsection stays method, whatever words its heading has', () => {
  const { roles } = rolesOf(PAPER.parts);
  assert.ok(roles.get(PAPER.parts.find((part) => /Accuracy/.test(part.title)).id).has('method'));
});

test('ready-made questions bring the sections they need and never the references', () => {
  const redo = names(partsFor(PAPER, { preset: 'redo' }).kept);
  for (const title of ['2 Method', '2.1 Reward model', '2.2 Accuracy of the solver', 'Appendix A Training details']) assert.ok(redo.includes(title), title);
  const trust = names(partsFor(PAPER, { preset: 'trust' }).kept);
  for (const title of ['3 Experiments', '3.1 Knot theory', '4 Limitations']) assert.ok(trust.includes(title), title);
  assert.ok(!trust.includes('2.1 Reward model'));
  for (const preset of ASKS.paper) assert.ok(!names(partsFor(PAPER, { preset }).kept).includes('References'));
});

test('a PDF: an abstract without a heading counts as the abstract, supplementary files as back matter', () => {
  const pdf = splitNote(['# T', long('We show that it works'), '## 1 Introduction', long('x'), '## 2 Results', long('y'), '## 3 Discussion', long('z'), '## Supplementary material', long('Table S1'), '## References', long('r')].join('\n\n'));
  const { roles } = rolesOf(pdf.parts);
  const of = (title) => [...roles.get(pdf.parts.find((part) => part.title === title).id)];
  assert.deepEqual(of(''), ['lead', 'abstract']);
  assert.deepEqual(of('Supplementary material'), ['admin']);
});

test('own words find their section, also when a Chinese question meets an English paper', () => {
  const { kept, sure } = partsFor(PAPER, { question: '奖励模型是怎么训练的？' });
  assert.ok(sure);
  assert.ok(names(kept).includes('2.1 Reward model') && names(kept).includes('2 Method'));
  assert.ok(!names(kept).includes('4 Limitations'));
});

test('a paper of ordinary length goes along whole; where the data is and who paid comes with a question of one\'s own', () => {
  const text = (n) => 'Filler text about nothing in particular. '.repeat(n);
  const paper = (n) => splitNote(['# T', '## Abstract', 'Short.', '## 1 Method', text(n), '## 2 Results', text(n), '## 3 Discussion', text(n), '## Data availability', 'On Zenodo.', '## References', text(20)].join('\n\n'));
  const titles = ({ parts }, by) => { const { kept } = partsFor({ parts }, by); return parts.filter((part) => kept.has(part.id)).map((part) => part.title); };
  assert.ok(titles(paper(400), { preset: 'redo' }).includes('2 Results'));
  for (const n of [400, 900]) {
    assert.ok(titles(paper(n), { question: 'Where can I download it?' }).includes('Data availability'));
    assert.ok(titles(paper(n), { preset: 'redo' }).includes('Data availability'));
    assert.ok(!titles(paper(n), { preset: 'trust' }).includes('Data availability'));
  }
});

test('the core idea of a paper whose headings are its findings: those the abstract speaks of', () => {
  const filler = 'Filler text about nothing in particular. ';
  const paper = splitNote(['# T', '## Abstract', 'Inhibitory input onto engram neurons rises and explains the forgetting.', '## Introduction', filler.repeat(600), '## Results', 'Below.',
    '### Engram neurons receive more input', `Inhibitory input onto engram neurons rises, which explains the forgetting. ${filler.repeat(100)}`, '### Body weight is unchanged', filler.repeat(600), '## Discussion', filler.repeat(600), '## References', filler.repeat(50)].join('\n\n'));
  const { kept } = partsFor(paper, { preset: 'core' });
  const titles = paper.parts.filter((part) => kept.has(part.id)).map((part) => part.title);
  assert.ok(titles.includes('Engram neurons receive more input') && !titles.includes('Body weight is unchanged'));
});

test('a question that matches nothing keeps the main text and says it was not sure', () => {
  const { kept, sure } = partsFor(PAPER, { question: 'zebra quux?' });
  assert.equal(sure, false);
  assert.ok(names(kept).includes('3.1 Knot theory') && !names(kept).includes('References'));
});

test('short notes and lists of answers are never cut', () => {
  const short = splitNote('# T\n\n## Method\n\na\n\n## Results\n\nb\n');
  assert.equal(partsFor(short, { preset: 'redo' }).kept.size, 2);
  const answers = splitNote(`# Q\n\n## One\n\nBY ${long('x')}\n\n## Two\n\nBY ${long('y')}`, { isEntry: (body) => /^\s*BY/.test(body) });
  assert.equal(partsFor(answers, { question: 'x' }).kept.size, 2);
});

test('the text for the AI has the question, the excerpt and what is missing', () => {
  const { kept } = partsFor(PAPER, { preset: 'redo' });
  const text = askText({ parts: PAPER.parts, kept, body: joinNote(PAPER, kept), question: '我想复现' });
  assert.ok(text.startsWith('我想复现\n\n---\n\n# A paper'));
  for (const { ask } of Object.values(PRESETS)) assert.ok(ask.zh && ask.en);
  assert.match(askText({ parts: PAPER.parts, kept, body: 'x', question: 'q', lang: 'zh-CN' }), /以上是节选/);
  assert.match(text, /没有带上的部分：.*4 Limitations.*References/);
  const all = new Set(PAPER.parts.map((part) => part.id));
  assert.deepEqual(leftOut(PAPER.parts, all), []);
  assert.match(askText({ parts: PAPER.parts, kept, body: 'x', question: 'q', lang: 'en', attached: true }), /^q\n\nThe full text is in the attached file/);
  assert.doesNotMatch(text, /附件/);
  assert.ok(!/excerpt/.test(askText({ parts: PAPER.parts, kept: all, body: 'x', question: 'q', lang: 'en' })));
});

test('several papers: results are not pushed out by a long discussion, and each paper keeps to its room', () => {
  const words = (n) => 'Filler text about nothing in particular. '.repeat(n);
  const scores = `| Model | Score |\n| --- | --- |\n${'| ours | 71.5 |\n'.repeat(70)}`;
  const paper = splitNote([
    '# T', '## Abstract', 'Short.', '## 1 Introduction', words(100), '## 2 Method', 'Overview.', '### 2.1 Model', words(80), '### 2.2 Training details', `Learning rate 0.1, batch size 64.\n\n${scores}`,
    '## 3 Results', 'Below.', '### 3.1 Main comparison', `Ours is better than all others, 71.5% against 60.2%. ${words(80)}`, '### 3.2 Gallery', words(500),
    '## 4 Discussion', words(100), '### 4.1 History', words(600), '### 4.2 Limitations', words(60), '## 5 Conclusion', 'It works.', '## References', words(20), '## Appendix A More results', words(400),
  ].join('\n\n'));
  const size = (kept) => paper.parts.filter((part) => kept.has(part.id)).reduce((sum, part) => sum + part.text.length, 0);
  const of = (preset) => { const { kept } = partsFor(paper, { preset, total: 5 }); assert.ok(size(kept) < 42000, `${preset} ${size(kept)}`); return paper.parts.filter((part) => kept.has(part.id)).map((part) => part.title); };
  const compare = of('compare');
  // 2.2 holds the main scores although its heading speaks of training
  for (const title of ['Abstract', '1 Introduction', '2.1 Model', '2.2 Training details', '3.1 Main comparison', '5 Conclusion']) assert.ok(compare.includes(title), title);
  for (const title of ['4.1 History', 'References', 'Appendix A More results']) assert.ok(!compare.includes(title), title);
  const clash = of('clash');
  for (const title of ['1 Introduction', '3.1 Main comparison', '4.2 Limitations']) assert.ok(clash.includes(title), title);
  const first = of('first');
  assert.ok(first.includes('1 Introduction') && !first.includes('3.1 Main comparison'));
  assert.ok(size(partsFor(paper, { preset: 'compare', total: 2 }).kept) > size(partsFor(paper, { preset: 'compare', total: 5 }).kept) + 10000, 'two papers bring more of each');
});

test('a question of one\'s own brings the lines about who wrote the paper, unless they are long', () => {
  const words = (n) => 'The optimizer moves the weights along the gradient. '.repeat(n);
  const paper = (lead) => splitNote(['# T', lead, '## Abstract', 'Short.', '## 1 Training', words(900), '## 2 Gallery', 'Pictures of birds and boats. '.repeat(900), '## 3 Conclusion', 'It works.'].join('\n\n'));
  const kept = (lead) => { const note = paper(lead); const { kept: ids } = partsFor(note, { question: 'How does the optimizer use the gradient?' }); return note.parts.filter((part) => ids.has(part.id)); };
  const short = kept('**Authors:** Ada<sup>1</sup>\n\nAffiliations: <sup>1</sup> University of Somewhere');
  assert.ok(short.some((part) => part.text.includes('University of Somewhere')));
  assert.ok(!short.some((part) => part.title === '2 Gallery'));
  assert.ok(!kept(`**Authors:** ${'Ada Somebody, '.repeat(400)}`).some((part) => part.text.includes('Ada Somebody')));
});
