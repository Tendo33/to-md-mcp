/**
 * Multi-extension WebSocket Bridge Pool for zhihu-md, arxiv-md, and journal-md.
 * Starts all three loopback listeners in one process, isolates port-conflict errors
 * cleanly, and provides unified RPC + active-tab discovery.
 */

import { SOURCES } from '../config.js';
import { createPairingHub } from './pairing.js';
import { createWsBridgeServer } from './ws-bridge.js';

/**
 * Create a pool managing bridges for zhihu, arxiv, and journal extensions.
 * @param {{ config: ReturnType<import('../config.js').loadConfig>, logger?: { info: Function, warn: Function, error: Function } }} params
 */
export function createBridgePool({
  config,
  logger = { info() {}, warn() {}, error() {} },
}) {
  const bridges = new Map();
  const startErrors = new Map();
  const pairing = createPairingHub();

  for (const id of SOURCES) {
    const srcCfg = config.sources[id];
    const bridge = createWsBridgeServer({
      sourceId: id,
      name: srcCfg.name,
      serviceName: srcCfg.serviceName,
      port: srcCfg.port,
      token: srcCfg.token,
      host: config.host || '127.0.0.1',
      vaultDir: srcCfg.vaultDir,
      defaultSubdir: srcCfg.defaultSubdir,
      fallbackStem: srcCfg.fallbackStem,
      requestTimeoutMs: config.requestTimeoutMs,
      pairing,
      logger,
    });
    bridges.set(id, bridge);
  }

  async function startAll() {
    startErrors.clear();
    const results = {};
    await Promise.all(
      SOURCES.map(async (id) => {
        const bridge = bridges.get(id);
        try {
          const addr = await bridge.start();
          results[id] = { ok: true, address: addr };
        } catch (err) {
          startErrors.set(id, err.message);
          logger.warn(`[${id}] Failed to bind port ${config.sources[id].port}: ${err.message}`);
          results[id] = { ok: false, error: err.message };
        }
      }),
    );
    return results;
  }

  async function stopAll() {
    await Promise.all(
      SOURCES.map((id) => bridges.get(id).stop()),
    );
  }

  function getBridge(sourceId) {
    return bridges.get(sourceId) || null;
  }

  function getStatus() {
    const out = {};
    let connectedCount = 0;
    let listeningCount = 0;
    for (const id of SOURCES) {
      const status = bridges.get(id).getStatus();
      if (startErrors.has(id)) {
        status.error = startErrors.get(id);
      }
      if (status.listening) listeningCount += 1;
      if (status.connected) connectedCount += 1;
      out[id] = status;
    }
    return {
      router: 'to-md-mcp',
      listeningCount,
      connectedCount,
      vaultDir: config.vaultDir || null,
      offlineFallback: Boolean(config.offlineFallback),
      bridges: out,
    };
  }

  /**
   * Probe all connected extensions in parallel to find which one owns the active browser tab.
   * @returns {Promise<{ source: string, info: Record<string, any> } | null>}
   */
  async function findActiveTabSource() {
    const connectedIds = SOURCES.filter((id) => bridges.get(id).isConnected());
    if (connectedIds.length === 0) return null;

    const probes = await Promise.all(
      connectedIds.map(async (id) => {
        try {
          const info = await bridges.get(id).call('get_active_tab_info', {}, 5000);
          return { source: id, info };
        } catch {
          return { source: id, info: null };
        }
      }),
    );

    const matched = probes.find((p) => p.info && p.info.supported);
    return matched || null;
  }

  return {
    startAll,
    stopAll,
    getBridge,
    getStatus,
    findActiveTabSource,
  };
}
