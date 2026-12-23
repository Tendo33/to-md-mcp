/**
 * Loopback-only WebSocket Bridge Server (compatible with zhihu-md, arxiv-md, journal-md).
 * Listens strictly on 127.0.0.1:<port>, authenticates extension handshake via timing-safe
 * pairing token, dispatches RPC calls, and handles extension-initiated Direct Vault Save.
 */

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import {
  resolveSafeSubdir,
  saveMarkdownToDisk,
  saveSplitFilesToDisk,
} from '../storage/file-writer.js';
import {
  FrameParser,
  OPCODE,
  computeAcceptKey,
  encodeCloseFrame,
  encodeServerFrame,
} from './ws-frame.js';

export const MCP_PROTOCOL_VERSION = '1.0';

function timingSafeEquals(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length || bufA.length === 0) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function isAllowedOrigin(origin) {
  if (!origin) return true; // Non-browser clients / local tests
  return /^(chrome-extension|moz-extension|extension):\/\//i.test(origin);
}

/**
 * Create a single-source loopback WebSocket bridge server.
 */
export function createWsBridgeServer({
  sourceId,
  name = sourceId,
  serviceName = `${sourceId}-md-mcp-bridge`,
  port,
  token = '',
  host = '127.0.0.1',
  vaultDir = '',
  defaultSubdir = '',
  fallbackStem = 'document',
  requestTimeoutMs = 90000,
  heartbeatIntervalMs = 30000,
  maxPendingRequests = 64,
  pairing = null,
  logger = { info() {}, warn() {}, error() {} },
}) {
  const resolvedVaultDir = vaultDir && typeof vaultDir === 'string' && vaultDir.trim()
    ? path.resolve(vaultDir.trim())
    : '';
  const vaultDirName = resolvedVaultDir ? path.basename(resolvedVaultDir) : '';
  let server = null;
  let activeSocket = null;
  let extensionInfo = null;
  let heartbeatTimer = null;
  let awaitingPong = false;
  let nextReqId = 1;
  const pending = new Map();

  function resolveVaultTarget(subdir) {
    if (!resolvedVaultDir) {
      throw new Error(
        'Direct Vault Save is not configured. Run `npx to-md-mcp init` or set TO_MD_VAULT_DIR.',
      );
    }
    const chosenSubdir = String(subdir ?? '').trim() || defaultSubdir;
    return resolveSafeSubdir(resolvedVaultDir, chosenSubdir);
  }

  async function handleVaultSave(payload = {}) {
    const targetDir = resolveVaultTarget(payload.subdir);
    const overwrite = payload.overwrite === true;

    if (Array.isArray(payload.files) && payload.files.length > 0) {
      const splitSaved = await saveSplitFilesToDisk({
        outputDir: targetDir,
        subdir: '',
        files: payload.files,
        imageDir: payload.imageDir || 'images',
        overwrite,
      });
      const primary = splitSaved.savedFiles[0] || targetDir;
      return {
        markdownPath: primary,
        relativePath: path.relative(resolvedVaultDir, targetDir) || path.basename(primary),
        savedImages: splitSaved.savedImages,
        savedFiles: splitSaved.savedFiles.length,
        estimatedTokens: splitSaved.estimatedTokens,
        vaultDirName,
      };
    }

    const saved = await saveMarkdownToDisk({
      outputDir: targetDir,
      filename: payload.filename || `${fallbackStem}.md`,
      content: String(payload.content ?? ''),
      images: Array.isArray(payload.images) ? payload.images : [],
      imageDir: payload.imageDir || 'images',
      overwrite,
      fallbackStem,
    });
    return {
      markdownPath: saved.markdownPath,
      relativePath: path.relative(resolvedVaultDir, saved.markdownPath),
      savedImages: saved.savedImages.length,
      savedFiles: 1,
      estimatedTokens: saved.estimatedTokens,
      vaultDirName,
    };
  }

  function sendJson(socket, obj) {
    if (!socket || socket.destroyed) return false;
    try {
      socket.write(encodeServerFrame(OPCODE.TEXT, JSON.stringify(obj)));
      return true;
    } catch {
      return false;
    }
  }

  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    awaitingPong = false;
  }

  function startHeartbeat(socket) {
    stopHeartbeat();
    if (!Number.isFinite(heartbeatIntervalMs) || heartbeatIntervalMs <= 0) return;
    heartbeatTimer = setInterval(() => {
      if (activeSocket !== socket || socket.destroyed) {
        stopHeartbeat();
        return;
      }
      if (awaitingPong) {
        logger.warn(`[${sourceId}] Heartbeat missed; closing stale extension socket`);
        closeActive(1001, 'heartbeat timeout');
        return;
      }
      awaitingPong = true;
      try {
        socket.write(encodeServerFrame(OPCODE.PING, Buffer.from('hb')));
      } catch {
        closeActive(1001, 'heartbeat write failed');
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }

  function closeActive(code = 1000, reason = 'closing') {
    stopHeartbeat();
    const sock = activeSocket;
    activeSocket = null;
    extensionInfo = null;
    if (sock) pairing?.setApprover(sourceId, null);
    if (sock && !sock.destroyed) {
      try { sock.write(encodeCloseFrame(code, reason)); } catch { /* ignore */ }
      try { sock.end(); } catch { /* ignore */ }
    }
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`${name} extension disconnected before completing request`));
      pending.delete(id);
    }
  }

  function handleUpgrade(req, socket) {
    const origin = req.headers.origin || '';
    const key = req.headers['sec-websocket-key'];
    const upgrade = String(req.headers.upgrade || '').toLowerCase();

    if (upgrade !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!isAllowedOrigin(origin)) {
      logger.warn(`[${sourceId}] Rejected non-extension WebSocket origin:`, origin);
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = computeAcceptKey(key);
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const parser = new FrameParser();
    let authed = false;
    let cancelPairing = null;
    let closing = false;

    function closeWith(code, reason) {
      clearTimeout(authTimer);
      if (closing || socket.destroyed) return;
      closing = true;
      try { socket.write(encodeCloseFrame(code, reason)); } catch { /* ignore */ }
      // end() flushes the close frame, so the extension reliably sees the reason
      socket.end();
    }

    const authTimer = setTimeout(() => {
      if (!authed) closeWith(4001, 'Auth timeout');
    }, 5000);
    authTimer.unref?.();

    socket.on('data', (chunk) => {
      if (closing) return;
      let frames;
      try {
        frames = parser.push(chunk);
      } catch (err) {
        logger.warn(`[${sourceId}] WebSocket frame parse error:`, err.message);
        try { socket.write(encodeCloseFrame(1009, err.message)); } catch { /* ignore */ }
        socket.destroy();
        return;
      }

      for (const frame of frames) {
        if (activeSocket === socket) awaitingPong = false;
        if (frame.opcode === OPCODE.CLOSE) {
          if (activeSocket === socket) closeActive(1000, 'client closed');
          else socket.destroy();
          return;
        }
        if (frame.opcode === OPCODE.PING) {
          if (!socket.destroyed) socket.write(encodeServerFrame(OPCODE.PONG, frame.payload));
          continue;
        }
        if (frame.opcode === OPCODE.PONG) continue;
        if (frame.opcode !== OPCODE.TEXT) continue;

        let msg;
        try {
          msg = JSON.parse(frame.payload.toString('utf8'));
        } catch {
          continue;
        }
        if (!msg || typeof msg !== 'object') continue;

        if (!authed) {
          if (cancelPairing) {
            if (msg.type === 'ping') sendJson(socket, { type: 'pong', ts: msg.ts || Date.now() });
            continue;
          }
          if (msg.type === 'pair_request' && token && pairing) {
            cancelPairing = pairing.request({
              source: sourceId,
              name,
              origin,
              code: msg.code,
              token,
              send: (out) => sendJson(socket, out),
              close: closeWith,
            });
            if (cancelPairing) {
              clearTimeout(authTimer);
              logger.info(`[${sourceId}] ${name} asked to be paired`);
              continue;
            }
          }
          if ((msg.type === 'hello' && (!token || timingSafeEquals(msg.token, token)))
            || (msg.type === 'pair_request' && !token)) {
            authed = true;
            clearTimeout(authTimer);
            if (activeSocket && activeSocket !== socket) {
              closeActive(1000, 'replaced by new connection');
            }
            activeSocket = socket;
            startHeartbeat(socket);
            extensionInfo = {
              extensionVersion: msg.extensionVersion || 'unknown',
              capabilities: Array.isArray(msg.capabilities) ? msg.capabilities : [],
              connectedAt: Date.now(),
            };
            sendJson(socket, {
              type: 'welcome',
              serverVersion: MCP_PROTOCOL_VERSION,
              router: 'to-md-mcp',
              vaultEnabled: Boolean(resolvedVaultDir),
              vaultDirName,
            });
            // Without a configured token anyone may connect, so such a connection proves nothing.
            if (token) pairing?.setApprover(sourceId, { name, notify: (out) => sendJson(socket, out) });
            logger.info(`[${sourceId}] ${name} connected (v${extensionInfo.extensionVersion})`);
          } else {
            logger.warn(`[${sourceId}] Authentication failed (token mismatch)`);
            closeWith(4001, 'Invalid pairing token');
            return;
          }
          continue;
        }

        if (msg.type === 'ping') {
          sendJson(socket, { type: 'pong', ts: msg.ts || Date.now() });
          continue;
        }
        if (msg.type === 'pong') continue;

        if (msg.type === 'pair_decision') {
          if (token && activeSocket === socket) pairing?.decide(msg.ids, msg.approve === true);
          continue;
        }

        if (msg.type === 'vault_save' && msg.id != null) {
          Promise.resolve()
            .then(() => handleVaultSave(msg))
            .then((result) => {
              sendJson(socket, { type: 'vault_save_result', id: msg.id, ok: true, result });
            })
            .catch((error) => {
              sendJson(socket, {
                type: 'vault_save_result',
                id: msg.id,
                ok: false,
                error: error?.message || 'Vault save failed',
              });
            });
          continue;
        }

        if (msg.type === 'response' && msg.id != null) {
          const entry = pending.get(msg.id);
          if (!entry) continue;
          clearTimeout(entry.timer);
          pending.delete(msg.id);
          if (msg.ok) {
            entry.resolve(msg.result);
          } else {
            const err = new Error(msg.error || `${name} RPC failed`);
            err.reason = msg.reason || 'unknown';
            entry.reject(err);
          }
        }
      }
    });

    const cleanup = () => {
      clearTimeout(authTimer);
      cancelPairing?.();
      cancelPairing = null;
      if (activeSocket === socket) {
        closeActive(1001, 'socket closed');
      }
    };

    socket.on('close', cleanup);
    socket.on('error', cleanup);
  }

  async function start() {
    if (server && server.listening) return getAddress();
    const srv = http.createServer((req, res) => {
      if (req.headers.origin && !isAllowedOrigin(req.headers.origin)) {
        res.writeHead(403, { 'Content-Type': 'text/plain' });
        res.end('Forbidden origin');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(getStatus()));
    });
    srv.requestTimeout = 15000;
    srv.headersTimeout = 10000;
    srv.on('upgrade', handleUpgrade);
    try {
      await new Promise((resolve, reject) => {
        srv.once('error', reject);
        srv.listen(port, host, () => {
          srv.removeListener('error', reject);
          resolve();
        });
      });
    } catch (err) {
      try { srv.close(); } catch { /* ignore */ }
      throw err;
    }
    server = srv;
    return getAddress();
  }

  async function stop() {
    closeActive(1001, 'server shutting down');
    if (!server) return;
    const s = server;
    server = null;
    if (typeof s.closeAllConnections === 'function') s.closeAllConnections();
    await new Promise((resolve) => s.close(() => resolve()));
  }

  function getAddress() {
    if (!server) return null;
    const addr = server.address();
    return addr && typeof addr === 'object' ? { host: addr.address, port: addr.port } : null;
  }

  function isConnected() {
    return Boolean(activeSocket && !activeSocket.destroyed);
  }

  function getStatus() {
    return {
      source: sourceId,
      name,
      service: serviceName,
      listening: Boolean(server && server.listening),
      connected: isConnected(),
      address: getAddress(),
      tokenConfigured: Boolean(token),
      vaultEnabled: Boolean(resolvedVaultDir),
      vaultDirName,
      defaultSubdir,
      extension: extensionInfo,
    };
  }

  function call(method, params = {}, timeoutMs = requestTimeoutMs) {
    if (!activeSocket || activeSocket.destroyed) {
      return Promise.reject(new Error(
        `${name} browser extension is not connected on 127.0.0.1:${getAddress()?.port ?? port}. `
        + `Open Chrome/Firefox, enable the local MCP bridge in ${name} Settings -> Advanced, and verify the port and pairing token match.`,
      ));
    }
    if (pending.size >= maxPendingRequests) {
      return Promise.reject(new Error(
        `${name} bridge has too many concurrent requests (${maxPendingRequests}); retry after pending exports finish.`,
      ));
    }
    const id = nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${name} request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      pending.set(id, { resolve, reject, timer });
      const sent = sendJson(activeSocket, { type: 'request', id, method, params });
      if (!sent) {
        clearTimeout(timer);
        pending.delete(id);
        reject(new Error(`Failed to write request to ${name} socket`));
      }
    });
  }

  return {
    sourceId,
    start,
    stop,
    call,
    isConnected,
    getAddress,
    getStatus,
  };
}
