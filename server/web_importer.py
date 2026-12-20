"""Web page, WeChat Official Account (mp.weixin.qq.com), and pasted text importer.

Fetches web articles locally inside the MCP server, extracts clean readable HTML,
downloads & compresses embedded images into inline data URLs (bypassing iframe CSP
and WeChat Referer hotlink restrictions), and packages articles or pasted text clips
into a self-contained `.article.json` format for instant rendering in AI Reader.
"""

from __future__ import annotations

import base64
import html as html_lib
import json
import re
import time
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
import markdown as md_lib
from bs4 import BeautifulSoup, Tag

from parsers import _compress_image_bytes, _make_cover_data_url

_URL_RE = re.compile(r"https?://[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+", re.IGNORECASE)

_BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7",
}

_NOISE_TAGS = (
    "script",
    "style",
    "noscript",
    "iframe",
    "object",
    "embed",
    "svg",
    "canvas",
    "form",
    "button",
    "input",
    "select",
    "textarea",
    "nav",
    "footer",
    "aside",
)

_NOISE_ATTR_RE = re.compile(
    r"(^|[\-_ ])(comment|comments|sidebar|related|recommend|share|social|"
    r"breadcrumb|copyright|footer|navbar|nav-bar|menu|toolbar|ad|ads|advert|"
    r"banner|popup|modal|cookie|subscribe|newsletter|reward|qrcode|qr_code|"
    r"read-more|readmore|prev-next|pagination|tag-list)($|[\-_ ])",
    re.IGNORECASE,
)

_CONTENT_SELECTORS = [
    "#js_content",  # 微信公众号
    ".Post-RichTextContainer",  # 知乎专栏
    ".RichContent-inner",  # 知乎回答
    "article .markdown-body",
    ".markdown-body",  # GitHub / 掘金 / 博客
    ".article-content",
    ".post-content",
    ".entry-content",
    ".article-body",
    ".post-body",
    ".content-article",
    "article",
    '[role="main"]',
    "main",
    "#article-content",
    "#content",
]

_ALLOWED_TAGS = {
    "p",
    "br",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "blockquote",
    "pre",
    "code",
    "ul",
    "ol",
    "li",
    "strong",
    "b",
    "em",
    "i",
    "u",
    "s",
    "del",
    "hr",
    "a",
    "img",
    "figure",
    "figcaption",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
    "section",
    "div",
    "span",
    "sup",
    "sub",
}


def extract_url_from_input(raw: str) -> str:
    """Extract the first http(s) URL even if user pasted a WeChat/browser share blurb."""
    text = (raw or "").strip()
    m = _URL_RE.search(text)
    if not m:
        raise ValueError("未检测到有效的网页链接（需以 http:// 或 https:// 开头）")
    url = m.group(0).rstrip(".,;!?，。；！？》）】」")
    return url


def _meta_content(soup: BeautifulSoup, *selectors: str) -> str:
    for sel in selectors:
        tag = soup.select_one(sel)
        if tag:
            val = (tag.get("content") or tag.get_text(" ", strip=True) or "").strip()
            if val:
                return val
    return ""


def _decode_html(resp: httpx.Response) -> str:
    raw = resp.content
    # Check apparent charset in meta tag or response header
    enc = resp.encoding
    if enc and enc.lower() not in {"iso-8859-1", "latin-1"}:
        try:
            return raw.decode(enc, errors="replace")
        except LookupError:
            pass
    head_ascii = raw[:4096].decode("ascii", errors="ignore")
    m = re.search(r'charset=["\']?\s*([A-Za-z0-9_\-]+)', head_ascii, re.IGNORECASE)
    if m:
        try:
            return raw.decode(m.group(1), errors="replace")
        except LookupError:
            pass
    for fallback in ("utf-8", "gb18030", "gbk"):
        try:
            return raw.decode(fallback)
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace")


def _extract_wechat_metadata(soup: BeautifulSoup, raw_html: str) -> tuple[str, str]:
    title = _meta_content(
        soup,
        "#activity-name",
        'meta[property="og:title"]',
        'meta[name="twitter:title"]',
    )
    if not title:
        m = re.search(r'var\s+msg_title\s*=\s*["\']([^"\']+)["\']', raw_html)
        if m:
            title = html_lib.unescape(m.group(1)).strip()

    author = _meta_content(
        soup,
        "#js_name",
        ".rich_media_meta_nickname",
        'meta[name="author"]',
    )
    if not author:
        m = re.search(r'var\s+nickname\s*=\s*htmlDecode\(["\']([^"\']+)["\']\)', raw_html)
        if m:
            author = html_lib.unescape(m.group(1)).strip()
    return title, author


def _pick_best_content_node(soup: BeautifulSoup, is_wechat: bool) -> Tag | None:
    if is_wechat:
        node = soup.select_one("#js_content")
        if node and len(node.get_text(" ", strip=True)) >= 20:
            return node

    for sel in _CONTENT_SELECTORS:
        node = soup.select_one(sel)
        if node and len(node.get_text(" ", strip=True)) >= 140:
            return node

    # Fallback Readability-style scoring across block containers
    best_node: Tag | None = None
    best_score = 0.0
    body = soup.body or soup
    for cand in body.find_all(["article", "main", "section", "div"]):
        cls_id = " ".join(cand.get("class") or []) + " " + str(cand.get("id") or "")
        if _NOISE_ATTR_RE.search(cls_id):
            continue
        paras = cand.find_all("p", recursive=True)
        p_text = sum(len(p.get_text(" ", strip=True)) for p in paras)
        total_text = len(cand.get_text(" ", strip=True))
        if total_text < 120:
            continue
        link_text = sum(len(a.get_text(" ", strip=True)) for a in cand.find_all("a"))
        link_ratio = link_text / max(1, total_text)
        if link_ratio > 0.45:
            continue
        # Prefer concentrated text containers (avoid selecting outer <body> wrapper)
        score = (p_text * 1.4 + total_text * 0.4) * (1.0 - link_ratio)
        # Light penalty for huge wrapper divs with dozens of child divs
        div_count = len(cand.find_all("div", recursive=True))
        if div_count > 40:
            score *= 0.72
        if score > best_score:
            best_score = score
            best_node = cand

    return best_node or body


def _download_image_as_data_url(
    client: httpx.Client,
    img_url: str,
    referer: str,
    max_dim: int = 860,
    quality: int = 76,
) -> tuple[str, int, bytes] | None:
    try:
        resp = client.get(
            img_url,
            headers={
                "User-Agent": _BROWSER_HEADERS["User-Agent"],
                "Referer": referer,
                "Accept": "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
            },
            timeout=6.0,
        )
        if resp.status_code != 200:
            return None
        raw = resp.content
        # Skip tiny icons / tracking pixels (< 1.5 KB) or huge files (> 6 MB)
        if len(raw) < 1500 or len(raw) > 6_000_000:
            return None
        ctype = (resp.headers.get("content-type") or "").lower()
        if "svg" in ctype or "html" in ctype or "text" in ctype:
            return None
        compressed, mime = _compress_image_bytes(raw, max_dim=max_dim, quality=quality)
        b64 = base64.b64encode(compressed).decode("ascii")
        return (f"data:{mime};base64,{b64}", len(compressed), raw)
    except Exception:
        return None


def _clean_article_node(
    node: Tag,
    base_url: str,
    client: httpx.Client,
    is_wechat: bool,
) -> tuple[str, str, str]:
    """Sanitize extracted DOM, inline images, and return (clean_html, plain_text, cover_data_url)."""
    # Clone via fresh BeautifulSoup parse so we never mutate shared tree
    frag_soup = BeautifulSoup(str(node), "lxml")
    root = frag_soup.body.find(True) if frag_soup.body else frag_soup

    for bad in root.find_all(list(_NOISE_TAGS)):
        bad.decompose()

    # Remove nested noisy blocks (share bars, comments, ads) unless it's the root itself
    for el in list(root.find_all(True)):
        if el is root or el.parent is None:
            continue
        cls_id = " ".join(el.get("class") or []) + " " + str(el.get("id") or "")
        if _NOISE_ATTR_RE.search(cls_id) and len(el.get_text(" ", strip=True)) < 400:
            el.decompose()

    # Process images (resolve WeChat data-src, download & inline within compact budget)
    referer = "https://mp.weixin.qq.com/" if is_wechat else base_url
    inline_budget = 650_000
    used_bytes = 0
    inlined_count = 0
    cover_data_url = ""

    for img in list(root.find_all("img")):
        raw_src = (
            img.get("data-src")
            or img.get("data-original")
            or img.get("data-actualsrc")
            or img.get("src")
            or ""
        ).strip()
        if not raw_src or raw_src.startswith("data:image/svg") or raw_src.startswith("data:image/gif"):
            img.decompose()
            continue
        if raw_src.startswith("data:"):
            for attr in list(img.attrs.keys()):
                if attr != "src":
                    img.attrs.pop(attr, None)
            continue

        abs_url = urljoin(base_url, raw_src)
        if not abs_url.startswith(("http://", "https://")):
            img.decompose()
            continue

        if used_bytes < inline_budget and inlined_count < 14:
            dl = _download_image_as_data_url(client, abs_url, referer=referer)
            if dl:
                data_url, sz, raw_img = dl
                used_bytes += sz
                inlined_count += 1
                if not cover_data_url:
                    cover_data_url = _make_cover_data_url(raw_img)
                img.attrs = {"src": data_url}
                continue
        # If failed or over budget, drop broken external image (sandboxed iframe blocks external img)
        img.decompose()

    # Rewrite links safely
    for a in root.find_all("a"):
        href = (a.get("href") or "").strip()
        if href and not href.startswith(("#", "javascript:")):
            abs_href = urljoin(base_url, href)
            if abs_href.startswith(("http://", "https://", "mailto:")):
                a.attrs = {"href": "#", "data-external-href": abs_href}
                continue
        a.unwrap()

    # Clean attributes & unwrap unknown wrapper tags
    for tag in list(root.find_all(True)):
        if tag.name not in _ALLOWED_TAGS:
            tag.unwrap()
            continue
        if tag.name == "img":
            continue
        if tag.name == "a":
            continue
        tag.attrs = {}

    # Remove empty paragraphs / divs (no text and no images)
    for tag in list(root.find_all(["p", "div", "section", "span"])):
        if not tag.get_text(" ", strip=True) and not tag.find("img"):
            tag.decompose()

    clean_html = "".join(str(child) for child in root.contents).strip()
    plain_lines = [line.strip() for line in root.get_text("\n").splitlines() if line.strip()]
    plain_text = "\n\n".join(plain_lines)
    return clean_html, plain_text, cover_data_url


def _split_html_into_sections(
    title: str,
    body_html: str,
    plain_text: str,
    source_url: str = "",
    author: str = "",
) -> list[dict[str, str]]:
    """Keep normal articles as 1 seamless section; split massive articles by h1/h2."""
    header_parts = [f"<h1>{html_lib.escape(title)}</h1>"]
    meta_bits: list[str] = []
    if author:
        meta_bits.append(f"来源：{html_lib.escape(author)}")
    if source_url:
        safe_url = html_lib.escape(source_url, quote=True)
        display_host = urlparse(source_url).netloc or source_url[:40]
        meta_bits.append(
            f'<a href="#" data-external-href="{safe_url}">原文链接（{html_lib.escape(display_host)}）</a>'
        )
    if meta_bits:
        header_parts.append(f'<p class="article-meta-line">{" · ".join(meta_bits)}</p>')
    header_html = "\n".join(header_parts)

    # Normal articles (< 9500 chars) stay as 1 continuous unit
    if len(plain_text) < 9500:
        return [
            {
                "title": title,
                "html": f"{header_html}\n{body_html}",
                "plainText": plain_text,
            }
        ]

    # For very long articles, split on top-level h1/h2 headings when present
    soup = BeautifulSoup(f"<div>{body_html}</div>", "lxml")
    container = soup.div or soup
    sections: list[dict[str, str]] = []
    cur_title = title
    cur_nodes: list[str] = [header_html]
    cur_text_parts: list[str] = []

    for child in list(container.contents):
        if isinstance(child, Tag) and child.name in {"h1", "h2"}:
            heading_txt = child.get_text(" ", strip=True)
            if cur_text_parts and sum(len(t) for t in cur_text_parts) >= 400:
                sections.append(
                    {
                        "title": cur_title,
                        "html": "\n".join(cur_nodes),
                        "plainText": "\n\n".join(cur_text_parts),
                    }
                )
                cur_title = heading_txt or f"第 {len(sections) + 1} 节"
                cur_nodes = [str(child)]
                cur_text_parts = [heading_txt] if heading_txt else []
                continue
        cur_nodes.append(str(child))
        txt = child.get_text("\n", strip=True) if isinstance(child, Tag) else str(child).strip()
        if txt:
            cur_text_parts.append(txt)

    if cur_text_parts:
        sections.append(
            {
                "title": cur_title,
                "html": "\n".join(cur_nodes),
                "plainText": "\n\n".join(cur_text_parts),
            }
        )

    if len(sections) <= 1:
        return [
            {
                "title": title,
                "html": f"{header_html}\n{body_html}",
                "plainText": plain_text,
            }
        ]
    return sections


def fetch_web_article(raw_url: str) -> dict[str, Any]:
    """Fetch and parse a web page or WeChat Official Account article."""
    url = extract_url_from_input(raw_url)
    host = (urlparse(url).netloc or "").lower()
    is_wechat = "mp.weixin.qq.com" in host

    with httpx.Client(
        follow_redirects=True,
        timeout=15.0,
        headers=_BROWSER_HEADERS,
    ) as client:
        resp = client.get(url)
        if resp.status_code >= 400:
            raise RuntimeError(
                f"网页返回状态码 {resp.status_code}，可能存在访问限制。你可以直接复制文章正文，使用「粘贴文本」导入阅读！"
            )
        final_url = str(resp.url)
        raw_html = _decode_html(resp)
        soup = BeautifulSoup(raw_html, "lxml")

        if is_wechat:
            title, author = _extract_wechat_metadata(soup, raw_html)
            if not author:
                author = "微信公众号"
        else:
            title = _meta_content(
                soup,
                'meta[property="og:title"]',
                'meta[name="twitter:title"]',
                "h1",
                "title",
            )
            author = _meta_content(
                soup,
                'meta[name="author"]',
                'meta[property="og:site_name"]',
            ) or host

        title = re.sub(r"\s+", " ", title or "").strip() or host or "网页文章"
        # Trim common site suffix like "文章标题 - 知乎"
        if len(title) > 120:
            title = title[:120].strip()

        node = _pick_best_content_node(soup, is_wechat=is_wechat)
        if node is None:
            raise RuntimeError(
                "未能识别该网页的正文内容（可能需要登录或触发了验证）。你可以直接复制正文，使用「粘贴文本」一键导入！"
            )

        clean_html, plain_text, cover_data_url = _clean_article_node(
            node, base_url=final_url, client=client, is_wechat=is_wechat
        )

        # Fallback cover from og:image if no inline image was extracted
        if not cover_data_url:
            og_img = _meta_content(soup, 'meta[property="og:image"]')
            if og_img:
                abs_og = urljoin(final_url, og_img)
                dl = _download_image_as_data_url(
                    client,
                    abs_og,
                    referer="https://mp.weixin.qq.com/" if is_wechat else final_url,
                    max_dim=320,
                    quality=72,
                )
                if dl:
                    cover_data_url = _make_cover_data_url(dl[2])

        if len(plain_text.strip()) < 30:
            raise RuntimeError(
                "未能提取到有效正文（该网页可能是动态加载、需要登录或有反爬验证）。你可以复制文章内容，切到「粘贴文本」一键导入！"
            )

    sections = _split_html_into_sections(
        title=title,
        body_html=clean_html,
        plain_text=plain_text,
        source_url=final_url,
        author=author,
    )
    return {
        "title": title,
        "author": author,
        "sourceUrl": final_url,
        "format": "web",
        "coverDataUrl": cover_data_url,
        "fetchedAt": time.time(),
        "sections": sections,
    }


def _auto_title_from_text(content: str) -> str:
    for line in content.splitlines():
        cleaned = re.sub(r"^[#>*\-\s]+", "", line).strip()
        if cleaned:
            return cleaned[:32] + ("…" if len(cleaned) > 32 else "")
    return f"摘录笔记 {time.strftime('%m-%d %H:%M')}"


def build_clip_article(
    content: str,
    title: str = "",
    source_url: str = "",
    author: str = "",
) -> dict[str, Any]:
    """Package user-pasted text or Markdown into a structured readable article."""
    raw = (content or "").strip()
    if not raw:
        raise ValueError("粘贴的内容不能为空")

    final_title = (title or "").strip() or _auto_title_from_text(raw)
    final_author = (author or "").strip() or "粘贴摘录"
    clean_url = ""
    if source_url and source_url.strip():
        try:
            clean_url = extract_url_from_input(source_url)
        except ValueError:
            clean_url = ""

    # Escape raw HTML tags while preserving Markdown formatting cleanly
    safe_md = html_lib.escape(raw, quote=False)
    # Restore blockquote leading '>' that html.escape turned into '&gt;'
    safe_md = re.sub(r"(?m)^(&gt;)+\s?", lambda m: ">" * m.group(0).count("&gt;") + " ", safe_md)

    rendered_body = md_lib.markdown(
        safe_md,
        extensions=["fenced_code", "tables", "nl2br", "sane_lists"],
    )

    # Rewrite links in rendered Markdown so external URLs open safely via openLink
    soup = BeautifulSoup(f"<div>{rendered_body}</div>", "lxml")
    root = soup.div or soup
    for a in root.find_all("a"):
        href = (a.get("href") or "").strip()
        if href.startswith(("http://", "https://", "mailto:")):
            a.attrs = {"href": "#", "data-external-href": href}
        else:
            a.unwrap()
    body_html = "".join(str(c) for c in root.contents).strip()

    sections = _split_html_into_sections(
        title=final_title,
        body_html=body_html,
        plain_text=raw,
        source_url=clean_url,
        author=final_author,
    )
    return {
        "title": final_title,
        "author": final_author,
        "sourceUrl": clean_url,
        "format": "clip",
        "coverDataUrl": "",
        "fetchedAt": time.time(),
        "sections": sections,
    }


def parse_article_json(path_str: str) -> dict[str, Any]:
    """Parse a stored `.article.json` file into standard AI Reader metadata & FTS index."""
    data = json.loads(open(path_str, "r", encoding="utf-8").read())
    sections = data.get("sections") or []
    toc = [
        {"title": s.get("title") or f"第 {i + 1} 节", "level": 1, "unitIndex": i}
        for i, s in enumerate(sections)
    ]
    unit_texts = [
        (i, s.get("title") or f"第 {i + 1} 节", s.get("plainText") or "")
        for i, s in enumerate(sections)
    ]
    return {
        "title": data.get("title") or "未命名文章",
        "author": data.get("author") or "",
        "format": data.get("format") or "web",
        "totalUnits": len(sections),
        "toc": toc,
        "coverDataUrl": data.get("coverDataUrl") or "",
        "unitTexts": unit_texts,
    }


def render_article_json_unit(path_str: str, unit_index: int) -> dict[str, Any]:
    """Render a single unit of a stored `.article.json` file."""
    data = json.loads(open(path_str, "r", encoding="utf-8").read())
    sections = data.get("sections") or []
    total = len(sections)
    if total == 0:
        return {
            "unitIndex": 0,
            "totalUnits": 0,
            "unitLabel": "空文章",
            "format": data.get("format") or "web",
            "html": "<p class='empty-note'>（无正文内容）</p>",
            "plainText": "",
        }
    idx = max(0, min(total - 1, unit_index))
    sec = sections[idx]
    return {
        "unitIndex": idx,
        "totalUnits": total,
        "unitLabel": sec.get("title") or data.get("title") or f"第 {idx + 1} 节",
        "format": data.get("format") or "web",
        "html": sec.get("html") or "<p class='empty-note'>（无正文内容）</p>",
        "plainText": sec.get("plainText") or "",
    }
