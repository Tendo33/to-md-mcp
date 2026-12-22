/**
 * Interactive (or --yes / --non-interactive) initializer for to-md-mcp.
 * Generates a 32-hex pairing token, writes ~/.to-md-mcp.json (0600), and prints
 * ready-to-paste Claude Code / Cursor / Claude Desktop MCP configuration.
 */

import crypto from 'node:crypto';
import path from 'node:path';
import readline from 'node:readline/promises';
import {
  DEFAULT_PORTS,
  DEFAULT_SUBDIRS,
  expandHome,
  loadConfig,
  writeConfigFile,
} from '../config.js';

export function generatePairingToken() {
  return crypto.randomBytes(16).toString('hex');
}

export function buildClientSnippet({ vaultDir = '', token = '', useConfigFile = true } = {}) {
  const env = {};
  if (!useConfigFile) {
    if (token) env.TO_MD_TOKEN = token;
    if (vaultDir) env.TO_MD_VAULT_DIR = vaultDir;
  }
  const serverEntry = {
    command: 'npx',
    args: ['-y', 'to-md-mcp'],
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
  return {
    mcpServers: {
      'to-md': serverEntry,
    },
  };
}

export async function runInit({
  flags = {},
  env = process.env,
  input = process.stdin,
  output = process.stdout,
} = {}) {
  const existing = loadConfig({ flags, env });
  const nonInteractive = Boolean(flags.yes || flags['non-interactive'] || !input.isTTY);

  let vaultDir = String(flags['vault-dir'] || flags.vault || existing.vaultDir || '').trim();
  const rotateToken = Boolean(flags['rotate-token']);
  let token = rotateToken ? '' : String(flags.token || existing.token || '').trim();
  let offlineFallback = existing.offlineFallback;

  if (!nonInteractive) {
    const rl = readline.createInterface({ input, output });
    try {
      const vaultPrompt = vaultDir
        ? `Obsidian Vault / default output directory [${vaultDir}]: `
        : 'Obsidian Vault / default output directory (leave empty to configure later): ';
      const vaultAnswer = (await rl.question(vaultPrompt)).trim();
      if (vaultAnswer) vaultDir = vaultAnswer;

      const tokenDefault = token || generatePairingToken();
      const tokenAnswer = (
        await rl.question(`Shared 32-hex pairing token [Enter to ${token ? 'keep current' : 'generate new'}]: `)
      ).trim();
      token = tokenAnswer || tokenDefault;

      const offlineAnswer = (
        await rl.question(`Enable offline arXiv/PMC fallback when extension is disconnected? [${offlineFallback ? 'Y/n' : 'y/N'}]: `)
      ).trim().toLowerCase();
      if (offlineAnswer === 'y' || offlineAnswer === 'yes') offlineFallback = true;
      if (offlineAnswer === 'n' || offlineAnswer === 'no') offlineFallback = false;
    } finally {
      rl.close();
    }
  } else if (!token) {
    token = generatePairingToken();
  }

  const expandedVault = expandHome(vaultDir);
  const resolvedVault = expandedVault ? path.resolve(expandedVault) : '';
  const data = {
    token,
    vaultDir: resolvedVault,
    offlineFallback,
    ports: {
      zhihu: existing.sources.zhihu.port ?? DEFAULT_PORTS.zhihu,
      arxiv: existing.sources.arxiv.port ?? DEFAULT_PORTS.arxiv,
      journal: existing.sources.journal.port ?? DEFAULT_PORTS.journal,
    },
    subdirs: {
      zhihu: existing.sources.zhihu.defaultSubdir || DEFAULT_SUBDIRS.zhihu,
      arxiv: existing.sources.arxiv.defaultSubdir || DEFAULT_SUBDIRS.arxiv,
      journal: existing.sources.journal.defaultSubdir || DEFAULT_SUBDIRS.journal,
    },
  };

  const savedPath = writeConfigFile(data, existing.configPath);
  const snippet = buildClientSnippet({ vaultDir: resolvedVault, token, useConfigFile: true });

  output.write(`\nSaved to-md-mcp config to: ${savedPath} (permissions 0600)\n\n`);
  output.write('1) Pair the browser extensions: in ONE extension open Settings -> Agent / MCP, turn on the local bridge, and paste this key into "Pairing key". In the others just turn on the bridge, then select Allow in the first one:\n');
  output.write(`   Pairing key   : ${token}\n`);
  output.write(`   zhihu-md      : ws://127.0.0.1:${data.ports.zhihu}\n`);
  output.write(`   arxiv-md      : ws://127.0.0.1:${data.ports.arxiv}\n`);
  output.write(`   journal-md    : ws://127.0.0.1:${data.ports.journal}\n`);
  if (resolvedVault) {
    output.write(`   Vault Dir     : ${resolvedVault}\n`);
  }
  output.write(`   Older extension builds show a read-only token: copy each extension's token into "tokens": { "zhihu", "arxiv", "journal" } in ${savedPath} instead.\n`);
  output.write('\n2) Add this single MCP entry to Claude Code / Cursor / Claude Desktop:\n');
  output.write(JSON.stringify(snippet, null, 2) + '\n\n');
  output.write('3) Tip: Run `npx to-md-mcp doctor` to verify connections, or `npx to-md-mcp daemon` for standalone Vault Save.\n');

  return { configPath: savedPath, config: data, snippet };
}
