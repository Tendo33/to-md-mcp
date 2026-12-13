import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { buildQualityReport } from '../src/quality.js';
import { jatsXmlToMarkdown } from '../src/offline/markdown-utils.js';
import { createSnapshotCache } from '../src/storage/snapshot-cache.js';
import { createMcpServer } from '../src/mcp-server.js';
import { acquireSharedBridgePool } from '../src/bridge/ipc-proxy.js';

test('buildQualityReport faithfully surfaces incomplete, abstractOnly, truncated, and image warnings', () => {
  const arxivIncomplete = buildQualityReport({
    incomplete: true,
    integrity: { incomplete: true, warnings: ['Missing appendix'], missingSections: ['Appendix A'] },
  }, { source: 'arxiv', mode: 'extension' });
  assert.equal(arxivIncomplete.complete, false);
  assert.equal(arxivIncomplete.partial, true);
  assert.equal(arxivIncomplete.incomplete, true);
  assert.ok(arxivIncomplete.warnings.some((w) => w.includes('Missing appendix')));

  const journalAbs = buildQualityReport({
    abstractOnly: true,
    route: 'abstract',
    notices: ['Paywalled full text'],
    failedImages: 2,
  }, { source: 'journal', mode: 'extension' });
  assert.equal(journalAbs.complete, false);
  assert.equal(journalAbs.partial, true);
  assert.equal(journalAbs.abstractOnly, true);
  assert.equal(journalAbs.failedImages, 2);
  assert.ok(journalAbs.warnings.some((w) => w.includes('Paywalled full text')));
  assert.ok(journalAbs.warnings.some((w) => w.includes('2 image(s) failed')));

  const zhihuTrunc = buildQualityReport({
    truncated: { reason: 'max_answers', message: 'Capped at 20 answers' },
  }, { source: 'zhihu', mode: 'extension' });
  assert.equal(zhihuTrunc.complete, false);
  assert.equal(zhihuTrunc.partial, true);
  assert.equal(zhihuTrunc.truncated, true);
  assert.ok(zhihuTrunc.warnings.includes('Capped at 20 answers'));
});

test('jatsXmlToMarkdown extracts <back> <ref-list> into ## References', () => {
  const xml = `
    <article>
      <front><article-meta><title-group><article-title>Sample JATS</article-title></title-group></article-meta></front>
      <body><sec><title>Intro</title><p>See [1].</p></sec></body>
      <back>
        <ref-list>
          <ref id="r1">
            <label>1</label>
            <mixed-citation>Vaswani A et al. Attention Is All You Need. 2017. <pub-id pub-id-type="doi">10.48550/arXiv.1706.03762</pub-id></mixed-citation>
          </ref>
          <ref id="r2">
            <label>2</label>
            <element-citation>
              <person-group><name><surname>Devlin</surname><given-names>Jacob</given-names></name></person-group>
              <year>2019</year>
              <article-title>BERT</article-title>
              <source>NAACL</source>
            </element-citation>
          </ref>
        </ref-list>
      </back>
    </article>`;
  const parsed = jatsXmlToMarkdown(xml);
  assert.equal(parsed.references.length, 2);
  assert.equal(parsed.references[0].doi, '10.48550/arXiv.1706.03762');
  assert.match(parsed.body, /## References/);
  assert.match(parsed.body, /Vaswani A et al\./);
  assert.match(parsed.body, /Devlin Jacob \(2019\) BERT\. \*NAACL\*/);
});

test('progressive reading tools (inspect_document, read_section, get_table, list_references) & MCP resources work over snapshot cache', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-prog-'));
  try {
    const samplePaper = `---
title: "Scaling Laws Demo"
arxiv_id: "2401.99999"
---

# Scaling Laws Demo

## Abstract

We study scaling laws in detail.

## Methods

Our loss function is:

$$
L(N) = (N_c / N)^\\alpha
$$

*Table 1: Benchmark results*

| Model | Params | Score |
| --- | --- | --- |
| Small | 1B | 72.1 |
| Large | 7B | 85.4 |

### Hyperparameters

Learning rate is 3e-4.

## References

1. Vaswani et al. Attention Is All You Need. arXiv:1706.03762
2. Kaplan et al. Scaling Laws. https://doi.org/10.1000/scaling.2020
`;

    let extensionCalls = 0;
    const fakePool = {
      getBridge: (id) => ({
        isConnected: () => id === 'arxiv',
        call: async () => {
          extensionCalls += 1;
          return {
            filename: '2401.99999.md',
            title: 'Scaling Laws Demo',
            content: samplePaper,
            incomplete: true,
            integrity: { incomplete: true, warnings: ['Appendix truncated'] },
          };
        },
      }),
      getStatus: () => ({ router: 'to-md-mcp', listeningCount: 3, connectedCount: 1, bridges: {} }),
      findActiveTabSource: async () => null,
    };

    const config = loadConfig({
      flags: { config: path.join(tmp, 'none.json'), 'cache-dir': path.join(tmp, 'cache'), 'offline-fallback': 'false' },
      env: {},
    });
    const cache = createSnapshotCache({ cacheDir: config.cacheDir, persist: true });
    const mcp = createMcpServer({ bridgePool: fakePool, config, snapshotCache: cache });

    // 1. inspect_document fetches once, populates cache, and surfaces QualityReport truthfully
    const inspected = await mcp.executeTool('inspect_document', { url: '2401.99999' });
    assert.equal(extensionCalls, 1);
    assert.equal(inspected.cached, false);
    assert.equal(inspected.quality.partial, true);
    assert.equal(inspected.quality.incomplete, true);
    assert.ok(inspected.quality.warnings.includes('Appendix truncated'));
    assert.equal(inspected.tables.length, 1);
    assert.equal(inspected.equations.length, 1);
    assert.equal(inspected.stats.referenceCount, 2);
    assert.ok(inspected.snapshotId.startsWith('snap_'));
    assert.equal(inspected.docId, inspected.snapshotId);
    assert.ok(inspected.documentId.startsWith('doc_'));

    // 2. read_section hits cache (zero extra extension RPC) and includes nested subsection
    const sec = await mcp.executeTool('read_section', {
      doc_id: inspected.docId,
      heading: 'Methods',
    });
    assert.equal(extensionCalls, 1);
    assert.equal(sec.cached, true);
    assert.match(sec.markdown, /Our loss function/);
    assert.match(sec.markdown, /Hyperparameters/);
    assert.equal(sec.nextSectionTitle, 'References');

    // 3. get_table returns structured rows & headers
    const tbl = await mcp.executeTool('get_table', { doc_id: inspected.docId, table_index: 1 });
    assert.deepEqual(tbl.table.headers, ['Model', 'Params', 'Score']);
    assert.equal(tbl.table.rowCount, 2);
    assert.equal(tbl.table.rows[1][2], '85.4');

    // 4. list_references filters and extracts arXiv ID / DOI
    const refs = await mcp.executeTool('list_references', { doc_id: inspected.docId, query: 'scaling' });
    assert.equal(refs.totalReferences, 2);
    assert.equal(refs.matchedCount, 1);
    assert.equal(refs.references[0].doi, '10.1000/scaling.2020');

    // 5. MCP resources/list and resources/read work for both doc and section URIs
    const resList = await mcp.handleJsonRpc({ jsonrpc: '2.0', id: 10, method: 'resources/list' });
    assert.equal(resList.result.resources.length, 1);
    assert.equal(resList.result.resources[0].uri, `tomd://doc/${inspected.docId}`);

    const secRead = await mcp.handleJsonRpc({
      jsonrpc: '2.0',
      id: 11,
      method: 'resources/read',
      params: { uri: `tomd://doc/${inspected.docId}/section/${sec.section.id}` },
    });
    assert.match(secRead.result.contents[0].text, /Our loss function/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('cascades to offline fallback when connected extension RPC fails', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-cascade-'));
  try {
    const fakePool = {
      getBridge: () => ({
        isConnected: () => true,
        call: async () => {
          throw new Error('Tab navigation timed out');
        },
      }),
      getStatus: () => ({}),
      findActiveTabSource: async () => null,
    };
    const fakeFetch = async (url) => {
      if (url.includes('export.arxiv.org/api/query')) {
        return {
          ok: true,
          status: 200,
          headers: new Map(),
          text: async () => '<feed><entry><title>Cascade Paper</title><summary>Abstract text</summary><published>2024-01-01</published></entry></feed>',
        };
      }
      return { ok: false, status: 404, headers: new Map(), body: null, text: async () => '' };
    };
    const config = loadConfig({
      flags: { config: path.join(tmp, 'none.json'), 'cache-dir': path.join(tmp, 'cache') },
      env: {},
    });
    const mcp = createMcpServer({ bridgePool: fakePool, config, fetchImpl: fakeFetch });

    const out = await mcp.executeTool('read_url', { url: '2401.12345' });
    assert.equal(out.mode, 'offline');
    assert.equal(out.partial, true);
    assert.equal(out.quality.fallbackUsed, true);
    assert.equal(out.quality.abstractOnly, true);
    assert.match(out.quality.fallbackReason, /Tab navigation timed out/);
    assert.match(out.markdown, /Cascade Paper/);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('shared daemon IPC proxy prevents port collisions between sibling clients', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-ipc-'));
  const ipcFile = path.join(tmp, 'daemon.json');
  const config = loadConfig({
    flags: {
      config: path.join(tmp, 'none.json'),
      'zhihu-port': '0',
      'arxiv-port': '0',
      'journal-port': '0',
      'ipc-file': ipcFile,
    },
    env: {},
  });

  const owner = await acquireSharedBridgePool({ config, ipcFile, allowProxy: true });
  try {
    assert.equal(owner.isProxy, false);
    assert.equal(owner.getStatus().sharedDaemon.mode, 'owner');

    const sibling = await acquireSharedBridgePool({ config, ipcFile, allowProxy: true });
    assert.equal(sibling.isProxy, true);
    assert.equal(sibling.ownerPid, process.pid);
    const proxiedStatus = await sibling.getStatusAsync();
    assert.equal(proxiedStatus.sharedDaemon.mode, 'proxy');
    assert.equal(proxiedStatus.listeningCount, 3);
    await sibling.stopAll();
  } finally {
    await owner.stopAll();
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('closes Codex P0/P1 invariants: variant cache isolation, immutable snapshots, quality-driven cascade, bodyless JATS, DOI query/CN refs, resumable cursor, and proxy stale-status clear', async () => {
  const { classifyTarget } = await import('../src/router.js');
  const { indexMarkdownDocument, extractSectionMarkdown } = await import('../src/document-index.js');
  const { convertOfflineContent } = await import('../src/offline/fallbacks.js');

  // 1. DOI URL strips query & fragment cleanly
  assert.equal(classifyTarget('https://doi.org/10.1000/abc?utm_source=x#fig').id, '10.1000/abc');

  // 2. Chinese "## 参考文献" heading + balanced-paren DOI in reference
  const cnIdx = indexMarkdownDocument('# 论文\n\n## 参考文献\n\n1. 张三. 测试文献. 10.1000/x(1).\n');
  assert.equal(cnIdx.references.length, 1);
  assert.equal(cnIdx.references[0].doi, '10.1000/x(1)');

  // 3. Bodyless JATS reports abstractOnly / incomplete
  const bodyless = convertOfflineContent({
    format: 'jats_xml',
    content: '<article><front><article-meta><title-group><article-title>Only Abs</article-title></title-group><abstract><p>Short.</p></abstract></article-meta></front><back><ref-list><ref><mixed-citation>Ref 1. 10.1000/x(1)</mixed-citation></ref></ref-list></back></article>',
  });
  const bodylessQ = buildQualityReport(bodyless, { source: 'journal', mode: 'offline' });
  assert.equal(bodylessQ.complete, false);
  assert.equal(bodylessQ.abstractOnly, true);

  // 4. Resumable cursor across a long section
  const longSectionMd = `# Doc\n\n## Long\n\n${Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1}: ${'word '.repeat(25)}`).join('\n\n')}\n\n## Next\n\nDone.`;
  const longIdx = indexMarkdownDocument(longSectionMd);
  const chunk1 = extractSectionMarkdown(longSectionMd, longIdx, { heading: 'Long', maxTokens: 80, cursor: 0 });
  assert.equal(chunk1.hasMore, true);
  assert.ok(chunk1.nextCursor > 0);
  const chunk2 = extractSectionMarkdown(longSectionMd, longIdx, { heading: 'Long', maxTokens: 800, cursor: chunk1.nextCursor });
  assert.equal(chunk2.hasMore, false);
  assert.match(chunk2.markdown, /Paragraph 12/);

  // 5. Variant cache isolation (allow_abstract:true must NOT satisfy allow_abstract:false) + immutable snapshotId
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-inv-'));
  try {
    let calls = 0;
    const pool = {
      getBridge: () => ({
        isConnected: () => true,
        call: async (_m, params) => {
          calls += 1;
          if (params.allowAbstract) {
            return { title: 'Paper', content: '# Paper\n\n## Abstract\n\nOnly abstract', abstractOnly: true };
          }
          return { title: 'Paper', content: '# Paper\n\n## Full Body\n\nComplete text here.', abstractOnly: false };
        },
      }),
      getStatus: () => ({}),
      findActiveTabSource: async () => null,
    };
    const config = loadConfig({
      flags: { config: path.join(tmp, 'none.json'), 'cache-dir': path.join(tmp, 'cache'), 'offline-fallback': 'false' },
      env: {},
    });
    const mcp = createMcpServer({ bridgePool: pool, config });

    const r1 = await mcp.executeTool('inspect_document', { url: '10.1038/s41586-023-06647-8', allow_abstract: true });
    assert.equal(r1.quality.abstractOnly, true);
    const r2 = await mcp.executeTool('inspect_document', { url: '10.1038/s41586-023-06647-8', allow_abstract: false });
    assert.equal(calls, 2);
    assert.equal(r2.quality.abstractOnly, false);
    assert.notEqual(r1.snapshotId, r2.snapshotId);

    // 6. Quality-driven cascade: extension returns arxiv-abstract (non-throwing), offline HTML wins!
    const arxivPool = {
      getBridge: () => ({
        isConnected: () => true,
        call: async () => ({
          title: 'Low Quality',
          source: 'arxiv-abstract',
          partial: { reason: 'no_html', message: 'no html' },
          content: '# Low Quality\n\n## Abstract\n\nShort.',
        }),
      }),
      getStatus: () => ({}),
      findActiveTabSource: async () => null,
    };
    const fullHtml = `<article><h1>Full Offline Paper</h1><h2>Introduction</h2><p>${'Full scientific body text. '.repeat(30)}</p></article>`;
    const fakeFetch = async (url) => {
      if (url.includes('/html/')) return { ok: true, status: 200, headers: new Map(), text: async () => fullHtml };
      return { ok: false, status: 404, headers: new Map(), body: null, text: async () => '' };
    };
    const cfgOnline = loadConfig({
      flags: { config: path.join(tmp, 'none.json'), 'cache-dir': path.join(tmp, 'cache2') },
      env: {},
    });
    const mcp2 = createMcpServer({ bridgePool: arxivPool, config: cfgOnline, fetchImpl: fakeFetch });
    const upgraded = await mcp2.executeTool('read_url', { url: '2401.55555' });
    assert.equal(upgraded.mode, 'offline');
    assert.equal(upgraded.quality.complete, true);
    assert.equal(upgraded.quality.attempts.length, 2);
    assert.match(upgraded.markdown, /Full Offline Paper/);

    // 7. Proxy clears stale status when owner daemon exits
    const ipcFile = path.join(tmp, 'daemon.json');
    const ipcCfg = loadConfig({
      flags: { config: path.join(tmp, 'none.json'), 'zhihu-port': '0', 'arxiv-port': '0', 'journal-port': '0', 'ipc-file': ipcFile },
      env: {},
    });
    const owner2 = await acquireSharedBridgePool({ config: ipcCfg, ipcFile, allowProxy: true });
    const proxy2 = await acquireSharedBridgePool({ config: ipcCfg, ipcFile, allowProxy: true });
    assert.equal(proxy2.isProxy, true);
    await owner2.stopAll();
    const afterStop = await proxy2.getStatusAsync();
    assert.equal(afterStop.listeningCount, 0);
    assert.equal(afterStop.sharedDaemon.unreachable, true);

    // 8. Broker auto-promotion: surviving client with autoPromote=true takes over cleanly after owner exits
    const ipcFile2 = path.join(tmp, 'daemon-failover.json');
    const ipcCfg2 = loadConfig({
      flags: { config: path.join(tmp, 'none.json'), 'zhihu-port': '0', 'arxiv-port': '0', 'journal-port': '0', 'ipc-file': ipcFile2 },
      env: {},
    });
    const primary = await acquireSharedBridgePool({ config: ipcCfg2, ipcFile: ipcFile2, allowProxy: true, autoPromote: true });
    const standby = await acquireSharedBridgePool({ config: ipcCfg2, ipcFile: ipcFile2, allowProxy: true, autoPromote: true });
    assert.equal(standby.isProxy, true);
    await primary.stopAll();
    const promotedStatus = await standby.getStatusAsync();
    assert.equal(standby.isProxy, false);
    assert.equal(promotedStatus.sharedDaemon.mode, 'owner');
    assert.equal(promotedStatus.sharedDaemon.promoted, true);
    assert.equal(promotedStatus.listeningCount, 3);
    await standby.stopAll();

    // 9. BM25 search_document (English + Chinese) and get_equation
    const bilingualDoc = `# 深度架构指南\n\n## 背景\n\n本文讨论多客户端共享守护进程与渐进式阅读。\n\n## Scaling Law\n\nWe use learning rate 3e-4 with cosine decay.\n\n$$\n\\mathcal{L}(\\theta) = \\mathbb{E}[\\ell(f_\\theta(x), y)]\n$$\n`;
    const conv = await mcp.executeTool('convert_offline', {
      format: 'html',
      content: '<article><h1>placeholder</h1></article>',
    });
    assert.ok(conv.docId);
    const { searchDocumentChunks } = await import('../src/document-index.js');
    const biIdx = indexMarkdownDocument(bilingualDoc);
    const enHits = searchDocumentChunks(bilingualDoc, biIdx, { query: 'cosine learning rate' });
    assert.equal(enHits.length, 1);
    assert.equal(enHits[0].sectionTitle, 'Scaling Law');
    const cnHits = searchDocumentChunks(bilingualDoc, biIdx, { query: '守护进程' });
    assert.equal(cnHits.length, 1);
    assert.equal(cnHits[0].sectionTitle, '背景');

    // Also test search_document & get_equation via MCP server on cached snapshot
    const eqRes = await mcp.executeTool('convert_offline', {
      format: 'html',
      content: '<article><h1>Math Note</h1><h2>Formula</h2><p>Energy mass equivalence:</p><math display="block"><annotation encoding="application/x-tex">E = mc^2</annotation></math></article>',
    });
    const eqList = await mcp.executeTool('get_equation', { doc_id: eqRes.snapshotId, query: 'mc^2' });
    assert.equal(eqList.matchedCount, 1);
    assert.equal(eqList.equations[0].tex, 'E = mc^2');
    const searchRes = await mcp.executeTool('search_document', { doc_id: eqRes.snapshotId, query: 'equivalence' });
    assert.equal(searchRes.hitCount, 1);
    assert.equal(searchRes.hits[0].sectionTitle, 'Formula');

    // 10. Round 7 audit invariants:
    // 10a. Identical-body docs A and B never overwrite each other's snapshot metadata
    const snapCache = createSnapshotCache({ persist: false });
    const sA = snapCache.put({ key: 'docA', url: 'https://example.com/a', source: 'journal', markdown: '# Same\n\nBody.' });
    const sB = snapCache.put({ key: 'docB', url: 'https://example.com/b', source: 'journal', markdown: '# Same\n\nBody.' });
    assert.notEqual(sA.snapshotId, sB.snapshotId);
    assert.equal(snapCache.getByKey('docA').url, 'https://example.com/a');
    assert.equal(snapCache.getByKey('docB').url, 'https://example.com/b');

    // 10b. Reading historical snapshot via getByDocId does NOT roll back latest version pointer
    const v1 = snapCache.put({ key: 'docVer', url: 'https://example.com/v', source: 'arxiv', markdown: '# V1\n\nOld.' });
    const v2 = snapCache.put({ key: 'docVer', url: 'https://example.com/v', source: 'arxiv', markdown: '# V2\n\nNew.' });
    assert.equal(snapCache.getByDocId(v1.snapshotId).snapshotId, v1.snapshotId);
    assert.equal(snapCache.getByKey('docVer').snapshotId, v2.snapshotId);

    // 10c. BM25 duplicate paragraphs receive distinct monotonic cursors
    const dupMd = '# Sec\n\nRepeated paragraph.\n\nMiddle line.\n\nRepeated paragraph.\n';
    const dupIdx = indexMarkdownDocument(dupMd);
    const dupHits = searchDocumentChunks(dupMd, dupIdx, { query: 'Repeated paragraph' });
    assert.equal(dupHits.length, 2);
    assert.ok(dupHits[1].cursor > dupHits[0].cursor, `expected distinct cursors, got ${dupHits[0].cursor} and ${dupHits[1].cursor}`);

    // 10d. Canonical section ID takes precedence over a heading literally titled "sec-2"
    const shadowMd = '# sec-2\n\nFirst body.\n\n# Real Second\n\nSecond body.\n';
    const shadowIdx = indexMarkdownDocument(shadowMd);
    const exactSec2 = extractSectionMarkdown(shadowMd, shadowIdx, { sectionId: 'sec-2', exactIdOnly: true });
    assert.match(exactSec2.markdown, /Second body/);

    // 10e. allow_abstract: false rejects bodyless JATS abstract instead of silently returning it
    const bodylessFetch = async () => ({
      ok: true,
      status: 200,
      headers: new Map(),
      text: async () => '<article><front><article-meta><title-group><article-title>Only Abs</article-title></title-group><abstract><p>Abstract text.</p></abstract></article-meta></front></article>',
    });
    const mcpStrict = createMcpServer({
      bridgePool: { getBridge: () => null, getStatus: () => ({}), findActiveTabSource: async () => null },
      config: loadConfig({ flags: { config: path.join(tmp, 'none.json'), 'cache-dir': path.join(tmp, 'cache-strict') }, env: {} }),
      fetchImpl: bodylessFetch,
    });
    await assert.rejects(
      () => mcpStrict.executeTool('read_url', { url: 'PMC1234567', allow_abstract: false }),
      /allow_abstract is false/i,
    );

    // 10f. get_equation rejects conflicting equation_id + equation_index
    const twoEqRes = await mcp.executeTool('convert_offline', {
      format: 'html',
      content: '<article><h1>Math</h1><math display="block"><annotation encoding="application/x-tex">a=1</annotation></math><math display="block"><annotation encoding="application/x-tex">b=2</annotation></math></article>',
    });
    await assert.rejects(
      () => mcp.executeTool('get_equation', { doc_id: twoEqRes.snapshotId, equation_id: 'eq-2', equation_index: 1 }),
      /Conflicting equation_id/i,
    );

    // 10g. Two standbys racing on owner failover: loser attaches to winner and succeeds (never unreachable)
    const ipcFile3 = path.join(tmp, 'daemon-race.json');
    const ipcCfg3 = loadConfig({
      flags: { config: path.join(tmp, 'none.json'), 'zhihu-port': '0', 'arxiv-port': '0', 'journal-port': '0', 'ipc-file': ipcFile3 },
      env: {},
    });
    const p0 = await acquireSharedBridgePool({ config: ipcCfg3, ipcFile: ipcFile3, allowProxy: true, autoPromote: true });
    const s1 = await acquireSharedBridgePool({ config: ipcCfg3, ipcFile: ipcFile3, allowProxy: true, autoPromote: true });
    const s2 = await acquireSharedBridgePool({ config: ipcCfg3, ipcFile: ipcFile3, allowProxy: true, autoPromote: true });
    await p0.stopAll();
    const [st1, st2] = await Promise.all([s1.getStatusAsync(), s2.getStatusAsync()]);
    assert.equal(Boolean(st1.sharedDaemon?.unreachable), false);
    assert.equal(Boolean(st2.sharedDaemon?.unreachable), false);
    assert.equal(st1.listeningCount, 3);
    assert.equal(st2.listeningCount, 3);
    await s1.stopAll();
    await s2.stopAll();
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
