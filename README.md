<div align="center">

<img src="assets/logo.svg" width="84" height="84" alt="PaperMind Logo" />

# PaperMind · 通用护眼 AI 阅读器

**把 PDF、EPUB、微信公众号、网页长文与粘贴片段，放进同一座护眼纸张书房——兼容 Antigravity、Claude、Cursor、Kimi、WorkBuddy 与任意浏览器，边读边问 AI，自动沉淀到 Obsidian。**

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![MCP Universal](https://img.shields.io/badge/Protocol-MCP%20%2B%20MCP%20Apps%20%2B%20HTTP%20Bridge-blue.svg)](#多-ai-agent-通用接入架构)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-green.svg)](requirements.txt)

**简体中文** · [English](README_EN.md)

</div>

---

## 为什么做 PaperMind？

用 AI 伴读电子书、英文原版书或公众号长文时，往往有三大痛点：
1. **来回复制粘贴割裂感强**：选段跨页划不到、发给 AI 没有上下文、读完笔记散落一地；
2. **屏幕刺眼伤眼**：长时间看纯白界面眼睛干涩，英文原版书逐句查词太打断心流；
3. **工具绑定单一平台**：换一个 AI 客户端（Claude / Cursor / Kimi / WorkBuddy / Antigravity）就用不了。

**PaperMind** 采用 **「标准 MCP Server + 内嵌 MCP Apps + 本地独立 HTTP Web UI」双模通信架构**：
- 在 **Antigravity** 中作为原生右侧栏插件运行（附带 4 套全局护眼纸张主题，左右界面浑然一体）；
- 在 **Claude Desktop / Claude Code / Cursor / Windsurf / Kimi / Cherry Studio / WorkBuddy** 中，通过同一套 MCP 服务 + 本地浏览器页面（`http://127.0.0.1:18420`）共享同一书库、高亮、生词本与 Obsidian 同步！

---

## 界面实拍

| 书架与 3 合 1 导入中心（网页/公众号 · 粘贴文本 · 本地书籍） | 英文书段落双语对照 + 划词词典卡片（护眼暖米纸） |
| :---: | :---: |
| ![书架与导入中心](docs/screenshots/01-bookshelf-import.png) | ![英文双语与划词翻译](docs/screenshots/02-english-bilingual-translate.png) |

| 护眼豆沙绿 + 正文高亮回显 + 独立生词本与语境例句 | 夜间暖炭纸 + 公众号文章 + 多页 AI 伴读与听书条 |
| :---: | :---: |
| ![护眼豆沙绿与生词本](docs/screenshots/03-eyecare-green-vocab.png) | ![夜间暖炭纸与AI伴读](docs/screenshots/04-darkpaper-ai-companion.png) |

---

## 核心功能全景

### 📚 全格式内容汇聚
- **本地电子书**：支持 **PDF**（原版视图 / 重排视图 / **自动裁白边** / 最高 300% 缩放）、**EPUB**、**TXT**、**Markdown**，内置 SQLite FTS5 全文检索。
- **微信公众号 & 任意网页链接**：粘贴 `mp.weixin.qq.com` 链接（甚至直接粘贴微信整段分享文案）或任意博客/专栏网址，自动提纯正文并在本地下载压缩配图内联（彻底绕过防盗链与离线限制）。
- **粘贴任意文字精读**：把网页上看到的一段话、英文段落或 Markdown 直接粘进阅读器，即刻享受划词提问、翻译、高亮与 Obsidian 归档。
- **书架管理**：支持按 **全部 / 电子书 / 网页·公众号 / 粘贴摘录** 一键筛选与书名搜索。

### 🌿 极致护眼与阅读排版
- **4 套书本纸张护眼配色**：**暖米纸**、**复古羊皮纸**、**护眼豆沙绿**、**夜间暖炭纸**，同时提供 4 套可直接应用于 Antigravity 全界面的全局护眼主题（位于 [`themes/`](themes/)）。
- **12 款中英文精选阅读字体**：
  - 中文 6 款：宋体/衬线、楷体、仿宋书卷、黑体、柔圆体、等宽技术体；
  - 英文 6 款：**Georgia 经典报刊**、**Bookerly / Palatino**、**Garamond 文学书卷**、**Cambria 学术精读**、**Calibri 人文无衬线**、**Verdana 宽松易读**。
- **精细排版控制**：`14px ~ 56px` 大字号（快捷键 `+` / `-`）、行距、段间距、页边距（紧凑/标准/宽裕）、中文首行缩进、预计阅读时长与字数统计、书签标记。

### 🌐 英文原版书双语精读套件
- **原地划词翻译与词典**：内置 Google 翻译 + 有道简明词典 + MyMemory 降级与缓存，查单词显示 **音标 + 词性释义 + 语音朗读**；支持开启 **「英文划词自动翻译」**。
- **段落中英双语对照**：页眉一键开启 **「双语」**，自动在每段英文下方呈现柔和灰字中文译文，流畅读完长篇英文原著。
- **AI 语境精翻 & 独立生词本**：一键带上前后文让 AI 精翻长难句；点击 **「存生词本」** 自动抓取原书例句，同步导出 Obsidian **`## 生词本` 表格**，并支持 **「AI 基于原书语境出题测验」**。

### ✂️ 彻底解决「跨页划线 / 高亮 / 给 AI 阅读」
- **左右翻页 ⇄ 上下连读一键切换**：EPUB/文章支持整章纵向连读，**PDF 原版支持多页连续滚动馈送**，鼠标可直接跨页拖选。
- **跨页拼接胶囊**：保留左右翻页习惯时，在当前页点 **「拼跨页」** → 翻页后再点 **「+拼接」**，智能合并（自动处理英文断行连字符），一次性完成跨页高亮、翻译或问 AI。
- **正文 4 色荧光高亮 + 手写批注 + 精准定位**：HTML 与 PDF 文字层均支持暖黄/青绿/晴蓝/柔粉回显；点击高亮可随时手写批注；从侧边栏点击高亮可自动翻到精确那一屏并闪烁定位。
- **多页范围喂 AI**：支持一键向 AI 附带 **仅当前页 / 跨 2 页 / 连续 3 页 / 整章 / 自定义页码范围（最多 10 页）**。

### 🤖 AI 深度伴读 & 听书 & Obsidian 自动同步
- **深度内化工具**：内置 **思维导图（Mermaid）**、**费曼拷问模式**、**章节总结**，以及 **「AI 提炼全书高亮成精华书评 → Obsidian」**。
- **语音听书条**：支持逐句朗读、播放/暂停、上一句/下一句、**0.85x ~ 1.85x 倍速**、中英文自动切换。
- **Obsidian 自动化知识库**：笔记、高亮、批注、生词本自动写入同名 `.md` 文件（带 YAML Frontmatter、网页 `source:` 原文链接与 Callout 引用格式）。

---

## 多 AI Agent 通用接入架构

```mermaid
flowchart LR
    U[用户阅读] --> UI["PaperMind 单文件前端 (dist/app.html)"]
    UI -- "内嵌 MCP Apps" --> AGY["Antigravity 右侧栏"]
    UI -- "本地 HTTP Bridge (:18420)" --> BR["任意桌面浏览器"]
    AGY <--> MCP["PaperMind MCP Server (server/main.py)"]
    BR <--> MCP
    CL["Claude Desktop / Claude Code"] <--> MCP
    CU["Cursor / Windsurf / Cherry Studio / WorkBuddy / Kimi"] <--> MCP
    MCP <--> DB[("SQLite FTS5 + 书库")]
    MCP --> OBS["Obsidian 笔记库 (.md)"]
```

| 客户端 / AI Agent | 接入方式 | 能力支持 |
| :--- | :--- | :--- |
| **Antigravity** | 原生插件（MCP Apps + 全局护眼主题） | 右侧栏内嵌阅读、划词一键直发对话、挂载上下文、4 套全局护眼主题 |
| **Claude Desktop / Claude Code** | MCP (`--web-port 18420 --auto-open-browser`) | AI 直接导入/检索/读章节/写 Obsidian + 浏览器实时同步阅读 UI |
| **Cursor / Windsurf** | MCP (`configs/cursor_and_generic_mcp.json`) | AI 读论文/技术文档 + 浏览器护眼精读 + 一键复制带 `book_id` 提问 |
| **Kimi / Cherry Studio / WorkBuddy / ChatWise** | MCP 或 独立 Web 模式 (`web_server.py`) | 浏览器护眼阅读、划词翻译/双语、一键复制带上下文提示词粘贴互动 |

---

## 快速上手

### 0. 零基础推荐：直接发一段话让你的 AI Agent 自动安装 ✨

在**另一台电脑**上，只要你装着能操作本机的 AI Agent（如 **Antigravity、Claude Code、Cursor、Windsurf、WorkBuddy** 等），直接把下面这段话原样复制发给它即可：

```text
请帮我安装并配置 GitHub 上的通用护眼 AI 阅读器 PaperMind：
仓库地址：https://github.com/sisiheinrich0-maker/papermind-reader

请自动完成以下步骤：
1. 把仓库克隆到我本机合适目录（例如 ~/papermind-reader）；
2. 用 Python 3.10+ 创建虚拟环境（或使用现有环境）安装 requirements.txt 里的依赖（仓库已预构建 dist/app.html，无需重新编译前端）；
3. 根据你当前所处的 AI 客户端环境，自动把 server/main.py 注册为 MCP Server（如果是 Antigravity，直接按 plugin.json 装到 ~/.gemini/config/plugins/papermind-reader/ 并保留 themes/ 护眼主题与 skills/；如果是 Claude / Cursor / WorkBuddy 等客户端，加上参数 --web-port 18420 --auto-open-browser，并把 skills/papermind-reader/SKILL.md 装入技能目录）；
4. 如果你当前不支持配置 MCP，直接帮我启动独立网页版：python server/web_server.py --port 18420 --open；
5. 完成后告诉我怎么打开，并帮我打开阅读器书架验证可用。
```

### 1. 手动安装依赖

```bash
git clone https://github.com/sisiheinrich0-maker/papermind-reader.git
cd papermind-reader
pip install -r requirements.txt
```

> 仓库已预构建 `dist/app.html`，普通用户**无需安装 Node.js** 即可直接运行。

### 2. 模式 A：独立网页伴读（适配 Kimi / ChatGPT / WorkBuddy / 任意 AI）

```bash
python server/web_server.py --port 18420 --open
```

浏览器自动打开 `http://127.0.0.1:18420`。在阅读器里点击 **问 AI / 引用 / 思维导图 / 费曼拷问** 时，会自动把包含书名、页码和上下文的完整提示词复制到剪贴板，直接粘贴给任何 AI 对话即可！

### 3. 模式 B：接入 Claude Desktop / Claude Code / Cursor / WorkBuddy（MCP + 浏览器双联动）

将以下配置添加到对应客户端的 MCP 配置文件中（更多模板见 [`configs/`](configs/)）：

```json
{
  "mcpServers": {
    "papermind-reader": {
      "command": "python",
      "args": [
        "/你的本地路径/papermind-reader/server/main.py",
        "--web-port",
        "18420",
        "--auto-open-browser"
      ]
    }
  }
}
```

配置完成后，你可以直接对 Claude / Cursor / WorkBuddy 说：
- *「把这篇公众号文章导入 PaperMind 阅读器并打开：https://mp.weixin.qq.com/s/...」*
- *「读取当前书的第 3 章，帮我用费曼学习法出 3 道题并把笔记同步到 Obsidian」*

### 4. 模式 C：作为 Antigravity 原生侧边栏插件 + 全局护眼主题

将 `plugin.json`、`server/`、`dist/`、`themes/`、`assets/`、`skills/` 放入 `~/.gemini/config/plugins/papermind-reader/`（Windows 可直接运行 `build_and_sync.ps1`），即可在右侧栏打开，并在 **Themes** 中一键启用 4 套护眼纸张主题。

---

## 暴露的通用 MCP 工具一览

| 工具名 | 功能说明 |
| :--- | :--- |
| `open_reader` | 打开书架、指定书籍/页码，或一键传入 `file_path` / `url` / `text_content` 导入并打开 |
| `import_book` | 导入本地 PDF / EPUB / TXT / Markdown 并建立 FTS5 全文索引 |
| `import_web_article` | 抓取微信公众号或任意网页正文与配图并入库 |
| `import_text_snippet` | 将用户粘贴的文字/Markdown 片段入库精读 |
| `list_books` / `get_book_toc` | 列出书库书籍/文章与完整目录 |
| `read_book_section` | 按需读取指定起始页/章及连续多页正文 |
| `search_book` | 书内全文关键词检索 |
| `save_reading_note` / `list_reading_notes` | 保存/读取结构化读书笔记与高亮，默认同步 Obsidian |
| `sync_notes_to_obsidian` / `configure_reader_settings` | 手动同步或配置 Obsidian 导出目录 |

---

## 本地二次开发

```bash
cd web
npm install
npm run build   # 打包生成单文件 ../dist/app.html
```

## 开源协议

基于 [MIT License](LICENSE) 开源，欢迎 Star、Fork 与 PR！
