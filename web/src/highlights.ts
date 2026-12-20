import type { HighlightItem, HighlightSegment, PdfTextSpan } from './types';

export interface PdfHighlightRect {
  highlightId: string;
  color: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const VALID_COLORS = new Set(['amber', 'green', 'blue', 'pink']);

export function normalizeHighlightColor(color?: string): string {
  return color && VALID_COLORS.has(color) ? color : 'amber';
}

/**
 * Normalize whitespace for resilient fuzzy matching across DOM/PDF boundaries,
 * returning both the normalized string and a map from each normalized char index
 * back to its original character offset.
 */
function normalizeWithMap(raw: string): { norm: string; map: number[] } {
  const chars: string[] = [];
  const map: number[] = [];
  let inSpace = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (/\s/.test(ch)) {
      if (!inSpace && chars.length > 0) {
        chars.push(' ');
        map.push(i);
        inSpace = true;
      }
    } else {
      chars.push(ch);
      map.push(i);
      inSpace = false;
    }
  }
  while (chars.length > 0 && chars[chars.length - 1] === ' ') {
    chars.pop();
    map.pop();
  }
  return { norm: chars.join(''), map };
}

function normalizeQuery(q: string): string {
  return q.replace(/\s+/g, ' ').trim();
}

/**
 * Extract all quote fragments that apply to a given unitIndex.
 */
export function getHighlightFragmentsForUnit(
  highlights: HighlightItem[],
  unitIndex: number,
): { id: string; color: string; text: string }[] {
  const frags: { id: string; color: string; text: string }[] = [];
  for (const h of highlights) {
    const color = normalizeHighlightColor(h.color);
    const segs = h.segments && h.segments.length > 0 ? h.segments : null;
    if (segs) {
      for (const seg of segs) {
        if (seg.unitIndex === unitIndex && seg.text.trim()) {
          frags.push({ id: h.id, color, text: seg.text.trim() });
        }
      }
    } else if (
      h.unitIndex === unitIndex ||
      (h.endUnitIndex !== undefined && unitIndex >= h.unitIndex && unitIndex <= h.endUnitIndex)
    ) {
      if (h.quote.trim()) {
        frags.push({ id: h.id, color, text: h.quote.trim() });
      }
    }
  }
  return frags;
}

/**
 * Deterministically inject <mark class="reader-hl hl-{color}" data-hl-id="{id}">
 * into an HTML chapter string for all highlights targeting unitIndex.
 * Supports highlights spanning inline tags (<em>, <strong>, <a>) and multiple <p> blocks.
 */
export function applyHighlightsToHtml(
  html: string,
  highlights: HighlightItem[],
  unitIndex: number,
): string {
  if (!html) return html;
  const frags = getHighlightFragmentsForUnit(highlights, unitIndex);
  if (frags.length === 0) return html;

  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div id="__hl_root">${html}</div>`, 'text/html');
    const root = doc.getElementById('__hl_root');
    if (!root) return html;

    // Collect text nodes once per fragment pass (small chapter DOM is very fast)
    for (const frag of frags) {
      const needle = normalizeQuery(frag.text);
      if (needle.length < 2) continue;

      const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const nodes: { node: Text; start: number; end: number }[] = [];
      let rawFull = '';
      let current = walker.nextNode();
      while (current) {
        const textNode = current as Text;
        const parentEl = textNode.parentElement;
        if (parentEl && parentEl.tagName !== 'SCRIPT' && parentEl.tagName !== 'STYLE') {
          const val = textNode.nodeValue || '';
          if (val.length > 0) {
            const start = rawFull.length;
            rawFull += val;
            nodes.push({ node: textNode, start, end: rawFull.length });
          }
        }
        current = walker.nextNode();
      }
      if (!rawFull) continue;

      const { norm, map } = normalizeWithMap(rawFull);
      let matchIdx = norm.indexOf(needle);
      if (matchIdx < 0) {
        // Case-insensitive fallback (helpful for styled headings/small-caps)
        matchIdx = norm.toLowerCase().indexOf(needle.toLowerCase());
      }
      if (matchIdx < 0) {
        // Fallback: try matching without spaces (helps CJK line breaks / soft wraps)
        const compactNeedle = needle.replace(/\s+/g, '');
        if (compactNeedle.length >= 4) {
          const compactChars: string[] = [];
          const compactMap: number[] = [];
          for (let i = 0; i < rawFull.length; i++) {
            if (!/\s/.test(rawFull[i])) {
              compactChars.push(rawFull[i]);
              compactMap.push(i);
            }
          }
          const compactFull = compactChars.join('');
          const cIdx = compactFull.toLowerCase().indexOf(compactNeedle.toLowerCase());
          if (cIdx >= 0) {
            const rawStart = compactMap[cIdx];
            const rawEnd = compactMap[cIdx + compactNeedle.length - 1] + 1;
            wrapRangeInNodes(doc, nodes, rawStart, rawEnd, frag.id, frag.color);
          }
        }
        continue;
      }

      const rawStart = map[matchIdx];
      const rawEnd = map[matchIdx + needle.length - 1] + 1;
      wrapRangeInNodes(doc, nodes, rawStart, rawEnd, frag.id, frag.color);
    }

    return root.innerHTML;
  } catch {
    return html;
  }
}

function wrapRangeInNodes(
  doc: Document,
  nodes: { node: Text; start: number; end: number }[],
  rawStart: number,
  rawEnd: number,
  hlId: string,
  color: string,
): void {
  // Wrap in reverse order so splitting text nodes never invalidates earlier entries
  for (let i = nodes.length - 1; i >= 0; i--) {
    const entry = nodes[i];
    if (entry.end <= rawStart || entry.start >= rawEnd) continue;
    // Skip if already wrapped with the same highlight id
    if (entry.node.parentElement?.getAttribute('data-hl-id') === hlId) continue;

    const localStart = Math.max(0, rawStart - entry.start);
    const localEnd = Math.min(entry.node.length, rawEnd - entry.start);
    if (localEnd <= localStart) continue;

    let targetNode = entry.node;
    if (localStart > 0) {
      targetNode = targetNode.splitText(localStart);
    }
    const sliceLen = localEnd - localStart;
    if (sliceLen < targetNode.length) {
      targetNode.splitText(sliceLen);
    }

    const mark = doc.createElement('mark');
    mark.className = `reader-hl hl-${color}`;
    mark.setAttribute('data-hl-id', hlId);
    targetNode.parentNode?.insertBefore(mark, targetNode);
    mark.appendChild(targetNode);
  }
}

/**
 * Compute percentage bounding boxes on a PDF page's textSpans for inline highlight rendering.
 */
export function computePdfHighlightRects(
  textSpans: PdfTextSpan[] | undefined,
  highlights: HighlightItem[],
  unitIndex: number,
): PdfHighlightRect[] {
  if (!textSpans || textSpans.length === 0) return [];
  const frags = getHighlightFragmentsForUnit(highlights, unitIndex);
  if (frags.length === 0) return [];

  // Build concatenated compact text (ignoring spaces for robust PDF span matching)
  const chars: string[] = [];
  const charToSpan: number[] = [];
  for (let sIdx = 0; sIdx < textSpans.length; sIdx++) {
    const t = textSpans[sIdx].t || '';
    for (let c = 0; c < t.length; c++) {
      if (!/\s/.test(t[c])) {
        chars.push(t[c].toLowerCase());
        charToSpan.push(sIdx);
      }
    }
  }
  const fullCompact = chars.join('');
  if (!fullCompact) return [];

  const rects: PdfHighlightRect[] = [];
  for (const frag of frags) {
    const needle = frag.text.replace(/\s+/g, '').toLowerCase();
    if (needle.length < 2) continue;
    const pos = fullCompact.indexOf(needle);
    if (pos < 0) continue;

    const firstSpan = charToSpan[pos];
    const lastSpan = charToSpan[pos + needle.length - 1];
    for (let s = firstSpan; s <= lastSpan; s++) {
      const sp = textSpans[s];
      rects.push({
        highlightId: frag.id,
        color: frag.color,
        x: sp.x,
        y: sp.y,
        w: sp.w,
        h: sp.h,
      });
    }
  }
  return rects;
}

/**
 * Smartly join cross-page text fragments:
 * - Removes English end-of-line hyphenation when followed by a lowercase letter
 * - Inserts a single space between Latin words
 * - Joins CJK text seamlessly without spurious spaces
 */
export function mergeSpliceTexts(parts: string[]): string {
  let acc = '';
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    if (!acc) {
      acc = part;
      continue;
    }
    // English hyphenated word split across pages: "architec-" + "ture" -> "architecture"
    if (/[A-Za-z]-$/.test(acc) && /^[a-z]/.test(part)) {
      acc = acc.slice(0, -1) + part;
      continue;
    }
    const lastCh = acc[acc.length - 1];
    const firstCh = part[0];
    const bothCjk = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(lastCh) &&
      /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/.test(firstCh);
    if (bothCjk) {
      acc += part;
    } else if (/[A-Za-z0-9.,;:!?)]/.test(lastCh) && /[A-Za-z0-9(\["']/.test(firstCh)) {
      acc += ' ' + part;
    } else {
      acc += ' ' + part;
    }
  }
  return acc;
}

/**
 * Given a browser Selection inside a multi-page PDF continuous scroll container,
 * split the selected text per PDF page ([data-pdf-unit]) so cross-page drags
 * produce accurate per-page HighlightSegments and page range labels!
 */
export function extractCrossPageSegments(
  range: Range,
  fallbackUnitIndex: number,
  fallbackUnitLabel: string,
): { startUnit: number; endUnit: number; segments: HighlightSegment[]; mergedText: string } {
  const startEl =
    range.startContainer.nodeType === Node.ELEMENT_NODE
      ? (range.startContainer as HTMLElement)
      : range.startContainer.parentElement;
  const endEl =
    range.endContainer.nodeType === Node.ELEMENT_NODE
      ? (range.endContainer as HTMLElement)
      : range.endContainer.parentElement;

  const startBox = startEl?.closest('[data-pdf-unit]') as HTMLElement | null;
  const endBox = endEl?.closest('[data-pdf-unit]') as HTMLElement | null;

  if (!startBox || !endBox) {
    const txt = range.toString().trim();
    return {
      startUnit: fallbackUnitIndex,
      endUnit: fallbackUnitIndex,
      segments: [{ unitIndex: fallbackUnitIndex, unitLabel: fallbackUnitLabel, text: txt }],
      mergedText: txt,
    };
  }

  const startUnit = parseInt(startBox.getAttribute('data-pdf-unit') || String(fallbackUnitIndex), 10);
  const endUnit = parseInt(endBox.getAttribute('data-pdf-unit') || String(fallbackUnitIndex), 10);
  const minU = Math.min(startUnit, endUnit);
  const maxU = Math.max(startUnit, endUnit);

  if (minU === maxU) {
    const txt = range.toString().trim();
    const lbl = startBox.getAttribute('data-pdf-label') || fallbackUnitLabel;
    return {
      startUnit: minU,
      endUnit: minU,
      segments: [{ unitIndex: minU, unitLabel: lbl, text: txt }],
      mergedText: txt,
    };
  }

  // Multi-page drag! Compute the intersection of `range` with each page's `.pdf-text-layer`
  const container = startBox.parentElement;
  const segments: HighlightSegment[] = [];
  if (container) {
    const pageBoxes = Array.from(container.querySelectorAll<HTMLElement>('[data-pdf-unit]'));
    for (const box of pageBoxes) {
      const u = parseInt(box.getAttribute('data-pdf-unit') || '-1', 10);
      if (u < minU || u > maxU) continue;
      const layer = box.querySelector('.pdf-text-layer');
      if (!layer) continue;

      const pageRange = document.createRange();
      pageRange.selectNodeContents(layer);

      // Intersect `range` with `pageRange`
      if (range.compareBoundaryPoints(Range.START_TO_START, pageRange) > 0) {
        pageRange.setStart(range.startContainer, range.startOffset);
      }
      if (range.compareBoundaryPoints(Range.END_TO_END, pageRange) < 0) {
        pageRange.setEnd(range.endContainer, range.endOffset);
      }

      const txt = pageRange.toString().trim();
      if (txt) {
        const lbl = box.getAttribute('data-pdf-label') || `第 ${u + 1} 页`;
        segments.push({ unitIndex: u, unitLabel: lbl, text: txt });
      }
    }
  }

  if (segments.length === 0) {
    const txt = range.toString().trim();
    return {
      startUnit: minU,
      endUnit: maxU,
      segments: [{ unitIndex: minU, unitLabel: `第 ${minU + 1} 页`, text: txt }],
      mergedText: txt,
    };
  }

  return {
    startUnit: minU,
    endUnit: maxU,
    segments,
    mergedText: mergeSpliceTexts(segments.map((s) => s.text)),
  };
}

/**
 * Extract translatable English block paragraphs from HTML for bilingual side-by-side mode.
 */
export function extractBilingualBlocks(html: string): string[] {
  if (!html) return [];
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div id="__bi_root">${html}</div>`, 'text/html');
    const root = doc.getElementById('__bi_root');
    if (!root) return [];
    const blocks: string[] = [];
    const seen = new Set<string>();
    const els = root.querySelectorAll('p, h1, h2, h3, h4, li, blockquote');
    for (const el of Array.from(els)) {
      if (el.classList.contains('article-meta-line')) continue;
      // Avoid double-extracting nested p inside blockquote/li
      if (el.tagName === 'BLOCKQUOTE' && el.querySelector('p')) continue;
      if (el.tagName === 'LI' && el.querySelector('p')) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt.length < 4) continue;
      const latin = (txt.match(/[A-Za-z]/g) || []).length;
      const cjk = (txt.match(/[\u4e00-\u9fff]/g) || []).length;
      if (latin >= 4 && latin > cjk * 1.4 && !seen.has(txt)) {
        seen.add(txt);
        blocks.push(txt);
      }
    }
    return blocks;
  } catch {
    return [];
  }
}

/**
 * Inject bilingual Chinese translations right below each matched English block in HTML.
 */
export function injectBilingualTranslations(
  html: string,
  translations: Record<string, string>,
): string {
  if (!html || Object.keys(translations).length === 0) return html;
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(`<div id="__bi_root">${html}</div>`, 'text/html');
    const root = doc.getElementById('__bi_root');
    if (!root) return html;
    const els = root.querySelectorAll('p, h1, h2, h3, h4, li, blockquote');
    for (const el of Array.from(els)) {
      if (el.classList.contains('article-meta-line')) continue;
      if (el.tagName === 'BLOCKQUOTE' && el.querySelector('p')) continue;
      if (el.tagName === 'LI' && el.querySelector('p')) continue;
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      const zh = translations[txt];
      if (!zh) continue;
      const zhEl = doc.createElement('div');
      zhEl.className = 'bilingual-zh';
      zhEl.textContent = zh;
      el.insertAdjacentElement('afterend', zhEl);
    }
    return root.innerHTML;
  } catch {
    return html;
  }
}

/**
 * Estimate word count and reading time for a unit's plain text.
 */
export function estimateReadingStats(text: string): { words: number; minutes: number } {
  const clean = (text || '').trim();
  if (!clean) return { words: 0, minutes: 0 };
  const cjkCount = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (clean.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9'-]+/g) || []).length;
  const totalWords = cjkCount + enWords;
  const mins = Math.max(1, Math.round(cjkCount / 360 + enWords / 210));
  return { words: totalWords, minutes: mins };
}

/**
 * Split text cleanly into sentences for reliable Web Speech TTS playback.
 */
export function splitIntoSpeechSentences(text: string): string[] {
  const raw = (text || '').replace(/\r/g, '').trim();
  if (!raw) return [];
  const chunks: string[] = [];
  for (const para of raw.split(/\n+/)) {
    const p = para.trim();
    if (!p) continue;
    const parts = p.split(/(?<=[。！？.!?；;])\s*/);
    for (const part of parts) {
      const s = part.trim();
      if (s.length >= 2) {
        if (s.length <= 220) {
          chunks.push(s);
        } else {
          // Break ultra-long run-on sentences cleanly
          for (let i = 0; i < s.length; i += 200) {
            chunks.push(s.slice(i, i + 200));
          }
        }
      }
    }
  }
  return chunks;
}
