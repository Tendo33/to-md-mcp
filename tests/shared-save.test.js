import { STOP_READING, askToRead, canceledError, orStopped, reading, stopReading } from '../shared/cancel.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { folderStatus, forgetFolder, readSaved, saveToFolder, setFolder } from '../shared/folder-store.js';
import { buildObsidianNewUri, normalizeObsidianFolder, obsidianNoteName } from '../shared/obsidian-uri.js';
import { JOBS_KEY, createJobRunner, readJob, watchJob } from '../shared/export-jobs.js';
import { saveTarget, wantsImages } from '../shared/save-panel.js';
import { unzip } from '../shared/unzip.js';

const named = (name) => Object.assign(new Error(name), { name });

class FakeDir {
  constructor(name) { this.name = name; this.entries = new Map(); this.permission = 'granted'; }
  async queryPermission() { return this.permission; }
  async #open(name, create, make) {
    if (this.gone) throw named('NotFoundError');
    if (!this.entries.has(name)) {
      if (!create) throw named('NotFoundError');
      this.entries.set(name, make());
    }
    return this.entries.get(name);
  }
  getDirectoryHandle(name, { create } = {}) { return this.#open(name, create, () => new FakeDir(name)); }
  getFileHandle(name, { create } = {}) {
    const dir = this;
    return this.#open(name, create, () => {
      const file = { data: null };
      file.getFile = async () => file.data;
      file.createWritable = async () => ({
        async write(data) { if (dir.failOn === name) throw named('QuotaExceededError'); file.data = data; },
        async close() {},
      });
      return file;
    });
  }
  async removeEntry(name) { this.entries.delete(name); }
  tree(prefix = '') {
    return [...this.entries].flatMap(([name, e]) => (e instanceof FakeDir ? e.tree(`${prefix}${name}/`) : [`${prefix}${name}`]));
  }
}

const idb = new Map();
globalThis.indexedDB = {
  open() {
    const later = (target, event) => queueMicrotask(() => target[event]?.());
    const open = {
      result: {
        close() {},
        transaction() {
          const tx = {
            objectStore: () => ({
              put: (value, key) => { idb.set(key, value); return {}; },
              delete: (key) => { idb.delete(key); return {}; },
              get: (key) => ({ result: idb.get(key) }),
            }),
          };
          later(tx, 'oncomplete');
          return tx;
        },
      },
    };
    later(open, 'onsuccess');
    return open;
  },
};

const note = { filename: 'A: B.md', content: '# A\n![x](images/01-f.png)\n<img src="images/01-f.png">', images: [{ filename: '01-f.png', data: new Uint8Array([1]) }] };

test('a second copy never overwrites the first, and each note keeps its own images', async () => {
  const dir = new FakeDir('Notes');
  await setFolder(dir);
  const [first, second] = await Promise.all([saveToFolder([note]), saveToFolder([note])]);
  assert.deepEqual(first.paths, ['A B.md']);
  assert.deepEqual(second.paths, ['A B (2).md']);
  assert.deepEqual(dir.tree().sort(), ['A B (2).md', 'A B.md', 'images/A-B-2/01-f.png', 'images/A-B/01-f.png']);
  assert.equal(dir.entries.get('A B (2).md').data, '# A\n![x](images/A-B-2/01-f.png)\n<img src="images/A-B-2/01-f.png">');
});

test('a failed write leaves nothing behind and says why', async () => {
  const dir = new FakeDir('Notes');
  await setFolder(dir);
  dir.failOn = 'A B.md';
  await assert.rejects(saveToFolder([note]), { code: 'folder_full', details: { folder: 'Notes' } });
  assert.deepEqual(dir.tree(), []);
});

test('lost access, a deleted folder and no folder are told apart', async () => {
  const dir = new FakeDir('Notes');
  await setFolder(dir);
  dir.permission = 'prompt';
  assert.deepEqual(await folderStatus(), { state: 'locked', name: 'Notes' });
  assert.deepEqual(await saveTarget({ obsidianVault: 'V' }), { kind: 'folder', name: 'Notes', locked: true });
  await assert.rejects(saveToFolder([note]), { code: 'folder_locked' });
  dir.permission = 'granted';
  dir.gone = true;
  await assert.rejects(saveToFolder([note]), { code: 'folder_missing' });
  await forgetFolder();
  await assert.rejects(saveToFolder([note]), { code: 'folder_none' });
  assert.deepEqual(await saveTarget({ mcpStatus: { state: 'connected', vaultEnabled: true, vaultDirName: 'M' }, obsidianVault: 'V' }), { kind: 'mcp', name: 'M' });
  assert.deepEqual(await saveTarget({ mcpStatus: { state: 'error' }, obsidianVault: 'V' }), { kind: 'obsidian', name: 'V' });
});

test('images come along when saving to disk unless the user said otherwise', () => {
  assert.equal(wantsImages(undefined, { kind: 'folder' }), true);
  assert.equal(wantsImages(undefined, { kind: '' }), false);
  assert.equal(wantsImages(false, { kind: 'folder' }), false);
});

function fakeStorage() {
  const data = {};
  const listeners = new Set();
  return {
    local: {
      get: async (key) => structuredClone({ [key]: data[key] }),
      set: async (patch) => {
        Object.assign(data, structuredClone(patch));
        for (const fn of listeners) fn(Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, { newValue: v }])), 'local');
      },
    },
    onChanged: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
  };
}

test('an export can be watched from any popup, and a second start joins the first', async () => {
  const storage = fakeStorage();
  const jobs = createJobRunner({ area: storage.local });
  const seen = [];
  watchJob('https://x/1#top', (job) => seen.push([job.state, job.progress?.done]), storage);
  let runs = 0;
  const work = async (progress) => { runs += 1; await progress({ progress: { done: 1 } }); return { path: 'a.md' }; };
  const [a, b] = await Promise.all([jobs.run('https://x/1', { action: 'save' }, work), jobs.run('https://x/1#other', {}, work)]);
  assert.equal(runs, 1);
  assert.equal(a, b);
  assert.deepEqual(a.result, { path: 'a.md' });
  assert.deepEqual(seen, [['running', undefined], ['running', 1], ['done', 1]]);
});

test('a failure keeps its code; a job whose background died reads as interrupted', async () => {
  const storage = fakeStorage();
  const jobs = createJobRunner({ area: storage.local });
  const failed = await jobs.run('https://x/2', {}, async () => { throw Object.assign(new Error('no'), { code: 'folder_locked', details: { folder: 'N' } }); });
  assert.deepEqual(failed.error, { code: 'folder_locked', message: 'no', folder: 'N' });
  await storage.local.set({ [JOBS_KEY]: { 'https://x/3': { state: 'running', updatedAt: Date.now() - 120000 } } });
  assert.equal((await readJob('https://x/3', storage.local)).error.code, 'interrupted');
});

test('a cancelled export ends at once, never writes, and leaves the page free for the next one', async () => {
  const storage = fakeStorage();
  const jobs = createJobRunner({ area: storage.local });
  const written = [];
  let go;
  const slow = new Promise((resolve) => { go = resolve; });
  const work = (name) => async (progress, { signal, commit }) => {
    await slow;
    await progress({ progress: { from: name } });
    assert.equal(signal.aborted, name === 'first');
    commit();
    written.push(name);
    return { name };
  };
  const first = jobs.run('https://x/5', { title: 'T' }, work('first'), 7);
  assert.equal(jobs.cancel({ tab: 8 }), false);
  assert.equal(jobs.cancel({ url: 'https://x/other' }), false);
  assert.equal(jobs.cancel({ tab: 7 }), true);
  const ended = await first;
  assert.deepEqual([ended.state, ended.error.code], ['failed', 'canceled']);
  const second = jobs.run('https://x/5#later', {}, work('second'), 7);
  go();
  assert.equal((await second).state, 'done');
  assert.deepEqual(written, ['second']);
  assert.deepEqual((await readJob('https://x/5', storage.local)).progress, { from: 'second' });
});

test('once it is being written it cannot be cancelled, and says so', async () => {
  const storage = fakeStorage();
  const jobs = createJobRunner({ area: storage.local });
  let during;
  const job = await jobs.run('https://x/6', {}, async (progress, { commit }) => {
    commit();
    await progress({});
    during = [jobs.cancel({ url: 'https://x/6' }), (await readJob('https://x/6', storage.local)).final];
    return {};
  });
  assert.deepEqual([during, job.state], [[false, true], 'done']);
});

test('whoever reads a page can stop the reading, by name and without touching another', async () => {
  const stopped = [];
  const page = (message) => (message.type === STOP_READING ? stopReading(message.read)
    : reading(message.read, (signal) => orStopped(new Promise(() => {}), signal).catch((error) => { stopped.push(message.who); throw error; })));
  const [a, b] = [new AbortController(), new AbortController()];
  const reads = ['a', 'b'].map((who, i) => askToRead(async (message) => page(message), { who }, [a, b][i].signal).catch((error) => error.code));
  a.abort(canceledError());
  assert.equal(await reads[0], 'canceled');
  await new Promise((resolve) => { setTimeout(resolve, 5); });
  assert.deepEqual(stopped, ['a']);
  b.abort(canceledError());
  assert.equal(await reads[1], 'canceled');
});

test('unzip reads deflated and stored entries', async () => {
  const entries = [['p/full.md', Buffer.from('# 标题'), 8], ['p/images/a.png', Buffer.from([1, 2, 3]), 0], ['p/skip.json', Buffer.from('{}'), 0]];
  const locals = []; const central = []; let offset = 0;
  for (const [name, raw, method] of entries) {
    const data = method ? zlib.deflateRawSync(raw) : raw;
    const file = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt16LE(file.length, 26); local.writeUInt16LE(4, 28);
    const head = Buffer.alloc(46); head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(method, 10); head.writeUInt32LE(data.length, 20); head.writeUInt16LE(file.length, 28); head.writeUInt32LE(offset, 42);
    locals.push(local, file, Buffer.alloc(4), data); central.push(head, file);
    offset += 34 + file.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(offset, 16);
  const files = await unzip(new Uint8Array(Buffer.concat([...locals, directory, end])), (name) => !name.endsWith('.json'));
  assert.deepEqual([...files.keys()], ['p/full.md', 'p/images/a.png']);
  assert.equal(new TextDecoder().decode(files.get('p/full.md')), '# 标题');
  assert.deepEqual([...files.get('p/images/a.png')], [1, 2, 3]);
  await assert.rejects(unzip(new Uint8Array(40)), /Not a ZIP/);
});

test('obsidian:// link: folder and name are cleaned, no vault means no link', () => {
  assert.equal(buildObsidianNewUri({ vault: '  ', folder: 'Papers', filename: 'a.md' }), null);
  const out = buildObsidianNewUri({ vault: 'My Vault', folder: '/Papers/arXiv/', filename: 'Attention Is All You Need (2017).md' });
  assert.equal(out.path, 'Papers/arXiv/Attention Is All You Need (2017)');
  assert.equal(out.uri, 'obsidian://new?vault=My%20Vault&file=Papers%2FarXiv%2FAttention%20Is%20All%20You%20Need%20(2017)&clipboard');
  assert.equal(normalizeObsidianFolder('../a/./b/../c'), 'a/b/c');
  assert.equal(normalizeObsidianFolder('Papers:2024/.hidden/a*b '), 'Papers 2024/hidden/a b');
  assert.equal(Array.from(obsidianNoteName(`${'论'.repeat(200)}.md`)).length, 60);
  assert.equal(obsidianNoteName('Q: what #is [x]? a/b.md'), 'Q what is x a b');
  assert.equal(obsidianNoteName('', '2401.00001'), '2401.00001');
});

test('a saved note can be read back; a moved one, or another folder, gives nothing', async () => {
  const dir = new FakeDir('Notes');
  await setFolder(dir);
  const { folder, paths } = await saveToFolder([{ filename: 'A.md', content: 'text' }], { subdir: 'Set' });
  assert.equal(await readSaved(`${folder}/${paths[0]}`), 'text');
  assert.equal(await readSaved('Notes/B.md'), null);
  assert.equal(await readSaved('Other/Set/A.md'), null);
  await forgetFolder();
  assert.equal(await readSaved(`${folder}/${paths[0]}`), null);
});
