"""Multi-format e-book parsers & renderers (PDF, EPUB, TXT, Markdown)."""

from __future__ import annotations

import base64
import html as html_lib
import mimetypes
import posixpath
import re
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import fitz  # PyMuPDF
from bs4 import BeautifulSoup
from ebooklib import ITEM_DOCUMENT, ITEM_IMAGE, epub


SUPPORTED_EXTENSIONS = {".pdf", ".epub", ".txt", ".md", ".markdown"}


def _compress_image_bytes(raw: bytes, max_dim: int = 900, quality: int = 80) -> tuple[bytes, str]:
    """Use PyMuPDF to resize/compress large images so MCP payloads stay compact."""
    if len(raw) <= 80_000:
        # Detect mime from magic bytes
        if raw.startswith(b"\x89PNG"):
            return raw, "image/png"
        if raw.startswith(b"\xff\xd8"):
            return raw, "image/jpeg"
        if raw.startswith(b"GIF8"):
            return raw, "image/gif"
        if raw.startswith(b"RIFF") and b"WEBP" in raw[:16]:
            return raw, "image/webp"
    try:
        pix = fitz.Pixmap(raw)
        if pix.n - pix.alpha > 3:
            pix = fitz.Pixmap(fitz.csRGB, pix)
        if pix.alpha:
            # Flatten alpha onto white for compact JPEG
            white = fitz.Pixmap(fitz.csRGB, pix.irect, False)
            white.set_rect(white.irect, (255, 255, 255))
            white.copy(pix, pix.irect)
            pix = white
        w, h = pix.width, pix.height
        if max(w, h) > max_dim:
            scale = max_dim / max(w, h)
            # Re-render via in-memory PDF page for clean Lanczos downscaling
            doc = fitz.open()
            page = doc.new_page(width=w * scale, height=h * scale)
            page.insert_image(page.rect, stream=raw)
            pix = page.get_pixmap(alpha=False)
            doc.close()
        out = pix.tobytes("jpeg", jpg_quality=quality)
        return out, "image/jpeg"
    except Exception:
        return raw, "image/jpeg"


def _make_cover_data_url(raw: bytes) -> str:
    if not raw:
        return ""
    compressed, mime = _compress_image_bytes(raw, max_dim=260, quality=72)
    if len(compressed) > 60_000:
        compressed, mime = _compress_image_bytes(raw, max_dim=180, quality=60)
    b64 = base64.b64encode(compressed).decode("ascii")
    return f"data:{mime};base64,{b64}"


# ==================== PDF ====================


def parse_pdf_metadata_and_index(path: Path) -> dict[str, Any]:
    doc = fitz.open(str(path))
    try:
        meta = doc.metadata or {}
        title = (meta.get("title") or "").strip()
        if not title or title.lower() in {"untitled", "document"} or len(title) < 2:
            title = path.stem
        author = (meta.get("author") or "").strip()
        total_pages = len(doc)

        # Cover thumbnail from page 0
        cover_data_url = ""
        if total_pages > 0:
            p0 = doc[0]
            scale = min(1.0, 260.0 / max(1.0, p0.rect.width))
            pix = p0.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
            cover_data_url = _make_cover_data_url(pix.tobytes("jpeg", jpg_quality=72))

        # TOC
        raw_toc = doc.get_toc() or []
        toc: list[dict[str, Any]] = []
        for item in raw_toc:
            if len(item) >= 3:
                level, label, page_num = item[0], str(item[1]).strip(), int(item[2])
                unit_idx = max(0, min(total_pages - 1, page_num - 1))
                toc.append(
                    {
                        "title": label or f"第 {unit_idx + 1} 页",
                        "level": max(1, int(level)),
                        "unitIndex": unit_idx,
                    }
                )
        if not toc and total_pages > 0:
            step = 1 if total_pages <= 30 else max(5, total_pages // 25)
            for idx in range(0, total_pages, step):
                toc.append({"title": f"第 {idx + 1} 页", "level": 1, "unitIndex": idx})

        # Extract text per page for FTS5
        unit_texts: list[tuple[int, str, str]] = []
        for idx in range(total_pages):
            txt = doc[idx].get_text("text") or ""
            unit_texts.append((idx, f"第 {idx + 1} 页", txt.strip()))

        return {
            "title": title,
            "author": author,
            "format": "pdf",
            "totalUnits": total_pages,
            "toc": toc,
            "coverDataUrl": cover_data_url,
            "unitTexts": unit_texts,
        }
    finally:
        doc.close()


def _compute_pdf_crop_rect(page: Any, text_dict: dict[str, Any]) -> Any:
    """Compute a comfortable auto-cropped content bounding box for a PDF page."""
    full_rect = page.rect
    x0, y0, x1, y1 = float(full_rect.x1), float(full_rect.y1), float(full_rect.x0), float(full_rect.y0)
    found = False

    # Text blocks
    for blk in text_dict.get("blocks", []):
        if blk.get("type") == 0:
            has_text = any(
                (sp.get("text") or "").strip()
                for line in blk.get("lines", [])
                for sp in line.get("spans", [])
            )
            if not has_text:
                continue
        bbox = blk.get("bbox")
        if bbox and len(bbox) == 4:
            bx0, by0, bx1, by1 = bbox
            if bx1 > bx0 and by1 > by0:
                x0 = min(x0, bx0)
                y0 = min(y0, by0)
                x1 = max(x1, bx1)
                y1 = max(y1, by1)
                found = True

    # Drawings / vector figures
    try:
        for d in page.get_drawings() or []:
            r = d.get("rect")
            if r and r.width > 2 and r.height > 2:
                # Ignore full-page background rectangles
                if r.width < full_rect.width * 0.96 or r.height < full_rect.height * 0.96:
                    x0 = min(x0, r.x0)
                    y0 = min(y0, r.y0)
                    x1 = max(x1, r.x1)
                    y1 = max(y1, r.y1)
                    found = True
    except Exception:
        pass

    if not found or (x1 - x0) < full_rect.width * 0.25 or (y1 - y0) < full_rect.height * 0.15:
        return full_rect

    pad = 14.0
    crop = fitz.Rect(
        max(full_rect.x0, x0 - pad),
        max(full_rect.y0, y0 - pad),
        min(full_rect.x1, x1 + pad),
        min(full_rect.y1, y1 + pad),
    )
    return crop


def render_pdf_unit(
    path: Path,
    unit_index: int,
    pdf_mode: str = "page",
    zoom: float = 1.6,
    crop_margins: bool = False,
) -> dict[str, Any]:
    doc = fitz.open(str(path))
    try:
        total = len(doc)
        if total == 0:
            return {"unitIndex": 0, "unitLabel": "空文档", "format": "pdf", "plainText": ""}
        idx = max(0, min(total - 1, unit_index))
        page = doc[idx]
        rect = page.rect
        text_dict = page.get_text("dict") or {}
        active_rect = _compute_pdf_crop_rect(page, text_dict) if (pdf_mode == "page" and crop_margins) else rect
        ox = float(active_rect.x0)
        oy = float(active_rect.y0)
        pw = max(1.0, float(active_rect.width))
        ph = max(1.0, float(active_rect.height))

        # Plain text & reflow blocks
        blocks = page.get_text("blocks") or []
        # Sort top-to-bottom, left-to-right
        text_blocks = [b for b in blocks if len(b) >= 5 and isinstance(b[4], str) and b[4].strip()]
        text_blocks.sort(key=lambda b: (round(b[1] / 12), b[0]))
        paragraphs: list[str] = []
        for b in text_blocks:
            cleaned = re.sub(r"[ \t]+", " ", b[4].strip())
            # Join soft line breaks inside a paragraph cleanly
            cleaned = re.sub(r"(?<=[^\n。！？.!?：:;；])\n(?=[^\n])", "", cleaned)
            if cleaned:
                paragraphs.append(cleaned)
        plain_text = "\n\n".join(paragraphs) if paragraphs else (page.get_text("text") or "").strip()
        reflow_html = "\n".join(
            f"<p>{html_lib.escape(p).replace(chr(10), '<br/>')}</p>" for p in paragraphs
        ) or "<p class='empty-note'>（本页无可提取文本，可能是扫描图片页，请切换至「原版视图」查看）</p>"

        result: dict[str, Any] = {
            "unitIndex": idx,
            "totalUnits": total,
            "unitLabel": f"第 {idx + 1} / {total} 页",
            "format": "pdf",
            "pdfMode": pdf_mode,
            "pageWidth": pw,
            "pageHeight": ph,
            "plainText": plain_text,
            "reflowHtml": reflow_html,
        }

        if pdf_mode == "page":
            # Render crisp JPEG capped to avoid huge base64 blobs
            clamped_zoom = max(0.8, min(2.4, float(zoom)))
            max_px_w = 1350.0
            eff_scale = min(clamped_zoom, max_px_w / pw)
            pix = page.get_pixmap(matrix=fitz.Matrix(eff_scale, eff_scale), clip=active_rect, alpha=False)
            img_bytes = pix.tobytes("jpeg", jpg_quality=84)
            if len(img_bytes) > 520_000:
                img_bytes = pix.tobytes("jpeg", jpg_quality=68)
            result["imageDataUrl"] = "data:image/jpeg;base64," + base64.b64encode(img_bytes).decode("ascii")

            # Extract normalized selectable text spans (percentage coordinates relative to active_rect)
            spans: list[dict[str, Any]] = []
            for blk in text_dict.get("blocks", []):
                if blk.get("type") != 0:
                    continue
                for line in blk.get("lines", []):
                    for sp in line.get("spans", []):
                        txt = sp.get("text", "")
                        if not txt or not txt.strip():
                            continue
                        x0, y0, x1, y1 = sp.get("bbox", (0, 0, 0, 0))
                        w_pct = max(0.2, ((x1 - x0) / pw) * 100.0)
                        h_pct = max(0.4, ((y1 - y0) / ph) * 100.0)
                        spans.append(
                            {
                                "t": txt,
                                "x": round(((x0 - ox) / pw) * 100.0, 3),
                                "y": round(((y0 - oy) / ph) * 100.0, 3),
                                "w": round(w_pct, 3),
                                "h": round(h_pct, 3),
                            }
                        )
            # Guard against extreme vector-char PDFs with 10k+ single-char spans
            if len(spans) > 2500:
                line_spans: list[dict[str, Any]] = []
                for blk in text_dict.get("blocks", []):
                    if blk.get("type") != 0:
                        continue
                    for line in blk.get("lines", []):
                        txt = "".join(sp.get("text", "") for sp in line.get("spans", []))
                        if not txt.strip():
                            continue
                        x0, y0, x1, y1 = line.get("bbox", (0, 0, 0, 0))
                        line_spans.append(
                            {
                                "t": txt,
                                "x": round(((x0 - ox) / pw) * 100.0, 3),
                                "y": round(((y0 - oy) / ph) * 100.0, 3),
                                "w": round(max(0.2, ((x1 - x0) / pw) * 100.0), 3),
                                "h": round(max(0.4, ((y1 - y0) / ph) * 100.0), 3),
                            }
                        )
                spans = line_spans
            result["textSpans"] = spans

        return result
    finally:
        doc.close()


# ==================== EPUB ====================


def _norm_epub_href(href: str) -> str:
    clean = unquote(href.split("#", 1)[0]).replace("\\", "/")
    return posixpath.normpath(clean).lstrip("./")


def _get_epub_spine_docs(book: epub.EpubBook) -> list[Any]:
    items_by_id = {item.get_id(): item for item in book.get_items()}
    docs: list[Any] = []
    seen_ids: set[str] = set()
    for item_id, _linear in book.spine:
        item = items_by_id.get(item_id)
        if item is not None and item.get_type() == ITEM_DOCUMENT and item_id not in seen_ids:
            docs.append(item)
            seen_ids.add(item_id)
    if not docs:
        docs = [it for it in book.get_items_of_type(ITEM_DOCUMENT)]
    return docs


def _guess_chapter_title(soup: BeautifulSoup, fallback_idx: int) -> str:
    for tag in ("h1", "h2", "h3", "title"):
        el = soup.find(tag)
        if el:
            txt = " ".join(el.get_text(" ", strip=True).split())
            if txt and len(txt) <= 80:
                return txt
    return f"第 {fallback_idx + 1} 节"


def _flatten_epub_toc(toc_nodes: Any, href_to_idx: dict[str, int], level: int = 1) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not toc_nodes:
        return out
    for node in toc_nodes:
        if isinstance(node, epub.Link):
            norm = _norm_epub_href(node.href or "")
            idx = href_to_idx.get(norm)
            if idx is None:
                # Try suffix match (when OPF lives inside OEBPS/)
                base = posixpath.basename(norm)
                for k, v in href_to_idx.items():
                    if k.endswith("/" + base) or k == base:
                        idx = v
                        break
            if idx is not None:
                out.append({"title": (node.title or f"第 {idx + 1} 节").strip(), "level": level, "unitIndex": idx})
        elif isinstance(node, (list, tuple)) and len(node) == 2:
            section, children = node
            if isinstance(section, epub.Section):
                sec_href = getattr(section, "href", "") or ""
                norm = _norm_epub_href(sec_href) if sec_href else ""
                idx = href_to_idx.get(norm)
                if idx is not None:
                    out.append({"title": (section.title or "").strip(), "level": level, "unitIndex": idx})
                out.extend(_flatten_epub_toc(children, href_to_idx, level + 1))
            elif isinstance(section, epub.Link):
                out.extend(_flatten_epub_toc([section], href_to_idx, level))
                out.extend(_flatten_epub_toc(children, href_to_idx, level + 1))
    return out


def parse_epub_metadata_and_index(path: Path) -> dict[str, Any]:
    book = epub.read_epub(str(path), options={"ignore_ncx": False})
    title_meta = book.get_metadata("DC", "title")
    title = (title_meta[0][0].strip() if title_meta and title_meta[0] else "") or path.stem
    author_meta = book.get_metadata("DC", "creator")
    author = ", ".join(str(a[0]).strip() for a in author_meta if a and a[0]) if author_meta else ""

    docs = _get_epub_spine_docs(book)
    href_to_idx: dict[str, int] = {}
    unit_texts: list[tuple[int, str, str]] = []
    chapter_titles: list[str] = []

    for idx, doc_item in enumerate(docs):
        href_to_idx[_norm_epub_href(doc_item.get_name() or "")] = idx
        raw_html = doc_item.get_content().decode("utf-8", errors="replace")
        soup = BeautifulSoup(raw_html, "lxml")
        for bad in soup(["script", "style"]):
            bad.decompose()
        ch_title = _guess_chapter_title(soup, idx)
        chapter_titles.append(ch_title)
        plain = "\n".join(line.strip() for line in soup.get_text("\n").splitlines() if line.strip())
        unit_texts.append((idx, ch_title, plain))

    toc = _flatten_epub_toc(book.toc, href_to_idx)
    if not toc:
        toc = [{"title": chapter_titles[i], "level": 1, "unitIndex": i} for i in range(len(docs))]

    # Map TOC titles back onto unit_texts labels where available
    idx_to_toc_title: dict[int, str] = {}
    for entry in toc:
        idx_to_toc_title.setdefault(entry["unitIndex"], entry["title"])
    unit_texts = [
        (idx, idx_to_toc_title.get(idx, lbl), txt) for idx, lbl, txt in unit_texts
    ]

    # Cover image
    cover_data_url = ""
    try:
        cover_item = None
        for item in book.get_items_of_type(ITEM_IMAGE):
            name_lower = (item.get_name() or "").lower()
            id_lower = (item.get_id() or "").lower()
            if "cover" in name_lower or "cover" in id_lower:
                cover_item = item
                break
        if cover_item is None:
            imgs = list(book.get_items_of_type(ITEM_IMAGE))
            if imgs:
                cover_item = imgs[0]
        if cover_item is not None:
            cover_data_url = _make_cover_data_url(cover_item.get_content())
    except Exception:
        cover_data_url = ""

    return {
        "title": title,
        "author": author,
        "format": "epub",
        "totalUnits": len(docs),
        "toc": toc,
        "coverDataUrl": cover_data_url,
        "unitTexts": unit_texts,
    }


def render_epub_unit(path: Path, unit_index: int) -> dict[str, Any]:
    book = epub.read_epub(str(path), options={"ignore_ncx": False})
    docs = _get_epub_spine_docs(book)
    total = len(docs)
    if total == 0:
        return {"unitIndex": 0, "totalUnits": 0, "unitLabel": "空章节", "format": "epub", "html": "", "plainText": ""}

    idx = max(0, min(total - 1, unit_index))
    doc_item = docs[idx]
    doc_href = _norm_epub_href(doc_item.get_name() or "")
    doc_dir = posixpath.dirname(doc_href)

    # Index all binary assets (images) by normalized path and basename
    asset_map: dict[str, Any] = {}
    basename_map: dict[str, Any] = {}
    for item in book.get_items():
        norm = _norm_epub_href(item.get_name() or "")
        asset_map[norm] = item
        basename_map[posixpath.basename(norm)] = item

    # Map spine hrefs so internal chapter links can carry data-unit-index
    href_to_idx = {_norm_epub_href(d.get_name() or ""): i for i, d in enumerate(docs)}

    raw_html = doc_item.get_content().decode("utf-8", errors="replace")
    soup = BeautifulSoup(raw_html, "lxml")

    for bad in soup(["script", "style", "link", "meta", "iframe", "object", "embed"]):
        bad.decompose()

    ch_title = _guess_chapter_title(soup, idx)

    # Resolve images to inline data URLs (bounded total budget so chapter stays < 700 KB)
    inline_budget = 550_000
    used_bytes = 0
    for img in soup.find_all(["img", "image"]):
        src = img.get("src") or img.get("xlink:href") or img.get("href") or ""
        if not src or src.startswith("data:") or src.startswith("http"):
            continue
        joined = _norm_epub_href(posixpath.join(doc_dir, src))
        asset = asset_map.get(joined) or basename_map.get(posixpath.basename(joined))
        if asset is not None and used_bytes < inline_budget:
            raw_bytes = asset.get_content()
            compressed, mime = _compress_image_bytes(raw_bytes, max_dim=840, quality=76)
            used_bytes += len(compressed)
            b64 = base64.b64encode(compressed).decode("ascii")
            data_url = f"data:{mime};base64,{b64}"
            if img.name == "image":
                # Convert SVG wrapper image to standard <img> for reliable rendering
                new_img = soup.new_tag("img", src=data_url)
                img.replace_with(new_img)
            else:
                img["src"] = data_url
                for attr in ("width", "height", "style"):
                    img.attrs.pop(attr, None)

    # Rewrite internal chapter links
    for a in soup.find_all("a"):
        href = a.get("href") or ""
        if not href:
            continue
        if href.startswith(("http://", "https://", "mailto:")):
            a["data-external-href"] = href
            a["href"] = "#"
        elif not href.startswith("#"):
            target = _norm_epub_href(posixpath.join(doc_dir, href))
            target_idx = href_to_idx.get(target)
            if target_idx is not None:
                a["data-unit-index"] = str(target_idx)
                a["href"] = "#"

    # Strip inline event handlers and noisy fixed styles (font-size/color/background)
    for tag in soup.find_all(True):
        for attr in list(tag.attrs.keys()):
            if attr.lower().startswith("on") or attr.lower() in {"style", "bgcolor", "color"}:
                tag.attrs.pop(attr, None)

    body = soup.body or soup
    body_html = "".join(str(child) for child in body.contents).strip()
    plain_text = "\n".join(line.strip() for line in body.get_text("\n").splitlines() if line.strip())

    return {
        "unitIndex": idx,
        "totalUnits": total,
        "unitLabel": ch_title,
        "format": "epub",
        "html": body_html or "<p class='empty-note'>（本节无正文内容）</p>",
        "plainText": plain_text,
    }


# ==================== TXT / MARKDOWN ====================


_TXT_CHAPTER_RE = re.compile(
    r"^\s*(第[零一二三四五六七八九十百千万两0-9]+[章节回卷集部篇][^\n]{0,40}|Chapter\s+\d+[^\n]{0,60}|#{1,2}\s+[^\n]{1,80})\s*$",
    re.IGNORECASE,
)


def _split_text_chapters(text: str, is_markdown: bool = False) -> list[tuple[str, str]]:
    lines = text.splitlines()
    chapters: list[tuple[str, list[str]]] = []
    cur_title = "正文"
    cur_lines: list[str] = []

    for line in lines:
        if (is_markdown and re.match(r"^#{1,2}\s+\S+", line)) or (
            not is_markdown and _TXT_CHAPTER_RE.match(line)
        ):
            if cur_lines and any(l.strip() for l in cur_lines):
                chapters.append((cur_title, cur_lines))
            cur_title = line.lstrip("#").strip()
            cur_lines = []
        else:
            cur_lines.append(line)
    if cur_lines and any(l.strip() for l in cur_lines):
        chapters.append((cur_title, cur_lines))

    # If no headings split the book and it's long, chunk into ~5000-char sections
    if len(chapters) <= 1 and len(text) > 7000:
        chunks: list[tuple[str, str]] = []
        paras = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
        buf: list[str] = []
        buf_len = 0
        part = 1
        for p in paras:
            buf.append(p)
            buf_len += len(p)
            if buf_len >= 5000:
                chunks.append((f"第 {part} 部分", "\n\n".join(buf)))
                buf, buf_len, part = [], 0, part + 1
        if buf:
            chunks.append((f"第 {part} 部分", "\n\n".join(buf)))
        return chunks

    return [(t, "\n".join(ls).strip()) for t, ls in chapters] or [("正文", text.strip())]


def _read_text_with_fallback(path: Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk", "utf-16"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def parse_text_metadata_and_index(path: Path, fmt: str) -> dict[str, Any]:
    text = _read_text_with_fallback(path)
    chapters = _split_text_chapters(text, is_markdown=(fmt == "md"))
    toc = [{"title": t, "level": 1, "unitIndex": i} for i, (t, _) in enumerate(chapters)]
    unit_texts = [(i, t, body) for i, (t, body) in enumerate(chapters)]
    return {
        "title": path.stem,
        "author": "",
        "format": fmt,
        "totalUnits": len(chapters),
        "toc": toc,
        "coverDataUrl": "",
        "unitTexts": unit_texts,
    }


def _simple_md_to_html(md_text: str) -> str:
    """Lightweight Markdown-to-HTML converter with zero extra dependencies."""
    lines = md_text.splitlines()
    out: list[str] = []
    in_code = False
    in_list = False
    for line in lines:
        if line.strip().startswith("```"):
            if in_code:
                out.append("</code></pre>")
                in_code = False
            else:
                if in_list:
                    out.append("</ul>")
                    in_list = False
                out.append("<pre><code>")
                in_code = True
            continue
        if in_code:
            out.append(html_lib.escape(line))
            continue
        s = line.strip()
        if not s:
            if in_list:
                out.append("</ul>")
                in_list = False
            continue
        m_h = re.match(r"^(#{1,4})\s+(.*)$", s)
        if m_h:
            if in_list:
                out.append("</ul>")
                in_list = False
            lvl = len(m_h.group(1))
            out.append(f"<h{lvl}>{html_lib.escape(m_h.group(2))}</h{lvl}>")
            continue
        if s.startswith("> "):
            out.append(f"<blockquote>{html_lib.escape(s[2:])}</blockquote>")
            continue
        if re.match(r"^[-*+]\s+", s):
            if not in_list:
                out.append("<ul>")
                in_list = True
            item_txt = re.sub(r"^[-*+]\s+", "", s)
            out.append(f"<li>{html_lib.escape(item_txt)}</li>")
            continue
        if in_list:
            out.append("</ul>")
            in_list = False
        esc = html_lib.escape(s)
        esc = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", esc)
        esc = re.sub(r"`([^`]+)`", r"<code>\1</code>", esc)
        out.append(f"<p>{esc}</p>")
    if in_list:
        out.append("</ul>")
    if in_code:
        out.append("</code></pre>")
    return "\n".join(out)


def render_text_unit(path: Path, unit_index: int, fmt: str) -> dict[str, Any]:
    text = _read_text_with_fallback(path)
    chapters = _split_text_chapters(text, is_markdown=(fmt == "md"))
    total = len(chapters)
    idx = max(0, min(total - 1, unit_index))
    title, body = chapters[idx]
    if fmt == "md":
        rendered = f"<h1>{html_lib.escape(title)}</h1>\n" + _simple_md_to_html(body)
    else:
        paras = [p.strip() for p in re.split(r"\n+", body) if p.strip()]
        rendered = f"<h1>{html_lib.escape(title)}</h1>\n" + "\n".join(
            f"<p>{html_lib.escape(p)}</p>" for p in paras
        )
    return {
        "unitIndex": idx,
        "totalUnits": total,
        "unitLabel": title,
        "format": fmt,
        "html": rendered,
        "plainText": body,
    }


# ==================== Dispatcher ====================


def detect_format(path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".pdf":
        return "pdf"
    if ext == ".epub":
        return "epub"
    if ext == ".txt":
        return "txt"
    if ext in {".md", ".markdown"}:
        return "md"
    raise ValueError(f"Unsupported book format: {ext} (supported: PDF, EPUB, TXT, MD)")


def parse_book(path: Path) -> dict[str, Any]:
    fmt = detect_format(path)
    if fmt == "pdf":
        return parse_pdf_metadata_and_index(path)
    if fmt == "epub":
        return parse_epub_metadata_and_index(path)
    return parse_text_metadata_and_index(path, fmt)


def render_book_unit(
    path: Path,
    fmt: str,
    unit_index: int,
    pdf_mode: str = "page",
    zoom: float = 1.6,
    crop_margins: bool = False,
) -> dict[str, Any]:
    if fmt in {"web", "clip"}:
        from web_importer import render_article_json_unit

        return render_article_json_unit(str(path), unit_index)
    if fmt == "pdf":
        return render_pdf_unit(path, unit_index, pdf_mode=pdf_mode, zoom=zoom, crop_margins=crop_margins)
    if fmt == "epub":
        return render_epub_unit(path, unit_index)
    return render_text_unit(path, unit_index, fmt)
