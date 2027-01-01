import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_SITES, openAiSite, openAiSiteFor } from '../shared/ai-sites.js';
import { filesFor, joinFixes, lacksNothing, remedies } from '../shared/remedy.js';

const A = 'https://pub.test/t1.jpg';
const B = 'https://pub.test/t2.jpg';
const PDF = 'https://pub.test/a.pdf';
const labels = (fix, o) => remedies(fix, { lang: 'zh', text: `![](${A}) ![](${B})`, site: 'Claude', again() {}, open() {}, ...o }).actions.map((x) => x.label);

test('a table that is only a picture: the picture goes along to the AI, but only when the copied text shows it', () => {
  const fix = { what: 'pictures', urls: [A, B, B], only: true };
  assert.deepEqual(labels(fix), ['打开 Claude 和 2 张图片', '只打开 Claude']);
  assert.deepEqual(labels(fix, { text: `![](${A})`, lang: 'en', site: '' }), ['Open the image']);
  assert.equal(lacksNothing(fix, 'a question about the methods'), true);
  assert.equal(lacksNothing(fix, A), false);
  assert.equal(lacksNothing({ what: 'pictures', urls: [], only: true }, ''), false); // nobody knows where they are: they are still missing
  assert.equal(lacksNothing({ again: true }, ''), false);
  assert.equal(lacksNothing(null, ''), false);
  assert.deepEqual(filesFor({ what: 'pdf', urls: ['javascript:alert(1)', 'chrome://settings', '', PDF] }), [PDF]);
});

test('what was not fetched is read again first; signing in comes before that', () => {
  assert.deepEqual(labels({ again: true, what: 'pdf', urls: [PDF] }), ['重新取内容，再复制', '打开 Claude 和 PDF', '只打开 Claude']);
  assert.deepEqual(labels({ again: true, link: { label: '去登录', href: 'https://www.zhihu.com/signin' } }), ['去登录', '重新取内容，再复制', '仍然打开 Claude']);
  assert.deepEqual(labels(undefined), ['仍然打开 Claude']);
  assert.deepEqual(labels({ again: true }, { site: '', again: null }), []);
  const { actions } = remedies({ again: true, link: { label: 'x', href: PDF } }, { lang: 'en', text: '', site: 'Claude', again() {}, open() {} });
  assert.deepEqual(actions.map((x) => Boolean(x.main)), [true, false, false]);
});

test('text that can be asked about as it is: the site alone comes first, the PDF is an extra', () => {
  const fix = { what: 'pdf', urls: [PDF], enough: true };
  assert.deepEqual(labels(fix), ['打开 Claude', '打开 Claude 和 PDF']);
  assert.deepEqual(labels(fix, { site: '', lang: 'en' }), ['Open the PDF']);
  const steps = (x, lang = 'zh') => remedies(x, { lang, text: A, site: 'Claude', open() {} }).steps;
  assert.deepEqual(steps(fix), { why: '要问公式、图表，选带 PDF 的那个。打开后：', list: ['粘贴文字', '下载 PDF', '拖进聊天框'] });
  assert.deepEqual(steps({ what: 'pictures', urls: [A] }).list, ['粘贴文字', '逐张复制图片', '逐张粘贴']); // the text first, then the files
  for (const what of ['pictures', 'pdf', 'fulltext']) for (const enough of [true, false]) assert.match(JSON.stringify(steps({ what, urls: [A], enough }, 'en')), /"why":"[^"]+:","list":\["Paste"/);
  assert.match(remedies({ what: 'pdf', urls: [A] }, { lang: 'zh', text: '', site: 'Claude', open() {} }).steps.why, /^点按钮会复制问题/); // nothing to paste before that
  assert.equal(remedies({ what: 'pdf', urls: [A] }, { lang: 'zh', text: '', site: 'Claude', open() {} }).steps.list[0], '粘贴问题');
  for (const none of [undefined, null, { again: true }, { what: 'pdf', urls: [] }]) assert.equal(steps(none), null); // nothing to take along
  const alone = (o) => remedies(fix, { lang: 'zh', text: A, open() {}, ...o });
  assert.deepEqual(alone().steps, { why: '要问公式、图表，就带上 PDF。问 AI 时：', list: ['粘贴文字', '下载 PDF', '拖进聊天框'] }); // no site opens: the reader goes there
  assert.equal(alone({ uncopied: true }).steps.list[0], '复制正文，粘贴');
  assert.equal(alone({ uncopied: true, site: 'Claude' }).actions.at(-1).label, '复制并打开 Claude 和 PDF');
  assert.equal(joinFixes([fix, fix]).enough, true);
  assert.equal(joinFixes([fix, { what: 'pdf', urls: [PDF] }]).enough, undefined);
});

test('several notes: one PDF each; pictures and PDFs are not mixed', () => {
  assert.deepEqual(joinFixes([null, { what: 'pictures', urls: [A] }, { again: true, what: 'pdf', urls: [PDF] }]), { again: true, what: 'pdf', urls: [PDF] });
  assert.deepEqual(joinFixes([{ what: 'pictures', urls: [A] }, { what: 'pictures', urls: [B] }]), { again: false, what: 'pictures', urls: [A, B] });
  const free = joinFixes([{ what: 'pdf', urls: [PDF] }, { what: 'fulltext', urls: ['https://repo.test/1'] }]); // one paper came with only its abstract
  assert.deepEqual(free, { again: false, what: 'fulltext', urls: [PDF, 'https://repo.test/1'] });
  assert.deepEqual(labels(free), ['打开 Claude 和 2 篇免费全文', '只打开 Claude']);
  assert.deepEqual(labels({ what: 'fulltext', urls: [PDF] }, { lang: 'en', site: '' }), ['Open the free full text']);
});

test('among several notes the steps name the one whose PDF is meant, or how many there are', () => {
  const list = (fixes, lang = 'zh') => remedies(joinFixes(fixes), { lang, text: A, site: 'Claude', open() {} }).steps;
  const one = { what: 'pdf', urls: [PDF], of: 'KAN' };
  assert.equal(list([one, { again: true, of: 'Other' }]).of, 'KAN');
  const two = list([one, { what: 'pdf', urls: [B], of: 'Other' }]);
  assert.equal(two.list[1], '下载 2 份 PDF');
  assert.equal(two.of, undefined);
  assert.equal(list([one, { what: 'fulltext', urls: [B], of: 'Other' }]).list[1], '把 2 篇都存成 PDF');
});

test('the files open behind the AI site and before it, in order; a page can only name web pages', async () => {
  const opened = [];
  globalThis.chrome = { tabs: { create: async (tab) => { opened.push([tab.url, tab.active !== false, tab.index]); } } };
  try {
    await openAiSite(AI_SITES.claude, { id: 7, index: 2 }, [A, B]);
    assert.deepEqual(opened, [[B, false, 3], [A, false, 3], [AI_SITES.claude.url, true, 3]]);
    opened.length = 0;
    assert.deepEqual(await openAiSiteFor('none', { id: 7, index: 2 }, [A, 'file:///etc/passwd', { url: B }]), { ok: true });
    assert.deepEqual(opened, [[A, true, 3]]);
    assert.deepEqual(await openAiSiteFor('none', { id: 7, index: 2 }, ['chrome://settings']), { ok: false });
    assert.deepEqual(await openAiSiteFor('none', { id: 7, index: 2 }, 'https://pub.test'), { ok: false });
  } finally { delete globalThis.chrome; }
});
