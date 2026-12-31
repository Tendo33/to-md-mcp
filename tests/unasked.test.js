import test from 'node:test';
import assert from 'node:assert/strict';
import { UNASKED_KEY, dropQuestion, keepQuestion, keptQuestion, shareWithPages } from '../shared/unasked.js';

function memory() {
  const data = {};
  globalThis.chrome = { storage: { session: { get: async (k) => (k in data ? { [k]: structuredClone(data[k]) } : {}), set: async (x) => { Object.assign(data, structuredClone(x)); } } } };
  return data;
}

test('a question is found again on any page about the same note, and only there', async () => {
  memory();
  await keepQuestion(['31768545', 'https://pubmed.test/31768545/', '10.1/x'], { question: 'How?', preset: 'method', why: 'unread' });
  assert.equal((await keptQuestion(['10.1/x', 'https://publisher.test/x'])).preset, 'method');
  assert.equal(await keptQuestion(['10.1/y']), null);
  await dropQuestion(['10.1/x']);
  assert.equal(await keptQuestion(['31768545']), null);
});

test('one question a note, the newest; ten notes at most; nothing older than half an hour', async (t) => {
  const data = memory();
  t.mock.timers.enable({ apis: ['Date'], now: 1e12 });
  keepQuestion(['a'], { question: 'first' }); // not awaited: every letter typed is one
  keepQuestion(['a'], { question: 'second' });
  assert.equal((await keptQuestion(['a'])).question, 'second');
  assert.equal(data[UNASKED_KEY].length, 1);
  for (let i = 0; i < 12; i += 1) await keepQuestion([`n${i}`], { question: 'q' });
  assert.equal(data[UNASKED_KEY].length, 10);
  assert.equal(await keptQuestion(['a']), null);
  t.mock.timers.tick(31 * 60 * 1000);
  assert.equal(await keptQuestion(['n11']), null);
});

test('browsers without memory storage, or that keep it from pages, simply forget', async () => {
  globalThis.chrome = { storage: {} };
  await keepQuestion(['a'], { question: 'q' });
  assert.equal(await keptQuestion(['a']), null);
  assert.doesNotThrow(shareWithPages);
});
