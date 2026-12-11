# to-md-mcp

> **把 [zhihu-md](https://github.com/Tendo33/zhihu-md)、[arxiv-md](https://github.com/Tendo33/arxiv-md) 与 [journal-md](https://github.com/Tendo33/journal-md) 合并为一条 `npx` 配置的统一本地 MCP 路由与 Obsidian Vault 桥接网关。**

- **零第三方运行时依赖**：纯 Node.js ≥ 20 原生模块，冷启动极快。
- **零侵入兼容三款扩展**：单进程同时监听 `127.0.0.1:17389`（知乎）、`17390`（arXiv）、`17391`（期刊），复用你的真实浏览器登录态、高校机构期刊权限与无损公式/图片解析。
- **离线开箱可用**：即使尚未连接浏览器扩展，公开 arXiv 论文（ID/URL）与 Europe PMC / Open-Access 期刊（PMCID/PMID/DOI）也可自动走内置离线转换器生成干净 Markdown 与 BibTeX。
- **直写 Obsidian Vault**：既支持 AI Agent 调工具落盘，也支持 `to-md-mcp daemon` 常驻后台配合浏览器按钮一键直存知识库（免手动解 ZIP）。

---

## 快速开始

### 1. 初始化配置与配对 Token

```bash
npx to-md-mcp init
```

它会交互式引导你设置默认 Obsidian Vault 目录，生成一枚 32 位 Hex 共享配对 Token，以 `0600` 权限写入 `~/.to-md-mcp.json`，并打印可直接粘贴到 Claude Code / Cursor / Claude Desktop 的 MCP 配置。

将同一枚 Token 粘贴到三款浏览器扩展的「设置 → Agent / MCP 桥接」即可完成配对。

### 2. 在 Claude Code / Cursor / Claude Desktop 中配置

只需这一段配置，同时接管全部三款扩展：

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

也可通过环境变量覆盖（优先级：`CLI 参数 > 环境变量 > ~/.to-md-mcp.json`）：

- `TO_MD_TOKEN`：三扩展共享配对 Token（可由 `ZHIHU_MD_TOKEN` / `ARXIV_MD_TOKEN` / `JOURNAL_MD_TOKEN` 单独覆盖）
- `TO_MD_VAULT_DIR`：默认 Obsidian Vault 根目录（按源默认写入 `Zhihu/`、`Papers/arXiv/`、`Papers/Journal/`）
- `TO_MD_OFFLINE_FALLBACK`：扩展未连接时是否允许 arXiv / Europe PMC 离线兜底（默认 `true`）

---

## 暴露的 6 个统一 MCP 工具

| 工具 | 说明 |
| :--- | :--- |
| `save_url` | 按 URL 或学术 ID（知乎链接、`1706.03762`、`PMC...`、`PMID:...`、`10.1038/...`、期刊链接）自动路由抓取并落盘（默认写入 Vault 对应子目录） |
| `read_url` | 同上，不写盘，直接返回干净 Markdown 与预估 Token 数 |
| `save_active_tab` | 自动探测已连扩展的**当前浏览器激活标签页**并导出或直存 Vault |
| `batch_save` | 接收混合 URL / ID 列表，按源自动路由批量落盘并汇总结果 |
| `convert_offline` | 无浏览器、无网络，将原始 HTML / arXiv HTML / JATS XML 直接转为 Markdown |
| `bridge_status` | 一键查看三款扩展的连接状态、端口、版本号与 Vault 配置 |

---

## 常用 CLI 命令

```bash
npx to-md-mcp init             # 交互式初始化 Token、Vault 与客户端配置
npx to-md-mcp doctor           # 诊断端口、Vault 写权限与三扩展连接状态（支持 --json）
npx to-md-mcp daemon           # 独立常驻桥接（不开 Agent 也能用扩展「直存知识库」按钮）
npx -y to-md-mcp               # 默认启动 MCP stdio 服务 + 三端口回环桥接
```

## 安全边界

- 所有 WebSocket 桥接严格仅绑定 `127.0.0.1` 回环地址；
- 拒绝所有非 `chrome-extension://` / `moz-extension://` 的浏览器 Origin 握手；
- Token 使用 `crypto.timingSafeEqual` 常量时间比对；
- 所有 Vault 与子目录写盘强制校验路径包含关系，杜绝 `../` 路径穿越。

## License

MIT
