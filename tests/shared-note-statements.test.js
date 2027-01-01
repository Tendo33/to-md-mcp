import test from 'node:test';
import assert from 'node:assert/strict';
import { backMatter, statementRuns } from '../shared/note-parts.js';

/** "## Title" per depth, as the outline of a paper would be */
const outline = (...lines) => lines.map((line, id) => ({ id, depth: line.match(/^#*/)[0].length, title: line.replace(/^#*\s*/, '') }));
const names = (parts, ids) => [...ids].map((id) => parts[id].title);

test('statements in a row make one group; what the paper attaches keeps its own row', () => {
  const parts = outline('Introduction', 'Conclusions', 'Acknowledgements', 'Funding', 'Data availability', 'References', 'Appendix A');
  assert.deepEqual(statementRuns(parts).map((ids) => names(parts, ids)), [['Acknowledgements', 'Funding', 'Data availability']]);
  assert.deepEqual(names(parts, backMatter(parts)), ['Acknowledgements', 'Funding', 'Data availability', 'References', 'Appendix A']);
});

test('one or two are not worth a group, nor is a note of nothing else', () => {
  assert.deepEqual(statementRuns(outline('Results', 'Funding', 'Data availability', 'References')), []);
  assert.deepEqual(statementRuns(outline('Funding', 'Ethics', 'Data availability')), []);
});

test('"Declarations" takes its parts along', () => {
  const parts = outline('Discussion', 'Declarations', '#Ethics approval', '#Something of this journal', 'References');
  assert.deepEqual(statementRuns(parts).map((ids) => names(parts, ids)), [['Declarations', 'Ethics approval', 'Something of this journal']]);
});

test('a chapter that a PDF puts under a statement stays main text', () => {
  const parts = outline('Methods', 'Ethics', '#Data collection', '#Funding', 'Results');
  assert.deepEqual(names(parts, backMatter(parts)), ['Ethics', 'Funding']);
  const end = outline('Appendix A', '#Proof of Theorem 1', 'Supplementary material', '#Tables');
  assert.equal(backMatter(end).size, 4); // what is under an appendix belongs to it
});

test('words that are also part of a method count only beside another statement', () => {
  const method = outline('Methods', '#Patient and public involvement', '#Consent', 'Results');
  assert.equal(backMatter(method).size, 0);
  const end = outline('Results', 'Patient and public involvement', 'Funding', 'Consent', 'Notes', 'References');
  assert.equal(backMatter(end).size, 5);
  assert.equal(backMatter(outline('Transparency Statement', 'Generative AI statement', "Authors' contributions", 'Disclosures', 'Disclaimer', 'Multimedia Appendix 1', 'Checklist 1')).size, 7);
  assert.equal(backMatter(outline('Transparency in AI', 'Generative AI', 'Checklist design')).size, 0);
});

test('who the authors are, as PDFs of BMJ and BMC name it', () => {
  assert.equal(backMatter(outline('Author affiliations', 'Author details', 'Article information', 'ORCID iDs', 'Collaborators', 'Map disclaimer', 'Correction notice', 'Ethical statement', 'Consent to publish', 'Ethical approval and consent to participate')).size, 10);
  assert.equal(backMatter(outline('Affiliation networks', 'Collaborators in care', 'Author details in citation data')).size, 0);
});
