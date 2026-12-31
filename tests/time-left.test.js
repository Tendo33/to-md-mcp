import test from 'node:test';
import assert from 'node:assert/strict';
import { createTimeLeft, timeLeft, timeLeftText } from '../shared/time-left.js';

/** Steps `gap` ms apart, each `by` further */
const steady = (n, { gap = 500, by = 0.04, from = 0 } = {}) => Array.from({ length: n }, (_, i) => ({ at: i * gap, value: from + i * by }));

test('a steady pace tells how long it will take', () => {
  const steps = steady(6); // 0.2 in 2.5 s
  assert.equal(Math.round(timeLeft(steps, 2500)), 10000);
  assert.equal(Math.round(timeLeft(steps, 3000)), 9500); // between two steps the time goes on
});

test('nobody can tell yet: too early, too few steps, hardly begun', () => {
  assert.equal(timeLeft([], 0), null);
  assert.equal(timeLeft(steady(3, { gap: 2000 }), 4000), null);
  assert.equal(timeLeft(steady(4, { gap: 100, by: 0.2 }), 300), null);
  assert.equal(timeLeft(steady(6, { by: 0.01 }), 2500), null);
});

test('a pace that changes, or that stops, takes the estimate back', () => {
  const slower = [...steady(8, { gap: 300, by: 0.06 }), ...steady(4, { gap: 2000, by: 0.02, from: 0.44 }).map((x) => ({ ...x, at: x.at + 4100 }))];
  assert.equal(timeLeft(slower, slower.at(-1).at), null);
  assert.equal(timeLeft(steady(6), 2500 + 3100), null);
});

test('the words: five seconds at a time, then minutes', () => {
  const words = (s) => [timeLeftText(s * 1000, 'zh-CN'), timeLeftText(s * 1000, 'en')];
  assert.deepEqual(words(4), ['约还要几秒', 'Under 10 s left']);
  assert.deepEqual(words(8.5), ['约还要 10 秒', 'About 10 s left']);
  assert.deepEqual(words(33), ['约还要 35 秒', 'About 35 s left']);
  assert.deepEqual(words(59), ['约还要 1 分钟', 'About 1 min left']);
  assert.deepEqual(words(130), ['约还要 2 分钟', 'About 2 min left']);
});

test('followed over time: said, kept to the end, and taken back when the next stage begins', () => {
  let at = 0;
  const said = [];
  const clock = createTimeLeft({ lang: () => 'zh', now: () => at, onChange: (text) => said.push(text) });
  const go = (value, how) => { at += 500; clock.see(value, how); };
  for (let i = 0; i <= 24; i += 1) go(i * 0.04);
  assert.deepEqual(said, ['约还要 10 秒', '约还要几秒']);
  go(0.1); // pages after the download
  assert.equal(clock.text, '');
  for (let i = 3; i <= 12; i += 1) go(i * 0.04, { rest: true }); // pictures come afterwards: nobody knows how many
  go(null);
  assert.equal(said.length, 3);
  clock.stop();
});
