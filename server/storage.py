"""SQLite persistence, FTS5 full-text search, and Obsidian Markdown sync for AI Reader."""

from __future__ import annotations

import json
import os
import re
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator


def detect_default_obsidian_dir() -> str:
    """Auto-detect an active Obsidian vault on Windows/macOS/Linux, fallback to Desktop/gemini."""
    candidates: list[Path] = []
    appdata = os.environ.get("APPDATA")
    if appdata:
        candidates.append(Path(appdata) / "obsidian" / "obsidian.json")
    home = Path.home()
    candidates.append(home / "Library" / "Application Support" / "obsidian" / "obsidian.json")
    candidates.append(home / ".config" / "obsidian" / "obsidian.json")

    for cfg_path in candidates:
        if cfg_path.exists():
            try:
                data = json.loads(cfg_path.read_text(encoding="utf-8"))
                vaults = data.get("vaults", {})
                # Prefer currently open vault, otherwise most recent ts
                ranked = sorted(
                    vaults.values(),
                    key=lambda v: (1 if v.get("open") else 0, int(v.get("ts", 0))),
                    reverse=True,
                )
                for v in ranked:
                    vp = v.get("path")
                    if vp and Path(vp).exists():
                        return str(Path(vp) / "Reading Notes")
            except Exception:
                pass

    return str(Path.home() / "Documents" / "PaperMind-Notes")


def sanitize_filename(name: str) -> str:
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip().strip(".")
    return (cleaned or "Untitled Book")[:120]


class ReaderStorage:
    def __init__(self, data_dir: str | Path) -> None:
        self.data_dir = Path(data_dir)
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.books_dir = self.data_dir / "books"
        self.books_dir.mkdir(parents=True, exist_ok=True)
        self.uploads_dir = self.data_dir / "uploads"
        self.uploads_dir.mkdir(parents=True, exist_ok=True)
        self.db_path = self.data_dir / "reader.db"
        self._init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(self.db_path, timeout=15)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA foreign_keys=ON;")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS books (
                    id TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    author TEXT NOT NULL DEFAULT '',
                    format TEXT NOT NULL,
                    original_path TEXT NOT NULL DEFAULT '',
                    stored_path TEXT NOT NULL,
                    total_units INTEGER NOT NULL DEFAULT 0,
                    current_unit INTEGER NOT NULL DEFAULT 0,
                    scroll_ratio REAL NOT NULL DEFAULT 0.0,
                    toc_json TEXT NOT NULL DEFAULT '[]',
                    cover_data_url TEXT NOT NULL DEFAULT '',
                    added_at REAL NOT NULL,
                    last_opened_at REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS highlights (
                    id TEXT PRIMARY KEY,
                    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                    unit_index INTEGER NOT NULL,
                    end_unit_index INTEGER,
                    unit_label TEXT NOT NULL DEFAULT '',
                    quote TEXT NOT NULL,
                    note TEXT NOT NULL DEFAULT '',
                    color TEXT NOT NULL DEFAULT 'amber',
                    segments_json TEXT NOT NULL DEFAULT '[]',
                    created_at REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS notes (
                    id TEXT PRIMARY KEY,
                    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                    unit_index INTEGER,
                    unit_label TEXT NOT NULL DEFAULT '',
                    title TEXT NOT NULL,
                    content TEXT NOT NULL,
                    source TEXT NOT NULL DEFAULT 'ai',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS bookmarks (
                    id TEXT PRIMARY KEY,
                    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                    unit_index INTEGER NOT NULL,
                    sub_ratio REAL NOT NULL DEFAULT 0.0,
                    unit_label TEXT NOT NULL DEFAULT '',
                    excerpt TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL
                );

                CREATE TABLE IF NOT EXISTS vocabulary (
                    id TEXT PRIMARY KEY,
                    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
                    word TEXT NOT NULL,
                    phonetic TEXT NOT NULL DEFAULT '',
                    meaning TEXT NOT NULL DEFAULT '',
                    context_sentence TEXT NOT NULL DEFAULT '',
                    unit_index INTEGER NOT NULL DEFAULT 0,
                    unit_label TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL
                );

                CREATE VIRTUAL TABLE IF NOT EXISTS book_fts USING fts5(
                    book_id UNINDEXED,
                    unit_index UNINDEXED,
                    unit_label,
                    content,
                    tokenize='unicode61'
                );
                """
            )
            # Safe migration for existing databases: add end_unit_index & segments_json to highlights
            hl_cols = {r["name"] for r in conn.execute("PRAGMA table_info(highlights)").fetchall()}
            if "end_unit_index" not in hl_cols:
                conn.execute("ALTER TABLE highlights ADD COLUMN end_unit_index INTEGER")
            if "segments_json" not in hl_cols:
                conn.execute("ALTER TABLE highlights ADD COLUMN segments_json TEXT NOT NULL DEFAULT '[]'")

            # Initialize default settings if missing
            defaults = {
                "obsidian_dir": detect_default_obsidian_dir(),
                "font_size": "18",
                "line_height": "1.75",
                "font_family": "serif",
                "paper_theme": "paper",
                "pdf_view_mode": "page",
                "pdf_crop_margins": "false",
                "reading_layout": "paginated",
                "page_margin": "normal",
                "para_spacing": "0.8",
                "first_line_indent": "false",
                "auto_translate": "false",
                "last_book_id": "",
            }
            for k, v in defaults.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings(key, value) VALUES (?, ?)",
                    (k, v),
                )

    # ---------- Settings ----------

    def get_settings(self) -> dict[str, Any]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM settings").fetchall()
        raw = {r["key"]: r["value"] for r in rows}
        return {
            "obsidianDir": raw.get("obsidian_dir", detect_default_obsidian_dir()),
            "fontSize": int(raw.get("font_size", "18")),
            "lineHeight": float(raw.get("line_height", "1.75")),
            "fontFamily": raw.get("font_family", "serif"),
            "paperTheme": raw.get("paper_theme", "paper"),
            "pdfViewMode": raw.get("pdf_view_mode", "page"),
            "pdfCropMargins": raw.get("pdf_crop_margins", "false").lower() == "true",
            "readingLayout": raw.get("reading_layout", "paginated"),
            "pageMargin": raw.get("page_margin", "normal"),
            "paraSpacing": float(raw.get("para_spacing", "0.8")),
            "firstLineIndent": raw.get("first_line_indent", "false").lower() == "true",
            "autoTranslate": raw.get("auto_translate", "false").lower() == "true",
            "lastBookId": raw.get("last_book_id", ""),
        }

    def update_settings(self, **kwargs: Any) -> dict[str, Any]:
        mapping = {
            "obsidian_dir": "obsidian_dir",
            "font_size": "font_size",
            "line_height": "line_height",
            "font_family": "font_family",
            "paper_theme": "paper_theme",
            "pdf_view_mode": "pdf_view_mode",
            "pdf_crop_margins": "pdf_crop_margins",
            "reading_layout": "reading_layout",
            "page_margin": "page_margin",
            "para_spacing": "para_spacing",
            "first_line_indent": "first_line_indent",
            "auto_translate": "auto_translate",
            "last_book_id": "last_book_id",
        }
        with self._connect() as conn:
            for py_key, db_key in mapping.items():
                if py_key in kwargs and kwargs[py_key] is not None:
                    val = kwargs[py_key]
                    if isinstance(val, bool):
                        val_str = "true" if val else "false"
                    else:
                        val_str = str(val)
                    conn.execute(
                        "INSERT INTO settings(key, value) VALUES (?, ?) "
                        "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                        (db_key, val_str),
                    )
        return self.get_settings()

    # ---------- Books ----------

    def add_book(
        self,
        *,
        book_id: str,
        title: str,
        author: str,
        fmt: str,
        original_path: str,
        stored_path: str,
        total_units: int,
        toc: list[dict[str, Any]],
        cover_data_url: str,
        unit_texts: list[tuple[int, str, str]],
    ) -> dict[str, Any]:
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO books(
                    id, title, author, format, original_path, stored_path,
                    total_units, current_unit, scroll_ratio, toc_json, cover_data_url,
                    added_at, last_opened_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0.0, ?, ?, ?, ?)
                """,
                (
                    book_id,
                    title,
                    author,
                    fmt,
                    original_path,
                    stored_path,
                    total_units,
                    json.dumps(toc, ensure_ascii=False),
                    cover_data_url,
                    now,
                    now,
                ),
            )
            conn.execute("DELETE FROM book_fts WHERE book_id = ?", (book_id,))
            conn.executemany(
                "INSERT INTO book_fts(book_id, unit_index, unit_label, content) VALUES (?, ?, ?, ?)",
                [(book_id, idx, label, text) for idx, label, text in unit_texts],
            )
            conn.execute(
                "INSERT INTO settings(key, value) VALUES ('last_book_id', ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (book_id,),
            )
        return self.get_book(book_id)  # type: ignore[return-value]

    def _row_to_book(self, row: sqlite3.Row, include_toc: bool = False, include_cover: bool = True) -> dict[str, Any]:
        d: dict[str, Any] = {
            "id": row["id"],
            "title": row["title"],
            "author": row["author"],
            "format": row["format"],
            "originalPath": row["original_path"],
            "storedPath": row["stored_path"],
            "totalUnits": row["total_units"],
            "currentUnit": row["current_unit"],
            "scrollRatio": row["scroll_ratio"],
            "addedAt": row["added_at"],
            "lastOpenedAt": row["last_opened_at"],
        }
        if include_cover:
            d["coverDataUrl"] = row["cover_data_url"]
        if include_toc:
            try:
                d["toc"] = json.loads(row["toc_json"] or "[]")
            except Exception:
                d["toc"] = []
        return d

    def list_books(self, include_cover: bool = True) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT b.*,
                    (SELECT COUNT(*) FROM highlights h WHERE h.book_id = b.id) AS highlight_count,
                    (SELECT COUNT(*) FROM notes n WHERE n.book_id = b.id) AS note_count
                FROM books b
                ORDER BY b.last_opened_at DESC
                """
            ).fetchall()
        out = []
        for r in rows:
            item = self._row_to_book(r, include_toc=False, include_cover=include_cover)
            item["highlightCount"] = r["highlight_count"]
            item["noteCount"] = r["note_count"]
            out.append(item)
        return out

    def get_book(self, book_id: str, include_toc: bool = True) -> dict[str, Any] | None:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM books WHERE id = ?", (book_id,)).fetchone()
        if not row:
            return None
        return self._row_to_book(row, include_toc=include_toc, include_cover=True)

    def find_book_by_path(self, file_path: str) -> dict[str, Any] | None:
        norm = os.path.normcase(os.path.abspath(file_path))
        with self._connect() as conn:
            rows = conn.execute("SELECT * FROM books").fetchall()
        for r in rows:
            orig = r["original_path"] or ""
            if orig and not orig.startswith(("http://", "https://")) and os.path.normcase(os.path.abspath(orig)) == norm:
                return self._row_to_book(r, include_toc=True, include_cover=True)
        return None

    def find_book_by_url(self, url: str) -> dict[str, Any] | None:
        target = (url or "").strip()
        if not target:
            return None
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM books WHERE original_path = ? ORDER BY last_opened_at DESC LIMIT 1",
                (target,),
            ).fetchone()
        if not row:
            return None
        return self._row_to_book(row, include_toc=True, include_cover=True)

    def update_progress(self, book_id: str, unit_index: int, scroll_ratio: float = 0.0) -> None:
        now = time.time()
        with self._connect() as conn:
            conn.execute(
                "UPDATE books SET current_unit = ?, scroll_ratio = ?, last_opened_at = ? WHERE id = ?",
                (max(0, unit_index), max(0.0, min(1.0, scroll_ratio)), now, book_id),
            )
            conn.execute(
                "INSERT INTO settings(key, value) VALUES ('last_book_id', ?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                (book_id,),
            )

    def delete_book(self, book_id: str) -> bool:
        book = self.get_book(book_id, include_toc=False)
        if not book:
            return False
        with self._connect() as conn:
            conn.execute("DELETE FROM book_fts WHERE book_id = ?", (book_id,))
            conn.execute("DELETE FROM books WHERE id = ?", (book_id,))
            conn.execute(
                "UPDATE settings SET value = '' WHERE key = 'last_book_id' AND value = ?",
                (book_id,),
            )
        stored = Path(book["storedPath"])
        if stored.exists() and self.books_dir in stored.parents:
            try:
                stored.unlink()
            except Exception:
                pass
        return True

    # ---------- Full-Text Search ----------

    def search_book(self, book_id: str, query: str, limit: int = 10) -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return []
        results: list[dict[str, Any]] = []
        with self._connect() as conn:
            # First try FTS5 match (quoted phrase / tokens)
            safe_tokens = [tok.replace('"', "") for tok in re.split(r"\s+", q) if tok.strip()]
            fts_query = " AND ".join(f'"{t}"' for t in safe_tokens) if safe_tokens else f'"{q}"'
            try:
                rows = conn.execute(
                    """
                    SELECT unit_index, unit_label,
                           snippet(book_fts, 3, '【', '】', '…', 24) AS snippet
                    FROM book_fts
                    WHERE book_id = ? AND book_fts MATCH ?
                    LIMIT ?
                    """,
                    (book_id, fts_query, limit),
                ).fetchall()
                for r in rows:
                    results.append(
                        {
                            "unitIndex": r["unit_index"],
                            "unitLabel": r["unit_label"],
                            "snippet": r["snippet"],
                        }
                    )
            except sqlite3.OperationalError:
                pass

            # Fallback substring search (great for Chinese phrases where unicode61 may not split words)
            if not results:
                like_pat = f"%{q}%"
                rows = conn.execute(
                    """
                    SELECT unit_index, unit_label, content
                    FROM book_fts
                    WHERE book_id = ? AND content LIKE ?
                    LIMIT ?
                    """,
                    (book_id, like_pat, limit),
                ).fetchall()
                for r in rows:
                    text = r["content"] or ""
                    pos = text.lower().find(q.lower())
                    if pos >= 0:
                        start = max(0, pos - 60)
                        end = min(len(text), pos + len(q) + 90)
                        prefix = "…" if start > 0 else ""
                        suffix = "…" if end < len(text) else ""
                        snippet = (
                            prefix
                            + text[start:pos]
                            + "【"
                            + text[pos : pos + len(q)]
                            + "】"
                            + text[pos + len(q) : end]
                            + suffix
                        )
                    else:
                        snippet = text[:160]
                    results.append(
                        {
                            "unitIndex": r["unit_index"],
                            "unitLabel": r["unit_label"],
                            "snippet": snippet.replace("\n", " "),
                        }
                    )
        return results

    def get_indexed_unit_text(self, book_id: str, unit_index: int) -> tuple[str, str]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT unit_label, content FROM book_fts WHERE book_id = ? AND unit_index = ? LIMIT 1",
                (book_id, unit_index),
            ).fetchone()
        if not row:
            return ("", "")
        return (row["unit_label"] or "", row["content"] or "")

    # ---------- Highlights ----------

    def add_highlight(
        self,
        book_id: str,
        unit_index: int,
        unit_label: str,
        quote: str,
        note: str = "",
        color: str = "amber",
        end_unit_index: int | None = None,
        segments: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        hid = uuid.uuid4().hex[:12]
        now = time.time()
        end_idx = unit_index if end_unit_index is None else int(end_unit_index)
        clean_segments = segments if isinstance(segments, list) else []
        segments_json = json.dumps(clean_segments, ensure_ascii=False)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO highlights(
                    id, book_id, unit_index, end_unit_index, unit_label, quote, note, color, segments_json, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    hid,
                    book_id,
                    unit_index,
                    end_idx,
                    unit_label,
                    quote.strip(),
                    note.strip(),
                    color,
                    segments_json,
                    now,
                ),
            )
        return {
            "id": hid,
            "bookId": book_id,
            "unitIndex": unit_index,
            "endUnitIndex": end_idx,
            "unitLabel": unit_label,
            "quote": quote.strip(),
            "note": note.strip(),
            "color": color,
            "segments": clean_segments,
            "createdAt": now,
        }

    def list_highlights(self, book_id: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM highlights WHERE book_id = ? ORDER BY unit_index ASC, created_at DESC",
                (book_id,),
            ).fetchall()
        out: list[dict[str, Any]] = []
        for r in rows:
            try:
                segs = json.loads(r["segments_json"] or "[]")
                if not isinstance(segs, list):
                    segs = []
            except Exception:
                segs = []
            end_idx = r["end_unit_index"] if r["end_unit_index"] is not None else r["unit_index"]
            out.append(
                {
                    "id": r["id"],
                    "bookId": r["book_id"],
                    "unitIndex": r["unit_index"],
                    "endUnitIndex": end_idx,
                    "unitLabel": r["unit_label"],
                    "quote": r["quote"],
                    "note": r["note"],
                    "color": r["color"],
                    "segments": segs,
                    "createdAt": r["created_at"],
                }
            )
        return out

    def update_highlight_color(self, highlight_id: str, color: str) -> str | None:
        return self.update_highlight(highlight_id, color=color)

    def update_highlight(
        self,
        highlight_id: str,
        color: str | None = None,
        note: str | None = None,
    ) -> str | None:
        with self._connect() as conn:
            row = conn.execute("SELECT book_id FROM highlights WHERE id = ?", (highlight_id,)).fetchone()
            if not row:
                return None
            if color is not None and note is not None:
                conn.execute(
                    "UPDATE highlights SET color = ?, note = ? WHERE id = ?",
                    (color, note.strip(), highlight_id),
                )
            elif color is not None:
                conn.execute("UPDATE highlights SET color = ? WHERE id = ?", (color, highlight_id))
            elif note is not None:
                conn.execute("UPDATE highlights SET note = ? WHERE id = ?", (note.strip(), highlight_id))
            return row["book_id"]

    # ---------- Bookmarks ----------

    def add_bookmark(
        self,
        book_id: str,
        unit_index: int,
        sub_ratio: float = 0.0,
        unit_label: str = "",
        excerpt: str = "",
    ) -> dict[str, Any]:
        bid = uuid.uuid4().hex[:12]
        now = time.time()
        ratio = max(0.0, min(1.0, float(sub_ratio)))
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO bookmarks(id, book_id, unit_index, sub_ratio, unit_label, excerpt, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (bid, book_id, int(unit_index), ratio, unit_label.strip(), excerpt.strip()[:240], now),
            )
        return {
            "id": bid,
            "bookId": book_id,
            "unitIndex": int(unit_index),
            "subRatio": ratio,
            "unitLabel": unit_label.strip(),
            "excerpt": excerpt.strip()[:240],
            "createdAt": now,
        }

    def list_bookmarks(self, book_id: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM bookmarks WHERE book_id = ? ORDER BY unit_index ASC, sub_ratio ASC, created_at DESC",
                (book_id,),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "bookId": r["book_id"],
                "unitIndex": r["unit_index"],
                "subRatio": r["sub_ratio"],
                "unitLabel": r["unit_label"],
                "excerpt": r["excerpt"],
                "createdAt": r["created_at"],
            }
            for r in rows
        ]

    def delete_bookmark(self, bookmark_id: str) -> bool:
        with self._connect() as conn:
            cur = conn.execute("DELETE FROM bookmarks WHERE id = ?", (bookmark_id,))
            return cur.rowcount > 0

    # ---------- Vocabulary Book ----------

    def add_vocab(
        self,
        book_id: str,
        word: str,
        phonetic: str = "",
        meaning: str = "",
        context_sentence: str = "",
        unit_index: int = 0,
        unit_label: str = "",
    ) -> dict[str, Any]:
        clean_word = word.strip()[:120]
        now = time.time()
        with self._connect() as conn:
            # Upsert same word (case-insensitive) within the same book
            existing = conn.execute(
                "SELECT id FROM vocabulary WHERE book_id = ? AND lower(word) = lower(?) LIMIT 1",
                (book_id, clean_word),
            ).fetchone()
            if existing:
                vid = existing["id"]
                conn.execute(
                    """
                    UPDATE vocabulary
                    SET phonetic = ?, meaning = ?, context_sentence = ?, unit_index = ?, unit_label = ?, created_at = ?
                    WHERE id = ?
                    """,
                    (
                        phonetic.strip(),
                        meaning.strip(),
                        context_sentence.strip()[:500],
                        int(unit_index),
                        unit_label.strip(),
                        now,
                        vid,
                    ),
                )
            else:
                vid = uuid.uuid4().hex[:12]
                conn.execute(
                    """
                    INSERT INTO vocabulary(
                        id, book_id, word, phonetic, meaning, context_sentence, unit_index, unit_label, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        vid,
                        book_id,
                        clean_word,
                        phonetic.strip(),
                        meaning.strip(),
                        context_sentence.strip()[:500],
                        int(unit_index),
                        unit_label.strip(),
                        now,
                    ),
                )
        return {
            "id": vid,
            "bookId": book_id,
            "word": clean_word,
            "phonetic": phonetic.strip(),
            "meaning": meaning.strip(),
            "contextSentence": context_sentence.strip()[:500],
            "unitIndex": int(unit_index),
            "unitLabel": unit_label.strip(),
            "createdAt": now,
        }

    def list_vocab(self, book_id: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM vocabulary WHERE book_id = ? ORDER BY created_at DESC",
                (book_id,),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "bookId": r["book_id"],
                "word": r["word"],
                "phonetic": r["phonetic"],
                "meaning": r["meaning"],
                "contextSentence": r["context_sentence"],
                "unitIndex": r["unit_index"],
                "unitLabel": r["unit_label"],
                "createdAt": r["created_at"],
            }
            for r in rows
        ]

    def delete_vocab(self, vocab_id: str) -> str | None:
        with self._connect() as conn:
            row = conn.execute("SELECT book_id FROM vocabulary WHERE id = ?", (vocab_id,)).fetchone()
            if not row:
                return None
            book_id = row["book_id"]
            conn.execute("DELETE FROM vocabulary WHERE id = ?", (vocab_id,))
        return book_id

    def delete_highlight(self, highlight_id: str) -> str | None:
        with self._connect() as conn:
            row = conn.execute("SELECT book_id FROM highlights WHERE id = ?", (highlight_id,)).fetchone()
            if not row:
                return None
            book_id = row["book_id"]
            conn.execute("DELETE FROM highlights WHERE id = ?", (highlight_id,))
        return book_id

    # ---------- Notes ----------

    def save_note(
        self,
        book_id: str,
        title: str,
        content: str,
        unit_index: int | None = None,
        unit_label: str = "",
        source: str = "ai",
        note_id: str | None = None,
    ) -> dict[str, Any]:
        now = time.time()
        with self._connect() as conn:
            if note_id:
                existing = conn.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()
                if existing:
                    conn.execute(
                        """
                        UPDATE notes
                        SET title = ?, content = ?, unit_index = ?, unit_label = ?, updated_at = ?
                        WHERE id = ?
                        """,
                        (title.strip(), content.strip(), unit_index, unit_label, now, note_id),
                    )
                    return {
                        "id": note_id,
                        "bookId": book_id,
                        "unitIndex": unit_index,
                        "unitLabel": unit_label,
                        "title": title.strip(),
                        "content": content.strip(),
                        "source": existing["source"],
                        "createdAt": existing["created_at"],
                        "updatedAt": now,
                    }
            nid = note_id or uuid.uuid4().hex[:12]
            conn.execute(
                """
                INSERT INTO notes(id, book_id, unit_index, unit_label, title, content, source, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (nid, book_id, unit_index, unit_label, title.strip(), content.strip(), source, now, now),
            )
        return {
            "id": nid,
            "bookId": book_id,
            "unitIndex": unit_index,
            "unitLabel": unit_label,
            "title": title.strip(),
            "content": content.strip(),
            "source": source,
            "createdAt": now,
            "updatedAt": now,
        }

    def list_notes(self, book_id: str) -> list[dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM notes WHERE book_id = ? ORDER BY COALESCE(unit_index, 999999) ASC, updated_at DESC",
                (book_id,),
            ).fetchall()
        return [
            {
                "id": r["id"],
                "bookId": r["book_id"],
                "unitIndex": r["unit_index"],
                "unitLabel": r["unit_label"],
                "title": r["title"],
                "content": r["content"],
                "source": r["source"],
                "createdAt": r["created_at"],
                "updatedAt": r["updated_at"],
            }
            for r in rows
        ]

    def delete_note(self, note_id: str) -> str | None:
        with self._connect() as conn:
            row = conn.execute("SELECT book_id FROM notes WHERE id = ?", (note_id,)).fetchone()
            if not row:
                return None
            book_id = row["book_id"]
            conn.execute("DELETE FROM notes WHERE id = ?", (note_id,))
        return book_id

    # ---------- Obsidian Sync ----------

    def sync_book_to_obsidian(self, book_id: str, custom_dir: str | None = None) -> dict[str, Any]:
        book = self.get_book(book_id, include_toc=False)
        if not book:
            raise ValueError(f"Book not found: {book_id}")
        settings = self.get_settings()
        target_dir = Path(custom_dir or settings["obsidianDir"])
        target_dir.mkdir(parents=True, exist_ok=True)

        notes = self.list_notes(book_id)
        highlights = self.list_highlights(book_id)
        vocab_items = self.list_vocab(book_id)

        updated_str = time.strftime("%Y-%m-%d %H:%M", time.localtime())
        unit_word = "页" if book["format"] == "pdf" else ("节" if book["format"] in {"web", "clip"} else "章")
        progress_pct = (
            round(((book["currentUnit"] + 1) / max(1, book["totalUnits"])) * 100)
            if book["totalUnits"] > 0
            else 0
        )

        safe_title_yaml = book["title"].replace('"', '\\"')
        safe_author_yaml = (book["author"] or "未知").replace('"', '\\"')
        source_url = (
            book["originalPath"]
            if (book.get("originalPath") or "").startswith(("http://", "https://"))
            else ""
        )

        lines: list[str] = [
            "---",
            f'title: "{safe_title_yaml}"',
            f'author: "{safe_author_yaml}"',
            f'format: "{book["format"].upper()}"',
        ]
        if source_url:
            lines.append(f'source: "{source_url.replace(chr(34), chr(92) + chr(34))}"')
        lines.extend(
            [
                f'progress: "{book["currentUnit"] + 1}/{book["totalUnits"]} {unit_word} ({progress_pct}%)"',
                f'updated: "{updated_str}"',
                "tags:",
                "  - reading-notes",
                f'  - book/{book["format"]}',
                "---",
                "",
                f'# 《{book["title"]}》读书笔记',
                "",
                f'> [!info] 书籍信息',
                f'> - **来源 / 作者**：{book["author"] or "未知"}',
                f'> - **格式**：{book["format"].upper()}',
            ]
        )
        if source_url:
            lines.append(f"> - **原文链接**：{source_url}")
        lines.extend(
            [
                f'> - **当前进度**：第 {book["currentUnit"] + 1} / {book["totalUnits"]} {unit_word}（{progress_pct}%）',
                f'> - **最近同步**：{updated_str}',
                "",
            ]
        )

        if notes:
            lines.append("## 整理笔记")
            lines.append("")
            for n in notes:
                loc = f" · {n['unitLabel']}" if n["unitLabel"] else (
                    f" · 第 {n['unitIndex'] + 1} {unit_word}" if n["unitIndex"] is not None else ""
                )
                badge = "🤖 AI" if n["source"] == "ai" else "✍️ 手记"
                lines.append(f"### {n['title']}{loc}")
                lines.append(f"*{badge} · {time.strftime('%Y-%m-%d %H:%M', time.localtime(n['updatedAt']))}*")
                lines.append("")
                lines.append(n["content"])
                lines.append("")

        if highlights:
            lines.append("## 划词高亮")
            lines.append("")
            for h in highlights:
                loc = h["unitLabel"] or f"第 {h['unitIndex'] + 1} {unit_word}"
                lines.append(f"> [!quote] {loc}")
                for qline in h["quote"].splitlines():
                    lines.append(f"> {qline}")
                if h["note"]:
                    lines.append(">")
                    lines.append(f"> **批注**：{h['note']}")
                lines.append("")

        if vocab_items:
            lines.append("## 生词本")
            lines.append("")
            lines.append("| 单词 / 表达 | 音标 | 释义 | 原书语境 |")
            lines.append("| :--- | :--- | :--- | :--- |")
            for v in vocab_items:
                w = v["word"].replace("|", "\\|").replace("\n", " ")
                ph = (f"/{v['phonetic']}/" if v["phonetic"] else "").replace("|", "\\|")
                mn = v["meaning"].replace("|", "\\|").replace("\n", "；")
                ctx = v["contextSentence"].replace("|", "\\|").replace("\n", " ")
                lines.append(f"| **{w}** | {ph} | {mn} | {ctx} |")
            lines.append("")

        if not notes and not highlights and not vocab_items:
            lines.append("_暂无笔记或高亮，在 AI 阅读器中划词或让 AI 总结后会自动同步到这里。_")
            lines.append("")

        filename = f"{sanitize_filename(book['title'])}.md"
        out_path = target_dir / filename
        out_path.write_text("\n".join(lines), encoding="utf-8")
        return {
            "path": str(out_path),
            "noteCount": len(notes),
            "highlightCount": len(highlights),
            "vocabCount": len(vocab_items),
        }
