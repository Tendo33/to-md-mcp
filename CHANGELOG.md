# Changelog

All notable changes to `to-md-mcp` are documented in this file.

## [0.1.0] - 2026-12-11

### Added
- Unified zero-dependency MCP Server (`npx -y to-md-mcp`) routing `zhihu-md` (`17389`), `arxiv-md` (`17390`), and `journal-md` (`17391`) behind 6 tools: `save_url`, `read_url`, `save_active_tab`, `batch_save`, `convert_offline`, and `bridge_status`.
- Native compatibility with all three extensions' loopback RFC 6455 WebSocket bridge and Direct Obsidian Vault Save (`vault_save`).
- Offline open-access fallback converters for arXiv HTML / ar5iv / Atom metadata and Europe PMC JATS XML (preserving LaTeX math, GFM tables, YAML Front Matter, and BibTeX) with response size caps and transient retry.
- Concurrent `batch_save` worker pool (serializing same-extension RPCs safely), WebSocket heartbeat keepalive, pending request limits, and cross-repo parity checker (`npm run check:parity`).
- CLI utilities: `to-md-mcp init` (generates 32-hex pairing token and `~/.to-md-mcp.json` with `0600` permissions), `to-md-mcp doctor` (Node >= 20 and config permission checks), and `to-md-mcp daemon`.
