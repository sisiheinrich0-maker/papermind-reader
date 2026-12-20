"""AI Reader MCP App Server for Antigravity.

Provides a side-pane PDF/EPUB/TXT/Markdown e-book reader with two-way AI chat
integration (context attachment, ask-AI selection actions, AI chapter reading &
full-text search) and automatic Obsidian Markdown note syncing.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import shutil
import sys
import uuid
from pathlib import Path
from typing import Any

# Ensure sibling modules are importable regardless of cwd
sys.path.insert(0, str(Path(__file__).resolve().parent))

from mcp import types
from mcp.server.mcpserver import MCPServer

from parsers import SUPPORTED_EXTENSIONS, detect_format, parse_book, render_book_unit
from storage import ReaderStorage, sanitize_filename
from translator import translate_blocks, translate_text
from web_importer import build_clip_article, extract_url_from_input, fetch_web_article, parse_article_json

APP_URI = "ui://ai-reader/app.html"

PANE_META: dict[str, Any] = {
    "ui": {"resourceUri": APP_URI},
    "com.google.antigravity/ui": {
        "entrypoints": [
            {"type": "aux_pane", "title": "AI 阅读器", "hideFloatingComposer": True},
        ]
    },
}

APP_ONLY_META: dict[str, Any] = {"ui": {"visibility": ["app"]}}


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="PaperMind AI Reader MCP App Server")
    parser.add_argument(
        "--data-dir",
        default=os.environ.get("AI_READER_DATA_DIR", str(Path.home() / ".gemini" / "ai-reader-data")),
        help="Persistent directory for SQLite DB and imported books",
    )
    parser.add_argument(
        "--html",
        default=os.environ.get("AI_READER_HTML", str(Path(__file__).resolve().parent.parent / "dist" / "app.html")),
        help="Path to the bundled single-file MCP App HTML",
    )
    parser.add_argument(
        "--web-port",
        type=int,
        default=int(os.environ.get("PAPERMIND_WEB_PORT", "0") or "0"),
        help="Optional local HTTP port to also serve Standalone Web UI for non-MCP-App clients (e.g. Claude/Cursor/Kimi/WorkBuddy)",
    )
    parser.add_argument(
        "--auto-open-browser",
        action="store_true",
        default=os.environ.get("PAPERMIND_AUTO_OPEN_BROWSER", "").lower() in {"1", "true", "yes"},
        help="When --web-port is enabled, automatically open the browser when open_reader is called",
    )
    return parser.parse_args()


ARGS = _parse_args()
STORAGE = ReaderStorage(ARGS.data_dir)
HTML_PATH = Path(ARGS.html)
PENDING_UPLOADS: dict[str, dict[str, Any]] = {}
WEB_SERVER_URL: str | None = None

mcp = MCPServer("ai-reader")


def _ok(text: str, structured: dict[str, Any]) -> types.CallToolResult:
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=text)],
        structured_content=structured,
    )


def _err(message: str) -> types.CallToolResult:
    return types.CallToolResult(
        content=[types.TextContent(type="text", text=f"Error: {message}")],
        structured_content={"error": message},
        is_error=True,
    )


def _import_local_file(file_path: str, original_name: str | None = None) -> dict[str, Any]:
    src = Path(file_path.strip().strip('"').strip("'"))
    if not src.exists() or not src.is_file():
        raise FileNotFoundError(f"找不到文件：{src}")
    ext = src.suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        raise ValueError(f"暂不支持格式 {ext}（支持 PDF / EPUB / TXT / MD）")

    # Reuse if same path already imported and stored file still exists
    if original_name is None:
        existing = STORAGE.find_book_by_path(str(src))
        if existing and Path(existing["storedPath"]).exists():
            return existing

    book_id = uuid.uuid4().hex[:12]
    fmt = detect_format(src)
    safe_stem = sanitize_filename(Path(original_name).stem if original_name else src.stem)
    dest = STORAGE.books_dir / f"{book_id}_{safe_stem}{ext}"
    shutil.copy2(src, dest)

    try:
        parsed = parse_book(dest)
    except Exception:
        if dest.exists():
            dest.unlink(missing_ok=True)
        raise

    title = parsed["title"]
    if original_name and (not title or title == dest.stem):
        title = Path(original_name).stem

    return STORAGE.add_book(
        book_id=book_id,
        title=title,
        author=parsed["author"],
        fmt=fmt,
        original_path=str(src) if original_name is None else original_name,
        stored_path=str(dest),
        total_units=parsed["totalUnits"],
        toc=parsed["toc"],
        cover_data_url=parsed["coverDataUrl"],
        unit_texts=parsed["unitTexts"],
    )


def _save_article_payload(article: dict[str, Any]) -> dict[str, Any]:
    book_id = uuid.uuid4().hex[:12]
    safe_stem = sanitize_filename(article.get("title") or "article")
    dest = STORAGE.books_dir / f"{book_id}_{safe_stem}.article.json"
    dest.write_text(json.dumps(article, ensure_ascii=False), encoding="utf-8")
    try:
        parsed = parse_article_json(str(dest))
    except Exception:
        dest.unlink(missing_ok=True)
        raise
    return STORAGE.add_book(
        book_id=book_id,
        title=parsed["title"],
        author=parsed["author"],
        fmt=parsed["format"],
        original_path=article.get("sourceUrl") or "",
        stored_path=str(dest),
        total_units=parsed["totalUnits"],
        toc=parsed["toc"],
        cover_data_url=parsed["coverDataUrl"],
        unit_texts=parsed["unitTexts"],
    )


def _import_web_url(raw_url: str, force_refresh: bool = False) -> dict[str, Any]:
    url = extract_url_from_input(raw_url)
    if not force_refresh:
        existing = STORAGE.find_book_by_url(url)
        if existing and Path(existing["storedPath"]).exists():
            return existing
    article = fetch_web_article(url)
    # Check canonical redirected URL deduplication too
    if not force_refresh and article.get("sourceUrl") and article["sourceUrl"] != url:
        existing = STORAGE.find_book_by_url(article["sourceUrl"])
        if existing and Path(existing["storedPath"]).exists():
            return existing
    return _save_article_payload(article)


def _import_text_clip(content: str, title: str = "", source_url: str = "", author: str = "") -> dict[str, Any]:
    article = build_clip_article(content=content, title=title, source_url=source_url, author=author)
    return _save_article_payload(article)


# ==================== UI Resource ====================


@mcp.resource(
    APP_URI,
    name="AI Reader App",
    description="Interactive side-pane PDF/EPUB/TXT/Markdown reader UI",
    mime_type="text/html;profile=mcp-app",
    meta={"ui": {"prefersBorder": False}},
)
def reader_app_html() -> str:
    if HTML_PATH.exists():
        return HTML_PATH.read_text(encoding="utf-8")
    return (
        "<!doctype html><html><body style='font-family:sans-serif;padding:24px'>"
        "<h3>AI Reader UI 尚未构建</h3>"
        f"<p>未找到文件：{HTML_PATH}</p>"
        "</body></html>"
    )


# ==================== Entrypoint & Shared Tools ====================


@mcp.tool(
    name="open_reader",
    title="AI 阅读器",
    description=(
        "打开右侧栏 AI 阅读器，可指定 book_id、跳转到指定页码/章节 unit_index（从 0 开始），"
        "或直接传入 file_path 导入本地 PDF/EPUB/TXT/MD，或传入 url 导入公众号/网页文章，"
        "或传入 text_content 导入用户复制粘贴的一段文字/文章并立即打开精读。无参数时打开书架或上次阅读进度。"
    ),
    meta=PANE_META,
)
def open_reader(
    book_id: str | None = None,
    unit_index: int | None = None,
    file_path: str | None = None,
    url: str | None = None,
    text_content: str | None = None,
    title: str | None = None,
    view: str | None = None,
) -> types.CallToolResult:
    try:
        target_book: dict[str, Any] | None = None
        if file_path:
            target_book = _import_local_file(file_path)
            book_id = target_book["id"]
        elif url:
            target_book = _import_web_url(url)
            book_id = target_book["id"]
        elif text_content:
            target_book = _import_text_clip(content=text_content, title=title or "")
            book_id = target_book["id"]

        if book_id:
            target_book = target_book or STORAGE.get_book(book_id, include_toc=False)
            if not target_book:
                return _err(f"未找到书籍 ID: {book_id}")
            if unit_index is not None:
                clamped = max(0, min(max(0, target_book["totalUnits"] - 1), int(unit_index)))
                STORAGE.update_progress(book_id, clamped, 0.0)
                target_book["currentUnit"] = clamped
        else:
            settings = STORAGE.get_settings()
            if view != "library" and settings.get("lastBookId"):
                target_book = STORAGE.get_book(settings["lastBookId"], include_toc=False)

        books_summary = [
            {
                "id": b["id"],
                "title": b["title"],
                "author": b["author"],
                "format": b["format"],
                "totalUnits": b["totalUnits"],
                "currentUnit": b["currentUnit"],
                "noteCount": b["noteCount"],
                "highlightCount": b["highlightCount"],
            }
            for b in STORAGE.list_books(include_cover=False)
        ]

        web_url_hint = ""
        if WEB_SERVER_URL:
            if target_book:
                web_url_hint = f"{WEB_SERVER_URL}/?book={target_book['id']}&unit={target_book['currentUnit']}"
            else:
                web_url_hint = WEB_SERVER_URL
            if ARGS.auto_open_browser:
                import webbrowser

                webbrowser.open(web_url_hint)

        if target_book:
            unit_word = "页" if target_book["format"] == "pdf" else ("节" if target_book["format"] in {"web", "clip"} else "章")
            msg = (
                f"已在阅读器中打开《{target_book['title']}》"
                f"（{target_book['format'].upper()}，第 {target_book['currentUnit'] + 1}/{target_book['totalUnits']} {unit_word}，"
                f"book_id={target_book['id']}）。"
            )
            if web_url_hint:
                msg += f"\n浏览器访问地址：{web_url_hint}"
        else:
            msg = f"已打开 PaperMind AI 阅读器书架，当前共有 {len(books_summary)} 篇内容。"
            if web_url_hint:
                msg += f"\n浏览器访问地址：{web_url_hint}"

        return _ok(
            msg,
            {
                "view": view or ("reader" if target_book else "library"),
                "activeBookId": target_book["id"] if target_book else None,
                "targetUnit": target_book["currentUnit"] if target_book else None,
                "bookCount": len(books_summary),
                "webUrl": web_url_hint or None,
                "settings": STORAGE.get_settings(),
            },
        )
    except Exception as exc:
        return _err(str(exc))


# ==================== Model Tools (AI Reading & Obsidian Notes) ====================


@mcp.tool(
    name="import_book",
    title="导入电子书",
    description="从本地文件路径导入 PDF、EPUB、TXT 或 Markdown 电子书到 AI 阅读器书库并建立全文索引。",
)
def import_book(file_path: str) -> types.CallToolResult:
    try:
        book = _import_local_file(file_path)
        unit_word = "页" if book["format"] == "pdf" else "章"
        summary = (
            f"已导入《{book['title']}》（作者：{book['author'] or '未知'}，"
            f"格式：{book['format'].upper()}，共 {book['totalUnits']} {unit_word}，book_id={book['id']}）。"
            "接下来可调用 open_reader(book_id=...) 在右侧栏打开阅读。"
        )
        return _ok(
            summary,
            {
                "book": {k: v for k, v in book.items() if k != "coverDataUrl"},
            },
        )
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(
    name="import_web_article",
    title="导入网页或公众号文章",
    description=(
        "抓取并导入微信公众号文章（mp.weixin.qq.com）或任意网页文章链接到 AI 阅读器书库，"
        "自动提纯正文与配图并建立全文索引，支持后续划词问 AI、翻译、高亮与同步 Obsidian。"
    ),
)
def import_web_article(url: str, force_refresh: bool = False) -> types.CallToolResult:
    try:
        book = _import_web_url(url, force_refresh=force_refresh)
        summary = (
            f"已导入网页文章《{book['title']}》（来源：{book['author'] or '网页'}，"
            f"共 {book['totalUnits']} 节，book_id={book['id']}）。"
            "接下来可调用 open_reader(book_id=...) 在右侧栏打开阅读。"
        )
        return _ok(
            summary,
            {"book": {k: v for k, v in book.items() if k != "coverDataUrl"}},
        )
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(
    name="import_text_snippet",
    title="导入粘贴的文字片段或文章",
    description=(
        "将用户复制粘贴的一段文字、摘录或 Markdown 文章导入 AI 阅读器书库并建立全文索引，"
        "方便在右侧栏中精读、划词提问、翻译、高亮与整理同步 Obsidian 笔记。"
    ),
)
def import_text_snippet(
    content: str,
    title: str = "",
    source_url: str = "",
    author: str = "",
) -> types.CallToolResult:
    try:
        book = _import_text_clip(content=content, title=title, source_url=source_url, author=author)
        summary = (
            f"已导入文字内容《{book['title']}》（共 {book['totalUnits']} 节，book_id={book['id']}）。"
            "接下来可调用 open_reader(book_id=...) 在右侧栏打开精读。"
        )
        return _ok(
            summary,
            {"book": {k: v for k, v in book.items() if k != "coverDataUrl"}},
        )
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(
    name="list_books",
    title="列出书架书籍",
    description="列出 AI 阅读器书库中已导入的所有书籍、格式、当前阅读进度和笔记数量。",
)
def list_books() -> types.CallToolResult:
    books = STORAGE.list_books(include_cover=False)
    if not books:
        return _ok("书库目前为空。你可以调用 import_book 或让用户在右侧栏拖拽导入 PDF/EPUB。", {"books": []})
    lines = []
    for b in books:
        unit_word = "页" if b["format"] == "pdf" else "章"
        lines.append(
            f"- [{b['id']}] 《{b['title']}》({b['format'].upper()}) "
            f"进度 {b['currentUnit'] + 1}/{b['totalUnits']} {unit_word} | "
            f"笔记 {b['noteCount']} | 高亮 {b['highlightCount']}"
        )
    return _ok("\n".join(lines), {"books": books})


@mcp.tool(
    name="get_book_toc",
    title="获取书籍目录",
    description="获取指定书籍的完整目录（TOC）和每项对应的 unit_index（从 0 开始）。",
)
def get_book_toc(book_id: str) -> types.CallToolResult:
    book = STORAGE.get_book(book_id, include_toc=True)
    if not book:
        return _err(f"未找到书籍 ID: {book_id}")
    toc = book.get("toc", [])
    lines = [f"《{book['title']}》目录（共 {book['totalUnits']} 单元）："]
    for item in toc[:200]:
        indent = "  " * max(0, int(item.get("level", 1)) - 1)
        lines.append(f"{indent}- [unit={item['unitIndex']}] {item['title']}")
    if len(toc) > 200:
        lines.append(f"…（其余 {len(toc) - 200} 项已省略）")
    return _ok("\n".join(lines), {"bookId": book_id, "title": book["title"], "toc": toc})


@mcp.tool(
    name="read_book_section",
    title="读取书籍章节或页面文本",
    description=(
        "按需读取指定书籍从 start_unit（0-based 页码或章节号）开始的 count 个单元正文文本，"
        "用于 AI 讲解、翻译、答疑或整理读书笔记。"
    ),
)
def read_book_section(
    book_id: str,
    start_unit: int = 0,
    count: int = 1,
    max_chars: int = 12000,
) -> types.CallToolResult:
    book = STORAGE.get_book(book_id, include_toc=False)
    if not book:
        return _err(f"未找到书籍 ID: {book_id}")
    total = book["totalUnits"]
    if total <= 0:
        return _err("该书籍没有可读取内容。")

    start = max(0, min(total - 1, int(start_unit)))
    cnt = max(1, min(10, int(count)))
    end = min(total, start + cnt)

    sections: list[dict[str, Any]] = []
    chunks: list[str] = [f"《{book['title']}》（{book['format'].upper()}，共 {total} 单元）"]
    budget = max(1000, min(30000, int(max_chars)))
    used = 0
    truncated = False

    for idx in range(start, end):
        label, txt = STORAGE.get_indexed_unit_text(book_id, idx)
        if not txt:
            rendered = render_book_unit(Path(book["storedPath"]), book["format"], idx, pdf_mode="reflow")
            label = rendered.get("unitLabel", f"单元 {idx + 1}")
            txt = rendered.get("plainText", "")
        remaining = budget - used
        if remaining <= 0:
            truncated = True
            break
        if len(txt) > remaining:
            txt = txt[:remaining] + "\n…（已截断，可分段继续读取）"
            truncated = True
        used += len(txt)
        sections.append({"unitIndex": idx, "unitLabel": label, "text": txt})
        chunks.append(f"\n--- [unit={idx}] {label} ---\n{txt}")

    return _ok(
        "\n".join(chunks),
        {"bookId": book_id, "title": book["title"], "sections": sections, "truncated": truncated},
    )


@mcp.tool(
    name="search_book",
    title="全文检索书籍",
    description="在指定书籍内进行全文关键词检索，返回匹配的页码/章节号及上下文摘录。",
)
def search_book(book_id: str, query: str, limit: int = 8) -> types.CallToolResult:
    book = STORAGE.get_book(book_id, include_toc=False)
    if not book:
        return _err(f"未找到书籍 ID: {book_id}")
    hits = STORAGE.search_book(book_id, query, limit=max(1, min(25, int(limit))))
    if not hits:
        return _ok(f"在《{book['title']}》中未找到“{query}”相关内容。", {"hits": []})
    lines = [f"在《{book['title']}》中找到 {len(hits)} 处关于“{query}”的结果："]
    for h in hits:
        lines.append(f"- [unit={h['unitIndex']}] {h['unitLabel']}: {h['snippet']}")
    return _ok("\n".join(lines), {"bookId": book_id, "query": query, "hits": hits})


@mcp.tool(
    name="save_reading_note",
    title="保存读书笔记并同步到 Obsidian",
    description=(
        "为指定书籍保存一条结构化读书笔记（Markdown 格式），并默认自动同步写入用户配置的 Obsidian 目录。"
    ),
)
def save_reading_note(
    book_id: str,
    title: str,
    content: str,
    unit_index: int | None = None,
    unit_label: str = "",
    sync_to_obsidian: bool = True,
) -> types.CallToolResult:
    book = STORAGE.get_book(book_id, include_toc=False)
    if not book:
        return _err(f"未找到书籍 ID: {book_id}")
    note = STORAGE.save_note(
        book_id=book_id,
        title=title,
        content=content,
        unit_index=unit_index,
        unit_label=unit_label,
        source="ai",
    )
    sync_info = None
    if sync_to_obsidian:
        sync_info = STORAGE.sync_book_to_obsidian(book_id)
        msg = f"已保存笔记《{title}》并同步到 Obsidian：{sync_info['path']}"
    else:
        msg = f"已保存笔记《{title}》（未同步到 Obsidian）。"
    return _ok(msg, {"note": note, "obsidianSync": sync_info})


@mcp.tool(
    name="list_reading_notes",
    title="查看书籍笔记与高亮",
    description="获取指定书籍已保存的所有读书笔记与划词高亮。",
)
def list_reading_notes(book_id: str) -> types.CallToolResult:
    book = STORAGE.get_book(book_id, include_toc=False)
    if not book:
        return _err(f"未找到书籍 ID: {book_id}")
    notes = STORAGE.list_notes(book_id)
    highlights = STORAGE.list_highlights(book_id)
    lines = [f"《{book['title']}》共有 {len(notes)} 条笔记、{len(highlights)} 条高亮："]
    for n in notes:
        lines.append(f"- 笔记 [{n['id']}] {n['title']} ({n['unitLabel'] or '全书'})")
    for h in highlights:
        preview = h["quote"][:80].replace("\n", " ")
        lines.append(f"- 高亮 [{h['id']}] ({h['unitLabel']}) “{preview}”")
    return _ok("\n".join(lines), {"bookId": book_id, "notes": notes, "highlights": highlights})


@mcp.tool(
    name="sync_notes_to_obsidian",
    title="同步读书笔记到 Obsidian",
    description="将指定书籍的所有笔记和划词高亮导出/更新为 Obsidian Markdown 文件（含 YAML Frontmatter 和 Callouts）。",
)
def sync_notes_to_obsidian(book_id: str, custom_dir: str | None = None) -> types.CallToolResult:
    try:
        info = STORAGE.sync_book_to_obsidian(book_id, custom_dir=custom_dir)
        return _ok(
            f"已同步到 Obsidian：{info['path']}（含 {info['noteCount']} 条笔记、{info['highlightCount']} 条高亮）。",
            info,
        )
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(
    name="configure_reader_settings",
    title="配置阅读器与 Obsidian 目录",
    description="查看或修改 AI 阅读器的默认设置（如 Obsidian 读书笔记导出目录 obsidian_dir）。",
)
def configure_reader_settings(obsidian_dir: str | None = None) -> types.CallToolResult:
    if obsidian_dir is not None:
        settings = STORAGE.update_settings(obsidian_dir=obsidian_dir.strip())
        return _ok(f"已更新 Obsidian 笔记目录为：{settings['obsidianDir']}", {"settings": settings})
    settings = STORAGE.get_settings()
    return _ok(f"当前 Obsidian 笔记目录：{settings['obsidianDir']}", {"settings": settings})


# ==================== App-Only Tools (UI <-> Server, hidden from model) ====================


@mcp.tool(name="app_get_state", meta=APP_ONLY_META)
def app_get_state(book_id: str | None = None) -> types.CallToolResult:
    books = STORAGE.list_books(include_cover=True)
    settings = STORAGE.get_settings()
    active_book = STORAGE.get_book(book_id, include_toc=True) if book_id else None
    highlights = STORAGE.list_highlights(book_id) if active_book else []
    notes = STORAGE.list_notes(book_id) if active_book else []
    bookmarks = STORAGE.list_bookmarks(book_id) if active_book else []
    vocabulary = STORAGE.list_vocab(book_id) if active_book else []
    return _ok(
        "ok",
        {
            "books": books,
            "settings": settings,
            "activeBook": active_book,
            "highlights": highlights,
            "notes": notes,
            "bookmarks": bookmarks,
            "vocabulary": vocabulary,
        },
    )


@mcp.tool(name="app_get_unit", meta=APP_ONLY_META)
def app_get_unit(
    book_id: str,
    unit_index: int,
    pdf_mode: str = "page",
    zoom: float = 1.6,
    crop_margins: bool = False,
) -> types.CallToolResult:
    book = STORAGE.get_book(book_id, include_toc=False)
    if not book:
        return _err(f"书籍不存在：{book_id}")
    stored = Path(book["storedPath"])
    if not stored.exists():
        return _err(f"书籍文件已丢失：{stored}")
    try:
        unit = render_book_unit(
            stored,
            book["format"],
            int(unit_index),
            pdf_mode=pdf_mode,
            zoom=float(zoom),
            crop_margins=bool(crop_margins),
        )
        return _ok("ok", unit)
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_save_progress", meta=APP_ONLY_META)
def app_save_progress(book_id: str, unit_index: int, scroll_ratio: float = 0.0) -> types.CallToolResult:
    STORAGE.update_progress(book_id, int(unit_index), float(scroll_ratio))
    return _ok("saved", {"ok": True})


@mcp.tool(name="app_add_highlight", meta=APP_ONLY_META)
def app_add_highlight(
    book_id: str,
    unit_index: int,
    unit_label: str,
    quote: str,
    note: str = "",
    color: str = "amber",
    end_unit_index: int | None = None,
    segments_json: str = "[]",
) -> types.CallToolResult:
    try:
        try:
            segs = json.loads(segments_json) if segments_json else []
            if not isinstance(segs, list):
                segs = []
        except Exception:
            segs = []
        hl = STORAGE.add_highlight(
            book_id,
            int(unit_index),
            unit_label,
            quote,
            note,
            color,
            end_unit_index=int(end_unit_index) if end_unit_index is not None else None,
            segments=segs,
        )
        sync_info = STORAGE.sync_book_to_obsidian(book_id)
        return _ok("ok", {"highlight": hl, "obsidianSync": sync_info})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_update_highlight_color", meta=APP_ONLY_META)
def app_update_highlight_color(highlight_id: str, color: str) -> types.CallToolResult:
    book_id = STORAGE.update_highlight_color(highlight_id, color)
    sync_info = STORAGE.sync_book_to_obsidian(book_id) if book_id else None
    return _ok("ok", {"updated": bool(book_id), "obsidianSync": sync_info})


@mcp.tool(name="app_update_highlight", meta=APP_ONLY_META)
def app_update_highlight(
    highlight_id: str,
    color: str | None = None,
    note: str | None = None,
) -> types.CallToolResult:
    book_id = STORAGE.update_highlight(highlight_id, color=color, note=note)
    sync_info = STORAGE.sync_book_to_obsidian(book_id) if book_id else None
    return _ok("ok", {"updated": bool(book_id), "obsidianSync": sync_info})


@mcp.tool(name="app_add_bookmark", meta=APP_ONLY_META)
def app_add_bookmark(
    book_id: str,
    unit_index: int,
    sub_ratio: float = 0.0,
    unit_label: str = "",
    excerpt: str = "",
) -> types.CallToolResult:
    try:
        bm = STORAGE.add_bookmark(book_id, int(unit_index), float(sub_ratio), unit_label, excerpt)
        return _ok("ok", {"bookmark": bm})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_delete_bookmark", meta=APP_ONLY_META)
def app_delete_bookmark(bookmark_id: str) -> types.CallToolResult:
    ok = STORAGE.delete_bookmark(bookmark_id)
    return _ok("ok", {"deleted": ok})


@mcp.tool(name="app_add_vocab", meta=APP_ONLY_META)
def app_add_vocab(
    book_id: str,
    word: str,
    phonetic: str = "",
    meaning: str = "",
    context_sentence: str = "",
    unit_index: int = 0,
    unit_label: str = "",
) -> types.CallToolResult:
    try:
        item = STORAGE.add_vocab(
            book_id=book_id,
            word=word,
            phonetic=phonetic,
            meaning=meaning,
            context_sentence=context_sentence,
            unit_index=int(unit_index),
            unit_label=unit_label,
        )
        sync_info = STORAGE.sync_book_to_obsidian(book_id)
        return _ok("ok", {"vocab": item, "obsidianSync": sync_info})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_delete_vocab", meta=APP_ONLY_META)
def app_delete_vocab(vocab_id: str) -> types.CallToolResult:
    book_id = STORAGE.delete_vocab(vocab_id)
    sync_info = STORAGE.sync_book_to_obsidian(book_id) if book_id else None
    return _ok("ok", {"deleted": bool(book_id), "obsidianSync": sync_info})


@mcp.tool(name="app_get_unit_range", meta=APP_ONLY_META)
def app_get_unit_range(
    book_id: str,
    start_unit: int,
    end_unit: int,
    max_chars: int = 16000,
) -> types.CallToolResult:
    book = STORAGE.get_book(book_id, include_toc=False)
    if not book:
        return _err(f"书籍不存在：{book_id}")
    total = book["totalUnits"]
    if total <= 0:
        return _err("该书籍没有可读取内容。")

    s = max(0, min(total - 1, int(start_unit)))
    e = max(s, min(total - 1, int(end_unit)))
    # Cap to at most 10 units per request to stay responsive and within context limits
    e = min(e, s + 9)
    budget = max(1500, min(30000, int(max_chars)))

    sections: list[dict[str, Any]] = []
    combined_parts: list[str] = []
    used = 0
    truncated = False
    stored = Path(book["storedPath"])

    for idx in range(s, e + 1):
        label, txt = STORAGE.get_indexed_unit_text(book_id, idx)
        if not txt and stored.exists():
            rendered = render_book_unit(stored, book["format"], idx, pdf_mode="reflow")
            label = rendered.get("unitLabel", f"单元 {idx + 1}")
            txt = rendered.get("plainText", "")
        remaining = budget - used
        if remaining <= 0:
            truncated = True
            break
        if len(txt) > remaining:
            txt = txt[:remaining] + "\n…（已截断）"
            truncated = True
        used += len(txt)
        unit_label = label or (f"第 {idx + 1} 页" if book["format"] == "pdf" else f"第 {idx + 1} 章")
        sections.append({"unitIndex": idx, "unitLabel": unit_label, "text": txt})
        combined_parts.append(f"--- [{unit_label}] ---\n{txt}")

    unit_word = "页" if book["format"] == "pdf" else "章"
    range_label = (
        f"第 {s + 1} {unit_word}"
        if s == e
        else f"第 {s + 1}–{e + 1} {unit_word}"
    )

    return _ok(
        "ok",
        {
            "bookId": book_id,
            "startUnit": s,
            "endUnit": e,
            "rangeLabel": range_label,
            "combinedText": "\n\n".join(combined_parts),
            "sections": sections,
            "truncated": truncated,
        },
    )


@mcp.tool(name="app_delete_highlight", meta=APP_ONLY_META)
def app_delete_highlight(highlight_id: str) -> types.CallToolResult:
    book_id = STORAGE.delete_highlight(highlight_id)
    sync_info = STORAGE.sync_book_to_obsidian(book_id) if book_id else None
    return _ok("ok", {"deleted": bool(book_id), "obsidianSync": sync_info})


@mcp.tool(name="app_save_note", meta=APP_ONLY_META)
def app_save_note(
    book_id: str,
    title: str,
    content: str,
    unit_index: int | None = None,
    unit_label: str = "",
    note_id: str | None = None,
) -> types.CallToolResult:
    try:
        note = STORAGE.save_note(
            book_id=book_id,
            title=title,
            content=content,
            unit_index=unit_index,
            unit_label=unit_label,
            source="user",
            note_id=note_id,
        )
        sync_info = STORAGE.sync_book_to_obsidian(book_id)
        return _ok("ok", {"note": note, "obsidianSync": sync_info})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_delete_note", meta=APP_ONLY_META)
def app_delete_note(note_id: str) -> types.CallToolResult:
    book_id = STORAGE.delete_note(note_id)
    sync_info = STORAGE.sync_book_to_obsidian(book_id) if book_id else None
    return _ok("ok", {"deleted": bool(book_id), "obsidianSync": sync_info})


@mcp.tool(name="app_search_book", meta=APP_ONLY_META)
def app_search_book(book_id: str, query: str) -> types.CallToolResult:
    hits = STORAGE.search_book(book_id, query, limit=20)
    return _ok("ok", {"hits": hits})


@mcp.tool(name="app_import_book_path", meta=APP_ONLY_META)
def app_import_book_path(file_path: str) -> types.CallToolResult:
    try:
        book = _import_local_file(file_path)
        return _ok("ok", {"book": book})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_import_url", meta=APP_ONLY_META)
def app_import_url(url: str, force_refresh: bool = False) -> types.CallToolResult:
    try:
        book = _import_web_url(url, force_refresh=force_refresh)
        return _ok("ok", {"book": book})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_import_text", meta=APP_ONLY_META)
def app_import_text(
    content: str,
    title: str = "",
    source_url: str = "",
) -> types.CallToolResult:
    try:
        book = _import_text_clip(content=content, title=title, source_url=source_url)
        return _ok("ok", {"book": book})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_upload_start", meta=APP_ONLY_META)
def app_upload_start(filename: str) -> types.CallToolResult:
    ext = Path(filename).suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        return _err(f"暂不支持格式 {ext}（支持 PDF / EPUB / TXT / MD）")
    upload_id = uuid.uuid4().hex[:12]
    tmp_path = STORAGE.uploads_dir / f"{upload_id}{ext}"
    tmp_path.write_bytes(b"")
    PENDING_UPLOADS[upload_id] = {"filename": filename, "path": tmp_path}
    return _ok("ok", {"uploadId": upload_id})


@mcp.tool(name="app_upload_chunk", meta=APP_ONLY_META)
def app_upload_chunk(upload_id: str, chunk_b64: str) -> types.CallToolResult:
    entry = PENDING_UPLOADS.get(upload_id)
    if not entry:
        return _err("上传会话不存在或已过期")
    try:
        raw = base64.b64decode(chunk_b64)
        with open(entry["path"], "ab") as f:
            f.write(raw)
        return _ok("ok", {"bytes": len(raw)})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_upload_finish", meta=APP_ONLY_META)
def app_upload_finish(upload_id: str) -> types.CallToolResult:
    entry = PENDING_UPLOADS.pop(upload_id, None)
    if not entry:
        return _err("上传会话不存在")
    tmp_path: Path = entry["path"]
    try:
        book = _import_local_file(str(tmp_path), original_name=entry["filename"])
        return _ok("ok", {"book": book})
    except Exception as exc:
        return _err(str(exc))
    finally:
        tmp_path.unlink(missing_ok=True)


@mcp.tool(name="app_delete_book", meta=APP_ONLY_META)
def app_delete_book(book_id: str) -> types.CallToolResult:
    ok = STORAGE.delete_book(book_id)
    return _ok("ok", {"deleted": ok})


@mcp.tool(name="app_update_settings", meta=APP_ONLY_META)
def app_update_settings(
    obsidian_dir: str | None = None,
    font_size: int | None = None,
    line_height: float | None = None,
    font_family: str | None = None,
    paper_theme: str | None = None,
    pdf_view_mode: str | None = None,
    pdf_crop_margins: bool | None = None,
    reading_layout: str | None = None,
    page_margin: str | None = None,
    para_spacing: float | None = None,
    first_line_indent: bool | None = None,
    auto_translate: bool | None = None,
) -> types.CallToolResult:
    settings = STORAGE.update_settings(
        obsidian_dir=obsidian_dir,
        font_size=font_size,
        line_height=line_height,
        font_family=font_family,
        paper_theme=paper_theme,
        pdf_view_mode=pdf_view_mode,
        pdf_crop_margins=pdf_crop_margins,
        reading_layout=reading_layout,
        page_margin=page_margin,
        para_spacing=para_spacing,
        first_line_indent=first_line_indent,
        auto_translate=auto_translate,
    )
    return _ok("ok", {"settings": settings})


@mcp.tool(name="app_translate_text", meta=APP_ONLY_META)
def app_translate_text(text: str, target_lang: str = "auto") -> types.CallToolResult:
    try:
        res = translate_text(text, target_lang=target_lang)
        return _ok("ok", res)
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_translate_blocks", meta=APP_ONLY_META)
def app_translate_blocks(texts: list[str], target_lang: str = "zh-CN") -> types.CallToolResult:
    try:
        translated = translate_blocks(texts[:40], target_lang=target_lang)
        return _ok("ok", {"translations": translated})
    except Exception as exc:
        return _err(str(exc))


@mcp.tool(name="app_sync_obsidian", meta=APP_ONLY_META)
def app_sync_obsidian(book_id: str) -> types.CallToolResult:
    try:
        info = STORAGE.sync_book_to_obsidian(book_id)
        return _ok("ok", info)
    except Exception as exc:
        return _err(str(exc))


def get_http_tool_registry() -> dict[str, Any]:
    """Expose all app_* handlers for the standalone HTTP Web Bridge."""
    return {
        "app_get_state": app_get_state,
        "app_get_unit": app_get_unit,
        "app_save_progress": app_save_progress,
        "app_add_highlight": app_add_highlight,
        "app_update_highlight": app_update_highlight,
        "app_update_highlight_color": app_update_highlight_color,
        "app_delete_highlight": app_delete_highlight,
        "app_add_bookmark": app_add_bookmark,
        "app_delete_bookmark": app_delete_bookmark,
        "app_add_vocab": app_add_vocab,
        "app_delete_vocab": app_delete_vocab,
        "app_get_unit_range": app_get_unit_range,
        "app_save_note": app_save_note,
        "app_delete_note": app_delete_note,
        "app_search_book": app_search_book,
        "app_import_book_path": app_import_book_path,
        "app_import_url": app_import_url,
        "app_import_text": app_import_text,
        "app_upload_start": app_upload_start,
        "app_upload_chunk": app_upload_chunk,
        "app_upload_finish": app_upload_finish,
        "app_delete_book": app_delete_book,
        "app_update_settings": app_update_settings,
        "app_translate_text": app_translate_text,
        "app_translate_blocks": app_translate_blocks,
        "app_sync_obsidian": app_sync_obsidian,
    }


if __name__ == "__main__":
    if ARGS.web_port and ARGS.web_port > 0:
        from web_server import start_web_server_background

        started = start_web_server_background(
            html_path=HTML_PATH,
            tool_registry=get_http_tool_registry(),
            port=ARGS.web_port,
        )
        if started:
            _, WEB_SERVER_URL = started
    mcp.run(transport="stdio")
