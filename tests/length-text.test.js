import assert from 'node:assert/strict';
import test from 'node:test';
import { lengthText } from '../shared/preview-page.js';

test('the length of a text is said in words people know, rounded', () => {
  assert.deepEqual([4, 984, 9841, 9960, 12400, 131000].map((n) => lengthText(n, 'zh')), ['约 4 字', '约 980 字', '约 9800 字', '约 1 万字', '约 1.2 万字', '约 13 万字']);
  assert.deepEqual([1, 984, 9841, 12400].map((n) => lengthText(n, 'en')), ['about 1 word', 'about 980 words', 'about 9,800 words', 'about 12,000 words']);
  assert.deepEqual([lengthText(12400, 'zh', 'bare'), lengthText(12400, 'en', 'unit'), lengthText(0, 'zh')], ['1.2 万', '12,000 words', '约 0 字']);
});
