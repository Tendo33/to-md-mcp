/**
 * Immutable Content-Addressed Snapshot Cache for to-md-mcp.
 *
 * Separates three distinct concepts:
 * - `documentId` (`doc_<hash>`): logical identity of a paper/article URL or academic ID
 * - `variantKey`: logical target + content-affecting options (e.g. allow_abstract, max_answers)
 * - `snapshotId` (`snap_<hash>`): immutable SHA-256 content hash of the rendered Markdown
 *
 * Progressive reading tools and `tomd://doc/<snapshotId>` resources always point to
 * an immutable snapshot so refreshing never shifts section IDs under an Agent's feet.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeDocId, computeSnapshotId, indexMarkdownDocument } from '../document-index.js';

export const DEFAULT_CACHE_DIR = path.join(os.homedir(), '.to-md-mcp', 'cache');
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 200;
const ALIAS_INDEX_FILE = 'variants.json';

function atomicWriteJson(filePath, data) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, encoding: 'utf8' });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function readJsonSafe(filePath) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function createSnapshotCache({
  cacheDir = DEFAULT_CACHE_DIR,
  ttlMs = DEFAULT_TTL_MS,
  maxEntries = DEFAULT_MAX_ENTRIES,
  persist = true,
} = {}) {
  const bySnapshotId = new Map();
  const variantToSnapshotId = new Map();

  function entryFilePath(id) {
    const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(cacheDir, `${safe}.json`);
  }

  function aliasFilePath() {
    return path.join(cacheDir, ALIAS_INDEX_FILE);
  }

  function isFresh(entry, now = Date.now()) {
    if (!entry || !entry.fetchedAt) return false;
    if (ttlMs <= 0) return true;
    return now - entry.fetchedAt <= ttlMs;
  }

  function touchMemory(entry, { updateLatest = false } = {}) {
    const sid = entry?.snapshotId || entry?.docId;
    if (!sid) return;
    bySnapshotId.delete(sid);
    bySnapshotId.set(sid, entry);
    if (updateLatest) {
      if (entry.variantKey) variantToSnapshotId.set(entry.variantKey, sid);
      if (entry.key) variantToSnapshotId.set(entry.key, sid);
    }
    while (bySnapshotId.size > maxEntries) {
      const oldestId = bySnapshotId.keys().next().value;
      const oldest = bySnapshotId.get(oldestId);
      bySnapshotId.delete(oldestId);
      if (oldest?.variantKey && variantToSnapshotId.get(oldest.variantKey) === oldestId) {
        variantToSnapshotId.delete(oldest.variantKey);
      }
      if (oldest?.key && variantToSnapshotId.get(oldest.key) === oldestId) {
        variantToSnapshotId.delete(oldest.key);
      }
    }
  }

  function loadAliasesFromDisk() {
    if (!persist || !cacheDir) return {};
    const parsed = readJsonSafe(aliasFilePath());
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  }

  function saveAliasToDisk(variantKey, snapshotId) {
    if (!persist || !cacheDir || !variantKey) return;
    try {
      const current = loadAliasesFromDisk();
      current[variantKey] = { snapshotId, updatedAt: Date.now() };
      const keys = Object.keys(current);
      if (keys.length > maxEntries * 2) {
        keys
          .sort((a, b) => (current[a]?.updatedAt || 0) - (current[b]?.updatedAt || 0))
          .slice(0, keys.length - maxEntries * 2)
          .forEach((k) => delete current[k]);
      }
      atomicWriteJson(aliasFilePath(), current);
    } catch {
      // Non-fatal
    }
  }

  function loadSnapshotFile(id) {
    if (!persist || !cacheDir) return null;
    const parsed = readJsonSafe(entryFilePath(id));
    if (parsed && typeof parsed.markdown === 'string') {
      if (!parsed.snapshotId) parsed.snapshotId = parsed.docId || id;
      if (!parsed.docId) parsed.docId = parsed.snapshotId;
      touchMemory(parsed);
      return parsed;
    }
    return null;
  }

  function syncDiskIntoMemory() {
    if (!persist || !cacheDir || !fs.existsSync(cacheDir)) return;
    let names;
    try {
      names = fs.readdirSync(cacheDir).filter((n) => (n.startsWith('snap_') || n.startsWith('doc_')) && n.endsWith('.json'));
    } catch {
      return;
    }
    const loaded = [];
    for (const name of names) {
      const id = name.slice(0, -5);
      if (bySnapshotId.has(id)) continue;
      const parsed = readJsonSafe(path.join(cacheDir, name));
      if (parsed && typeof parsed.markdown === 'string') {
        if (!parsed.snapshotId) parsed.snapshotId = parsed.docId || id;
        if (!parsed.docId) parsed.docId = parsed.snapshotId;
        loaded.push(parsed);
      }
    }
    loaded.sort((a, b) => (a.fetchedAt || 0) - (b.fetchedAt || 0));
    for (const entry of loaded.slice(-maxEntries)) {
      touchMemory(entry, { updateLatest: true });
    }
  }

  function pruneDisk() {
    if (!persist || !cacheDir || !fs.existsSync(cacheDir)) return;
    try {
      const files = fs.readdirSync(cacheDir)
        .filter((n) => (n.startsWith('snap_') || n.startsWith('doc_')) && n.endsWith('.json'))
        .map((n) => {
          const fp = path.join(cacheDir, n);
          try {
            const st = fs.statSync(fp);
            return { fp, mtimeMs: st.mtimeMs };
          } catch {
            return null;
          }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const stale of files.slice(maxEntries)) {
        try { fs.unlinkSync(stale.fp); } catch { /* ignore */ }
      }
    } catch {
      // Non-fatal
    }
  }

  function put({
    key,
    variantKey = null,
    url = '',
    source = 'unknown',
    mode = 'extension',
    title = '',
    filename = '',
    markdown = '',
    quality = null,
    metadata = null,
    structuredReferences = null,
  }) {
    const canonicalKey = String(key || url || title || crypto.randomBytes(8).toString('hex'));
    const effectiveVariantKey = String(variantKey || canonicalKey);
    const documentId = computeDocId(canonicalKey);
    const effectiveUrl = url || canonicalKey;
    const snapshotId = computeSnapshotId(markdown, {
      key: canonicalKey,
      source,
      url: effectiveUrl,
      route: quality?.route || '',
      abstractOnly: Boolean(quality?.abstractOnly),
    });
    const index = indexMarkdownDocument(markdown, { structuredReferences });
    const entry = {
      snapshotId,
      // Keep `docId` equal to immutable `snapshotId` so existing clients & `tomd://doc/<id>` URIs stay immutable
      docId: snapshotId,
      documentId,
      key: canonicalKey,
      variantKey: effectiveVariantKey,
      url: effectiveUrl,
      source,
      mode,
      title: title || index.frontMatter.title || index.sections[0]?.title || '',
      filename,
      markdown: String(markdown ?? ''),
      quality,
      metadata,
      index,
      fetchedAt: Date.now(),
    };
    touchMemory(entry, { updateLatest: true });
    if (persist && cacheDir) {
      try {
        atomicWriteJson(entryFilePath(snapshotId), entry);
        saveAliasToDisk(effectiveVariantKey, snapshotId);
        pruneDisk();
      } catch {
        // Keep in-memory cache working even if disk is read-only
      }
    }
    return entry;
  }

  function getByDocId(id, { allowStale = true } = {}) {
    const trimmed = String(id ?? '').trim();
    if (!trimmed) return null;
    let entry = bySnapshotId.get(trimmed) || loadSnapshotFile(trimmed);
    if (!entry) return null;
    if (!allowStale && !isFresh(entry)) return null;
    touchMemory(entry);
    return entry;
  }

  function getByKey(variantKey, { allowStale = false, requireFullText = false } = {}) {
    const k = String(variantKey ?? '').trim();
    if (!k) return null;

    // Check disk alias first so cross-process writes are visible immediately
    let sid = null;
    if (persist && cacheDir) {
      const aliases = loadAliasesFromDisk();
      if (aliases[k]?.snapshotId) {
        sid = aliases[k].snapshotId;
        variantToSnapshotId.set(k, sid);
      }
    }
    if (!sid) {
      sid = variantToSnapshotId.get(k) || null;
    }
    if (!sid) return null;

    const entry = getByDocId(sid, { allowStale });
    if (!entry) return null;
    if (requireFullText && entry.quality?.abstractOnly) {
      return null;
    }
    return entry;
  }

  function list() {
    syncDiskIntoMemory();
    return Array.from(bySnapshotId.values())
      .sort((a, b) => (b.fetchedAt || 0) - (a.fetchedAt || 0));
  }

  return {
    put,
    getByDocId,
    getByKey,
    list,
    cacheDir,
  };
}
