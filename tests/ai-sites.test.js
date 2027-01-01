import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_SITES, openAiSiteFor } from '../shared/ai-sites.js';

test('a page can only name a site from the list; it opens empty, next to the page', async () => {
  const opened = [];
  globalThis.chrome = { tabs: { create: async (tab) => { opened.push(tab); } } };
  try {
    assert.deepEqual(await openAiSiteFor('claude', { id: 7, index: 2 }), { ok: true });
    assert.deepEqual(opened, [{ url: AI_SITES.claude.url, index: 3, openerTabId: 7 }]);
    for (const id of ['none', 'https://evil.test/', '__proto__', 'constructor', undefined, { url: 'https://evil.test/' }]) assert.deepEqual(await openAiSiteFor(id), { ok: false });
    assert.equal(opened.length, 1);
    chrome.tabs.create = async () => { throw new Error('no window'); };
    assert.deepEqual(await openAiSiteFor('kimi'), { ok: false });
  } finally { delete globalThis.chrome; }
});
