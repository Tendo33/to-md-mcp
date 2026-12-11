import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FrameParser,
  OPCODE,
  computeAcceptKey,
  encodeClientFrame,
  encodeCloseFrame,
  encodeServerFrame,
} from '../src/bridge/ws-frame.js';

test('computeAcceptKey matches RFC 6455 test vector', () => {
  assert.equal(
    computeAcceptKey('dGhlIHNhbXBsZSBub25jZQ=='),
    's3pPLMBiTxaQ9kYGzzhZRbK+xOo=',
  );
});

test('round-trips small, medium, and large masked client frames across chunk splits', () => {
  const parser = new FrameParser();
  const payloads = [
    'hello',
    'x'.repeat(200),
    '中文与🚀混合载荷'.repeat(12000),
  ];
  const combined = Buffer.concat(
    payloads.map((p) => encodeClientFrame(OPCODE.TEXT, p)),
  );

  // Feed in tiny 19-byte TCP chunks
  const decoded = [];
  for (let off = 0; off < combined.length; off += 19) {
    decoded.push(...parser.push(combined.subarray(off, off + 19)));
  }

  assert.equal(decoded.length, payloads.length);
  for (let i = 0; i < payloads.length; i += 1) {
    assert.equal(decoded[i].opcode, OPCODE.TEXT);
    assert.equal(decoded[i].payload.toString('utf8'), payloads[i]);
  }
});

test('encodes server frames and close frames properly and rejects oversized frames', () => {
  const parser = new FrameParser({ maxPayloadBytes: 32 });
  const ok = parser.push(encodeServerFrame(OPCODE.TEXT, 'short'));
  assert.equal(ok[0].payload.toString('utf8'), 'short');

  const close = parser.push(encodeCloseFrame(4001, 'bad token'));
  assert.equal(close[0].opcode, OPCODE.CLOSE);
  assert.equal(close[0].payload.readUInt16BE(0), 4001);

  assert.throws(
    () => parser.push(encodeClientFrame(OPCODE.TEXT, 'a'.repeat(64))),
    /exceeds maximum/,
  );
});
