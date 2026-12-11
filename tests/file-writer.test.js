import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  estimateMarkdownStats,
  resolveSafeSubdir,
  saveMarkdownToDisk,
  saveSplitFilesToDisk,
} from '../src/storage/file-writer.js';

test('saveMarkdownToDisk writes markdown, base64 images, and respects overwrite=false', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-writer-'));
  try {
    const imgB64 = Buffer.from('fake-png-bytes').toString('base64');
    const first = await saveMarkdownToDisk({
      outputDir: tmp,
      filename: 'Attention: Is All You Need?.md',
      content: '# Attention\n\n测试正文内容',
      images: [{ filename: 'fig1.png', base64: imgB64 }],
      overwrite: false,
    });
    assert.ok(first.markdownPath.endsWith('Attention Is All You Need.md'));
    assert.equal(first.savedImages.length, 1);
    assert.ok(first.estimatedTokens > 0);
    assert.equal(await fs.readFile(first.savedImages[0], 'utf8'), 'fake-png-bytes');

    const second = await saveMarkdownToDisk({
      outputDir: tmp,
      filename: 'Attention: Is All You Need?.md',
      content: '# Second',
      overwrite: false,
    });
    assert.ok(second.markdownPath.endsWith('Attention Is All You Need_1.md'));
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('saveSplitFilesToDisk writes multi-file bundle concurrently and blocks path traversal', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-split-'));
  try {
    const saved = await saveSplitFilesToDisk({
      outputDir: tmp,
      subdir: 'My Collection',
      files: [
        { filename: 'INDEX.md', content: '# Index' },
        { filename: '01-first.md', content: '# First' },
        { filename: '02-second.md', content: '# Second' },
      ],
    });
    assert.equal(saved.savedFiles.length, 3);
    assert.ok(saved.targetDir.endsWith('My Collection'));

    assert.throws(() => resolveSafeSubdir(tmp, '../../etc'), /traversal/i);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});

test('estimateMarkdownStats handles mixed Chinese and English text', () => {
  const stats = estimateMarkdownStats('# 标题\n\nHello world from to-md-mcp 测试。');
  assert.ok(stats.words >= 8);
  assert.ok(stats.estimatedTokens >= 5);
  assert.ok(stats.readingMinutes >= 1);
});
