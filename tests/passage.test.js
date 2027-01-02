import test from 'node:test';
import assert from 'node:assert/strict';
import { aroundPassage, passageText, placeOf } from '../shared/passage.js';
import { splitNote } from '../shared/note-parts.js';
import { ASKS, PRESETS } from '../shared/note-ask.js';

const NOTE = `# A paper

## Abstract

We study how small models learn to count, and why they stop early.

## 1 Method

### 1.1 Attention

Each query is compared with all keys, divided by $\\sqrt{d_k}$, and a softmax gives the weights [^1]. Dot products grow large [^2][^3].

### 1.2 Heads

Several heads attend to different positions at the same time. Dot products grow large there as well, we believe.

## References

[^1]: Bahdanau. Neural translation. 2014.

[^2]: Luong. Effective approaches. 2015.

[^3]: Britz. Massive exploration. 2017.
`;
const { parts } = splitNote(NOTE);
const find = (text, around = '') => placeOf(parts, { text, around })?.title;

test('the section a selection stands in is found by its words, whatever its formulas look like', () => {
  assert.equal(find('Each query is compared with all keys, divided by $\\sqrt{d_{k}}$, and a softmax gives the weights'), '1.1 Attention');
  assert.equal(find('SEVERAL heads attend to\ndifferent   positions'), '1.2 Heads');
});

test('a few words are placed by the paragraph around them, and left alone when they could be anywhere', () => {
  assert.equal(find('softmax', 'Each query is compared with all keys, divided by $x$, and a softmax gives the weights'), '1.1 Attention');
  assert.equal(find('Dot products grow large'), undefined);
  assert.equal(find('words that are nowhere in this text at all'), undefined);
  assert.equal(find('keys'), undefined);
});

test('the section comes with its headings, the abstract, and what the passage cites', () => {
  const section = aroundPassage(parts, { text: 'a softmax gives the weights [1]. Dot products grow large [2,3]' });
  assert.equal(section.path, '1 Method › 1.1 Attention');
  assert.match(section.text, /Each query is compared/);
  assert.doesNotMatch(section.text, /\[\^|Several heads/); // no footnote marks that lead nowhere
  assert.match(section.abstract, /small models learn to count/);
  assert.equal(section.cited.split('\n').length, 3);
  assert.match(section.cited, /^\[1\] Bahdanau/);
  assert.equal(aroundPassage(parts, { text: 'small models learn to count' }).abstract, ''); // not twice
});

test('the text names the source, quotes the passage and says what is not there', () => {
  const passage = { text: 'first line\n\nsecond line' };
  const section = aroundPassage(parts, { text: 'a softmax gives the weights [1]' });
  const zh = passageText({ question: '问？', passage, title: 'A paper', url: 'https://x.test/1', section, lang: 'zh' });
  assert.ok(zh.startsWith('问？\n\n下面引用的是我选中的一段，出自《A paper》的「1 Method › 1.1 Attention」一节（https://x.test/1）：\n\n> first line\n>\n> second line\n\n'));
  assert.match(zh, /选中的这段引用的文献：\n\n\[1\] Bahdanau/);
  assert.match(zh, /和摘要，不是全文/);
  const alone = passageText({ question: 'Q?', passage, title: 'T', url: 'https://x.test/1', lang: 'en' });
  assert.match(alone, /is from “T” \(https:\/\/x\.test\/1\):/);
  assert.match(alone, /only the passage, not the whole text/);
  const answer = passageText({ question: '问？', passage, title: '问题', by: '某人', section: { whole: true, text: '整条回答' }, lang: 'zh' });
  assert.match(answer, /《问题》（某人）/);
  assert.match(answer, /它所在的全文：\n\n整条回答\n$/); // nothing is missing, so nothing is said to be
});

test('the questions about a passage exist in both languages', () => {
  for (const preset of [...ASKS.passage, ...ASKS.foreign]) for (const key of ['ask', 'gist']) assert.ok(PRESETS[preset][key].zh && PRESETS[preset][key].en);
});
