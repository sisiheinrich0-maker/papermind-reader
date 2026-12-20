---
name: papermind-reader
description: Universal AI companion reader for PDF/EPUB/TXT/Markdown books, WeChat Official Account & web articles, and pasted text passages. Use to import, search, read sections, answer contextual questions, run Feynman quizzes, build mind maps, manage vocabulary, and sync structured notes & highlights into Obsidian.
---

# PaperMind AI Reader Skill

Works across **Antigravity, Claude Desktop, Claude Code, Cursor, Windsurf, Cherry Studio, Kimi, WorkBuddy**, and any MCP-compatible AI agent.

## Core Workflows

1. **Import & Open Content**
   - **Local book (`.pdf`, `.epub`, `.txt`, `.md`)**: Call `open_reader(file_path=...)` to import, index, and open.
   - **WeChat Official Account / Web URL**: Call `open_reader(url=...)` (or `import_web_article(url=...)`) to fetch clean text + inlined images and open.
   - **Pasted text / snippet**: Call `open_reader(text_content=..., title=...)` (or `import_text_snippet(content=..., title=...)`) to place it in the reader for interactive reading.
   - **Browse / Jump**: Call `open_reader()` to open the bookshelf, or `open_reader(book_id=..., unit_index=...)` to jump to a 0-based page/chapter.

2. **Deep Companion Reading & Q&A**
   - When the user shares a selection, cross-page splice, or multi-page range (carrying `book_id` and `unit_index`), use `read_book_section(book_id, start_unit, count)` to inspect surrounding pages when needed.
   - Use `get_book_toc(book_id)` and `search_book(book_id, query)` for cross-book synthesis.

3. **Obsidian Knowledge Sync**
   - Call `save_reading_note(book_id, title, content, unit_index, unit_label, sync_to_obsidian=True)` to persist summaries, mind maps, or reflections directly to `<obsidian_dir>/<Title>.md` (auto-includes YAML frontmatter, `source:` URL, highlights, annotations, and `## 生词本` table).
   - Call `list_reading_notes(book_id)` to review all highlights & notes before synthesizing a master book review.
   - Call `configure_reader_settings(obsidian_dir=...)` to configure the Obsidian folder.
