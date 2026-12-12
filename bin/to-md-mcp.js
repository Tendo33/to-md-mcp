#!/usr/bin/env node

/**
 * CLI entrypoint for `to-md-mcp`.
 *   npx -y to-md-mcp          -> Start unified MCP stdio server + 3 loopback WS bridges
 *   npx to-md-mcp init        -> Interactive setup (~/.to-md-mcp.json + client snippet)
 *   npx to-md-mcp doctor      -> Diagnose ports, Vault permissions, and extension status
 *   npx to-md-mcp daemon      -> Standalone loopback Vault bridge without MCP stdio
 */

import { loadConfig, parseCliArgs } from '../src/config.js';
import { acquireSharedBridgePool } from '../src/bridge/ipc-proxy.js';
import { createMcpServer, SERVER_INFO } from '../src/mcp-server.js';
import { runInit } from '../src/cli/init.js';
import { runDoctor } from '../src/cli/doctor.js';
import { runDaemon } from '../src/cli/daemon.js';

const HELP_TEXT = `to-md-mcp v${SERVER_INFO.version} — Unified MCP Router & Obsidian Vault Bridge
for zhihu-md (17389), arxiv-md (17390), and journal-md (17391).

Usage:
  to-md-mcp [serve] [options]   Start MCP stdio server + 3 extension WS bridges (default)
  to-md-mcp init [options]      Generate pairing token, save ~/.to-md-mcp.json, print MCP config
  to-md-mcp doctor [--json]     Check config, Vault directory, and extension bridge status
  to-md-mcp daemon [options]    Run loopback Vault bridges standalone (no MCP stdio)

Options:
  --token <hex>                 Shared pairing token for all 3 extensions (env: TO_MD_TOKEN)
  --vault-dir <path>            Allowlisted Obsidian Vault / output root (env: TO_MD_VAULT_DIR)
  --config <path>               Custom config JSON path (default: ~/.to-md-mcp.json)
  --zhihu-port <port>           Override zhihu-md bridge port (default: 17389)
  --arxiv-port <port>           Override arxiv-md bridge port (default: 17390)
  --journal-port <port>         Override journal-md bridge port (default: 17391)
  --offline-fallback <bool>     Enable/disable offline arXiv/PMC fallback (default: true)
  --yes                         Non-interactive mode for \`init\`
  --rotate-token                Generate a fresh pairing token during \`init\`
  -v, --version                 Print version
  -h, --help                    Show this help
`;

async function main() {
  const { command, flags } = parseCliArgs(process.argv.slice(2));

  if (flags.help || command === 'help') {
    process.stdout.write(HELP_TEXT);
    return;
  }
  if (flags.version || command === 'version') {
    process.stdout.write(`${SERVER_INFO.version}\n`);
    return;
  }
  if (command === 'init') {
    await runInit({ flags });
    return;
  }
  if (command === 'doctor') {
    await runDoctor({ flags });
    return;
  }
  if (command === 'daemon') {
    await runDaemon({ flags });
    return;
  }

  // Default: MCP stdio server (all diagnostic logs MUST go to stderr)
  const config = loadConfig({ flags });
  const logger = {
    info: (...args) => process.stderr.write(`[to-md-mcp] ${args.join(' ')}\n`),
    warn: (...args) => process.stderr.write(`[to-md-mcp][warn] ${args.join(' ')}\n`),
    error: (...args) => process.stderr.write(`[to-md-mcp][error] ${args.join(' ')}\n`),
  };

  const bridgePool = await acquireSharedBridgePool({
    config,
    ipcFile: config.ipcFile,
    logger,
    allowProxy: true,
    autoPromote: true,
  });

  const mcp = createMcpServer({ bridgePool, config });
  const stdio = mcp.startStdio();

  const cleanup = async () => {
    stdio.close();
    await stdio.whenIdle();
    await bridgePool.stopAll();
    process.exit(0);
  };
  process.once('SIGINT', cleanup);
  process.once('SIGTERM', cleanup);
  stdio.rl.once('close', async () => {
    await stdio.whenIdle();
    await bridgePool.stopAll();
  });
}

main().catch((err) => {
  process.stderr.write(`[to-md-mcp] fatal: ${err?.stack || err}\n`);
  process.exit(1);
});
