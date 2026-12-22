import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { createBridgePool } from '../src/bridge/bridge-pool.js';
import { createPairingHub } from '../src/bridge/pairing.js';

/**
 * Drives the real extension-side connection (shared/) against the real gateway.
 * Setting an Origin header needs the WebSocket built into Node 22+.
 */
const skip = typeof WebSocket !== 'function' && 'needs Node 22+ global WebSocket';
const SHARED = fileURLToPath(new URL('../shared/', import.meta.url));
const TOKEN = 'a'.repeat(32);

async function until(check, label) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await new Promise((r) => { setTimeout(r, 10); });
  }
  throw new Error(`Timed out: ${label}`);
}

async function setup(t, { token = TOKEN, tokens } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-pair-'));
  for (const f of ['mcp-connection.js', 'mcp-protocol.js']) await fs.copyFile(path.join(SHARED, f), path.join(dir, f));
  await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  await fs.writeFile(path.join(dir, 'mcp-identity.js'), `export const MCP_IDENTITY = Object.freeze({
    slug: 'test', defaultPort: 17390, envPrefix: 'TEST_MD', capabilities: ['export_paper'], defaultFilename: 'x.md' });`);
  const configPath = path.join(dir, 'config.json');
  await fs.writeFile(configPath, JSON.stringify({ token, ...(tokens ? { tokens } : {}) }));
  const { createMcpConnection } = await import(pathToFileURL(path.join(dir, 'mcp-connection.js')).href);
  const pool = createBridgePool({
    config: loadConfig({ flags: { config: configPath, 'zhihu-port': '0', 'arxiv-port': '0', 'journal-port': '0' }, env: {} }),
  });
  const bound = await pool.startAll();
  const open = [];
  t.after(async () => {
    open.forEach((c) => c.stop());
    await pool.stopAll();
    await fs.rm(dir, { recursive: true, force: true });
  });

  async function extension(source, storedToken, id = source) {
    class ExtensionSocket extends WebSocket {
      constructor(url) { super(url, { headers: { Origin: `chrome-extension://${id}` } }); }
    }
    const saved = {};
    const connection = createMcpConnection({
      handleRpc: async () => ({}),
      logger: {},
      storage: { local: { set: async (v) => { Object.assign(saved, v); } } },
      runtime: { getManifest: () => ({ version: '1.0.0' }) },
      WebSocketImpl: ExtensionSocket,
      reconnectDelaysMs: [20],
    });
    open.push(connection);
    await connection.applyConfig({ mcpEnabled: true, mcpPort: bound[source].address.port, mcpToken: storedToken });
    return { connection, saved, status: () => connection.getStatus() };
  }
  return { pool, bound, extension };
}

const waiting = (ext) => until(() => ext.status().pairing?.approvers && ext.status(), 'pairing code');
const online = (ext) => until(() => ext.status().state === 'connected', 'connected');

test('one pasted key connects all three extensions after the user allows the other two', { skip }, async (t) => {
  const { pool, extension } = await setup(t);
  const zhihu = await extension('zhihu', TOKEN);
  await online(zhihu);
  const arxiv = await extension('arxiv', 'b'.repeat(32)); // generated its own key in an older version
  const journal = await extension('journal', '');
  await waiting(arxiv);
  await waiting(journal);
  assert.equal(arxiv.status().errorCode, 'token_mismatch');
  assert.equal(journal.status().errorCode, 'token_missing');
  assert.equal(arxiv.status().pairing.approvers.length, 1);

  const peers = await until(() => zhihu.status().peers.length === 2 && zhihu.status().peers, 'both requests');
  assert.deepEqual(peers.map((p) => p.code).sort(), [arxiv.status().pairing.code, journal.status().pairing.code].sort());
  assert.equal(pool.getStatus().connectedCount, 1);
  assert.equal(zhihu.connection.decidePairing(peers.map((p) => p.id), true), true);
  await online(arxiv);
  await online(journal);
  assert.equal(arxiv.saved.mcpToken, TOKEN);
  assert.equal(journal.saved.mcpToken, TOKEN);
  await until(() => zhihu.status().peers.length === 0, 'list cleared');
});

test('declining keeps the extension out and hands over nothing', { skip }, async (t) => {
  const { pool, extension } = await setup(t);
  const zhihu = await extension('zhihu', TOKEN);
  await online(zhihu);
  const arxiv = await extension('arxiv', '');
  const [peer] = await until(() => zhihu.status().peers.length && zhihu.status().peers, 'request');
  zhihu.connection.decidePairing([peer.id], false);
  await until(() => arxiv.status().pairing === null && arxiv.status().state === 'error', 'declined');
  assert.deepEqual(arxiv.saved, {});
  assert.equal(pool.getStatus().connectedCount, 1);
});

test('each source receives its own key when keys differ per source', { skip }, async (t) => {
  const arxivToken = 'c'.repeat(32);
  const { extension } = await setup(t, { tokens: { arxiv: arxivToken } });
  const zhihu = await extension('zhihu', TOKEN);
  await online(zhihu);
  const arxiv = await extension('arxiv', '');
  const [peer] = await until(() => zhihu.status().peers.length && zhihu.status().peers, 'request');
  zhihu.connection.decidePairing([peer.id], true);
  await online(arxiv);
  assert.equal(arxiv.saved.mcpToken, arxivToken);
});

test('a waiting extension cannot approve itself or anyone else', { skip }, async (t) => {
  const { pool, bound } = await setup(t);
  const ws = new WebSocket(`ws://127.0.0.1:${bound.arxiv.address.port}`, { headers: { Origin: 'chrome-extension://other' } });
  const got = [];
  ws.onmessage = (e) => got.push(JSON.parse(e.data));
  await new Promise((r) => { ws.onopen = r; });
  ws.send(JSON.stringify({ type: 'pair_request', code: '123456' }));
  await until(() => got.length === 1, 'pending');
  for (let id = 0; id < 5; id += 1) ws.send(JSON.stringify({ type: 'pair_decision', ids: [id], approve: true }));
  ws.send(JSON.stringify({ type: 'ping' }));
  await until(() => got.some((m) => m.type === 'pong'), 'pong');
  assert.equal(got.some((m) => m.type === 'pair_grant' || JSON.stringify(m).includes(TOKEN)), false);
  assert.equal(pool.getStatus().connectedCount, 0);
  ws.close();
});

test('requests need an extension origin and a code, cannot displace each other, and expire', async () => {
  const hub = createPairingHub({ ttlMs: 20 });
  const closed = [];
  const ask = (extra) => hub.request({
    source: 'arxiv', name: 'arXiv', origin: 'chrome-extension://a', code: '123456', token: TOKEN,
    send() {}, close: (code) => closed.push(code), ...extra,
  });
  assert.equal(ask({ origin: '' }), null);
  assert.equal(ask({ code: '12' }), null);
  assert.equal(typeof ask(), 'function');
  assert.equal(ask({ origin: 'chrome-extension://b', code: '654321' }), null);
  assert.deepEqual(hub.items().map((i) => i.code), ['123456']);
  // The hub's timer is unref'd, so keep the loop alive while waiting for it.
  await until(() => closed.length === 1, 'expiry');
  assert.deepEqual(closed, [4003]);
  assert.deepEqual(hub.items(), []);
});
