/**
 * Environment & connectivity diagnostics (`to-md-mcp doctor`).
 * Inspects config file, pairing token, Vault directory writability, and loopback bridge ports.
 */

import fs from 'node:fs/promises';
import http from 'node:http';
import { SOURCES, loadConfig } from '../config.js';
import { probeLiveIpcDaemon } from '../bridge/ipc-proxy.js';

function probeBridgePort(host, port, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: '/', timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve({ status: 'listening', httpStatus: res.statusCode, payload: parsed });
        } catch {
          resolve({ status: 'occupied_other', httpStatus: res.statusCode, payload: null });
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve({ status: 'timeout', payload: null });
    });
    req.on('error', (err) => {
      if (err.code === 'ECONNREFUSED') {
        resolve({ status: 'free', payload: null });
      } else {
        resolve({ status: 'error', error: err.message, payload: null });
      }
    });
  });
}

export async function runDoctor({
  flags = {},
  env = process.env,
  output = process.stdout,
} = {}) {
  const config = loadConfig({ flags, env });
  const nodeMajor = Number.parseInt(String(process.versions.node || '').split('.')[0], 10);
  const report = {
    nodeVersion: process.version,
    nodeSupported: Number.isFinite(nodeMajor) && nodeMajor >= 20,
    configPath: config.configPath,
    configExists: config.configExists,
    configMode: null,
    configPermissionsOk: null,
    tokenConfigured: Boolean(config.token),
    vaultDir: config.vaultDir || null,
    vaultWritable: null,
    offlineFallback: config.offlineFallback,
    cacheDir: config.cacheDir || null,
    sharedDaemon: null,
    bridges: {},
  };

  const liveDaemon = await probeLiveIpcDaemon({ config, ipcFile: config.ipcFile });
  if (liveDaemon) {
    report.sharedDaemon = {
      running: true,
      pid: liveDaemon.info.pid,
      ipcPort: liveDaemon.info.port,
    };
  }

  if (config.configExists && process.platform !== 'win32') {
    try {
      const st = await fs.stat(config.configPath);
      const mode = st.mode & 0o777;
      report.configMode = `0${mode.toString(8).padStart(3, '0')}`;
      report.configPermissionsOk = (mode & 0o077) === 0;
    } catch {
      report.configMode = null;
      report.configPermissionsOk = null;
    }
  }

  if (config.vaultDir) {
    try {
      await fs.access(config.vaultDir, fs.constants.W_OK);
      report.vaultWritable = true;
    } catch {
      report.vaultWritable = false;
    }
  }

  for (const id of SOURCES) {
    const src = config.sources[id];
    const probe = await probeBridgePort(config.host, src.port);
    report.bridges[id] = {
      name: src.name,
      port: src.port,
      tokenConfigured: Boolean(src.token),
      ...probe,
    };
  }

  if (flags.json) {
    output.write(JSON.stringify(report, null, 2) + '\n');
    return report;
  }

  output.write('\nto-md-mcp doctor\n');
  output.write('================\n');
  output.write(`Node.js         : ${report.nodeVersion}${report.nodeSupported ? ' (ok)' : ' (WARNING: Node.js >= 20 required)'}\n`);
  output.write(`Config file     : ${report.configPath} (${report.configExists ? 'found' : 'not found — run `to-md-mcp init`'})\n`);
  if (report.configMode !== null) {
    const permMsg = report.configPermissionsOk
      ? `${report.configMode} (ok)`
      : `${report.configMode} (WARNING: group/world accessible — run \`chmod 600 ${report.configPath}\`)`;
    output.write(`Config perms    : ${permMsg}\n`);
  }
  output.write(`Shared token    : ${report.tokenConfigured ? 'configured' : 'missing (open mode — recommended to set via `init`)'}\n`);
  if (report.vaultDir) {
    output.write(`Vault directory : ${report.vaultDir} (${report.vaultWritable ? 'writable' : 'NOT writable / missing'})\n`);
  } else {
    output.write('Vault directory : not configured (pass output_dir per call or run `to-md-mcp init`)\n');
  }
  output.write(`Offline fallback: ${report.offlineFallback ? 'enabled (arXiv / Europe PMC)' : 'disabled'}\n`);
  if (report.sharedDaemon?.running) {
    output.write(`Shared daemon   : running (pid ${report.sharedDaemon.pid}, IPC 127.0.0.1:${report.sharedDaemon.ipcPort})\n`);
  } else {
    output.write('Shared daemon   : not running (first client or `to-md-mcp daemon` will host automatically)\n');
  }
  output.write('\nBridge Ports:\n');

  for (const id of SOURCES) {
    const b = report.bridges[id];
    let summary = 'free (ready for to-md-mcp to bind)';
    if (b.status === 'listening') {
      const extConnected = Boolean(b.payload?.connected);
      const extVer = b.payload?.extension?.extensionVersion || '';
      summary = extConnected
        ? `RUNNING — extension connected${extVer ? ` (v${extVer})` : ''}`
        : 'RUNNING — waiting for browser extension to connect';
    } else if (b.status === 'occupied_other') {
      summary = `OCCUPIED by another HTTP process (HTTP ${b.httpStatus})`;
    } else if (b.status === 'timeout' || b.status === 'error') {
      summary = `probe ${b.status}${b.error ? `: ${b.error}` : ''}`;
    }
    output.write(`  - ${id.padEnd(7)} 127.0.0.1:${b.port} -> ${summary}\n`);
  }
  output.write('\n');

  return report;
}
