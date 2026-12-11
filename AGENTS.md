# to-md-mcp

Unified local MCP router, Obsidian Vault bridge, and offline academic converter for `zhihu-md`, `arxiv-md`, and `journal-md`.

## Invariants

- **Zero runtime dependencies**: `package.json` must have no `dependencies`; only Node.js >= 20 built-ins (`node:*`).
- **Pure stdio stdout**: MCP mode runs JSON-RPC 2.0 on `stdout`. Never use `console.log` in `bin/` or `src/`; write diagnostics to `stderr`.
- **Loopback-only & extension-origin restricted**: WS bridges must bind strictly to `127.0.0.1`, reject non-extension HTTP `Origin` headers, and validate pairing tokens with `crypto.timingSafeEqual`.
- **Byte-identical `ws-frame.js`**: `src/bridge/ws-frame.js` stays byte-identical to `zhihu-md/mcp/ws-frame.js`, `arxiv-md/mcp/ws-frame.js`, and `journal-md/mcp/ws-frame.js`.
- **Strict RPC contract parity**:
  - `zhihu-md` (`17389`): `export_url`, `export_active_tab`, `get_active_tab_info`
  - `arxiv-md` (`17390`): `export_paper`, `export_active_tab`, `get_active_tab_info`
  - `journal-md` (`17391`): `export_url`, `export_active_tab`, `get_active_tab_info`
- **Safe filesystem writes**: All Vault and `output_dir` writes must go through `src/storage/file-writer.js` (`resolveSafeSubdir` + containment check).

## Commands

```bash
npm run lint        # Syntax + stdio hygiene check
npm test            # node --test tests/*.test.js
npm run check:pack  # Verify npm tarball contents and size
```
