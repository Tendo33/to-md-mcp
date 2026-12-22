# to-md-mcp

> **把 [zhihu-md](https://github.com/Tendo33/zhihu-md)、[arxiv-md](https://github.com/Tendo33/arxiv-md) 与 [journal-md](https://github.com/Tendo33/journal-md) 合并为一条 `npx` 配置的统一本地 MCP 路由与 Obsidian Vault 桥接网关。**

- **零第三方运行时依赖**：纯 Node.js ≥ 20 原生模块，冷启动极快。
- **零侵入兼容三款扩展**：单进程同时监听 `127.0.0.1:17389`（知乎）、`17390`（arXiv）、`17391`（期刊），复用你的真实浏览器登录态、高校机构期刊权限与无损公式/图片解析。
- **离线开箱可用**：即使尚未连接浏览器扩展，公开 arXiv 论文（ID/URL）与 Europe PMC / Open-Access 期刊（PMCID/PMID/DOI）也可离线转换成 Markdown。离线转换直接使用扩展自己的转换代码，公式、图片、标题、作者和引用与浏览器导出一致。
- **直写 Obsidian Vault**：既支持 AI Agent 调工具落盘，也支持 `to-md-mcp daemon` 常驻后台配合浏览器按钮一键直存知识库（免手动解 ZIP）。

---

## 快速开始

### 1. 初始化配置与配对 Token

```bash
npx to-md-mcp init
```

它会交互式引导你设置默认 Obsidian Vault 目录，生成一枚 32 位 Hex 共享配对 Token，以 `0600` 权限写入 `~/.to-md-mcp.json`，并打印可直接粘贴到 Claude Code / Cursor / Claude Desktop 的 MCP 配置。

先启动服务（AI 客户端会自动启动，也可以运行 `npx to-md-mcp daemon`）。在任意一款扩展里打开「设置 → Agent / MCP」，开启本地桥接，把这把密钥粘贴进「配对密钥」。

另外两款只要开启本地桥接：它们会显示 6 位配对代码，回到已连接的扩展，核对代码后点「允许」就连上了。旧版扩展没有配对代码，照旧粘贴同一把密钥。

> [!NOTE]
> 旧版扩展的 Token 输入框是只读的。遇到这种情况，就反过来：把每款扩展里显示的 Token 分别写进 `~/.to-md-mcp.json` 的 `"tokens": { "zhihu": "…", "arxiv": "…", "journal": "…" }`，或者用 `ZHIHU_MD_TOKEN` / `ARXIV_MD_TOKEN` / `JOURNAL_MD_TOKEN` 环境变量单独指定。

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

## 暴露的 12 个统一 MCP 工具

**抓取与保存**

| 工具 | 说明 |
| :--- | :--- |
| `save_url` | 按 URL 或学术 ID（知乎链接、`1706.03762`、`PMC...`、`PMID:...`、`10.1038/...`、期刊链接）自动路由抓取并落盘（默认写入 Vault 对应子目录） |
| `read_url` | 同上，不写盘，直接返回干净 Markdown 与预估 Token 数 |
| `save_active_tab` | 自动探测已连扩展的**当前浏览器激活标签页**并导出或直存 Vault |
| `batch_save` | 接收混合 URL / ID 列表，按源自动路由批量落盘并汇总结果 |
| `convert_offline` | 无浏览器、无网络，将原始 HTML / arXiv HTML / JATS XML 直接转为 Markdown |
| `bridge_status` | 一键查看三款扩展的连接状态、端口、版本号与 Vault 配置 |

**渐进式阅读**（长论文不用整篇塞进上下文：先看结构，再按需取片段；文档会缓存为不可变快照，可用 `doc_id` 反复读取）

| 工具 | 说明 |
| :--- | :--- |
| `inspect_document` | 只返回文档结构：`docId`、质量报告（是否全文、仅摘要、截断与警告）、带 Token 估算的章节大纲、表格摘要、公式与参考文献数量 |
| `read_section` | 按 `section_id`（如 `sec-2`）或标题片段读取单个章节，可设 Token 上限，用 `cursor` 续读 |
| `get_table` | 提取表格（标题、表头、行与 Markdown）；不指定编号时列出全部表格 |
| `search_document` | 文档内 BM25 全文检索，支持英文与中文，返回带 `sectionId` 和位置的排序片段，可接着用 `read_section` 精读 |
| `get_equation` | 提取行间 LaTeX 公式及所在章节；不指定编号时列出或按关键词筛选 |
| `list_references` | 列出解析后的参考文献（含 DOI、arXiv ID 与链接），支持分页与关键词筛选 |

此外以 MCP Resources 暴露已缓存文档：`tomd://doc/<snapshotId>`（全文）与 `tomd://doc/<snapshotId>/section/<sectionId>`（单章节）。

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
