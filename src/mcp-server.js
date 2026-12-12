/**
 * Unified Model Context Protocol (MCP) Server for zhihu-md, arxiv-md, and journal-md.
 * Implements JSON-RPC 2.0 over stdio (MCP spec 2024-11-05) with 6 domain-routed tools.
 */

import readline from 'node:readline';
import { SOURCES, expandHome } from './config.js';
import { classifyTarget } from './router.js';
import {
  estimateMarkdownStats,
  resolveSafeSubdir,
  saveMarkdownToDisk,
  saveSplitFilesToDisk,
} from './storage/file-writer.js';
import {
  convertOfflineContent,
  fetchArxivOffline,
  fetchJournalOffline,
} from './offline/fallbacks.js';

export const MCP_SPEC_VERSION = '2024-11-05';
export const SERVER_INFO = Object.freeze({
  name: 'to-md-mcp',
  version: '0.1.0',
});

export const MCP_TOOLS = [
  {
    name: 'save_url',
    description:
      'Fetch a Zhihu article/answer/question/collection, arXiv paper (URL or ID like 1706.03762), or academic journal article (URL, DOI, PMCID, or PMID) and save clean Markdown + images directly to disk (or the configured Obsidian Vault). Routes automatically to the matching browser extension and falls back to offline open-access conversion for arXiv/PMC when the extension is offline.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL or academic identifier (Zhihu URL, arXiv URL/ID, DOI, PMCID, PMID, or journal URL)',
        },
        output_dir: {
          type: 'string',
          description: 'Target local directory. Optional when TO_MD_VAULT_DIR is configured (defaults to <vault>/<source_subdir>).',
        },
        source: {
          type: 'string',
          enum: ['zhihu', 'arxiv', 'journal'],
          description: 'Optional explicit source override if URL domain is non-standard',
        },
        download_images: {
          type: 'boolean',
          description: 'Download images locally alongside Markdown (default: true for save_url)',
        },
        filename_template: {
          type: 'string',
          description: 'Optional filename template (e.g. {title}, {author}, {date}, {id}, {citekey}, {year})',
        },
        front_matter_style: {
          type: 'string',
          enum: ['standard', 'obsidian'],
          description: 'YAML Front Matter preset: standard or obsidian',
        },
        custom_tags: {
          type: 'string',
          description: 'Optional comma-separated YAML tags',
        },
        include_metadata: {
          type: 'boolean',
          description: 'Include YAML Front Matter metadata block (default: true)',
        },
        append_bibtex: {
          type: 'boolean',
          description: 'Append a ## BibTeX block for academic papers (arXiv / journal)',
        },
        allow_abstract: {
          type: 'boolean',
          description: 'For paywalled journals without OA full text, fall back to abstract (default: false)',
        },
        split_export: {
          type: 'boolean',
          description: 'For Zhihu collections/columns, write each article as an individual .md file (default: false)',
        },
        include_comments: {
          type: 'boolean',
          description: 'Include top Zhihu comments when supported',
        },
        max_answers: {
          type: 'integer',
          description: 'Maximum answers to export on a Zhihu question page',
        },
        min_vote_count: {
          type: 'integer',
          description: 'Minimum upvotes filter on a Zhihu question page',
        },
        overwrite: {
          type: 'boolean',
          description: 'Overwrite existing file if present (default: true)',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'read_url',
    description:
      'Fetch a Zhihu page, arXiv paper (URL or ID), or academic journal article (URL, DOI, PMCID, PMID) and return clean Markdown directly to the agent without writing to disk.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL or academic identifier (Zhihu URL, arXiv URL/ID, DOI, PMCID, PMID, or journal URL)',
        },
        source: {
          type: 'string',
          enum: ['zhihu', 'arxiv', 'journal'],
          description: 'Optional explicit source override',
        },
        front_matter_style: {
          type: 'string',
          enum: ['standard', 'obsidian'],
        },
        custom_tags: { type: 'string' },
        include_metadata: { type: 'boolean' },
        append_bibtex: { type: 'boolean' },
        allow_abstract: { type: 'boolean' },
        include_comments: { type: 'boolean' },
        max_answers: { type: 'integer' },
        min_vote_count: { type: 'integer' },
      },
      required: ['url'],
    },
  },
  {
    name: 'save_active_tab',
    description:
      'Inspect all connected to-Markdown browser extensions to find the currently active Zhihu, arXiv, or journal tab, then export it. Saves to disk when output_dir or TO_MD_VAULT_DIR is set (unless return_only is true); otherwise returns Markdown directly.',
    inputSchema: {
      type: 'object',
      properties: {
        output_dir: {
          type: 'string',
          description: 'Optional directory to save the exported Markdown and images',
        },
        return_only: {
          type: 'boolean',
          description: 'Return Markdown directly without writing to disk even if TO_MD_VAULT_DIR is configured',
        },
        source: {
          type: 'string',
          enum: ['zhihu', 'arxiv', 'journal'],
          description: 'Optional explicit extension to query instead of probing all connected extensions',
        },
        download_images: { type: 'boolean' },
        filename_template: { type: 'string' },
        front_matter_style: { type: 'string', enum: ['standard', 'obsidian'] },
        custom_tags: { type: 'string' },
        include_metadata: { type: 'boolean' },
        append_bibtex: { type: 'boolean' },
        allow_abstract: { type: 'boolean' },
        split_export: { type: 'boolean' },
        include_comments: { type: 'boolean' },
        overwrite: { type: 'boolean' },
      },
    },
  },
  {
    name: 'batch_save',
    description:
      'Batch export a mixed list of Zhihu URLs, arXiv IDs/URLs, and journal DOIs/PMCIDs/URLs to local Markdown files, routing each item to its matching extension (or offline fallback).',
    inputSchema: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          description: 'List of URLs or academic IDs to export',
        },
        output_dir: {
          type: 'string',
          description: 'Target directory (optional if TO_MD_VAULT_DIR is configured)',
        },
        download_images: { type: 'boolean' },
        front_matter_style: { type: 'string', enum: ['standard', 'obsidian'] },
        custom_tags: { type: 'string' },
        append_bibtex: { type: 'boolean' },
        allow_abstract: { type: 'boolean' },
        split_export: { type: 'boolean' },
        overwrite: { type: 'boolean' },
        concurrency: {
          type: 'integer',
          minimum: 1,
          maximum: 5,
          description: 'Max concurrent exports (1-5, default: 3; same-extension browser RPCs still serialize safely)',
        },
      },
      required: ['urls'],
    },
  },
  {
    name: 'convert_offline',
    description:
      'Convert raw HTML (arXiv/ar5iv/Zhihu/web) or JATS XML directly to clean Markdown offline with zero browser or network dependencies. Optionally writes to output_dir.',
    inputSchema: {
      type: 'object',
      properties: {
        content: {
          type: 'string',
          description: 'Raw HTML or JATS XML string',
        },
        format: {
          type: 'string',
          enum: ['html', 'arxiv_html', 'jats_xml', 'zhihu_html'],
          description: 'Input format (default: html)',
        },
        url: { type: 'string' },
        title: { type: 'string' },
        authors: { type: 'string', description: 'Comma-separated authors' },
        year: { type: 'string' },
        journal: { type: 'string' },
        doi: { type: 'string' },
        arxiv_id: { type: 'string' },
        pmcid: { type: 'string' },
        output_dir: { type: 'string', description: 'Optional directory to save the converted Markdown' },
        front_matter_style: { type: 'string', enum: ['standard', 'obsidian'] },
        custom_tags: { type: 'string' },
        include_metadata: { type: 'boolean' },
        append_bibtex: { type: 'boolean' },
        overwrite: { type: 'boolean' },
      },
      required: ['content'],
    },
  },
  {
    name: 'bridge_status',
    description:
      'Check connection status, ports, versions, and Direct Vault Save configuration for all three to-Markdown browser extensions (zhihu-md, arxiv-md, journal-md).',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
];

function extractBridgeOptions(source, args = {}) {
  const options = {};
  if (args.filename_template) options.filenameTemplate = args.filename_template;
  if (args.front_matter_style) options.frontMatterStyle = args.front_matter_style;
  if (args.custom_tags != null) options.customTags = args.custom_tags;

  if (source === 'zhihu') {
    if (args.max_answers != null) options.maxAnswerCount = args.max_answers;
    if (args.min_vote_count != null) options.minVoteCount = args.min_vote_count;
    if (args.split_export != null) options.splitCollectionExport = Boolean(args.split_export);
    if (args.include_comments != null) options.includeComments = Boolean(args.include_comments);
    if (args.max_comments != null) options.maxComments = args.max_comments;
  } else if (source === 'arxiv') {
    if (args.include_metadata != null) options.includeMetadata = Boolean(args.include_metadata);
    if (args.append_bibtex != null) options.appendBibtex = Boolean(args.append_bibtex);
  } else if (source === 'journal') {
    if (args.append_bibtex != null) options.appendBibtex = Boolean(args.append_bibtex);
  }
  return options;
}

function resolveOutputDir(config, source, explicitDir) {
  if (explicitDir && typeof explicitDir === 'string' && explicitDir.trim()) {
    return expandHome(explicitDir);
  }
  const srcCfg = config.sources[source];
  if (srcCfg?.vaultDir) {
    return resolveSafeSubdir(srcCfg.vaultDir, srcCfg.defaultSubdir);
  }
  if (config.vaultDir) {
    return resolveSafeSubdir(config.vaultDir, srcCfg?.defaultSubdir || '');
  }
  return '';
}

async function persistExportResult({ result, outputDir, source, config, overwrite = true, imageDir }) {
  if (!outputDir) {
    throw new Error(
      'output_dir is required because TO_MD_VAULT_DIR is not configured. Pass output_dir or run `npx to-md-mcp init`.',
    );
  }
  // zhihu-md RPC returns `splitFiles` + `folderName`, while vault_save push uses `files` + `subdir`
  const splitFiles = Array.isArray(result.splitFiles) && result.splitFiles.length > 0
    ? result.splitFiles
    : Array.isArray(result.files) && result.files.length > 0
      ? result.files
      : null;

  if (splitFiles) {
    const saved = await saveSplitFilesToDisk({
      outputDir,
      subdir: result.subdir || result.folderName || '',
      files: splitFiles,
      imageDir: imageDir || result.imageDir || 'images',
      overwrite,
    });
    return {
      source,
      mode: result.mode || 'extension',
      split: true,
      targetDir: saved.targetDir,
      savedFiles: saved.savedFiles,
      savedImages: saved.savedImages,
      estimatedTokens: saved.estimatedTokens,
    };
  }

  const saved = await saveMarkdownToDisk({
    outputDir,
    filename: result.filename || `${config.sources[source]?.fallbackStem || 'document'}.md`,
    content: String(result.content ?? result.markdown ?? ''),
    images: Array.isArray(result.images) ? result.images : [],
    imageDir: imageDir || result.imageDir || 'images',
    overwrite,
    fallbackStem: config.sources[source]?.fallbackStem || 'document',
  });
  return {
    source,
    mode: result.mode || 'extension',
    title: result.title || '',
    markdownPath: saved.markdownPath,
    imageDirPath: saved.imageDirPath,
    savedImages: saved.savedImages.length,
    bytes: saved.bytes,
    estimatedTokens: saved.estimatedTokens,
    readingMinutes: saved.readingMinutes,
    partial: Boolean(result.partial),
  };
}

/**
 * Create the unified MCP request handler.
 */
export function createMcpServer({
  bridgePool,
  config,
  fetchImpl = fetch,
}) {
  async function fetchViaSource(target, args = {}, { downloadImages = false } = {}) {
    const source = target.source;
    const bridge = bridgePool.getBridge(source);
    const bridgeOptions = extractBridgeOptions(source, args);

    if (bridge && bridge.isConnected()) {
      if (source === 'arxiv') {
        const res = await bridge.call('export_paper', {
          paper: target.id || target.normalized,
          options: bridgeOptions,
        });
        return { ...res, mode: 'extension' };
      }
      if (source === 'journal') {
        const res = await bridge.call('export_url', {
          url: target.normalized,
          downloadImages,
          allowAbstract: Boolean(args.allow_abstract),
          options: bridgeOptions,
        });
        return { ...res, mode: 'extension' };
      }
      const res = await bridge.call('export_url', {
        url: target.normalized,
        downloadImages,
        options: bridgeOptions,
      });
      return { ...res, mode: 'extension' };
    }

    // Extension offline -> check offline fallback
    if (config.offlineFallback) {
      if (source === 'arxiv') {
        return fetchArxivOffline(
          target.id || target.raw,
          {
            frontMatterStyle: args.front_matter_style,
            customTags: args.custom_tags,
            includeMetadata: args.include_metadata,
            appendBibtex: args.append_bibtex,
          },
          { fetchImpl },
        );
      }
      if (source === 'journal') {
        return fetchJournalOffline(
          target,
          {
            frontMatterStyle: args.front_matter_style,
            customTags: args.custom_tags,
            includeMetadata: args.include_metadata,
            appendBibtex: args.append_bibtex,
            allowAbstract: args.allow_abstract,
          },
          { fetchImpl },
        );
      }
    }

    const srcCfg = config.sources[source];
    throw new Error(
      `${srcCfg.name} browser extension is not connected on 127.0.0.1:${srcCfg.port}. `
      + `Open Chrome/Firefox, enable "Agent / MCP Bridge" in ${srcCfg.name} Settings, and verify the pairing token matches.`,
    );
  }

  async function executeTool(name, args = {}) {
    if (name === 'bridge_status') {
      return bridgePool.getStatus();
    }

    if (name === 'convert_offline') {
      const converted = convertOfflineContent({
        format: args.format || 'html',
        content: args.content,
        url: args.url,
        title: args.title,
        authors: args.authors,
        year: args.year,
        journal: args.journal,
        doi: args.doi,
        arxivId: args.arxiv_id,
        pmcid: args.pmcid,
        frontMatterStyle: args.front_matter_style,
        customTags: args.custom_tags,
        includeMetadata: args.include_metadata !== false,
        appendBibtex: Boolean(args.append_bibtex),
      });
      if (args.output_dir) {
        return persistExportResult({
          result: converted,
          outputDir: args.output_dir,
          source: args.format === 'arxiv_html' ? 'arxiv' : args.format === 'jats_xml' ? 'journal' : 'zhihu',
          config,
          overwrite: args.overwrite !== false,
        });
      }
      const stats = estimateMarkdownStats(converted.content);
      return {
        mode: 'offline',
        title: converted.title,
        filename: converted.filename,
        estimatedTokens: stats.estimatedTokens,
        readingMinutes: stats.readingMinutes,
        markdown: converted.content,
      };
    }

    if (name === 'save_url' || name === 'read_url') {
      const target = classifyTarget(args.url, { hint: args.source });
      if (!target.source) {
        throw new Error(
          `Could not route "${args.url}" to zhihu-md, arxiv-md, or journal-md. `
          + 'Pass a Zhihu URL, arXiv URL/ID, DOI/PMCID/PMID, supported journal URL, or set `source` explicitly.',
        );
      }

      const wantSave = name === 'save_url';
      const downloadImages = wantSave && args.download_images !== false;
      const result = await fetchViaSource(target, args, { downloadImages });

      if (wantSave) {
        const outputDir = resolveOutputDir(config, target.source, args.output_dir);
        return persistExportResult({
          result,
          outputDir,
          source: target.source,
          config,
          overwrite: args.overwrite !== false,
        });
      }

      const markdown = String(result.content ?? result.markdown ?? '');
      const stats = estimateMarkdownStats(markdown);
      return {
        source: target.source,
        mode: result.mode || 'extension',
        title: result.title || '',
        filename: result.filename || '',
        estimatedTokens: stats.estimatedTokens,
        readingMinutes: stats.readingMinutes,
        partial: Boolean(result.partial),
        markdown,
      };
    }

    if (name === 'save_active_tab') {
      let chosenSource = args.source && SOURCES.includes(args.source) ? args.source : null;
      if (!chosenSource) {
        const active = await bridgePool.findActiveTabSource();
        if (!active) {
          throw new Error(
            'No connected to-Markdown extension reports a supported active browser tab. '
            + 'Open a Zhihu, arXiv, or journal article tab and verify the extension bridge is connected (`bridge_status`).',
          );
        }
        chosenSource = active.source;
      }

      const bridge = bridgePool.getBridge(chosenSource);
      const outputDir = args.return_only ? '' : resolveOutputDir(config, chosenSource, args.output_dir);
      const wantSave = Boolean(outputDir);
      const bridgeOptions = extractBridgeOptions(chosenSource, args);

      let result;
      if (chosenSource === 'arxiv') {
        result = await bridge.call('export_active_tab', { options: bridgeOptions });
      } else if (chosenSource === 'journal') {
        result = await bridge.call('export_active_tab', {
          downloadImages: wantSave && args.download_images !== false,
          allowAbstract: Boolean(args.allow_abstract),
          options: bridgeOptions,
        });
      } else {
        result = await bridge.call('export_active_tab', {
          downloadImages: wantSave && args.download_images !== false,
          options: bridgeOptions,
        });
      }

      if (wantSave) {
        return persistExportResult({
          result: { ...result, mode: 'extension' },
          outputDir,
          source: chosenSource,
          config,
          overwrite: args.overwrite !== false,
        });
      }

      const markdown = String(result.content ?? result.markdown ?? '');
      const stats = estimateMarkdownStats(markdown);
      return {
        source: chosenSource,
        mode: 'extension',
        title: result.title || '',
        filename: result.filename || '',
        estimatedTokens: stats.estimatedTokens,
        readingMinutes: stats.readingMinutes,
        markdown,
      };
    }

    if (name === 'batch_save') {
      const list = Array.isArray(args.urls) ? args.urls.filter((u) => String(u || '').trim()) : [];
      if (list.length === 0) {
        throw new Error('urls must be a non-empty array of URLs or academic identifiers');
      }

      const requestedConc = Number.parseInt(String(args.concurrency ?? '3'), 10);
      const concurrency = Number.isFinite(requestedConc)
        ? Math.max(1, Math.min(5, requestedConc))
        : 3;

      const outcomes = new Array(list.length);
      const sourceChains = new Map();
      let cursor = 0;

      const runWithSourceLock = (key, fn) => {
        const prev = sourceChains.get(key) || Promise.resolve();
        const next = prev.then(fn, fn);
        sourceChains.set(key, next.catch(() => {}));
        return next;
      };

      const workerCount = Math.min(concurrency, list.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < list.length) {
            const idx = cursor++;
            const rawUrl = list[idx];
            try {
              const target = classifyTarget(rawUrl);
              const useLock = target.source !== 'unknown' && bridgePool.getBridge(target.source)?.isConnected();
              const runItem = () => executeTool('save_url', { ...args, url: rawUrl });
              const item = useLock ? await runWithSourceLock(target.source, runItem) : await runItem();
              outcomes[idx] = { ok: true, data: { url: rawUrl, ...item } };
            } catch (err) {
              outcomes[idx] = { ok: false, error: { url: rawUrl, error: err?.message || String(err) } };
            }
          }
        }),
      );

      const saved = [];
      const failed = [];
      let totalTokens = 0;
      for (const entry of outcomes) {
        if (entry?.ok) {
          saved.push(entry.data);
          totalTokens += entry.data.estimatedTokens || 0;
        } else if (entry) {
          failed.push(entry.error);
        }
      }

      return {
        total: list.length,
        succeeded: saved.length,
        failedCount: failed.length,
        totalEstimatedTokens: totalTokens,
        saved,
        failed,
      };
    }

    throw new Error(`Unknown tool: ${name}`);
  }

  async function handleJsonRpc(msg) {
    if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') {
      return {
        jsonrpc: '2.0',
        id: msg?.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const { id, method, params = {} } = msg;

    // Notifications require no response
    if (id === undefined) {
      return null;
    }

    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: MCP_SPEC_VERSION,
            capabilities: { tools: {} },
            serverInfo: SERVER_INFO,
          },
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
      }
      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const output = await executeTool(toolName, toolArgs);
          const text = typeof output === 'string'
            ? output
            : output && typeof output.markdown === 'string' && Object.keys(output).length <= 8
              ? `${JSON.stringify({ ...output, markdown: undefined }, null, 2)}\n\n${output.markdown}`
              : JSON.stringify(output, null, 2);
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text }],
              isError: false,
            },
          };
        } catch (err) {
          return {
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: err?.message || 'Tool execution failed' }],
              isError: true,
            },
          };
        }
      }

      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32603, message: err?.message || 'Internal error' },
      };
    }
  }

  function startStdio({ input = process.stdin, output = process.stdout } = {}) {
    const rl = readline.createInterface({ input, crlfDelay: Infinity });
    const inFlight = new Set();
    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let parsed;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        output.write(JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        }) + '\n');
        return;
      }
      const task = handleJsonRpc(parsed)
        .then((reply) => {
          if (reply !== null) {
            output.write(JSON.stringify(reply) + '\n');
          }
        })
        .finally(() => {
          inFlight.delete(task);
        });
      inFlight.add(task);
    });
    return {
      rl,
      close: () => rl.close(),
      whenIdle: () => Promise.allSettled([...inFlight]),
    };
  }

  return {
    tools: MCP_TOOLS,
    executeTool,
    handleJsonRpc,
    startStdio,
  };
}
