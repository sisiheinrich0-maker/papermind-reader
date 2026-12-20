import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  App as McpApp,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  Bookmark,
  BookmarkPlus,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Columns2,
  Copy,
  Crop,
  FileText,
  FolderSync,
  Globe,
  Headphones,
  Highlighter,
  Languages,
  Layers,
  Library,
  Link2,
  List,
  MessageSquarePlus,
  Paperclip,
  Pause,
  Play,
  Plus,
  ScrollText,
  Search,
  Send,
  Settings,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Trash2,
  Undo2,
  Upload,
  Volume2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BookItem,
  BookmarkItem,
  HighlightColor,
  HighlightItem,
  HighlightSegment,
  NoteItem,
  PageMarginPreset,
  PaperTheme,
  ReaderSettings,
  ReadingFont,
  ReadingLayout,
  SearchHit,
  TranslationResult,
  UnitData,
  VocabItem,
} from './types';
import {
  applyHighlightsToHtml,
  computePdfHighlightRects,
  estimateReadingStats,
  extractBilingualBlocks,
  extractCrossPageSegments,
  injectBilingualTranslations,
  mergeSpliceTexts,
  normalizeHighlightColor,
  splitIntoSpeechSentences,
} from './highlights';

type DrawerKind = null | 'toc' | 'search' | 'notes' | 'settings';
type AiScope = 'page' | 'next2' | 'next3' | 'chapter';

interface SelectionState {
  text: string;
  x: number;
  y: number;
  bottomY: number;
  startUnit: number;
  endUnit: number;
  rangeLabel: string;
  segments: HighlightSegment[];
}

interface ActiveHighlightPopover {
  item: HighlightItem;
  x: number;
  y: number;
}

const HIGHLIGHT_COLORS: { id: HighlightColor; label: string; dot: string }[] = [
  { id: 'amber', label: '暖黄', dot: '#facc15' },
  { id: 'green', label: '青绿', dot: '#4ade80' },
  { id: 'blue', label: '晴蓝', dot: '#60a5fa' },
  { id: 'pink', label: '柔粉', dot: '#f472b6' },
];

interface TranslationCardState {
  text: string;
  x: number;
  y: number;
  loading: boolean;
  error: string | null;
  result: TranslationResult | null;
}

const FONT_SIZE_MIN = 14;
const FONT_SIZE_MAX = 56;
const FONT_SIZE_PRESETS = [18, 24, 30, 38, 46, 56];

function isMostlyEnglish(text: string): boolean {
  const latin = (text.match(/[A-Za-z]/g) || []).length;
  const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  return latin >= 2 && latin > cjk * 1.5;
}

function speakText(text: string, lang = 'en-US'): boolean {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text.slice(0, 300));
    utter.lang = lang.startsWith('zh') ? 'zh-CN' : 'en-US';
    utter.rate = 0.95;
    window.speechSynthesis.speak(utter);
    return true;
  } catch {
    return false;
  }
}

const PAPER_THEMES: { id: PaperTheme; label: string; dotBg: string }[] = [
  { id: 'paper', label: '暖米纸', dotBg: '#f7f2e7' },
  { id: 'parchment', label: '羊皮纸', dotBg: '#efe4ce' },
  { id: 'green', label: '护眼绿', dotBg: '#e4eed2' },
  { id: 'darkpaper', label: '夜间纸', dotBg: '#252420' },
  { id: 'system', label: '跟随系统', dotBg: 'linear-gradient(135deg,#fff 50%,#222 50%)' },
];

const CHINESE_FONTS: { id: ReadingFont; label: string; cssVar: string }[] = [
  { id: 'serif', label: '宋体 / 衬线', cssVar: 'var(--font-reading-serif)' },
  { id: 'kai', label: '楷体阅读', cssVar: 'var(--font-reading-kai)' },
  { id: 'fangsong', label: '仿宋书卷', cssVar: 'var(--font-reading-fangsong)' },
  { id: 'sans', label: '微软雅黑 / 黑体', cssVar: 'var(--font-reading-sans)' },
  { id: 'rounded', label: '柔圆体', cssVar: 'var(--font-reading-rounded)' },
  { id: 'mono', label: '等宽技术体', cssVar: 'var(--font-reading-mono)' },
];

const ENGLISH_FONTS: { id: ReadingFont; label: string; cssVar: string }[] = [
  { id: 'en-georgia', label: 'Georgia 经典报刊', cssVar: 'var(--font-reading-en-georgia)' },
  { id: 'en-palatino', label: 'Bookerly / Palatino', cssVar: 'var(--font-reading-en-palatino)' },
  { id: 'en-garamond', label: 'Garamond 文学书卷', cssVar: 'var(--font-reading-en-garamond)' },
  { id: 'en-cambria', label: 'Cambria 学术精读', cssVar: 'var(--font-reading-en-cambria)' },
  { id: 'en-humanist', label: 'Calibri 人文无衬线', cssVar: 'var(--font-reading-en-humanist)' },
  { id: 'en-open', label: 'Verdana 宽松易读', cssVar: 'var(--font-reading-en-open)' },
];

const ALL_READING_FONTS = [...CHINESE_FONTS, ...ENGLISH_FONTS];

const TTS_RATES = [0.85, 1.0, 1.25, 1.5, 1.85];

function getReadingFontCss(font: ReadingFont): string {
  return ALL_READING_FONTS.find((f) => f.id === font)?.cssVar || 'var(--font-reading-serif)';
}

const DEFAULT_SETTINGS: ReaderSettings = {
  obsidianDir: '',
  fontSize: 18,
  lineHeight: 1.75,
  fontFamily: 'serif',
  paperTheme: 'paper',
  pdfViewMode: 'page',
  pdfCropMargins: false,
  readingLayout: 'paginated',
  pageMargin: 'normal',
  paraSpacing: 0.8,
  firstLineIndent: false,
  autoTranslate: false,
  lastBookId: '',
};

const COL_GAP = 56;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function copyFallback(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function App() {
  const mcpRef = useRef<McpApp | null>(null);
  const readingAreaRef = useRef<HTMLDivElement | null>(null);
  const columnsViewportRef = useRef<HTMLDivElement | null>(null);
  const columnsTrackRef = useRef<HTMLDivElement | null>(null);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const pdfStageRef = useRef<HTMLDivElement | null>(null);
  const pdfScrollViewportRef = useRef<HTMLDivElement | null>(null);
  const pdfPageCacheRef = useRef<Map<string, UnitData>>(new Map());
  const scrollSaveTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const wheelLockUntilRef = useRef<number>(0);

  const [connected, setConnected] = useState(false);
  const [transportMode, setTransportMode] = useState<'mcp' | 'http'>('mcp');
  const transportModeRef = useRef<'mcp' | 'http'>('mcp');
  const [canMessage, setCanMessage] = useState(false);
  const [canUpdateContext, setCanUpdateContext] = useState(false);
  const [canOpenLinks, setCanOpenLinks] = useState(false);

  const [view, setView] = useState<'library' | 'reader'>('library');
  const [books, setBooks] = useState<BookItem[]>([]);
  const [activeBook, setActiveBook] = useState<BookItem | null>(null);
  const [unitIndex, setUnitIndex] = useState(0);
  const [unitData, setUnitData] = useState<UnitData | null>(null);
  const [loadingUnit, setLoadingUnit] = useState(false);
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_SETTINGS);
  const [highlights, setHighlights] = useState<HighlightItem[]>([]);
  const [notes, setNotes] = useState<NoteItem[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [vocabulary, setVocabulary] = useState<VocabItem[]>([]);

  // Horizontal pagination state for EPUB / TXT / MD / PDF-Reflow
  const [colWidth, setColWidth] = useState(520);
  const [subPage, setSubPage] = useState(0);
  const [subPageCount, setSubPageCount] = useState(1);
  const pendingSubPageTarget = useRef<number | 'last' | 'ratio'>(0);
  const hasPendingTarget = useRef(false);
  const pendingScrollRatio = useRef(0);

  // PDF Fit-Page container size, zoom & Continuous Scroll Pages (Scheme B)
  const [pdfZoom, setPdfZoom] = useState(1.0);
  const [pdfStageSize, setPdfStageSize] = useState<{ w: number; h: number }>({ w: 500, h: 680 });
  const [pdfScrollPages, setPdfScrollPages] = useState<UnitData[]>([]);
  const [pdfScrollLoading, setPdfScrollLoading] = useState<'prev' | 'next' | null>(null);
  const pdfScrollBookRef = useRef<string>('');

  const [drawer, setDrawer] = useState<DrawerKind>(null);
  const [notesTab, setNotesTab] = useState<'notes' | 'highlights' | 'vocab' | 'bookmarks'>('notes');
  const [selection, setSelection] = useState<SelectionState | null>(null);
  const [activeHighlight, setActiveHighlight] = useState<ActiveHighlightPopover | null>(null);
  const [hlNoteDraft, setHlNoteDraft] = useState('');
  const pendingLocateHighlightIdRef = useRef<string | null>(null);
  const [translationCard, setTranslationCard] = useState<TranslationCardState | null>(null);

  // Bilingual Side-by-Side Mode (#1)
  const [bilingualMode, setBilingualMode] = useState(false);
  const [bilingualLoading, setBilingualLoading] = useState(false);
  const [bilingualMap, setBilingualMap] = useState<Record<string, string>>({});

  // Audio TTS Listening Mode (#6)
  const [showTtsBar, setShowTtsBar] = useState(false);
  const [ttsPlaying, setTtsPlaying] = useState(false);
  const [ttsSentences, setTtsSentences] = useState<string[]>([]);
  const [ttsIndex, setTtsIndex] = useState(0);
  const [ttsRate, setTtsRate] = useState(1.0);
  const ttsPlayingRef = useRef(false);

  // Bookshelf Filter & Search (#4)
  const [libraryFilter, setLibraryFilter] = useState<'all' | 'ebook' | 'web' | 'clip'>('all');
  const [libraryQuery, setLibraryQuery] = useState('');
  const [copiedTrans, setCopiedTrans] = useState(false);
  const translateSeqRef = useRef(0);
  const [toast, setToast] = useState<string | null>(null);
  const [jumpInput, setJumpInput] = useState('1');

  // Scheme A: Cross-Page Splice Basket
  const [spliceParts, setSpliceParts] = useState<HighlightSegment[]>([]);

  // Scheme C: Multi-Page AI Range Picker & Quick AI Ask Bar
  const [showAiBar, setShowAiBar] = useState(false);
  const [aiQuestion, setAiQuestion] = useState('');
  const [aiAskScope, setAiAskScope] = useState<AiScope>('page');
  const [showRangePopover, setShowRangePopover] = useState(false);
  const [rangeStartInput, setRangeStartInput] = useState('1');
  const [rangeEndInput, setRangeEndInput] = useState('2');
  const [loadingRange, setLoadingRange] = useState(false);

  // Import & Upload state
  const [importTab, setImportTab] = useState<'url' | 'text' | 'file'>('url');
  const [dragging, setDragging] = useState(false);
  const [pathInput, setPathInput] = useState('');
  const [urlInput, setUrlInput] = useState('');
  const [clipTitle, setClipTitle] = useState('');
  const [clipContent, setClipContent] = useState('');
  const [clipSourceUrl, setClipSourceUrl] = useState('');
  const [importingText, setImportingText] = useState<string | null>(null);

  // Search drawer state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchHit[]>([]);
  const [searching, setSearching] = useState(false);

  // New note form state
  const [showNewNote, setShowNewNote] = useState(false);
  const [newNoteTitle, setNewNoteTitle] = useState('');
  const [newNoteContent, setNewNoteContent] = useState('');

  // Settings form state
  const [obsidianDraft, setObsidianDraft] = useState('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const callTool = useCallback(async (name: string, args: Record<string, unknown> = {}) => {
    if (transportModeRef.current === 'http') {
      const resp = await fetch(`/api/tool/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(args),
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as {
        isError?: boolean;
        text?: string;
        structuredContent?: Record<string, unknown>;
      };
      if (data.isError) {
        const errMsg =
          (data.structuredContent as { error?: string } | undefined)?.error ||
          data.text ||
          '操作失败';
        throw new Error(String(errMsg));
      }
      return (data.structuredContent ?? {}) as Record<string, unknown>;
    }

    const app = mcpRef.current;
    if (!app) throw new Error('尚未连接到宿主');
    const res = await app.callServerTool({ name, arguments: args });
    if (res.isError) {
      const errMsg =
        (res.structuredContent as { error?: string } | undefined)?.error ||
        (res.content?.[0] && 'text' in res.content[0] ? res.content[0].text : '操作失败');
      throw new Error(String(errMsg));
    }
    return (res.structuredContent ?? {}) as Record<string, unknown>;
  }, []);

  const isPdfPageView = Boolean(
    activeBook && unitData && unitData.format === 'pdf' && unitData.pdfMode === 'page',
  );
  const isScrollLayout = settings.readingLayout === 'scroll';

  const fetchPdfPageCached = useCallback(
    async (bookId: string, idx: number, cropOverride?: boolean): Promise<UnitData> => {
      const crop = cropOverride ?? settings.pdfCropMargins;
      const key = `${bookId}:${idx}:${crop ? '1' : '0'}`;
      const hit = pdfPageCacheRef.current.get(key);
      if (hit) return hit;
      const data = (await callTool('app_get_unit', {
        book_id: bookId,
        unit_index: idx,
        pdf_mode: 'page',
        zoom: 1.75,
        crop_margins: crop,
      })) as unknown as UnitData;
      // Keep cache bounded
      if (pdfPageCacheRef.current.size > 20) {
        const oldest = pdfPageCacheRef.current.keys().next().value;
        if (oldest) pdfPageCacheRef.current.delete(oldest);
      }
      pdfPageCacheRef.current.set(key, data);
      return data;
    },
    [callTool, settings.pdfCropMargins],
  );

  const persistProgress = useCallback(
    (bookId: string, uIdx: number, ratio: number) => {
      void callTool('app_save_progress', {
        book_id: bookId,
        unit_index: uIdx,
        scroll_ratio: ratio,
      }).catch(() => {});
    },
    [callTool],
  );

  const loadUnit = useCallback(
    async (
      book: BookItem,
      idx: number,
      opts?: {
        pdfMode?: 'page' | 'reflow';
        cropMargins?: boolean;
        targetSubPage?: number | 'last' | 'ratio';
        ratio?: number;
      },
    ) => {
      const clamped = Math.max(0, Math.min(Math.max(0, book.totalUnits - 1), idx));
      pendingSubPageTarget.current = opts?.targetSubPage ?? 0;
      hasPendingTarget.current = true;
      pendingScrollRatio.current = opts?.ratio ?? 0;
      setUnitIndex(clamped);
      setJumpInput(String(clamped + 1));
      setSelection(null);
      setActiveHighlight(null);
      setTranslationCard(null);
      setLoadingUnit(true);
      try {
        const mode = opts?.pdfMode ?? settings.pdfViewMode;
        const crop = opts?.cropMargins ?? settings.pdfCropMargins;
        const data = (await callTool('app_get_unit', {
          book_id: book.id,
          unit_index: clamped,
          pdf_mode: mode,
          zoom: 1.75,
          crop_margins: crop,
        })) as unknown as UnitData;
        if (book.format === 'pdf' && mode === 'page') {
          pdfPageCacheRef.current.set(`${book.id}:${clamped}:${crop ? '1' : '0'}`, data);
          // Seed continuous scroll pages window cleanly on explicit jump
          setPdfScrollPages([data]);
          pdfScrollBookRef.current = book.id;
        }
        setUnitData(data);
        setSubPage(0);
        setSubPageCount(1);
        persistProgress(book.id, clamped, opts?.ratio ?? 0);
        setBooks((prev) =>
          prev.map((b) => (b.id === book.id ? { ...b, currentUnit: clamped } : b)),
        );
      } catch (e) {
        showToast(`加载内容失败：${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setLoadingUnit(false);
      }
    },
    [callTool, persistProgress, settings.pdfCropMargins, settings.pdfViewMode, showToast],
  );

  const loadState = useCallback(
    async (bookId?: string | null, targetUnit?: number | null, forceView?: 'library' | 'reader') => {
      try {
        const data = await callTool('app_get_state', bookId ? { book_id: bookId } : {});
        const loadedBooks = (data.books as BookItem[]) || [];
        const loadedSettings: ReaderSettings = {
          ...DEFAULT_SETTINGS,
          ...((data.settings as Partial<ReaderSettings>) || {}),
        };
        const loadedActive = (data.activeBook as BookItem | null) || null;
        const loadedHighlights = (data.highlights as HighlightItem[]) || [];
        const loadedNotes = (data.notes as NoteItem[]) || [];
        const loadedBookmarks = (data.bookmarks as BookmarkItem[]) || [];
        const loadedVocab = (data.vocabulary as VocabItem[]) || [];

        setBooks(loadedBooks);
        setSettings(loadedSettings);
        setObsidianDraft(loadedSettings.obsidianDir || '');
        setHighlights(loadedHighlights);
        setNotes(loadedNotes);
        setBookmarks(loadedBookmarks);
        setVocabulary(loadedVocab);

        if (loadedActive && forceView !== 'library') {
          if (activeBook?.id !== loadedActive.id) {
            setSpliceParts([]);
            setPdfScrollPages([]);
            setBilingualMode(false);
            setShowTtsBar(false);
            if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
              window.speechSynthesis.cancel();
            }
          }
          setActiveBook(loadedActive);
          setView('reader');
          const startIdx =
            targetUnit !== undefined && targetUnit !== null
              ? targetUnit
              : loadedActive.currentUnit || 0;
          const useRatio = targetUnit === undefined || targetUnit === null;
          await loadUnit(loadedActive, startIdx, {
            pdfMode: loadedSettings.pdfViewMode,
            cropMargins: loadedSettings.pdfCropMargins,
            targetSubPage: useRatio ? 'ratio' : 0,
            ratio: useRatio ? loadedActive.scrollRatio || 0 : 0,
          });
        } else {
          setActiveBook(loadedActive);
          setView('library');
        }
      } catch (e) {
        showToast(`读取书库失败：${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [callTool, loadUnit, showToast],
  );

  // Connect Dual-Mode Transport: MCP App SDK (embedded) OR Standalone HTTP Bridge (browser)
  useEffect(() => {
    const startHttpStandalone = async () => {
      transportModeRef.current = 'http';
      setTransportMode('http');
      setConnected(true);
      const params = new URLSearchParams(window.location.search);
      const qBook = params.get('book');
      const qUnitRaw = params.get('unit');
      const qUnit = qUnitRaw !== null && !Number.isNaN(parseInt(qUnitRaw, 10))
        ? parseInt(qUnitRaw, 10)
        : null;
      const qView = params.get('view') === 'library'
        ? 'library'
        : params.get('view') === 'reader'
          ? 'reader'
          : undefined;
      await loadState(qBook, qUnit, qView);
    };

    const isTopWindow = typeof window !== 'undefined' && window.parent === window;
    if (isTopWindow) {
      void startHttpStandalone();
      return;
    }

    const app = new McpApp({ name: 'PaperMind AI Reader', version: '1.3.0' }, {});
    mcpRef.current = app;

    let initialToolHandled = false;

    app.ontoolresult = (result) => {
      initialToolHandled = true;
      const sc = (result.structuredContent || {}) as {
        view?: 'library' | 'reader';
        activeBookId?: string | null;
        targetUnit?: number | null;
      };
      void loadState(sc.activeBookId ?? null, sc.targetUnit ?? null, sc.view);
    };

    app.onhostcontextchanged = (ctx) => {
      if (ctx.theme) applyDocumentTheme(ctx.theme);
      if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    };

    void (async () => {
      try {
        await app.connect();
        transportModeRef.current = 'mcp';
        setTransportMode('mcp');
        setConnected(true);
        const ctx = app.getHostContext();
        if (ctx?.theme) applyDocumentTheme(ctx.theme);
        if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);

        const caps = app.getHostCapabilities() as Record<string, unknown> | undefined;
        if (caps) {
          setCanMessage(Boolean(caps.message));
          setCanUpdateContext(Boolean(caps.updateModelContext));
          setCanOpenLinks(Boolean(caps.openLinks));
        }

        window.setTimeout(() => {
          if (!initialToolHandled) {
            void loadState(null, null);
          }
        }, 250);
      } catch (err) {
        // Fallback to HTTP bridge if hosted inside a plain webview
        try {
          const health = await fetch('/api/health');
          if (health.ok) {
            await startHttpStandalone();
            return;
          }
        } catch {
          // ignore
        }
        showToast(`连接失败：${err instanceof Error ? err.message : String(err)}`);
      }
    })();
  }, [loadState, showToast]);

  // Measure exact integer viewport width (ResizeObserver) — paginated mode only
  useLayoutEffect(() => {
    if (view !== 'reader' || isPdfPageView || isScrollLayout) return;
    const vp = columnsViewportRef.current;
    if (!vp) return;
    const measureW = () => {
      // Floor to even integer so DPI scaling & center alignment never produce sub-pixel clipping
      const raw = Math.floor(vp.clientWidth);
      const exactW = Math.max(200, raw - (raw % 2));
      setColWidth((prev) => (prev === exactW ? prev : exactW));
    };
    measureW();
    const ro = new ResizeObserver(measureW);
    ro.observe(vp);
    return () => ro.disconnect();
  }, [view, isPdfPageView, isScrollLayout, loadingUnit, unitData]);

  // Recalculate exact page count whenever committed colWidth / content / typography changes
  const recalcPageCount = useCallback(
    (applyPendingTarget = false) => {
      const track = columnsTrackRef.current;
      if (!track || colWidth < 200) return;
      const step = colWidth + COL_GAP;
      const totalW = track.scrollWidth;
      const count = Math.max(1, Math.round((totalW + COL_GAP) / step));
      setSubPageCount(count);

      setSubPage((prev) => {
        let next = prev;
        if (applyPendingTarget && hasPendingTarget.current) {
          const target = pendingSubPageTarget.current;
          if (target === 'last') {
            next = count - 1;
          } else if (target === 'ratio') {
            next = Math.min(
              count - 1,
              Math.max(0, Math.round(pendingScrollRatio.current * (count - 1))),
            );
          } else {
            next = Math.min(count - 1, Math.max(0, target));
          }
          hasPendingTarget.current = false;
          pendingSubPageTarget.current = 0;
        } else {
          next = Math.min(count - 1, Math.max(0, prev));
        }
        track.scrollLeft = next * step;
        return next;
      });
    },
    [colWidth],
  );

  useLayoutEffect(() => {
    if (view !== 'reader' || isPdfPageView || isScrollLayout || loadingUnit || !unitData) return;
    const raf = window.requestAnimationFrame(() => recalcPageCount(true));
    const vp = columnsViewportRef.current;
    const imgs = vp ? vp.querySelectorAll('img') : [];
    const onImgLoad = () => recalcPageCount(false);
    imgs.forEach((img) => img.addEventListener('load', onImgLoad));
    return () => {
      window.cancelAnimationFrame(raf);
      imgs.forEach((img) => img.removeEventListener('load', onImgLoad));
    };
  }, [
    view,
    isPdfPageView,
    isScrollLayout,
    loadingUnit,
    unitData,
    colWidth,
    settings.fontSize,
    settings.lineHeight,
    settings.fontFamily,
    settings.pageMargin,
    settings.paraSpacing,
    settings.firstLineIndent,
    bilingualMode,
    bilingualMap,
    recalcPageCount,
  ]);

  // Sync scrollLeft whenever subPage or colWidth changes
  useEffect(() => {
    if (!columnsTrackRef.current || isPdfPageView || isScrollLayout) return;
    columnsTrackRef.current.scrollLeft = subPage * (colWidth + COL_GAP);
    if (activeBook && subPageCount > 1) {
      persistProgress(activeBook.id, unitIndex, subPage / Math.max(1, subPageCount - 1));
    }
  }, [
    subPage,
    colWidth,
    subPageCount,
    isPdfPageView,
    isScrollLayout,
    activeBook,
    unitIndex,
    persistProgress,
  ]);

  // Restore scroll position for EPUB / TXT / MD / PDF-Reflow continuous scroll mode
  useLayoutEffect(() => {
    if (view !== 'reader' || isPdfPageView || !isScrollLayout || loadingUnit || !unitData) return;
    const vp = scrollViewportRef.current;
    if (!vp) return;
    const raf = window.requestAnimationFrame(() => {
      const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
      if (hasPendingTarget.current) {
        if (pendingSubPageTarget.current === 'last') {
          vp.scrollTop = maxScroll;
        } else if (pendingSubPageTarget.current === 'ratio') {
          vp.scrollTop = Math.round(pendingScrollRatio.current * maxScroll);
        } else {
          vp.scrollTop = 0;
        }
        hasPendingTarget.current = false;
        pendingSubPageTarget.current = 0;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [view, isPdfPageView, isScrollLayout, loadingUnit, unitData]);

  // Observe PDF stage size for exact Fit-Page (paginated) or Fit-Width (scroll) sizing
  useLayoutEffect(() => {
    if (view !== 'reader' || !isPdfPageView) return;
    const stage = isScrollLayout ? pdfScrollViewportRef.current : pdfStageRef.current;
    if (!stage) return;
    const updateSize = () => {
      setPdfStageSize({
        w: Math.max(220, stage.clientWidth - (isScrollLayout ? 36 : 12)),
        h: Math.max(220, stage.clientHeight - 12),
      });
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(stage);
    return () => ro.disconnect();
  }, [view, isPdfPageView, isScrollLayout, unitData]);

  // Seed continuous 3-page window when entering PDF Scroll mode
  useEffect(() => {
    if (view !== 'reader' || !isPdfPageView || !isScrollLayout || !activeBook || !unitData) return;
    let cancelled = false;
    const bookId = activeBook.id;
    const total = activeBook.totalUnits;

    const alreadyHasWindow =
      pdfScrollBookRef.current === bookId &&
      pdfScrollPages.some((p) => p.unitIndex === unitIndex) &&
      (pdfScrollPages.length >= Math.min(2, total) || unitIndex >= total - 1);
    if (alreadyHasWindow) return;

    void (async () => {
      const targets: number[] = [];
      for (let idx = unitIndex; idx <= Math.min(total - 1, unitIndex + 2); idx++) {
        targets.push(idx);
      }
      try {
        const fetched = await Promise.all(targets.map((i) => fetchPdfPageCached(bookId, i)));
        if (cancelled) return;
        pdfScrollBookRef.current = bookId;
        setPdfScrollPages(fetched);
      } catch {
        // Keep current page at minimum
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    view,
    isPdfPageView,
    isScrollLayout,
    activeBook,
    unitData,
    unitIndex,
    pdfScrollPages,
    fetchPdfPageCached,
  ]);

  const loadPrevPdfScrollPage = useCallback(async () => {
    if (!activeBook || pdfScrollLoading || pdfScrollPages.length === 0) return;
    const firstIdx = pdfScrollPages[0].unitIndex;
    if (firstIdx <= 0) return;
    const vp = pdfScrollViewportRef.current;
    const prevScrollH = vp?.scrollHeight || 0;
    const prevScrollTop = vp?.scrollTop || 0;
    setPdfScrollLoading('prev');
    try {
      const page = await fetchPdfPageCached(activeBook.id, firstIdx - 1);
      setPdfScrollPages((prev) => {
        if (prev.some((p) => p.unitIndex === page.unitIndex)) return prev;
        return [page, ...prev];
      });
      window.requestAnimationFrame(() => {
        if (vp) {
          const delta = vp.scrollHeight - prevScrollH;
          vp.scrollTop = prevScrollTop + delta;
        }
      });
    } catch (e) {
      showToast(`加载上一页失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPdfScrollLoading(null);
    }
  }, [activeBook, fetchPdfPageCached, pdfScrollLoading, pdfScrollPages, showToast]);

  const loadNextPdfScrollPage = useCallback(async () => {
    if (!activeBook || pdfScrollLoading || pdfScrollPages.length === 0) return;
    const lastIdx = pdfScrollPages[pdfScrollPages.length - 1].unitIndex;
    if (lastIdx >= activeBook.totalUnits - 1) return;
    setPdfScrollLoading('next');
    try {
      const page = await fetchPdfPageCached(activeBook.id, lastIdx + 1);
      setPdfScrollPages((prev) => {
        if (prev.some((p) => p.unitIndex === page.unitIndex)) return prev;
        return [...prev, page];
      });
    } catch (e) {
      showToast(`加载下一页失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setPdfScrollLoading(null);
    }
  }, [activeBook, fetchPdfPageCached, pdfScrollLoading, pdfScrollPages, showToast]);

  const handlePdfFeedScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (!activeBook) return;
      const vp = e.currentTarget;
      // Auto-append next page when scrolling near bottom
      if (
        !pdfScrollLoading &&
        vp.scrollHeight - vp.scrollTop - vp.clientHeight < 360 &&
        pdfScrollPages.length > 0 &&
        pdfScrollPages[pdfScrollPages.length - 1].unitIndex < activeBook.totalUnits - 1 &&
        pdfScrollPages.length < 10
      ) {
        void loadNextPdfScrollPage();
      }
      // Track which page is currently centered in viewport
      const midY = vp.getBoundingClientRect().top + vp.clientHeight * 0.4;
      const boxes = vp.querySelectorAll<HTMLElement>('[data-pdf-unit]');
      let activeIdx = unitIndex;
      for (const box of Array.from(boxes)) {
        const r = box.getBoundingClientRect();
        if (r.top <= midY && r.bottom >= midY) {
          const parsed = parseInt(box.getAttribute('data-pdf-unit') || '', 10);
          if (!Number.isNaN(parsed)) {
            activeIdx = parsed;
            break;
          }
        }
      }
      if (activeIdx !== unitIndex) {
        setUnitIndex(activeIdx);
        setJumpInput(String(activeIdx + 1));
        const matched = pdfScrollPages.find((p) => p.unitIndex === activeIdx);
        if (matched) setUnitData(matched);
        if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
        scrollSaveTimerRef.current = window.setTimeout(() => {
          persistProgress(activeBook.id, activeIdx, 0);
        }, 400);
      }
    },
    [activeBook, loadNextPdfScrollPage, pdfScrollLoading, pdfScrollPages, persistProgress, unitIndex],
  );

  const handleHtmlScroll = useCallback(
    (e: React.UIEvent<HTMLDivElement>) => {
      if (!activeBook) return;
      const vp = e.currentTarget;
      const maxScroll = Math.max(1, vp.scrollHeight - vp.clientHeight);
      const ratio = Math.max(0, Math.min(1, vp.scrollTop / maxScroll));
      if (scrollSaveTimerRef.current) window.clearTimeout(scrollSaveTimerRef.current);
      scrollSaveTimerRef.current = window.setTimeout(() => {
        persistProgress(activeBook.id, unitIndex, ratio);
      }, 450);
    },
    [activeBook, persistProgress, unitIndex],
  );

  // Computed PDF box pixel dimensions for any given page
  const getPdfBoxStyle = useCallback(
    (page?: UnitData | null) => {
      const pw = page?.pageWidth || 595;
      const ph = page?.pageHeight || 842;
      const baseScale = isScrollLayout
        ? Math.min(pdfStageSize.w / pw, 1.35)
        : Math.min(pdfStageSize.w / pw, pdfStageSize.h / ph);
      const scale = Math.max(0.2, baseScale * pdfZoom);
      return {
        width: `${Math.floor(pw * scale)}px`,
        height: `${Math.floor(ph * scale)}px`,
      };
    },
    [isScrollLayout, pdfStageSize, pdfZoom],
  );

  // Bilingual batch translation effect (#1)
  useEffect(() => {
    if (!bilingualMode || view !== 'reader' || isPdfPageView || !unitData) return;
    const raw = unitData.html || unitData.reflowHtml || '';
    if (!raw) return;
    const blocks = extractBilingualBlocks(raw);
    const missing = blocks.filter((b) => !bilingualMap[b]);
    if (missing.length === 0) return;

    let cancelled = false;
    setBilingualLoading(true);
    void (async () => {
      try {
        const nextEntries: Record<string, string> = {};
        const chunkSize = 18;
        for (let i = 0; i < missing.length; i += chunkSize) {
          if (cancelled) return;
          const slice = missing.slice(i, i + chunkSize);
          const res = await callTool('app_translate_blocks', {
            texts: slice,
            target_lang: 'zh-CN',
          });
          const translations = (res.translations as string[]) || [];
          slice.forEach((src, idx) => {
            if (translations[idx]) nextEntries[src] = translations[idx];
          });
          if (!cancelled && Object.keys(nextEntries).length > 0) {
            setBilingualMap((prev) => ({ ...prev, ...nextEntries }));
          }
        }
      } catch (e) {
        if (!cancelled) {
          showToast(`双语翻译失败：${e instanceof Error ? e.message : String(e)}`);
        }
      } finally {
        if (!cancelled) setBilingualLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [bilingualMode, bilingualMap, callTool, isPdfPageView, showToast, unitData, view]);

  // Inline-highlighted (+ optional bilingual) HTML for EPUB / TXT / MD / PDF-Reflow / Web / Clip
  const highlightedHtml = useMemo(() => {
    const raw = unitData?.html || unitData?.reflowHtml || '';
    if (!raw) return '';
    const withBi = bilingualMode ? injectBilingualTranslations(raw, bilingualMap) : raw;
    return applyHighlightsToHtml(withBi, highlights, unitIndex);
  }, [bilingualMap, bilingualMode, highlights, unitData, unitIndex]);

  // Reading word count & estimated reading time (#4)
  const readingStats = useMemo(
    () => estimateReadingStats(unitData?.plainText || ''),
    [unitData?.plainText],
  );

  // Precise highlight locate & flash (#2)
  const locateHighlightInDom = useCallback(
    (hlId: string) => {
      window.requestAnimationFrame(() => {
        const container = readingAreaRef.current;
        if (!container) return;
        const target =
          (container.querySelector(`mark[data-hl-id="${hlId}"]`) as HTMLElement | null) ||
          (container.querySelector(`.pdf-hl-rect[data-hl-id="${hlId}"]`) as HTMLElement | null);
        if (!target) return;

        if (!isPdfPageView && !isScrollLayout && columnsTrackRef.current) {
          const track = columnsTrackRef.current;
          const article = track.querySelector('.reader-article') as HTMLElement | null;
          if (article) {
            const relX =
              target.getBoundingClientRect().left -
              article.getBoundingClientRect().left;
            const step = Math.max(1, colWidth + COL_GAP);
            const targetSub = Math.max(0, Math.min(subPageCount - 1, Math.floor(relX / step)));
            setSubPage(targetSub);
          }
        } else {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }

        target.classList.remove('hl-flash');
        void target.offsetWidth;
        target.classList.add('hl-flash');
        window.setTimeout(() => target.classList.remove('hl-flash'), 1700);
      });
    },
    [colWidth, isPdfPageView, isScrollLayout, subPageCount],
  );

  useEffect(() => {
    if (loadingUnit || !pendingLocateHighlightIdRef.current) return;
    const hlId = pendingLocateHighlightIdRef.current;
    pendingLocateHighlightIdRef.current = null;
    const t = window.setTimeout(() => locateHighlightInDom(hlId), 90);
    return () => window.clearTimeout(t);
  }, [highlightedHtml, loadingUnit, locateHighlightInDom, unitData]);

  // Audio TTS Listening Mode (#6)
  const stopTts = useCallback(() => {
    ttsPlayingRef.current = false;
    setTtsPlaying(false);
    try {
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    } catch {
      // ignore
    }
  }, []);

  const speakSentenceAt = useCallback(
    (sentences: string[], idx: number, rate: number) => {
      if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
        showToast('当前环境暂不支持语音朗读');
        stopTts();
        return;
      }
      if (idx < 0 || idx >= sentences.length) {
        stopTts();
        showToast('本页朗读已完成');
        return;
      }
      window.speechSynthesis.cancel();
      const text = sentences[idx];
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = isMostlyEnglish(text) ? 'en-US' : 'zh-CN';
      utter.rate = rate;
      utter.onend = () => {
        if (!ttsPlayingRef.current) return;
        const nextIdx = idx + 1;
        setTtsIndex(nextIdx);
        speakSentenceAt(sentences, nextIdx, rate);
      };
      utter.onerror = () => {
        ttsPlayingRef.current = false;
        setTtsPlaying(false);
      };
      ttsPlayingRef.current = true;
      setTtsPlaying(true);
      setTtsIndex(idx);
      window.speechSynthesis.speak(utter);
    },
    [showToast, stopTts],
  );

  const openAndStartTts = useCallback(() => {
    const sents = splitIntoSpeechSentences(unitData?.plainText || '');
    if (sents.length === 0) {
      showToast('当前页没有可朗读的正文');
      return;
    }
    setTtsSentences(sents);
    setShowTtsBar(true);
    speakSentenceAt(sents, 0, ttsRate);
  }, [showToast, speakSentenceAt, ttsRate, unitData?.plainText]);

  // Stop TTS on unit change or unmount
  useEffect(() => {
    stopTts();
    setTtsSentences(splitIntoSpeechSentences(unitData?.plainText || ''));
    setTtsIndex(0);
  }, [stopTts, unitData?.unitIndex, unitData?.plainText]);

  useEffect(() => () => stopTts(), [stopTts]);

  // ---------- Unified Left / Right Page Turning ----------

  const goPrevPage = useCallback(() => {
    if (!activeBook || loadingUnit) return;
    setSelection(null);
    setActiveHighlight(null);
    setTranslationCard(null);
    if (!isPdfPageView && !isScrollLayout && subPage > 0) {
      setSubPage((p) => Math.max(0, p - 1));
      return;
    }
    if (unitIndex > 0) {
      void loadUnit(activeBook, unitIndex - 1, {
        targetSubPage: isPdfPageView || isScrollLayout ? 0 : 'last',
      });
    }
  }, [activeBook, isPdfPageView, isScrollLayout, loadUnit, loadingUnit, subPage, unitIndex]);

  const goNextPage = useCallback(() => {
    if (!activeBook || loadingUnit) return;
    setSelection(null);
    setActiveHighlight(null);
    setTranslationCard(null);
    if (!isPdfPageView && !isScrollLayout && subPage < subPageCount - 1) {
      setSubPage((p) => Math.min(subPageCount - 1, p + 1));
      return;
    }
    if (unitIndex < activeBook.totalUnits - 1) {
      void loadUnit(activeBook, unitIndex + 1, { targetSubPage: 0 });
    }
  }, [
    activeBook,
    isPdfPageView,
    isScrollLayout,
    loadUnit,
    loadingUnit,
    subPage,
    subPageCount,
    unitIndex,
  ]);

  const canGoPrev = Boolean(
    activeBook && (unitIndex > 0 || (!isPdfPageView && !isScrollLayout && subPage > 0)),
  );
  const canGoNext = Boolean(
    activeBook &&
      (unitIndex < activeBook.totalUnits - 1 ||
        (!isPdfPageView && !isScrollLayout && subPage < subPageCount - 1)),
  );

  // Keyboard shortcuts for pagination & font size
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (view !== 'reader' || !activeBook) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft' || (!isScrollLayout && e.key === 'PageUp')) {
        e.preventDefault();
        goPrevPage();
      } else if (
        e.key === 'ArrowRight' ||
        (!isScrollLayout && (e.key === 'PageDown' || e.key === ' '))
      ) {
        e.preventDefault();
        goNextPage();
      } else if (e.key === 'Escape') {
        setDrawer(null);
        setSelection(null);
        setActiveHighlight(null);
        setTranslationCard(null);
        setShowAiBar(false);
        setShowRangePopover(false);
      } else if ((e.key === '=' || e.key === '+') && !e.ctrlKey && !e.metaKey) {
        if (!isPdfPageView) {
          e.preventDefault();
          const next = Math.min(FONT_SIZE_MAX, settings.fontSize + 2);
          if (next !== settings.fontSize) {
            void updateSettings({ fontSize: next });
            showToast(`字号：${next}px`);
          }
        }
      } else if (e.key === '-' && !e.ctrlKey && !e.metaKey) {
        if (!isPdfPageView) {
          e.preventDefault();
          const next = Math.max(FONT_SIZE_MIN, settings.fontSize - 2);
          if (next !== settings.fontSize) {
            void updateSettings({ fontSize: next });
            showToast(`字号：${next}px`);
          }
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeBook,
    goNextPage,
    goPrevPage,
    isPdfPageView,
    isScrollLayout,
    settings.fontSize,
    showToast,
    view,
  ]);

  // Mouse wheel / trackpad gesture turns pages cleanly (paginated mode ONLY)
  useEffect(() => {
    const el = readingAreaRef.current;
    if (!el || view !== 'reader' || !activeBook || isScrollLayout) return;
    const onWheel = (e: WheelEvent) => {
      if (drawer !== null || showRangePopover) return;
      if (isPdfPageView && pdfZoom > 1.01) return;
      if (e.ctrlKey) return; // preserve browser/pinch zoom gesture

      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (Math.abs(delta) < 12) return;

      e.preventDefault();
      const now = Date.now();
      if (now < wheelLockUntilRef.current) return;
      wheelLockUntilRef.current = now + 260;

      if (delta > 0) {
        goNextPage();
      } else {
        goPrevPage();
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [
    activeBook,
    drawer,
    goNextPage,
    goPrevPage,
    isPdfPageView,
    isScrollLayout,
    pdfZoom,
    showRangePopover,
    view,
  ]);

  const triggerTranslate = useCallback(
    async (rawText: string, anchorX: number, anchorBottomY: number) => {
      const text = rawText.trim();
      if (!text) return;
      const cardW = Math.min(350, window.innerWidth - 24);
      const cardEstH = 240;
      const left = Math.max(12, Math.min(window.innerWidth - cardW - 12, anchorX - cardW / 2));
      const spaceBelow = window.innerHeight - anchorBottomY - 52;
      const top =
        spaceBelow >= cardEstH
          ? Math.max(52, anchorBottomY + 10)
          : Math.max(52, Math.min(window.innerHeight - cardEstH - 52, anchorBottomY - cardEstH - 28));

      const seq = ++translateSeqRef.current;
      setCopiedTrans(false);
      setTranslationCard({
        text,
        x: left,
        y: top,
        loading: true,
        error: null,
        result: null,
      });

      try {
        const res = (await callTool('app_translate_text', {
          text,
          target_lang: 'auto',
        })) as unknown as TranslationResult;
        if (translateSeqRef.current !== seq) return;
        setTranslationCard((prev) =>
          prev ? { ...prev, loading: false, result: res, error: null } : null,
        );
      } catch (e) {
        if (translateSeqRef.current !== seq) return;
        setTranslationCard((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                error: e instanceof Error ? e.message : String(e),
              }
            : null,
        );
      }
    },
    [callTool],
  );

  const currentUnitLabel = useMemo(() => {
    const base =
      unitData?.unitLabel ||
      (activeBook ? `第 ${unitIndex + 1} ${activeBook.format === 'pdf' ? '页' : '章'}` : '');
    if (!isPdfPageView && !isScrollLayout && subPageCount > 1) {
      return `${base}（第 ${subPage + 1}/${subPageCount} 屏）`;
    }
    return base;
  }, [activeBook, isPdfPageView, isScrollLayout, subPage, subPageCount, unitData, unitIndex]);

  const formatUnitRangeLabel = useCallback(
    (startU: number, endU: number, fallbackLabel?: string) => {
      if (startU === endU) {
        return (
          fallbackLabel ||
          `第 ${startU + 1} ${activeBook?.format === 'pdf' ? '页' : '章'}`
        );
      }
      const w = activeBook?.format === 'pdf' ? '页' : '章';
      return `第 ${startU + 1}–${endU + 1} ${w}`;
    },
    [activeBook],
  );

  // Detect text selection inside reading area (including native cross-page PDF scroll drags!)
  const handleTextSelect = () => {
    window.setTimeout(() => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        setSelection(null);
        return;
      }
      const txt = sel.toString().trim();
      if (!txt || txt.length < 2) {
        setSelection(null);
        return;
      }
      const range = sel.getRangeAt(0);
      if (
        readingAreaRef.current &&
        !readingAreaRef.current.contains(range.commonAncestorContainer)
      ) {
        setSelection(null);
        return;
      }
      const rect = range.getBoundingClientRect();
      if (!rect.width && !rect.height) return;

      const crossInfo = extractCrossPageSegments(range, unitIndex, currentUnitLabel);
      const finalText = crossInfo.mergedText || txt;
      const rangeLabel = formatUnitRangeLabel(
        crossInfo.startUnit,
        crossInfo.endUnit,
        crossInfo.segments[0]?.unitLabel || currentUnitLabel,
      );

      const clampedX = Math.max(195, Math.min(window.innerWidth - 195, rect.left + rect.width / 2));
      const clampedY = Math.max(58, rect.top - 8);
      setActiveHighlight(null);
      setSelection({
        text: finalText,
        x: clampedX,
        y: clampedY,
        bottomY: rect.bottom,
        startUnit: crossInfo.startUnit,
        endUnit: crossInfo.endUnit,
        rangeLabel,
        segments: crossInfo.segments,
      });

      if (settings.autoTranslate && isMostlyEnglish(finalText) && finalText.length <= 1200) {
        void triggerTranslate(finalText, clampedX, rect.bottom);
      }
    }, 10);
  };

  const openHighlightInspector = useCallback(
    (hlId: string, clientX: number, clientY: number) => {
      const found = highlights.find((h) => h.id === hlId);
      if (!found) return;
      const cardW = Math.min(310, window.innerWidth - 24);
      const left = Math.max(12, Math.min(window.innerWidth - cardW - 12, clientX - cardW / 2));
      const top = Math.max(52, Math.min(window.innerHeight - 260, clientY + 10));
      setSelection(null);
      setHlNoteDraft(found.note || '');
      setActiveHighlight({ item: found, x: left, y: top });
    },
    [highlights],
  );

  // Handle inline highlight clicks, internal EPUB chapter links & external links
  const handleArticleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) {
      return; // User just dragged a text selection; don't intercept
    }
    const markEl = (e.target as HTMLElement | null)?.closest('mark[data-hl-id]');
    if (markEl) {
      const hlId = markEl.getAttribute('data-hl-id');
      if (hlId) {
        e.stopPropagation();
        openHighlightInspector(hlId, e.clientX, e.clientY);
        return;
      }
    }
    const target = (e.target as HTMLElement | null)?.closest('a');
    if (!target) return;
    const unitAttr = target.getAttribute('data-unit-index');
    if (unitAttr !== null && activeBook) {
      e.preventDefault();
      const idx = parseInt(unitAttr, 10);
      if (!Number.isNaN(idx)) void loadUnit(activeBook, idx, { targetSubPage: 0 });
      return;
    }
    const extHref = target.getAttribute('data-external-href');
    if (extHref) {
      e.preventDefault();
      if (transportModeRef.current === 'http') {
        window.open(extHref, '_blank', 'noopener,noreferrer');
      } else if (canOpenLinks && mcpRef.current) {
        void mcpRef.current.openLink({ url: extHref });
      }
    }
  };

  // ---------- AI Integration Actions (Always visible, with graceful fallback!) ----------

  const sendToAiChat = useCallback(
    async (prompt: string, successMsg: string) => {
      if (transportModeRef.current === 'http') {
        const copied = await copyFallback(prompt);
        showToast(
          copied
            ? '已复制带上下文的 AI 提问，直接 Ctrl+V 粘贴到 Claude / Kimi / WorkBuddy / Cursor 即可！'
            : '复制失败，请检查浏览器剪贴板权限',
        );
        return;
      }
      const app = mcpRef.current;
      if (app && canMessage) {
        try {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          });
          showToast(successMsg);
          return;
        } catch {
          // Fall through to fallback copy
        }
      }
      // Try anyway in case host supports ui/message despite omitted capability flag
      if (app) {
        try {
          await app.sendMessage({
            role: 'user',
            content: [{ type: 'text', text: prompt }],
          });
          setCanMessage(true);
          showToast(successMsg);
          return;
        } catch {
          // Host genuinely lacks conversation surface (e.g. global view)
        }
      }
      const copied = await copyFallback(prompt);
      showToast(
        copied
          ? '请从右侧栏“+”号打开以直连对话；已复制提问文本，可直接粘贴到对话框'
          : '请从对话右侧栏“+”号打开 AI 阅读器，即可一键直连对话',
      );
    },
    [canMessage, showToast],
  );

  const attachToModelContext = useCallback(
    async (label: string, ctxText: string, successMsg: string) => {
      if (transportModeRef.current === 'http') {
        const copied = await copyFallback(ctxText);
        showToast(
          copied
            ? '已复制阅读上下文，直接粘贴到 Claude / Kimi / WorkBuddy / Cursor 对话框即可！'
            : '复制失败，请检查浏览器剪贴板权限',
        );
        return;
      }
      const app = mcpRef.current;
      if (app) {
        try {
          await app.updateModelContext({
            content: [
              {
                type: 'text',
                text: ctxText,
                _meta: { 'com.google.antigravity/ui': { label } },
              } as unknown as { type: 'text'; text: string },
            ],
          });
          setCanUpdateContext(true);
          showToast(successMsg);
          return;
        } catch {
          // Fallback below
        }
      }
      const copied = await copyFallback(ctxText);
      showToast(
        copied
          ? '请从右侧栏“+”号打开以挂载上下文；已复制摘录到剪贴板'
          : '请从对话右侧栏“+”号打开 AI 阅读器以挂载上下文',
      );
    },
    [showToast],
  );

  const askAiAboutSelection = async () => {
    if (!selection || !activeBook) return;
    const quote = selection.text.slice(0, 3500);
    const loc = selection.rangeLabel || currentUnitLabel;
    const prompt = `我正在阅读《${activeBook.title}》（${loc}，book_id: ${activeBook.id}，unit_index: ${selection.startUnit}${selection.endUnit !== selection.startUnit ? `..${selection.endUnit}` : ''}），请帮我通俗易懂地解释下面这段内容：\n\n> ${quote}`;
    setSelection(null);
    setTranslationCard(null);
    window.getSelection()?.removeAllRanges();
    await sendToAiChat(prompt, '已发送给 AI 讲解');
  };

  const askAiDeepTranslate = async (sourceText: string) => {
    if (!activeBook || !sourceText.trim()) return;
    const quote = sourceText.trim().slice(0, 2500);
    // Extract surrounding context from current unit plainText if found
    let contextBlock = '';
    const full = unitData?.plainText || '';
    if (full) {
      const needle = quote.slice(0, 60).toLowerCase();
      const idx = full.toLowerCase().indexOf(needle);
      if (idx >= 0) {
        const start = Math.max(0, idx - 220);
        const end = Math.min(full.length, idx + quote.length + 220);
        contextBlock = `\n\n所在上下文参考：\n${full.slice(start, end)}`;
      }
    }
    const prompt = `我正在阅读英文书籍《${activeBook.title}》（${currentUnitLabel}，book_id: ${activeBook.id}，unit_index: ${unitIndex}）。请结合上下文，把下面选中的英文精准、地道地翻译成中文，并简明解释其中的关键词汇、习语或长难句结构：\n\n> ${quote}${contextBlock}`;
    setSelection(null);
    setTranslationCard(null);
    window.getSelection()?.removeAllRanges();
    await sendToAiChat(prompt, '已发送给 AI 进行语境精翻');
  };

  const saveTranslationAsHighlight = async () => {
    if (!activeBook || !translationCard) return;
    const res = translationCard.result;
    const noteLines: string[] = [];
    if (res?.phonetic) noteLines.push(`音标：/${res.phonetic}/`);
    if (res?.translation) noteLines.push(`译文：${res.translation}`);
    if (res?.youdaoEntries && res.youdaoEntries.length > 0) {
      noteLines.push(
        '词典：' + res.youdaoEntries.map((e) => `${e.word} — ${e.explain}`).join('；'),
      );
    }
    try {
      const saved = await callTool('app_add_highlight', {
        book_id: activeBook.id,
        unit_index: unitIndex,
        unit_label: currentUnitLabel,
        quote: translationCard.text,
        note: noteLines.join('\n'),
        color: 'amber',
      });
      const hl = saved.highlight as HighlightItem;
      setHighlights((prev) => [hl, ...prev]);
      showToast('已存为生词/高亮并同步到 Obsidian');
    } catch (e) {
      showToast(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const askAiToMakeNote = async () => {
    if (!selection || !activeBook) return;
    const quote = selection.text.slice(0, 3500);
    const loc = selection.rangeLabel || currentUnitLabel;
    const prompt = `我正在阅读《${activeBook.title}》（${loc}，book_id: ${activeBook.id}，unit_index: ${selection.startUnit}）。请结合上下文提炼这段话的核心要点并整理成结构化读书笔记，然后调用 save_reading_note 保存并同步到我的 Obsidian 目录：\n\n> ${quote}`;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    await sendToAiChat(prompt, '已请 AI 整理笔记并同步 Obsidian');
  };

  const attachSelectionContext = async () => {
    if (!selection || !activeBook) return;
    const quote = selection.text.slice(0, 4500);
    const loc = selection.rangeLabel || currentUnitLabel;
    const label = `《${activeBook.title}》选段 · ${loc}`;
    const ctxText = `【来自 AI 阅读器的选中文本】\n书名：《${activeBook.title}》（book_id: ${activeBook.id}）\n位置：${loc}（unit_index: ${selection.startUnit}${selection.endUnit !== selection.startUnit ? `..${selection.endUnit}` : ''}）\n摘录：\n${quote}`;
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    await attachToModelContext(label, ctxText, '已引用到对话框，直接输入你的问题即可');
  };

  // ---------- Scheme A: Cross-Page Splice Basket Actions ----------

  const spliceMergedText = useMemo(
    () => mergeSpliceTexts(spliceParts.map((p) => p.text)),
    [spliceParts],
  );

  const spliceMeta = useMemo(() => {
    if (spliceParts.length === 0) {
      return { minUnit: unitIndex, maxUnit: unitIndex, label: currentUnitLabel };
    }
    const units = spliceParts.map((p) => p.unitIndex);
    const minUnit = Math.min(...units);
    const maxUnit = Math.max(...units);
    const label = formatUnitRangeLabel(
      minUnit,
      maxUnit,
      spliceParts[0]?.unitLabel || currentUnitLabel,
    );
    return { minUnit, maxUnit, label };
  }, [currentUnitLabel, formatUnitRangeLabel, spliceParts, unitIndex]);

  const appendSelectionToSplice = () => {
    if (!selection) return;
    const nextSegs =
      selection.segments && selection.segments.length > 0
        ? selection.segments
        : [{ unitIndex, unitLabel: currentUnitLabel, text: selection.text }];
    setSpliceParts((prev) => [...prev, ...nextSegs]);
    setSelection(null);
    setTranslationCard(null);
    window.getSelection()?.removeAllRanges();
    showToast(`已暂存跨页片段（共 ${spliceParts.length + nextSegs.length} 段），可翻页继续选或点底部栏合并`);
  };

  const highlightSpliceParts = async () => {
    if (!activeBook || spliceParts.length === 0) return;
    try {
      const res = await callTool('app_add_highlight', {
        book_id: activeBook.id,
        unit_index: spliceMeta.minUnit,
        end_unit_index: spliceMeta.maxUnit,
        unit_label: spliceMeta.label,
        quote: spliceMergedText,
        color: 'amber',
        segments_json: JSON.stringify(spliceParts),
      });
      const hl = res.highlight as HighlightItem;
      setHighlights((prev) => [hl, ...prev]);
      setSpliceParts([]);
      showToast(`已保存跨页高亮（${spliceMeta.label}）并同步到 Obsidian`);
    } catch (e) {
      showToast(`高亮失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const askAiAboutSplice = async () => {
    if (!activeBook || !spliceMergedText) return;
    const quote = spliceMergedText.slice(0, 4500);
    const prompt = `我正在阅读《${activeBook.title}》（跨页选段：${spliceMeta.label}，book_id: ${activeBook.id}，unit_index: ${spliceMeta.minUnit}..${spliceMeta.maxUnit}），请帮我结合上下文解读下面这段跨页内容：\n\n> ${quote}`;
    setSpliceParts([]);
    await sendToAiChat(prompt, '已将跨页内容发送给 AI 讲解');
  };

  const attachSpliceContext = async () => {
    if (!activeBook || !spliceMergedText) return;
    const quote = spliceMergedText.slice(0, 5000);
    const label = `《${activeBook.title}》跨页选段 · ${spliceMeta.label}`;
    const ctxText = `【来自 AI 阅读器的跨页拼接选段】\n书名：《${activeBook.title}》（book_id: ${activeBook.id}）\n位置：${spliceMeta.label}（unit_index: ${spliceMeta.minUnit}..${spliceMeta.maxUnit}）\n摘录：\n${quote}`;
    setSpliceParts([]);
    await attachToModelContext(label, ctxText, '已将跨页选段引用到对话框');
  };

  const noteSpliceParts = async () => {
    if (!activeBook || !spliceMergedText) return;
    const quote = spliceMergedText.slice(0, 4500);
    const prompt = `我正在阅读《${activeBook.title}》（跨页选段：${spliceMeta.label}，book_id: ${activeBook.id}，unit_index: ${spliceMeta.minUnit}）。请将下面这段跨页内容提炼核心要点并整理为结构化读书笔记，然后调用 save_reading_note 保存并同步到我的 Obsidian 目录：\n\n> ${quote}`;
    setSpliceParts([]);
    await sendToAiChat(prompt, '已请 AI 整理跨页笔记并同步 Obsidian');
  };

  // ---------- Scheme C: Multi-Page Range Text Fetcher & AI Actions ----------

  const getCurrentPageExcerpt = useCallback(() => {
    const full = unitData?.plainText || '';
    if (!full) return '';
    if (isPdfPageView || isScrollLayout || subPageCount <= 1) return full.slice(0, 6500);
    // Approximate slice corresponding to current horizontal sub-page
    const chunkLen = Math.ceil(full.length / subPageCount);
    const start = Math.max(0, subPage * chunkLen - 250);
    const end = Math.min(full.length, (subPage + 1) * chunkLen + 250);
    return full.slice(start, end).slice(0, 6500);
  }, [isPdfPageView, isScrollLayout, subPage, subPageCount, unitData]);

  const fetchScopePayload = useCallback(
    async (
      scope: AiScope | 'custom',
      customStart?: number,
      customEnd?: number,
    ): Promise<{ label: string; text: string; startUnit: number; endUnit: number }> => {
      if (!activeBook) {
        return { label: '', text: '', startUnit: 0, endUnit: 0 };
      }
      const total = activeBook.totalUnits;

      if (scope === 'page') {
        return {
          label: currentUnitLabel,
          text: getCurrentPageExcerpt(),
          startUnit: unitIndex,
          endUnit: unitIndex,
        };
      }

      if (scope === 'chapter') {
        if (activeBook.format !== 'pdf') {
          return {
            label: unitData?.unitLabel || `第 ${unitIndex + 1} 章`,
            text: (unitData?.plainText || '').slice(0, 14000),
            startUnit: unitIndex,
            endUnit: unitIndex,
          };
        }
        // For PDF, "整章/小节" reads up to 5 consecutive pages from current page
        const endU = Math.min(total - 1, unitIndex + 4);
        const res = await callTool('app_get_unit_range', {
          book_id: activeBook.id,
          start_unit: unitIndex,
          end_unit: endU,
          max_chars: 16000,
        });
        return {
          label: String(res.rangeLabel || formatUnitRangeLabel(unitIndex, endU)),
          text: String(res.combinedText || ''),
          startUnit: unitIndex,
          endUnit: endU,
        };
      }

      // Within multi-screen EPUB chapter, 'next2' combines current + next sub-screen if not on last screen
      if (
        scope === 'next2' &&
        !isPdfPageView &&
        !isScrollLayout &&
        subPageCount > 1 &&
        subPage < subPageCount - 1 &&
        unitData?.plainText
      ) {
        const full = unitData.plainText;
        const chunkLen = Math.ceil(full.length / subPageCount);
        const start = Math.max(0, subPage * chunkLen - 200);
        const end = Math.min(full.length, (subPage + 2) * chunkLen + 200);
        return {
          label: `${unitData.unitLabel}（第 ${subPage + 1}–${subPage + 2}/${subPageCount} 屏）`,
          text: full.slice(start, end).slice(0, 10000),
          startUnit: unitIndex,
          endUnit: unitIndex,
        };
      }

      let s = unitIndex;
      let e = unitIndex;
      if (scope === 'next2') {
        e = Math.min(total - 1, unitIndex + 1);
      } else if (scope === 'next3') {
        e = Math.min(total - 1, unitIndex + 2);
      } else if (scope === 'custom') {
        s = Math.max(0, Math.min(total - 1, (customStart ?? unitIndex + 1) - 1));
        e = Math.max(s, Math.min(total - 1, (customEnd ?? s + 1) - 1));
        e = Math.min(e, s + 9);
      }

      const res = await callTool('app_get_unit_range', {
        book_id: activeBook.id,
        start_unit: s,
        end_unit: e,
        max_chars: 16000,
      });
      return {
        label: String(res.rangeLabel || formatUnitRangeLabel(s, e)),
        text: String(res.combinedText || ''),
        startUnit: s,
        endUnit: e,
      };
    },
    [
      activeBook,
      callTool,
      currentUnitLabel,
      formatUnitRangeLabel,
      getCurrentPageExcerpt,
      isPdfPageView,
      isScrollLayout,
      subPage,
      subPageCount,
      unitData,
      unitIndex,
    ],
  );

  const attachRangeContext = async (
    scope: AiScope | 'custom',
    customStart?: number,
    customEnd?: number,
  ) => {
    if (!activeBook) return;
    setLoadingRange(true);
    try {
      const payload = await fetchScopePayload(scope, customStart, customEnd);
      const label = `《${activeBook.title}》· ${payload.label}`;
      const ctxText = `【来自 AI 阅读器的阅读内容】\n书名：《${activeBook.title}》（book_id: ${activeBook.id}）\n范围：${payload.label}（unit_index: ${payload.startUnit}${payload.endUnit !== payload.startUnit ? `..${payload.endUnit}` : ''}）\n正文：\n${payload.text}`;
      setShowRangePopover(false);
      await attachToModelContext(label, ctxText, `已将「${payload.label}」附到对话框上下文`);
    } catch (e) {
      showToast(`读取范围失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoadingRange(false);
    }
  };

  const askAiAboutRange = async (customStart: number, customEnd: number) => {
    if (!activeBook) return;
    setLoadingRange(true);
    try {
      const payload = await fetchScopePayload('custom', customStart, customEnd);
      const fullPrompt = `我正在阅读《${activeBook.title}》（范围：${payload.label}，book_id: ${activeBook.id}，unit_index: ${payload.startUnit}..${payload.endUnit}）。请综合阅读以下连续多页内容，为我梳理核心论点、逻辑脉络与重点启发：\n\n${payload.text.slice(0, 10000)}`;
      setShowRangePopover(false);
      await sendToAiChat(fullPrompt, `已将「${payload.label}」发给 AI 跨页解读`);
    } catch (e) {
      showToast(`读取范围失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setLoadingRange(false);
    }
  };

  const sendQuickAiQuestion = async (customPrompt?: string) => {
    if (!activeBook) return;
    const q = (customPrompt ?? aiQuestion).trim();
    if (!q) return;
    try {
      const payload = await fetchScopePayload(aiAskScope);
      const excerpt = payload.text.slice(0, aiAskScope === 'page' ? 3200 : 9000);
      const fullPrompt = `我正在阅读《${activeBook.title}》（范围：${payload.label}，book_id: ${activeBook.id}，unit_index: ${payload.startUnit}${payload.endUnit !== payload.startUnit ? `..${payload.endUnit}` : ''}）。\n\n我的问题：${q}\n\n阅读内容参考：\n${excerpt}`;
      setAiQuestion('');
      setShowAiBar(false);
      await sendToAiChat(fullPrompt, `已携带「${payload.label}」向 AI 发起提问`);
    } catch (e) {
      showToast(`读取范围失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const askAiSummarizeUnit = async () => {
    if (!activeBook) return;
    const scopeHint =
      aiAskScope === 'next2'
        ? `从 unit_index=${unitIndex} 开始连续 2 单元`
        : aiAskScope === 'next3'
          ? `从 unit_index=${unitIndex} 开始连续 3 单元`
          : `${currentUnitLabel}（unit_index: ${unitIndex}）`;
    const prompt = `请读取《${activeBook.title}》（book_id: ${activeBook.id}）的 ${scopeHint}，帮我提炼核心观点、关键概念与思考启发，并调用 save_reading_note 保存同步到 Obsidian。`;
    setDrawer(null);
    setShowAiBar(false);
    await sendToAiChat(prompt, '已请 AI 总结并同步 Obsidian');
  };

  // ---------- Highlights & Notes Actions ----------

  const addSelectionHighlight = async (color: HighlightColor = 'amber') => {
    if (!selection || !activeBook) return;
    const quote = selection.text;
    const startU = selection.startUnit;
    const endU = selection.endUnit;
    const loc = selection.rangeLabel || currentUnitLabel;
    const segs =
      selection.segments && selection.segments.length > 0
        ? selection.segments
        : [{ unitIndex: startU, unitLabel: loc, text: quote }];
    setSelection(null);
    window.getSelection()?.removeAllRanges();
    try {
      const res = await callTool('app_add_highlight', {
        book_id: activeBook.id,
        unit_index: startU,
        end_unit_index: endU,
        unit_label: loc,
        quote,
        color,
        segments_json: JSON.stringify(segs),
      });
      const hl = res.highlight as HighlightItem;
      setHighlights((prev) => [hl, ...prev]);
      showToast(
        startU !== endU
          ? `已跨页高亮（${loc}）并自动同步到 Obsidian`
          : '已高亮并自动同步到 Obsidian',
      );
    } catch (e) {
      showToast(`高亮失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const changeHighlightColor = async (id: string, color: HighlightColor) => {
    setHighlights((prev) => prev.map((h) => (h.id === id ? { ...h, color } : h)));
    setActiveHighlight((prev) =>
      prev && prev.item.id === id ? { ...prev, item: { ...prev.item, color } } : prev,
    );
    try {
      await callTool('app_update_highlight_color', { highlight_id: id, color });
    } catch {
      // Non-fatal
    }
  };

  const saveHighlightNote = async (id: string, note: string) => {
    setHighlights((prev) => prev.map((h) => (h.id === id ? { ...h, note: note.trim() } : h)));
    setActiveHighlight((prev) =>
      prev && prev.item.id === id ? { ...prev, item: { ...prev.item, note: note.trim() } } : prev,
    );
    try {
      await callTool('app_update_highlight', { highlight_id: id, note: note.trim() });
      showToast('批注已保存并同步到 Obsidian');
    } catch (e) {
      showToast(`保存批注失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const deleteHighlight = async (id: string) => {
    try {
      await callTool('app_delete_highlight', { highlight_id: id });
      setHighlights((prev) => prev.filter((h) => h.id !== id));
      setActiveHighlight((prev) => (prev?.item.id === id ? null : prev));
      showToast('已删除高亮并更新 Obsidian');
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // ---------- Bookmarks (#4) & Vocabulary Book (#5) ----------

  const currentBookmark = useMemo(() => {
    const curRatio = !isPdfPageView && !isScrollLayout && subPageCount > 1
      ? subPage / Math.max(1, subPageCount - 1)
      : 0;
    return bookmarks.find(
      (b) => b.unitIndex === unitIndex && Math.abs(b.subRatio - curRatio) < 0.15,
    );
  }, [bookmarks, isPdfPageView, isScrollLayout, subPage, subPageCount, unitIndex]);

  const toggleCurrentBookmark = async () => {
    if (!activeBook) return;
    if (currentBookmark) {
      try {
        await callTool('app_delete_bookmark', { bookmark_id: currentBookmark.id });
        setBookmarks((prev) => prev.filter((b) => b.id !== currentBookmark.id));
        showToast('已取消书签');
      } catch (e) {
        showToast(`操作失败：${e instanceof Error ? e.message : String(e)}`);
      }
      return;
    }
    const curRatio = !isPdfPageView && !isScrollLayout && subPageCount > 1
      ? subPage / Math.max(1, subPageCount - 1)
      : 0;
    const excerpt = getCurrentPageExcerpt().replace(/\s+/g, ' ').trim().slice(0, 110);
    try {
      const res = await callTool('app_add_bookmark', {
        book_id: activeBook.id,
        unit_index: unitIndex,
        sub_ratio: curRatio,
        unit_label: currentUnitLabel,
        excerpt,
      });
      const bm = res.bookmark as BookmarkItem;
      setBookmarks((prev) => [bm, ...prev]);
      showToast(`已添加书签：${currentUnitLabel}`);
    } catch (e) {
      showToast(`添加书签失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const deleteBookmark = async (id: string) => {
    try {
      await callTool('app_delete_bookmark', { bookmark_id: id });
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
      showToast('已删除书签');
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const saveTranslationToVocab = async () => {
    if (!activeBook || !translationCard) return;
    const res = translationCard.result;
    const word = translationCard.text.trim();
    const phonetic = res?.phonetic || '';
    const meaningParts: string[] = [];
    if (res?.youdaoEntries && res.youdaoEntries.length > 0) {
      meaningParts.push(res.youdaoEntries[0].explain);
    } else if (res?.translation) {
      meaningParts.push(res.translation);
    }
    // Extract surrounding sentence as context
    let contextSentence = '';
    const full = unitData?.plainText || '';
    if (full) {
      const pos = full.toLowerCase().indexOf(word.slice(0, 40).toLowerCase());
      if (pos >= 0) {
        const s = Math.max(0, full.lastIndexOf('.', pos) + 1, full.lastIndexOf('\n', pos) + 1);
        let e = full.indexOf('.', pos + word.length);
        if (e < 0 || e - s > 260) e = Math.min(full.length, pos + word.length + 140);
        else e += 1;
        contextSentence = full.slice(s, e).replace(/\s+/g, ' ').trim();
      }
    }
    try {
      const saved = await callTool('app_add_vocab', {
        book_id: activeBook.id,
        word,
        phonetic,
        meaning: meaningParts.join('；') || res?.translation || '',
        context_sentence: contextSentence,
        unit_index: unitIndex,
        unit_label: currentUnitLabel,
      });
      const item = saved.vocab as VocabItem;
      setVocabulary((prev) => [item, ...prev.filter((v) => v.id !== item.id)]);
      showToast(`已加入生词本「${word.slice(0, 24)}」并同步 Obsidian`);
    } catch (e) {
      showToast(`加入生词本失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const deleteVocab = async (id: string) => {
    try {
      await callTool('app_delete_vocab', { vocab_id: id });
      setVocabulary((prev) => prev.filter((v) => v.id !== id));
      showToast('已从生词本移除');
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // ---------- AI Companion Superpowers (#5, #8, #9) ----------

  const askAiVocabQuiz = async () => {
    if (!activeBook || vocabulary.length === 0) return;
    const sample = vocabulary.slice(0, 12);
    const listText = sample
      .map(
        (v, i) =>
          `${i + 1}. **${v.word}**${v.phonetic ? ` /${v.phonetic}/` : ''} — ${v.meaning}${v.contextSentence ? `\n   原句：${v.contextSentence}` : ''}`,
      )
      .join('\n');
    const prompt = `我正在阅读《${activeBook.title}》，以下是我收藏的 ${sample.length} 个生词/表达。请基于这些原书语境，给我出 5 道高质量的互动式语境复习题（填空/释义辨析/造句），一次先出第 1 题等我作答后再点评并出下一题：\n\n${listText}`;
    setDrawer(null);
    await sendToAiChat(prompt, '已开启 AI 生词语境复习测验');
  };

  const askAiMindMap = async () => {
    if (!activeBook) return;
    try {
      const payload = await fetchScopePayload(aiAskScope);
      const prompt = `我正在阅读《${activeBook.title}》（范围：${payload.label}，book_id: ${activeBook.id}）。请基于以下内容，用 Mermaid 流程图/结构图梳理核心论点与逻辑层级，给出简明要点拆解，并询问我是否需要调用 save_reading_note 存入 Obsidian：\n\n${payload.text.slice(0, 9000)}`;
      setShowAiBar(false);
      await sendToAiChat(prompt, `已请 AI 生成「${payload.label}」思维导图`);
    } catch (e) {
      showToast(`读取范围失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const askAiFeynmanQuiz = async () => {
    if (!activeBook) return;
    try {
      const payload = await fetchScopePayload(aiAskScope);
      const prompt = `我正在阅读《${activeBook.title}》（范围：${payload.label}，book_id: ${activeBook.id}）。请你扮演严格的费曼学习法导师，基于下面这段内容设计 3 个由浅入深的深度追问，先只问第 1 个问题，等我用自己的话回答后，再指出我的理解盲区并继续追问：\n\n${payload.text.slice(0, 9000)}`;
      setShowAiBar(false);
      await sendToAiChat(prompt, `已开启「${payload.label}」费曼拷问模式`);
    } catch (e) {
      showToast(`读取范围失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const askAiMasterReview = async () => {
    if (!activeBook) return;
    const prompt = `请先调用 list_reading_notes(book_id="${activeBook.id}") 读取我在《${activeBook.title}》中积累的所有高亮、批注和笔记，帮我去重、按核心主题重新编排，提炼成一篇逻辑严密、可直接沉淀到知识库的《${activeBook.title}》精华书评与核心洞见总结，然后调用 save_reading_note 保存并同步到我的 Obsidian 目录。`;
    setDrawer(null);
    await sendToAiChat(prompt, '已请 AI 提炼全书精华笔记并同步 Obsidian');
  };

  const toggleBilingualMode = () => {
    if (!activeBook) return;
    if (isPdfPageView) {
      setBilingualMode(true);
      void updateSettings({ pdfViewMode: 'reflow' });
      showToast('已切换至 PDF 重排视图并开启中英双语对照');
      return;
    }
    const next = !bilingualMode;
    setBilingualMode(next);
    showToast(next ? '已开启段落中英双语对照（正在翻译本页英文…）' : '已关闭双语对照');
  };

  const filteredBooks = useMemo(() => {
    const q = libraryQuery.trim().toLowerCase();
    return books.filter((b) => {
      if (libraryFilter === 'ebook' && (b.format === 'web' || b.format === 'clip')) return false;
      if (libraryFilter === 'web' && b.format !== 'web') return false;
      if (libraryFilter === 'clip' && b.format !== 'clip') return false;
      if (q) {
        const hay = `${b.title} ${b.author || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [books, libraryFilter, libraryQuery]);

  const saveManualNote = async () => {
    if (!activeBook || !newNoteTitle.trim() || !newNoteContent.trim()) return;
    try {
      const res = await callTool('app_save_note', {
        book_id: activeBook.id,
        title: newNoteTitle.trim(),
        content: newNoteContent.trim(),
        unit_index: unitIndex,
        unit_label: currentUnitLabel,
      });
      const created = res.note as NoteItem;
      setNotes((prev) => [created, ...prev]);
      setNewNoteTitle('');
      setNewNoteContent('');
      setShowNewNote(false);
      showToast('笔记已保存并同步到 Obsidian');
    } catch (e) {
      showToast(`保存失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const deleteNote = async (id: string) => {
    try {
      await callTool('app_delete_note', { note_id: id });
      setNotes((prev) => prev.filter((n) => n.id !== id));
      showToast('已删除笔记并更新 Obsidian');
    } catch (e) {
      showToast(`删除失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const manualSyncObsidian = async () => {
    if (!activeBook) return;
    try {
      const res = await callTool('app_sync_obsidian', { book_id: activeBook.id });
      showToast(`已同步 Obsidian：${String(res.path || '')}`);
    } catch (e) {
      showToast(`同步失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // ---------- Import / Upload Actions ----------

  const importByPath = async () => {
    const p = pathInput.trim();
    if (!p) return;
    setImportingText('正在解析并建立索引…');
    try {
      const res = await callTool('app_import_book_path', { file_path: p });
      const book = res.book as BookItem;
      setPathInput('');
      showToast(`已导入《${book.title}》`);
      await loadState(book.id, 0, 'reader');
    } catch (e) {
      showToast(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportingText(null);
    }
  };

  const importByUrl = async () => {
    const u = urlInput.trim();
    if (!u) return;
    setImportingText('正在抓取网页/公众号正文与配图…');
    try {
      const res = await callTool('app_import_url', { url: u });
      const book = res.book as BookItem;
      setUrlInput('');
      showToast(`已导入《${book.title}》`);
      await loadState(book.id, 0, 'reader');
    } catch (e) {
      showToast(`抓取失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportingText(null);
    }
  };

  const importByText = async () => {
    const content = clipContent.trim();
    if (!content) return;
    setImportingText('正在排版并建立索引…');
    try {
      const res = await callTool('app_import_text', {
        content,
        title: clipTitle.trim(),
        source_url: clipSourceUrl.trim(),
      });
      const book = res.book as BookItem;
      setClipTitle('');
      setClipContent('');
      setClipSourceUrl('');
      showToast(`已导入《${book.title}》`);
      await loadState(book.id, 0, 'reader');
    } catch (e) {
      showToast(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportingText(null);
    }
  };

  const uploadFile = async (file: File) => {
    setImportingText(`正在上传 ${file.name} (0%)…`);
    try {
      const startRes = await callTool('app_upload_start', { filename: file.name });
      const uploadId = String(startRes.uploadId);
      const buf = new Uint8Array(await file.arrayBuffer());
      const chunkSize = 240 * 1024;
      for (let offset = 0; offset < buf.length; offset += chunkSize) {
        const slice = buf.subarray(offset, Math.min(buf.length, offset + chunkSize));
        await callTool('app_upload_chunk', {
          upload_id: uploadId,
          chunk_b64: uint8ToBase64(slice),
        });
        const pct = Math.min(
          99,
          Math.round(((offset + slice.length) / Math.max(1, buf.length)) * 100),
        );
        setImportingText(`正在上传 ${file.name} (${pct}%)…`);
      }
      setImportingText(`正在解析《${file.name}》并建立全文索引…`);
      const finRes = await callTool('app_upload_finish', { upload_id: uploadId });
      const book = finRes.book as BookItem;
      showToast(`已导入《${book.title}》`);
      await loadState(book.id, 0, 'reader');
    } catch (e) {
      showToast(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setImportingText(null);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void uploadFile(file);
  };

  const deleteBook = async (e: React.MouseEvent, bookId: string) => {
    e.stopPropagation();
    try {
      await callTool('app_delete_book', { book_id: bookId });
      setBooks((prev) => prev.filter((b) => b.id !== bookId));
      if (activeBook?.id === bookId) {
        setActiveBook(null);
        setUnitData(null);
      }
      showToast('已从书架移除');
    } catch (err) {
      showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // ---------- Search & Settings ----------

  const runSearch = async () => {
    if (!activeBook || !searchQuery.trim()) return;
    setSearching(true);
    try {
      const res = await callTool('app_search_book', {
        book_id: activeBook.id,
        query: searchQuery.trim(),
      });
      setSearchHits((res.hits as SearchHit[]) || []);
    } catch (e) {
      showToast(`检索失败：${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSearching(false);
    }
  };

  const updateSettings = async (patch: Partial<ReaderSettings>) => {
    const next = { ...settings, ...patch };
    setSettings(next);
    try {
      const res = await callTool('app_update_settings', {
        obsidian_dir: patch.obsidianDir,
        font_size: patch.fontSize,
        line_height: patch.lineHeight,
        font_family: patch.fontFamily,
        paper_theme: patch.paperTheme,
        pdf_view_mode: patch.pdfViewMode,
        pdf_crop_margins: patch.pdfCropMargins,
        reading_layout: patch.readingLayout,
        page_margin: patch.pageMargin,
        para_spacing: patch.paraSpacing,
        first_line_indent: patch.firstLineIndent,
        auto_translate: patch.autoTranslate,
      });
      if (res.settings) {
        setSettings({ ...DEFAULT_SETTINGS, ...(res.settings as Partial<ReaderSettings>) });
      }
      if (
        (patch.pdfViewMode !== undefined || patch.pdfCropMargins !== undefined) &&
        activeBook &&
        activeBook.format === 'pdf'
      ) {
        pdfPageCacheRef.current.clear();
        void loadUnit(activeBook, unitIndex, {
          pdfMode: patch.pdfViewMode ?? next.pdfViewMode,
          cropMargins: patch.pdfCropMargins ?? next.pdfCropMargins,
          targetSubPage: 0,
        });
      }
    } catch (e) {
      showToast(`保存设置失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // ---------- Reusable PDF Page Box (with inline highlight overlays) ----------

  const renderPdfPageBox = (page: UnitData) => {
    const hlRects = computePdfHighlightRects(page.textSpans, highlights, page.unitIndex);
    return (
      <div
        className="pdf-page-box"
        data-pdf-unit={page.unitIndex}
        data-pdf-label={page.unitLabel}
        style={getPdfBoxStyle(page)}
      >
        {page.imageDataUrl && (
          <img className="pdf-page-img" src={page.imageDataUrl} alt={page.unitLabel} />
        )}
        {hlRects.length > 0 && (
          <div className="pdf-hl-layer">
            {hlRects.map((r, i) => (
              <div
                key={`${r.highlightId}-${i}`}
                data-hl-id={r.highlightId}
                className={`pdf-hl-rect hl-${r.color}`}
                style={{
                  left: `${r.x}%`,
                  top: `${r.y}%`,
                  width: `${r.w}%`,
                  height: `${r.h}%`,
                }}
                onClick={(e) => {
                  const sel = window.getSelection();
                  if (sel && !sel.isCollapsed && sel.toString().trim().length >= 2) return;
                  e.stopPropagation();
                  openHighlightInspector(r.highlightId, e.clientX, e.clientY);
                }}
              />
            ))}
          </div>
        )}
        {page.textSpans && page.textSpans.length > 0 && (
          <div className="pdf-text-layer">
            {page.textSpans.map((sp, i) => (
              <span
                key={i}
                className="pdf-text-span"
                style={{
                  left: `${sp.x}%`,
                  top: `${sp.y}%`,
                  width: `${sp.w}%`,
                  height: `${sp.h}%`,
                  fontSize: `max(9px, ${sp.h * 0.85}cqh)`,
                }}
              >
                {sp.t}
              </span>
            ))}
          </div>
        )}
      </div>
    );
  };

  // ---------- Render ----------

  const totalNotesAndHighlights = notes.length + highlights.length + vocabulary.length + bookmarks.length;

  const articleTypographyStyle = useMemo(
    () =>
      ({
        fontSize: `${settings.fontSize}px`,
        lineHeight: settings.lineHeight,
        fontFamily: getReadingFontCss(settings.fontFamily),
        '--para-spacing': `${settings.paraSpacing}em`,
        '--para-indent': settings.firstLineIndent ? '2em' : '0',
      }) as React.CSSProperties,
    [
      settings.firstLineIndent,
      settings.fontFamily,
      settings.fontSize,
      settings.lineHeight,
      settings.paraSpacing,
    ],
  );

  return (
    <div className="app-shell" data-paper-theme={settings.paperTheme}>
      {/* Top Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <button
            className={`icon-btn ${view === 'library' ? 'active' : ''}`}
            title="书架"
            onClick={() => {
              setDrawer(null);
              setShowAiBar(false);
              setView('library');
              void loadState(activeBook?.id ?? null, null, 'library');
            }}
          >
            <Library size={15} />
            <span>书架</span>
          </button>

          {view === 'reader' && activeBook && (
            <>
              <button
                className={`icon-btn ${drawer === 'toc' ? 'active' : ''}`}
                title="目录"
                onClick={() => setDrawer((d) => (d === 'toc' ? null : 'toc'))}
              >
                <List size={15} />
              </button>
              <span className="book-title-bar" title={activeBook.title}>
                {activeBook.title}
              </span>
            </>
          )}
        </div>

        <div className="topbar-right">
          {/* Quick Paper Swatches */}
          <div className="swatch-row" title="切换纸张配色">
            {PAPER_THEMES.slice(0, 4).map((t) => (
              <button
                key={t.id}
                className={`swatch-dot ${settings.paperTheme === t.id ? 'active' : ''}`}
                style={{ background: t.dotBg }}
                title={`纸张配色：${t.label}`}
                onClick={() => void updateSettings({ paperTheme: t.id })}
              />
            ))}
          </div>

          {view === 'reader' && activeBook && (
            <>
              {activeBook.format === 'pdf' && (
                <div className="segmented" title="切换 PDF 视图模式">
                  <button
                    className={settings.pdfViewMode === 'page' ? 'active' : ''}
                    onClick={() => void updateSettings({ pdfViewMode: 'page' })}
                  >
                    原版
                  </button>
                  <button
                    className={settings.pdfViewMode === 'reflow' ? 'active' : ''}
                    onClick={() => void updateSettings({ pdfViewMode: 'reflow' })}
                  >
                    重排
                  </button>
                </div>
              )}

              <button
                className={`icon-btn ${isScrollLayout ? 'active' : ''}`}
                title={
                  isScrollLayout
                    ? '当前：上下连读模式（可直接跨页划线），点击切回左右翻页'
                    : '当前：左右翻页模式，点击切到上下连读模式（支持跨页拖选）'
                }
                onClick={() => {
                  const nextLayout: ReadingLayout = isScrollLayout ? 'paginated' : 'scroll';
                  void updateSettings({ readingLayout: nextLayout });
                  showToast(
                    nextLayout === 'scroll'
                      ? '已切到「上下连读」模式（支持直接跨页划线）'
                      : '已切回「左右翻页」模式',
                  );
                }}
              >
                {isScrollLayout ? <ScrollText size={14} /> : <Columns2 size={14} />}
                <span>{isScrollLayout ? '连读' : '翻页'}</span>
              </button>

              <button
                className={`icon-btn ${showAiBar ? 'active' : ''}`}
                title="就当前页或多页范围向 AI 提问 / 整理笔记"
                onClick={() => {
                  setShowRangePopover(false);
                  setShowAiBar((v) => !v);
                }}
              >
                <Sparkles size={14} />
                <span>问 AI</span>
              </button>

              <button
                className={`icon-btn ${showRangePopover ? 'active' : ''}`}
                title="将单页或连续多页附到对话框上下文（支持跨页喂 AI）"
                onClick={() => {
                  setShowAiBar(false);
                  setShowRangePopover((v) => {
                    const next = !v;
                    if (next && activeBook) {
                      setRangeStartInput(String(unitIndex + 1));
                      setRangeEndInput(String(Math.min(activeBook.totalUnits, unitIndex + 2)));
                    }
                    return next;
                  });
                }}
              >
                <Paperclip size={14} />
              </button>

              <button
                className={`icon-btn ${drawer === 'search' ? 'active' : ''}`}
                title="全文搜索"
                onClick={() => setDrawer((d) => (d === 'search' ? null : 'search'))}
              >
                <Search size={14} />
              </button>

              <button
                className={`icon-btn ${drawer === 'notes' ? 'active' : ''}`}
                title="笔记、高亮、生词本与书签（自动同步 Obsidian）"
                onClick={() => {
                  if (drawer !== 'notes' && activeBook) {
                    void callTool('app_get_state', { book_id: activeBook.id }).then((d) => {
                      setNotes((d.notes as NoteItem[]) || []);
                      setHighlights((d.highlights as HighlightItem[]) || []);
                      setBookmarks((d.bookmarks as BookmarkItem[]) || []);
                      setVocabulary((d.vocabulary as VocabItem[]) || []);
                    });
                  }
                  setDrawer((d) => (d === 'notes' ? null : 'notes'));
                }}
              >
                <FileText size={14} />
                {totalNotesAndHighlights > 0 && (
                  <span className="badge-count">{totalNotesAndHighlights}</span>
                )}
              </button>
            </>
          )}

          <button
            className={`icon-btn ${drawer === 'settings' ? 'active' : ''}`}
            title="纸张配色、排版与 Obsidian 设置"
            onClick={() => setDrawer((d) => (d === 'settings' ? null : 'settings'))}
          >
            <Settings size={14} />
          </button>
        </div>
      </header>

      {/* Quick AI Bar (collapsible, with multi-page scope selector) */}
      {showAiBar && view === 'reader' && activeBook && (
        <div className="ai-quickbar">
          <select
            className="ai-scope-select"
            value={aiAskScope}
            onChange={(e) => setAiAskScope(e.target.value as AiScope)}
            title="选择喂给 AI 的阅读范围（支持跨页）"
          >
            <option value="page">本页</option>
            <option value="next2">跨2页</option>
            <option value="next3">跨3页</option>
            <option value="chapter">{activeBook.format === 'pdf' ? '连续5页' : '整章'}</option>
          </select>
          <input
            className="text-input"
            autoFocus
            placeholder="就所选范围向 AI 提问（回车直发左侧对话框）…"
            value={aiQuestion}
            onChange={(e) => setAiQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void sendQuickAiQuestion();
            }}
          />
          <button
            className="icon-btn primary"
            onClick={() => void sendQuickAiQuestion()}
            disabled={!aiQuestion.trim()}
            title="发送提问"
          >
            <Send size={13} />
          </button>
          <div className="ai-quickbar-presets">
            <button
              className="chip-btn"
              onClick={() =>
                void sendQuickAiQuestion(
                  '请将我所选阅读范围内的英文内容通顺地翻译成中文，并在末尾列出 3~5 个值得积累的关键词汇或表达。',
                )
              }
            >
              翻译
            </button>
            <button
              className="chip-btn"
              onClick={() =>
                void sendQuickAiQuestion('用通俗语言总结我所选阅读范围的核心观点与逻辑脉络。')
              }
            >
              总结
            </button>
            <button className="chip-btn" onClick={() => void askAiMindMap()}>
              思维导图
            </button>
            <button className="chip-btn" onClick={() => void askAiFeynmanQuiz()}>
              费曼拷问
            </button>
            <button className="chip-btn" onClick={() => void askAiSummarizeUnit()}>
              笔记→Obsidian
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <div className="main-area">
        {!connected ? (
          <div className="library-scroll">
            <div className="spinner">正在连接 AI 阅读器…</div>
          </div>
        ) : view === 'library' ? (
          /* ---------- Bookshelf View ---------- */
          <div className="library-scroll">
            <div className="library-wrap">
              <div
                className={`dropzone ${dragging ? 'dragging' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={handleDrop}
              >
                <div className="import-tabs">
                  <button
                    className={importTab === 'url' ? 'active' : ''}
                    onClick={() => setImportTab('url')}
                  >
                    <Globe size={13} />
                    <span>网页 / 公众号</span>
                  </button>
                  <button
                    className={importTab === 'text' ? 'active' : ''}
                    onClick={() => setImportTab('text')}
                  >
                    <ClipboardPaste size={13} />
                    <span>粘贴文本</span>
                  </button>
                  <button
                    className={importTab === 'file' ? 'active' : ''}
                    onClick={() => setImportTab('file')}
                  >
                    <Upload size={13} />
                    <span>本地电子书</span>
                  </button>
                </div>

                {importingText && <div className="dropzone-title">{importingText}</div>}

                {importTab === 'url' && (
                  <div className="import-panel-form">
                    <div className="path-import-row" style={{ maxWidth: '100%', marginTop: 0 }}>
                      <input
                        className="text-input"
                        placeholder="粘贴微信公众号或任意网页链接（支持直接粘贴微信分享文案）…"
                        value={urlInput}
                        onChange={(e) => setUrlInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void importByUrl();
                        }}
                        disabled={Boolean(importingText)}
                      />
                      <button
                        className="icon-btn primary"
                        disabled={Boolean(importingText) || !urlInput.trim()}
                        onClick={() => void importByUrl()}
                      >
                        <Globe size={13} />
                        <span>抓取阅读</span>
                      </button>
                    </div>
                    <div className="dropzone-sub" style={{ textAlign: 'left' }}>
                      自动提纯正文与配图（解决微信防盗链），支持划词翻译、问 AI、高亮与自动同步 Obsidian 原文链接；若遇登录墙可切到「粘贴文本」导入
                    </div>
                    {activeBook && (
                      <div style={{ display: 'flex', justifyContent: 'flex-start' }}>
                        <button className="icon-btn" onClick={() => setView('reader')}>
                          <BookOpen size={14} />
                          <span>继续阅读《{activeBook.title.slice(0, 16)}》</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {importTab === 'text' && (
                  <div className="import-panel-form">
                    <input
                      className="text-input"
                      placeholder="标题（选填，留空将自动取首句）"
                      value={clipTitle}
                      onChange={(e) => setClipTitle(e.target.value)}
                      disabled={Boolean(importingText)}
                    />
                    <textarea
                      className="textarea-input"
                      style={{ minHeight: 112 }}
                      placeholder="粘贴任意你想精读的一段话、公众号全文、英文段落或 Markdown，导入后可划词提问、翻译、高亮并生成 Obsidian 笔记…"
                      value={clipContent}
                      onChange={(e) => setClipContent(e.target.value)}
                      disabled={Boolean(importingText)}
                    />
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input
                        className="text-input"
                        placeholder="来源链接（选填，将同步到 Obsidian 笔记）"
                        value={clipSourceUrl}
                        onChange={(e) => setClipSourceUrl(e.target.value)}
                        disabled={Boolean(importingText)}
                      />
                      <button
                        className="icon-btn"
                        style={{ borderColor: 'var(--border-primary)' }}
                        disabled={Boolean(importingText) || (!clipContent && !clipTitle)}
                        onClick={() => {
                          setClipTitle('');
                          setClipContent('');
                          setClipSourceUrl('');
                        }}
                      >
                        清空
                      </button>
                      <button
                        className="icon-btn primary"
                        disabled={Boolean(importingText) || !clipContent.trim()}
                        onClick={() => void importByText()}
                      >
                        <ClipboardPaste size={13} />
                        <span>导入精读</span>
                      </button>
                    </div>
                  </div>
                )}

                {importTab === 'file' && (
                  <>
                    <div className="dropzone-sub">
                      拖拽 PDF / EPUB / TXT / MD 到此处，或点击下方选择文件 / 粘贴本机路径
                    </div>

                    <div className="dropzone-actions">
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept=".pdf,.epub,.txt,.md,.markdown"
                        style={{ display: 'none' }}
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) void uploadFile(f);
                          e.target.value = '';
                        }}
                      />
                      <button
                        className="icon-btn primary"
                        disabled={Boolean(importingText)}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Plus size={14} />
                        <span>选择本地书籍</span>
                      </button>
                      {activeBook && (
                        <button className="icon-btn" onClick={() => setView('reader')}>
                          <BookOpen size={14} />
                          <span>继续阅读《{activeBook.title.slice(0, 14)}》</span>
                        </button>
                      )}
                    </div>

                    <div className="path-import-row">
                      <input
                        className="text-input"
                        placeholder="或直接粘贴本机文件路径（如 E:\Books\某本书.epub）"
                        value={pathInput}
                        onChange={(e) => setPathInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void importByPath();
                        }}
                        disabled={Boolean(importingText)}
                      />
                      <button
                        className="icon-btn"
                        style={{ borderColor: 'var(--border-primary)' }}
                        disabled={Boolean(importingText) || !pathInput.trim()}
                        onClick={() => void importByPath()}
                      >
                        导入路径
                      </button>
                    </div>
                  </>
                )}
              </div>

              <div className="section-header">
                <span>我的书架与文章库（{filteredBooks.length}/{books.length}）</span>
                <span style={{ fontWeight: 400, color: 'var(--text-tertiary)', fontSize: 11 }}>
                  Obsidian 目录：{settings.obsidianDir || '未配置'}
                </span>
              </div>

              {books.length > 0 && (
                <div className="library-filter-row">
                  <div className="filter-chips">
                    {(
                      [
                        { id: 'all', label: '全部' },
                        { id: 'ebook', label: '电子书' },
                        { id: 'web', label: '网页·公众号' },
                        { id: 'clip', label: '粘贴摘录' },
                      ] as const
                    ).map((f) => (
                      <button
                        key={f.id}
                        className={`preset-chip ${libraryFilter === f.id ? 'active' : ''}`}
                        onClick={() => setLibraryFilter(f.id)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                  <input
                    className="text-input"
                    style={{ maxWidth: 200, height: 26, fontSize: 11.5 }}
                    placeholder="筛选书名 / 来源…"
                    value={libraryQuery}
                    onChange={(e) => setLibraryQuery(e.target.value)}
                  />
                </div>
              )}

              {books.length === 0 ? (
                <div className="empty-note">
                  书架还是空的——粘贴一个公众号/网页链接、粘贴一段文字，或拖一本 PDF/EPUB 进来即可开始阅读！
                </div>
              ) : filteredBooks.length === 0 ? (
                <div className="empty-note">没有符合当前筛选条件的书籍或文章</div>
              ) : (
                <div className="book-grid">
                  {filteredBooks.map((b) => {
                    const pct =
                      b.totalUnits > 0
                        ? Math.round(((b.currentUnit + 1) / b.totalUnits) * 100)
                        : 0;
                    const unitWord =
                      b.format === 'pdf'
                        ? '页'
                        : b.format === 'web' || b.format === 'clip'
                          ? '节'
                          : '章';
                    const fmtLabel =
                      b.format === 'web'
                        ? '网页'
                        : b.format === 'clip'
                          ? '摘录'
                          : b.format.toUpperCase();
                    return (
                      <div
                        key={b.id}
                        className="book-card"
                        onClick={() => void loadState(b.id, null, 'reader')}
                      >
                        <button
                          className="book-delete-btn"
                          title="从书架移除"
                          onClick={(e) => void deleteBook(e, b.id)}
                        >
                          <Trash2 size={13} />
                        </button>
                        <div className="book-cover">
                          {b.coverDataUrl ? (
                            <img src={b.coverDataUrl} alt={b.title} />
                          ) : (
                            <span className="book-cover-fallback">{fmtLabel}</span>
                          )}
                        </div>
                        <div className="book-meta">
                          <div>
                            <div className="book-card-title" title={b.title}>
                              {b.title}
                            </div>
                            <div className="book-card-author">
                              {b.author || '未知来源'}
                            </div>
                          </div>
                          <div>
                            <div className="book-card-footer" style={{ marginBottom: 4 }}>
                              <span className={`fmt-pill ${b.format}`}>{fmtLabel}</span>
                              <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>
                                {b.currentUnit + 1}/{b.totalUnits} {unitWord} · {pct}%
                              </span>
                            </div>
                            <div className="mini-progress">
                              <div
                                className="mini-progress-fill"
                                style={{ width: `${pct}%` }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          /* ---------- Reader Stage (Paginated OR Continuous Scroll) ---------- */
          <div
            className={`reader-stage ${isScrollLayout ? 'scroll-layout' : ''}`}
            ref={readingAreaRef}
            onMouseDown={(e) => {
              const targetEl = e.target as HTMLElement | null;
              if (
                translationCard &&
                !targetEl?.closest('.translation-card') &&
                !targetEl?.closest('.selection-popover')
              ) {
                setTranslationCard(null);
              }
              if (activeHighlight && !targetEl?.closest('.hl-inspector')) {
                setActiveHighlight(null);
              }
              if (showRangePopover && !targetEl?.closest('.range-popover')) {
                setShowRangePopover(false);
              }
            }}
            onMouseUp={handleTextSelect}
            onKeyUp={handleTextSelect}
          >
            {/* Left / Right Page Turn Buttons (Paginated Mode Only) */}
            {!isScrollLayout && (
              <>
                <button
                  className="edge-turn-btn prev"
                  disabled={!canGoPrev || loadingUnit}
                  onClick={goPrevPage}
                  title="上一页（←）"
                >
                  <ChevronLeft size={20} />
                </button>
                <button
                  className="edge-turn-btn next"
                  disabled={!canGoNext || loadingUnit}
                  onClick={goNextPage}
                  title="下一页（→）"
                >
                  <ChevronRight size={20} />
                </button>
              </>
            )}

            {loadingUnit ? (
              <div className="spinner">正在加载内容…</div>
            ) : !unitData ? (
              <div className="empty-note">暂无内容</div>
            ) : isPdfPageView && isScrollLayout ? (
              /* PDF Continuous Multi-Page Scroll View (Scheme B — Cross-Page Drag Selection!) */
              <div
                ref={pdfScrollViewportRef}
                className="pdf-scroll-viewport"
                onScroll={handlePdfFeedScroll}
              >
                <div className="pdf-zoom-pill" style={{ position: 'fixed', top: 52, right: 16 }}>
                  <button
                    className="icon-btn"
                    style={{ height: 20, padding: '0 3px' }}
                    onClick={() => setPdfZoom((z) => Math.max(0.7, +(z - 0.15).toFixed(2)))}
                    title="缩小"
                  >
                    <ZoomOut size={12} />
                  </button>
                  <span>{Math.round(pdfZoom * 100)}%</span>
                  <button
                    className="icon-btn"
                    style={{ height: 20, padding: '0 3px' }}
                    onClick={() => setPdfZoom((z) => Math.min(3.0, +(z + 0.15).toFixed(2)))}
                    title="放大（最高 300%）"
                  >
                    <ZoomIn size={12} />
                  </button>
                  {Math.abs(pdfZoom - 1.0) > 0.01 && (
                    <button
                      className="icon-btn"
                      style={{ height: 20, padding: '0 5px', fontSize: 11 }}
                      onClick={() => setPdfZoom(1.0)}
                    >
                      适宽
                    </button>
                  )}
                  <button
                    className={`icon-btn ${settings.pdfCropMargins ? 'active' : ''}`}
                    style={{ height: 20, padding: '0 5px', fontSize: 11 }}
                    onClick={() => {
                      const next = !settings.pdfCropMargins;
                      void updateSettings({ pdfCropMargins: next });
                      showToast(next ? '已开启 PDF 自动裁白边' : '已恢复 PDF 原始页面边距');
                    }}
                    title="自动裁剪 PDF 四周空白边，让正文更大更护眼"
                  >
                    <Crop size={11} />
                    <span>裁白边</span>
                  </button>
                  <button
                    className={`icon-btn ${showTtsBar ? 'active' : ''}`}
                    style={{ height: 20, padding: '0 4px' }}
                    onClick={() => (showTtsBar ? (stopTts(), setShowTtsBar(false)) : openAndStartTts())}
                    title="语音听书"
                  >
                    <Headphones size={12} />
                  </button>
                  <button
                    className={`icon-btn ${currentBookmark ? 'active' : ''}`}
                    style={{ height: 20, padding: '0 4px' }}
                    onClick={() => void toggleCurrentBookmark()}
                    title={currentBookmark ? '取消本页书签' : '添加本页书签'}
                  >
                    <Bookmark size={12} fill={currentBookmark ? 'currentColor' : 'none'} />
                  </button>
                </div>

                <div className="pdf-scroll-feed">
                  {pdfScrollPages.length > 0 && pdfScrollPages[0].unitIndex > 0 && (
                    <button
                      className="pdf-scroll-load-btn"
                      disabled={pdfScrollLoading === 'prev'}
                      onClick={() => void loadPrevPdfScrollPage()}
                    >
                      {pdfScrollLoading === 'prev'
                        ? '正在加载上一页…'
                        : `↑ 加载上一页（第 ${pdfScrollPages[0].unitIndex} 页）`}
                    </button>
                  )}

                  {(pdfScrollPages.length > 0 ? pdfScrollPages : [unitData]).map((pg) => (
                    <div key={pg.unitIndex} className="pdf-scroll-page-wrap">
                      <div className="pdf-scroll-page-divider">{pg.unitLabel}</div>
                      {renderPdfPageBox(pg)}
                    </div>
                  ))}

                  {activeBook &&
                    pdfScrollPages.length > 0 &&
                    pdfScrollPages[pdfScrollPages.length - 1].unitIndex <
                      activeBook.totalUnits - 1 && (
                      <button
                        className="pdf-scroll-load-btn"
                        disabled={pdfScrollLoading === 'next'}
                        onClick={() => void loadNextPdfScrollPage()}
                      >
                        {pdfScrollLoading === 'next'
                          ? '正在加载下一页…'
                          : `↓ 加载下一页（第 ${pdfScrollPages[pdfScrollPages.length - 1].unitIndex + 2} 页）`}
                      </button>
                    )}
                </div>
              </div>
            ) : isPdfPageView ? (
              /* PDF Fit-Page View (Zero Scroll at 100%) */
              <div
                ref={pdfStageRef}
                className={`pdf-stage-inner ${pdfZoom > 1.01 ? 'zoomed' : ''}`}
              >
                <div className="pdf-zoom-pill">
                  <button
                    className="icon-btn"
                    style={{ height: 20, padding: '0 3px' }}
                    onClick={() => setPdfZoom((z) => Math.max(0.7, +(z - 0.15).toFixed(2)))}
                    title="缩小"
                  >
                    <ZoomOut size={12} />
                  </button>
                  <span>{Math.round(pdfZoom * 100)}%</span>
                  <button
                    className="icon-btn"
                    style={{ height: 20, padding: '0 3px' }}
                    onClick={() => setPdfZoom((z) => Math.min(3.0, +(z + 0.15).toFixed(2)))}
                    title="放大（最高 300%）"
                  >
                    <ZoomIn size={12} />
                  </button>
                  {Math.abs(pdfZoom - 1.0) > 0.01 && (
                    <button
                      className="icon-btn"
                      style={{ height: 20, padding: '0 5px', fontSize: 11 }}
                      onClick={() => setPdfZoom(1.0)}
                    >
                      整页
                    </button>
                  )}
                  <button
                    className={`icon-btn ${settings.pdfCropMargins ? 'active' : ''}`}
                    style={{ height: 20, padding: '0 5px', fontSize: 11 }}
                    onClick={() => {
                      const next = !settings.pdfCropMargins;
                      void updateSettings({ pdfCropMargins: next });
                      showToast(next ? '已开启 PDF 自动裁白边' : '已恢复 PDF 原始页面边距');
                    }}
                    title="自动裁剪 PDF 四周空白边，让正文更大更护眼"
                  >
                    <Crop size={11} />
                    <span>裁白边</span>
                  </button>
                  <button
                    className={`icon-btn ${showTtsBar ? 'active' : ''}`}
                    style={{ height: 20, padding: '0 4px' }}
                    onClick={() => (showTtsBar ? (stopTts(), setShowTtsBar(false)) : openAndStartTts())}
                    title="语音听书"
                  >
                    <Headphones size={12} />
                  </button>
                  <button
                    className={`icon-btn ${currentBookmark ? 'active' : ''}`}
                    style={{ height: 20, padding: '0 4px' }}
                    onClick={() => void toggleCurrentBookmark()}
                    title={currentBookmark ? '取消本页书签' : '添加本页书签'}
                  >
                    <Bookmark size={12} fill={currentBookmark ? 'currentColor' : 'none'} />
                  </button>
                </div>

                {renderPdfPageBox(unitData)}
              </div>
            ) : isScrollLayout ? (
              /* EPUB / TXT / MD / PDF-Reflow: Continuous Scroll View (Scheme B) */
              <div
                className="scroll-reader-viewport"
                ref={scrollViewportRef}
                onScroll={handleHtmlScroll}
              >
                <div className={`scroll-book-sheet margin-${settings.pageMargin}`}>
                  <div className="book-sheet-header">
                    <span
                      style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                    >
                      {unitData.unitLabel}
                      {readingStats.words > 0 && ` · 约 ${readingStats.minutes} 分钟 (${readingStats.words} 字)`}
                    </span>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, marginLeft: 8 }}>
                      <button
                        className={`icon-btn ${bilingualMode ? 'active' : ''}`}
                        style={{ height: 20, padding: '0 5px', fontSize: 10.5 }}
                        onClick={toggleBilingualMode}
                        title="开启/关闭英文段落中英双语对照"
                      >
                        <Languages size={11} />
                        <span>{bilingualLoading ? '译中…' : '双语'}</span>
                      </button>
                      <button
                        className={`icon-btn ${showTtsBar ? 'active' : ''}`}
                        style={{ height: 20, padding: '0 4px' }}
                        onClick={() => (showTtsBar ? (stopTts(), setShowTtsBar(false)) : openAndStartTts())}
                        title="开启语音听书"
                      >
                        <Headphones size={11} />
                      </button>
                      <button
                        className={`icon-btn ${currentBookmark ? 'active' : ''}`}
                        style={{ height: 20, padding: '0 4px' }}
                        onClick={() => void toggleCurrentBookmark()}
                        title={currentBookmark ? '取消书签' : '添加书签'}
                      >
                        <Bookmark size={11} fill={currentBookmark ? 'currentColor' : 'none'} />
                      </button>
                    </div>
                  </div>
                  <article
                    className="reader-article scroll-mode"
                    onClick={handleArticleClick}
                    style={articleTypographyStyle}
                    dangerouslySetInnerHTML={{
                      __html: highlightedHtml,
                    }}
                  />
                </div>
                {activeBook && (
                  <div className="scroll-chapter-nav">
                    <button
                      disabled={unitIndex <= 0}
                      onClick={() =>
                        void loadUnit(activeBook, unitIndex - 1, { targetSubPage: 0 })
                      }
                    >
                      <ChevronLeft size={14} />
                      <span>上一{activeBook.format === 'pdf' ? '页' : '章'}</span>
                    </button>
                    <button
                      disabled={unitIndex >= activeBook.totalUnits - 1}
                      onClick={() =>
                        void loadUnit(activeBook, unitIndex + 1, { targetSubPage: 0 })
                      }
                    >
                      <span>下一{activeBook.format === 'pdf' ? '页' : '章'}</span>
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </div>
            ) : (
              /* EPUB / TXT / MD / PDF-Reflow: True Horizontal Multi-Column Book Sheet */
              <div className={`book-sheet margin-${settings.pageMargin}`}>
                <div className="book-sheet-header">
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {unitData.unitLabel}
                    {readingStats.words > 0 && ` · 约 ${readingStats.minutes} 分钟`}
                  </span>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0, marginLeft: 8 }}>
                    <button
                      className={`icon-btn ${bilingualMode ? 'active' : ''}`}
                      style={{ height: 20, padding: '0 5px', fontSize: 10.5 }}
                      onClick={toggleBilingualMode}
                      title="开启/关闭英文段落中英双语对照"
                    >
                      <Languages size={11} />
                      <span>{bilingualLoading ? '译中…' : '双语'}</span>
                    </button>
                    <button
                      className={`icon-btn ${showTtsBar ? 'active' : ''}`}
                      style={{ height: 20, padding: '0 4px' }}
                      onClick={() => (showTtsBar ? (stopTts(), setShowTtsBar(false)) : openAndStartTts())}
                      title="开启语音听书"
                    >
                      <Headphones size={11} />
                    </button>
                    <button
                      className={`icon-btn ${currentBookmark ? 'active' : ''}`}
                      style={{ height: 20, padding: '0 4px' }}
                      onClick={() => void toggleCurrentBookmark()}
                      title={currentBookmark ? '取消书签' : '添加书签'}
                    >
                      <Bookmark size={11} fill={currentBookmark ? 'currentColor' : 'none'} />
                    </button>
                    <span style={{ marginLeft: 2 }}>
                      {subPage + 1}/{subPageCount} 屏
                    </span>
                  </div>
                </div>
                <div className="book-columns-viewport" ref={columnsViewportRef}>
                  <div
                    className="book-columns-track"
                    ref={columnsTrackRef}
                    style={{ width: `${colWidth}px` }}
                  >
                    <article
                      className="reader-article"
                      onClick={handleArticleClick}
                      style={{
                        ...articleTypographyStyle,
                        width: `${colWidth}px`,
                        columnWidth: `${colWidth}px`,
                        columnGap: `${COL_GAP}px`,
                      }}
                      dangerouslySetInnerHTML={{
                        __html: highlightedHtml,
                      }}
                    />
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ---------- Drawers ---------- */}
        {drawer && (
          <div
            className={`drawer-backdrop ${drawer === 'toc' ? 'left' : ''}`}
            onClick={() => setDrawer(null)}
          >
            <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
              {/* TOC Drawer */}
              {drawer === 'toc' && activeBook && (
                <>
                  <div className="drawer-header">
                    <span>目录</span>
                    <button className="icon-btn" onClick={() => setDrawer(null)}>
                      <X size={15} />
                    </button>
                  </div>
                  <div className="drawer-body">
                    {(activeBook.toc || []).map((item, i) => (
                      <button
                        key={`${item.unitIndex}-${i}`}
                        className={`toc-item ${item.unitIndex === unitIndex ? 'active' : ''}`}
                        style={{ paddingLeft: `${8 + (item.level - 1) * 14}px` }}
                        onClick={() => {
                          setDrawer(null);
                          void loadUnit(activeBook, item.unitIndex, { targetSubPage: 0 });
                        }}
                      >
                        {item.title}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {/* Search Drawer */}
              {drawer === 'search' && activeBook && (
                <>
                  <div className="drawer-header">
                    <span>全文检索</span>
                    <button className="icon-btn" onClick={() => setDrawer(null)}>
                      <X size={15} />
                    </button>
                  </div>
                  <div className="drawer-body">
                    <div style={{ display: 'flex', gap: 6 }}>
                      <input
                        className="text-input"
                        autoFocus
                        placeholder="输入关键词按回车搜索全书…"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void runSearch();
                        }}
                      />
                      <button
                        className="icon-btn primary"
                        onClick={() => void runSearch()}
                        disabled={searching}
                      >
                        搜索
                      </button>
                    </div>
                    {searching ? (
                      <div className="spinner">正在搜索…</div>
                    ) : searchHits.length === 0 && searchQuery.trim() ? (
                      <div className="empty-note">未找到匹配内容</div>
                    ) : (
                      searchHits.map((hit, idx) => (
                        <div
                          key={`${hit.unitIndex}-${idx}`}
                          className="card-item"
                          style={{ cursor: 'pointer' }}
                          onClick={() => {
                            setDrawer(null);
                            void loadUnit(activeBook, hit.unitIndex, { targetSubPage: 0 });
                          }}
                        >
                          <div className="card-item-loc">{hit.unitLabel}</div>
                          <div className="card-note-body">{hit.snippet}</div>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}

              {/* Notes, Highlights, Vocabulary & Bookmarks Drawer */}
              {drawer === 'notes' && activeBook && (
                <>
                  <div className="drawer-header">
                    <span>笔记 · 高亮 · 生词 · 书签</span>
                    <button className="icon-btn" onClick={() => setDrawer(null)}>
                      <X size={15} />
                    </button>
                  </div>
                  <div className="drawer-body">
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <div className="segmented" style={{ flexWrap: 'wrap' }}>
                        <button
                          className={notesTab === 'notes' ? 'active' : ''}
                          onClick={() => setNotesTab('notes')}
                        >
                          笔记 ({notes.length})
                        </button>
                        <button
                          className={notesTab === 'highlights' ? 'active' : ''}
                          onClick={() => setNotesTab('highlights')}
                        >
                          高亮 ({highlights.length})
                        </button>
                        <button
                          className={notesTab === 'vocab' ? 'active' : ''}
                          onClick={() => setNotesTab('vocab')}
                        >
                          生词 ({vocabulary.length})
                        </button>
                        <button
                          className={notesTab === 'bookmarks' ? 'active' : ''}
                          onClick={() => setNotesTab('bookmarks')}
                        >
                          书签 ({bookmarks.length})
                        </button>
                      </div>
                      <button
                        className="icon-btn"
                        style={{ padding: '0 6px' }}
                        title="立即同步到 Obsidian"
                        onClick={() => void manualSyncObsidian()}
                      >
                        <FolderSync size={14} />
                      </button>
                    </div>

                    {(notesTab === 'notes' || notesTab === 'highlights') && (
                      <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                        <button
                          className="icon-btn"
                          style={{ flex: 1, borderColor: 'var(--border-primary)' }}
                          onClick={() => setShowNewNote((v) => !v)}
                        >
                          <Plus size={13} />
                          <span>写笔记</span>
                        </button>
                        <button
                          className="icon-btn primary"
                          style={{ flex: 1 }}
                          onClick={() => void askAiSummarizeUnit()}
                        >
                          <Sparkles size={13} />
                          <span>总结本章</span>
                        </button>
                        {(highlights.length > 0 || notes.length > 0) && (
                          <button
                            className="icon-btn"
                            style={{ width: '100%', borderColor: 'var(--border-primary)' }}
                            onClick={() => void askAiMasterReview()}
                            title="汇总本书全部高亮、批注与笔记，让 AI 提炼成一篇完整的 Obsidian 精华书评"
                          >
                            <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                            <span>AI 提炼全书高亮成精华书评 → Obsidian</span>
                          </button>
                        )}
                      </div>
                    )}

                    {notesTab === 'vocab' && vocabulary.length > 0 && (
                      <button
                        className="icon-btn primary"
                        style={{ width: '100%' }}
                        onClick={() => void askAiVocabQuiz()}
                      >
                        <Sparkles size={13} />
                        <span>AI 基于原书语境出题测验生词</span>
                      </button>
                    )}

                    {showNewNote && (
                      <div className="card-item">
                        <input
                          className="text-input"
                          placeholder="笔记标题…"
                          value={newNoteTitle}
                          onChange={(e) => setNewNoteTitle(e.target.value)}
                        />
                        <textarea
                          className="textarea-input"
                          placeholder="输入 Markdown 笔记内容…"
                          value={newNoteContent}
                          onChange={(e) => setNewNoteContent(e.target.value)}
                        />
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                          <button className="icon-btn" onClick={() => setShowNewNote(false)}>
                            取消
                          </button>
                          <button
                            className="icon-btn primary"
                            onClick={() => void saveManualNote()}
                          >
                            保存并同步
                          </button>
                        </div>
                      </div>
                    )}

                    {notesTab === 'notes' ? (
                      notes.length === 0 ? (
                        <div className="empty-note">
                          暂无笔记。划词点「笔记」或点上方「总结本章」，会自动写入 Obsidian！
                        </div>
                      ) : (
                        notes.map((n) => (
                          <div key={n.id} className="card-item">
                            <div className="card-item-head">
                              <strong style={{ fontSize: 12.5 }}>{n.title}</strong>
                              <button
                                className="icon-btn"
                                style={{ height: 22, padding: '0 4px' }}
                                onClick={() => void deleteNote(n.id)}
                                title="删除笔记"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                            {n.unitIndex !== null && (
                              <span
                                className="card-item-loc"
                                onClick={() => {
                                  setDrawer(null);
                                  void loadUnit(activeBook, n.unitIndex!, { targetSubPage: 0 });
                                }}
                              >
                                {n.source === 'ai' ? '🤖 AI · ' : '✍️ · '}
                                {n.unitLabel || `位置 ${n.unitIndex + 1}`}
                              </span>
                            )}
                            <div className="card-note-body">{n.content}</div>
                          </div>
                        ))
                      )
                    ) : notesTab === 'highlights' ? (
                      highlights.length === 0 ? (
                        <div className="empty-note">
                          暂无高亮。在正文中选中文字点击「高亮」即可收藏并回显在正文中。
                        </div>
                      ) : (
                        highlights.map((h) => (
                          <div key={h.id} className="card-item">
                            <div className="card-item-head">
                              <span
                                className="card-item-loc"
                                title="点击精准定位到该高亮所在页面与位置"
                                onClick={() => {
                                  setDrawer(null);
                                  pendingLocateHighlightIdRef.current = h.id;
                                  if (h.unitIndex === unitIndex) {
                                    locateHighlightInDom(h.id);
                                    pendingLocateHighlightIdRef.current = null;
                                  } else {
                                    void loadUnit(activeBook, h.unitIndex, { targetSubPage: 0 });
                                  }
                                }}
                              >
                                {h.unitLabel}（点击定位）
                              </span>
                              <button
                                className="icon-btn"
                                style={{ height: 22, padding: '0 4px' }}
                                onClick={() => void deleteHighlight(h.id)}
                                title="删除高亮"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                            <div
                              className="card-quote"
                              style={{
                                borderLeftColor:
                                  HIGHLIGHT_COLORS.find(
                                    (c) => c.id === normalizeHighlightColor(h.color),
                                  )?.dot || '#facc15',
                              }}
                            >
                              {h.quote}
                            </div>
                            {h.note && <div className="card-note-body">💭 {h.note}</div>}
                          </div>
                        ))
                      )
                    ) : notesTab === 'vocab' ? (
                      vocabulary.length === 0 ? (
                        <div className="empty-note">
                          生词本还是空的。在英文书中划词翻译后点击「存生词本」，会自动记录原书语境并同步 Obsidian！
                        </div>
                      ) : (
                        vocabulary.map((v) => (
                          <div key={v.id} className="card-item">
                            <div className="card-item-head">
                              <div className="vocab-word-row">
                                <span className="vocab-word">{v.word}</span>
                                {v.phonetic && (
                                  <span className="vocab-phonetic">/{v.phonetic}/</span>
                                )}
                              </div>
                              <div style={{ display: 'inline-flex', gap: 2 }}>
                                <button
                                  className="icon-btn"
                                  style={{ height: 22, padding: '0 4px' }}
                                  onClick={() => speakText(v.word, 'en-US')}
                                  title="朗读发音"
                                >
                                  <Volume2 size={12} />
                                </button>
                                <button
                                  className="icon-btn"
                                  style={{ height: 22, padding: '0 4px' }}
                                  onClick={() => void deleteVocab(v.id)}
                                  title="移除生词"
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                            </div>
                            <div className="card-note-body" style={{ color: 'var(--text-primary)' }}>
                              {v.meaning}
                            </div>
                            {v.contextSentence && (
                              <div className="vocab-context">{v.contextSentence}</div>
                            )}
                            <span
                              className="card-item-loc"
                              onClick={() => {
                                setDrawer(null);
                                void loadUnit(activeBook, v.unitIndex, { targetSubPage: 0 });
                              }}
                            >
                              {v.unitLabel || `位置 ${v.unitIndex + 1}`}
                            </span>
                          </div>
                        ))
                      )
                    ) : bookmarks.length === 0 ? (
                      <div className="empty-note">
                        暂无书签。点击阅读页右上角的书签图标即可随时标记当前阅读位置。
                      </div>
                    ) : (
                      bookmarks.map((bm) => (
                        <div key={bm.id} className="card-item">
                          <div className="card-item-head">
                            <span
                              className="card-item-loc"
                              onClick={() => {
                                setDrawer(null);
                                void loadUnit(activeBook, bm.unitIndex, {
                                  targetSubPage: 'ratio',
                                  ratio: bm.subRatio,
                                });
                              }}
                            >
                              🔖 {bm.unitLabel || `位置 ${bm.unitIndex + 1}`}
                            </span>
                            <button
                              className="icon-btn"
                              style={{ height: 22, padding: '0 4px' }}
                              onClick={() => void deleteBookmark(bm.id)}
                              title="删除书签"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                          {bm.excerpt && <div className="card-note-body">{bm.excerpt}…</div>}
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}

              {/* Settings Drawer */}
              {drawer === 'settings' && (
                <>
                  <div className="drawer-header">
                    <span>纸张配色与 Obsidian 设置</span>
                    <button className="icon-btn" onClick={() => setDrawer(null)}>
                      <X size={15} />
                    </button>
                  </div>
                  <div className="drawer-body">
                    <div className="setting-group">
                      <span className="setting-label">阅读排版模式</span>
                      <div className="theme-pill-grid">
                        <button
                          className={`theme-option-btn ${settings.readingLayout === 'paginated' ? 'active' : ''}`}
                          onClick={() => void updateSettings({ readingLayout: 'paginated' })}
                        >
                          <Columns2 size={14} />
                          <span>左右翻页</span>
                        </button>
                        <button
                          className={`theme-option-btn ${settings.readingLayout === 'scroll' ? 'active' : ''}`}
                          onClick={() => void updateSettings({ readingLayout: 'scroll' })}
                        >
                          <ScrollText size={14} />
                          <span>上下连读</span>
                        </button>
                      </div>
                      <span className="setting-hint">
                        「上下连读」支持整章与 PDF 多页连续滚动，可直接鼠标跨页拖选划线
                      </span>
                    </div>

                    <div className="setting-group">
                      <span className="setting-label">阅读纸张配色</span>
                      <div className="theme-pill-grid">
                        {PAPER_THEMES.map((t) => (
                          <button
                            key={t.id}
                            className={`theme-option-btn ${settings.paperTheme === t.id ? 'active' : ''}`}
                            onClick={() => void updateSettings({ paperTheme: t.id })}
                          >
                            <span
                              className="swatch-dot"
                              style={{ background: t.dotBg, pointerEvents: 'none' }}
                            />
                            <span>{t.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="setting-group">
                      <span className="setting-label">Obsidian 读书笔记目录</span>
                      <input
                        className="text-input"
                        value={obsidianDraft}
                        onChange={(e) => setObsidianDraft(e.target.value)}
                        placeholder="例如 E:\...\obsidian\vault\Reading Notes"
                      />
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                        }}
                      >
                        <span className="setting-hint">每本书自动同步为同名 .md</span>
                        <button
                          className="icon-btn primary"
                          onClick={async () => {
                            await updateSettings({ obsidianDir: obsidianDraft.trim() });
                            showToast('已保存 Obsidian 目录设置');
                          }}
                        >
                          保存路径
                        </button>
                      </div>
                    </div>

                    <div className="setting-group">
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <span className="setting-label">字号：{settings.fontSize}px（快捷键 + / -）</span>
                        <div style={{ display: 'inline-flex', gap: 4 }}>
                          <button
                            className="icon-btn"
                            style={{ borderColor: 'var(--border-primary)', height: 24, padding: '0 8px' }}
                            disabled={settings.fontSize <= FONT_SIZE_MIN}
                            onClick={() =>
                              void updateSettings({
                                fontSize: Math.max(FONT_SIZE_MIN, settings.fontSize - 2),
                              })
                            }
                          >
                            A-
                          </button>
                          <button
                            className="icon-btn"
                            style={{ borderColor: 'var(--border-primary)', height: 24, padding: '0 8px' }}
                            disabled={settings.fontSize >= FONT_SIZE_MAX}
                            onClick={() =>
                              void updateSettings({
                                fontSize: Math.min(FONT_SIZE_MAX, settings.fontSize + 2),
                              })
                            }
                          >
                            A+
                          </button>
                        </div>
                      </div>
                      <input
                        type="range"
                        min={FONT_SIZE_MIN}
                        max={FONT_SIZE_MAX}
                        step={1}
                        value={settings.fontSize}
                        onChange={(e) =>
                          void updateSettings({ fontSize: parseInt(e.target.value, 10) })
                        }
                      />
                      <div className="preset-row">
                        {FONT_SIZE_PRESETS.map((sz) => (
                          <button
                            key={sz}
                            className={`preset-chip ${settings.fontSize === sz ? 'active' : ''}`}
                            onClick={() => void updateSettings({ fontSize: sz })}
                          >
                            {sz}px
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="setting-group">
                      <div className="toggle-row">
                        <div>
                          <div className="setting-label">英文划词自动翻译</div>
                          <div className="setting-hint">
                            读英文书时开启，选中英文单词/句子即自动弹出翻译卡片
                          </div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={settings.autoTranslate}
                          className={`toggle-switch ${settings.autoTranslate ? 'on' : ''}`}
                          onClick={() =>
                            void updateSettings({ autoTranslate: !settings.autoTranslate })
                          }
                        />
                      </div>
                    </div>

                    <div className="setting-group">
                      <span className="setting-label">行距：{settings.lineHeight.toFixed(2)}</span>
                      <input
                        type="range"
                        min={1.4}
                        max={2.3}
                        step={0.05}
                        value={settings.lineHeight}
                        onChange={(e) =>
                          void updateSettings({ lineHeight: parseFloat(e.target.value) })
                        }
                      />
                    </div>

                    <div className="setting-group">
                      <span className="setting-label">
                        段间距：{settings.paraSpacing.toFixed(2)}em
                      </span>
                      <input
                        type="range"
                        min={0.4}
                        max={1.8}
                        step={0.1}
                        value={settings.paraSpacing}
                        onChange={(e) =>
                          void updateSettings({ paraSpacing: parseFloat(e.target.value) })
                        }
                      />
                    </div>

                    <div className="setting-group">
                      <span className="setting-label">页边距宽度</span>
                      <div className="preset-row">
                        {(
                          [
                            { id: 'compact', label: '紧凑（宽幅）' },
                            { id: 'normal', label: '标准书页' },
                            { id: 'wide', label: '宽裕留白' },
                          ] as { id: PageMarginPreset; label: string }[]
                        ).map((m) => (
                          <button
                            key={m.id}
                            className={`preset-chip ${settings.pageMargin === m.id ? 'active' : ''}`}
                            onClick={() => void updateSettings({ pageMargin: m.id })}
                          >
                            {m.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="setting-group">
                      <div className="toggle-row">
                        <div>
                          <div className="setting-label">段落首行缩进（中文书籍）</div>
                          <div className="setting-hint">开启后段落自动空两格（2em）</div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={settings.firstLineIndent}
                          className={`toggle-switch ${settings.firstLineIndent ? 'on' : ''}`}
                          onClick={() =>
                            void updateSettings({ firstLineIndent: !settings.firstLineIndent })
                          }
                        />
                      </div>
                    </div>

                    <div className="setting-group">
                      <div className="toggle-row">
                        <div>
                          <div className="setting-label">PDF 原版自动裁白边</div>
                          <div className="setting-hint">自动去掉论文/扫描件四周留白，字号更醒目</div>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={settings.pdfCropMargins}
                          className={`toggle-switch ${settings.pdfCropMargins ? 'on' : ''}`}
                          onClick={() =>
                            void updateSettings({ pdfCropMargins: !settings.pdfCropMargins })
                          }
                        />
                      </div>
                    </div>

                    <div className="setting-group">
                      <span className="setting-label">中文排版字体</span>
                      <div className="theme-pill-grid">
                        {CHINESE_FONTS.map((f) => (
                          <button
                            key={f.id}
                            className={`theme-option-btn ${settings.fontFamily === f.id ? 'active' : ''}`}
                            style={{ fontFamily: f.cssVar }}
                            onClick={() => void updateSettings({ fontFamily: f.id })}
                          >
                            <span>{f.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="setting-group">
                      <span className="setting-label">英文精选阅读字体</span>
                      <div className="theme-pill-grid">
                        {ENGLISH_FONTS.map((f) => (
                          <button
                            key={f.id}
                            className={`theme-option-btn ${settings.fontFamily === f.id ? 'active' : ''}`}
                            style={{ fontFamily: f.cssVar }}
                            onClick={() => void updateSettings({ fontFamily: f.id })}
                          >
                            <span>{f.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="setting-hint" style={{ paddingTop: 4 }}>
                      AI 对话联动状态：
                      {transportMode === 'http'
                        ? '🌐 通用独立伴读模式（点击「问 AI / 引用」自动复制上下文，可与 Claude / Kimi / WorkBuddy / Cursor 协同，且共享同一 MCP 书库）'
                        : canMessage || canUpdateContext
                          ? '✅ 已直连宿主 AI 对话框（支持划词问 AI 与引用上下文）'
                          : '⚠️ 当前处于独立视图，请在对话界面右侧栏打开以启用一键直连'}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Floating Selection Popover */}
      {selection && view === 'reader' && activeBook && (
        <div
          className="selection-popover"
          style={{ left: `${selection.x}px`, top: `${selection.y}px` }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            onClick={() => void triggerTranslate(selection.text, selection.x, selection.bottomY)}
            title="原地划词翻译（支持英文词典与段落翻译）"
          >
            <Languages size={13} />
            <span>翻译</span>
          </button>
          <button
            onClick={appendSelectionToSplice}
            style={
              spliceParts.length > 0
                ? { background: 'rgba(255,255,255,0.18)', fontWeight: 600 }
                : undefined
            }
            title={
              spliceParts.length > 0
                ? '将本段追加拼接到已暂存的跨页选段中'
                : '暂存本段，翻页后再选后半段合并为完整跨页选区'
            }
          >
            <Link2 size={13} />
            <span>{spliceParts.length > 0 ? `+拼接(${spliceParts.length})` : '拼跨页'}</span>
          </button>
          <span className="sep" />
          <button onClick={() => void askAiAboutSelection()} title="直接向 AI 提问解释选段">
            <Sparkles size={13} />
            <span>问 AI</span>
          </button>
          <button onClick={() => void attachSelectionContext()} title="将选段挂到输入框上下文">
            <Paperclip size={13} />
            <span>引用</span>
          </button>
          <button onClick={() => void askAiToMakeNote()} title="让 AI 整理成笔记并写入 Obsidian">
            <MessageSquarePlus size={13} />
            <span>笔记</span>
          </button>
          <span className="sep" />
          <button onClick={() => void addSelectionHighlight('amber')} title="高亮收藏并同步 Obsidian">
            <Highlighter size={13} />
            <span>高亮</span>
          </button>
        </div>
      )}

      {/* Highlight Inspector Popover (Click any inline highlight mark!) */}
      {activeHighlight && view === 'reader' && activeBook && (
        <div
          className="hl-inspector"
          style={{ left: `${activeHighlight.x}px`, top: `${activeHighlight.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="hl-color-row">
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.id}
                  className={`hl-color-dot ${normalizeHighlightColor(activeHighlight.item.color) === c.id ? 'active' : ''}`}
                  style={{ background: c.dot }}
                  title={`切换高亮颜色：${c.label}`}
                  onClick={() => void changeHighlightColor(activeHighlight.item.id, c.id)}
                />
              ))}
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', marginLeft: 4 }}>
                {activeHighlight.item.unitLabel}
              </span>
            </div>
            <button
              className="icon-btn"
              style={{ height: 22, padding: '0 4px' }}
              onClick={() => setActiveHighlight(null)}
            >
              <X size={13} />
            </button>
          </div>

          <div
            className="card-quote"
            style={{
              maxHeight: 90,
              overflowY: 'auto',
              borderLeftColor:
                HIGHLIGHT_COLORS.find(
                  (c) => c.id === normalizeHighlightColor(activeHighlight.item.color),
                )?.dot || '#facc15',
            }}
          >
            {activeHighlight.item.quote}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <textarea
              className="textarea-input"
              style={{ minHeight: 54, fontSize: 11.5 }}
              placeholder="写下你的想法或批注（保存后自动同步 Obsidian）…"
              value={hlNoteDraft}
              onChange={(e) => setHlNoteDraft(e.target.value)}
            />
            {hlNoteDraft.trim() !== (activeHighlight.item.note || '').trim() && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  className="icon-btn primary"
                  style={{ height: 24, padding: '0 9px', fontSize: 11 }}
                  onClick={() => void saveHighlightNote(activeHighlight.item.id, hlNoteDraft)}
                >
                  保存批注
                </button>
              </div>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
            <div style={{ display: 'inline-flex', gap: 4 }}>
              <button
                className="chip-btn"
                onClick={() => {
                  const q = activeHighlight.item.quote;
                  const ax = activeHighlight.x + 120;
                  const ay = activeHighlight.y + 40;
                  setActiveHighlight(null);
                  void triggerTranslate(q, ax, ay);
                }}
              >
                <Languages size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                翻译
              </button>
              <button
                className="chip-btn"
                onClick={() => {
                  const item = activeHighlight.item;
                  setActiveHighlight(null);
                  void sendToAiChat(
                    `我正在复习《${activeBook.title}》（${item.unitLabel}，book_id: ${activeBook.id}）里的高亮摘录，请帮我深入解读这段话：\n\n> ${item.quote}`,
                    '已发送高亮给 AI 解读',
                  );
                }}
              >
                <Sparkles size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                问 AI
              </button>
            </div>
            <button
              className="icon-btn"
              style={{ height: 24, padding: '0 6px', color: 'var(--danger)' }}
              onClick={() => void deleteHighlight(activeHighlight.item.id)}
              title="删除此高亮"
            >
              <Trash2 size={12} />
            </button>
          </div>
        </div>
      )}

      {/* Scheme C: Multi-Page AI Range Picker Popover */}
      {showRangePopover && view === 'reader' && activeBook && (
        <div className="range-popover" onMouseDown={(e) => e.stopPropagation()}>
          <div className="range-popover-head">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Layers size={14} style={{ color: 'var(--accent)' }} />
              <span>选择范围给 AI 阅读</span>
            </span>
            <button
              className="icon-btn"
              style={{ height: 22, padding: '0 4px' }}
              onClick={() => setShowRangePopover(false)}
            >
              <X size={13} />
            </button>
          </div>

          <div className="range-quick-grid">
            <button
              className="range-quick-btn"
              disabled={loadingRange}
              onClick={() => void attachRangeContext('page')}
            >
              <strong>仅当前{isPdfPageView ? '页' : '屏'}</strong>
              <span>{currentUnitLabel.slice(0, 18)}</span>
            </button>
            <button
              className="range-quick-btn"
              disabled={loadingRange}
              onClick={() => void attachRangeContext('next2')}
            >
              <strong>跨 2 {isPdfPageView ? '页' : '屏/章'}</strong>
              <span>当前 + 下一{isPdfPageView ? '页' : '屏/章'}</span>
            </button>
            <button
              className="range-quick-btn"
              disabled={loadingRange}
              onClick={() => void attachRangeContext('next3')}
            >
              <strong>连续 3 {activeBook.format === 'pdf' ? '页' : '章'}</strong>
              <span>
                第 {unitIndex + 1}–{Math.min(activeBook.totalUnits, unitIndex + 3)}{' '}
                {activeBook.format === 'pdf' ? '页' : '章'}
              </span>
            </button>
            <button
              className="range-quick-btn"
              disabled={loadingRange}
              onClick={() => void attachRangeContext('chapter')}
            >
              <strong>{activeBook.format === 'pdf' ? '连续 5 页小节' : '当前整章'}</strong>
              <span>
                {activeBook.format === 'pdf'
                  ? `第 ${unitIndex + 1}–${Math.min(activeBook.totalUnits, unitIndex + 5)} 页`
                  : '附带本章全部正文'}
              </span>
            </button>
          </div>

          <div className="range-custom-row">
            <span>自定义：第</span>
            <input
              className="range-num-input"
              type="number"
              min={1}
              max={activeBook.totalUnits}
              value={rangeStartInput}
              onChange={(e) => setRangeStartInput(e.target.value)}
            />
            <span>到</span>
            <input
              className="range-num-input"
              type="number"
              min={1}
              max={activeBook.totalUnits}
              value={rangeEndInput}
              onChange={(e) => setRangeEndInput(e.target.value)}
            />
            <span>{activeBook.format === 'pdf' ? '页' : '章'}（最多 10）</span>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button
              className="icon-btn"
              style={{ flex: 1, borderColor: 'var(--border-primary)' }}
              disabled={loadingRange}
              onClick={() => {
                const s = parseInt(rangeStartInput, 10) || unitIndex + 1;
                const e = parseInt(rangeEndInput, 10) || s;
                void attachRangeContext('custom', s, e);
              }}
            >
              <Paperclip size={13} />
              <span>{loadingRange ? '读取中…' : '引用到对话'}</span>
            </button>
            <button
              className="icon-btn primary"
              style={{ flex: 1 }}
              disabled={loadingRange}
              onClick={() => {
                const s = parseInt(rangeStartInput, 10) || unitIndex + 1;
                const e = parseInt(rangeEndInput, 10) || s;
                void askAiAboutRange(s, e);
              }}
            >
              <Sparkles size={13} />
              <span>AI 跨页解读</span>
            </button>
          </div>
        </div>
      )}

      {/* Floating Translation Card */}
      {translationCard && view === 'reader' && activeBook && (
        <div
          className="translation-card"
          style={{ left: `${translationCard.x}px`, top: `${translationCard.y}px` }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="translation-card-header">
            <div className="translation-card-title">
              <Languages size={13} style={{ color: 'var(--accent)', flexShrink: 0 }} />
              <span>划词翻译</span>
              {translationCard.result && (
                <span className="translation-lang-pill">
                  {translationCard.result.targetLang === 'en' ? '中 → EN' : 'EN → 中'}
                </span>
              )}
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              <button
                className={`chip-btn ${settings.autoTranslate ? 'active' : ''}`}
                style={{
                  fontSize: 10,
                  padding: '2px 6px',
                  borderColor: settings.autoTranslate ? 'var(--accent)' : undefined,
                  color: settings.autoTranslate ? 'var(--accent)' : undefined,
                  background: settings.autoTranslate ? 'var(--accent-soft)' : undefined,
                }}
                title="开启后，划选英文会自动弹出翻译"
                onClick={() => void updateSettings({ autoTranslate: !settings.autoTranslate })}
              >
                {settings.autoTranslate ? '自动翻译:开' : '自动翻译:关'}
              </button>
              <button
                className="icon-btn"
                style={{ height: 22, padding: '0 4px' }}
                onClick={() => setTranslationCard(null)}
                title="关闭"
              >
                <X size={13} />
              </button>
            </div>
          </div>

          <div className="translation-card-body">
            <div className="translation-source-row">
              <div style={{ minWidth: 0, flex: 1 }}>
                <div
                  className={`translation-source-text ${translationCard.result?.isWord ? 'is-word' : ''}`}
                >
                  {translationCard.text}
                </div>
                {translationCard.result?.phonetic && (
                  <div className="translation-phonetic">/{translationCard.result.phonetic}/</div>
                )}
              </div>
              <button
                className="icon-btn"
                style={{ height: 24, padding: '0 6px', flexShrink: 0 }}
                title="朗读原文发音"
                onClick={() => {
                  const ok = speakText(
                    translationCard.text,
                    translationCard.result?.sourceLang || 'en-US',
                  );
                  if (!ok) showToast('当前环境暂不支持语音朗读');
                }}
              >
                <Volume2 size={13} />
              </button>
            </div>

            {translationCard.loading ? (
              <div className="spinner" style={{ padding: '16px 8px' }}>
                正在翻译…
              </div>
            ) : translationCard.error ? (
              <div className="translation-error">{translationCard.error}</div>
            ) : translationCard.result ? (
              <>
                <div className="translation-result-box">{translationCard.result.translation}</div>

                {translationCard.result.youdaoEntries &&
                  translationCard.result.youdaoEntries.length > 0 && (
                    <div className="translation-dict-list">
                      {translationCard.result.youdaoEntries.map((item, idx) => (
                        <div key={idx} className="translation-dict-item">
                          <span className="translation-dict-pos">词典</span>
                          <span>
                            <strong>{item.word}</strong>：{item.explain}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                {(!translationCard.result.youdaoEntries ||
                  translationCard.result.youdaoEntries.length === 0) &&
                  translationCard.result.dictItems &&
                  translationCard.result.dictItems.length > 0 && (
                    <div className="translation-dict-list">
                      {translationCard.result.dictItems.map((item, idx) => (
                        <div key={idx} className="translation-dict-item">
                          <span className="translation-dict-pos">{item.pos || '释义'}</span>
                          <span>{item.terms.join('，')}</span>
                        </div>
                      ))}
                    </div>
                  )}
              </>
            ) : null}
          </div>

          <div className="translation-card-footer">
            <div className="translation-card-footer-actions">
              <button
                className="chip-btn"
                onClick={() => void askAiDeepTranslate(translationCard.text)}
                title="结合前后文让 AI 进行更地道、深入的文学/学术翻译与解析"
              >
                <Sparkles size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                AI 精翻
              </button>
              <button
                className="chip-btn"
                disabled={translationCard.loading}
                onClick={() => void saveTranslationToVocab()}
                title="收录到本书生词本（保留原书语境例句并同步 Obsidian 词汇表）"
              >
                <BookmarkPlus size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                存生词本
              </button>
              <button
                className="chip-btn"
                disabled={translationCard.loading}
                onClick={() => void saveTranslationAsHighlight()}
                title="把原文和译文一起存为正文高亮并同步 Obsidian"
              >
                <Highlighter size={11} style={{ verticalAlign: '-1px', marginRight: 3 }} />
                存高亮
              </button>
            </div>
            <button
              className="icon-btn"
              style={{ height: 24, padding: '0 6px' }}
              disabled={!translationCard.result?.translation}
              onClick={async () => {
                if (!translationCard.result?.translation) return;
                const ok = await copyFallback(translationCard.result.translation);
                if (ok) {
                  setCopiedTrans(true);
                  window.setTimeout(() => setCopiedTrans(false), 1800);
                }
              }}
              title="复制译文"
            >
              {copiedTrans ? <Check size={12} /> : <Copy size={12} />}
            </button>
          </div>
        </div>
      )}

      {/* Scheme A: Cross-Page Splice Dock Bar */}
      {view === 'reader' && activeBook && spliceParts.length > 0 && (
        <div className="splice-dock">
          <div className="splice-dock-info">
            <div className="splice-dock-title">
              <Link2 size={13} />
              <span>
                跨页拼接 · 已收 {spliceParts.length} 段（{spliceMeta.label} ·{' '}
                {spliceMergedText.length} 字）
              </span>
            </div>
            <div className="splice-dock-preview" title={spliceMergedText}>
              {spliceMergedText}
            </div>
          </div>

          <div className="splice-dock-actions">
            <button
              className="chip-btn"
              onClick={() =>
                void triggerTranslate(
                  spliceMergedText,
                  window.innerWidth / 2,
                  window.innerHeight - 160,
                )
              }
            >
              翻译
            </button>
            <button className="chip-btn" onClick={() => void highlightSpliceParts()}>
              合并高亮
            </button>
            <button className="chip-btn" onClick={() => void askAiAboutSplice()}>
              问 AI
            </button>
            <button className="chip-btn" onClick={() => void attachSpliceContext()}>
              引用
            </button>
            <button className="chip-btn" onClick={() => void noteSpliceParts()}>
              笔记
            </button>
            <button
              className="icon-btn"
              style={{ height: 24, padding: '0 5px' }}
              title="撤销最后一段"
              onClick={() => setSpliceParts((prev) => prev.slice(0, -1))}
            >
              <Undo2 size={13} />
            </button>
            <button
              className="icon-btn"
              style={{ height: 24, padding: '0 5px' }}
              title="清空跨页暂存"
              onClick={() => setSpliceParts([])}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {/* Mini Audio TTS Listening Player Bar (#6) */}
      {view === 'reader' && activeBook && showTtsBar && (
        <div className="tts-bar">
          <div className="tts-bar-controls">
            <button
              className="icon-btn"
              style={{ height: 26, padding: '0 5px' }}
              disabled={ttsIndex <= 0}
              onClick={() => speakSentenceAt(ttsSentences, Math.max(0, ttsIndex - 1), ttsRate)}
              title="上一句"
            >
              <SkipBack size={13} />
            </button>
            <button
              className="icon-btn primary"
              style={{ height: 26, padding: '0 8px' }}
              onClick={() => {
                if (ttsPlaying) {
                  stopTts();
                } else {
                  const sents =
                    ttsSentences.length > 0
                      ? ttsSentences
                      : splitIntoSpeechSentences(unitData?.plainText || '');
                  if (sents.length > 0) {
                    setTtsSentences(sents);
                    speakSentenceAt(sents, Math.min(ttsIndex, sents.length - 1), ttsRate);
                  }
                }
              }}
              title={ttsPlaying ? '暂停朗读' : '开始/继续朗读'}
            >
              {ttsPlaying ? <Pause size={13} /> : <Play size={13} />}
            </button>
            <button
              className="icon-btn"
              style={{ height: 26, padding: '0 5px' }}
              disabled={ttsIndex >= ttsSentences.length - 1}
              onClick={() =>
                speakSentenceAt(
                  ttsSentences,
                  Math.min(ttsSentences.length - 1, ttsIndex + 1),
                  ttsRate,
                )
              }
              title="下一句"
            >
              <SkipForward size={13} />
            </button>
            <button
              className="chip-btn"
              style={{ marginLeft: 2 }}
              onClick={() => {
                const curIdx = TTS_RATES.indexOf(ttsRate);
                const nextRate = TTS_RATES[(curIdx + 1) % TTS_RATES.length];
                setTtsRate(nextRate);
                if (ttsPlaying) {
                  speakSentenceAt(ttsSentences, ttsIndex, nextRate);
                }
              }}
              title="切换朗读倍速"
            >
              {ttsRate}x
            </button>
          </div>
          <div className="tts-bar-caption" title={ttsSentences[ttsIndex] || ''}>
            {ttsSentences.length > 0
              ? `(${ttsIndex + 1}/${ttsSentences.length}) ${ttsSentences[ttsIndex] || ''}`
              : '暂无可朗读内容'}
          </div>
          <button
            className="icon-btn"
            style={{ height: 24, padding: '0 5px' }}
            onClick={() => {
              stopTts();
              setShowTtsBar(false);
            }}
            title="停止并关闭听书条"
          >
            <Square size={11} />
          </button>
        </div>
      )}

      {/* Footer Pagination Bar */}
      {view === 'reader' && activeBook && (
        <footer className="footer-bar">
          <button
            className="icon-btn"
            disabled={!canGoPrev || loadingUnit}
            onClick={goPrevPage}
          >
            <ChevronLeft size={15} />
            <span>{isScrollLayout && activeBook.format !== 'pdf' ? '上一章' : '上一页'}</span>
          </button>

          <div className="footer-center">
            {!isPdfPageView && !isScrollLayout && subPageCount > 1 && (
              <span style={{ fontSize: 11, color: 'var(--text-tertiary)', whiteSpace: 'nowrap' }}>
                屏 {subPage + 1}/{subPageCount}
              </span>
            )}
            <input
              className="page-slider"
              type="range"
              min={0}
              max={Math.max(0, activeBook.totalUnits - 1)}
              value={unitIndex}
              onChange={(e) => {
                const idx = parseInt(e.target.value, 10);
                setUnitIndex(idx);
                setJumpInput(String(idx + 1));
              }}
              onMouseUp={() => void loadUnit(activeBook, unitIndex, { targetSubPage: 0 })}
              onTouchEnd={() => void loadUnit(activeBook, unitIndex, { targetSubPage: 0 })}
            />
            <div
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11.5,
                color: 'var(--text-secondary)',
                whiteSpace: 'nowrap',
              }}
            >
              <span>{activeBook.format === 'pdf' ? '页' : '章'}</span>
              <input
                className="page-jump-input"
                value={jumpInput}
                onChange={(e) => setJumpInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    const num = parseInt(jumpInput, 10);
                    if (!Number.isNaN(num))
                      void loadUnit(activeBook, num - 1, { targetSubPage: 0 });
                  }
                }}
              />
              <span>
                / {activeBook.totalUnits} (
                {Math.round(((unitIndex + 1) / Math.max(1, activeBook.totalUnits)) * 100)}%)
              </span>
            </div>
          </div>

          <button
            className="icon-btn"
            disabled={!canGoNext || loadingUnit}
            onClick={goNextPage}
          >
            <span>{isScrollLayout && activeBook.format !== 'pdf' ? '下一章' : '下一页'}</span>
            <ChevronRight size={15} />
          </button>
        </footer>
      )}

      {/* Toast */}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
