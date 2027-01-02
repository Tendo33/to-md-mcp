<div align="center">

<img src="docs/assets/hero.webp" alt="to-md-mcp" width="100%" />

<br />

<h3>把知乎、arXiv 和期刊扩展接到你的 AI 客户端和 Obsidian，只要一段 MCP 配置。</h3>

<p>
  <a href="https://www.npmjs.com/package/to-md-mcp"><img src="https://img.shields.io/npm/v/to-md-mcp?style=flat&labelColor=0D1117&color=6D6AF0&logo=npm&logoColor=E5E7EB" alt="npm version" /></a>
  <img src="https://img.shields.io/badge/Node.js-20%2B-1F2937?style=flat&labelColor=0D1117&logo=nodedotjs&logoColor=E5E7EB" alt="Node.js 20+" />
  <img src="https://img.shields.io/badge/Dependencies-0-1F2937?style=flat&labelColor=0D1117" alt="Zero runtime dependencies" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-1F2937?style=flat&labelColor=0D1117" alt="MIT License" /></a>
</p>

<p>
  <a href="#快速开始">快速开始</a> &nbsp;·&nbsp;
  <a href="#核心亮点">核心亮点</a> &nbsp;·&nbsp;
  <a href="#工作方式">工作方式</a> &nbsp;·&nbsp;
  <a href="#mcp-工具">MCP 工具</a> &nbsp;·&nbsp;
  <a href="#参考">参考</a>
</p>

<sub><strong>简体中文</strong> &nbsp;/&nbsp; <a href="README_en.md">English</a></sub>

</div>

---

## 快速开始

需要 Node.js 20 或更高版本。

### 1. 生成配对密钥

```bash
npx to-md-mcp init
```

按提示选好 Obsidian Vault 目录。命令会生成一枚 32 位 Hex 配对密钥，以 `0600` 权限写入 `~/.to-md-mcp.json`，并打印下一步要用的配置。

### 2. 加到 AI 客户端

把这一段加进 Claude Code、Cursor 或 Claude Desktop，三款扩展都由它接管：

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

### 3. 连接浏览器扩展

1. 先让服务跑起来：AI 客户端会自动启动，也可以运行 `npx to-md-mcp daemon`。
2. 在任意一款扩展里打开「设置 › 高级」，开启本地桥接，把密钥粘贴进「配对密钥」。
3. 另外两款只要开启本地桥接。它们会显示 6 位配对代码，回到已连接的扩展，核对后点「允许」。

用 `npx to-md-mcp doctor` 可以检查端口、Vault 写权限和三款扩展的连接状态。

> [!TIP]
> 没装扩展也能用：公开的 arXiv 论文和 Europe PMC / 开放获取期刊可以直接离线转换。

<details>
<summary><strong>旧版扩展怎么连</strong></summary>

- **没有配对代码**：在每款扩展里粘贴同一把密钥。
- **密钥输入框是只读的**：反过来，把每款扩展里显示的 Token 写进 `~/.to-md-mcp.json` 的 `"tokens": { "zhihu": "…", "arxiv": "…", "journal": "…" }`，或者用 `ZHIHU_MD_TOKEN` / `ARXIV_MD_TOKEN` / `JOURNAL_MD_TOKEN` 环境变量单独指定。

</details>

---

## 核心亮点

- **一条配置管三款扩展** — 单进程同时监听 [zhihu-md](https://github.com/Tendo33/zhihu-md)、[arxiv-md](https://github.com/Tendo33/arxiv-md) 和 [journal-md](https://github.com/Tendo33/journal-md) 的桥接端口，按链接或学术 ID 自动选对应的扩展。
- **沿用你的浏览器登录状态** — 页面由扩展在你自己的浏览器里读取，知乎登录和高校期刊权限都能用上。
- **没有扩展也能转换** — arXiv（ID / URL）和开放获取期刊（PMCID / PMID / DOI）可离线转换，用的是扩展自己的转换代码，公式、图片、标题、作者和引用与浏览器导出一致。
- **长论文按需读** — 先看章节结构，再取某一节、某张表或某条公式，不用把整篇塞进上下文。
- **直接写进 Obsidian** — AI 客户端可以调工具保存；常驻 `daemon` 时，扩展里的按钮也能一键存进 Vault，不用解 ZIP。
- **零运行时依赖** — 只用 Node.js 原生模块。

---

## 工作方式

```mermaid
%%{init: {'theme': 'base', 'themeVariables': {'primaryColor': '#111827', 'primaryTextColor': '#F3F4F6', 'primaryBorderColor': '#374151', 'lineColor': '#6B7280', 'secondaryColor': '#1F2937', 'tertiaryColor': '#0D1117'}}}%%
flowchart LR
    Z["zhihu-md 扩展"] -->|"17389"| S
    A["arxiv-md 扩展"] -->|"17390"| S
    J["journal-md 扩展"] -->|"17391"| S
    O["arXiv / Europe PMC"] -.->|"扩展未连接时"| S
    S["to-md-mcp<br/>本机 127.0.0.1"] -->|"MCP stdio"| C["AI 客户端<br/>Claude Code · Cursor · Claude Desktop"]
    S -->|".md 与图片"| V["Obsidian Vault"]

    classDef surface fill:#111827,stroke:#374151,color:#F3F4F6,stroke-width:1.2px
    classDef accent fill:#6D6AF0,stroke:#6D6AF0,color:#FFFFFF,stroke-width:1.2px
    class Z,A,J,O,C,V surface
    class S accent
```

默认写入 Vault 下的 `Zhihu/`、`Papers/arXiv/` 和 `Papers/Journal/`。

> [!IMPORTANT]
> **只在本机通信**：桥接仅绑定 `127.0.0.1`，拒绝来自普通网页的连接（只接受 `chrome-extension://` / `moz-extension://`），密钥用 `crypto.timingSafeEqual` 常量时间比对。所有写盘都校验路径，不会写到 Vault 或指定目录之外。

---

## MCP 工具

共 12 个。

**抓取与保存**

| 工具 | 说明 |
| :--- | :--- |
| `save_url` | 按 URL 或学术 ID（知乎链接、`1706.03762`、`PMC...`、`PMID:...`、`10.1038/...`、期刊链接）自动路由抓取并落盘（默认写入 Vault 对应子目录） |
| `read_url` | 同上，不写盘，直接返回干净 Markdown 与预估 Token 数；长文先给开头约 1.8 万 token，并写明怎么接着读 |
| `save_active_tab` | 自动探测已连扩展的**当前浏览器激活标签页**并导出或直存 Vault |
| `batch_save` | 接收混合 URL / ID 列表，按源自动路由批量落盘并汇总结果 |
| `convert_offline` | 无浏览器、无网络，将原始 HTML / arXiv HTML / JATS XML 直接转为 Markdown |
| `bridge_status` | 一键查看三款扩展的连接状态、端口、版本号与 Vault 配置 |

**渐进式阅读**（长论文不用整篇塞进上下文：先看结构，再按需取片段；文档会缓存为不可变快照，可用 `doc_id` 反复读取）

| 工具 | 说明 |
| :--- | :--- |
| `inspect_document` | 只返回文档结构：`docId`、质量报告（是否全文、仅摘要、截断与警告）、带 Token 估算的章节大纲、表格摘要、公式与参考文献数量；长论文通常 1000–4000 token |
| `read_section` | 按 `section_id`（如 `sec-2`）或标题片段读取单个章节，默认最多约 1 万 token（`max_tokens` 可改），用 `cursor` 续读；不写章节就从头读全文 |
| `get_table` | 提取表格（标题、表头、行与 Markdown）；不指定编号时列出全部表格；特别长的表格分段给，用 `row_offset` 续读 |
| `search_document` | 文档内 BM25 全文检索，支持英文与中文，单复数、时态不同也能找到，返回带 `sectionId` 和位置的排序片段，可接着用 `read_section` 精读 |
| `get_equation` | 提取行间 LaTeX 公式及所在章节；不指定编号时每次列 25 条，可按关键词或章节筛选 |
| `list_references` | 列出解析后的参考文献（含 DOI、arXiv ID 与链接），支持分页与关键词筛选 |

此外以 MCP Resources 暴露已缓存文档：`tomd://doc/<snapshotId>`（全文）与 `tomd://doc/<snapshotId>/section/<sectionId>`（单章节）。

---

## 参考

### 命令

```bash
npx to-md-mcp init             # 生成密钥、设置 Vault、打印客户端配置
npx to-md-mcp doctor           # 检查端口、Vault 写权限与扩展连接（支持 --json）
npx to-md-mcp daemon           # 常驻桥接，不开 AI 客户端也能从扩展直存知识库
npx -y to-md-mcp               # 默认：MCP stdio 服务 + 三个本机端口
```

`npx to-md-mcp --help` 列出全部选项，包括自定义端口和 `--rotate-token`。

### 环境变量

优先级：命令行参数 > 环境变量 > `~/.to-md-mcp.json`。

| 变量 | 说明 |
| :--- | :--- |
| `TO_MD_TOKEN` | 三款扩展共用的配对密钥，可由 `ZHIHU_MD_TOKEN` / `ARXIV_MD_TOKEN` / `JOURNAL_MD_TOKEN` 单独覆盖 |
| `TO_MD_VAULT_DIR` | 默认 Obsidian Vault 根目录 |
| `TO_MD_OFFLINE_FALLBACK` | 扩展未连接时是否允许离线转换 arXiv / Europe PMC，默认 `true` |

### 相关扩展

| 扩展 | 适用场景 | 本机端口 |
| :--- | :--- | :--- |
| [Zhihu to Markdown](https://github.com/Tendo33/zhihu-md) | 知乎文章、回答、问题、收藏夹、热榜 | `17389` |
| [arXiv to Markdown](https://github.com/Tendo33/arxiv-md) | arXiv 论文（摘要页、PDF、HTML） | `17390` |
| [Journal to Markdown](https://github.com/Tendo33/journal-md) | PMC、PubMed、Springer、Nature 等 14 个期刊平台 | `17391` |

版本记录见 [CHANGELOG.md](CHANGELOG.md)。

---

<div align="center">
  <sub><a href="LICENSE">MIT License</a> &nbsp;·&nbsp; Built by <a href="https://github.com/Tendo33">Tendo33</a></sub>
</div>
