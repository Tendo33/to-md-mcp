# Paper fixtures

Real papers under CC BY 4.0, used by `tests/offline-markdown.test.js` here and by `gateway-parity.test.js` in arxiv-md and journal-md.

- `*.html`: cropped arXiv HTML, copied from arxiv-md `tests/fixtures/papers` (source and license in each file's first comment).
- `*.xml.gz`: Europe PMC full-text JATS.
  - PMC4302049: Love, Huber, Anders. Moderated estimation of fold change and dispersion for RNA-seq data with DESeq2. Genome Biology 2014.
  - PMC7095418: Zhou et al. A pneumonia outbreak associated with a new coronavirus of probable bat origin. Nature 2020.
  - PMC8371605: Jumper et al. Highly accurate protein structure prediction with AlphaFold. Nature 2021.
- `*.md`: the expected export. After an intended change, run `UPDATE_PAPERS=1 npm test` and read the diff.
