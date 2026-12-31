import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASKS, PRESETS, askText, leftOut, partsFor, rolesOf } from '../shared/note-ask.js';
import { joinNote, splitNote } from '../shared/note-parts.js';

const long = (words) => `${words}. ${'Filler text about nothing in particular. '.repeat(120)}`;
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

test('own words find their section, also when a Chinese question meets an English paper', () => {
  const { kept, sure } = partsFor(PAPER, { question: '奖励模型是怎么训练的？' });
  assert.ok(sure);
  assert.ok(names(kept).includes('2.1 Reward model') && names(kept).includes('2 Method'));
  assert.ok(!names(kept).includes('4 Limitations'));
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
  assert.ok(!/excerpt/.test(askText({ parts: PAPER.parts, kept: all, body: 'x', question: 'q', lang: 'en' })));
});
