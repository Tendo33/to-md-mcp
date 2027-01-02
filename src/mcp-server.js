/**
 * Unified Model Context Protocol (MCP) Server for zhihu-md, arxiv-md, and journal-md.
 * Implements JSON-RPC 2.0 over stdio (MCP spec 2024-11-05) with 12 domain-routed tools.
 */

import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import readline from 'node:readline';
import { SOURCES, expandHome } from './config.js';
import { classifyTarget } from './router.js';
import { buildQualityReport, scoreQualityReport } from './quality.js';
import { DOCUMENT_TOKENS, PART_TOKENS, estimateTokens, readBudget, replyText } from './budget.js';
import { extractSectionMarkdown, searchDocumentChunks } from './document-index.js';
import { createSnapshotCache } from './storage/snapshot-cache.js';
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

const PKG_VERSION = createRequire(import.meta.url)('../package.json').version;

export const MCP_SPEC_VERSION = '2024-11-05';
export const SERVER_INFO = Object.freeze({
  name: 'to-md-mcp',
  version: PKG_VERSION,
});

/** For the AI, before it has called anything */
const INSTRUCTIONS = `Reads arXiv papers, journal articles and Zhihu posts as clean Markdown with formulas and tables, through the user's own browser where it is connected.
To answer a question about one document: inspect_document (outline), then search_document or read_section for the parts that matter. read_url is for short documents, or when all of it is needed.
Pass doc_id instead of url after the first call. Replies are cut at a size clients accept; nextCursor, nextOffset or nextRow in a reply means there is more.
If quality.complete is false, tell the user what is missing.`;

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
        max_comments: {
          type: 'integer',
          description: 'Maximum top Zhihu comments when include_comments is true (1-100)',
        },
        image_dir: {
          type: 'string',
          description: 'Zhihu only: subfolder for downloaded images (default: images)',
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
        max_comments: { type: 'integer' },
        max_answers: { type: 'integer' },
        min_vote_count: { type: 'integer' },
        max_tokens: { type: 'integer', description: 'About how many tokens to return at most (default: 18000). What is left is reached with read_section, doc_id and nextCursor.' },
        cache_policy: {
          type: 'string',
          enum: ['bypass', 'prefer_cache', 'refresh', 'cache_only'],
          description: 'Local snapshot cache policy (default: bypass for read_url; cached snapshots are always updated after fetch)',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'inspect_document',
    description:
      'Fetch (or load from local snapshot cache) a document and return ONLY its structure, usually 1,000 to 4,000 tokens: docId, what is missing if anything, the section outline with token estimates, the tables, and how many equations and references there are. Start here with a long document, then use search_document or read_section.',
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'URL or academic identifier (optional if doc_id is provided)',
        },
        doc_id: {
          type: 'string',
          description: 'Cached document ID returned by a previous inspect_document, read_url, or save_url call',
        },
        source: {
          type: 'string',
          enum: ['zhihu', 'arxiv', 'journal'],
        },
        allow_abstract: { type: 'boolean' },
        cache_policy: {
          type: 'string',
          enum: ['prefer_cache', 'refresh', 'cache_only'],
          description: 'Cache lookup behavior (default: prefer_cache)',
        },
      },
    },
  },
  {
    name: 'read_section',
    description:
      'Read a single section (and optionally its subsections) from a cached or fetched document by section_id (e.g. "sec-2") or heading substring, 10,000 tokens at most unless max_tokens says otherwise. Without section_id and heading it reads the document from its beginning, or from cursor: that is how to go on after a reply that ended with nextCursor.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: { type: 'string', description: 'Cached document ID from inspect_document' },
        url: { type: 'string', description: 'URL or academic identifier (auto-fetches/caches if doc_id is omitted)' },
        source: { type: 'string', enum: ['zhihu', 'arxiv', 'journal'] },
        section_id: { type: 'string', description: 'Section ID from outline (e.g. "sec-2") or section slug' },
        heading: { type: 'string', description: 'Case-insensitive section heading substring (e.g. "Methods", "Experiments")' },
        include_subsections: { type: 'boolean', description: 'Include nested child subsections (default: true)' },
        max_tokens: { type: 'integer', description: 'About how many tokens to return at most (default: 10000). What is left is reached with nextCursor.' },
        cursor: { type: 'integer', description: 'nextCursor of the reply before, with the same section_id or heading as there (none after read_url)' },
        allow_abstract: { type: 'boolean' },
        cache_policy: { type: 'string', enum: ['prefer_cache', 'refresh', 'cache_only'] },
      },
    },
  },
  {
    name: 'get_table',
    description:
      'Extract structured GFM table(s) (caption, headers, rows, and Markdown) from a cached or fetched document. Omit table_id/table_index to list all tables. A table that is too long comes in parts: go on with row_offset.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: { type: 'string' },
        url: { type: 'string' },
        source: { type: 'string', enum: ['zhihu', 'arxiv', 'journal'] },
        table_id: { type: 'string', description: 'Table ID such as "tbl-1"' },
        table_index: { type: 'integer', description: '1-based table index' },
        row_offset: { type: 'integer', description: 'First row to return, from nextRow of the reply before (default: 0)' },
        allow_abstract: { type: 'boolean' },
        cache_policy: { type: 'string', enum: ['prefer_cache', 'refresh', 'cache_only'] },
      },
    },
  },
  {
    name: 'search_document',
    description:
      'Run BM25 full-text search (supporting both English terms and Chinese CJK phrases) inside a cached or fetched document, returning ranked snippets with exact sectionId and cursor offset for targeted follow-up via read_section.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: { type: 'string', description: 'Cached snapshot ID from inspect_document/read_url' },
        url: { type: 'string', description: 'URL or academic identifier (auto-fetches/caches if doc_id is omitted)' },
        source: { type: 'string', enum: ['zhihu', 'arxiv', 'journal'] },
        query: { type: 'string', description: 'Search query (keywords, method name, metric, or Chinese phrase)' },
        max_results: { type: 'integer', description: 'Maximum matching blocks to return (default: 8, max: 25)' },
        allow_abstract: { type: 'boolean' },
        cache_policy: { type: 'string', enum: ['prefer_cache', 'refresh', 'cache_only'] },
      },
      required: ['query'],
    },
  },
  {
    name: 'get_equation',
    description:
      'Extract display LaTeX equation(s) (with section ID and line range) from a cached or fetched document. Omit equation_id/equation_index to list them 25 at a time, or only those that match query.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: { type: 'string' },
        url: { type: 'string' },
        source: { type: 'string', enum: ['zhihu', 'arxiv', 'journal'] },
        equation_id: { type: 'string', description: 'Equation ID such as "eq-1"' },
        equation_index: { type: 'integer', minimum: 1, description: '1-based equation index' },
        query: { type: 'string', description: 'Optional substring filter inside LaTeX formula' },
        section_id: { type: 'string', description: 'Only the equations of this section' },
        offset: { type: 'integer', description: 'First equation to list, from nextOffset of the reply before (default: 0)' },
        limit: { type: 'integer', description: 'Most equations to list (default: 25, max: 100)' },
        allow_abstract: { type: 'boolean' },
        cache_policy: { type: 'string', enum: ['prefer_cache', 'refresh', 'cache_only'] },
      },
    },
  },
  {
    name: 'list_references',
    description:
      'List parsed references/citations (with extracted DOI, arXiv ID, and URL) from a cached or fetched document, with pagination and keyword filtering.',
    inputSchema: {
      type: 'object',
      properties: {
        doc_id: { type: 'string' },
        url: { type: 'string' },
        source: { type: 'string', enum: ['zhihu', 'arxiv', 'journal'] },
        query: { type: 'string', description: 'Optional case-insensitive filter across reference text/DOI/arXiv ID' },
        offset: { type: 'integer', description: '0-based start offset (default: 0)' },
        limit: { type: 'integer', description: 'Max references to return (default: 25, max: 100)' },
        allow_abstract: { type: 'boolean' },
        cache_policy: { type: 'string', enum: ['prefer_cache', 'refresh', 'cache_only'] },
      },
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
        max_comments: { type: 'integer' },
        image_dir: { type: 'string' },
        max_tokens: { type: 'integer', description: 'About how many tokens to return at most (default: 18000). When Markdown is returned: what is left is reached with read_section, doc_id and nextCursor.' },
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
        filename_template: { type: 'string' },
        include_metadata: { type: 'boolean' },
        include_comments: { type: 'boolean' },
        max_comments: { type: 'integer' },
        max_answers: { type: 'integer' },
        min_vote_count: { type: 'integer' },
        image_dir: { type: 'string' },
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
      'Convert raw HTML (arXiv/ar5iv/Zhihu/journal article/web) or JATS XML directly to clean Markdown offline with zero browser or network dependencies. Optionally writes to output_dir.',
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
        url: { type: 'string', description: 'Address the HTML came from; journal article pages are read with that site\'s own rules when it is given' },
        title: { type: 'string' },
        authors: { type: 'string', description: 'Comma-separated authors' },
        year: { type: 'string' },
        journal: { type: 'string' },
        doi: { type: 'string' },
        arxiv_id: { type: 'string' },
        pmcid: { type: 'string' },
        output_dir: { type: 'string', description: 'Optional directory to save the converted Markdown' },
        filename_template: { type: 'string' },
        include_images: { type: 'boolean', description: 'Keep figure links when converting JATS XML (default: true)' },
        front_matter_style: { type: 'string', enum: ['standard', 'obsidian'] },
        custom_tags: { type: 'string' },
        include_metadata: { type: 'boolean' },
        append_bibtex: { type: 'boolean' },
        max_tokens: { type: 'integer', description: 'About how many tokens to return at most (default: 18000). When Markdown is returned: what is left is reached with read_section, doc_id and nextCursor.' },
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

const wholeNumber = (value, fallback, least, most) => {
  const n = Number.parseInt(String(value ?? fallback), 10);
  return Math.max(least, Math.min(most, Number.isFinite(n) ? n : fallback));
};

/** What reading a section brings along with it, when it has subsections */
function withSubsections(sections, i) {
  let sum = sections[i].estimatedTokens;
  let next = i + 1;
  for (; sections[i].level > 0 && sections[next]?.level > sections[i].level; next += 1) sum += sections[next].estimatedTokens;
  return next > i + 1 ? { withSubsections: sum } : {};
}

const CAPTION_CHARS = 160;
const tableLine = ({ id, index, sectionId, caption, rowCount }) => ({ id, index, sectionId, caption: caption.length > CAPTION_CHARS ? `${caption.slice(0, CAPTION_CHARS)}…` : caption, rowCount });

/** A table from `offset` on, as many rows as fit in a reply */
function tablePart(table, offset) {
  const lines = table.markdown.split('\n');
  const head = lines.slice(0, 2);
  const from = wholeNumber(offset, 0, 0, Math.max(0, table.rowCount - 1));
  let used = estimateTokens(head.join('\n'));
  let to = from;
  while (to < table.rowCount) {
    used += estimateTokens(lines[2 + to]) + 1;
    if (used > PART_TOKENS && to > from) break;
    to += 1;
  }
  const part = from > 0 || to < table.rowCount;
  return {
    ...(part ? { rowOffset: from } : {}),
    ...(to < table.rowCount ? { nextRow: to } : {}),
    table: part ? { ...table, rows: table.rows.slice(from, to), markdown: [...head, ...lines.slice(2 + from, 2 + to)].join('\n') } : table,
  };
}

/** A document from its beginning; where it has to stop, how to go on is said there as well */
function beginning(entry, maxTokens) {
  const { markdown, nextCursor } = extractSectionMarkdown(entry.markdown, entry.index, { maxTokens: readBudget(maxTokens, DOCUMENT_TOKENS) });
  if (nextCursor == null) return { markdown: entry.markdown };
  return { nextCursor, markdown: `${markdown}\n\n[Not the end. Go on with read_section {"doc_id": "${entry.snapshotId}", "cursor": ${nextCursor}}, or choose sections with inspect_document.]` };
}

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
    if (args.image_dir) options.imageDir = args.image_dir;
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

async function persistExportResult({ result, outputDir, source, config, overwrite = true, imageDir, quality = null, docId = null }) {
  if (!outputDir) {
    throw new Error(
      'output_dir is required because TO_MD_VAULT_DIR is not configured. Pass output_dir or run `npx to-md-mcp init`.',
    );
  }
  const qualityReport = quality || buildQualityReport(result, { source, mode: result.mode || 'extension' });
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
      partial: qualityReport.partial,
      quality: qualityReport,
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
    partial: qualityReport.partial,
    quality: qualityReport,
    ...(docId ? { docId, resourceUri: `tomd://doc/${docId}` } : {}),
  };
}

/**
 * Create the unified MCP request handler.
 */
export function createMcpServer({
  bridgePool,
  config,
  fetchImpl = fetch,
  snapshotCache = null,
}) {
  const cache = snapshotCache || createSnapshotCache({
    cacheDir: config?.cacheDir || '',
    ttlMs: config?.cacheTtlMs,
    persist: Boolean(config?.cacheDir),
  });

  async function runOfflineFallback(target, args = {}, { fallbackUsed = false, fallbackReason = null } = {}) {
    const source = target.source;
    if (source === 'arxiv') {
      const res = await fetchArxivOffline(
        target.id || target.raw,
        {
          frontMatterStyle: args.front_matter_style,
          customTags: args.custom_tags,
          filenameTemplate: args.filename_template,
          includeMetadata: args.include_metadata,
          appendBibtex: args.append_bibtex,
        },
        { fetchImpl },
      );
      return { ...res, fallbackUsed, fallbackReason };
    }
    if (source === 'journal') {
      const res = await fetchJournalOffline(
        target,
        {
          frontMatterStyle: args.front_matter_style,
          customTags: args.custom_tags,
          filenameTemplate: args.filename_template,
          includeMetadata: args.include_metadata,
          appendBibtex: args.append_bibtex,
          allowAbstract: args.allow_abstract,
        },
        { fetchImpl },
      );
      return { ...res, fallbackUsed, fallbackReason };
    }
    return null;
  }

  async function fetchViaSource(target, args = {}, { downloadImages = false } = {}) {
    const source = target.source;
    const bridge = bridgePool.getBridge(source);
    const bridgeOptions = extractBridgeOptions(source, args);
    const attempts = [];
    const candidates = [];

    const canUseExtension = Boolean(
      bridge
      && target.extensionSupported !== false
      && (typeof bridge.checkConnected === 'function' ? await bridge.checkConnected() : bridge.isConnected()),
    );

    let extErr = null;
    if (canUseExtension) {
      const t0 = Date.now();
      try {
        let res;
        if (source === 'arxiv') {
          res = await bridge.call('export_paper', {
            paper: target.id || target.normalized,
            options: bridgeOptions,
          });
        } else if (source === 'journal') {
          res = await bridge.call('export_url', {
            url: target.normalized,
            downloadImages,
            allowAbstract: Boolean(args.allow_abstract),
            options: bridgeOptions,
          });
        } else {
          res = await bridge.call('export_url', {
            url: target.normalized,
            downloadImages,
            options: bridgeOptions,
          });
        }
        const extResult = { ...res, mode: 'extension' };
        const q = buildQualityReport(extResult, { source, mode: 'extension' });
        attempts.push({
          provider: `${source}:extension`,
          mode: 'extension',
          ok: true,
          complete: q.complete,
          abstractOnly: q.abstractOnly,
          durationMs: Date.now() - t0,
        });
        candidates.push({ result: extResult, quality: q, score: scoreQualityReport(q) });

        // Fast path: extension delivered complete full text
        if (q.complete) {
          return { ...extResult, attempts };
        }
      } catch (err) {
        extErr = err;
        attempts.push({
          provider: `${source}:extension`,
          mode: 'extension',
          ok: false,
          complete: false,
          abstractOnly: false,
          durationMs: Date.now() - t0,
          error: err?.message || String(err),
        });
      }
    }

    // Quality-driven cascade: try offline candidate if extension was offline, failed, unsupported,
    // OR returned a degraded/abstract-only result (e.g. arxiv-abstract).
    let offlineErr = null;
    if (config.offlineFallback && (source === 'arxiv' || source === 'journal')) {
      const t1 = Date.now();
      const fallbackReason = extErr
        ? extErr.message || 'Extension export failed'
        : target.extensionSupported === false
          ? `${target.kind} is not yet supported by journal-md extension; resolved via offline Europe PMC`
          : candidates.length > 0
            ? `Extension returned degraded result (${candidates[0].quality.route}); checked offline full-text mirrors`
            : null;
      try {
        const offlineRes = await runOfflineFallback(target, args, {
          fallbackUsed: Boolean(fallbackReason),
          fallbackReason,
        });
        if (offlineRes) {
          const q = buildQualityReport(offlineRes, {
            source,
            mode: 'offline',
            fallbackUsed: Boolean(fallbackReason),
            fallbackReason,
          });
          attempts.push({
            provider: `${source}:offline`,
            mode: 'offline',
            ok: true,
            complete: q.complete,
            abstractOnly: q.abstractOnly,
            durationMs: Date.now() - t1,
          });
          candidates.push({ result: offlineRes, quality: q, score: scoreQualityReport(q) });
        }
      } catch (err) {
        offlineErr = err;
        attempts.push({
          provider: `${source}:offline`,
          mode: 'offline',
          ok: false,
          complete: false,
          abstractOnly: false,
          durationMs: Date.now() - t1,
          error: err?.message || String(err),
        });
      }
    }

    if (candidates.length > 0) {
      const disallowAbstract = args.allow_abstract === false;
      const eligible = disallowAbstract
        ? candidates.filter((c) => !c.quality?.abstractOnly)
        : candidates;
      if (eligible.length > 0) {
        eligible.sort((a, b) => b.score - a.score);
        const best = eligible[0];
        return { ...best.result, attempts };
      }
      const routes = candidates.map((c) => c.quality?.route || c.result?.mode || 'unknown').join(', ');
      throw new Error(
        `Full text unavailable for "${target.raw}" (only abstract-only sources succeeded: ${routes}), `
        + 'and allow_abstract is false. Retry with allow_abstract: true or open the full text in the browser extension.',
      );
    }

    if (extErr && offlineErr) {
      throw new Error(
        `Both extension and offline acquisition failed for "${target.raw}". `
        + `Extension: ${extErr.message}. Offline: ${offlineErr.message}`,
      );
    }
    if (extErr) throw extErr;
    if (offlineErr) throw offlineErr;

    const srcCfg = config.sources[source];
    throw new Error(
      `${srcCfg.name} browser extension is not connected on 127.0.0.1:${srcCfg.port}. `
      + `Open Chrome/Firefox, enable "Agent / MCP Bridge" in ${srcCfg.name} Settings, and verify the pairing token matches.`,
    );
  }

  function logicalKeyForTarget(target) {
    const versionSuffix = target.version ? `@${target.version}` : '';
    return `${target.source}:${target.id || target.normalized || target.raw}${versionSuffix}`;
  }

  function variantKeyFor(target, args = {}) {
    const base = logicalKeyForTarget(target);
    const opts = {
      abs: Boolean(args.allow_abstract),
      meta: args.include_metadata !== false,
      fm: args.front_matter_style || 'standard',
      bib: Boolean(args.append_bibtex),
      tags: String(args.custom_tags || '').trim(),
      cmt: Boolean(args.include_comments),
      maxA: args.max_answers ?? null,
      minV: args.min_vote_count ?? null,
    };
    const optHash = crypto.createHash('sha256').update(JSON.stringify(opts)).digest('hex').slice(0, 8);
    return `${base}#${optHash}`;
  }

  async function resolveDocumentEntry(args = {}, { defaultPolicy = 'prefer_cache' } = {}) {
    const policy = args.cache_policy || defaultPolicy;

    if (args.doc_id) {
      // Always read stored metadata even if stale so `refresh` can recover `url`/`source`.
      const anyHit = cache.getByDocId(args.doc_id, { allowStale: true });
      if (policy !== 'refresh') {
        const usableHit = policy === 'cache_only'
          ? anyHit
          : cache.getByDocId(args.doc_id, { allowStale: true });
        if (usableHit) {
          if (args.allow_abstract === false && usableHit.quality?.abstractOnly && policy !== 'cache_only') {
            // Caller explicitly forbade abstract-only while cached snapshot is abstract-only -> re-fetch below
            args = { ...args, url: args.url || usableHit.url, source: args.source || usableHit.source };
          } else {
            return { entry: usableHit, cached: true };
          }
        }
      }
      if (!args.url && !anyHit?.url) {
        throw new Error(`Document "${args.doc_id}" was not found in local snapshot cache. Pass url to fetch it.`);
      }
      if (policy === 'cache_only') {
        if (!anyHit) throw new Error(`Document "${args.doc_id}" not found in local snapshot cache (cache_policy=cache_only).`);
        return { entry: anyHit, cached: true };
      }
      args = { ...args, url: args.url || anyHit.url, source: args.source || anyHit.source };
    }

    if (!args.url) {
      throw new Error('Either doc_id or url is required.');
    }

    const target = classifyTarget(args.url, { hint: args.source });
    if (!target.source) {
      throw new Error(
        `Could not route "${args.url}" to zhihu-md, arxiv-md, or journal-md. `
        + 'Pass a Zhihu URL, arXiv URL/ID, DOI/PMCID/PMID, supported journal URL, or set `source` explicitly.',
      );
    }

    const logicalKey = logicalKeyForTarget(target);
    const variantKey = variantKeyFor(target, args);
    const requireFullText = args.allow_abstract === false;

    if (policy === 'prefer_cache' || policy === 'cache_only') {
      const hit = cache.getByKey(variantKey, {
        allowStale: policy === 'cache_only',
        requireFullText: policy !== 'cache_only' && requireFullText,
      });
      if (hit) {
        return { entry: hit, cached: true, target };
      }
      if (policy === 'cache_only') {
        throw new Error(`No cached snapshot found for "${args.url}" (cache_policy=cache_only).`);
      }
    }

    const result = await fetchViaSource(target, args, { downloadImages: false });
    const markdown = String(result.content ?? result.markdown ?? '');
    const quality = buildQualityReport(result, {
      source: target.source,
      mode: result.mode || 'extension',
      fallbackUsed: result.fallbackUsed,
      fallbackReason: result.fallbackReason,
      attempts: result.attempts,
    });
    const entry = cache.put({
      key: logicalKey,
      variantKey,
      url: target.normalized || args.url,
      source: target.source,
      mode: result.mode || 'extension',
      title: result.title || '',
      filename: result.filename || '',
      markdown,
      quality,
      metadata: result.metadata || null,
      structuredReferences: result.references || null,
    });
    return { entry, cached: false, target, rawResult: result };
  }

  async function executeTool(name, args = {}) {
    if (name === 'bridge_status') {
      return typeof bridgePool.getStatusAsync === 'function'
        ? bridgePool.getStatusAsync()
        : bridgePool.getStatus();
    }

    if (name === 'inspect_document') {
      const { entry, cached } = await resolveDocumentEntry(args, { defaultPolicy: 'prefer_cache' });
      return {
        docId: entry.snapshotId,
        snapshotId: entry.snapshotId,
        documentId: entry.documentId,
        resourceUri: `tomd://doc/${entry.snapshotId}`,
        source: entry.source,
        mode: entry.mode,
        cached,
        url: entry.url,
        title: entry.title,
        filename: entry.filename,
        quality: entry.quality,
        stats: entry.index.stats,
        outline: entry.index.sections.map((s, i) => ({
          id: s.id,
          level: s.level,
          title: s.title,
          estimatedTokens: s.estimatedTokens,
          ...withSubsections(entry.index.sections, i),
        })),
        tables: entry.index.tables.map(tableLine),
      };
    }

    if (name === 'read_section') {
      const { entry, cached } = await resolveDocumentEntry(args, { defaultPolicy: 'prefer_cache' });
      const extracted = extractSectionMarkdown(entry.markdown, entry.index, {
        sectionId: args.section_id || null,
        heading: args.heading || null,
        includeSubsections: args.include_subsections !== false,
        maxTokens: readBudget(args.max_tokens, PART_TOKENS),
        cursor: args.cursor ?? 0,
      });
      if (!extracted) {
        const available = entry.index.sections.map((s) => `${s.id} (${s.title})`).slice(0, 20).join(', ');
        throw new Error(
          `Section not found in ${entry.snapshotId}. Available sections: ${available || 'none'}`,
        );
      }
      return {
        docId: entry.snapshotId,
        snapshotId: entry.snapshotId,
        documentId: entry.documentId,
        resourceUri: `tomd://doc/${entry.snapshotId}/section/${extracted.section.id}`,
        title: entry.title,
        cached,
        quality: entry.quality,
        section: extracted.section,
        cursor: extracted.cursor,
        nextCursor: extracted.nextCursor,
        hasMore: extracted.hasMore,
        remainingChars: extracted.remainingChars,
        truncatedToBudget: extracted.truncatedToBudget,
        nextSectionId: extracted.nextSectionId,
        nextSectionTitle: extracted.nextSectionTitle,
        markdown: extracted.markdown,
      };
    }

    if (name === 'get_table') {
      const { entry, cached } = await resolveDocumentEntry(args, { defaultPolicy: 'prefer_cache' });
      const tables = entry.index.tables || [];
      if (args.table_id || args.table_index != null) {
        const wantedId = args.table_id ? String(args.table_id).trim().toLowerCase() : null;
        const wantedIdx = args.table_index != null ? Number(args.table_index) : null;
        if (wantedIdx !== null && (!Number.isInteger(wantedIdx) || wantedIdx < 1)) {
          throw new Error(`table_index must be a positive integer (got ${args.table_index}).`);
        }
        const byId = wantedId ? tables.find((t) => t.id.toLowerCase() === wantedId) : null;
        const byIdx = wantedIdx !== null ? tables.find((t) => t.index === wantedIdx) : null;
        if (wantedId && wantedIdx !== null && (!byId || !byIdx || byId.id !== byIdx.id)) {
          throw new Error(`Conflicting table_id ("${args.table_id}") and table_index (${args.table_index}). Pass only one.`);
        }
        const match = byId || byIdx;
        if (!match) {
          throw new Error(`Table not found in ${entry.docId}. Total tables: ${tables.length}`);
        }
        return {
          docId: entry.docId,
          title: entry.title,
          cached,
          quality: entry.quality,
          ...tablePart(match, args.row_offset),
        };
      }
      return {
        docId: entry.docId,
        title: entry.title,
        cached,
        tableCount: tables.length,
        tables: tables.map(tableLine),
      };
    }

    if (name === 'search_document') {
      const q = String(args.query || '').trim();
      if (!q) throw new Error('query is required for search_document.');
      const { entry, cached } = await resolveDocumentEntry(args, { defaultPolicy: 'prefer_cache' });
      const hits = searchDocumentChunks(entry.markdown, entry.index, {
        query: q,
        maxResults: args.max_results ?? 8,
      });
      return {
        docId: entry.snapshotId,
        snapshotId: entry.snapshotId,
        documentId: entry.documentId,
        title: entry.title,
        cached,
        query: q,
        hitCount: hits.length,
        hits,
      };
    }

    if (name === 'get_equation') {
      const { entry, cached } = await resolveDocumentEntry(args, { defaultPolicy: 'prefer_cache' });
      const equations = entry.index.equations || [];
      if (args.equation_id || args.equation_index != null) {
        const wantedId = args.equation_id ? String(args.equation_id).trim().toLowerCase() : null;
        const wantedIdx = args.equation_index != null ? Number(args.equation_index) : null;
        if (wantedIdx !== null && (!Number.isInteger(wantedIdx) || wantedIdx < 1)) {
          throw new Error(`equation_index must be a positive integer (got ${args.equation_index}).`);
        }
        const byId = wantedId ? equations.find((e) => e.id.toLowerCase() === wantedId) : null;
        const byIdx = wantedIdx !== null ? equations.find((e) => e.index === wantedIdx) : null;
        if (wantedId && wantedIdx !== null && (!byId || !byIdx || byId.id !== byIdx.id)) {
          throw new Error(`Conflicting equation_id ("${args.equation_id}") and equation_index (${args.equation_index}). Pass only one.`);
        }
        const match = byId || byIdx;
        if (!match) {
          throw new Error(`Equation not found in ${entry.snapshotId}. Total equations: ${equations.length}`);
        }
        return {
          docId: entry.snapshotId,
          snapshotId: entry.snapshotId,
          title: entry.title,
          cached,
          equation: match,
        };
      }
      const q = args.query ? String(args.query).trim().toLowerCase() : '';
      const filtered = equations.filter((e) => (!q || e.tex.toLowerCase().includes(q)) && (!args.section_id || e.sectionId === String(args.section_id).trim().toLowerCase()));
      const offset = wholeNumber(args.offset, 0, 0, Infinity);
      const shown = [];
      let used = 0;
      for (const { id, index, sectionId, tex } of filtered.slice(offset, offset + wholeNumber(args.limit, 25, 1, 100))) {
        used += estimateTokens(tex) + 20;
        if (shown.length && used > PART_TOKENS) break;
        shown.push({ id, index, sectionId, tex });
      }
      return {
        docId: entry.snapshotId,
        snapshotId: entry.snapshotId,
        title: entry.title,
        cached,
        equationCount: equations.length,
        matchedCount: filtered.length,
        ...(offset + shown.length < filtered.length ? { nextOffset: offset + shown.length } : {}),
        equations: shown,
      };
    }

    if (name === 'list_references') {
      const { entry, cached } = await resolveDocumentEntry(args, { defaultPolicy: 'prefer_cache' });
      const allRefs = entry.index.references || [];
      const q = args.query ? String(args.query).trim().toLowerCase() : '';
      const filtered = q
        ? allRefs.filter((r) => (
          r.text.toLowerCase().includes(q)
          || (r.doi && r.doi.toLowerCase().includes(q))
          || (r.arxivId && r.arxivId.toLowerCase().includes(q))
        ))
        : allRefs;
      const offset = Math.max(0, Number.parseInt(String(args.offset ?? 0), 10) || 0);
      const limit = Math.max(1, Math.min(100, Number.parseInt(String(args.limit ?? 25), 10) || 25));
      return {
        docId: entry.docId,
        title: entry.title,
        cached,
        totalReferences: allRefs.length,
        matchedCount: filtered.length,
        offset,
        limit,
        references: filtered.slice(offset, offset + limit),
      };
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
        filenameTemplate: args.filename_template,
        includeImages: args.include_images,
        includeMetadata: args.include_metadata !== false,
        appendBibtex: Boolean(args.append_bibtex),
      });
      const source = { arxiv_html: 'arxiv', jats_xml: 'journal', zhihu_html: 'zhihu' }[args.format] || converted.source || 'web';
      const quality = buildQualityReport(converted, { source, mode: 'offline' });
      const contentDigest = crypto.createHash('sha256').update(String(args.content ?? '')).digest('hex').slice(0, 12);
      const cachedEntry = cache.put({
        key: args.url || `offline:${source}:${contentDigest}`,
        variantKey: args.url ? `${args.url}#offline:${contentDigest}` : `offline:${source}:${contentDigest}`,
        url: args.url || '',
        source,
        mode: 'offline',
        title: converted.title,
        filename: converted.filename,
        markdown: converted.content,
        quality,
        metadata: converted.metadata || null,
        structuredReferences: converted.references || null,
      });
      if (args.output_dir) {
        return persistExportResult({
          result: converted,
          outputDir: args.output_dir,
          source,
          config,
          overwrite: args.overwrite !== false,
          quality,
          docId: cachedEntry.docId,
        });
      }
      const stats = estimateMarkdownStats(converted.content);
      return {
        mode: 'offline',
        docId: cachedEntry.snapshotId,
        snapshotId: cachedEntry.snapshotId,
        documentId: cachedEntry.documentId,
        resourceUri: `tomd://doc/${cachedEntry.snapshotId}`,
        title: converted.title,
        filename: converted.filename,
        estimatedTokens: stats.estimatedTokens,
        readingMinutes: stats.readingMinutes,
        partial: quality.partial,
        quality,
        ...beginning(cachedEntry, args.max_tokens),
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
      const policy = !wantSave && args.cache_policy ? args.cache_policy : 'bypass';
      const logicalKey = logicalKeyForTarget(target);
      const variantKey = variantKeyFor(target, args);
      if (!wantSave && (policy === 'prefer_cache' || policy === 'cache_only')) {
        const hit = cache.getByKey(variantKey, {
          allowStale: policy === 'cache_only',
          requireFullText: policy !== 'cache_only' && args.allow_abstract === false,
        });
        if (hit) {
          const stats = estimateMarkdownStats(hit.markdown);
          return {
            source: hit.source,
            mode: hit.mode,
            cached: true,
            docId: hit.snapshotId,
            snapshotId: hit.snapshotId,
            documentId: hit.documentId,
            resourceUri: `tomd://doc/${hit.snapshotId}`,
            title: hit.title,
            filename: hit.filename,
            estimatedTokens: stats.estimatedTokens,
            readingMinutes: stats.readingMinutes,
            partial: Boolean(hit.quality?.partial),
            quality: hit.quality,
            ...beginning(hit, args.max_tokens),
          };
        }
        if (policy === 'cache_only') {
          throw new Error(`No cached snapshot found for "${args.url}" (cache_policy=cache_only).`);
        }
      }

      const downloadImages = wantSave && args.download_images !== false;
      const result = await fetchViaSource(target, args, { downloadImages });
      const markdown = String(result.content ?? result.markdown ?? '');
      const quality = buildQualityReport(result, {
        source: target.source,
        mode: result.mode || 'extension',
        fallbackUsed: result.fallbackUsed,
        fallbackReason: result.fallbackReason,
        attempts: result.attempts,
      });

      const cachedEntry = markdown
        ? cache.put({
          key: logicalKey,
          variantKey,
          url: target.normalized || args.url,
          source: target.source,
          mode: result.mode || 'extension',
          title: result.title || '',
          filename: result.filename || '',
          markdown,
          quality,
          metadata: result.metadata || null,
          structuredReferences: result.references || null,
        })
        : null;

      if (wantSave) {
        const outputDir = resolveOutputDir(config, target.source, args.output_dir);
        return persistExportResult({
          result,
          outputDir,
          source: target.source,
          config,
          overwrite: args.overwrite !== false,
          quality,
          docId: cachedEntry?.snapshotId || null,
        });
      }

      const stats = estimateMarkdownStats(markdown);
      return {
        source: target.source,
        mode: result.mode || 'extension',
        docId: cachedEntry?.snapshotId || null,
        snapshotId: cachedEntry?.snapshotId || null,
        documentId: cachedEntry?.documentId || null,
        resourceUri: cachedEntry ? `tomd://doc/${cachedEntry.snapshotId}` : null,
        title: result.title || '',
        filename: result.filename || '',
        estimatedTokens: stats.estimatedTokens,
        readingMinutes: stats.readingMinutes,
        partial: quality.partial,
        quality,
        ...(cachedEntry ? beginning(cachedEntry, args.max_tokens) : { markdown }),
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

      const markdown = String(result.content ?? result.markdown ?? '');
      const quality = buildQualityReport(result, { source: chosenSource, mode: 'extension' });
      const cachedEntry = markdown
        ? cache.put({
          key: result.url ? `${chosenSource}:${result.url}` : `${chosenSource}:active:${result.title || Date.now()}`,
          url: result.url || '',
          source: chosenSource,
          mode: 'extension',
          title: result.title || '',
          filename: result.filename || '',
          markdown,
          quality,
        })
        : null;

      if (wantSave) {
        return persistExportResult({
          result: { ...result, mode: 'extension' },
          outputDir,
          source: chosenSource,
          config,
          overwrite: args.overwrite !== false,
          quality,
          docId: cachedEntry?.docId || null,
        });
      }

      const stats = estimateMarkdownStats(markdown);
      return {
        source: chosenSource,
        mode: 'extension',
        docId: cachedEntry?.snapshotId || null,
        snapshotId: cachedEntry?.snapshotId || null,
        documentId: cachedEntry?.documentId || null,
        resourceUri: cachedEntry ? `tomd://doc/${cachedEntry.snapshotId}` : null,
        title: result.title || '',
        filename: result.filename || '',
        estimatedTokens: stats.estimatedTokens,
        readingMinutes: stats.readingMinutes,
        partial: quality.partial,
        quality,
        ...(cachedEntry ? beginning(cachedEntry, args.max_tokens) : { markdown }),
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
            capabilities: { tools: {}, resources: {} },
            serverInfo: SERVER_INFO,
            instructions: INSTRUCTIONS,
          },
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
      }
      if (method === 'resources/list') {
        const resources = cache.list().map((entry) => ({
          uri: `tomd://doc/${entry.docId}`,
          name: entry.title || entry.filename || entry.docId,
          description: `[${entry.source}] ${entry.index.stats.sectionCount} sections, ~${entry.index.stats.estimatedTokens} tokens${entry.quality?.partial ? ' (partial)' : ''}`,
          mimeType: 'text/markdown',
        }));
        return { jsonrpc: '2.0', id, result: { resources } };
      }
      if (method === 'resources/templates/list') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            resourceTemplates: [
              {
                uriTemplate: 'tomd://doc/{docId}',
                name: 'Cached Markdown Document',
                description: 'Full Markdown content of a cached document',
                mimeType: 'text/markdown',
              },
              {
                uriTemplate: 'tomd://doc/{docId}/section/{sectionId}',
                name: 'Cached Document Section',
                description: 'Targeted section Markdown from a cached document',
                mimeType: 'text/markdown',
              },
            ],
          },
        };
      }
      if (method === 'resources/read') {
        const uri = String(params?.uri || '').trim();
        const secMatch = uri.match(/^tomd:\/\/doc\/([a-zA-Z0-9_-]+)\/section\/([a-zA-Z0-9_-]+)$/);
        const docMatch = !secMatch ? uri.match(/^tomd:\/\/doc\/([a-zA-Z0-9_-]+)$/) : null;
        if (!secMatch && !docMatch) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: `Unsupported resource URI: ${uri}` },
          };
        }
        const docId = secMatch ? secMatch[1] : docMatch[1];
        const entry = cache.getByDocId(docId, { allowStale: true });
        if (!entry) {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32002, message: `Resource not found: ${uri}` },
          };
        }
        let text = entry.markdown;
        if (secMatch) {
          const extracted = extractSectionMarkdown(entry.markdown, entry.index, {
            sectionId: secMatch[2],
            includeSubsections: true,
            exactIdOnly: true,
          });
          if (!extracted) {
            return {
              jsonrpc: '2.0',
              id,
              error: { code: -32002, message: `Section not found: ${uri}` },
            };
          }
          text = extracted.markdown;
        }
        return {
          jsonrpc: '2.0',
          id,
          result: {
            contents: [{ uri, mimeType: 'text/markdown', text }],
          },
        };
      }
      if (method === 'tools/call') {
        const toolName = params?.name;
        const toolArgs = params?.arguments || {};
        try {
          const output = await executeTool(toolName, toolArgs);
          const text = replyText(output);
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
