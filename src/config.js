/**
 * Configuration loader for to-md-mcp.
 * Precedence: CLI flags > Environment variables > ~/.to-md-mcp.json > Defaults.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CONFIG_PATH = path.join(os.homedir(), '.to-md-mcp.json');
const BOOLEAN_FLAGS = new Set(['yes', 'non-interactive', 'json', 'help', 'version', 'rotate-token']);

/**
 * Expand a leading `~` or `~/` path to the current user's home directory.
 * @param {string} input
 * @returns {string}
 */
export function expandHome(input) {
  const s = String(input ?? '').trim();
  if (!s) return '';
  if (s === '~') return os.homedir();
  if (s.startsWith('~/') || s.startsWith('~\\')) {
    return path.join(os.homedir(), s.slice(2));
  }
  return s;
}

export const SOURCES = Object.freeze(['zhihu', 'arxiv', 'journal']);

export const DEFAULT_PORTS = Object.freeze({
  zhihu: 17389,
  arxiv: 17390,
  journal: 17391,
});

export const DEFAULT_SUBDIRS = Object.freeze({
  zhihu: 'Zhihu',
  arxiv: 'Papers/arXiv',
  journal: 'Papers/Journal',
});

export const SOURCE_META = Object.freeze({
  zhihu: {
    id: 'zhihu',
    name: 'Zhihu to Markdown',
    serviceName: 'zhihu-md-mcp-bridge',
    defaultPort: DEFAULT_PORTS.zhihu,
    defaultSubdir: DEFAULT_SUBDIRS.zhihu,
    envPort: 'ZHIHU_MD_PORT',
    envToken: 'ZHIHU_MD_TOKEN',
    envVaultDir: 'ZHIHU_MD_VAULT_DIR',
    fallbackStem: 'zhihu-article',
  },
  arxiv: {
    id: 'arxiv',
    name: 'arXiv to Markdown',
    serviceName: 'arxiv-md-mcp-bridge',
    defaultPort: DEFAULT_PORTS.arxiv,
    defaultSubdir: DEFAULT_SUBDIRS.arxiv,
    envPort: 'ARXIV_MD_PORT',
    envToken: 'ARXIV_MD_TOKEN',
    envVaultDir: 'ARXIV_MD_VAULT_DIR',
    fallbackStem: 'arxiv-paper',
  },
  journal: {
    id: 'journal',
    name: 'Journal to Markdown',
    serviceName: 'journal-md-mcp-bridge',
    defaultPort: DEFAULT_PORTS.journal,
    defaultSubdir: DEFAULT_SUBDIRS.journal,
    envPort: 'JOURNAL_MD_PORT',
    envToken: 'JOURNAL_MD_TOKEN',
    envVaultDir: 'JOURNAL_MD_VAULT_DIR',
    fallbackStem: 'journal-article',
  },
});

function parsePort(value, fallback) {
  if (value == null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0 || num > 65535) return fallback;
  return num;
}

function parseBool(value, fallback) {
  if (value == null || value === '') return fallback;
  const s = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(s)) return true;
  if (['0', 'false', 'no', 'off'].includes(s)) return false;
  return fallback;
}

/**
 * Parse simple CLI flags (`--key value`, `--key=value`, `--flag`).
 * @param {string[]} argv
 * @returns {{ command: string, flags: Record<string, string | boolean>, positionals: string[] }}
 */
export function parseCliArgs(argv = []) {
  const args = Array.isArray(argv) ? argv : [];
  const flags = {};
  const positionals = [];
  let command = 'serve';

  let i = 0;
  if (args[0] && !args[0].startsWith('-')) {
    const first = args[0].toLowerCase();
    if (['serve', 'init', 'doctor', 'daemon', 'help', 'version'].includes(first)) {
      command = first;
      i = 1;
    }
  }

  for (; i < args.length; i += 1) {
    const token = args[i];
    if (token === '-h' || token === '--help') {
      flags.help = true;
      continue;
    }
    if (token === '-v' || token === '--version') {
      flags.version = true;
      continue;
    }
    if (!token.startsWith('--')) {
      positionals.push(token);
      continue;
    }
    const body = token.slice(2);
    const eqIdx = body.indexOf('=');
    if (eqIdx !== -1) {
      flags[body.slice(0, eqIdx)] = body.slice(eqIdx + 1);
      continue;
    }
    const next = args[i + 1];
    if (!BOOLEAN_FLAGS.has(body) && next !== undefined && !next.startsWith('-')) {
      flags[body] = next;
      i += 1;
    } else {
      flags[body] = true;
    }
  }

  return { command, flags, positionals };
}

/**
 * Read JSON config file if it exists.
 * @param {string} configPath
 * @returns {Record<string, any>}
 */
export function readConfigFile(configPath = DEFAULT_CONFIG_PATH) {
  try {
    if (!configPath || !fs.existsSync(configPath)) return {};
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Write JSON config file safely (mode 0o600 since it contains pairing token).
 * @param {Record<string, any>} data
 * @param {string} [configPath]
 */
export function writeConfigFile(data, configPath = DEFAULT_CONFIG_PATH) {
  const abs = path.resolve(configPath);
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(abs)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, encoding: 'utf8' });
    try {
      fs.chmodSync(tmp, 0o600);
    } catch {
      // Ignore on platforms where chmod is unsupported
    }
    fs.renameSync(tmp, abs);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
  return abs;
}

/**
 * Resolve full runtime config from CLI flags, env vars, and ~/.to-md-mcp.json.
 * @param {{ flags?: Record<string, any>, env?: Record<string, string | undefined>, configPath?: string }} [input]
 */
export function loadConfig({
  flags = {},
  env = process.env,
  configPath = undefined,
} = {}) {
  const resolvedConfigPath = path.resolve(
    expandHome(String(flags.config || env.TO_MD_CONFIG || configPath || DEFAULT_CONFIG_PATH)),
  );
  const fileCfg = readConfigFile(resolvedConfigPath);
  const filePorts = fileCfg.ports && typeof fileCfg.ports === 'object' ? fileCfg.ports : {};
  const fileTokens = fileCfg.tokens && typeof fileCfg.tokens === 'object' ? fileCfg.tokens : {};
  const fileSubdirs = fileCfg.subdirs && typeof fileCfg.subdirs === 'object' ? fileCfg.subdirs : {};

  const sharedToken = String(
    flags.token || env.TO_MD_TOKEN || fileCfg.token || '',
  ).trim();

  const sharedVaultRaw = expandHome(
    String(flags['vault-dir'] || flags.vault || env.TO_MD_VAULT_DIR || fileCfg.vaultDir || ''),
  );
  const vaultDir = sharedVaultRaw ? path.resolve(sharedVaultRaw) : '';

  const offlineFallback = parseBool(
    flags['offline-fallback'] ?? env.TO_MD_OFFLINE_FALLBACK ?? fileCfg.offlineFallback,
    true,
  );

  const rawTimeout = Number(
    flags.timeout || env.TO_MD_TIMEOUT_MS || fileCfg.requestTimeoutMs || 90000,
  );
  const requestTimeoutMs = Number.isFinite(rawTimeout) && rawTimeout >= 1000
    ? Math.min(600000, Math.floor(rawTimeout))
    : 90000;

  const cacheDirRaw = expandHome(
    String(flags['cache-dir'] || env.TO_MD_CACHE_DIR || fileCfg.cacheDir || path.join(os.homedir(), '.to-md-mcp', 'cache')),
  );
  const cacheDir = cacheDirRaw ? path.resolve(cacheDirRaw) : '';

  const rawCacheTtl = Number(
    flags['cache-ttl-ms'] || env.TO_MD_CACHE_TTL_MS || fileCfg.cacheTtlMs || 24 * 60 * 60 * 1000,
  );
  const cacheTtlMs = Number.isFinite(rawCacheTtl) && rawCacheTtl >= 0
    ? Math.floor(rawCacheTtl)
    : 24 * 60 * 60 * 1000;

  const ipcFileRaw = expandHome(
    String(flags['ipc-file'] || env.TO_MD_IPC_FILE || fileCfg.ipcFile || path.join(os.homedir(), '.to-md-mcp', 'daemon.json')),
  );
  const ipcFile = ipcFileRaw ? path.resolve(ipcFileRaw) : '';

  const sources = {};
  for (const id of SOURCES) {
    const meta = SOURCE_META[id];
    const port = parsePort(
      flags[`${id}-port`] ?? env[meta.envPort] ?? filePorts[id],
      meta.defaultPort,
    );
    const token = String(
      flags[`${id}-token`] || env[meta.envToken] || fileTokens[id] || sharedToken || '',
    ).trim();
    const specificVault = expandHome(
      String(flags[`${id}-vault-dir`] || env[meta.envVaultDir] || ''),
    );
    const subdir = String(
      fileSubdirs[id] !== undefined ? fileSubdirs[id] : meta.defaultSubdir,
    ).trim();

    sources[id] = {
      id,
      name: meta.name,
      serviceName: meta.serviceName,
      port,
      token,
      vaultDir: specificVault ? path.resolve(specificVault) : vaultDir,
      defaultSubdir: specificVault ? '' : subdir,
      fallbackStem: meta.fallbackStem,
    };
  }

  return {
    configPath: resolvedConfigPath,
    configExists: fs.existsSync(resolvedConfigPath),
    host: '127.0.0.1',
    token: sharedToken,
    vaultDir,
    cacheDir,
    cacheTtlMs,
    ipcFile,
    offlineFallback,
    requestTimeoutMs,
    sources,
  };
}
