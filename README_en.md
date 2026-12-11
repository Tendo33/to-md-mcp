# to-md-mcp

> **Unified zero-dependency MCP router and Obsidian Vault bridge for [zhihu-md](https://github.com/Tendo33/zhihu-md), [arxiv-md](https://github.com/Tendo33/arxiv-md), and [journal-md](https://github.com/Tendo33/journal-md).**

- **Zero runtime dependencies**: Pure Node.js ≥ 20 standard library (`node:*`), fast cold start for `npx -y to-md-mcp`.
- **Drop-in compatible with all three browser extensions**: Listens on loopback `127.0.0.1:17389` (Zhihu), `17390` (arXiv), and `17391` (Journal) in a single process, reusing your real browser sessions and domain-specific high-fidelity converters.
- **Offline open-access fallback**: Works out-of-the-box on public arXiv papers (`1706.03762`) and Europe PMC / Open-Access journals (`PMC...`, `PMID:...`, `DOI`) even when no browser extension is connected.
- **Direct Obsidian Vault Save**: Save directly to organized vault folders via MCP tools or standalone `to-md-mcp daemon` mode without manual ZIP extraction.

## Quick Start

```bash
npx to-md-mcp init
```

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

## Tools

- `save_url`: Auto-route any Zhihu URL, arXiv ID/URL, DOI, PMCID, PMID, or journal URL and save clean Markdown + images to disk / Obsidian Vault.
- `read_url`: Fetch and return clean Markdown + token stats directly to the agent.
- `save_active_tab`: Probe connected extensions to export the user's currently active browser tab.
- `batch_save`: Batch export mixed URLs / academic IDs in one call.
- `convert_offline`: Convert raw HTML / arXiv HTML / JATS XML to Markdown offline.
- `bridge_status`: Inspect connection state, versions, ports, and Vault configuration across all three extensions.

## CLI

```bash
npx to-md-mcp init       # Generate pairing token & ~/.to-md-mcp.json (0600)
npx to-md-mcp doctor     # Check config, Vault writability, and bridge ports
npx to-md-mcp daemon     # Keep loopback Vault bridges running without an MCP client
```

## License

MIT
