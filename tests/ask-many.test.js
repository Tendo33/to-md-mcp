import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MOST, openNotes, readMany } from '../shared/ask-many.js';
import { ASKS, PRESETS, askManyText } from '../shared/note-ask.js';

const tabsOf = (tabs, more = {}) => { globalThis.chrome = { tabs: { query: async () => tabs, get: async (id) => { const tab = tabs.find((x) => x.id === id); if (!tab) throw new Error('gone'); return tab; }, reload: async () => {}, ...more } }; };
const sibling = async ({ url }) => (/bad/.test(url) ? Promise.reject(new Error('x')) : /paper/.test(url) ? { key: url.replace(/v\d$/, ''), title: url } : null);

test('open notes: each once, without the current one, other sites or tabs that cannot be read', async () => {
  const tabs = ['paper1', 'paper2', 'mail', 'paper2v3', 'paper1v2', 'bad', undefined, 'paper3'].map((url, id) => ({ id, url }));
  tabsOf(tabs);
  const { self, others } = await openNotes(tabs[0], sibling);
  assert.equal(self.key, 'paper1');
  assert.deepEqual(others.map((x) => x.tab.id), [1, 7]);
  assert.ok(!(await openNotes(tabs[0], sibling, [others[0].key])).others.some((x) => x.key === others[0].key)); // the same article on another site
  assert.deepEqual((await openNotes(tabs[2], sibling)).others, []); // a page that is not a note itself takes none along
  tabsOf(Array.from({ length: 30 }, (_, id) => ({ id, url: `paper-${id}` })));
  assert.equal((await openNotes({ id: 0, url: 'paper-0' }, sibling)).others.length, MOST);
});

test('reading: three at a time, in order, and one failure does not stop the rest', async () => {
  const tabs = Array.from({ length: 6 }, (_, id) => ({ id, status: 'complete' }));
  tabsOf(tabs.filter((x) => x.id !== 4));
  let now = 0; let most = 0;
  const work = async (id) => { now += 1; most = Math.max(most, now); await new Promise((r) => { setTimeout(r, 10 - id); }); now -= 1; if (id === 3) throw new Error('x'); return { ok: true, id }; };
  const seen = [];
  const got = await readMany(tabs.slice(1).map((tab) => ({ tab })), { readSelf: () => work(0), readOther: (tab) => work(tab.id), onRead: (done, total) => seen.push(`${done}/${total}`) });
  assert.equal(most, 3);
  assert.deepEqual([got.self.id, ...got.others.map((x) => x.got.id ?? x.got.code ?? 'failed')], [0, 1, 2, 'failed', 'closed', 5]);
  assert.deepEqual([seen[0], seen.at(-1)], ['0/6', '6/6']);
});

test('the current note cannot be read: said at once, the others are not waited for', async () => {
  const tabs = [1, 2].map((id) => ({ id, status: 'complete' }));
  tabsOf(tabs);
  let told = 0;
  const got = await readMany(tabs.map((tab) => ({ tab })), { readSelf: async () => ({ ok: false, code: 'x' }), readOther: () => new Promise(() => {}), onRead() {}, onSelfLost: () => { told += 1; } });
  assert.deepEqual([got.self.code, told], ['x', 1]);
});

test('a sleeping tab is loaded again first; one that never finishes says so', async () => {
  const tab = { id: 1, status: 'unloaded', discarded: true };
  let reloads = 0;
  tabsOf([tab], { reload: async () => { reloads += 1; Object.assign(tab, { status: 'complete', discarded: false }); } });
  const deps = { readSelf: async () => ({ ok: true }), readOther: async () => ({ ok: true }), onRead() {}, wakeMs: 700 };
  assert.equal((await readMany([{ tab }], deps)).others[0].got.ok, true);
  assert.equal(reloads, 1);
  tabsOf([{ id: 1, status: 'loading' }]);
  assert.equal((await readMany([{ tab }], deps)).others[0].got.code, 'slow');
});

test('several notes as one text: numbered, named, each with its own gaps', () => {
  const long = 'Filler text about nothing in particular. '.repeat(800);
  const paper = (name) => `---\nurl: x\n---\n\n# ${name}\n\n## Abstract\n\nShort ${name}.\n\n## 2 Method\n\n${long}\n\n## 3 Results\n\n${long}\n\n## References\n\n1. Someone\n`;
  const text = askManyText([{ markdown: paper('One') }, { markdown: paper('Two') }, { markdown: 'no heading, short', title: 'Three', by: '某人' }], { preset: 'compare' }, { question: PRESETS.compare.ask.zh });
  assert.ok(text.startsWith(PRESETS.compare.ask.zh));
  assert.deepEqual(text.match(/^=====.*$/gm), ['===== 第 1 篇，共 3 篇：One =====', '===== 第 2 篇，共 3 篇：Two =====', '===== 第 3 篇，共 3 篇：Three（某人） =====']);
  assert.equal(text.match(/没有带上的部分：2 Method；References/g).length, 2);
  assert.ok(text.includes('Short Two.') && text.includes('no heading, short') && !text.includes('Someone'));
  assert.match(askManyText([{ markdown: 'a' }, { markdown: 'b' }], { question: 'q' }, { question: 'q', lang: 'en' }), /^q\n\nThere are 2 texts below.*\n\n===== Text 1 of 2: /);
  for (const preset of [...ASKS.papers, ...ASKS.posts]) assert.ok(PRESETS[preset]);
});
