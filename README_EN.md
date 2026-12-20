<div align="center">

<img src="assets/logo.svg" width="84" height="84" alt="PaperMind Logo" />

# PaperMind · Universal Eye-Care AI Reader

**Read PDFs, EPUBs, WeChat/Web Articles & Pasted Clips alongside ANY AI Agent — with Eye-Care Paper Themes, Bilingual Reading, Cross-Page Highlighting, and Obsidian Auto-Sync.**

[![License: MIT](https://img.shields.io/badge/License-MIT-amber.svg)](LICENSE)
[![MCP Compatible](https://img.shields.io/badge/Protocol-MCP%20%2B%20MCP%20Apps-blue.svg)](#works-with-every-ai-agent)
[![Python 3.10+](https://img.shields.io/badge/Python-3.10%2B-green.svg)](requirements.txt)

[简体中文](README.md) · **English**

</div>

---

## Why PaperMind?

Reading long PDFs, English books, or WeChat/web essays with AI usually means copy-pasting fragments back and forth, staring at harsh white screens, and losing your highlights across different apps.

**PaperMind** unifies an eye-care book reader with a universal **Model Context Protocol (MCP)** backend + **Standalone Local Web UI**:

- **Works inside Antigravity / MCP Apps hosts** as a native side-pane reader with direct AI chat integration.
- **Works with Claude Desktop, Claude Code, Cursor, Windsurf, Kimi, Cherry Studio, WorkBuddy, or ANY browser** via the built-in `--web-port` HTTP Bridge sharing the exact same SQLite library and Obsidian vault.

---

## Visual Tour

| Bookshelf & 3-in-1 Import Hub | English Bilingual Mode & Instant Dictionary |
| :---: | :---: |
| ![Bookshelf](docs/screenshots/01-bookshelf-import.png) | ![Bilingual Reading](docs/screenshots/02-english-bilingual-translate.png) |

| Eye-Care Green + Vocabulary & Obsidian Sync | Dark Paper + Multi-Page AI Companion & TTS |
| :---: | :---: |
| ![Eye-Care Green](docs/screenshots/03-eyecare-green-vocab.png) | ![Dark Paper](docs/screenshots/04-darkpaper-ai-companion.png) |

---

## Core Features

### 1. All-Format Content Hub
- **Local Books**: PDF (Original Page + Reflow + **Auto Margin Cropping**), EPUB, TXT, Markdown — full-text SQLite FTS5 search.
- **Web & WeChat Official Accounts (`mp.weixin.qq.com`)**: Paste a URL (or WeChat share blurb) to extract clean articles and **inline compressed images locally** (bypassing hotlink & sandbox restrictions).
- **Paste Any Text / Markdown**: Drop any excerpt, essay, or notes straight into the reader for interactive Q&A, translation, and annotation.

### 2. Eye-Care Reading & Typography
- **4 Eye-Care Paper Palettes**: Warm Rice Paper (`暖米纸`), Parchment (`羊皮纸`), Eye-Care Green (`护眼豆沙绿`), and Dark Warm Paper (`夜间暖炭纸`) — plus matching **Antigravity Global UI Themes** in [`themes/`](themes/).
- **12 Curated Reading Fonts**: 6 Chinese typography stacks + **6 dedicated English reading fonts** (*Georgia, Bookerly/Palatino, Garamond, Cambria, Calibri Humanist, Verdana Open*).
- **14px–56px Font Scale** (`+` / `-` shortcuts), PDF zoom up to 300%, adjustable line height, paragraph spacing, page margins, and first-line indent.

### 3. English Reading & Translation Suite
- **Instant Selection Dictionary & Translation**: Phonetics, concise Chinese dictionary definitions, TTS pronunciation, one-click **AI Contextual Translation**, and optional **Auto-Translate on Select**.
- **Paragraph Bilingual Mode**: One-click side-by-side Chinese translations beneath every English paragraph.
- **Dedicated Vocabulary Book**: Saves word + phonetic + meaning + original book sentence context, exports a Markdown table to Obsidian, and launches **AI Contextual Vocab Quizzes**.

### 4. Cross-Page Highlighting, Splicing & Multi-Page AI
- **Paginated ⇄ Continuous Scroll Toggle**: Flip pages horizontally like Kindle, or switch to continuous vertical scroll (including **multi-page PDF continuous feed** for native cross-page drag selection).
- **Cross-Page Splice Basket**: Collect fragments across screens, PDF pages, or chapters and merge them into one highlight, translation, or AI prompt.
- **4-Color Inline Highlights + Annotations**: Rendered directly in both HTML and PDF text layers, clickable to edit reflections, change colors, or jump & pulse-locate from the sidebar.
- **Multi-Page AI Range Picker**: Feed current page, next 2–3 pages, full chapter, or any custom page range (up to 10 pages) directly to AI.

### 5. AI Companion & Obsidian Knowledge Sync
- Built-in **Mind Map (Mermaid)**, **Feynman Quiz Mode**, **Chapter Summary**, and **Master Book Review Synthesis** from all your highlights.
- **Sentence-by-Sentence Audio TTS Mode** with speed control (`0.85x–1.85x`) and auto EN/ZH detection.
- **Automatic Obsidian Sync**: Exports clean `.md` files with YAML frontmatter (including `source:` URL), Callout highlights, annotations, and a `## 生词本` vocabulary table.

---

## Works With Every AI Agent

```mermaid
flowchart LR
    U[User Reading] --> UI["PaperMind Reader UI (dist/app.html)"]
    UI -- "Embedded MCP Apps" --> AGY["Antigravity Side Pane"]
    UI -- "Local HTTP Bridge (:18420)" --> BR["Chrome / Edge / Safari"]
    AGY <--> MCP["PaperMind MCP Server (server/main.py)"]
    BR <--> MCP
    CL["Claude Desktop / Claude Code"] <--> MCP
    CU["Cursor / Windsurf / Kimi / WorkBuddy"] <--> MCP
    MCP <--> DB[("SQLite FTS5 + Books")]
    MCP --> OBS["Obsidian Vault (.md)"]
```

### Quick Start

#### 0. One-Prompt Auto-Install via Any AI Agent (Recommended)

On another computer, simply paste this prompt into your AI Agent (**Antigravity, Claude Code, Cursor, Windsurf, WorkBuddy**, etc.):

```text
Please install and configure PaperMind AI Reader from GitHub:
https://github.com/sisiheinrich0-maker/papermind-reader

Please automate these steps:
1. Clone the repository to a clean local directory (e.g., ~/papermind-reader).
2. Install Python dependencies from requirements.txt (dist/app.html is pre-built, so Node.js is not required).
3. Configure server/main.py as an MCP Server for your host environment (for Antigravity, install as a plugin under ~/.gemini/config/plugins/papermind-reader/ including themes/ and skills/; for Claude / Cursor / WorkBuddy, pass --web-port 18420 --auto-open-browser and register skills/papermind-reader/SKILL.md).
4. If MCP is unavailable in this host, start the standalone web server: python server/web_server.py --port 18420 --open.
5. Verify it launches cleanly and tell me how to open the bookshelf.
```

#### Manual Install

```bash
git clone https://github.com/sisiheinrich0-maker/papermind-reader.git
cd papermind-reader
pip install -r requirements.txt
```

> `dist/app.html` is pre-bundled so you do **not** need Node.js unless you modify the React UI in `web/`.

#### Option 1: Standalone Web Reader + Any AI Agent (Kimi / ChatGPT / WorkBuddy / Browser)

```bash
python server/web_server.py --port 18420 --open
```

Open `http://127.0.0.1:18420`. Clicking **Ask AI / Quote / Mind Map / Feynman Quiz** automatically copies a rich contextual prompt (including `book_id` & page range) ready to paste into Kimi, Claude, ChatGPT, or WorkBuddy.

#### Option 2: Claude Desktop / Claude Code / Cursor / Windsurf / Cherry Studio / WorkBuddy (MCP + Web UI)

Add the following to your MCP config (see templates in [`configs/`](configs/)):

```json
{
  "mcpServers": {
    "papermind-reader": {
      "command": "python",
      "args": [
        "/ABSOLUTE/PATH/TO/papermind-reader/server/main.py",
        "--web-port",
        "18420",
        "--auto-open-browser"
      ]
    }
  }
}
```

Now your AI agent can call `open_reader`, `import_book`, `import_web_article`, `import_text_snippet`, `read_book_section`, `search_book`, `save_reading_note`, `list_reading_notes`, and `sync_notes_to_obsidian`, while your browser displays the live interactive reader!

#### Option 3: Antigravity Native Side-Pane Plugin + Eye-Care Themes

Copy `plugin.json`, `server/`, `dist/`, `themes/`, `assets/`, and `skills/` into `~/.gemini/config/plugins/papermind-reader/` (or run `build_and_sync.ps1`), then apply any of the 4 eye-care themes under **Themes** in Antigravity!

---

## Development

```bash
cd web
npm install
npm run build   # Builds single-file ../dist/app.html
```

## License

[MIT](LICENSE)
