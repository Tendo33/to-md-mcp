<div align="center">

<img src="docs/assets/hero.webp" alt="to-md-mcp" width="100%" />

<br />

<h3>Connect the Zhihu, arXiv, and journal extensions to your AI client and Obsidian with one MCP entry.</h3>

<p>
  <a href="https://www.npmjs.com/package/to-md-mcp"><img src="https://img.shields.io/npm/v/to-md-mcp?style=flat&labelColor=0D1117&color=6D6AF0&logo=npm&logoColor=E5E7EB" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/Node.js-20%2B-1F2937?style=flat&labelColor=0D1117&logo=nodedotjs&logoColor=E5E7EB" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Dependencies-0-1F2937?style=flat&labelColor=0D1117" alt="Zero runtime dependencies" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1F2937?style=flat&labelColor=0D1117" alt="MIT License" /></a>
</p>

<p>
  <a href="#quick-start">Quick Start</a> &nbsp;·&nbsp;
  <a href="#highlights">Highlights</a> &nbsp;·&nbsp;
  <a href="#how-it-works">How It Works</a> &nbsp;·&nbsp;
  <a href="#mcp-tools">MCP Tools</a> &nbsp;·&nbsp;
  <a href="#reference">Reference</a>
</p>

<sub><a href="README.md">简体中文</a> &nbsp;/&nbsp; <strong>English</strong></sub>

</div>

---

## Quick Start

Requires Node.js 20 or newer.

### 1. Generate a pairing key

```bash
npx to-md-mcp init
```

Choose your Obsidian vault folder when asked. The command creates a 32-hex pairing key, saves it to `~/.to-md-mcp.json` with mode `0600`, and prints the config for the next step.

### 2. Add it to your AI client

Add this entry to Claude Code, Cursor, or Claude Desktop. It covers all three extensions:

```json
{
  "mcpServers": {
    "to-md": {
      "command": "npx",
      "args": ["-y", "to-md-mcp"]
    }
  }
}
```

### 3. Connect the browser extensions

1. Start the service. Your AI client does this for you, or run `npx to-md-mcp daemon`.
2. In any one extension, open **Settings › Advanced**, turn on the local bridge, and paste the key into **Pairing key**.
3. In the other two, just turn on the bridge. Each shows a 6-digit code; go back to the connected extension, check the code, and select **Allow**.

Run `npx to-md-mcp doctor` to check the ports, vault write access, and extension connections.

> [!TIP]
> It also works without the extensions: public arXiv papers and Europe PMC / open-access journals convert offline.

<details>
<summary><strong>Connecting older extension builds</strong></summary>

- **No pairing code**: paste the same key into each extension.
- **Read-only key field**: go the other way. Copy each extension's token into `"tokens": { "zhihu": "…", "arxiv": "…", "journal": "…" }` in `~/.to-md-mcp.json`, or set `ZHIHU_MD_TOKEN` / `ARXIV_MD_TOKEN` / `JOURNAL_MD_TOKEN`.

</details>

---

## Highlights

- **One entry for three extensions** — A single process listens on the bridge ports of [zhihu-md](https://github.com/Tendo33/zhihu-md), [arxiv-md](https://github.com/Tendo33/arxiv-md), and [journal-md](https://github.com/Tendo33/journal-md), and picks the right one from the URL or academic ID.
- **Uses your own browser session** — The extension reads the page in your browser, so your Zhihu login and institutional journal access carry over.
- **Converts without an extension** — arXiv (ID / URL) and open-access journals (PMCID / PMID / DOI) convert offline with the extensions' own code, so formulas, images, headings, authors, and citations match a browser export.
- **Reads long papers in pieces** — See the outline first, then fetch one section, table, or equation instead of loading the whole text.
- **Writes straight to Obsidian** — AI clients save through tools; with `daemon` running, the button in each extension saves to your vault too, with no ZIP to unpack.
- **Zero runtime dependencies** — Node.js built-ins only.

---

## How It Works

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'primaryColor': '#111827', 'primaryTextColor': '#F3F4F6', 'primaryBorderColor': '#374151', 'lineColor': '#6B7280', 'secondaryColor': '#1F2937', 'tertiaryColor': '#0D1117'}}}%%
flowchart LR
    Z["zhihu-md extension"] -->|"17389"| S
    A["arxiv-md extension"] -->|"17390"| S
    J["journal-md extension"] -->|"17391"| S
    O["arXiv / Europe PMC"] -.->|"no extension connected"| S
    S["to-md-mcp<br/>127.0.0.1 only"] -->|"MCP stdio"| C["AI client<br/>Claude Code · Cursor · Claude Desktop"]
    S -->|".md and images"| V["Obsidian Vault"]

    classDef surface fill:#111827,stroke:#374151,color:#F3F4F6,stroke-width:1.2px
    classDef accent fill:#6D6AF0,stroke:#6D6AF0,color:#FFFFFF,stroke-width:1.2px
    class Z,A,J,O,C,V surface
    class S accent
```

By default, files go to `Zhihu/`, `Papers/arXiv/`, and `Papers/Journal/` in your vault.

> [!IMPORTANT]
> **Local only**: the bridges bind to `127.0.0.1` and refuse connections from ordinary web pages (only `chrome-extension://` and `moz-extension://` origins are accepted). Keys are compared with `crypto.timingSafeEqual`. Every write is path-checked, so nothing lands outside your vault or the folder you chose.

---

## MCP Tools

There are 12.

**Fetch and save**

| Tool | What it does |
| :--- | :--- |
| `save_url` | Auto-route any Zhihu URL, arXiv ID/URL, DOI, PMCID, PMID, or journal URL and save clean Markdown + images to disk / Obsidian Vault. |
| `read_url` | Fetch and return clean Markdown + token stats directly to the agent. A long document starts with its first 18,000 tokens and says how to read on. |
| `save_active_tab` | Probe connected extensions to export the user's currently active browser tab. |
| `batch_save` | Batch export mixed URLs / academic IDs in one call. |
| `convert_offline` | Convert raw HTML / arXiv HTML / JATS XML to Markdown offline. |
| `bridge_status` | Inspect connection state, versions, ports, and Vault configuration across all three extensions. |

**Progressive reading** (read long papers piece by piece instead of loading the whole text; documents are cached as immutable snapshots addressable by `doc_id`)

| Tool | What it does |
| :--- | :--- |
| `inspect_document` | Structure only — `docId`, quality report (full text / abstract-only / truncation / warnings), section outline with token estimates, table summary, equation and reference counts. Usually 1,000–4,000 tokens for a long paper. |
| `read_section` | Read one section by `section_id` (e.g. `sec-2`) or heading text, 10,000 tokens at most (`max_tokens` changes that) with a resumable `cursor`. Without a section it reads the whole text from the start. |
| `get_table` | Extract tables (caption, headers, rows, Markdown); omit the index to list all. Very long tables come in parts: `row_offset`. |
| `search_document` | BM25 full-text search inside a document (English and Chinese; other word endings match too), returning ranked snippets with `sectionId` for a follow-up `read_section`. |
| `get_equation` | Extract display LaTeX equations with their section; omit the index to list 25 at a time, by keyword or section if you like. |
| `list_references` | List parsed references (DOI, arXiv ID, URL) with paging and keyword filtering. |

Cached documents are also exposed as MCP Resources: `tomd://doc/<snapshotId>` and `tomd://doc/<snapshotId>/section/<sectionId>`.

---

## Reference

### Commands

```bash
npx to-md-mcp init       # Generate the key, set the vault, print client config
npx to-md-mcp doctor     # Check ports, vault write access, and extensions (supports --json)
npx to-md-mcp daemon     # Keep the bridges running so extensions can save without an AI client
npx -y to-md-mcp         # Default: MCP stdio server + three loopback ports
```

`npx to-md-mcp --help` lists every option, including custom ports and `--rotate-token`.

### Environment variables

Precedence: CLI flags > environment variables > `~/.to-md-mcp.json`.

| Variable | Description |
| :--- | :--- |
| `TO_MD_TOKEN` | Pairing key shared by all three extensions; override one with `ZHIHU_MD_TOKEN` / `ARXIV_MD_TOKEN` / `JOURNAL_MD_TOKEN` |
| `TO_MD_VAULT_DIR` | Default Obsidian vault root |
| `TO_MD_OFFLINE_FALLBACK` | Allow offline arXiv / Europe PMC conversion when no extension is connected (default `true`) |

### Related extensions

| Extension | Covers | Local port |
| :--- | :--- | :--- |
| [Zhihu to Markdown](https://github.com/Tendo33/zhihu-md) | Zhihu articles, answers, questions, collections, and the hot list | `17389` |
| [arXiv to Markdown](https://github.com/Tendo33/arxiv-md) | arXiv papers (abstract, PDF, and HTML pages) | `17390` |
| [Journal to Markdown](https://github.com/Tendo33/journal-md) | 14 journal platforms, including PMC, PubMed, Springer, and Nature | `17391` |

See [CHANGELOG.md](CHANGELOG.md) for release notes.

---

<div align="center">
  <sub><a href="LICENSE">MIT License</a> &nbsp;·&nbsp; Built by <a href="https://github.com/Tendo33">Tendo33</a></sub>
</div>
