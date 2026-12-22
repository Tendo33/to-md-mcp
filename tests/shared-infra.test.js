import test from 'node:test';
import assert from 'node:assert/strict';
import { extensionPagePrefixes, isExtensionPageSender, isTrustedHostSender } from '../shared/sender-guards.js';
import { copyText, writeClipboard } from '../shared/clipboard.js';

test('sender-guards validates Chrome and Firefox extension prefixes and host allowlists', () => {
  const id = 'ext-test@tendo33';
  const ffBase = 'moz-extension://0f0f0f0f-ff02-4a00-8000-000000000002/';
  assert.deepEqual(extensionPagePrefixes(id, ffBase), [`chrome-extension://${id}/`, ffBase]);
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

test('clipboard falls back to execCommand when async Clipboard API rejects', async () => {
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  let copied = '';
  const fakeArea = {
    value: '',
    style: {},
    setAttribute() {},
    focus() {},
    setSelectionRange() {},
    remove() {},
  };
  const fakeDoc = {
    body: { appendChild(node) { copied = node.value; } },
    createElement() { return fakeArea; },
    execCommand(cmd) { return cmd === 'copy'; },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async () => { throw new Error('denied'); } } },
  });
  try {
    assert.equal(await writeClipboard('hello md', fakeDoc), true);
    assert.equal(copied, 'hello md');
    await copyText('second md', fakeDoc);
    assert.equal(copied, 'second md');
    assert.equal(await writeClipboard('fail', { body: { appendChild() {} }, createElement: () => fakeArea, execCommand: () => false }), false);
  } finally {
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }
});
