import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createBridgePool } from '../src/bridge/bridge-pool.js';
import { FrameParser, OPCODE, encodeClientFrame } from '../src/bridge/ws-frame.js';

/**
 * Minimal RFC 6455 loopback client simulating a Chrome/Firefox extension.
 */
function connectMockExtension({ port, token, version = '1.6.0', origin = 'chrome-extension://test-id', onRequest }) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    const parser = new FrameParser();
    const wsKey = crypto.randomBytes(16).toString('base64');
    let upgraded = false;
    let headerBuf = '';
    let settled = false;
    const inbox = [];
    const waiters = [];

    const sendJson = (obj) => {
      socket.write(encodeClientFrame(OPCODE.TEXT, JSON.stringify(obj)));
    };

    const nextMessage = (timeoutMs = 3000) => {
      if (inbox.length > 0) return Promise.resolve(inbox.shift());
      return new Promise((res, rej) => {
        const timer = setTimeout(() => rej(new Error('Timed out waiting for WS message')), timeoutMs);
        waiters.push((msg) => {
          clearTimeout(timer);
          res(msg);
        });
      });
    };

    socket.on('connect', () => {
      const req = [
        'GET / HTTP/1.1',
        `Host: 127.0.0.1:${port}`,
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Key: ${wsKey}`,
        'Sec-WebSocket-Version: 13',
        ...(origin ? [`Origin: ${origin}`] : []),
        '',
        '',
      ].join('\r\n');
      socket.write(req);
    });

    socket.on('data', (chunk) => {
      if (!upgraded) {
        headerBuf += chunk.toString('utf8');
        const endIdx = headerBuf.indexOf('\r\n\r\n');
        if (endIdx === -1) return;
        const statusLine = headerBuf.split('\r\n')[0];
        if (!statusLine.includes('101')) {
          settled = true;
          socket.destroy();
          reject(new Error(`Upgrade rejected: ${statusLine}`));
          return;
        }
        upgraded = true;
        sendJson({
          type: 'hello',
          token,
          extensionVersion: version,
          capabilities: ['export_url', 'export_active_tab', 'get_active_tab_info'],
        });
        const rest = Buffer.from(headerBuf.slice(endIdx + 4), 'utf8');
        if (rest.length > 0) socket.emit('data', rest);
        return;
      }

      for (const frame of parser.push(chunk)) {
        if (frame.opcode === OPCODE.CLOSE) {
          const code = frame.payload.length >= 2 ? frame.payload.readUInt16BE(0) : 1000;
          if (!settled) {
            settled = true;
            reject(new Error(`Closed with code ${code}`));
          }
          socket.destroy();
          return;
        }
        if (frame.opcode !== OPCODE.TEXT) continue;
        const msg = JSON.parse(frame.payload.toString('utf8'));
        if (msg.type === 'welcome' && !settled) {
          settled = true;
          resolve({ socket, sendJson, nextMessage, welcome: msg, close: () => socket.destroy() });
          continue;
        }
        if (msg.type === 'request' && typeof onRequest === 'function') {
          Promise.resolve()
            .then(() => onRequest(msg.method, msg.params))
            .then((result) => sendJson({ type: 'response', id: msg.id, ok: true, result }))
            .catch((err) => sendJson({ type: 'response', id: msg.id, ok: false, error: err.message }));
          continue;
        }
        if (waiters.length > 0) {
          waiters.shift()(msg);
        } else {
          inbox.push(msg);
        }
      }
    });

    socket.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

test('bridge pool authenticates 3 extensions, rejects bad token/origin, handles vault_save and active tab probing', async () => {
  const tmpVault = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-vault-'));
  const token = 'a'.repeat(32);
  const config = loadConfig({
    flags: {
      token,
      'vault-dir': tmpVault,
      'zhihu-port': '0',
      'arxiv-port': '0',
      'journal-port': '0',
      config: path.join(tmpVault, 'missing.json'),
    },
    env: {},
  });

  const pool = createBridgePool({ config });
  const bound = await pool.startAll();
  assert.equal(bound.zhihu.ok, true);
  assert.equal(bound.arxiv.ok, true);
  assert.equal(bound.journal.ok, true);

  let extZhihu;
  let extArxiv;
  let extJournal;
  try {
    // Reject non-extension web origin
    await assert.rejects(
      () => connectMockExtension({
        port: bound.zhihu.address.port,
        token,
        origin: 'https://evil.example.com',
      }),
      /403/,
    );

    // Reject wrong pairing token
    await assert.rejects(
      () => connectMockExtension({
        port: bound.zhihu.address.port,
        token: 'wrong-token',
      }),
      /4001/,
    );

    // Connect all 3 mock extensions simultaneously
    extZhihu = await connectMockExtension({
      port: bound.zhihu.address.port,
      token,
      version: '1.6.0',
      onRequest: (method) => {
        if (method === 'get_active_tab_info') return { supported: false, url: '', title: '' };
        return { filename: 'zh.md', content: '# Zhihu' };
      },
    });
    extArxiv = await connectMockExtension({
      port: bound.arxiv.address.port,
      token,
      version: '1.6.0',
      onRequest: (method, params) => {
        if (method === 'get_active_tab_info') {
          return { supported: true, url: 'https://arxiv.org/abs/1706.03762', title: 'Attention' };
        }
        return { filename: 'attention.md', content: `# ${params.paper || 'Active'}` };
      },
    });
    extJournal = await connectMockExtension({
      port: bound.journal.address.port,
      token,
      version: '1.5.0',
      onRequest: (method) => {
        if (method === 'get_active_tab_info') return { supported: false, url: '', title: '' };
        return { filename: 'nature.md', content: '# Nature' };
      },
    });

    const status = pool.getStatus();
    assert.equal(status.listeningCount, 3);
    assert.equal(status.connectedCount, 3);
    assert.equal(extArxiv.welcome.vaultEnabled, true);

    // Active tab probe resolves directly to arxiv
    const active = await pool.findActiveTabSource();
    assert.equal(active.source, 'arxiv');
    assert.equal(active.info.title, 'Attention');

    // Extension-initiated Direct Vault Save writes into default source subdir (Zhihu/)
    extZhihu.sendJson({
      type: 'vault_save',
      id: 42,
      filename: 'Test Post.md',
      content: '# Saved via extension button',
    });
    const vaultAck = await extZhihu.nextMessage();
    assert.equal(vaultAck.type, 'vault_save_result');
    assert.equal(vaultAck.ok, true);
    assert.ok(vaultAck.result.markdownPath.includes(path.join('Zhihu', 'Test Post.md')));
    assert.equal(await fs.readFile(vaultAck.result.markdownPath, 'utf8'), '# Saved via extension button');
  } finally {
    extZhihu?.close();
    extArxiv?.close();
    extJournal?.close();
    await pool.stopAll();
    await fs.rm(tmpVault, { recursive: true, force: true });
  }
});
