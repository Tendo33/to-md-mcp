import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createMcpServer } from '../src/mcp-server.js';

function createFakePool({ connected = {}, handlers = {}, activeSource = null } = {}) {
  const calls = [];
  const makeBridge = (id) => ({
    sourceId: id,
    isConnected: () => Boolean(connected[id]),
    getStatus: () => ({ source: id, connected: Boolean(connected[id]), listening: true }),
    call: async (method, params) => {
      calls.push({ source: id, method, params });
      if (handlers[id]) return handlers[id](method, params);
      return { filename: `${id}.md`, title: `${id} title`, content: `# ${id}\n\nbody` };
    },
  });
  const map = { zhihu: makeBridge('zhihu'), arxiv: makeBridge('arxiv'), journal: makeBridge('journal') };
  return {
    calls,
    getBridge: (id) => map[id],
    getStatus: () => ({
      router: 'to-md-mcp',
      listeningCount: 3,
      connectedCount: Object.values(connected).filter(Boolean).length,
      bridges: {
        zhihu: map.zhihu.getStatus(),
        arxiv: map.arxiv.getStatus(),
        journal: map.journal.getStatus(),
      },
    }),
    findActiveTabSource: async () => (activeSource ? { source: activeSource, info: { supported: true } } : null),
  };
}

test('JSON-RPC lifecycle: initialize, tools/list, notifications, unknown method', async () => {
  const config = loadConfig({ flags: { config: '/nonexistent/to-md.json' }, env: {} });
  const mcp = createMcpServer({ bridgePool: createFakePool(), config });

  const init = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(init.result.serverInfo.name, 'to-md-mcp');

  const list = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const names = list.result.tools.map((t) => t.name);
  assert.deepEqual(names, [
    'save_url',
    'read_url',
    'inspect_document',
    'read_section',
    'get_table',
    'search_document',
    'get_equation',
    'list_references',
    'save_active_tab',
    'batch_save',
    'convert_offline',
    'bridge_status',
  ]);

  // Notification returns null
  assert.equal(await mcp.handleJsonRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);

  const missing = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 3, method: 'nope' });
  assert.equal(missing.error.code, -32601);
});

test('routes save_url, read_url, save_active_tab, and batch_save using exact extension RPC actions', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-mcp-'));
  try {
    const config = loadConfig({
      flags: { 'vault-dir': tmp, config: path.join(tmp, 'none.json') },
      env: {},
    });
    const pool = createFakePool({
      connected: { zhihu: true, arxiv: true, journal: true },
      activeSource: 'journal',
      handlers: {
        zhihu: (_m, params) => ({
          folderName: 'MyFav',
          splitFiles: [
            { filename: 'INDEX.md', content: '# Index' },
            { filename: '01.md', content: `# From ${params.url}` },
          ],
        }),
        arxiv: (_m, params) => ({
          filename: '1706.03762.md',
          title: 'Attention',
          content: `# Paper ${params.paper}`,
        }),
        journal: () => ({
          filename: 'nature-paper.md',
          title: 'Nature Paper',
          content: '# Nature Full Text',
        }),
      },
    });

    const mcp = createMcpServer({ bridgePool: pool, config });

    // 1. arXiv uses export_paper
    const arxivSaved = await mcp.executeTool('save_url', {
      url: '1706.03762',
      append_bibtex: true,
    });
    assert.equal(arxivSaved.source, 'arxiv');
    assert.ok(arxivSaved.markdownPath.includes(path.join('Papers', 'arXiv', '1706.03762.md')));
    assert.equal(pool.calls[0].method, 'export_paper');
    assert.equal(pool.calls[0].params.paper, '1706.03762');
    assert.equal(pool.calls[0].params.options.appendBibtex, true);

    // 2. Zhihu uses export_url and persists split export
    const zhSaved = await mcp.executeTool('save_url', {
      url: 'https://www.zhihu.com/collection/123',
      split_export: true,
    });
    assert.equal(zhSaved.split, true);
    assert.equal(zhSaved.savedFiles.length, 2);
    assert.equal(pool.calls[1].method, 'export_url');

    // 3. save_active_tab probes active source (journal) and returns markdown when return_only=true
    const active = await mcp.executeTool('save_active_tab', { return_only: true });
    assert.equal(active.source, 'journal');
    assert.match(active.markdown, /Nature Full Text/);

    // 4. batch_save handles mixed URLs and reports partial failures cleanly
    const batch = await mcp.executeTool('batch_save', {
      urls: ['1706.03762', 'https://unknown-host.invalid/page', 'https://www.nature.com/articles/s123'],
    });
    assert.equal(batch.total, 3);
    assert.equal(batch.succeeded, 2);
    assert.equal(batch.failedCount, 1);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('falls back to offline arXiv & Europe PMC JATS converters when extensions are disconnected', async () => {
  const config = loadConfig({ flags: { config: '/nonexistent/to-md.json' }, env: {} });
  const mockFetch = async (url) => {
    if (url.includes('export.arxiv.org')) {
      return {
        ok: true,
        text: async () => `
          <feed><entry>
            <title>Attention Is All You Need</title>
            <summary>We propose the Transformer.</summary>
            <published>2017-06-12T00:00:00Z</published>
            <author><name>Ashish Vaswani</name></author>
          </entry></feed>`,
      };
    }
    if (url.includes('arxiv.org/html/1706.03762')) {
      return {
        ok: true,
        text: async () => `<html><body><article><h1>Attention Is All You Need</h1><p>Formula: <math><annotation encoding="application/x-tex">E = mc^2</annotation></math></p>${'<p>Body sentence.</p>'.repeat(40)}</article></body></html>`,
      };
    }
    if (url.includes('europepmc') && url.includes('fullTextXML')) {
      return {
        ok: true,
        text: async () => `
          <article>
            <front><article-meta>
              <article-id pub-id-type="doi">10.1038/test</article-id>
              <article-id pub-id-type="pmc">PMC7654321</article-id>
              <title-group><article-title>Crispr Offline Test</article-title></title-group>
              <contrib-group><contrib contrib-type="author"><surname>Doudna</surname><given-names>Jennifer</given-names></contrib></contrib-group>
              <pub-date><year>2024</year></pub-date>
              <abstract><p>Short abstract.</p></abstract>
            </article-meta></front>
            <body><sec><title>Intro</title><p>Inline <inline-formula><tex-math>\\alpha + \\beta</tex-math></inline-formula>.</p></sec></body>
          </article>`,
      };
    }
    return { ok: false, status: 404, text: async () => '' };
  };

  const mcp = createMcpServer({
    bridgePool: createFakePool({ connected: {} }),
    config,
    fetchImpl: mockFetch,
  });

  const arxiv = await mcp.executeTool('read_url', {
    url: '1706.03762',
    front_matter_style: 'obsidian',
    append_bibtex: true,
  });
  assert.equal(arxiv.mode, 'offline');
  assert.match(arxiv.markdown, /\$E = mc\^2\$/);
  assert.match(arxiv.markdown, /## BibTeX/);
  assert.match(arxiv.markdown, /Ashish Vaswani/);

  const journal = await mcp.executeTool('read_url', {
    url: 'PMC7654321',
    append_bibtex: true,
  });
  assert.equal(journal.mode, 'offline');
  assert.match(journal.markdown, /Crispr Offline Test/);
  assert.match(journal.markdown, /\$\\alpha \+ \\beta\$/);

  // Zhihu requires extension when offline
  await assert.rejects(
    () => mcp.executeTool('read_url', { url: 'https://zhuanlan.zhihu.com/p/123' }),
    /Zhihu to Markdown browser extension is not connected/,
  );

  // Direct convert_offline tool
  const raw = await mcp.executeTool('convert_offline', {
    format: 'arxiv_html',
    title: 'Direct HTML',
    content: '<article><h2>Section</h2><p>Inline <math><annotation encoding="application/x-tex">x^2</annotation></math></p></article>',
  });
  assert.equal(raw.mode, 'offline');
  assert.match(raw.markdown, /## Section/);
  assert.match(raw.markdown, /\$x\^2\$/);
});

test('batch_save runs concurrently while preserving order and retrying transient 503', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-batch-'));
  let htmlAttempts = 0;
  const mockFetch = async (url) => {
    if (url.includes('export.arxiv.org')) {
      return {
        ok: true,
        status: 200,
        text: async () => '<feed><entry><title>Retry Paper</title><summary>Abstract</summary><published>2026-01-01</published></entry></feed>',
      };
    }
    if (url.includes('arxiv.org/html/2401.00001')) {
      htmlAttempts += 1;
      if (htmlAttempts === 1) {
        return { ok: false, status: 503, text: async () => 'Busy' };
      }
      return {
        ok: true,
        status: 200,
        text: async () => `<article><h1>Paper 1</h1><p>${'Long paper content. '.repeat(35)}</p></article>`,
      };
    }
    if (url.includes('arxiv.org/html/2401.00002')) {
      return {
        ok: true,
        status: 200,
        text: async () => `<article><h1>Paper 2</h1><p>${'Second paper body. '.repeat(35)}</p></article>`,
      };
    }
    return { ok: false, status: 404, text: async () => 'not found' };
  };

  try {
    const config = loadConfig({ flags: { config: '/nonexistent-to-md.json' }, env: {} });
    const mcp = createMcpServer({
      bridgePool: createFakePool(),
      config,
      fetchImpl: mockFetch,
    });
    const res = await mcp.executeTool('batch_save', {
      urls: ['2401.00001', 'https://zhuanlan.zhihu.com/p/999', '2401.00002'],
      output_dir: tmp,
      concurrency: 3,
    });
    assert.equal(res.total, 3);
    assert.equal(res.succeeded, 2);
    assert.equal(res.failedCount, 1);
    assert.equal(htmlAttempts, 2);
    assert.deepEqual(
      res.saved.map((item) => item.url),
      ['2401.00001', '2401.00002'],
    );
    assert.equal(res.failed[0].url, 'https://zhuanlan.zhihu.com/p/999');
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
