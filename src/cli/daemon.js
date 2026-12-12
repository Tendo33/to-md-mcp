/**
 * Standalone Vault Bridge Daemon (`to-md-mcp daemon`).
 * Runs the 3 loopback WebSocket bridges without an MCP stdio client so users
 * can click "Save to Obsidian Vault" in Chrome/Firefox anytime.
 */

import { SOURCES, loadConfig } from '../config.js';
import { acquireSharedBridgePool } from '../bridge/ipc-proxy.js';

export async function runDaemon({
  flags = {},
  env = process.env,
  output = process.stdout,
} = {}) {
  const config = loadConfig({ flags, env });
  const logger = {
    info: (...args) => output.write(`[info] ${args.join(' ')}\n`),
    warn: (...args) => output.write(`[warn] ${args.join(' ')}\n`),
    error: (...args) => output.write(`[error] ${args.join(' ')}\n`),
  };

  const pool = await acquireSharedBridgePool({
    config,
    ipcFile: config.ipcFile,
    logger,
    allowProxy: false,
  });
  const bound = pool.bound || {};

  output.write('\nto-md-mcp daemon started (Ctrl+C to stop)\n');
  for (const id of SOURCES) {
    const r = bound[id];
    if (r?.ok) {
      output.write(`  - ${id.padEnd(7)} listening on ws://${r.address.host}:${r.address.port}\n`);
    } else {
      output.write(`  - ${id.padEnd(7)} FAILED on port ${config.sources[id].port}: ${r?.error || 'unknown error'}\n`);
    }
  }
  if (pool.ipcHost) {
    output.write(`  - IPC     : http://${pool.ipcHost.host}:${pool.ipcHost.port} (shared multi-client bridge)\n`);
  }
  output.write(`  - Vault   : ${config.vaultDir || '(not configured — set TO_MD_VAULT_DIR or run init)'}\n\n`);

  const shutdown = async () => {
    output.write('\nShutting down to-md-mcp daemon...\n');
    await pool.stopAll();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  return pool;
}
