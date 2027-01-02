/**
 * Safe local filesystem writer & Markdown text utilities (zero dependencies).
 * Writes exported Markdown, base64 images, and split multi-file bundles directly
 * to disk with strict directory-containment checks.
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { estimateTokens } from '../budget.js';

export const DEFAULT_IMAGE_DIR = 'images';
const IMAGE_WRITE_CONCURRENCY = 8;
const INVALID_FILENAME_RE = /[<>:"/\\|?*\u0000-\u001F]/g;
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;

/**
 * Sanitize a single filename or subfolder segment so it cannot escape directories
 * or break Windows/macOS/Linux filesystems.
 * @param {string} input
 * @param {number} [maxLen=100]
 * @returns {string}
 */
export function sanitizeFilenameSegment(input, maxLen = 100) {
  let s = String(input ?? '')
    .normalize('NFKC')
    .replace(/(?![\u200c\u200d])[\p{Cf}\p{Cs}]/gu, '') // invisible; the two joiners stay, emoji and Persian need them
    .replace(INVALID_FILENAME_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
  if (s.length > maxLen) {
    s = s.slice(0, maxLen).trim().replace(/\.+$/, '');
  }
  if (WINDOWS_RESERVED_RE.test(s)) {
    s = `_${s}`;
  }
  return s;
}

/**
 * Normalize an image directory name (relative single or nested safe path).
 * @param {string} dir
 * @returns {string}
 */
export function normalizeImageDir(dir) {
  const raw = String(dir ?? '').trim();
  if (!raw) return DEFAULT_IMAGE_DIR;
  const parts = raw
    .split(/[/\\]+/)
    .map((p) => sanitizeFilenameSegment(p, 60))
    .filter((p) => p && p !== '.' && p !== '..');
  return parts.length > 0 ? path.join(...parts) : DEFAULT_IMAGE_DIR;
}

/**
 * Estimate token count and reading time for Markdown content (CJK + Latin aware).
 * @param {string} text
 * @returns {{ chars: number, words: number, estimatedTokens: number, readingMinutes: number }}
 */
export function estimateMarkdownStats(text) {
  const str = String(text ?? '');
  const chars = str.length;
  const cjkMatches = str.match(/[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g);
  const cjkCount = cjkMatches ? cjkMatches.length : 0;
  const nonCjk = str.replace(/[\u3400-\u9FFF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]/g, ' ');
  const latinWords = nonCjk.trim() ? nonCjk.trim().split(/\s+/).length : 0;
  const words = cjkCount + latinWords;
  const estimatedTokens = estimateTokens(str);
  const readingMinutes = Math.max(1, Math.round((cjkCount / 400) + (latinWords / 220)));
  return { chars, words, estimatedTokens, readingMinutes };
}

/**
 * Resolve a safe subdirectory inside an allowlisted root directory.
 * Rejects any path traversal attempt outside rootDir.
 * @param {string} rootDir
 * @param {string} [subdir='']
 * @returns {string}
 */
export function resolveSafeSubdir(rootDir, subdir = '') {
  if (!rootDir || typeof rootDir !== 'string' || !rootDir.trim()) {
    throw new Error('Root directory is required');
  }
  const absRoot = path.resolve(rootDir.trim());
  const raw = String(subdir ?? '').trim();
  if (!raw) return absRoot;

  const segments = raw
    .split(/[/\\]+/)
    .map((s) => {
      const trimmed = s.trim();
      if (trimmed === '.' || trimmed === '..') {
        throw new Error('Refusing path traversal segment in subdirectory');
      }
      return sanitizeFilenameSegment(trimmed, 80);
    })
    .filter(Boolean);

  const targetDir = segments.length > 0 ? path.resolve(absRoot, ...segments) : absRoot;
  if (targetDir !== absRoot && !targetDir.startsWith(absRoot + path.sep)) {
    throw new Error('Refusing to write outside allowlisted directory');
  }
  return targetDir;
}

function safeMarkdownName(filename, fallback = 'document') {
  const base = path.basename(String(filename || `${fallback}.md`));
  const stem = base.replace(/\.md$/i, '');
  const clean = sanitizeFilenameSegment(stem, 150) || fallback;
  return `${clean}.md`;
}

function safeImageName(filename, index) {
  const base = path.basename(String(filename || ''));
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned || `img_${String(index + 1).padStart(3, '0')}.jpg`;
}

async function writeFileAtomic(targetPath, data, encoding) {
  const dir = path.dirname(targetPath);
  const tmpName = `.${path.basename(targetPath)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const tmpPath = path.join(dir, tmpName);
  try {
    await fs.writeFile(tmpPath, data, encoding);
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

/** `render(stem)` builds the content for the name the file ends up with. */
async function writeUniqueOrOverwrite(dir, filename, render, encoding, overwrite) {
  if (overwrite) {
    const target = path.join(dir, filename);
    if (!target.startsWith(dir + path.sep) && target !== dir) {
      throw new Error('Refusing to write outside output_dir');
    }
    await writeFileAtomic(target, render(path.basename(filename, path.extname(filename))), encoding);
    return target;
  }

  const ext = path.extname(filename);
  const stem = filename.slice(0, filename.length - ext.length);
  for (let i = 0; i < 100; i += 1) {
    const candidate = i === 0 ? path.join(dir, filename) : path.join(dir, `${stem}_${i}${ext}`);
    if (!candidate.startsWith(dir + path.sep) && candidate !== dir) {
      throw new Error('Refusing to write outside output_dir');
    }
    try {
      await fs.writeFile(candidate, render(path.basename(candidate, ext)), encoding ? { encoding, flag: 'wx' } : { flag: 'wx' });
      return candidate;
    } catch (err) {
      if (err?.code === 'EEXIST') continue;
      throw err;
    }
  }
  const fallback = path.join(dir, `${stem}_${Date.now()}_${crypto.randomBytes(2).toString('hex')}${ext}`);
  await fs.writeFile(fallback, render(path.basename(fallback, ext)), encoding ? { encoding, flag: 'wx' } : { flag: 'wx' });
  return fallback;
}

/** A file name's stem as a folder name that needs no escaping inside a Markdown link */
const linkSafe = (stem) => stem.normalize('NFC').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 60) || 'note';

/**
 * Save Markdown content and optional base64 images directly to outputDir.
 * Images go to `<imageDir>/<note name>/`, because notes share outputDir and figure names such as fig1.png repeat.
 * @param {{
 *   outputDir: string,
 *   filename?: string,
 *   content: string,
 *   images?: Array<{ filename: string, base64: string }>,
 *   imageDir?: string,
 *   overwrite?: boolean,
 *   fallbackStem?: string
 * }} params
 */
export async function saveMarkdownToDisk({
  outputDir,
  filename,
  content,
  images = [],
  imageDir = DEFAULT_IMAGE_DIR,
  overwrite = true,
  fallbackStem = 'document',
}) {
  if (!outputDir || typeof outputDir !== 'string' || !outputDir.trim()) {
    throw new Error('output_dir is required');
  }
  const absDir = path.resolve(outputDir.trim());
  await fs.mkdir(absDir, { recursive: true });

  const safeMdName = safeMarkdownName(filename, fallbackStem);
  const source = String(content ?? '');
  const prefixes = [`](${imageDir}/`, `src="${imageDir}/`];
  const ownImageDir = Array.isArray(images) && images.length > 0 && prefixes.some((prefix) => source.includes(prefix));
  const render = (stem) => (ownImageDir
    ? prefixes.reduce((out, prefix) => out.split(prefix).join(`${prefix}${linkSafe(stem)}/`), source)
    : source);
  const markdownPath = await writeUniqueOrOverwrite(absDir, safeMdName, render, 'utf8', overwrite);
  const stem = path.basename(markdownPath, '.md');
  const text = render(stem);
  const stats = estimateMarkdownStats(text);

  const savedImages = [];
  let imageDirPath = null;

  if (Array.isArray(images) && images.length > 0) {
    const safeImgDir = normalizeImageDir(imageDir);
    imageDirPath = path.join(absDir, safeImgDir, ownImageDir ? linkSafe(stem) : '');
    if (!imageDirPath.startsWith(absDir + path.sep)) {
      throw new Error('Refusing to write images outside output_dir');
    }
    await fs.mkdir(imageDirPath, { recursive: true });

    const jobs = [];
    for (let i = 0; i < images.length; i += 1) {
      const img = images[i];
      if (!img || !img.base64) continue;
      const imgName = safeImageName(img.filename, i);
      const target = path.join(imageDirPath, imgName);
      if (!target.startsWith(imageDirPath + path.sep)) continue;
      jobs.push({ target, base64: img.base64 });
    }

    const written = new Array(jobs.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < jobs.length) {
        const idx = cursor++;
        const job = jobs[idx];
        await writeFileAtomic(job.target, Buffer.from(job.base64, 'base64'));
        written[idx] = job.target;
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(IMAGE_WRITE_CONCURRENCY, jobs.length) }, worker),
    );
    for (const p of written) {
      if (p) savedImages.push(p);
    }
  }

  return {
    markdownPath,
    imageDirPath,
    savedImages,
    bytes: Buffer.byteLength(text, 'utf8'),
    estimatedTokens: stats.estimatedTokens,
    readingMinutes: stats.readingMinutes,
  };
}

/**
 * Save a split multi-file export (e.g., Zhihu collection/column + INDEX.md) concurrently.
 * @param {{
 *   outputDir: string,
 *   subdir?: string,
 *   files: Array<{ filename: string, content: string, images?: Array<{ filename: string, base64: string }> }>,
 *   imageDir?: string,
 *   overwrite?: boolean
 * }} params
 */
export async function saveSplitFilesToDisk({
  outputDir,
  subdir = '',
  files = [],
  imageDir = DEFAULT_IMAGE_DIR,
  overwrite = true,
}) {
  if (!outputDir || typeof outputDir !== 'string' || !outputDir.trim()) {
    throw new Error('output_dir is required');
  }
  const targetDir = resolveSafeSubdir(outputDir, subdir);
  await fs.mkdir(targetDir, { recursive: true });

  const validFiles = (Array.isArray(files) ? files : []).filter((f) => f && f.filename);
  const results = new Array(validFiles.length);
  let cursor = 0;
  const worker = async () => {
    while (cursor < validFiles.length) {
      const idx = cursor++;
      const file = validFiles[idx];
      results[idx] = await saveMarkdownToDisk({
        outputDir: targetDir,
        filename: file.filename,
        content: String(file.content ?? ''),
        images: Array.isArray(file.images) ? file.images : [],
        imageDir: file.imageDir || imageDir,
        overwrite,
      });
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(IMAGE_WRITE_CONCURRENCY, validFiles.length) }, worker),
  );

  const savedFiles = [];
  let savedImages = 0;
  let totalTokens = 0;
  for (const saved of results) {
    if (!saved) continue;
    savedFiles.push(saved.markdownPath);
    savedImages += saved.savedImages.length;
    totalTokens += saved.estimatedTokens;
  }

  return {
    targetDir,
    savedFiles,
    savedImages,
    estimatedTokens: totalTokens,
  };
}
