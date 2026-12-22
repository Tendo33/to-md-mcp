import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnosticsText } from '../shared/diagnostics.js';

test('diagnostics never carry an address, a title or a key', () => {
  const text = diagnosticsText({
    app: 'arxiv-md',
    version: '1.7.0',
    page: 'https://arxiv.org/abs/1706.03762',
    code: 'Attention Is All You Need',
    route: 'a1'.repeat(32),
    ms: 1234,
  });
  assert.equal(text, 'arxiv-md 1.7.0\npage: unknown\ncode: unknown\nroute: unknown\ntime: 1.2s');
});

test('diagnostics keep the identifiers that explain a failure', () => {
  const text = diagnosticsText({ app: 'zhihu-md', version: '2.0.0', page: 'answer', code: 'RATE_LIMITED', route: 'markdown' });
  assert.equal(text, 'zhihu-md 2.0.0\npage: answer\ncode: RATE_LIMITED\nroute: markdown\ntime: unknown');
});
