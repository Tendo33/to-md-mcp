/**
 * Multi-client Resilient Shared Broker (Loopback HTTP IPC Server + Auto-Recovering Proxy Pool).
 *
 * Guarantees:
 * - Atomic lock-file election prevents simultaneous clients from overwriting `daemon.json`.
 * - A process that fails to bind any WebSocket bridge port NEVER overwrites `daemon.json`
 *   and instead attaches to the winning owner as a proxy.
 * - Owner-side per-target inflight request coalescing + per-source serialization prevents
 *   concurrent sibling clients from colliding on extension background tabs.
 * - Proxy clients clear stale status on disconnect and automatically rediscover/re-attach
 *   if the owner daemon exits or restarts.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { SOURCES } from '../config.js';
import { createBridgePool } from './bridge-pool.js';

export const DEFAULT_IPC_FILE = path.join(os.homedir(), '.to-md-mcp', 'daemon.json');
const LOCK_STALE_MS = 10_000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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

async function withElectionLock(ipcFile, fn) {
  if (!ipcFile) return fn();
  const lockPath = `${ipcFile}.lock`;
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  let fd = null;
  let lastLockErr = null;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lockPath, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ts: Date.now() }));
      break;
    } catch (err) {
      if (err?.code !== 'EEXIST') {
        lastLockErr = err;
        break;
      }
      try {
        const st = fs.statSync(lockPath);
        if (Date.now() - st.mtimeMs > LOCK_STALE_MS) {
          fs.unlinkSync(lockPath);
          continue;
        }
      } catch {
        continue;
      }
      await sleep(50 + Math.floor(Math.random() * 50));
    }
  }

  if (fd === null) {
    const err = new Error(
      lastLockErr
        ? `Failed to acquire broker election lock: ${lastLockErr.message}`
        : 'Timed out waiting for broker election lock',
    );
    err.code = 'ELOCKTIMEOUT';
    throw err;
  }

  try {
    return await fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    try { fs.unlinkSync(lockPath); } catch { /* ignore */ }
  }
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

function canonicalJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

function stableRpcKey(source, method, params) {
  return `${source}:${method}:${canonicalJson(params || {})}`;
}

/**
 * Start a loopback HTTP IPC server exposing an owned bridgePool to sibling processes,
 * with per-target inflight coalescing and per-source serialization to protect extension tabs.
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

  const inflightRpc = new Map();
  const sourceQueues = new Map();

  function enqueueBySource(source, taskFn) {
    const prev = sourceQueues.get(source) || Promise.resolve();
    const next = prev.then(taskFn, taskFn);
    sourceQueues.set(source, next.catch(() => {}));
    return next;
  }

  function executeCoalescedRpc(source, method, params, timeoutMs) {
    const bridge = bridgePool.getBridge(source);
    if (!bridge) {
      const err = new Error(`Unknown source: ${source}`);
      err.statusCode = 404;
      return Promise.reject(err);
    }
    if (!bridge.isConnected()) {
      const err = new Error(`${source} extension is not connected`);
      err.statusCode = 503;
      err.reason = 'not_connected';
      return Promise.reject(err);
    }

    const key = stableRpcKey(source, method, params);
    const existing = inflightRpc.get(key);
    if (existing) return existing;

    const task = enqueueBySource(source, () => bridge.call(method, params || {}, timeoutMs))
      .finally(() => {
        if (inflightRpc.get(key) === task) inflightRpc.delete(key);
      });
    inflightRpc.set(key, task);
    return task;
  }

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
        const result = await executeCoalescedRpc(body.source, body.method, body.params || {}, body.timeoutMs);
        sendJson(200, { ok: true, result });
        return;
      }
      sendJson(404, { error: 'Not found' });
    } catch (err) {
      sendJson(err?.statusCode || 500, { error: err?.message || 'IPC handler error', reason: err?.reason || null });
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
        if (existing && existing.pid === process.pid && existing.port === port) {
          fs.unlinkSync(ipcFile);
        }
      } catch { /* ignore */ }
    }
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return { host, port, ipcToken, stop, executeCoalescedRpc };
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

function emptyDisconnectedStatus(config, ownerPid, ipcPort, error = null) {
  const bridges = {};
  for (const id of SOURCES) {
    bridges[id] = {
      source: id,
      name: config.sources[id].name,
      listening: false,
      connected: false,
      proxied: true,
    };
  }
  return {
    router: 'to-md-mcp',
    listeningCount: 0,
    connectedCount: 0,
    vaultDir: config.vaultDir || null,
    offlineFallback: Boolean(config.offlineFallback),
    bridges,
    sharedDaemon: { mode: 'proxy', ownerPid, ipcPort, unreachable: true, ...(error ? { error } : {}) },
  };
}

/**
 * Create a self-healing ProxyBridgePool that forwards bridge calls to a running owner daemon
 * and automatically rediscovers a new owner (or clears stale status) if the owner exits.
 */
export function createProxyBridgePool({
  info,
  initialStatus = null,
  config,
  ipcFile = DEFAULT_IPC_FILE,
  autoPromote = false,
  logger = { info() {}, warn() {}, error() {} },
}) {
  let currentInfo = info;
  let cachedStatus = initialStatus;
  let promotedPool = null;
  let promotingPromise = null;

  async function tryPromoteToOwner() {
    if (!autoPromote) return false;
    if (promotedPool) return true;
    if (promotingPromise) return promotingPromise;
    promotingPromise = withElectionLock(ipcFile, async () => {
      // Another sibling might have won promotion while we waited on the lock — attach to it and signal recovery!
      const live = await probeLiveIpcDaemon({ config, ipcFile });
      if (live) {
        currentInfo = live.info;
        cachedStatus = live.status;
        return true;
      }
      const pool = createBridgePool({ config, logger });
      const bound = await pool.startAll();
      const listeningCount = SOURCES.filter((id) => bound[id]?.ok).length;
      if (listeningCount === 0) {
        await pool.stopAll();
        const liveAfterRace = await probeLiveIpcDaemon({ config, ipcFile });
        if (liveAfterRace) {
          currentInfo = liveAfterRace.info;
          cachedStatus = liveAfterRace.status;
          return true;
        }
        return false;
      }
      const ipcHost = await startIpcHost({ bridgePool: pool, config, ipcFile, logger });
      const origStop = pool.stopAll.bind(pool);
      const origStatus = pool.getStatus.bind(pool);
      promotedPool = {
        ...pool,
        ipcHost,
        getStatus() {
          return {
            ...origStatus(),
            sharedDaemon: { mode: 'owner', promoted: true, ownerPid: process.pid, ipcPort: ipcHost.port },
          };
        },
        async stopAll() {
          await ipcHost.stop();
          await origStop();
        },
      };
      currentInfo = { pid: process.pid, host: ipcHost.host, port: ipcHost.port, ipcToken: ipcHost.ipcToken };
      cachedStatus = promotedPool.getStatus();
      logger.info(`Promoted to shared to-md-mcp owner daemon (pid ${process.pid}) after previous owner exited`);
      return true;
    }).catch(async (err) => {
      // If lock acquisition timed out while another sibling was promoting, re-probe once before failing
      if (err?.code === 'ELOCKTIMEOUT') {
        const live = await probeLiveIpcDaemon({ config, ipcFile });
        if (live) {
          currentInfo = live.info;
          cachedStatus = live.status;
          return true;
        }
      }
      return false;
    }).finally(() => {
      promotingPromise = null;
    });
    return promotingPromise;
  }

  async function ensureOwnerAlive() {
    if (promotedPool) return true;
    const live = await probeLiveIpcDaemon({ config, ipcFile });
    if (live) {
      currentInfo = live.info;
      cachedStatus = live.status;
      return true;
    }
    return tryPromoteToOwner();
  }

  async function requestWithRediscovery(reqSpec) {
    if (promotedPool) {
      if (reqSpec.path === '/status') return promotedPool.getStatus();
      if (reqSpec.path === '/active-tab') return { active: await promotedPool.findActiveTabSource() };
      if (reqSpec.path === '/rpc') {
        const b = reqSpec.body;
        const result = await promotedPool.ipcHost.executeCoalescedRpc(b.source, b.method, b.params, b.timeoutMs);
        return { ok: true, result };
      }
    }
    try {
      return await httpJsonRequest({
        host: currentInfo.host || '127.0.0.1',
        port: currentInfo.port,
        token: currentInfo.ipcToken,
        ...reqSpec,
      });
    } catch (firstErr) {
      // Only rediscover on transport failure (owner exited/restarted), not HTTP 4xx/5xx from live owner
      if (firstErr?.statusCode) throw firstErr;
      const recovered = await ensureOwnerAlive();
      if (!recovered) {
        cachedStatus = emptyDisconnectedStatus(config, currentInfo.pid, currentInfo.port, firstErr?.message);
        throw firstErr;
      }
      if (promotedPool) return requestWithRediscovery(reqSpec);
      return httpJsonRequest({
        host: currentInfo.host || '127.0.0.1',
        port: currentInfo.port,
        token: currentInfo.ipcToken,
        ...reqSpec,
      });
    }
  }

  async function refreshStatus() {
    try {
      cachedStatus = await requestWithRediscovery({
        path: '/status',
        method: 'GET',
        timeoutMs: 1500,
      });
    } catch (err) {
      logger.warn(`Shared daemon unreachable: ${err.message}`);
      cachedStatus = emptyDisconnectedStatus(config, currentInfo.pid, currentInfo.port, err.message);
    }
    return cachedStatus;
  }

  const proxyBridges = new Map();
  for (const id of SOURCES) {
    proxyBridges.set(id, {
      isConnected() {
        if (promotedPool) {
          return Boolean(promotedPool.getBridge(id)?.isConnected());
        }
        return Boolean(cachedStatus?.bridges?.[id]?.connected);
      },
      async checkConnected() {
        if (promotedPool) {
          return Boolean(promotedPool.getBridge(id)?.isConnected());
        }
        await refreshStatus();
        return Boolean(cachedStatus?.bridges?.[id]?.connected);
      },
      async call(method, params = {}, timeoutMs = config.requestTimeoutMs) {
        const res = await requestWithRediscovery({
          path: '/rpc',
          method: 'POST',
          body: { source: id, method, params, timeoutMs },
          timeoutMs: Math.max(5000, Number(timeoutMs || config.requestTimeoutMs) + 3000),
        });
        return res.result;
      },
      getStatus() {
        if (promotedPool) {
          return promotedPool.getBridge(id)?.getStatus() || {
            source: id,
            listening: false,
            connected: false,
            proxied: false,
          };
        }
        return cachedStatus?.bridges?.[id] || {
          source: id,
          listening: false,
          connected: false,
          proxied: true,
        };
      },
    });
  }

  return {
    get isProxy() {
      return !promotedPool;
    },
    get ownerPid() {
      return currentInfo.pid;
    },
    async startAll() {
      await refreshStatus();
      return Object.fromEntries(SOURCES.map((id) => [id, { ok: true, proxied: !promotedPool, ownerPid: currentInfo.pid }]));
    },
    async stopAll() {
      if (promotedPool) {
        const p = promotedPool;
        promotedPool = null;
        await p.stopAll();
      }
    },
    getBridge(sourceId) {
      return proxyBridges.get(sourceId) || null;
    },
    async getStatusAsync() {
      const s = await refreshStatus();
      return {
        ...s,
        sharedDaemon: s?.sharedDaemon || { mode: 'proxy', ownerPid: currentInfo.pid, ipcPort: currentInfo.port },
      };
    },
    getStatus() {
      if (promotedPool) return promotedPool.getStatus();
      const base = cachedStatus || emptyDisconnectedStatus(config, currentInfo.pid, currentInfo.port);
      return {
        ...base,
        sharedDaemon: base.sharedDaemon || { mode: 'proxy', ownerPid: currentInfo.pid, ipcPort: currentInfo.port },
      };
    },
    async findActiveTabSource() {
      const res = await requestWithRediscovery({
        path: '/active-tab',
        method: 'POST',
        body: {},
        timeoutMs: 8000,
      });
      return res?.active || null;
    },
  };
}

/**
 * Acquire a shared bridge pool with atomic lock-file election:
 * - Attaches to a healthy live daemon via IPC if present.
 * - Otherwise binds the WebSocket ports; if ALL ports fail to bind, refuses to publish
 *   a broken `daemon.json` and re-probes for a live owner before returning.
 */
export async function acquireSharedBridgePool({
  config,
  ipcFile = DEFAULT_IPC_FILE,
  logger = { info() {}, warn() {}, error() {} },
  allowProxy = true,
  autoPromote = false,
}) {
  return withElectionLock(ipcFile, async () => {
    if (allowProxy) {
      const live = await probeLiveIpcDaemon({ config, ipcFile });
      if (live) {
        logger.info(`Attached to shared to-md-mcp daemon (pid ${live.info.pid}) via loopback IPC`);
        return createProxyBridgePool({
          info: live.info,
          initialStatus: live.status,
          config,
          ipcFile,
          autoPromote,
          logger,
        });
      }
    }

    const pool = createBridgePool({ config, logger });
    const bound = await pool.startAll();
    const listeningCount = SOURCES.filter((id) => bound[id]?.ok).length;

    if (listeningCount === 0) {
      await pool.stopAll();
      if (allowProxy) {
        const liveAfterRace = await probeLiveIpcDaemon({ config, ipcFile });
        if (liveAfterRace) {
          logger.info(`Port bind lost race; attached to live daemon (pid ${liveAfterRace.info.pid})`);
          return createProxyBridgePool({
            info: liveAfterRace.info,
            initialStatus: liveAfterRace.status,
            config,
            ipcFile,
            autoPromote,
            logger,
          });
        }
      }
      logger.warn('Failed to bind any bridge ports; running in offline-fallback-only mode without publishing daemon.json');
      return {
        ...pool,
        isProxy: false,
        ownerPid: process.pid,
        bound,
        ipcHost: null,
        getStatus() {
          return {
            ...pool.getStatus(),
            sharedDaemon: { mode: 'degraded', ownerPid: process.pid, ipcPort: null },
          };
        },
      };
    }

    const ipcHost = await startIpcHost({ bridgePool: pool, config, ipcFile, logger });

    const originalStopAll = pool.stopAll.bind(pool);
    const originalGetStatus = pool.getStatus.bind(pool);
    const originalGetBridge = pool.getBridge.bind(pool);
    const coalescedBridges = new Map();
    for (const id of SOURCES) {
      const rawBridge = originalGetBridge(id);
      if (rawBridge) {
        coalescedBridges.set(id, {
          ...rawBridge,
          isConnected: () => rawBridge.isConnected(),
          getStatus: () => rawBridge.getStatus(),
          call: (method, params = {}, timeoutMs = config.requestTimeoutMs) => (
            ipcHost.executeCoalescedRpc(id, method, params, timeoutMs)
          ),
        });
      }
    }
    return {
      ...pool,
      isProxy: false,
      ownerPid: process.pid,
      bound,
      ipcHost,
      getBridge(sourceId) {
        return coalescedBridges.get(sourceId) || originalGetBridge(sourceId);
      },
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
  }).catch(async (err) => {
    if (err?.code === 'ELOCKTIMEOUT' && allowProxy) {
      const live = await probeLiveIpcDaemon({ config, ipcFile });
      if (live) {
        logger.info(`Election lock contention resolved; attached to live daemon (pid ${live.info.pid})`);
        return createProxyBridgePool({
          info: live.info,
          initialStatus: live.status,
          config,
          ipcFile,
          autoPromote,
          logger,
        });
      }
    }
    throw err;
  });
}
