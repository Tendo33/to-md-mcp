# to-md-mcp

> **Unified zero-dependency MCP router and Obsidian Vault bridge for [zhihu-md](https://github.com/Tendo33/zhihu-md), [arxiv-md](https://github.com/Tendo33/arxiv-md), and [journal-md](https://github.com/Tendo33/journal-md).**

- **Zero runtime dependencies**: Pure Node.js ≥ 20 standard library (`node:*`), fast cold start for `npx -y to-md-mcp`.
- **Drop-in compatible with all three browser extensions**: Listens on loopback `127.0.0.1:17389` (Zhihu), `17390` (arXiv), and `17391` (Journal) in a single process, reusing your real browser sessions and domain-specific high-fidelity converters.
- **Offline open-access fallback**: Works out-of-the-box on public arXiv papers (`1706.03762`) and Europe PMC / Open-Access journals (`PMC...`, `PMID:...`, `DOI`) even when no browser extension is connected. Offline conversion runs the extensions' own code, so formulas, images, headings, authors and citations match a browser export.
- **Direct Obsidian Vault Save**: Save directly to organized vault folders via MCP tools or standalone `to-md-mcp daemon` mode without manual ZIP extraction.

## Quick Start

```bash
npx to-md-mcp init
```

`init` writes `~/.to-md-mcp.json` (mode `0600`) and prints a shared 32-hex pairing token. Start the service (your AI client does this, or run `npx to-md-mcp daemon`), open Settings → Agent / MCP in one extension, turn on the local bridge, and paste that key into **Pairing key**.

In the other two, just turn on the bridge. Each shows a 6-digit code; go back to the connected extension, check the code, and select **Allow**. Older extension builds have no code: paste the same key there.

> [!NOTE]
> Older extension builds show the token as read-only. In that case go the other way: copy each extension's token into `"tokens": { "zhihu": "…", "arxiv": "…", "journal": "…" }` in `~/.to-md-mcp.json`, or set `ZHIHU_MD_TOKEN` / `ARXIV_MD_TOKEN` / `JOURNAL_MD_TOKEN`.

Add one MCP server entry to Claude Code, Cursor, or Claude Desktop:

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

## Tools (12)

**Fetch and save**

- `save_url`: Auto-route any Zhihu URL, arXiv ID/URL, DOI, PMCID, PMID, or journal URL and save clean Markdown + images to disk / Obsidian Vault.
- `read_url`: Fetch and return clean Markdown + token stats directly to the agent.
- `save_active_tab`: Probe connected extensions to export the user's currently active browser tab.
- `batch_save`: Batch export mixed URLs / academic IDs in one call.
- `convert_offline`: Convert raw HTML / arXiv HTML / JATS XML to Markdown offline.
- `bridge_status`: Inspect connection state, versions, ports, and Vault configuration across all three extensions.

**Progressive reading** (read long papers piece by piece instead of loading the whole text; documents are cached as immutable snapshots addressable by `doc_id`)

- `inspect_document`: Structure only — `docId`, quality report (full text / abstract-only / truncation / warnings), section outline with token estimates, table summary, equation and reference counts.
- `read_section`: Read one section by `section_id` (e.g. `sec-2`) or heading text, with an optional token cap and a resumable `cursor`.
- `get_table`: Extract tables (caption, headers, rows, Markdown); omit the index to list all.
- `search_document`: BM25 full-text search inside a document (English and Chinese), returning ranked snippets with `sectionId` for a follow-up `read_section`.
- `get_equation`: Extract display LaTeX equations with their section; omit the index to list or filter.
- `list_references`: List parsed references (DOI, arXiv ID, URL) with paging and keyword filtering.

Cached documents are also exposed as MCP Resources: `tomd://doc/<snapshotId>` and `tomd://doc/<snapshotId>/section/<sectionId>`.

## CLI

```bash
npx to-md-mcp init       # Generate pairing token & ~/.to-md-mcp.json (0600)
npx to-md-mcp doctor     # Check config, Vault writability, and bridge ports
npx to-md-mcp daemon     # Keep loopback Vault bridges running without an MCP client
```

## License

MIT
