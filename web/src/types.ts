export type PaperTheme = 'paper' | 'parchment' | 'green' | 'darkpaper' | 'system';

export type ReadingFont =
  | 'serif'
  | 'kai'
  | 'fangsong'
  | 'sans'
  | 'rounded'
  | 'mono'
  | 'en-georgia'
  | 'en-palatino'
  | 'en-garamond'
  | 'en-cambria'
  | 'en-humanist'
  | 'en-open';

export type PageMarginPreset = 'compact' | 'normal' | 'wide';

export interface TocItem {
  title: string;
  level: number;
  unitIndex: number;
}

export type BookFormat = 'pdf' | 'epub' | 'txt' | 'md' | 'web' | 'clip';

export interface BookItem {
  id: string;
  title: string;
  author: string;
  format: BookFormat;
  originalPath: string;
  storedPath: string;
  totalUnits: number;
  currentUnit: number;
  scrollRatio: number;
  coverDataUrl?: string;
  toc?: TocItem[];
  highlightCount?: number;
  noteCount?: number;
  addedAt: number;
  lastOpenedAt: number;
}

export type ReadingLayout = 'paginated' | 'scroll';

export type HighlightColor = 'amber' | 'green' | 'blue' | 'pink';

export interface ReaderSettings {
  obsidianDir: string;
  fontSize: number;
  lineHeight: number;
  fontFamily: ReadingFont;
  paperTheme: PaperTheme;
  pdfViewMode: 'page' | 'reflow';
  pdfCropMargins: boolean;
  readingLayout: ReadingLayout;
  pageMargin: PageMarginPreset;
  paraSpacing: number;
  firstLineIndent: boolean;
  autoTranslate: boolean;
  lastBookId: string;
}

export interface BookmarkItem {
  id: string;
  bookId: string;
  unitIndex: number;
  subRatio: number;
  unitLabel: string;
  excerpt: string;
  createdAt: number;
}

export interface VocabItem {
  id: string;
  bookId: string;
  word: string;
  phonetic: string;
  meaning: string;
  contextSentence: string;
  unitIndex: number;
  unitLabel: string;
  createdAt: number;
}

export interface TranslationDictItem {
  pos: string;
  terms: string[];
}

export interface YoudaoDictEntry {
  word: string;
  explain: string;
}

export interface TranslationResult {
  sourceText: string;
  translation: string;
  sourceLang: string;
  targetLang: string;
  phonetic?: string;
  isWord?: boolean;
  dictItems?: TranslationDictItem[];
  youdaoEntries?: YoudaoDictEntry[];
  provider?: string;
}

export interface HighlightSegment {
  unitIndex: number;
  unitLabel?: string;
  text: string;
}

export interface HighlightItem {
  id: string;
  bookId: string;
  unitIndex: number;
  endUnitIndex?: number;
  unitLabel: string;
  quote: string;
  note: string;
  color: string;
  segments?: HighlightSegment[];
  createdAt: number;
}

export interface NoteItem {
  id: string;
  bookId: string;
  unitIndex: number | null;
  unitLabel: string;
  title: string;
  content: string;
  source: 'ai' | 'user';
  createdAt: number;
  updatedAt: number;
}

export interface PdfTextSpan {
  t: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface UnitData {
  unitIndex: number;
  totalUnits: number;
  unitLabel: string;
  format: BookFormat;
  html?: string;
  plainText: string;
  pdfMode?: 'page' | 'reflow';
  pageWidth?: number;
  pageHeight?: number;
  imageDataUrl?: string;
  textSpans?: PdfTextSpan[];
  reflowHtml?: string;
}

export interface SearchHit {
  unitIndex: number;
  unitLabel: string;
  snippet: string;
}
