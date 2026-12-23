import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  extensionPagePrefixes,
  isExtensionPageSender,
  isExtensionPageUrl,
  isTrustedHostSender,
} from '../shared/sender-guards.js';
import { copyText, copyTextLater, writeClipboard } from '../shared/clipboard.js';
import { initSegmentedIndicators } from '../shared/settings-page.js';

const SHARED = fileURLToPath(new URL('../shared/', import.meta.url));

async function stageShared(t, files) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'to-md-shared-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  await fs.writeFile(path.join(dir, 'mcp-identity.js'), `export const MCP_IDENTITY = Object.freeze({
    slug: 'test', defaultPort: 19816, envPrefix: 'TEST_MD', capabilities: ['export_paper'], defaultFilename: 'doc.md', offscreenPath: 'offscreen.html' });`);
  for (const f of files) await fs.copyFile(path.join(SHARED, f), path.join(dir, f));
  return (file) => import(pathToFileURL(path.join(dir, file)).href);
}

function createFakeClipboardDoc(succeed = true) {
  const state = { copied: '' };
  const fakeArea = {
    value: '',
    style: {},
    setAttribute() {},
    focus() {},
    setSelectionRange() {},
    remove() {},
  };
  const doc = {
    body: { appendChild(node) { state.copied = node.value; } },
    createElement() { return fakeArea; },
    execCommand(cmd) { return succeed && cmd === 'copy'; },
  };
  return { doc, state };
}

test('sender-guards validates Chrome/Firefox prefixes, rejects falsy runtimeId and foreign chrome-extension baseUrl', () => {
  const id = 'ext-test@tendo33';
  const ffBase = 'moz-extension://0f0f0f0f-ff02-4a00-8000-000000000002/';
  assert.deepEqual(extensionPagePrefixes('', ffBase), []);
  assert.deepEqual(extensionPagePrefixes(undefined, ffBase), []);
  assert.equal(isExtensionPageUrl(`${ffBase}options.html`, '', ffBase), false);
  assert.equal(isExtensionPageUrl('chrome-extension://undefined/options.html', undefined, ffBase), false);

  assert.deepEqual(extensionPagePrefixes(id, ffBase), [`chrome-extension://${id}/`, ffBase]);
  assert.deepEqual(extensionPagePrefixes(id, 'chrome-extension://another-ext-id/'), [`chrome-extension://${id}/`]);
  assert.deepEqual(extensionPagePrefixes(id, 'https://evil.example/'), [`chrome-extension://${id}/`]);

  assert.equal(isExtensionPageSender({ id, url: `${ffBase}options.html`, tab: { id: 2 } }, id, ffBase), true);
  assert.equal(isExtensionPageSender({ id, url: `${ffBase}options.html`, tab: { id: 2 } }, id, ffBase, { allowTab: false }), false);
  assert.equal(isExtensionPageSender({ id: 'other', url: `${ffBase}options.html` }, id, ffBase), false);
  assert.equal(isExtensionPageSender({ id, url: 'https://arxiv.org/abs/2305.18290', tab: { id: 1 } }, id, ffBase), false);

  const allowArxiv = (host) => host === 'arxiv.org';
  assert.equal(isTrustedHostSender({ id, url: 'https://arxiv.org/abs/2305.18290', tab: { id: 1 } }, id, allowArxiv, ffBase), true);
  assert.equal(isTrustedHostSender({ id, url: 'http://arxiv.org/abs/2305.18290', tab: { id: 1 } }, id, allowArxiv, ffBase), false);
  assert.equal(isTrustedHostSender({ id, url: 'https://evil.example/', tab: { id: 1, url: 'https://arxiv.org/abs/1' } }, id, allowArxiv, ffBase), false);
  assert.equal(isTrustedHostSender({ id, url: `${ffBase}popup.html` }, id, allowArxiv, ffBase), true);
});

test('clipboard falls back to execCommand when async Clipboard API rejects and throws when both fail', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const { doc: okDoc, state } = createFakeClipboardDoc(true);
  const { doc: failDoc } = createFakeClipboardDoc(false);
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => { throw new Error('denied'); } } },
  });
  try {
    assert.equal(await writeClipboard('hello md', okDoc), true);
    assert.equal(state.copied, 'hello md');
    await copyText('second md', okDoc);
    assert.equal(state.copied, 'second md');
    assert.equal(await writeClipboard('fail', failDoc), false);
    await assert.rejects(() => copyText('fail', failDoc), /copy failed/);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }
});

test('copyTextLater falls back on ClipboardItem throw/reject and propagates produceText errors once', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prevItem = Object.getOwnPropertyDescriptor(globalThis, 'ClipboardItem');
  const { doc: okDoc, state } = createFakeClipboardDoc(true);

  try {
    // 1. Synchronous ClipboardItem constructor throw falls back to copyText without sync throw
    let calls = 0;
    Object.defineProperty(globalThis, 'ClipboardItem', {
      configurable: true,
      value: class BrokenClipboardItem {
        constructor() { throw new TypeError('Promise blob unsupported'); }
      },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          write: async () => { throw new Error('should not be reached'); },
          writeText: async () => { throw new Error('denied'); },
        },
      },
    });
    await copyTextLater(async () => { calls += 1; return 'sync-throw-fallback'; }, okDoc);
    assert.equal(calls, 1);
    assert.equal(state.copied, 'sync-throw-fallback');

    // 2. navigator.clipboard.write rejection falls back to copyText
    calls = 0;
    Object.defineProperty(globalThis, 'ClipboardItem', {
      configurable: true,
      value: class FakeClipboardItem {
        constructor(map) { this.map = map; }
      },
    });
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          write: async () => { throw new Error('NotAllowedError'); },
          writeText: async () => { throw new Error('denied'); },
        },
      },
    });
    await copyTextLater(async () => { calls += 1; return 'async-reject-fallback'; }, okDoc);
    assert.equal(calls, 1);
    assert.equal(state.copied, 'async-reject-fallback');

    // 3. produceText rejection propagates original error instead of opaque clipboard error
    calls = 0;
    class CustomExportError extends Error {}
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        clipboard: {
          write: async () => { throw new Error('opaque DOMException'); },
        },
      },
    });
    await assert.rejects(
      () => copyTextLater(async () => { calls += 1; throw new CustomExportError('page-not-ready'); }, okDoc),
      (err) => err instanceof CustomExportError && err.message === 'page-not-ready',
    );
    assert.equal(calls, 1);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
    if (prevItem) Object.defineProperty(globalThis, 'ClipboardItem', prevItem);
    else delete globalThis.ClipboardItem;
  }
});

test('createMcpSettingsController supports Promise-only storage, awaits copyConfig regen, and disposes timers', async (t) => {
  const loadMod = await stageShared(t, ['mcp-panel.js', 'mcp-protocol.js', 'clipboard.js']);
  const { createMcpSettingsController } = await loadMod('mcp-panel.js');

  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let clipboardText = '';
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async (text) => { clipboardText = text; } } },
  });

  const makeEl = (extra = {}) => {
    const listeners = new Map();
    const classes = new Set();
    return {
      value: '',
      checked: false,
      textContent: '',
      dataset: {},
      classList: {
        toggle: (cls, force) => {
          if (force === undefined) {
            if (classes.has(cls)) classes.delete(cls);
            else classes.add(cls);
          } else if (force) classes.add(cls);
          else classes.delete(cls);
        },
        contains: (cls) => classes.has(cls),
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async trigger(type) {
        for (const fn of listeners.get(type) || []) await fn();
      },
      listenerCount(type) { return (listeners.get(type) || []).length; },
      ...extra,
    };
  };

  const elements = {
    mcpEnabled: makeEl(),
    mcpPort: makeEl({ value: '19816' }),
    mcpToken: makeEl({ value: '' }),
    mcpVaultSubdir: makeEl({ value: '' }),
    'mcp-config-json': makeEl(),
    'mcp-copy-config': makeEl(),
    'panel-advanced': makeEl(),
  };
  const doc = {
    hidden: false,
    getElementById: (id) => elements[id] || null,
  };

  const store = { mcpEnabled: true, mcpPort: 19816, mcpToken: '', mcpVaultSubdir: '' };
  let failWrites = false;
  // Firefox-style strict 1-arg Promise storage
  const storage = {
    get(defaults) {
      if (arguments.length > 1) throw new TypeError('Too many arguments');
      return Promise.resolve({ ...defaults, ...store });
    },
    set(values) {
      if (arguments.length > 1) throw new TypeError('Too many arguments');
      if (failWrites) return Promise.reject(new Error('quota'));
      Object.assign(store, values);
      return Promise.resolve();
    },
  };

  let savedCount = 0;
  let saveFailedCount = 0;
  let copiedCount = 0;
  const controller = createMcpSettingsController({
    doc,
    storage: () => storage,
    lang: () => 'en',
    send: async () => ({ status: { state: 'disabled' } }),
    onSaved: () => { savedCount += 1; },
    onSaveFailed: () => { saveFailedCount += 1; },
    onCopied: () => { copiedCount += 1; },
  });

  try {
    controller.bind();
    controller.bind(); // idempotent
    assert.equal(elements['mcp-copy-config'].listenerCount('click'), 1);

    await controller.load();
    assert.equal(elements.mcpEnabled.checked, true);

    // If storage write fails on copyConfig auto-regen, do not copy unpersisted token
    failWrites = true;
    await elements['mcp-copy-config'].trigger('click');
    assert.equal(saveFailedCount, 1);
    assert.equal(copiedCount, 0);
    assert.equal(clipboardText, '');

    // When storage write succeeds, copyConfig saves silently (no onSaved toast clobber) and copies
    failWrites = false;
    elements.mcpToken.value = '';
    await elements['mcp-copy-config'].trigger('click');
    assert.equal(savedCount, 0);
    assert.equal(copiedCount, 1);
    assert.ok(store.mcpToken.length >= 16);
    assert.ok(clipboardText.includes(store.mcpToken));
  } finally {
    controller.dispose();
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }
});

test('blob-download rethrows real offscreen error without fallback, cleans up on dispose, and supports callback downloadViaApi', async (t) => {
  const loadMod = await stageShared(t, ['blob-download.js']);
  const { createBlobDownloader, downloadViaApi, getSharedBlobDownloader } = await loadMod('blob-download.js');

  // 1. downloadViaApi supports both Promise and 2-arg callback style
  class FakeFileReader {
    readAsDataURL() {
      this.result = 'data:text/markdown;base64,aGVsbG8=';
      queueMicrotask(() => this.onload?.());
    }
  }
  const idPromise = await downloadViaApi(new Blob(['hello']), 'a.md', {
    FileReader: FakeFileReader,
    downloads: { download: async (opts) => (opts.filename === 'a.md' ? 11 : 0) },
  });
  assert.equal(idPromise, 11);

  const idCb = await downloadViaApi(new Blob(['hello']), 'b.md', {
    FileReader: FakeFileReader,
    downloads: { download(opts, cb) { cb(opts.filename === 'b.md' ? 22 : 0); } },
  });
  assert.equal(idCb, 22);

  // 2. createBlobDownloader: rethrows offscreen error when no fallback; dispose removes listeners and rejects pending
  const createdListeners = new Set();
  const changedListeners = new Set();
  const channels = [];
  class FakeChannel {
    constructor(name) { this.name = name; this.closed = false; channels.push(this); }
    postMessage() {}
    close() { this.closed = true; }
  }
  const fakeChrome = {
    runtime: { id: 'abc', getURL: (p) => `chrome-extension://abc/${p}` },
    offscreen: {
      createDocument: async () => { throw new Error('boom-create'); },
      closeDocument: async () => {},
    },
    downloads: {
      onCreated: {
        addListener: (fn) => createdListeners.add(fn),
        removeListener: (fn) => createdListeners.delete(fn),
      },
      onChanged: {
        addListener: (fn) => changedListeners.add(fn),
        removeListener: (fn) => changedListeners.delete(fn),
      },
    },
  };

  const dl = createBlobDownloader({ chrome: fakeChrome, BroadcastChannel: FakeChannel, readyTimeoutMs: 50, createdTimeoutMs: 50 });
  await assert.rejects(() => dl.downloadBlob(new Blob(['x']), 'x.md'), /boom-create/);
  assert.equal(createdListeners.size, 1);
  assert.equal(changedListeners.size, 1);
  dl.dispose();
  assert.equal(createdListeners.size, 0);
  assert.equal(changedListeners.size, 0);
  assert.equal(channels[0].closed, true);

  // 3. getSharedBlobDownloader resets singleton on dispose
  const s1 = getSharedBlobDownloader();
  const s2 = getSharedBlobDownloader({ warn() {} });
  assert.equal(s1, s2);
  s1.dispose();
  const s3 = getSharedBlobDownloader();
  assert.notEqual(s3, s1);
  s3.dispose();
});

test('initSegmentedIndicators aligns styles, is idempotent per doc, and disposes cleanly', () => {
  const prevRO = globalThis.ResizeObserver;
  let roCount = 0;
  let disconnected = 0;
  globalThis.ResizeObserver = class FakeResizeObserver {
    constructor(cb) { this.cb = cb; roCount += 1; }
    observe() {}
    disconnect() { disconnected += 1; }
  };

  const styles = new Map();
  const classes = new Set();
  const label = { offsetLeft: 12, offsetWidth: 84 };
  let removedChange = 0;
  let removedResize = 0;
  const group = {
    style: { setProperty: (k, v) => styles.set(k, v) },
    classList: { add: (c) => classes.add(c) },
    querySelector: () => ({ closest: () => label }),
    addEventListener() {},
    removeEventListener() { removedChange += 1; },
  };
  const doc = {
    defaultView: {
      addEventListener() {},
      removeEventListener() { removedResize += 1; },
    },
    querySelectorAll: () => [group],
  };

  try {
    const sync1 = initSegmentedIndicators(doc);
    const sync2 = initSegmentedIndicators(doc);
    assert.equal(sync1, sync2);
    assert.equal(roCount, 1);
    assert.equal(styles.get('--seg-x'), '12px');
    assert.equal(styles.get('--seg-w'), '84px');
    assert.equal(classes.has('has-indicator'), true);

    sync1.dispose();
    assert.equal(disconnected, 1);
    assert.equal(removedChange, 1);
    assert.equal(removedResize, 1);
  } finally {
    globalThis.ResizeObserver = prevRO;
  }
});
