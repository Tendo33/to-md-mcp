import test from 'node:test';
import assert from 'node:assert/strict';
import { ASKED_KEY, markAsked, offerPassageTip } from '../shared/first-asks.js';

function memory() {
  const data = {};
  globalThis.chrome = { storage: { local: { get: async (k) => ({ ...k, ...structuredClone(data) }), set: async (x) => { Object.assign(data, structuredClone(x)); } } } };
  return data;
}

test('the tip about passages is given five times; a time without room for it does not count', async () => {
  const data = memory();
  let shown = 0;
  for (let i = 0; i < 3; i += 1) await offerPassageTip(() => false);
  assert.equal(data[ASKED_KEY], undefined);
  for (let i = 0; i < 9; i += 1) await offerPassageTip(() => { shown += 1; });
  assert.equal(shown, 5);
});

test('nobody is told who has asked about a passage; asking about a note changes nothing', async () => {
  const data = memory();
  let shown = 0;
  await markAsked('note');
  await offerPassageTip(() => { shown += 1; });
  assert.equal(shown, 1);
  await markAsked('passage');
  await offerPassageTip(() => { shown += 1; });
  assert.equal(shown, 1);
  assert.deepEqual(Object.keys(data[ASKED_KEY]).sort(), ['note', 'passage', 'tips']); // times, nothing about what was asked
  assert.ok(Object.values(data[ASKED_KEY]).every((x) => typeof x === 'number'));
});

test('storage that fails is no reason to stop anything', async () => {
  globalThis.chrome = { storage: { local: { get: async () => { throw new Error('gone'); }, set: async () => { throw new Error('gone'); } } } };
  await markAsked('note');
  await offerPassageTip(() => assert.fail('not shown'));
});
