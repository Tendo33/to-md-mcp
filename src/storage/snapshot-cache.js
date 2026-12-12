/**
 * Local Content-Addressed Snapshot Cache for to-md-mcp.
 * Persists fetched/converted Markdown snapshots + QualityReport + DocumentIndex
 * under ~/.to-md-mcp/cache (or custom cacheDir) with bounded LRU pruning and atomic writes.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { computeDocId, indexMarkdownDocument } from '../document-index.js';

export const DEFAULT_CACHE_DIR = path.join(os.homedir(), '.to-md-mcp', 'cache');
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 200;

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

export function createSnapshotCache({
  cacheDir = DEFAULT_CACHE_DIR,
  ttlMs = DEFAULT_TTL_MS,
  maxEntries = DEFAULT_MAX_ENTRIES,
  persist = true,
} = {}) {
  const byDocId = new Map();
  const keyToDocId = new Map();

  function entryFilePath(docId) {
    const safe = String(docId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(cacheDir, `${safe}.json`);
  }

  function isFresh(entry, now = Date.now()) {
    if (!entry || !entry.fetchedAt) return false;
    if (ttlMs <= 0) return true;
    return now - entry.fetchedAt <= ttlMs;
  }

  function touchMemory(entry) {
    if (!entry?.docId) return;
    byDocId.delete(entry.docId);
    byDocId.set(entry.docId, entry);
    if (entry.key) keyToDocId.set(entry.key, entry.docId);
    if (entry.url) keyToDocId.set(entry.url, entry.docId);
    while (byDocId.size > maxEntries) {
      const oldestId = byDocId.keys().next().value;
      const oldest = byDocId.get(oldestId);
      byDocId.delete(oldestId);
      if (oldest?.key && keyToDocId.get(oldest.key) === oldestId) keyToDocId.delete(oldest.key);
      if (oldest?.url && keyToDocId.get(oldest.url) === oldestId) keyToDocId.delete(oldest.url);
    }
  }

  function hydrateFromDisk() {
    if (!persist || !cacheDir || !fs.existsSync(cacheDir)) return;
    let names;
    try {
      names = fs.readdirSync(cacheDir).filter((n) => n.startsWith('doc_') && n.endsWith('.json'));
    } catch {
      return;
    }
    const loaded = [];
    for (const name of names) {
      try {
        const raw = fs.readFileSync(path.join(cacheDir, name), 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed.docId === 'string' && typeof parsed.markdown === 'string') {
          loaded.push(parsed);
        }
      } catch {
        // Ignore corrupt cache files
      }
    }
    loaded.sort((a, b) => (a.fetchedAt || 0) - (b.fetchedAt || 0));
    for (const entry of loaded.slice(-maxEntries)) {
      touchMemory(entry);
    }
  }

  function pruneDisk() {
    if (!persist || !cacheDir || !fs.existsSync(cacheDir)) return;
    try {
      const files = fs.readdirSync(cacheDir)
        .filter((n) => n.startsWith('doc_') && n.endsWith('.json'))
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

  hydrateFromDisk();

  function put({
    key,
    url = '',
    source = 'unknown',
    mode = 'extension',
    title = '',
    filename = '',
    markdown = '',
    quality = null,
    metadata = null,
  }) {
    const canonicalKey = String(key || url || title || crypto.randomBytes(8).toString('hex'));
    const docId = computeDocId(canonicalKey);
    const index = indexMarkdownDocument(markdown);
    const entry = {
      docId,
      key: canonicalKey,
      url: url || canonicalKey,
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
    touchMemory(entry);
    if (persist && cacheDir) {
      try {
        atomicWriteJson(entryFilePath(docId), entry);
        pruneDisk();
      } catch {
        // Keep in-memory cache working even if disk is read-only
      }
    }
    return entry;
  }

  function getByDocId(docId, { allowStale = true } = {}) {
    const id = String(docId ?? '').trim();
    if (!id) return null;
    let entry = byDocId.get(id) || null;
    if (!entry && persist && cacheDir) {
      const fp = entryFilePath(id);
      if (fs.existsSync(fp)) {
        try {
          entry = JSON.parse(fs.readFileSync(fp, 'utf8'));
          if (entry && entry.docId === id) touchMemory(entry);
        } catch {
          entry = null;
        }
      }
    }
    if (!entry) return null;
    if (!allowStale && !isFresh(entry)) return null;
    touchMemory(entry);
    return entry;
  }

  function getByKey(key, { allowStale = false } = {}) {
    const k = String(key ?? '').trim();
    if (!k) return null;
    const mappedId = keyToDocId.get(k) || computeDocId(k);
    return getByDocId(mappedId, { allowStale });
  }

  function list() {
    return Array.from(byDocId.values())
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
