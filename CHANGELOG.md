# Changelog

All notable changes to `to-md-mcp` are documented in this file.

## [Unreleased]

### Added
- Papers read offline say where the authors work, in a line under the authors (“Affiliations: …”), for arXiv pages and for journal articles.
- `read_section` without a section reads the whole document, from `cursor` on. `get_equation` can be limited to one section.
- The server tells clients how its tools go together (`instructions`).
- `shared/first-asks` (new), `shared/welcome`, `shared/ask-box`, `shared/popup-app`, `shared/page-ask`, `shared/preview-page`: the guide after installing has a step for asking an AI, with the choice of site, ticked off once it is done. The ask box mentions up to five times that one passage can be asked about. Only times are stored, never what was asked.
- `shared/passage-button` (new), `shared/popup-app`, `shared/preview-page`, `shared/page-ask`: the popup asks about what is selected on the page, and the preview page has a button next to selected text that does the same. `shared/formula-lines` keeps the source of formulas it takes apart, so a passage carries it. Messages in the preview's bar no longer cover the panel below.
- `shared/formula-lines`, `shared/wide-tables`: far fewer long formulas have to be slid sideways. Rows aligned at “=” that are wider than the page become lines that wrap, a factor or a sentence inside a formula can go on below, and the number beside a formula is no longer covered. Formulas that fit look as before, and exported notes do not change.
- `shared/front-lines`, `shared/note-addresses`: addresses in the references are quiet now. “https://doi.org/10.1016/…” was underlined in colour in every entry; now it is one small grey line without “https://”, very long ones end in “…”. It still opens with a click, shows in full when you point at it, and is copied whole. Long lists of affiliations or authors at the top are folded behind “Show all 10”, so the abstract is on the first screen. Exported notes do not change.
- `shared/passage` (new), `shared/page-ask`, `shared/ask-box`: select a passage on the page and ask an AI about it alone. The question goes out with the passage, where it is from, the section it stands in, the abstract and the references it cites.
- `shared/pdf-pages` (new), `shared/preview-page`: “(PDF p. 7)” in a note read from a PDF opens the PDF at that page. The note itself is not changed.
- `shared/cites`, `shared/note-render`: “Smith et al., 2020” can be clicked too. In papers whose references have no numbers, the reference is found by its first author and year and opens right there. Exported notes do not change.
- `shared/cites`, `shared/note-render`: click “[12]” in the text to read that reference right there; Esc or a click elsewhere closes it. Works for footnotes, [1–3], raised numbers and (1, 2). Footnotes that are only an address or one word no longer vanish from the preview. Exported notes do not change.
- `shared/note-parts`: knows more statements at the end of a paper (author affiliations and details, correction notices, collaborators).
- `shared/preview-page`, `shared/note-parts`: acknowledgements, funding, ethics and similar statements at the end of a paper share one row in the outline. One click leaves them all out; open the row to choose among them. “Main text only” no longer leaves out chapters such as Conclusions or Data collection that happen to stand under a statement, and recognises more kinds of statements.
- `shared/note-render`, `shared/wide-tables`: references are easier to look up. Numbers stand in a column of their own, entries sit closer together, and the addresses printed in them open with a click. Short numbers in tables (“42 (36.8)”) stay on one line where there is room. Exported notes do not change.
- `shared/note-parts`: “Main text only” also leaves out contributors, consent and ethics statements, peer review notes, trial numbers and AI-use declarations.
- Preview page: one click keeps a single section. Point at a row in the outline and its length turns into “Only”; a second click brings everything back. Works for answers and list items too, and from the keyboard.
- `shared/wide-tables`, preview page: a table wider than the text uses the empty margin beside it, then slightly smaller type. One that still does not fit fades at the side where more columns wait, keeps its first column in view, and slides with the arrow keys. Before, the columns on the right were cut off without a sign.
- `shared/note-render`: “Group / name” in neighbouring header cells is shown as a header of several rows; the note itself is unchanged.
- Offline arXiv conversion puts a title across the whole table above it and leaves out blank rows, as the extension does.
- `shared/preview-page`: tables with merged cells have whole lines: a line runs the full width or is left out, groups in the header are underlined, and one darker line ends the header.
- Offline arXiv conversion keeps underlined and struck-out text, as the extension does.
- Offline arXiv conversion names the group in every column of a table with grouped headers, as the extension does.
- Offline journal conversion from a web page gives every reference that can be opened there an address, as the extension does.
- Offline arXiv conversion keeps bold, italics, code, superscripts, subscripts and outside links in tables with merged cells, as the extension does.
- Offline arXiv conversion leaves out the logos in front of names in tables, as the extension does.
- Offline arXiv conversion turns the citations of supplementary material with its own reference list into footnotes, as the extension does.
- Offline arXiv conversion keeps the links the authors wrote, including the DOI and links of every reference; offline journal conversion no longer breaks publisher addresses that hold a DOI.
- Offline journal conversion keeps tables printed in several blocks, end-of-article footnotes, theorem names, tables inside theorems, book titles in the reference list and the publisher's Highlights, and writes more formulas in a form KaTeX displays, as the extension does.
- Offline journal conversion links figures and supplementary files to the open copies PMC keeps on AWS, as the extension does; they also show on networks that cannot reach ncbi.nlm.nih.gov.
- Offline journal conversion keeps all initials in the reference list (“Jankowsky JL”, not “Jankowsky J”) and names up to 20 authors instead of 6, as the extension does.
- Offline eLife conversion lists the source data files under the figures.
- `shared/note-ask.js`: a question brings what it needs more often: papers of up to about 60,000 characters go along whole, a question of your own also brings data availability, funding and similar notes, the core idea of a paper whose headings are its findings brings those findings, and more Chinese words find their section in an English paper.
- Offline conversion writes `\nicefrac` and the array format `*{20}l` in a form that KaTeX displays, as the extensions do.
- `shared/preview-page.js`: a text without sections says that all of it goes along, instead of promising to tick the sections a question needs.
- Offline arXiv conversion recognises the sections of old plain TeX papers, as the extension does.
- `shared/popup-app.js`: the line about the right-click menu and the shortcut is hidden on a page with nothing to export. `shared/preview-page.js`: after copying and opening the AI site, the button reads “Copy again” and only copies.
- `shared/preview-page.js`: `lengthText()` gives the length of a text in characters or words; the sites pass `words` and `countWords` instead of token counts. Plainer words in the shared popup, preview, welcome page and steps.
- `shared/blob-download.js`: `savedName()` gives the name a download really got. `shared/folder-store.js`: `readSaved()` reads a note back from the picked folder.
- `shared/note-ask.js`: text before the first heading counts as the abstract when a paper has no abstract heading; supplementary and additional information are back matter.
- `shared/preview-page.js` lists the steps from `remedy.js` and opens the files together with the AI site; `joinFixes()` keeps `of`, the one note a PDF belongs to.
- `shared/popup-app.js`: a save result may say `lost` (trying again may bring the rest); the button beside the result then says so.
- After a question about several tabs, the popup says how many of them are incomplete, and the buttons for exporting, copying and picking parts say that they are about this tab only.
- `shared/popup-app.js`: a small action can say beside it what it is for (`when`). It is shown only where there is room left over, so it never pushes anything else out.
- `shared/ai-sites.js`: a file that is the page itself is not opened a second time next to the AI site.
- Plainer words in the shared popup and page card: the images option says it is for exports only, and the card names the question it is preparing.
- `shared/time-left.js` says about how long something will still take, only when steps come at a steady pace; the popup and the page card use it.
- `shared/unasked.js` keeps a question that has not reached an AI yet in `chrome.storage.session`, by every id of the note; `createAskBox().resume()` offers it again in the popup and on the page.
- `shared/remedy.js`: what can be done when part of a note is missing from the text. A page names a `fix` (read again, pictures, a PDF, a page to visit first) and the popup, the page card and the preview draw the buttons; `openAiSite()` can open files beside the AI site.
- `shared/cancel.js`: an export, a copy or a question can be stopped half-way. `createJobRunner()` gains `cancel()`, and its work gets `{ signal, commit }`: `commit()` comes right before anything is written.
- `shared/page-ask.js` asks an AI from the web page, next to the round button; `shared/ai-sites.js` lists the sites and lets the background open one that a page names.
- `shared/ask-many.js` finds the other notes open in the window and reads them, so the popup can ask about several at once.
- `shared/ask-box.js` is the question panel of the popup and the preview page.
- `shared/note-ask.js` picks the sections of a note that a question needs and writes the text to paste into an AI.

### Changed
- `shared/note-ask`, `shared/front-lines`: a question of one's own brings the lines about who wrote the paper; a list of four is no longer folded.
- Preview page in a narrow window: asking about a passage no longer jumps to the top. The question box comes up from the bottom, next to the passage, and a cross or Esc puts it away where you were. Tables that slide sideways say so and how many columns there are, tables with long web addresses fit more often, and the card with a reference has a close button.
- Replies fit into what AI clients accept. In ten long arXiv papers the “compact” structure from `inspect_document` was 28,000 tokens on average, because every equation was listed in it; it is 3,000 now. `read_url`, `convert_offline` and `save_active_tab` return the first 18,000 tokens of a longer document and say how to go on, `read_section` 10,000, long tables come in parts (`row_offset`), and `get_equation` lists 25 at a time. Give `max_tokens` for more. Read on to the end, nothing is missing.
- `inspect_document` no longer returns `equations`, nor `preview` and `index` in the outline, nor `headers` of tables: use `get_equation`, `read_section` and `get_table`. Chapters say what they weigh with their subsections.
- Replies are written without indentation and without second names for the same ID. The quality report names only what is wrong.
- Token estimates count formulas: they were two to four times too low for papers with much mathematics.
- arXiv papers read offline are converted in less than half the time. The output is unchanged.
- `remedies()` returns `steps` (`why` and an ordered `list`) instead of `hint`; `stepList()` in `ui-dom.js` draws them in the popup and on the page card.
- Offline conversion keeps the heading and place of “Code availability”; `shared/note-parts.js` and `shared/note-ask.js` know it as back matter.
- `shared/popup-app.js`: `app.run()` takes `stop: true`, `counted` and `aim`; `askToRead()` can wait for the page's own answer after a cancel.
- `shared/`: a question under way names the site that opens next; the popup turns off what leads elsewhere while it has to stay open.
- `shared/popup-app.js`, `shared/page-ask.js`: asking again with `files` copies the question and opens those files beside the AI site; `app.asking` names the question under way. `askText()` takes `attached`.
- `shared/preview-page.js`: a part that is left out can be opened and read without ticking it; sub-parts of a left-out chapter fold into its line; the summary names both the picked and the whole size. `Preview & pick` is now `View & pick parts / answers / items`, and `Images` is `Save images`.
- `shared/popup-app.js`: a page may bring a `notice`, drawn as a block above the export button before anything is clicked.
- `shared/`: `previewText(lang, kind)` names what there is to pick from (answers, items, parts); notes from other tabs can say what kind of page they are (`what`).
- `shared/`: the popup is rearranged; `createAskBox({ rows: true })` puts one question on a line and shows progress there.
- `shared/note-ask.js`: questions about several papers bring the introduction and the results too, and share the length of one message between the papers.
- `shared/` now holds the whole interface of the three extensions: stylesheets (`ui.css`, `popup.css`, `settings.css`, `preview.css`, `welcome.css`), the popup, settings and preview shells (`popup-app.js`, `settings-app.js`, `preview-page.js`), the page button and card (`page-ui.js`), the toolbar badge (`toolbar.js`) and small DOM helpers (`ui-dom.js`). `ui-v3.css` and `settings-page.js` are gone. Nothing changes for the gateway itself.

### Fixed
- Preview page: a long formula broken into lines no longer looks as if its parts were in the wrong order, and its number no longer covers it. The button to ask about a passage is no longer hidden under the bar at the bottom of a narrow window. Saved notes do not change.
- `search_document` finds “experiments” when asked for “experiment”, and the other way round. Before, a paragraph was missed when its words had another ending.
- Offline conversion: superscripts and subscripts in arXiv papers are kept, editors are no longer listed as journal authors, and MDPI captions keep their panel letters.
- Preview page: formulas in the outline and the page title can be read, “1/√d_k” instead of “1dk”.
- Preview page: when a paper has two groups of statements at its end, each row in the outline says what it begins with. They had the same name.
- `shared/front-lines`, `shared/preview-page`: in Zhihu notes, author, date and source of an answer are one small line, and a single post shows its title and author.
- Preview page: what stands between the title and the abstract is set to be looked up. Authors, affiliations, dates and remarks are smaller than the text, and conference, DOI and subject classes have a line each. Exported notes do not change.
- arXiv papers: the two levels of an ACM subject class are told apart (“Information systems → Question answering”); they ran together.
- arXiv tables: a value that spans several columns is written in each of them, instead of only the first with the rest left blank (“Optimizer: AdamW” for eight datasets). Labels between rows start at the first column, and a header folded over several lines becomes one header row.
- `shared/cites`: numbers in square brackets that are printed inside a figure of a PDF (“KAN [2,10,1]”) are no longer taken for references.
- `shared/formula-spacing` (new), `shared/note-render`: formulas are set the way the paper sets them. The lines of a derivation stand under each other at their “=”; an arrow is as long as what is written on it, and the writing no longer runs into the next one; “−x” is no longer spaced like a subtraction; “log N” is not “logN”; two fractions side by side have two lines; frames, struck-out terms and the lines of an array are drawn. Exported notes do not change.
- `shared/picture-grid`, `shared/note-render`: a table of pictures with a description under each is shown as a grid without lines; two columns on a phone, and a click opens the picture. Offline arXiv conversion keeps the panels of a figure side by side, as the extension does.
- Offline arXiv conversion keeps tables that arXiv builds without real table markup, as the extension does; they became one run-on paragraph.
- Offline arXiv conversion says which figure every picture belongs to (“Figure 3 (a)”), as the extension does.
- `shared/formula-glyphs`, preview page: formulas look as they do in the paper. Script, bold and blackboard letters (𝒞, 𝐏, ℝ) used to come out as plain italics, an arrow or equals sign with a label was missing, and the arrow of a vector stood left of its letter. Hats and bars no longer touch what they stand on. Exported notes do not change.
- Offline arXiv conversion: formulas inside a sentence stay there. A small matrix, or any letter in a framed paragraph, used to be set on a line of its own and cut the sentence into pieces that began with “. Hence” or a comma. A full stop alone is no longer a paragraph, “∎” ends the last sentence of its proof, and the labels of a diagram stay on one line.
- Preview page: the bar draws formulas in the title and no longer shows “[^note-2]” or other source. Offline arXiv conversion writes a formula in the title once, and headings lose a closing full stop or colon (“Abstract.”).
- Offline arXiv conversion: papers whose template arXiv could not convert read properly. Where a figure is missing from the web version, the note says so and links the PDF, instead of showing “[width=]figures/fig1.pdf”. Author names, affiliations and the footnote are on lines of their own (“Zelin Li (1, \*, †)”), and theorems, proofs, assumptions and keywords have their name back.
- arXiv conversion: formulas with package or author-defined commands are drawn.
- `shared/mathml-to-latex`: moved here from journal-md, now also used by arxiv-md (`latexAsShown`).
- arXiv conversion: words after a formula in a list or a footnote stay in it, instead of becoming a code block.
- `shared/note-render`: indented text is never read as code (code in these notes is always fenced). `shared/note-parts`: a footnote with a formula comes along whole.
- Formulas no longer carry drawing code. A symbol or a small picture that the authors had put together from boxes and rules came out as hundreds of characters each; now the symbol itself stays, a Young tableau is a small table, and a picture inside a formula is its label in a frame or a link to the drawing. Settings of LaTeX packages no longer land in the sentences. Five of 209 papers were affected, one shrinks from 508,000 to 78,000 characters.
- The title is always the first line of the note. In some papers the authors, or what an unknown LaTeX command had left behind (“001”, “bibarxiv”, a screenful of settings), stood above it; the leftovers are gone. Without arXiv's own record (offline, MCP), authors are read from the page even when they stand in plain text under the title, and cities, employers and “Code” no longer count as authors.
- Formulas read from a PDF: the number of an equation, “(17)”, stands at its end, no longer between its lines where it read like a factor. On the preview page it stands at the right edge.
- Preview page: a formula longer than its line goes on below instead of being cut off at the right edge, both on a line of its own and inside a sentence; its number stays at the right. What still does not fit slides, and shows that it does.
- `shared/preview-page`: formulas read from the text layer of a PDF (“[Formula, PDF p. 7] Q = (a + b)/c”) are drawn as formulas.
- `shared/preview-page`: an outline too long for one screen starts with the chapters; an arrow shows the subsections of one. A question opens the chapters it picked only part of. Long headings take two lines instead of being cut off. What is picked does not change.
- arXiv notes carry the paper’s own title. Papers that lay out their first page themselves were saved, file name included, as “1 Introduction” or “Abstract”; the title of the abstract page is used, or the large line at the top, and every note starts with it. Headings set in bold or italic are headings again, so sections show up in the outline and can be picked. Without data from arXiv, authors written in one box are told apart.
- `shared/cell-points`: in lists inside a table cell (“•”, “-”, “1.”, “(a)”), wrapped words stand below the first word instead of below the mark. Copied text and the exported note are not changed.
- `shared/inline-math`: formulas right next to a letter or digit (“0.80$\pm0.005$”, “the $i$th”, “1.5e$-3$”) are shown as formulas; prices stay as they are. The exported note is not changed.
- References of arXiv’s web pages keep the year when the page prints it only in the label (“Deser (1970)”); arXiv numbers and DOIs are shown and can be clicked instead of “External Links: 2409.17866, Document”, each paper once; the page’s own “Cited by: §1” is left out.
- `shared/find-ref`: a reference without a link of its own (books, old papers) can be looked up on Google Scholar with one click, in the list and in the card that opens from the text. The exported note is not changed.
- Words no longer run together in notes from PubMed Central, Europe PMC and Springer: a funder links to its id, with grant numbers and recipients set apart; each statement under “Declarations” keeps its own heading; abbreviation tables become a list; list items inside a table cell get a line each.
- `shared/table-notes`: notes below a table are set smaller, one lettered note to a line; so is the line with the words of a figure. The exported note is not changed.
- `shared/column-widths`: a table gives long sentences more room and short words less, so rows are lower; tall rows start at the top, and a table with very long cells may use the empty margin or slide. The exported note is not changed.
- `shared/note-addresses`: DOIs, arXiv numbers, PubMed and PMC numbers and addresses without https can be opened, in the references, in the text and in the card a citation opens. The exported note is not changed.
- `shared/note-parts`: “Article information” counts as back matter.
- PDFs: the received, accepted and published dates stand in one line at the top of the note. Copyright, citation, editors and correspondence from the first page no longer interrupt the introduction; they are under “Article information” before the references.
- `shared/cites`: more mentions open their reference: raised ones in square brackets such as [4,7–9], those right after a year or a two-letter name, and both ends of “[11]–[16]”.
- Journal exports with `allow_abstract` look for a free full text first, and the warning names where a free copy is. `shared/remedy.js` knows `fulltext`: a page with a free copy of the whole article.
- Journal articles read through the extension: missing formulas and tables are now said in words and mark the document incomplete, so the offline sources are tried as well. Before, the warnings read `[object Object]` and the document counted as complete.
- `convert_offline`: pages of the journal sites journal-md supports are read with that site's own rules when `url` is given, so headings, citations, references and formulas are kept. What the page itself does not hold is listed in the quality report. A web page that mentions XML namespaces is no longer mistaken for JATS XML.
- Offline arXiv conversion links to figures drawn on the web page itself (TikZ, commutative diagrams) and lists the text in them, instead of leaving loose words.
- Offline JATS conversion keeps figures nested inside a figure (eLife supplements).
- Offline conversion no longer fails on a page that has a `<canvas>` on it.

## [0.3.2] - 2026-12-28

### Fixed
- Offline conversion picks up the extension fixes: arXiv citations no longer show their number twice, algorithm boxes keep every line, math inside `\mbox{…}` keeps its symbols, and Zhihu formulas ending in `\ ` close properly.
- The shared download code tells the extensions when a save dialog is open (`onWaiting`), and a dialog left open is no longer treated as a failure that can be retried (`canRetry`).
- The shared download code (`shared/blob-download.js`) waits until the browser has finished the file, so the extensions no longer report a canceled or failed download as saved.
- Offline conversion picks up the extension fixes: arXiv theorem and proof titles, and bold or italic text that runs straight into the next word.
- Offline arXiv conversion returns the title and abstract, marked as partial, for papers whose source only wraps a finished PDF. It used to return an empty note.
- The arXiv and Zhihu extensions share one time limit for requests (`shared/fetch-timeout.js`), so a silent site cannot leave an export waiting.
- Settings pages of the three extensions save a text field when the tab is closed while the cursor is still in it, and right after a paste (`shared/settings-page.js`).
- Offline conversion picks up the arXiv code listing fix: lines and indentation are kept in a code block. Journal papers get code blocks for PLOS commands and a space between journal name and volume in references.
- The shared connection code keeps the Firefox background page awake while connected; it used to be closed after 30 seconds without other activity.
- File names drop invisible characters (zero-width spaces, soft hyphens), as the extensions now do.
- Offline arXiv conversion keeps tensor index order and words inside formulas, and more formulas render in KaTeX viewers.
- Pasting text that ends in a space into a settings field (`My `, then typing `Vault`) no longer drops the space.
- Offline arXiv conversion keeps the words "subscript" and "superscript", no longer turns paragraphs starting with "(1)" into headings, and writes `\mathds` / `\mathbbm` as `\mathbb` so formulas render.
- Offline arXiv conversion turns tables with line breaks inside cells (`\makecell`) into Markdown tables, and words in the remaining HTML tables no longer stick together.

## [0.3.1] - 2026-12-24

### Security
- The bundled offline conversion code now uses htmlparser2 12.0.0 (was 10.1.0), the version the extensions moved to for published advisories in its dependencies. Tools and options are unchanged.

### Internal
- `shared/` gains the preview page the three extensions use to show a note and save part of it (`note-parts.js`, `note-render.js`, `preview-page.js`, `preview.css`). The npm package still has no dependencies. The preview page expects katex 0.18.2 or newer in each extension; older versions have a published advisory.

## [0.3.0] - 2026-12-23

### Added
- **Pair once for all three extensions**: An extension without the right key can ask to be paired. It receives its key only after you compare a 6-digit code and select Allow in an extension that already holds a valid key. Requests need a browser-extension origin, expire after 10 minutes, and cannot displace one another; everything else about authentication is unchanged. Older extensions keep working with pasted keys.
- **More options per tool**: `max_comments` and `image_dir` (Zhihu), and in `batch_save` the same file name, metadata and comment options as `save_url`. `convert_offline` takes `filename_template` and `include_images`.

### Changed
- Saving several notes at once keeps each note’s images with it.
- **Offline reads match the extensions**: arXiv, journal and saved-Zhihu conversion now run the extensions' own code, so formulas, images, headings, authors and citations are the same with or without a browser. arXiv citations are `[^n]` footnotes, and all authors are listed.
- **`authors` is a list in every note**: arXiv and Zhihu notes used a single `author` text before, so Dataview queries on `author` need changing. Existing notes are untouched.
- File names keep their spaces and may be up to 150 characters long.
- `convert_offline` reports plain web pages as source `web`.
- Replaces the `mcp/` servers that shipped inside the three extension repositories; their `ZHIHU_MD_*`, `ARXIV_MD_*` and `JOURNAL_MD_*` variables keep working.

### Internal
- `shared/` also holds the notes-folder, Obsidian, background-export, save-panel, recent-exports, settings-page (including segmented control indicators), first-use guide, diagnostics, offscreen/blob download, clipboard, runtime sender-guards, MCP settings controller, and PDF-result modules of the extensions.
- `src/offline/cores.js` is bundled from the sibling repositories by `npm run build:cores` (the package still has no runtime dependencies; licenses are in `src/offline/THIRD_PARTY_NOTICES.txt`). `npm run check:parity` fails when it is out of date, and `npm run check:papers` compares extension and gateway output on three live arXiv and three PMC papers.
- `shared/` is now the single source of the modules and stylesheet the extensions share; `npm run sync:shared` copies them out.
- `npm run check:parity` now guards all 18 shared extension modules, `src/offline/cores.js`, and byte-level parity of `pdf-parse-core/src/` between `arxiv-md` and `journal-md`.

## [0.2.1] - 2026-12-15

### Fixed
- **Docs and `init` pairing guidance**: README / README_en now list all 12 tools plus the `tomd://` MCP Resources (previously said 6). `init` and the READMEs explain turning on each extension's bridge and pasting the shared token, with a `tokens: { zhihu, arxiv, journal }` fallback for extension builds whose token field is still read-only.

## [0.2.0] - 2026-12-14

### Added
- **Progressive Reading & In-Document Search (12 MCP Tools)**: Added `inspect_document`, `read_section` (with resumable `cursor`/`nextCursor`/`hasMore`), `get_table`, `list_references`, zero-dependency bilingual EN/CJK BM25 `search_document`, and `get_equation`, plus MCP Resources (`tomd://doc/<snapshotId>` and `tomd://doc/<snapshotId>/section/<sectionId>`).
- **Resilient Multi-Client Shared Broker**: Loopback HTTP IPC daemon with atomic lock-file election, owner-side per-source RPC serialization & inflight coalescing, automatic Broker failover promotion (`autoPromote`), and live promoted-bridge delegation.
- **Quality-Driven Acquisition Engine & Immutable Snapshots**: Unified `QualityReport` (`scoreQualityReport` + `attempts[]`) cascading between browser extensions and offline full-text mirrors, content+identity-addressed `snapshotId` (`snap_...`), variant-aware cache keys, cross-process disk alias lookup, JATS `<back>` references, balanced-parenthesis DOI parsing, and bioRxiv/medRxiv routing.

### Fixed
- Enforced `allow_abstract: false` across candidate selection and cache hits (rejecting bodyless JATS abstract-only payloads).
- Prevented historical snapshot reads (`getByDocId`) from rolling back the latest version pointer (`getByKey`), fixed BM25 cursor offsets on duplicate paragraphs, prioritized exact canonical section IDs, and rejected conflicting `equation_id`/`equation_index` or `table_id`/`table_index` parameters.

## [0.1.0] - 2026-12-11

### Added
- Unified zero-dependency MCP Server (`npx -y to-md-mcp`) routing `zhihu-md` (`17389`), `arxiv-md` (`17390`), and `journal-md` (`17391`) behind 6 tools: `save_url`, `read_url`, `save_active_tab`, `batch_save`, `convert_offline`, and `bridge_status`.
- Native compatibility with all three extensions' loopback RFC 6455 WebSocket bridge and Direct Obsidian Vault Save (`vault_save`).
- Offline open-access fallback converters for arXiv HTML / ar5iv / Atom metadata and Europe PMC JATS XML (preserving LaTeX math, GFM tables, YAML Front Matter, and BibTeX) with response size caps and transient retry.
- Concurrent `batch_save` worker pool (serializing same-extension RPCs safely), WebSocket heartbeat keepalive, pending request limits, and cross-repo parity checker (`npm run check:parity`).
- CLI utilities: `to-md-mcp init` (generates 32-hex pairing token and `~/.to-md-mcp.json` with `0600` permissions), `to-md-mcp doctor` (Node >= 20 and config permission checks), and `to-md-mcp daemon`.
