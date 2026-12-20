"""Fast translation & English dictionary lookup service for AI Reader.

Runs locally inside the MCP server process (bypassing iframe CSP restrictions)
and provides:
- Instant word/phrase/paragraph translation via Google Translate endpoint
- Concise English-Chinese dictionary enrichment via Youdao suggest API
- Graceful fallback to MyMemory API
- In-memory LRU cache for instant repeat lookups
"""

from __future__ import annotations

import re
from collections import OrderedDict
from typing import Any

import httpx

_CACHE_MAX = 256
_TRANSLATE_CACHE: OrderedDict[tuple[str, str], dict[str, Any]] = OrderedDict()

_CJK_RE = re.compile(r"[\u4e00-\u9fff]")
_LATIN_RE = re.compile(r"[A-Za-z]")
_SINGLE_EN_WORD_RE = re.compile(r"^[A-Za-z][A-Za-z\-']{0,38}$")


def detect_target_lang(text: str, requested: str = "auto") -> str:
    if requested and requested != "auto":
        return requested
    cjk_count = len(_CJK_RE.findall(text))
    latin_count = len(_LATIN_RE.findall(text))
    # Default: translate English/foreign text to Simplified Chinese; if mostly Chinese, translate to English
    if cjk_count > 0 and cjk_count >= latin_count * 0.6:
        return "en"
    return "zh-CN"


def _is_single_english_word(text: str) -> bool:
    return bool(_SINGLE_EN_WORD_RE.match(text.strip()))


def _cache_get(key: tuple[str, str]) -> dict[str, Any] | None:
    val = _TRANSLATE_CACHE.get(key)
    if val is not None:
        _TRANSLATE_CACHE.move_to_end(key)
    return val


def _cache_put(key: tuple[str, str], val: dict[str, Any]) -> None:
    _TRANSLATE_CACHE[key] = val
    _TRANSLATE_CACHE.move_to_end(key)
    while len(_TRANSLATE_CACHE) > _CACHE_MAX:
        _TRANSLATE_CACHE.popitem(last=False)


def _fetch_youdao_dict(word: str) -> list[dict[str, str]]:
    """Fetch concise Chinese learner dictionary entries for a single English word."""
    try:
        resp = httpx.get(
            "https://dict.youdao.com/suggest",
            params={"num": "4", "doctype": "json", "q": word},
            timeout=3.5,
            headers={"User-Agent": "Mozilla/5.0"},
        )
        if resp.status_code != 200:
            return []
        data = resp.json()
        entries = data.get("data", {}).get("entries") or []
        out: list[dict[str, str]] = []
        w_lower = word.lower()
        for item in entries:
            entry_word = str(item.get("entry") or "").strip()
            explain = str(item.get("explain") or "").strip()
            if not explain:
                continue
            # Prefer exact match first, keep closely related inflections
            if entry_word.lower() == w_lower or len(out) < 2:
                out.append({"word": entry_word, "explain": explain})
            if len(out) >= 3:
                break
        return out
    except Exception:
        return []


def _translate_google(text: str, target_lang: str) -> dict[str, Any] | None:
    try:
        params: list[tuple[str, str]] = [
            ("client", "gtx"),
            ("sl", "auto"),
            ("tl", target_lang),
            ("dt", "t"),
            ("dt", "bd"),
            ("dt", "rm"),
            ("q", text),
        ]
        resp = httpx.get(
            "https://translate.googleapis.com/translate_a/single",
            params=params,
            timeout=6.0,
            headers={"User-Agent": "Mozilla/5.0"},
        )
        if resp.status_code != 200:
            return None
        payload = resp.json()
        if not isinstance(payload, list) or not payload:
            return None

        # Stitch translated sentence segments
        translated_parts: list[str] = []
        phonetic = ""
        segments = payload[0] or []
        for seg in segments:
            if not isinstance(seg, list):
                continue
            if seg and isinstance(seg[0], str) and seg[0]:
                translated_parts.append(seg[0])
            # Google puts source phonetic/transliteration in the trailing [null, null, tl_rom, sl_rom] item
            if len(seg) >= 4 and seg[0] is None and isinstance(seg[3], str) and seg[3].strip():
                phonetic = seg[3].strip()

        translation = "".join(translated_parts).strip()
        if not translation:
            return None

        source_lang = str(payload[2]) if len(payload) > 2 and payload[2] else "auto"

        # Extract bilingual dictionary entries (POS + terms)
        dict_items: list[dict[str, Any]] = []
        if len(payload) > 1 and isinstance(payload[1], list):
            for group in payload[1][:4]:
                if isinstance(group, list) and len(group) >= 2:
                    pos = str(group[0] or "").strip()
                    terms = [str(t) for t in (group[1] or [])[:6] if t]
                    if terms:
                        dict_items.append({"pos": pos, "terms": terms})

        return {
            "sourceText": text,
            "translation": translation,
            "sourceLang": source_lang,
            "targetLang": target_lang,
            "phonetic": phonetic,
            "dictItems": dict_items,
            "provider": "google",
        }
    except Exception:
        return None


def _translate_mymemory(text: str, target_lang: str) -> dict[str, Any] | None:
    try:
        src = "zh-CN" if target_lang == "en" else "en"
        resp = httpx.get(
            "https://api.mymemory.translated.net/get",
            params={"q": text[:500], "langpair": f"{src}|{target_lang}"},
            timeout=6.0,
            headers={"User-Agent": "Mozilla/5.0"},
        )
        if resp.status_code != 200:
            return None
        data = resp.json()
        translated = str((data.get("responseData") or {}).get("translatedText") or "").strip()
        if not translated:
            return None
        return {
            "sourceText": text,
            "translation": translated,
            "sourceLang": src,
            "targetLang": target_lang,
            "phonetic": "",
            "dictItems": [],
            "provider": "mymemory",
        }
    except Exception:
        return None


def translate_text(text: str, target_lang: str = "auto") -> dict[str, Any]:
    """Translate selected word, sentence, or paragraph with optional dictionary enrichment."""
    cleaned = re.sub(r"\s+", " ", (text or "").strip())
    if not cleaned:
        raise ValueError("待翻译文本为空")
    # Limit single lookup size to keep latency snappy
    clipped = cleaned[:1800]
    tl = detect_target_lang(clipped, target_lang)

    cache_key = (clipped, tl)
    cached = _cache_get(cache_key)
    if cached is not None:
        return cached

    is_single_word = _is_single_english_word(clipped) and tl.startswith("zh")

    result = _translate_google(clipped, tl)
    if result is None:
        result = _translate_mymemory(clipped, tl)

    youdao_entries: list[dict[str, str]] = []
    if is_single_word:
        youdao_entries = _fetch_youdao_dict(clipped)

    if result is None:
        if youdao_entries:
            result = {
                "sourceText": clipped,
                "translation": youdao_entries[0]["explain"],
                "sourceLang": "en",
                "targetLang": tl,
                "phonetic": "",
                "dictItems": [],
                "provider": "youdao",
            }
        else:
            raise RuntimeError("在线翻译服务暂时不可达，你可以点击「AI 语境精翻」由 AI 直接翻译。")

    result["isWord"] = is_single_word
    result["youdaoEntries"] = youdao_entries
    _cache_put(cache_key, result)
    return result


def translate_blocks(texts: list[str], target_lang: str = "zh-CN") -> list[str]:
    """Batch-translate a list of paragraphs for bilingual side-by-side reading."""
    cleaned_list = [re.sub(r"\s+", " ", (t or "").strip())[:1400] for t in texts]
    results: list[str] = [""] * len(cleaned_list)
    tl = target_lang or "zh-CN"

    # First resolve cached items
    pending_indices: list[int] = []
    for idx, txt in enumerate(cleaned_list):
        if not txt:
            continue
        cached = _cache_get((txt, tl))
        if cached is not None:
            results[idx] = str(cached.get("translation") or "")
        else:
            pending_indices.append(idx)

    # Batch pending items in ~1300-char groups using a numeric sentinel separator
    sep = "\n\n[[94827]]\n\n"
    sep_split_re = re.compile(r"\s*\[\[\s*94827\s*\]\]\s*")
    batch: list[int] = []
    batch_len = 0

    def flush_batch(indices: list[int]) -> None:
        if not indices:
            return
        if len(indices) == 1:
            i = indices[0]
            try:
                res = translate_text(cleaned_list[i], target_lang=tl)
                results[i] = str(res.get("translation") or "")
            except Exception:
                results[i] = ""
            return

        joined = sep.join(cleaned_list[i] for i in indices)
        res = _translate_google(joined, tl)
        if res and res.get("translation"):
            parts = sep_split_re.split(res["translation"])
            if len(parts) == len(indices):
                for i, part in zip(indices, parts):
                    tr = part.strip()
                    results[i] = tr
                    _cache_put(
                        (cleaned_list[i], tl),
                        {
                            "sourceText": cleaned_list[i],
                            "translation": tr,
                            "sourceLang": res.get("sourceLang", "en"),
                            "targetLang": tl,
                            "phonetic": "",
                            "dictItems": [],
                            "provider": "google",
                            "isWord": False,
                            "youdaoEntries": [],
                        },
                    )
                return

        # Fallback: translate individually if delimiter didn't align cleanly
        for i in indices:
            try:
                single = translate_text(cleaned_list[i], target_lang=tl)
                results[i] = str(single.get("translation") or "")
            except Exception:
                results[i] = ""

    for idx in pending_indices:
        t_len = len(cleaned_list[idx])
        if batch and (batch_len + t_len > 1350 or len(batch) >= 5):
            flush_batch(batch)
            batch = []
            batch_len = 0
        batch.append(idx)
        batch_len += t_len + len(sep)
    flush_batch(batch)

    return results

