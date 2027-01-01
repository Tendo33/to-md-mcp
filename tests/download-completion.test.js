import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canRetry, saveErrorText, saveText } from '../shared/save-panel.js';

// Every extension brings its own mcp-identity.js, so the module runs from a copy next to a stand-in
const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-download-'));
await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
await fs.writeFile(path.join(dir, 'mcp-identity.js'), "export const MCP_IDENTITY = { slug: 'test' };");
await fs.copyFile(fileURLToPath(new URL('../shared/blob-download.js', import.meta.url)), path.join(dir, 'blob-download.js'));
const { createBlobDownloader, waitForDownload } = await import(pathToFileURL(path.join(dir, 'blob-download.js')).href);
await fs.rm(dir, { recursive: true });

/** chrome.downloads as Chrome behaves: an id and onCreated first, the outcome later (or never, while a save dialog is open) */
function fakeDownloads() {
  const items = new Map();
  const event = () => {
    const fns = new Set();
    return { fns, addListener: (fn) => fns.add(fn), removeListener: (fn) => fns.delete(fn), emit: (arg) => [...fns].forEach((fn) => fn(arg)) };
  };
  const onCreated = event();
  const onChanged = event();
  return {
    onCreated,
    onChanged,
    search: async ({ id }) => (items.has(id) ? [items.get(id)] : []),
    start(id, url = '') { items.set(id, { id, url, state: 'in_progress' }); onCreated.emit(items.get(id)); return id; },
    end(id, state, error) {
      items.set(id, { ...items.get(id), state, error });
      onChanged.emit({ id, state: { current: state }, ...(error ? { error: { current: error } } : {}) });
    },
    erase(id) { items.delete(id); },
  };
}

const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const settled = async (promise) => {
  let state = 'waiting';
  promise.then(() => { state = 'saved'; }, (error) => { state = error.code; });
  await tick();
  return () => state;
};

test('a download counts as saved only once the browser finished it', async () => {
  const downloads = fakeDownloads();
  downloads.start(1);
  const wait = waitForDownload(1, { downloads });
  const state = await settled(wait);
  assert.equal(state(), 'waiting'); // the save dialog is still open
  downloads.end(1, 'complete');
  assert.equal(await wait, 1);
  assert.equal(downloads.onChanged.fns.size, 0);
});

for (const [error, code] of [['USER_CANCELED', 'download_canceled'], ['FILE_NO_SPACE', 'folder_full'], ['FILE_ACCESS_DENIED', 'save_failed']]) {
  test(`${error} is reported as ${code}, whether it ended before or while waiting`, async () => {
    const downloads = fakeDownloads();
    downloads.start(1);
    const wait = waitForDownload(1, { downloads });
    downloads.end(1, 'interrupted', error);
    await assert.rejects(wait, { code });
    await assert.rejects(waitForDownload(1, { downloads }), { code });
    assert.equal(downloads.onChanged.fns.size, 0);
    for (const lang of ['zh', 'en']) assert.equal(saveErrorText(lang, code).length, 2);
  });
}

test('an open save dialog is reported as pending in the end, and a vanished download as canceled', async () => {
  const downloads = fakeDownloads();
  downloads.start(1);
  await assert.rejects(waitForDownload(1, { downloads, timeoutMs: 20 }), { code: 'download_pending' });
  assert.equal(saveErrorText('zh', 'download_pending').length, 2);
  assert.equal(downloads.onChanged.fns.size, 0);

  const wait = waitForDownload(1, { downloads, pollMs: 10 });
  const state = await settled(wait);
  assert.equal(state(), 'waiting');
  downloads.erase(1);
  await assert.rejects(wait, { code: 'download_canceled' });
});

test('a finished download that was already cleared from the list is not an error', async () => {
  assert.equal(await waitForDownload(9, { downloads: fakeDownloads() }), 9);
});

/** Offscreen pipeline whose page starts download 5 for every request */
function offscreen(t) {
  const downloads = fakeDownloads();
  const peers = new Set();
  class Bus {
    constructor() { peers.add(this); }
    postMessage(data) { for (const p of peers) if (p !== this) queueMicrotask(() => p.onmessage?.({ data })); }
    close() { peers.delete(this); }
  }
  const page = new Bus();
  page.onmessage = ({ data }) => {
    if (data.type === 'ping') page.postMessage({ type: 'ready' });
    if (data.type === 'download') {
      page.postMessage({ type: 'blobUrl', id: data.id, blobUrl: 'blob:chrome-extension://abc/1' });
      downloads.start(5, 'blob:chrome-extension://abc/1');
    }
  };
  const dl = createBlobDownloader({
    chrome: {
      runtime: { id: 'abc', getURL: (p) => p, getContexts: async () => [{}] },
      offscreen: { createDocument: async () => {}, closeDocument: async () => {} },
      downloads,
    },
    BroadcastChannel: Bus,
  });
  t.after(() => { dl.dispose(); page.close(); });
  return { dl, downloads };
}

test('downloadBlob waits for the file, and canceling does not start a second download', async (t) => {
  const { dl, downloads } = offscreen(t);
  let fallbacks = 0;
  const fallback = async () => { fallbacks += 1; return downloads.start(6); };

  const first = dl.downloadBlob(new Blob(['a']), 'a.md', fallback);
  const state = await settled(first);
  assert.equal(state(), 'waiting');
  downloads.end(5, 'complete');
  assert.equal(await first, 5);

  const second = dl.downloadBlob(new Blob(['a']), 'a.md', fallback);
  await tick();
  downloads.end(5, 'interrupted', 'USER_CANCELED');
  await assert.rejects(second, { code: 'download_canceled' });
  assert.equal(fallbacks, 0);
});

test('downloadBlob also waits for its fallback; waitForSave: false only waits for the start', async (t) => {
  const downloads = fakeDownloads();
  const dl = createBlobDownloader({ chrome: { downloads }, BroadcastChannel: null });
  t.after(() => dl.dispose());
  const wait = dl.downloadBlob(new Blob(['a']), 'a.md', async () => downloads.start(6));
  const state = await settled(wait);
  assert.equal(state(), 'waiting');
  downloads.end(6, 'interrupted', 'FILE_NO_SPACE');
  await assert.rejects(wait, { code: 'folder_full' });

  assert.equal(await dl.downloadBlob(new Blob(['a']), 'a.md', async () => downloads.start(7), { waitForSave: false }), 7);
});

test('an open save dialog is announced once; a file saved right away is not', async () => {
  const downloads = fakeDownloads();
  let waiting = 0;
  const onWaiting = () => { waiting += 1; };
  downloads.start(1);
  const quick = waitForDownload(1, { downloads, onWaiting, noticeMs: 10 });
  downloads.end(1, 'complete');
  await quick;
  await tick(20);
  assert.equal(waiting, 0);

  downloads.start(2);
  const open = waitForDownload(2, { downloads, onWaiting, noticeMs: 10 });
  await tick(30);
  assert.equal(waiting, 1);
  downloads.end(2, 'complete');
  await open;
  for (const lang of ['zh', 'en']) assert.ok(saveText(lang)('saving_progress'));
});

test('no Retry while the save dialog is open: it would save a second copy', () => {
  assert.deepEqual(['download_pending', 'folder_none', 'download_canceled', 'save_failed'].map(canRetry), [false, false, true, true]);
});

test('a saved file is called by the name it really got', async () => {
  const { savedName } = await import(pathToFileURL(path.join(dir, 'blob-download.js')).href);
  const on = (filename) => ({ search: async () => (filename ? [{ filename }] : []) });
  assert.equal(await savedName(1, 'A.md', on('/Users/me/Downloads/A (1).md')), 'A (1).md');
  assert.equal(await savedName(1, 'A.md', on('C:\\Users\\me\\Downloads\\A (1).md')), 'A (1).md');
  assert.equal(await savedName(1, 'A.md', on('/tmp/0b1c-guid')), 'A.md');
  assert.equal(await savedName(1, 'A.md', on('')), 'A.md');
  assert.equal(await savedName(null, 'A.md', on('/x/B.md')), 'A.md');
});
