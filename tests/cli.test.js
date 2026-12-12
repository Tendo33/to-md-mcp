import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, loadConfig, expandHome } from '../src/config.js';
import { runInit } from '../src/cli/init.js';
import { runDoctor } from '../src/cli/doctor.js';
import { createBridgePool } from '../src/bridge/bridge-pool.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin', 'to-md-mcp.js');

test('parseCliArgs parses commands, flags, boolean flags, and equals syntax', () => {
  const parsed = parseCliArgs(['init', '--vault=/tmp/vault', '--yes', 'extra-pos', '--zhihu-port', '18001']);
  assert.equal(parsed.command, 'init');
  assert.equal(parsed.flags.vault, '/tmp/vault');
  assert.equal(parsed.flags.yes, true);
  assert.deepEqual(parsed.positionals, ['extra-pos']);
  assert.equal(parsed.flags['zhihu-port'], '18001');
  assert.equal(expandHome('~/Obsidian'), path.join(os.homedir(), 'Obsidian'));
  assert.equal(expandHome('~'), os.homedir());

  const clampedLow = loadConfig({ flags: { config: '/nonexistent-cfg.json', timeout: '-50' }, env: {} });
  assert.equal(clampedLow.requestTimeoutMs, 90000);
  const clampedHigh = loadConfig({ flags: { config: '/nonexistent-cfg.json', timeout: '9999999' }, env: {} });
  assert.equal(clampedHigh.requestTimeoutMs, 600000);
});

test('runInit creates 0600 config file and runDoctor detects live bridge pool', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-cli-'));
  const cfgPath = path.join(tmp, 'config.json');
  const vaultDir = path.join(tmp, 'Vault');
  await fs.mkdir(vaultDir, { recursive: true });

  let outText = '';
  const fakeOut = { write: (s) => { outText += s; } };

  try {
    const res = await runInit({
      flags: { yes: true, config: cfgPath, 'vault-dir': vaultDir },
      env: {},
      output: fakeOut,
    });
    assert.equal(res.config.token.length, 32);
    assert.equal(res.config.vaultDir, vaultDir);
    assert.match(outText, /to-md-mcp/);

    // Verify --rotate-token issues a fresh token while preserving vaultDir
    const rotated = await runInit({
      flags: { yes: true, 'rotate-token': true, config: cfgPath },
      env: {},
      output: { write: () => {} },
    });
    assert.equal(rotated.config.token.length, 32);
    assert.notEqual(rotated.config.token, res.config.token);
    assert.equal(rotated.config.vaultDir, vaultDir);

    // Start live bridge pool on ephemeral ports and verify doctor probes them
    const liveCfg = loadConfig({
      flags: { config: cfgPath, 'zhihu-port': '0', 'arxiv-port': '0', 'journal-port': '0' },
      env: {},
    });
    const pool = createBridgePool({ config: liveCfg });
    const bound = await pool.startAll();
    try {
      let doctorOut = '';
      const report = await runDoctor({
        flags: {
          config: cfgPath,
          json: true,
          'zhihu-port': String(bound.zhihu.address.port),
          'arxiv-port': String(bound.arxiv.address.port),
          'journal-port': String(bound.journal.address.port),
        },
        env: {},
        output: { write: (s) => { doctorOut += s; } },
      });
      assert.equal(report.nodeSupported, true);
      assert.equal(report.configExists, true);
      if (process.platform !== 'win32') {
        assert.equal(report.configMode, '0600');
        assert.equal(report.configPermissionsOk, true);
      }
      assert.equal(report.vaultWritable, true);
      assert.equal(report.bridges.zhihu.status, 'listening');
      assert.equal(report.bridges.arxiv.status, 'listening');
      assert.equal(report.bridges.journal.status, 'listening');
      assert.equal(JSON.parse(doctorOut).tokenConfigured, true);

      // Verify overly permissive config file triggers a warning on POSIX
      if (process.platform !== 'win32') {
        await fs.chmod(cfgPath, 0o644);
        let warnText = '';
        const warnReport = await runDoctor({
          flags: {
            config: cfgPath,
            'zhihu-port': String(bound.zhihu.address.port),
            'arxiv-port': String(bound.arxiv.address.port),
            'journal-port': String(bound.journal.address.port),
          },
          env: {},
          output: { write: (s) => { warnText += s; } },
        });
        assert.equal(warnReport.configMode, '0644');
        assert.equal(warnReport.configPermissionsOk, false);
        assert.match(warnText, /chmod 600/);
      }
    } finally {
      await pool.stopAll();
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('CLI binary responds to --version and --help cleanly', () => {
  const ver = execFileSync(process.execPath, [BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.match(ver, /^\d+\.\d+\.\d+$/);

  const help = execFileSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.match(help, /to-md-mcp init/);
  assert.match(help, /to-md-mcp doctor/);
  assert.match(help, /to-md-mcp daemon/);
});
