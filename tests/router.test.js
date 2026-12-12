import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyTarget, extractArxivId } from '../src/router.js';

test('classifies Zhihu URLs across pages', () => {
  for (const url of [
    'https://zhuanlan.zhihu.com/p/123456789',
    'https://www.zhihu.com/question/42/answer/99',
    'https://www.zhihu.com/collection/777',
    'https://www.zhihu.com/pin/888',
  ]) {
    const res = classifyTarget(url);
    assert.equal(res.source, 'zhihu');
    assert.equal(res.kind, 'zhihu_url');
  }
});

test('classifies arXiv URLs and bare IDs (modern, legacy, prefixed)', () => {
  assert.deepEqual(
    classifyTarget('1706.03762'),
    { source: 'arxiv', kind: 'arxiv_id', normalized: 'https://arxiv.org/abs/1706.03762', id: '1706.03762', raw: '1706.03762' },
  );
  assert.equal(classifyTarget('arXiv:2301.07041v2').id, '2301.07041v2');
  assert.equal(classifyTarget('arXiv: 2301.07041v2').id, '2301.07041v2');
  assert.equal(classifyTarget('2301.07041.pdf').id, '2301.07041');
  assert.equal(classifyTarget('hep-th/9901001').source, 'arxiv');
  assert.equal(classifyTarget('https://arxiv.org/pdf/2301.07041.pdf').id, '2301.07041');
  assert.equal(classifyTarget('https://ar5iv.labs.arxiv.org/html/1706.03762').source, 'arxiv');
  assert.equal(extractArxivId('https://arxiv.org/html/2401.12345v1'), '2401.12345v1');
});

test('classifies journal DOIs, PMCIDs, PMIDs, and publisher URLs', () => {
  const pmc = classifyTarget('PMC1234567');
  assert.equal(pmc.source, 'journal');
  assert.equal(pmc.kind, 'pmcid');
  assert.equal(pmc.id, 'PMC1234567');
  assert.equal(classifyTarget('PMCID: 7654321').id, 'PMC7654321');
  assert.equal(classifyTarget('PMCID:PMC7654321').id, 'PMC7654321');
  assert.equal(classifyTarget('https://doi.org/10.1038/s41586-023-06647-8)').id, '10.1038/s41586-023-06647-8');
  assert.equal(classifyTarget('10.1000/x(1)').id, '10.1000/x(1)');
  assert.equal(classifyTarget('doi:10.1000/x(1)).').id, '10.1000/x(1)');

  const pmid = classifyTarget('PMID:38123456');
  assert.equal(pmid.source, 'journal');
  assert.equal(pmid.kind, 'pmid');
  assert.equal(pmid.id, '38123456');

  const doi = classifyTarget('10.1038/s41586-023-06647-8');
  assert.equal(doi.source, 'journal');
  assert.equal(doi.kind, 'doi');
  assert.equal(doi.normalized, 'https://doi.org/10.1038/s41586-023-06647-8');

  assert.equal(classifyTarget('https://www.nature.com/articles/s41586-023-06647-8').source, 'journal');
  assert.equal(classifyTarget('https://pmc.ncbi.nlm.nih.gov/articles/PMC9999999/').id, 'PMC9999999');
  const biorxiv = classifyTarget('https://www.biorxiv.org/content/10.1101/2024.01.01.573800v1');
  assert.equal(biorxiv.source, 'journal');
  assert.equal(biorxiv.kind, 'preprint_url');
  assert.equal(biorxiv.id, '10.1101/2024.01.01.573800');
  assert.equal(biorxiv.extensionSupported, false);
});

test('handles unknown URLs, explicit hints, and unsupported protocols', () => {
  assert.equal(classifyTarget('https://example.com/post').source, null);
  assert.equal(classifyTarget('https://example.com/post', { hint: 'journal' }).source, 'journal');
  assert.equal(classifyTarget('javascript:alert(1)').source, null);
  assert.equal(classifyTarget('').source, null);
});
