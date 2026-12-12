/**
 * Multi-client Shared Daemon Loopback IPC Server & Proxy Bridge Pool.
 *
 * Eliminates EADDRINUSE collisions when multiple MCP clients (e.g., Cursor + Claude Code)
 * or `to-md-mcp daemon` + an MCP client run simultaneously:
 * - The first process owns the 3 extension WS ports (17389/17390/17391) and starts a
 *   loopback HTTP IPC server on 127.0.0.1:0, publishing discovery metadata to ~/.to-md-mcp/daemon.json.
 * - Subsequent processes detect the healthy owner and transparently proxy status, active-tab
 *   discovery, and bridge RPC calls over authenticated loopback HTTP.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SOURCES } from '../config.js';
import { createBridgePool } from './bridge-pool.js';

export const DEFAULT_IPC_FILE = path.join(os.homedir(), '.to-md-mcp', 'daemon.json');

function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, content, { mode: 0o600, encoding: 'utf8' });
    try { fs.chmodSync(tmp, 0o600); } catch { /* ignore on win32 */ }
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function readIpcFile(ipcFile) {
  try {
    if (!ipcFile || !fs.existsSync(ipcFile)) return null;
    const parsed = JSON.parse(fs.readFileSync(ipcFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !parsed.port || !parsed.ipcToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

function portsMatch(a = {}, b = {}) {
  return SOURCES.every((id) => Number(a[id]) === Number(b[id]));
}

function httpJsonRequest({ host = '127.0.0.1', port, path: reqPath, method = 'GET', token, body = null, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const payload = body !== null ? JSON.stringify(body) : null;
    const headers = {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    };
    if (payload !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = http.request({ host, port, path: reqPath, method, headers, timeout: timeoutMs }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = raw ? JSON.parse(raw) : null; } catch { /* ignore */ }
        if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
          resolve(parsed);
        } else {
          const err = new Error(parsed?.error || `IPC request failed (HTTP ${res.statusCode})`);
          err.statusCode = res.statusCode;
          err.reason = parsed?.reason;
          reject(err);
        }
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`IPC request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function readJsonBody(req, maxBytes = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('IPC payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/**
 * Start a loopback HTTP IPC server exposing an owned bridgePool to sibling processes.
 */
export async function startIpcHost({
  bridgePool,
  config,
  ipcFile = DEFAULT_IPC_FILE,
  logger = { info() {}, warn() {}, error() {} },
}) {
  const ipcToken = crypto.randomBytes(24).toString('hex');
  const host = config.host || '127.0.0.1';
  const expectedAuth = `Bearer ${ipcToken}`;

  const server = http.createServer(async (req, res) => {
    const sendJson = (code, data) => {
      const body = JSON.stringify(data);
      res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
      });
      res.end(body);
    };

    const auth = String(req.headers.authorization || '');
    const authBuf = Buffer.from(auth);
    const expBuf = Buffer.from(expectedAuth);
    if (authBuf.length !== expBuf.length || !crypto.timingSafeEqual(authBuf, expBuf)) {
      sendJson(401, { error: 'Unauthorized' });
      return;
    }

    try {
      if (req.method === 'GET' && req.url === '/health') {
        sendJson(200, { ok: true, pid: process.pid, status: bridgePool.getStatus() });
        return;
      }
      if (req.method === 'GET' && req.url === '/status') {
        sendJson(200, bridgePool.getStatus());
        return;
      }
      if (req.method === 'POST' && req.url === '/active-tab') {
        const active = await bridgePool.findActiveTabSource();
        sendJson(200, { active });
        return;
      }
      if (req.method === 'POST' && req.url === '/rpc') {
        const body = await readJsonBody(req);
        const bridge = bridgePool.getBridge(body.source);
        if (!bridge) {
          sendJson(404, { error: `Unknown source: ${body.source}` });
          return;
        }
        if (!bridge.isConnected()) {
          sendJson(503, { error: `${body.source} extension is not connected`, reason: 'not_connected' });
          return;
        }
        const result = await bridge.call(body.method, body.params || {}, body.timeoutMs);
        sendJson(200, { ok: true, result });
        return;
      }
      sendJson(404, { error: 'Not found' });
    } catch (err) {
      sendJson(500, { error: err?.message || 'IPC handler error', reason: err?.reason || null });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const ports = Object.fromEntries(SOURCES.map((id) => [id, config.sources[id].port]));

  if (ipcFile) {
    try {
      atomicWriteFile(ipcFile, JSON.stringify({
        pid: process.pid,
        host,
        port,
        ipcToken,
        ports,
        startedAt: Date.now(),
      }, null, 2) + '\n');
    } catch (err) {
      logger.warn(`Failed to write IPC discovery file ${ipcFile}: ${err.message}`);
    }
  }

  async function stop() {
    if (ipcFile) {
      try {
        const existing = readIpcFile(ipcFile);
        if (existing && existing.pid === process.pid) {
          fs.unlinkSync(ipcFile);
        }
      } catch { /* ignore */ }
    }
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { host, port, ipcToken, stop };
}

/**
 * Probe whether a healthy owner daemon is already running for the configured ports.
 */
export async function probeLiveIpcDaemon({ config, ipcFile = DEFAULT_IPC_FILE, timeoutMs = 600 } = {}) {
  const info = readIpcFile(ipcFile);
  if (!info) return null;
  const wantedPorts = Object.fromEntries(SOURCES.map((id) => [id, config.sources[id].port]));
  if (!portsMatch(info.ports, wantedPorts)) return null;

  try {
    const health = await httpJsonRequest({
      host: info.host || '127.0.0.1',
      port: info.port,
      path: '/health',
      method: 'GET',
      token: info.ipcToken,
      timeoutMs,
    });
    if (health?.ok) {
      return { info, status: health.status };
    }
  } catch {
    // Stale or unreachable daemon
  }
  return null;
}

/**
 * Create a ProxyBridgePool that forwards bridge calls to a running owner daemon over loopback IPC.
 */
export function createProxyBridgePool({ info, initialStatus = null, config, logger = { info() {}, warn() {}, error() {} } }) {
  let cachedStatus = initialStatus;

  async function refreshStatus() {
    try {
      cachedStatus = await httpJsonRequest({
        host: info.host || '127.0.0.1',
        port: info.port,
        path: '/status',
        method: 'GET',
        token: info.ipcToken,
        timeoutMs: 1500,
      });
    } catch (err) {
      logger.warn(`Failed refreshing shared daemon status: ${err.message}`);
    }
    return cachedStatus;
  }

  const proxyBridges = new Map();
  for (const id of SOURCES) {
    proxyBridges.set(id, {
      isConnected() {
        return Boolean(cachedStatus?.bridges?.[id]?.connected);
      },
      async checkConnected() {
        await refreshStatus();
        return Boolean(cachedStatus?.bridges?.[id]?.connected);
      },
      async call(method, params = {}, timeoutMs = config.requestTimeoutMs) {
        const res = await httpJsonRequest({
          host: info.host || '127.0.0.1',
          port: info.port,
          path: '/rpc',
          method: 'POST',
          token: info.ipcToken,
          body: { source: id, method, params, timeoutMs },
          timeoutMs: Math.max(5000, Number(timeoutMs || config.requestTimeoutMs) + 3000),
        });
        return res.result;
      },
      getStatus() {
        return cachedStatus?.bridges?.[id] || {
          source: id,
          listening: true,
          connected: false,
          proxied: true,
        };
      },
    });
  }

  return {
    isProxy: true,
    ownerPid: info.pid,
    async startAll() {
      await refreshStatus();
      return Object.fromEntries(SOURCES.map((id) => [id, { ok: true, proxied: true, ownerPid: info.pid }]));
    },
    async stopAll() {
      // Proxy does not shut down the shared owner daemon
    },
    getBridge(sourceId) {
      return proxyBridges.get(sourceId) || null;
    },
    async getStatusAsync() {
      const s = await refreshStatus();
      return {
        ...(s || { router: 'to-md-mcp', listeningCount: 0, connectedCount: 0, bridges: {} }),
        sharedDaemon: { mode: 'proxy', ownerPid: info.pid, ipcPort: info.port },
      };
    },
    getStatus() {
      return {
        ...(cachedStatus || { router: 'to-md-mcp', listeningCount: 0, connectedCount: 0, bridges: {} }),
        sharedDaemon: { mode: 'proxy', ownerPid: info.pid, ipcPort: info.port },
      };
    },
    async findActiveTabSource() {
      const res = await httpJsonRequest({
        host: info.host || '127.0.0.1',
        port: info.port,
        path: '/active-tab',
        method: 'POST',
        token: info.ipcToken,
        body: {},
        timeoutMs: 8000,
      });
      return res?.active || null;
    },
  };
}

/**
 * Acquire a shared bridge pool: attach to an existing live daemon via IPC if present,
 * otherwise own the WebSocket ports and expose an IPC host for sibling clients.
 */
export async function acquireSharedBridgePool({
  config,
  ipcFile = DEFAULT_IPC_FILE,
  logger = { info() {}, warn() {}, error() {} },
  allowProxy = true,
}) {
  if (allowProxy) {
    const live = await probeLiveIpcDaemon({ config, ipcFile });
    if (live) {
      logger.info(`Attached to shared to-md-mcp daemon (pid ${live.info.pid}) via loopback IPC`);
      return createProxyBridgePool({
        info: live.info,
        initialStatus: live.status,
        config,
        logger,
      });
    }
  }

  const pool = createBridgePool({ config, logger });
  const bound = await pool.startAll();
  const ipcHost = await startIpcHost({ bridgePool: pool, config, ipcFile, logger });

  const originalStopAll = pool.stopAll.bind(pool);
  const originalGetStatus = pool.getStatus.bind(pool);
  return {
    ...pool,
    isProxy: false,
    ownerPid: process.pid,
    bound,
    ipcHost,
    getStatus() {
      return {
        ...originalGetStatus(),
        sharedDaemon: { mode: 'owner', ownerPid: process.pid, ipcPort: ipcHost.port },
      };
    },
    async stopAll() {
      await ipcHost.stop();
      await originalStopAll();
    },
  };
}
