import type { VocabEntry } from '../types';

export type WordbookCategory = 'custom' | 'k12' | 'university' | 'abroad' | 'career';

export interface DictExample {
  en: string;
  zh: string;
}

export interface DictCognate {
  word: string;
  gloss: string;
}

export interface DictionaryWord {
  word: string;
  sw: string;
  phonetic: string;
  phoneticUk: string;
  phoneticUs: string;
  definition: string;
  translation: string;
  pos: string;
  collins: number;
  oxford: 0 | 1;
  tag: string;
  bnc: number;
  frq: number;
  exchange: string;
  etymologySummary: string;
  etymologyMnemonic: string;
  cognates: DictCognate[];
  examples: DictExample[];
  source: string;
  updatedAt: number;
  inBookIds?: string[];
}

export interface WordbookSummary {
  id: string;
  name: string;
  category: WordbookCategory;
  stageLabel: string;
  description: string;
  sourceRef: string;
  isPreset: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  totalCount: number;
  dueCount: number;
  newCount: number;
  learningCount: number;
  masteredCount: number;
  hotCount: number;
}

export interface BookWordEntry {
  id: string;
  bookId: string;
  word: string;
  orderIndex: number;
  chapter: string;
  status: 'new' | 'learning' | 'mastered';
  lookupCount: number;
  reviewCount: number;
  nextReviewAt: number;
  userNote: string;
  tags: string[];
  sourceTitle: string;
  sourceUrl: string;
  sourceDomain: string;
  customContextEn: string;
  customContextZh: string;
  addedAt: number;
  updatedAt: number;
  phonetic: string;
  phoneticUk: string;
  phoneticUs: string;
  definition: string;
  translation: string;
  pos: string;
  collins: number;
  oxford: 0 | 1;
  tag: string;
  bnc: number;
  frq: number;
  exchange: string;
  etymologySummary: string;
  etymologyMnemonic: string;
  cognates: DictCognate[];
  examples: DictExample[];
  dictSource: string;
  inBookIds: string[];
}

export type DictionarySectionKey =
  | 'zhDefinition'
  | 'enDefinition'
  | 'exchange'
  | 'frequency'
  | 'etymology'
  | 'examples'
  | 'notes';

export type DictionarySectionFoldPrefs = Record<DictionarySectionKey, boolean>;

export interface VocabUserPrefs {
  activeBookId: string;
  activeCategory: 'all' | WordbookCategory;
  bookShelfCollapsed: boolean;
  dictLookupCollapsed: boolean;
  sortBy: 'order' | 'alpha' | 'freq' | 'due' | 'recent';
  sections: DictionarySectionFoldPrefs;
}

export interface SqlitePackageMeta {
  fileName: string;
  fileSizeBytes: number;
  totalBaseWords: number;
  totalMappings: number;
  totalBooks: number;
  schemaVersion: string;
}

export const DEFAULT_SECTION_FOLD_PREFS: DictionarySectionFoldPrefs = {
  zhDefinition: true,
  enDefinition: false,
  exchange: true,
  frequency: true,
  etymology: true,
  examples: true,
  notes: false,
};

export const DEFAULT_VOCAB_PREFS: VocabUserPrefs = {
  activeBookId: 'my-favorites',
  activeCategory: 'all',
  bookShelfCollapsed: false,
  dictLookupCollapsed: false,
  sortBy: 'order',
  sections: { ...DEFAULT_SECTION_FOLD_PREFS },
};

export const DICTIONARY_SECTION_META: ReadonlyArray<{
  key: DictionarySectionKey;
  label: string;
  shortLabel: string;
}> = [
  { key: 'zhDefinition', label: '中文释义', shortLabel: '中释' },
  { key: 'enDefinition', label: '英英释义', shortLabel: '英释' },
  { key: 'exchange', label: '词形变化', shortLabel: '词形' },
  { key: 'frequency', label: '考纲与词频', shortLabel: '词频' },
  { key: 'etymology', label: '词根与助记', shortLabel: '词根' },
  { key: 'examples', label: '双语例句', shortLabel: '例句' },
  { key: 'notes', label: '笔记与标签', shortLabel: '笔记' },
];

export const WORDBOOK_CATEGORY_TABS: ReadonlyArray<{
  id: 'all' | WordbookCategory;
  label: string;
}> = [
  { id: 'all', label: '全部词本' },
  { id: 'custom', label: '个人词本' },
  { id: 'k12', label: '中小学' },
  { id: 'university', label: '大学与考研' },
  { id: 'abroad', label: '出国留学' },
  { id: 'career', label: '职场商务' },
];

export const WORDBOOK_CATEGORY_OPTIONS: ReadonlyArray<{
  id: WordbookCategory;
  label: string;
}> = [
  { id: 'custom', label: '个人词本' },
  { id: 'k12', label: '中小学' },
  { id: 'university', label: '大学与考研' },
  { id: 'abroad', label: '出国留学' },
  { id: 'career', label: '职场商务' },
];

const LOCAL_PREFS_KEY = 'lumina_vocab_prefs_v2';

export function loadLocalVocabPrefs(): VocabUserPrefs {
  try {
    const raw = window.localStorage.getItem(LOCAL_PREFS_KEY);
    if (!raw) return { ...DEFAULT_VOCAB_PREFS, sections: { ...DEFAULT_SECTION_FOLD_PREFS } };
    const parsed = JSON.parse(raw) as Partial<VocabUserPrefs>;
    return {
      ...DEFAULT_VOCAB_PREFS,
      ...parsed,
      sections: {
        ...DEFAULT_SECTION_FOLD_PREFS,
        ...(parsed.sections && typeof parsed.sections === 'object' ? parsed.sections : {}),
      },
    };
  } catch {
    return { ...DEFAULT_VOCAB_PREFS, sections: { ...DEFAULT_SECTION_FOLD_PREFS } };
  }
}

export function saveLocalVocabPrefs(prefs: VocabUserPrefs): void {
  try {
    window.localStorage.setItem(LOCAL_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

const EXCHANGE_LABELS: Record<string, string> = {
  p: '过去式',
  d: '过去分词',
  i: '现在分词',
  '3': '第三人称单数',
  s: '复数',
  r: '比较级',
  t: '最高级',
  '0': '词元',
  '1': '变体',
};

export function parseEcdictExchange(exchange?: string): Array<{ code: string; label: string; value: string }> {
  if (!exchange || !exchange.trim()) return [];
  const items: Array<{ code: string; label: string; value: string }> = [];
  for (const part of exchange.split('/')) {
    const idx = part.indexOf(':');
    if (idx <= 0) continue;
    const code = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!value) continue;
    const label = EXCHANGE_LABELS[code] || code;
    if (!items.some((i) => i.code === code && i.value === value)) {
      items.push({ code, label, value });
    }
  }
  return items;
}

const EXAM_TAG_LABELS: Record<string, string> = {
  zk: '中考',
  gk: '高考',
  cet4: '四级 CET-4',
  cet6: '六级 CET-6',
  ky: '考研',
  toefl: '托福 TOEFL',
  gre: 'GRE',
  ielts: '雅思 IELTS',
  toeic: '托业 TOEIC',
};

export function parseEcdictTags(tag?: string): Array<{ code: string; label: string }> {
  if (!tag || !tag.trim()) return [];
  const seen = new Set<string>();
  const out: Array<{ code: string; label: string }> = [];
  for (const token of tag.trim().split(/\s+/)) {
    const code = token.toLowerCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, label: EXAM_TAG_LABELS[code] || token.toUpperCase() });
  }
  return out;
}

export function parseDefinitionLines(raw?: string): Array<{ pos: string; text: string }> {
  if (!raw || !raw.trim()) return [];
  return raw
    .replace(/\\n/g, '\n')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const m = /^([a-z]{1,6}\.(?:\s*\/\s*[a-z]{1,6}\.)?)\s+(.*)$/i.exec(line);
      if (m) {
        return { pos: m[1], text: m[2].trim() };
      }
      return { pos: '', text: line };
    });
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function bookWordToVocabEntry(entry: BookWordEntry): VocabEntry {
  const firstExample = entry.examples[0];
  return {
    id: entry.id,
    word: entry.word,
    translation: entry.translation.replace(/\n+/g, '；'),
    phoneticUs: entry.phoneticUs || entry.phonetic || undefined,
    phoneticUk: entry.phoneticUk || entry.phonetic || undefined,
    contextSentence: entry.customContextEn || firstExample?.en || undefined,
    contextSentenceZh: entry.customContextZh || firstExample?.zh || undefined,
    sourceTitle: entry.sourceTitle || entry.chapter || undefined,
    sourceUrl: entry.sourceUrl || undefined,
    sourceDomain: entry.sourceDomain || entry.chapter || undefined,
    etymologySummary: entry.etymologySummary || undefined,
    etymologyMnemonic: entry.etymologyMnemonic || undefined,
    tags: entry.tags,
    status: entry.status,
    lookupCount: entry.lookupCount,
    reviewCount: entry.reviewCount,
    nextReviewAt: entry.nextReviewAt,
    createdAt: entry.addedAt,
    updatedAt: entry.updatedAt,
  };
}
