# to-md-mcp

Unified local MCP router, Obsidian Vault bridge, and offline academic converter for `zhihu-md`, `arxiv-md`, and `journal-md`.

## Invariants

- **Zero runtime dependencies**: `package.json` must have no `dependencies`; only Node.js >= 20 built-ins (`node:*`).
- **Pure stdio stdout**: MCP mode runs JSON-RPC 2.0 on `stdout`. Never use `console.log` in `bin/` or `src/`; write diagnostics to `stderr`.
- **Loopback-only & extension-origin restricted**: WS bridges must bind strictly to `127.0.0.1`, reject non-extension HTTP `Origin` headers, and validate pairing tokens with `crypto.timingSafeEqual`.
- **`shared/` is the single source** of the modules and stylesheet copied into the three extensions (list in `scripts/shared-files.js`). Edit here, run `npm run sync:shared`, then `npm run check:parity`; never edit the copies. Per-extension values live only in the sibling `mcp-identity.js`.
- **Pairing never weakens auth**: `src/bridge/pairing.js` hands a key over only after an already authenticated extension approves the request; an unauthenticated socket can do nothing but wait.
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
