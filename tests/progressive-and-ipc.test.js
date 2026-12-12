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
      flags: { config: path.join(tmp, 'none.json'), 'cache-dir': path.join(tmp, 'cache') },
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
    assert.ok(inspected.docId.startsWith('doc_'));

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
