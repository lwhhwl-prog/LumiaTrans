import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { SelectionStage } from './components/SelectionStage';
import { CrystalPopover, type PopoverAnchor } from './components/CrystalPopover';
import type { ReaderVocabSavePayload } from './components/DocumentReader';
import { ElasticPillIndicator, useElasticPill } from './components/GlassMotionPrimitives';

const preloadDocumentReader = () => import('./components/DocumentReader');
const preloadVocabStudio = () => import('./components/VocabStudio');
const preloadConfigStudio = () => import('./components/ConfigStudio');
const preloadExtensionInspector = () => import('./components/ExtensionInspector');

const DocumentReader = lazy(() =>
  preloadDocumentReader().then((m) => ({ default: m.DocumentReader })),
);
const VocabStudio = lazy(() =>
  preloadVocabStudio().then((m) => ({ default: m.VocabStudio })),
);
const ConfigStudio = lazy(() =>
  preloadConfigStudio().then((m) => ({ default: m.ConfigStudio })),
);
const ExtensionInspector = lazy(() =>
  preloadExtensionInspector().then((m) => ({ default: m.ExtensionInspector })),
);
import {
  DEFAULT_EDGE_VOICE,
  DEFAULT_ENDPOINTS,
  DEFAULT_GEMINI_TTS_ENDPOINT,
  EDGE_TTS_VOICES,
  MODEL_OPTIONS,
  type ExtensionConfig,
  type ProviderId,
  type ServerCapabilities,
  type TranslationResult,
  type VocabEntry,
  type VocabSrsGrade,
  type VocabStatus,
  type WordInsightsResult,
} from './types';
import { segmentMixedBilingualText } from './lib/bilingualTts';
import {
  extractLookupEnglishWord,
  extractTranslatedEnglishWord,
  loadEtymologyExpandedPref,
  saveEtymologyExpandedPref,
  subscribeEtymologyExpandedPref,
} from './lib/wordLookup';
import {
  deriveSourceDomain,
  formatEtymologyForVocab,
  getStudioRecentLookupCount,
  hasCjk,
  isVocabEligible,
  isVocabEntryIncomplete,
  loadStudioVocab,
  loadVocabHighlightEnabled,
  normalizeVocabKey,
  recordStudioLookupHistory,
  resolveEnglishVocabPair,
  sanitizeVocabTags,
  saveStudioVocab,
  saveVocabHighlightEnabled,
} from './lib/vocab';
import {
  bookWordToVocabEntry,
  loadLocalVocabPrefs,
  saveLocalVocabPrefs,
  type BookWordEntry,
  type DictionarySectionFoldPrefs,
  type DictionarySectionKey,
  type DictionaryWord,
  type SqlitePackageMeta,
  type VocabUserPrefs,
  type WordbookCategory,
  type WordbookSummary,
} from './lib/vocabPrefs';

const MAX_CLIENT_AUDIO_CACHE = 30;
const MAX_CLIENT_TRANSLATE_CACHE = 120;
const MAX_CLIENT_INSIGHTS_CACHE = 180;

// Fast table-driven IEEE 802.3 CRC-32 for client-side ZIP download integrity verification
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeClientCrc32Hex(bytes: Uint8Array): string {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function verifyZipBytes(
  bytes: Uint8Array,
  expectedSize?: number | null,
  expectedCrc32?: string | null,
): { ok: true; crc32: string } | { ok: false; reason: string } {
  if (bytes.length < 22) {
    return { ok: false, reason: '压缩包长度异常（不足 22 字节）' };
  }
  if (expectedSize && bytes.length !== expectedSize) {
    return { ok: false, reason: `压缩包字节数不匹配（预期 ${expectedSize}，实际 ${bytes.length}）` };
  }
  // Verify PK\x03\x04 Local File Header signature
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) {
    return { ok: false, reason: '文件头不是有效的 ZIP 魔数（PK\\x03\\x04）' };
  }
  // Scan backwards up to 65557 bytes for EOCD signature PK\x05\x06
  const minPos = Math.max(0, bytes.length - 65557);
  let eocdPos = -1;
  for (let i = bytes.length - 22; i >= minPos; i--) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 0x05 && bytes[i + 3] === 0x06) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos === -1) {
    return { ok: false, reason: '缺少 ZIP 中央目录结束标记（EOCD）' };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const totalEntries = view.getUint16(eocdPos + 10, true);
  const cdSize = view.getUint32(eocdPos + 12, true);
  const cdOffset = view.getUint32(eocdPos + 16, true);
  if (totalEntries === 0 || cdOffset + cdSize > eocdPos) {
    return { ok: false, reason: 'ZIP 中央目录索引损坏' };
  }
  const actualCrc32 = computeClientCrc32Hex(bytes);
  if (expectedCrc32 && actualCrc32 !== expectedCrc32.toLowerCase()) {
    return { ok: false, reason: `CRC-32 校验失败（预期 ${expectedCrc32}，实际 ${actualCrc32}）` };
  }
  return { ok: true, crc32: actualCrc32 };
}

function decodeBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = window.atob(b64);
  const len = bin.length;
  const out = new Uint8Array(new ArrayBuffer(len));
  for (let i = 0; i < len; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

interface ClientTranslateCacheEntry {
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  model: string;
}

const DEFAULT_CONFIG: ExtensionConfig = {
  provider: 'deepseek',
  geminiModel: 'gemini-3.1-flash-lite',
  deepseekModel: 'deepseek-flash',
  deepseekThinking: 'disabled',
  qwenModel: 'qwen3.8-flash',
  qwenThinking: 'disabled',
  youdaoDomain: 'general',
  geminiEndpoint: DEFAULT_ENDPOINTS.gemini,
  deepseekEndpoint: DEFAULT_ENDPOINTS.deepseek,
  qwenEndpoint: DEFAULT_ENDPOINTS.qwen,
  youdaoEndpoint: DEFAULT_ENDPOINTS.youdao,
  targetLang: 'zh-CN',
  style: 'natural',
  triggerMode: 'icon',
  theme: 'adaptive',
  popoverFontSize: 14,
  ttsEngine: 'edge-tts',
  edgeVoice: DEFAULT_EDGE_VOICE,
  geminiTtsModel: 'gemini-3.8-flash-lite-tts',
  geminiTtsEndpoint: DEFAULT_GEMINI_TTS_ENDPOINT,
  ttsStylePrompt: '',
  voicePersona: 'Kore',
  englishAccent: 'en-US',
  speakingRate: 1.0,
  pitch: 0,
};

const STUDIO_CONFIG_KEY = 'lumina_studio_config_v1';
const STUDIO_THEME_KEY = 'lumina_studio_theme_v1';
const STUDIO_EDGE_TTS_MIGRATED_KEY = 'lumina_tts_default_edge_v1';

function loadSavedConfig(): ExtensionConfig {
  try {
    const raw = window.localStorage.getItem(STUDIO_CONFIG_KEY);
    if (!raw) {
      window.localStorage.setItem(STUDIO_EDGE_TTS_MIGRATED_KEY, '1');
      return DEFAULT_CONFIG;
    }
    const parsed = JSON.parse(raw) as Partial<ExtensionConfig>;
    const validEdgeVoice =
      typeof parsed.edgeVoice === 'string' && EDGE_TTS_VOICES.some((v) => v.id === parsed.edgeVoice)
        ? parsed.edgeVoice
        : DEFAULT_CONFIG.edgeVoice;
    const migratedToEdge = window.localStorage.getItem(STUDIO_EDGE_TTS_MIGRATED_KEY) === '1';
    let resolvedTtsEngine =
      parsed.ttsEngine === 'edge-tts' || parsed.ttsEngine === 'gemini-tts' || parsed.ttsEngine === 'google-cloud-tts'
        ? parsed.ttsEngine
        : DEFAULT_CONFIG.ttsEngine;
    if (!migratedToEdge) {
      resolvedTtsEngine = 'edge-tts';
      window.localStorage.setItem(STUDIO_EDGE_TTS_MIGRATED_KEY, '1');
    }
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      provider:
        parsed.provider &&
        ['gemini', 'deepseek', 'qwen', 'youdao', 'bing', 'google'].includes(parsed.provider)
          ? parsed.provider
          : DEFAULT_CONFIG.provider,
      targetLang: parsed.targetLang === 'en-US' || parsed.targetLang === 'zh-CN' ? parsed.targetLang : DEFAULT_CONFIG.targetLang,
      englishAccent: parsed.englishAccent === 'en-GB' ? 'en-GB' : 'en-US',
      popoverFontSize: Math.min(20, Math.max(12, Math.round(Number(parsed.popoverFontSize) || 14))),
      ttsEngine: resolvedTtsEngine,
      edgeVoice: validEdgeVoice,
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function loadSavedDark(): boolean {
  try {
    const raw = window.localStorage.getItem(STUDIO_THEME_KEY);
    if (raw === 'dark') return true;
    if (raw === 'light') return false;
  } catch {
    // ignore
  }
  return false;
}

export default function App() {
  const [config, setConfig] = useState<ExtensionConfig>(() => loadSavedConfig());
  const [isDark, setIsDark] = useState<boolean>(() => loadSavedDark());
  const [activeNav, setActiveNav] = useState<'playground' | 'reader' | 'vocab' | 'studio' | 'source'>('playground');
  const navTrackRef = useRef<HTMLElement | null>(null);
  const navPillRef = useElasticPill(navTrackRef, activeNav);
  const [capabilities, setCapabilities] = useState<ServerCapabilities | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadToast, setDownloadToast] = useState<{ kind: 'ok' | 'error'; message: string } | null>(null);
  const downloadToastTimerRef = useRef<number | null>(null);

  // Multi-Wordbook SQLite + Personal Vocabulary Book state
  const [vocabEntries, setVocabEntries] = useState<VocabEntry[]>(() => loadStudioVocab());
  const vocabEntriesRef = useRef<VocabEntry[]>(vocabEntries);
  const [vocabHighlightEnabled, setVocabHighlightEnabled] = useState<boolean>(() => loadVocabHighlightEnabled());
  const [currentHotLookupCount, setCurrentHotLookupCount] = useState<number>(0);
  const vocabEnrichInFlightRef = useRef<Set<string>>(new Set());
  const selectionMetaRef = useRef<{ contextSentence?: string; sourceTitle?: string }>({});

  // SQLite Multi-Wordbook & Persistent Fold-Habit State
  const [wordbooks, setWordbooks] = useState<WordbookSummary[]>([]);
  const [sqliteMeta, setSqliteMeta] = useState<SqlitePackageMeta | null>(null);
  const [vocabPrefs, setVocabPrefs] = useState<VocabUserPrefs>(() => loadLocalVocabPrefs());
  const vocabPrefsRef = useRef<VocabUserPrefs>(vocabPrefs);
  const [activeBookEntries, setActiveBookEntries] = useState<BookWordEntry[]>([]);
  const [activeBookChapters, setActiveBookChapters] = useState<string[]>([]);
  const [activeBookPagination, setActiveBookPagination] = useState({
    page: 1,
    pageSize: 40,
    totalFiltered: 0,
    totalPages: 1,
  });
  const activeBookQueryRef = useRef<{
    page: number;
    filter: 'all' | 'due' | 'new' | 'hot' | 'mastered';
    chapter: string;
    search: string;
    sortBy: VocabUserPrefs['sortBy'];
  }>({
    page: 1,
    filter: 'all',
    chapter: 'all',
    search: '',
    sortBy: vocabPrefs.sortBy,
  });
  const bookLoadSeqRef = useRef<number>(0);
  const [loadingBook, setLoadingBook] = useState<boolean>(false);
  const [vocabDemotedWord, setVocabDemotedWord] = useState<string | null>(null);
  const [externalLookupRequest, setExternalLookupRequest] = useState<{ word: string; seq: number } | null>(null);
  const prefsSyncTimerRef = useRef<number | null>(null);

  // Popover state
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popoverOpenRef = useRef(false);
  const [popoverAnchor, setPopoverAnchor] = useState<PopoverAnchor>({ x: 120, y: 200 });
  const [pinned, setPinned] = useState(false);
  const [sourceText, setSourceText] = useState('');
  const [translatedText, setTranslatedText] = useState('');
  const [sourceLang, setSourceLang] = useState('en-US');
  const [targetLang, setTargetLang] = useState('zh-CN');
  const [activePopoverProvider, setActivePopoverProvider] = useState<ProviderId>(config.provider);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const [translating, setTranslating] = useState(false);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [missingEnvProvider, setMissingEnvProvider] = useState<ProviderId | null>(null);
  const [fallbackNotice, setFallbackNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<TranslationResult[]>([]);

  // Request concurrency guards + 120-entry true-LRU translation cache (0ms repeat hits)
  const translateAbortRef = useRef<AbortController | null>(null);
  const translateSeqRef = useRef<number>(0);
  const clientTranslateCache = useRef<Map<string, ClientTranslateCacheEntry>>(new Map());

  // Single-word dual phonetics + persisted zero-token collapsible etymology + cognate trail
  const [wordInsights, setWordInsights] = useState<WordInsightsResult | null>(null);
  const [etymologyExpanded, setEtymologyExpanded] = useState<boolean>(() => loadEtymologyExpandedPref());
  const etymologyExpandedRef = useRef<boolean>(etymologyExpanded);
  const [etymologyLoading, setEtymologyLoading] = useState(false);
  const [wordTrail, setWordTrail] = useState<string[]>([]);
  const wordTrailRef = useRef<string[]>(wordTrail);
  const insightsAbortRef = useRef<AbortController | null>(null);
  const insightsSeqRef = useRef<number>(0);
  const clientInsightsCache = useRef<Map<string, WordInsightsResult>>(new Map());

  // Audio playback + bounded true-LRU client-side audio cache (<5ms replay, zero leak)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const utterancesRef = useRef<SpeechSynthesisUtterance[]>([]);
  const ttsAbortRef = useRef<AbortController | null>(null);
  const ttsSeqRef = useRef<number>(0);
  const ttsDoneResolverRef = useRef<(() => void) | null>(null);
  const clientAudioCache = useRef<Map<string, { objectUrl: string; engine: string }>>(new Map());
  const [speakingRole, setSpeakingRole] = useState<'source' | 'target' | null>(null);
  const speakingRoleRef = useRef<'source' | 'target' | null>(null);
  const [loadingAudioRole, setLoadingAudioRole] = useState<'source' | 'target' | null>(null);
  const [speakingAccent, setSpeakingAccent] = useState<'en-US' | 'en-GB' | null>(null);
  const speakingAccentRef = useRef<'en-US' | 'en-GB' | null>(null);
  const [loadingAccent, setLoadingAccent] = useState<'en-US' | 'en-GB' | null>(null);
  const [speakingHistoryKey, setSpeakingHistoryKey] = useState<string | null>(null);
  const speakingHistoryKeyRef = useRef<string | null>(null);
  const [auditioningLang, setAuditioningLang] = useState<'en-us' | 'en-gb' | 'zh' | 'mix' | null>(null);
  const auditioningLangRef = useRef<'en-us' | 'en-gb' | 'zh' | 'mix' | null>(null);
  const [ttsEngineLabel, setTtsEngineLabel] = useState('微软语音 · Ava');

  useEffect(() => {
    vocabEntriesRef.current = vocabEntries;
    saveStudioVocab(vocabEntries);
  }, [vocabEntries]);

  useEffect(() => {
    saveVocabHighlightEnabled(vocabHighlightEnabled);
  }, [vocabHighlightEnabled]);

  useEffect(() => {
    vocabPrefsRef.current = vocabPrefs;
    saveLocalVocabPrefs(vocabPrefs);
  }, [vocabPrefs]);

  const schedulePersistVocabPrefs = useCallback((next: VocabUserPrefs) => {
    if (prefsSyncTimerRef.current !== null) {
      window.clearTimeout(prefsSyncTimerRef.current);
    }
    prefsSyncTimerRef.current = window.setTimeout(() => {
      prefsSyncTimerRef.current = null;
      void fetch('/api/vocab/prefs', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      }).catch(() => {});
    }, 140);
  }, []);

  const handleUpdateVocabPrefs = useCallback(
    (patch: Partial<VocabUserPrefs>) => {
      setVocabPrefs((prev) => {
        const next: VocabUserPrefs = {
          ...prev,
          ...patch,
          sections: patch.sections ? { ...prev.sections, ...patch.sections } : prev.sections,
        };
        schedulePersistVocabPrefs(next);
        return next;
      });
    },
    [schedulePersistVocabPrefs],
  );

  const handleToggleSectionFold = useCallback(
    (key: DictionarySectionKey) => {
      setVocabPrefs((prev) => {
        const next: VocabUserPrefs = {
          ...prev,
          sections: {
            ...prev.sections,
            [key]: !prev.sections[key],
          },
        };
        schedulePersistVocabPrefs(next);
        return next;
      });
    },
    [schedulePersistVocabPrefs],
  );

  const handleSetAllSectionsFold = useCallback(
    (sections: DictionarySectionFoldPrefs) => {
      setVocabPrefs((prev) => {
        const next: VocabUserPrefs = {
          ...prev,
          sections: { ...sections },
        };
        schedulePersistVocabPrefs(next);
        return next;
      });
    },
    [schedulePersistVocabPrefs],
  );

  const loadBookWords = useCallback(
    async (
      bookId: string,
      queryOverride?: {
        page: number;
        filter: 'all' | 'due' | 'new' | 'hot' | 'mastered';
        chapter: string;
        search: string;
        sortBy: VocabUserPrefs['sortBy'];
      },
    ) => {
      if (!bookId) return;
      const q = queryOverride || activeBookQueryRef.current;
      const seq = ++bookLoadSeqRef.current;
      setLoadingBook(true);
      try {
        const params = new URLSearchParams({
          page: String(q.page || 1),
          pageSize: '40',
          filter: q.filter || 'all',
          chapter: q.chapter || 'all',
          search: q.search || '',
          sortBy: q.sortBy || 'order',
        });
        const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words?${params.toString()}`);
        if (!res.ok || seq !== bookLoadSeqRef.current) return;
        const data = (await res.json()) as {
          book: WordbookSummary | null;
          entries: BookWordEntry[];
          chapters: string[];
          page?: number;
          pageSize?: number;
          totalFiltered?: number;
          totalPages?: number;
        };
        if (seq !== bookLoadSeqRef.current) return;
        setActiveBookEntries(data.entries || []);
        setActiveBookChapters(data.chapters || []);
        setActiveBookPagination({
          page: Number(data.page || 1),
          pageSize: Number(data.pageSize || 40),
          totalFiltered: Number(data.totalFiltered ?? (data.entries || []).length),
          totalPages: Number(data.totalPages || 1),
        });
        if (bookId === 'my-favorites' && q.filter === 'all' && !q.search && q.chapter === 'all' && q.page === 1) {
          setVocabEntries((data.entries || []).map(bookWordToVocabEntry));
        }
      } catch {
        // ignore transient network errors
      } finally {
        if (seq === bookLoadSeqRef.current) setLoadingBook(false);
      }
    },
    [],
  );

  const handleBookQueryChange = useCallback(
    (query: {
      page: number;
      filter: 'all' | 'due' | 'new' | 'hot' | 'mastered';
      chapter: string;
      search: string;
      sortBy: VocabUserPrefs['sortBy'];
    }) => {
      activeBookQueryRef.current = query;
      void loadBookWords(vocabPrefsRef.current.activeBookId || 'my-favorites', query);
    },
    [loadBookWords],
  );

  // Hydrate SQLite overview, persistent fold preferences, and perform one-time legacy migration
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/vocab/overview');
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as {
          books: WordbookSummary[];
          prefs: VocabUserPrefs;
          sqlite: SqlitePackageMeta;
        };
        if (cancelled) return;
        setWordbooks(data.books || []);
        setSqliteMeta(data.sqlite || null);

        // Reconcile preferences: use SQLite persisted prefs unless localStorage already customized them
        const hasLocalPrefs = Boolean(window.localStorage.getItem('lumina_vocab_prefs_v2'));
        const resolvedPrefs = hasLocalPrefs
          ? vocabPrefsRef.current
          : {
              ...data.prefs,
              sections: { ...data.prefs.sections },
            };
        if (!hasLocalPrefs) {
          setVocabPrefs(resolvedPrefs);
        } else {
          // Ensure SQLite has latest local prefs
          void fetch('/api/vocab/prefs', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(resolvedPrefs),
          }).catch(() => {});
        }

        // One-time seamless migration of pre-existing localStorage studio vocab into SQLite my-favorites
        const migratedKey = 'lumina_sqlite_migrated_v1';
        if (window.localStorage.getItem(migratedKey) !== '1') {
          const legacy = loadStudioVocab();
          if (legacy.length > 0) {
            try {
              const migRes = await fetch('/api/vocab/books/my-favorites/import', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  format: 'json',
                  content: JSON.stringify({ entries: legacy }),
                }),
              });
              if (migRes.ok) {
                const migJson = (await migRes.json()) as {
                  books?: WordbookSummary[];
                  sqlite?: SqlitePackageMeta;
                };
                if (!cancelled && migJson.books) setWordbooks(migJson.books);
                if (!cancelled && migJson.sqlite) setSqliteMeta(migJson.sqlite);
              }
            } catch {
              // ignore migration error; will retry next load
            }
          }
          try {
            window.localStorage.setItem(migratedKey, '1');
          } catch {
            // ignore
          }
        }

        // Sync my-favorites into vocabEntries for SelectionStage highlights & Popover saved status
        if (!cancelled) {
          const favRes = await fetch('/api/vocab/books/my-favorites/words?page=1&pageSize=500');
          if (favRes.ok && !cancelled) {
            const favData = (await favRes.json()) as { entries: BookWordEntry[] };
            setVocabEntries((favData.entries || []).map(bookWordToVocabEntry));
          }
        }
      } catch {
        // ignore if server is restarting
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load entries whenever activeBookId changes (resets pagination cleanly)
  useEffect(() => {
    const resetQuery = {
      page: 1,
      filter: 'all' as const,
      chapter: 'all',
      search: '',
      sortBy: vocabPrefsRef.current.sortBy,
    };
    activeBookQueryRef.current = resetQuery;
    void loadBookWords(vocabPrefs.activeBookId || 'my-favorites', resetQuery);
  }, [loadBookWords, vocabPrefs.activeBookId]);

  // Live backfill: when translation or wordInsights finish loading (or user expands etymology / switches provider),
  // automatically fill any missing fields on an already-saved vocabulary entry.
  useEffect(() => {
    const resolved = resolveEnglishVocabPair(
      sourceText,
      translatedText,
      selectionMetaRef.current.contextSentence,
    );
    if (!resolved) return;
    const key = normalizeVocabKey(resolved.word);
    if (!key) return;
    const insightsMatch =
      wordInsights && normalizeVocabKey(wordInsights.word) === key ? wordInsights : null;
    const nextTrans = resolved.translation || insightsMatch?.quickTranslation?.trim() || '';
    const formattedEtym = formatEtymologyForVocab(insightsMatch?.etymology);
    const nextEtymSummary = formattedEtym.summary || '';
    const nextEtymMnemonic = formattedEtym.mnemonic || insightsMatch?.etymology?.mnemonic?.trim() || '';
    const nextExample =
      resolved.contextSentence || insightsMatch?.exampleSentence?.trim() || '';
    const nextExampleZh =
      (!resolved.contextSentence && insightsMatch?.exampleSentenceZh?.trim()) || '';
    const nextUs = insightsMatch?.phoneticUs?.trim() || '';
    const nextUk = insightsMatch?.phoneticUk?.trim() || '';
    if (!nextTrans && !nextEtymSummary && !nextEtymMnemonic && !nextExample && !nextExampleZh && !nextUs && !nextUk) {
      return;
    }
    setVocabEntries((prev) => {
      const idx = prev.findIndex((e) => e.id === key);
      if (idx === -1) return prev;
      const cur = prev[idx];
      let changed = false;
      const updated: VocabEntry = { ...cur };
      if (nextTrans && (!cur.translation || cur.translation.toLowerCase() === cur.word.toLowerCase())) {
        updated.translation = nextTrans;
        changed = true;
      }
      if (nextUs && !cur.phoneticUs) {
        updated.phoneticUs = nextUs;
        changed = true;
      }
      if (nextUk && !cur.phoneticUk) {
        updated.phoneticUk = nextUk;
        changed = true;
      }
      if (nextEtymSummary && !cur.etymologySummary) {
        updated.etymologySummary = nextEtymSummary;
        changed = true;
      }
      if (nextEtymMnemonic && !cur.etymologyMnemonic) {
        updated.etymologyMnemonic = nextEtymMnemonic;
        changed = true;
      }
      if (nextExample && (!cur.contextSentence || hasCjk(cur.contextSentence))) {
        updated.contextSentence = nextExample;
        changed = true;
      }
      if (nextExampleZh && !cur.contextSentenceZh) {
        updated.contextSentenceZh = nextExampleZh;
        changed = true;
      }
      if (!changed) return prev;
      updated.updatedAt = Date.now();
      const copy = [...prev];
      copy[idx] = updated;
      return copy;
    });
  }, [sourceText, translatedText, wordInsights]);

  useEffect(() => {
    wordTrailRef.current = wordTrail;
  }, [wordTrail]);

  useEffect(() => {
    etymologyExpandedRef.current = etymologyExpanded;
  }, [etymologyExpanded]);

  useEffect(() => {
    return subscribeEtymologyExpandedPref((next) => {
      etymologyExpandedRef.current = next;
      setEtymologyExpanded(next);
    });
  }, []);

  useEffect(() => {
    popoverOpenRef.current = popoverOpen;
  }, [popoverOpen]);

  useEffect(() => {
    speakingRoleRef.current = speakingRole;
  }, [speakingRole]);

  useEffect(() => {
    speakingAccentRef.current = speakingAccent;
  }, [speakingAccent]);

  useEffect(() => {
    speakingHistoryKeyRef.current = speakingHistoryKey;
  }, [speakingHistoryKey]);

  useEffect(() => {
    auditioningLangRef.current = auditioningLang;
  }, [auditioningLang]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem(STUDIO_THEME_KEY, isDark ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [isDark]);

  // Persist Web Studio config cleanly so preferred model/voice survive reload
  useEffect(() => {
    try {
      window.localStorage.setItem(STUDIO_CONFIG_KEY, JSON.stringify(config));
    } catch {
      // ignore
    }
  }, [config]);

  // Idle prefetch lower lazy sections so scrolling feels instantaneous with zero skeleton flash
  useEffect(() => {
    const prefetch = () => {
      void preloadDocumentReader();
      void preloadConfigStudio();
      void preloadExtensionInspector();
    };
    const ric = typeof window !== 'undefined' ? window.requestIdleCallback : undefined;
    const cic = typeof window !== 'undefined' ? window.cancelIdleCallback : undefined;
    if (typeof ric === 'function' && typeof cic === 'function') {
      const id = ric(prefetch, { timeout: 1400 });
      return () => cic(id);
    }
    const timer = globalThis.setTimeout(prefetch, 600);
    return () => globalThis.clearTimeout(timer);
  }, []);

  // Zero-layout-thrash IntersectionObserver scroll-spy for header navigation (auto-binds lazy sections as they mount)
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const ids: Array<'playground' | 'reader' | 'vocab' | 'studio' | 'source'> = [
      'playground',
      'reader',
      'vocab',
      'studio',
      'source',
    ];
    const observed = new Set<HTMLElement>();
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio);
        if (visible[0]?.target?.id) {
          setActiveNav(visible[0].target.id as 'playground' | 'reader' | 'vocab' | 'studio' | 'source');
        }
      },
      { rootMargin: '-25% 0px -55% 0px', threshold: [0.05, 0.25, 0.5] },
    );

    const bindSections = () => {
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && !observed.has(el)) {
          observed.add(el);
          observer.observe(el);
        }
      }
      return observed.size === ids.length;
    };

    const allBound = bindSections();
    let mo: MutationObserver | null = null;
    if (!allBound && typeof MutationObserver !== 'undefined') {
      mo = new MutationObserver(() => {
        if (bindSections() && mo) {
          mo.disconnect();
          mo = null;
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
    }
    return () => {
      observer.disconnect();
      mo?.disconnect();
    };
  }, []);

  // Warm up browser speech synthesis voices once (prevents Chrome cold-start empty voice list)
  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.getVoices();
      } catch {
        // ignore
      }
    }
  }, []);

  // Fetch server capabilities ONCE on mount (fixes redundant network fetches on TTS switches)
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/capabilities', { signal: controller.signal })
      .then((r) => r.json())
      .then((data: ServerCapabilities) => {
        setCapabilities(data);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  // Revoke all cached Blob ObjectURLs cleanly on unmount
  useEffect(() => {
    const cache = clientAudioCache.current;
    return () => {
      for (const entry of cache.values()) {
        try {
          URL.revokeObjectURL(entry.objectUrl);
        } catch {
          // ignore
        }
      }
      cache.clear();
    };
  }, []);

  // Derive default TTS engine label locally from cached capabilities + config
  useEffect(() => {
    if (config.ttsEngine === 'edge-tts') {
      const matchedEdge = EDGE_TTS_VOICES.find((v) => v.id === config.edgeVoice);
      const shortName = matchedEdge ? matchedEdge.label.split('·')[0].trim() : 'Ava';
      setTtsEngineLabel(`微软语音 · ${shortName}`);
      return;
    }
    setTtsEngineLabel(
      config.ttsEngine === 'gemini-tts'
        ? capabilities && !capabilities.geminiTtsReady
          ? '系统自带语音（未配置 Gemini-TTS）'
          : `Gemini-TTS · ${config.geminiTtsModel}`
        : capabilities && !capabilities.googleCloudTts
          ? '系统自带语音（未配置 GCP TTS）'
          : 'Google Cloud TTS',
    );
  }, [capabilities, config.edgeVoice, config.ttsEngine, config.geminiTtsModel]);

  const stopAudio = useCallback(() => {
    ttsSeqRef.current += 1;
    ttsAbortRef.current?.abort();
    ttsAbortRef.current = null;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current = null;
    }
    utterancesRef.current = [];
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    speakingRoleRef.current = null;
    speakingAccentRef.current = null;
    speakingHistoryKeyRef.current = null;
    auditioningLangRef.current = null;
    setSpeakingRole(null);
    setLoadingAudioRole(null);
    setSpeakingAccent(null);
    setLoadingAccent(null);
    setSpeakingHistoryKey(null);
    setAuditioningLang(null);
    if (ttsDoneResolverRef.current) {
      const resolve = ttsDoneResolverRef.current;
      ttsDoneResolverRef.current = null;
      resolve();
    }
  }, []);

  useEffect(() => {
    return () => {
      translateAbortRef.current?.abort();
      insightsAbortRef.current?.abort();
      ttsAbortRef.current?.abort();
      if (downloadToastTimerRef.current !== null) window.clearTimeout(downloadToastTimerRef.current);
      if (prefsSyncTimerRef.current !== null) window.clearTimeout(prefsSyncTimerRef.current);
      stopAudio();
    };
  }, [stopAudio]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && popoverOpenRef.current) {
        setPopoverOpen(false);
        if (speakingRoleRef.current !== null) stopAudio();
      }
    };
    const handleMouseDown = () => {
      if (popoverOpenRef.current && !pinned) {
        setPopoverOpen(false);
        if (speakingRoleRef.current !== null) stopAudio();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handleMouseDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handleMouseDown);
    };
  }, [pinned, stopAudio]);

  const getModelForProvider = useCallback(
    (provider: ProviderId) => {
      if (provider === 'gemini') return config.geminiModel;
      if (provider === 'deepseek') return config.deepseekModel;
      if (provider === 'qwen') return config.qwenModel;
      if (provider === 'bing') return 'bing-web-free';
      if (provider === 'google') return 'google-gtx-free';
      return config.youdaoDomain;
    },
    [config.geminiModel, config.deepseekModel, config.qwenModel, config.youdaoDomain],
  );

  const getEndpointForProvider = useCallback(
    (provider: ProviderId) => {
      if (provider === 'gemini') return config.geminiEndpoint;
      if (provider === 'deepseek') return config.deepseekEndpoint;
      if (provider === 'qwen') return config.qwenEndpoint;
      if (provider === 'bing') return DEFAULT_ENDPOINTS.bing;
      if (provider === 'google') return DEFAULT_ENDPOINTS.google;
      return config.youdaoEndpoint;
    },
    [config.geminiEndpoint, config.deepseekEndpoint, config.qwenEndpoint, config.youdaoEndpoint],
  );

  const fetchWordInsightsForPopover = useCallback(
    async (rawText: string, includeEtymology: boolean, chosenProvider: ProviderId) => {
      insightsAbortRef.current?.abort();
      const seq = ++insightsSeqRef.current;
      const lookupWord = extractLookupEnglishWord(rawText);
      if (!lookupWord) {
        setWordInsights(null);
        setEtymologyLoading(false);
        return;
      }

      const key = lookupWord.toLowerCase();
      const cached = clientInsightsCache.current.get(key);
      if (cached && (!includeEtymology || !cached.etymologyEligible || cached.etymology !== null)) {
        clientInsightsCache.current.delete(key);
        clientInsightsCache.current.set(key, cached);
        setWordInsights(cached);
        setEtymologyLoading(false);
        return;
      }

      if (cached) {
        // Keep phonetics visible immediately while lazily loading etymology on expand
        setWordInsights(cached);
      } else {
        setWordInsights({
          word: lookupWord,
          phoneticUk: '',
          phoneticUs: '',
          etymology: null,
          etymologyEligible: lookupWord.length >= 3 && !/^[A-Z]{2,6}$/.test(lookupWord),
        });
      }

      setEtymologyLoading(includeEtymology);
      const controller = new AbortController();
      insightsAbortRef.current = controller;

      try {
        const res = await fetch('/api/word-insights', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            word: lookupWord,
            includeEtymology,
            provider: chosenProvider,
            model: getModelForProvider(chosenProvider),
            endpoint: getEndpointForProvider(chosenProvider),
          }),
        });
        if (seq !== insightsSeqRef.current || !res.ok) return;
        const data = (await res.json()) as WordInsightsResult;
        if (seq !== insightsSeqRef.current) return;
        if (data.phoneticUs || data.phoneticUk || data.etymology) {
          clientInsightsCache.current.set(key, data);
          if (clientInsightsCache.current.size > MAX_CLIENT_INSIGHTS_CACHE) {
            const oldest = clientInsightsCache.current.keys().next().value;
            if (oldest) clientInsightsCache.current.delete(oldest);
          }
        }
        setWordInsights(data);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
      } finally {
        if (seq === insightsSeqRef.current) {
          setEtymologyLoading(false);
        }
      }
    },
    [getEndpointForProvider, getModelForProvider],
  );

  const runTranslation = useCallback(
    async (text: string, providerOverride?: ProviderId, targetLangOverride?: string) => {
      const chosenProvider = providerOverride || config.provider;
      const desiredTarget = targetLangOverride || config.targetLang;
      const model = getModelForProvider(chosenProvider);
      const endpoint = getEndpointForProvider(chosenProvider);

      // Abort any previous in-flight translation to eliminate race conditions
      translateAbortRef.current?.abort();
      const seq = ++translateSeqRef.current;

      setSourceText(text);
      setActivePopoverProvider(chosenProvider);
      setTranslateError(null);
      setMissingEnvProvider(null);
      setFallbackNotice(null);
      stopAudio();

      // Parallel single-word dual phonetics (+ etymology ONLY if user remembered expanded state; 0 AI tokens when folded)
      const sourceLookupWord = extractLookupEnglishWord(text);
      void fetchWordInsightsForPopover(text, etymologyExpandedRef.current, chosenProvider);

      // O(1) true-LRU cache lookup for instant 0ms repeat translations & provider toggling
      const cacheKey = `${chosenProvider}|${model}|${endpoint}|${config.deepseekThinking}|${config.qwenThinking}|${desiredTarget}|${config.style}|${text}`;
      const cached = clientTranslateCache.current.get(cacheKey);
      if (cached) {
        clientTranslateCache.current.delete(cacheKey);
        clientTranslateCache.current.set(cacheKey, cached);
        setTranslatedText(cached.translatedText);
        setSourceLang(cached.sourceLang);
        setTargetLang(cached.targetLang);
        setElapsedMs(0);
        setTranslating(false);
        if (!sourceLookupWord && cached.targetLang.startsWith('en')) {
          const translatedWord = extractTranslatedEnglishWord(cached.translatedText);
          if (translatedWord) {
            void fetchWordInsightsForPopover(translatedWord, etymologyExpandedRef.current, chosenProvider);
          }
        }
        return;
      }

      const controller = new AbortController();
      translateAbortRef.current = controller;
      setTranslatedText('');
      setElapsedMs(null);
      setTranslating(true);

      try {
        const res = await fetch('/api/translate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            text,
            provider: chosenProvider,
            model,
            endpoint,
            deepseekThinking: config.deepseekThinking,
            qwenThinking: config.qwenThinking,
            targetLang: desiredTarget,
            style: config.style,
          }),
        });
        const data = await res.json();
        if (seq !== translateSeqRef.current) return;

        if (!res.ok) {
          setTranslateError(data.error || '翻译服务暂时不可用');
          if (data.missingEnv) {
            setMissingEnvProvider(chosenProvider);
          }
          return;
        }

        const resolvedSourceLang = data.sourceLang || 'en-US';
        const resolvedTargetLang = data.targetLang || desiredTarget;
        const resolvedModel = data.model || model;
        const resolvedProvider = (data.provider || chosenProvider) as ProviderId;
        const notice = typeof data.fallbackNotice === 'string' ? data.fallbackNotice : null;

        // Do not poison the source provider cache key if it silently fell back to Bing
        if (!data.fallbackFrom) {
          clientTranslateCache.current.set(cacheKey, {
            translatedText: data.translatedText,
            sourceLang: resolvedSourceLang,
            targetLang: resolvedTargetLang,
            model: resolvedModel,
          });
          if (clientTranslateCache.current.size > MAX_CLIENT_TRANSLATE_CACHE) {
            const oldest = clientTranslateCache.current.keys().next().value;
            if (oldest) clientTranslateCache.current.delete(oldest);
          }
        }

        setTranslatedText(data.translatedText);
        setSourceLang(resolvedSourceLang);
        setTargetLang(resolvedTargetLang);
        setElapsedMs(typeof data.elapsedMs === 'number' ? data.elapsedMs : null);
        setFallbackNotice(notice);
        if (!sourceLookupWord && resolvedTargetLang.startsWith('en')) {
          const translatedWord = extractTranslatedEnglishWord(data.translatedText);
          if (translatedWord) {
            void fetchWordInsightsForPopover(translatedWord, etymologyExpandedRef.current, resolvedProvider);
          }
        }
        setHistory((prev) => [
          {
            sourceText: text,
            translatedText: data.translatedText,
            sourceLang: resolvedSourceLang,
            targetLang: resolvedTargetLang,
            provider: resolvedProvider,
            model: resolvedModel,
            elapsedMs: data.elapsedMs || 0,
            timestamp: Date.now(),
            fallbackFrom: data.fallbackFrom,
            fallbackNotice: notice || undefined,
          },
          ...prev.filter((item) => item.sourceText !== text).slice(0, 7),
        ]);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (seq !== translateSeqRef.current) return;
        setTranslateError('网络请求异常，请稍后重试。');
      } finally {
        if (seq === translateSeqRef.current) {
          setTranslating(false);
        }
      }
    },
    [
      config.provider,
      config.targetLang,
      config.style,
      config.deepseekThinking,
      config.qwenThinking,
      fetchWordInsightsForPopover,
      getEndpointForProvider,
      getModelForProvider,
      stopAudio,
    ],
  );

  const showDownloadToast = useCallback((kind: 'ok' | 'error', message: string) => {
    setDownloadToast({ kind, message });
    if (downloadToastTimerRef.current !== null) window.clearTimeout(downloadToastTimerRef.current);
    downloadToastTimerRef.current = window.setTimeout(() => {
      downloadToastTimerRef.current = null;
      setDownloadToast(null);
    }, 4500);
  }, []);

  const recordReadingLookupHit = useCallback(
    (rawWord: string) => {
      const clean = rawWord.trim();
      if (!clean || !isVocabEligible(clean)) return;
      void fetch('/api/vocab/lookup-hit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word: clean }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then(
          (
            data: {
              canonicalWord?: string;
              demotedFromMastered?: boolean;
              inBooks?: Array<{ id: string; name: string; status: VocabStatus; lookupCount: number }>;
              books?: WordbookSummary[];
            } | null,
          ) => {
            if (!data) return;
            if (data.books) setWordbooks(data.books);
            if (data.canonicalWord) {
              const canonLower = data.canonicalWord.toLowerCase();
              clientInsightsCache.current.delete(canonLower);
              clientInsightsCache.current.delete(clean.toLowerCase());
              if (data.demotedFromMastered) {
                setVocabDemotedWord(canonLower);
                showDownloadToast(
                  'ok',
                  `「${data.canonicalWord}」阅读时再次查询，已自动退回「待复习」队列`,
                );
              }
              if (data.inBooks && data.inBooks.length > 0) {
                setWordInsights((prev) =>
                  prev && prev.dictInfo && prev.dictInfo.canonicalWord.toLowerCase() === canonLower
                    ? {
                        ...prev,
                        dictInfo: {
                          ...prev.dictInfo,
                          inBooks: data.inBooks!,
                          demotedFromMastered: data.demotedFromMastered || prev.dictInfo.demotedFromMastered,
                        },
                      }
                    : prev,
                );
                const activeId = vocabPrefsRef.current.activeBookId || 'my-favorites';
                if (data.inBooks.some((b) => b.id === activeId)) {
                  void loadBookWords(activeId);
                }
              }
            }
          },
        )
        .catch(() => {});
    },
    [loadBookWords, showDownloadToast],
  );

  const handleTriggerTranslate = useCallback(
    (text: string, anchor: PopoverAnchor, meta?: { contextSentence?: string; sourceTitle?: string }) => {
      selectionMetaRef.current = meta || {};
      wordTrailRef.current = [];
      setWordTrail([]);
      setVocabDemotedWord(null);
      setPopoverAnchor(anchor);
      setPopoverOpen(true);
      const key = normalizeVocabKey(text);
      if (key && isVocabEligible(text)) {
        const recentCount = recordStudioLookupHistory(text);
        setCurrentHotLookupCount(recentCount);
        recordReadingLookupHit(text);
        setVocabEntries((prev) => {
          const idx = prev.findIndex((e) => e.id === key);
          if (idx === -1) return prev;
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            lookupCount: (next[idx].lookupCount || 1) + 1,
            contextSentence:
              next[idx].contextSentence && !hasCjk(next[idx].contextSentence)
                ? next[idx].contextSentence
                : meta?.contextSentence && !hasCjk(meta.contextSentence)
                  ? meta.contextSentence
                  : undefined,
            updatedAt: Date.now(),
          };
          return next;
        });
      } else {
        setCurrentHotLookupCount(0);
      }
      runTranslation(text);
    },
    [recordReadingLookupHit, runTranslation],
  );

  const handleReopenHistoryItem = useCallback(
    (item: TranslationResult, anchor: PopoverAnchor) => {
      selectionMetaRef.current = {};
      wordTrailRef.current = [];
      setWordTrail([]);
      setPopoverAnchor(anchor);
      setPopoverOpen(true);
      setCurrentHotLookupCount(
        isVocabEligible(item.sourceText) ? getStudioRecentLookupCount(item.sourceText) : 0,
      );
      runTranslation(item.sourceText, item.provider, item.targetLang);
    },
    [runTranslation],
  );

  const playTtsAudio = useCallback(
    async (
      text: string,
      lang: string,
      opts: {
        role?: 'source' | 'target';
        accentRole?: 'en-US' | 'en-GB';
        historyKey?: string;
        auditionLang?: 'en-us' | 'en-gb' | 'zh' | 'mix';
        awaitEnd?: boolean;
      },
    ) => {
      if (!text.trim()) return;

      if (opts.role && speakingRoleRef.current === opts.role) {
        stopAudio();
        return;
      }
      if (opts.accentRole && speakingAccentRef.current === opts.accentRole) {
        stopAudio();
        return;
      }
      const isStudyReplayKey = Boolean(opts.historyKey?.startsWith('study-'));
      if (opts.historyKey && !isStudyReplayKey && speakingHistoryKeyRef.current === opts.historyKey) {
        stopAudio();
        return;
      }
      if (opts.auditionLang && auditioningLangRef.current === opts.auditionLang) {
        stopAudio();
        return;
      }

      stopAudio();
      const seq = ttsSeqRef.current;
      const controller = new AbortController();
      ttsAbortRef.current = controller;

      const isExplicitAccent =
        Boolean(opts.accentRole) ||
        opts.auditionLang === 'en-us' ||
        opts.auditionLang === 'en-gb' ||
        Boolean(opts.historyKey?.startsWith('explain-accent-')) ||
        Boolean(opts.historyKey?.startsWith('vocab-word-')) ||
        Boolean(opts.historyKey?.startsWith('vocab-uk-')) ||
        Boolean(opts.historyKey?.startsWith('study-us-')) ||
        Boolean(opts.historyKey?.startsWith('study-uk-')) ||
        lang === 'en-GB';
      const resolvedAccent: 'en-US' | 'en-GB' =
        isExplicitAccent && (lang === 'en-GB' || lang === 'en-US')
          ? (lang as 'en-US' | 'en-GB')
          : config.englishAccent;
      const requestLang = isExplicitAccent ? resolvedAccent : lang.startsWith('zh') ? 'zh-CN' : '';
      const cacheKey =
        config.ttsEngine === 'edge-tts'
          ? `edge-tts|${config.edgeVoice}|${requestLang}|${config.englishAccent}|${config.speakingRate}|${text}`
          : `${config.ttsEngine}|${config.ttsEngine === 'gemini-tts' ? config.geminiTtsModel : 'chirp3'}|${config.voicePersona}|${resolvedAccent}|${config.speakingRate}|${config.ttsStylePrompt.trim()}|${text}`;

      if (opts.role) setLoadingAudioRole(opts.role);
      if (opts.accentRole) setLoadingAccent(opts.accentRole);
      if (opts.historyKey) {
        speakingHistoryKeyRef.current = opts.historyKey;
        setSpeakingHistoryKey(opts.historyKey);
      }
      if (opts.auditionLang) {
        auditioningLangRef.current = opts.auditionLang;
        setAuditioningLang(opts.auditionLang);
      }

      const speakWithBrowserFallback = (label: string) => {
        if (seq !== ttsSeqRef.current) return;
        if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
          stopAudio();
          return;
        }
        window.speechSynthesis.cancel();
        const voices = window.speechSynthesis.getVoices();
        const pickBrowserVoice = (targetLocale: string) => {
          const lowerLocale = targetLocale.toLowerCase();
          const prefix = lowerLocale.startsWith('zh') ? 'zh' : 'en';
          const qualityRe = /natural|enhanced|google|samantha|daniel|serena|kate|alex|ting-ting|tingting|mei-jia|xiaoxiao|yunxi/i;
          if (lowerLocale === 'en-gb' || lowerLocale === 'en-us') {
            const exactQuality = voices.find((v) => v.lang.toLowerCase() === lowerLocale && qualityRe.test(v.name));
            if (exactQuality) return exactQuality;
            const exact = voices.find((v) => v.lang.toLowerCase() === lowerLocale);
            if (exact) return exact;
          }
          return (
            voices.find((v) => v.lang.toLowerCase().startsWith(prefix) && qualityRe.test(v.name)) ||
            voices.find((v) => v.lang.toLowerCase().startsWith(prefix))
          );
        };

        const segments = isExplicitAccent
          ? [{ lang: resolvedAccent, text, pauseAfterMs: 0 }]
          : segmentMixedBilingualText(text, {
              zhVoiceIsChirp3: false,
              bilingualMix: true,
            }).map((seg) => ({
              ...seg,
              lang: seg.lang === 'zh-CN' ? 'zh-CN' : resolvedAccent,
            }));
        const queue =
          segments.length > 0
            ? segments
            : [{ lang: lang.startsWith('zh') ? 'zh-CN' : resolvedAccent, text, pauseAfterMs: 0 }];

        setTtsEngineLabel(
          isExplicitAccent
            ? `${label} (${resolvedAccent === 'en-GB' ? '英音' : '美音'})`
            : queue.length > 1
              ? `${label}·中/${resolvedAccent === 'en-GB' ? '英' : '美'}`
              : label,
        );
        if (opts.role) {
          setLoadingAudioRole(null);
          speakingRoleRef.current = opts.role;
          setSpeakingRole(opts.role);
        }
        if (opts.accentRole) {
          setLoadingAccent(null);
          speakingAccentRef.current = opts.accentRole;
          setSpeakingAccent(opts.accentRole);
        }

        const playbackDone = opts.awaitEnd
          ? new Promise<void>((resolve) => {
              ttsDoneResolverRef.current = resolve;
            })
          : null;

        const retained: SpeechSynthesisUtterance[] = [];
        queue.forEach((seg, idx) => {
          const utterance = new SpeechSynthesisUtterance(seg.text);
          utterance.lang = seg.lang;
          utterance.rate = Math.min(1.5, Math.max(0.7, config.speakingRate));
          const preferredVoice = pickBrowserVoice(seg.lang);
          if (preferredVoice) utterance.voice = preferredVoice;
          if (idx === queue.length - 1) {
            utterance.onend = () => {
              if (seq === ttsSeqRef.current) stopAudio();
            };
          }
          utterance.onerror = () => {
            if (seq === ttsSeqRef.current) stopAudio();
          };
          retained.push(utterance);
          window.speechSynthesis.speak(utterance);
        });
        utterancesRef.current = retained;
        return playbackDone;
      };

      try {
        // Bounded true-LRU lookup (promote accessed key to most-recently-used)
        const cache = clientAudioCache.current;
        let entry = cache.get(cacheKey);
        if (entry) {
          cache.delete(cacheKey);
          cache.set(cacheKey, entry);
        } else {
          const res = await fetch('/api/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              text,
              lang: requestLang,
              englishAccent: config.englishAccent,
              ttsEngine: config.ttsEngine,
              edgeVoice: config.edgeVoice,
              geminiTtsModel: config.geminiTtsModel,
              ttsStylePrompt: config.ttsStylePrompt,
              voicePersona: config.voicePersona,
              speakingRate: config.speakingRate,
            }),
          });
          if (seq !== ttsSeqRef.current) return;
          const data = await res.json();
          if (seq !== ttsSeqRef.current) return;
          if (!res.ok || !data.audioContent) {
            if (res.status === 429 || data.fallbackToBrowserSpeech) {
              const fbDone = speakWithBrowserFallback(
                data.quotaExceeded ? '系统语音（预览免费额度已满）' : '系统语音',
              );
              if (fbDone) await fbDone;
              return;
            }
            throw new Error(data.error || '语音合成失败');
          }
          const accentTag = resolvedAccent === 'en-GB' ? ' (英音)' : ' (美音)';
          const safeMime = data.mimeType === 'audio/mp3' ? 'audio/mpeg' : data.mimeType || 'audio/mpeg';
          const audioBlob = new Blob([decodeBase64ToBytes(data.audioContent)], { type: safeMime });
          const objectUrl = URL.createObjectURL(audioBlob);
          const edgeShortVoice =
            typeof data.model === 'string' && data.model
              ? data.model.replace(/^(en-US|zh-CN|en-GB)-|MultilingualNeural$|Neural$/g, '')
              : 'Ava';
          entry = {
            objectUrl,
            engine:
              data.engine === 'edge-tts'
                ? `微软语音 · ${edgeShortVoice}${isExplicitAccent ? accentTag : ''}`
                : data.engine === 'google-cloud-tts'
                  ? data.bilingualStitched
                    ? `Google Cloud TTS · ${config.voicePersona} (中/${resolvedAccent === 'en-GB' ? '英' : '美'})`
                    : `Google Cloud TTS · ${config.voicePersona}${isExplicitAccent ? accentTag : ''}`
                  : data.engine === 'gemini-tts'
                    ? `Gemini-TTS (${data.model || config.geminiTtsModel}) · ${config.voicePersona}${isExplicitAccent ? accentTag : ''}`
                    : 'Gemini-TTS',
          };
          cache.set(cacheKey, entry);
          if (cache.size > MAX_CLIENT_AUDIO_CACHE) {
            const oldestKey = cache.keys().next().value;
            if (oldestKey) {
              const evicted = cache.get(oldestKey);
              cache.delete(oldestKey);
              if (evicted) {
                try {
                  URL.revokeObjectURL(evicted.objectUrl);
                } catch {
                  // ignore
                }
              }
            }
          }
        }

        if (seq !== ttsSeqRef.current) return;
        setTtsEngineLabel(entry.engine);
        const audio = new Audio(entry.objectUrl);
        audioRef.current = audio;

        if (opts.role) {
          setLoadingAudioRole(null);
          speakingRoleRef.current = opts.role;
          setSpeakingRole(opts.role);
        }
        if (opts.accentRole) {
          setLoadingAccent(null);
          speakingAccentRef.current = opts.accentRole;
          setSpeakingAccent(opts.accentRole);
        }

        const playbackDone = opts.awaitEnd
          ? new Promise<void>((resolve) => {
              ttsDoneResolverRef.current = resolve;
            })
          : null;

        audio.onended = () => {
          if (seq === ttsSeqRef.current) stopAudio();
        };
        audio.onerror = () => {
          if (seq !== ttsSeqRef.current) return;
          void speakWithBrowserFallback('系统语音');
        };
        await audio.play();
        if (playbackDone) await playbackDone;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (seq !== ttsSeqRef.current) return;
        const fbDone = speakWithBrowserFallback('系统语音');
        if (fbDone) await fbDone;
      }
    },
    [
      config.edgeVoice,
      config.englishAccent,
      config.geminiTtsModel,
      config.speakingRate,
      config.ttsEngine,
      config.ttsStylePrompt,
      config.voicePersona,
      stopAudio,
    ],
  );

  const handleDownloadExtension = useCallback(async () => {
    setDownloading(true);
    const payload = JSON.stringify({
      provider: config.provider,
      geminiModel: config.geminiModel,
      deepseekModel: config.deepseekModel,
      deepseekThinking: config.deepseekThinking,
      qwenModel: config.qwenModel,
      qwenThinking: config.qwenThinking,
      youdaoDomain: config.youdaoDomain,
      geminiEndpoint: config.geminiEndpoint,
      deepseekEndpoint: config.deepseekEndpoint,
      qwenEndpoint: config.qwenEndpoint,
      youdaoEndpoint: config.youdaoEndpoint,
      targetLang: config.targetLang,
      style: config.style,
      triggerMode: config.triggerMode,
      theme: isDark ? 'dark' : config.theme,
      popoverFontSize: config.popoverFontSize,
      ttsEngine: config.ttsEngine,
      edgeVoice: config.edgeVoice,
      geminiTtsModel: config.geminiTtsModel,
      geminiTtsEndpoint: config.geminiTtsEndpoint,
      ttsStylePrompt: config.ttsStylePrompt,
      voicePersona: config.voicePersona,
      englishAccent: config.englishAccent,
      speakingRate: config.speakingRate,
    });

    try {
      let verifiedBytes: Uint8Array<ArrayBuffer> | null = null;
      let extVersion = '1.7.13';
      let verifiedCrc32 = '';
      let bundledBooks = 0;
      let bundledWords = 0;

      // Primary path: direct binary download with client-side PK magic + EOCD + CRC-32 validation
      try {
        const res = await fetch('/api/extension/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        if (res.ok) {
          extVersion = res.headers.get('X-Lumina-Version') || extVersion;
          bundledBooks = Number(res.headers.get('X-Lumina-Vocab-Books')) || 0;
          bundledWords = Number(res.headers.get('X-Lumina-Vocab-Words')) || 0;
          const expectedSize = Number(res.headers.get('X-Lumina-Zip-Size')) || null;
          const expectedCrc = res.headers.get('X-Lumina-Zip-Crc32');
          const bytes = new Uint8Array(await res.arrayBuffer());
          const check = verifyZipBytes(bytes, expectedSize, expectedCrc);
          if (check.ok) {
            verifiedBytes = bytes;
            verifiedCrc32 = check.crc32;
          }
        }
      } catch {
        // Fall through to proxy-immune Base64 JSON transport
      }

      // Automatic fallback: proxy-immune JSON Base64 transport if binary stream was altered
      if (!verifiedBytes) {
        const b64Res = await fetch('/api/extension/download?encoding=base64', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        if (!b64Res.ok) {
          showDownloadToast('error', '扩展包打包失败，请稍后重试。');
          return;
        }
        const json = (await b64Res.json()) as {
          version?: string;
          byteLength?: number;
          crc32?: string;
          base64?: string;
          vocabStats?: { bookCount?: number; dictWordCount?: number };
        };
        if (!json.base64) {
          showDownloadToast('error', '未收到有效的扩展包数据，请重试。');
          return;
        }
        extVersion = json.version || extVersion;
        bundledBooks = json.vocabStats?.bookCount || bundledBooks;
        bundledWords = json.vocabStats?.dictWordCount || bundledWords;
        const decoded = decodeBase64ToBytes(json.base64);
        const check = verifyZipBytes(decoded, json.byteLength || null, json.crc32 || null);
        if (!check.ok) {
          showDownloadToast('error', `扩展包完整性校验未通过：${check.reason}`);
          return;
        }
        verifiedBytes = decoded;
        verifiedCrc32 = check.crc32;
      }

      const blob = new Blob([verifiedBytes], { type: 'application/zip' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Lumina-Translate-Extension-v${extVersion}.zip`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
      }, 30_000);

      const sizeLabel =
        verifiedBytes.byteLength >= 1024 * 1024
          ? `${(verifiedBytes.byteLength / (1024 * 1024)).toFixed(2)} MB`
          : `${(verifiedBytes.byteLength / 1024).toFixed(0)} KB`;
      const vocabPart =
        bundledBooks > 0 && bundledWords > 0
          ? `含 ${bundledBooks} 本离线词书 · ${bundledWords.toLocaleString()} 词 ECDICT 词典 · `
          : '';
      showDownloadToast('ok', `已通过校验（${vocabPart}${sizeLabel} · ${verifiedCrc32.toUpperCase()}），解压即可加载`);
    } catch {
      showDownloadToast('error', '下载过程中网络中断，请点击重试。');
    } finally {
      setDownloading(false);
    }
  }, [config, isDark, showDownloadToast]);

  const handleConfigChange = useCallback((patch: Partial<ExtensionConfig>) => {
    setConfig((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleToggleDark = useCallback(() => {
    setIsDark((d) => !d);
  }, []);

  const handleToggleDirection = useCallback(() => {
    const nextTarget = config.targetLang.startsWith('zh') ? 'en-US' : 'zh-CN';
    setConfig((prev) => ({ ...prev, targetLang: nextTarget }));
    if (popoverOpen && sourceText) {
      runTranslation(translatedText || sourceText, activePopoverProvider, nextTarget);
    }
  }, [activePopoverProvider, config.targetLang, popoverOpen, runTranslation, sourceText, translatedText]);

  const handleSpeakHistory = useCallback(
    (text: string, lang: string, historyKey?: string) => {
      playTtsAudio(text, lang, { historyKey });
    },
    [playTtsAudio],
  );

  const handleSpeakVocab = useCallback(
    (text: string, lang: string, key?: string) =>
      playTtsAudio(text, lang, { historyKey: key, awaitEnd: Boolean(key?.startsWith('vocab-loop-')) }),
    [playTtsAudio],
  );

  const enrichSingleStudioVocab = useCallback(
    async (entry: VocabEntry) => {
      if (!entry?.id || !isVocabEntryIncomplete(entry)) return false;
      if (vocabEnrichInFlightRef.current.has(entry.id)) return false;
      vocabEnrichInFlightRef.current.add(entry.id);
      try {
        const res = await fetch('/api/vocab-enrich', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            word: entry.word,
            existingTranslation:
              entry.translation && entry.translation.toLowerCase() !== entry.word.toLowerCase()
                ? entry.translation
                : '',
            existingContext: entry.contextSentence || '',
            existingContextZh: entry.contextSentenceZh || '',
            targetLang: config.targetLang || 'zh-CN',
            provider: config.provider,
            model: getModelForProvider(config.provider),
            endpoint: getEndpointForProvider(config.provider),
          }),
        });
        if (!res.ok) return false;
        const data = (await res.json()) as {
          word?: string;
          translation?: string;
          phoneticUs?: string;
          phoneticUk?: string;
          etymologySummary?: string;
          etymologyMnemonic?: string;
          contextSentence?: string;
          contextSentenceZh?: string;
        };
        let patched = false;
        setVocabEntries((prev) =>
          prev.map((item) => {
            if (item.id !== entry.id) return item;
            const next: VocabEntry = { ...item };
            if (
              data.translation &&
              (!item.translation || item.translation.toLowerCase() === item.word.toLowerCase())
            ) {
              next.translation = data.translation;
              patched = true;
            }
            if (data.phoneticUs && !item.phoneticUs) {
              next.phoneticUs = data.phoneticUs;
              patched = true;
            }
            if (data.phoneticUk && !item.phoneticUk) {
              next.phoneticUk = data.phoneticUk;
              patched = true;
            }
            if (data.etymologySummary && !item.etymologySummary) {
              next.etymologySummary = data.etymologySummary;
              patched = true;
            }
            if (data.etymologyMnemonic && !item.etymologyMnemonic) {
              next.etymologyMnemonic = data.etymologyMnemonic;
              patched = true;
            }
            if (data.contextSentence && (!item.contextSentence || hasCjk(item.contextSentence))) {
              next.contextSentence = data.contextSentence;
              patched = true;
            }
            if (data.contextSentenceZh && !item.contextSentenceZh) {
              next.contextSentenceZh = data.contextSentenceZh;
              patched = true;
            }
            if (!patched) return item;
            next.updatedAt = Date.now();
            return next;
          }),
        );
        return patched;
      } catch {
        return false;
      } finally {
        vocabEnrichInFlightRef.current.delete(entry.id);
      }
    },
    [config.provider, config.targetLang, getEndpointForProvider, getModelForProvider],
  );

  // Silent one-time repair for any pre-existing incomplete entries in localStorage
  const autoEnrichRanRef = useRef(false);
  useEffect(() => {
    if (autoEnrichRanRef.current) return;
    autoEnrichRanRef.current = true;
    const incomplete = vocabEntriesRef.current.filter((e) => isVocabEntryIncomplete(e)).slice(0, 10);
    if (incomplete.length === 0) return;
    void (async () => {
      for (const item of incomplete) {
        await enrichSingleStudioVocab(item);
      }
    })();
  }, [enrichSingleStudioVocab]);

  const currentVocabEntry = useMemo(() => {
    const resolved = resolveEnglishVocabPair(sourceText, translatedText);
    const rawKey = resolved ? normalizeVocabKey(resolved.word) : '';
    const canonKey = wordInsights?.dictInfo?.canonicalWord
      ? normalizeVocabKey(wordInsights.dictInfo.canonicalWord)
      : '';
    if (!rawKey && !canonKey) return null;
    return vocabEntries.find((e) => e.id === canonKey || e.id === rawKey) || null;
  }, [sourceText, translatedText, vocabEntries, wordInsights?.dictInfo?.canonicalWord]);

  const vocabSavedIds = useMemo(() => new Set(vocabEntries.map((e) => e.id)), [vocabEntries]);

  const handleToggleCurrentVocabInBook = useCallback(
    (targetBookId: string) => {
      const resolved = resolveEnglishVocabPair(
        sourceText,
        translatedText,
        selectionMetaRef.current.contextSentence,
      );
      if (!resolved) return;
      const rawKey = normalizeVocabKey(resolved.word);
      const insightsMatch =
        wordInsights &&
        (normalizeVocabKey(wordInsights.word) === rawKey ||
          normalizeVocabKey(wordInsights.dictInfo?.inflectedFrom || '') === rawKey ||
          normalizeVocabKey(wordInsights.dictInfo?.canonicalWord || '') === rawKey)
          ? wordInsights
          : null;
      const canonicalWord = insightsMatch?.dictInfo?.canonicalWord || resolved.word;
      const key = normalizeVocabKey(canonicalWord);
      const bookId = targetBookId || 'my-favorites';

      const currentMemberIds = insightsMatch?.dictInfo?.inBooks?.map((b) => b.id) || [];
      const isCurrentlyInTarget =
        currentMemberIds.includes(bookId) ||
        (bookId === 'my-favorites' && vocabEntriesRef.current.some((e) => e.id === key || e.id === rawKey));

      // Evict stale client insights cache so live book membership stays accurate
      clientInsightsCache.current.delete(key);
      clientInsightsCache.current.delete(rawKey);

      if (isCurrentlyInTarget) {
        if (bookId === 'my-favorites') {
          setVocabEntries((prev) => prev.filter((e) => e.id !== key && e.id !== rawKey));
        }
        setWordInsights((prev) =>
          prev && prev.dictInfo && normalizeVocabKey(prev.dictInfo.canonicalWord) === key
            ? {
                ...prev,
                dictInfo: {
                  ...prev.dictInfo,
                  inBooks: prev.dictInfo.inBooks.filter((b) => b.id !== bookId),
                },
              }
            : prev,
        );
        void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(canonicalWord)}`, {
          method: 'DELETE',
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data?.books) setWordbooks(data.books);
            if (data?.sqlite) setSqliteMeta(data.sqlite);
            if (vocabPrefsRef.current.activeBookId === bookId) {
              setActiveBookEntries((prev) => prev.filter((e) => e.word.toLowerCase() !== key));
            }
          })
          .catch(() => {});
        return;
      }

      const now = Date.now();
      const srcTitle = selectionMetaRef.current.sourceTitle || 'Lumina 划词工作台';
      const formattedEtym = formatEtymologyForVocab(insightsMatch?.etymology);
      const ctxEn = resolved.contextSentence || insightsMatch?.exampleSentence || undefined;
      const ctxZh =
        !resolved.contextSentence && insightsMatch?.exampleSentenceZh
          ? insightsMatch.exampleSentenceZh
          : undefined;
      const entry: VocabEntry = {
        id: key,
        word: canonicalWord,
        translation: resolved.translation || insightsMatch?.quickTranslation?.trim() || '',
        phoneticUs: insightsMatch?.phoneticUs || undefined,
        phoneticUk: insightsMatch?.phoneticUk || undefined,
        contextSentence: ctxEn,
        contextSentenceZh: ctxZh,
        sourceTitle: srcTitle,
        sourceDomain: deriveSourceDomain(undefined, srcTitle),
        etymologySummary: formattedEtym.summary || undefined,
        etymologyMnemonic: formattedEtym.mnemonic || insightsMatch?.etymology?.mnemonic?.trim() || undefined,
        status: 'new',
        lookupCount: Math.max(1, getStudioRecentLookupCount(canonicalWord)),
        reviewCount: 0,
        nextReviewAt: now,
        createdAt: now,
        updatedAt: now,
      };
      if (bookId === 'my-favorites') {
        setVocabEntries((prev) => [entry, ...prev.filter((e) => e.id !== key)]);
      }
      const bookMeta = wordbooks.find((b) => b.id === bookId);
      setWordInsights((prev) =>
        prev && prev.dictInfo && normalizeVocabKey(prev.dictInfo.canonicalWord) === key
          ? {
              ...prev,
              dictInfo: {
                ...prev.dictInfo,
                inBooks: prev.dictInfo.inBooks.some((b) => b.id === bookId)
                  ? prev.dictInfo.inBooks
                  : [
                      ...prev.dictInfo.inBooks,
                      {
                        id: bookId,
                        name: bookMeta?.name || '我的生词本',
                        status: 'new',
                        lookupCount: entry.lookupCount,
                      },
                    ],
              },
            }
          : prev,
      );
      void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: entry.word,
          translation: entry.translation,
          phoneticUs: entry.phoneticUs,
          phoneticUk: entry.phoneticUk,
          etymologySummary: entry.etymologySummary,
          etymologyMnemonic: entry.etymologyMnemonic,
          sourceTitle: entry.sourceTitle,
          sourceDomain: entry.sourceDomain,
          customContextEn: entry.contextSentence,
          customContextZh: entry.contextSentenceZh,
          lookupCount: entry.lookupCount,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.books) setWordbooks(data.books);
          if (data?.sqlite) setSqliteMeta(data.sqlite);
          if (data?.entry && vocabPrefsRef.current.activeBookId === bookId) {
            setActiveBookEntries((prev) => [
              data.entry as BookWordEntry,
              ...prev.filter((e) => e.word.toLowerCase() !== key),
            ]);
          }
          if (bookId !== 'my-favorites' && bookMeta?.name) {
            showDownloadToast('ok', `已将「${canonicalWord}」收入「${bookMeta.name}」`);
          }
        })
        .catch(() => {});
      if (isVocabEntryIncomplete(entry)) {
        void enrichSingleStudioVocab(entry);
      }
    },
    [enrichSingleStudioVocab, showDownloadToast, sourceText, translatedText, wordInsights, wordbooks],
  );

  const handleToggleCurrentVocab = useCallback(() => {
    handleToggleCurrentVocabInBook('my-favorites');
  }, [handleToggleCurrentVocabInBook]);

  const handleToggleVocabFromReader = useCallback(
    (payload: ReaderVocabSavePayload, targetBookId = 'my-favorites', isCurrentlyInBook?: boolean) => {
      const resolved = resolveEnglishVocabPair(payload.word, payload.translation, payload.contextSentence);
      if (!resolved) return;
      const cleanWord = resolved.word;
      const key = normalizeVocabKey(cleanWord);
      const bookId = targetBookId || 'my-favorites';
      const bookMeta = wordbooks.find((b) => b.id === bookId);
      const shouldRemove =
        typeof isCurrentlyInBook === 'boolean'
          ? isCurrentlyInBook
          : bookId === 'my-favorites' && vocabEntriesRef.current.some((e) => e.id === key);

      clientInsightsCache.current.delete(key);

      if (shouldRemove) {
        if (bookId === 'my-favorites') {
          setVocabEntries((prev) => prev.filter((e) => e.id !== key));
        }
        void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(cleanWord)}`, {
          method: 'DELETE',
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data?.books) setWordbooks(data.books);
            if (data?.sqlite) setSqliteMeta(data.sqlite);
            if (vocabPrefsRef.current.activeBookId === bookId) {
              setActiveBookEntries((prev) => prev.filter((e) => e.word.toLowerCase() !== key));
            }
            if (bookMeta?.name) {
              showDownloadToast('ok', `已从「${bookMeta.name}」移除「${cleanWord}」`);
            }
          })
          .catch(() => {});
        return;
      }

      const now = Date.now();
      const srcTitle = payload.sourceTitle?.trim() || 'Lumina 双语文档阅读器';
      const entry: VocabEntry = {
        id: key,
        word: cleanWord,
        translation: resolved.translation || '',
        phoneticUs: payload.phoneticUs || undefined,
        phoneticUk: payload.phoneticUk || undefined,
        contextSentence: resolved.contextSentence || undefined,
        contextSentenceZh: payload.contextSentenceZh?.trim() || undefined,
        sourceTitle: srcTitle,
        sourceDomain: deriveSourceDomain(undefined, srcTitle),
        etymologySummary: payload.etymologySummary?.trim() || undefined,
        etymologyMnemonic: payload.etymologyMnemonic?.trim() || undefined,
        tags: ['文档阅读'],
        status: 'new',
        lookupCount: Math.max(1, getStudioRecentLookupCount(cleanWord)),
        reviewCount: 0,
        nextReviewAt: now,
        createdAt: now,
        updatedAt: now,
      };
      if (bookId === 'my-favorites') {
        setVocabEntries((prev) => [entry, ...prev.filter((e) => e.id !== key)]);
      }
      void fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: entry.word,
          translation: entry.translation,
          phoneticUs: entry.phoneticUs,
          phoneticUk: entry.phoneticUk,
          etymologySummary: entry.etymologySummary,
          etymologyMnemonic: entry.etymologyMnemonic,
          tags: entry.tags,
          sourceTitle: entry.sourceTitle,
          sourceDomain: entry.sourceDomain,
          customContextEn: entry.contextSentence,
          customContextZh: entry.contextSentenceZh,
          lookupCount: entry.lookupCount,
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (data?.books) setWordbooks(data.books);
          if (data?.sqlite) setSqliteMeta(data.sqlite);
          if (data?.entry && vocabPrefsRef.current.activeBookId === bookId) {
            setActiveBookEntries((prev) => [
              data.entry as BookWordEntry,
              ...prev.filter((e) => e.word.toLowerCase() !== key),
            ]);
          }
          if (bookMeta?.name) {
            showDownloadToast('ok', `已将「${cleanWord}」收入「${bookMeta.name}」`);
          }
        })
        .catch(() => {});
      if (isVocabEntryIncomplete(entry)) {
        void enrichSingleStudioVocab(entry);
      }
    },
    [enrichSingleStudioVocab, showDownloadToast, wordbooks],
  );

  const handleInspectWordInDict = useCallback((word: string) => {
    const clean = word.trim();
    if (!clean) return;
    setPopoverOpen(false);
    setExternalLookupRequest({ word: clean, seq: Date.now() });
    document.getElementById('vocab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  // Multi-Wordbook SQLite CRUD & Study Actions
  const handleSelectWordbook = useCallback(
    (bookId: string) => {
      handleUpdateVocabPrefs({ activeBookId: bookId });
    },
    [handleUpdateVocabPrefs],
  );

  const handleCreateWordbook = useCallback(
    async (input: { name: string; category: WordbookCategory; description: string }) => {
      const res = await fetch('/api/vocab/books', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '创建单词本失败');
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      if (data.book?.id) {
        handleUpdateVocabPrefs({ activeBookId: data.book.id, activeCategory: 'all' });
      }
    },
    [handleUpdateVocabPrefs],
  );

  const handleUpdateWordbook = useCallback(
    async (bookId: string, patch: { name: string; category: WordbookCategory; description: string }) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '更新单词本失败');
      if (data.books) setWordbooks(data.books);
    },
    [],
  );

  const handleDeleteWordbook = useCallback(
    async (bookId: string) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '删除单词本失败');
      clientInsightsCache.current.clear();
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      if (vocabPrefsRef.current.activeBookId === bookId) {
        handleUpdateVocabPrefs({ activeBookId: 'my-favorites' });
      }
    },
    [handleUpdateVocabPrefs],
  );

  const handleResetBookProgress = useCallback(
    async (bookId: string) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/reset`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '重置进度失败');
      clientInsightsCache.current.clear();
      if (data.books) setWordbooks(data.books);
      if (vocabPrefsRef.current.activeBookId === bookId) {
        await loadBookWords(bookId);
      }
    },
    [loadBookWords],
  );

  const patchBookWord = useCallback(
    async (
      bookId: string,
      word: string,
      payload: { grade?: VocabSrsGrade; status?: VocabStatus; tags?: string[]; userNote?: string },
    ) => {
      const res = await fetch(
        `/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(word)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      if (!res.ok) return;
      clientInsightsCache.current.delete(word.toLowerCase());
      const data = (await res.json()) as { entry?: BookWordEntry; books?: WordbookSummary[] };
      if (data.books) setWordbooks(data.books);
      if (data.entry) {
        const updated = data.entry;
        if (vocabPrefsRef.current.activeBookId === bookId) {
          setActiveBookEntries((prev) =>
            prev.map((e) => (e.word.toLowerCase() === updated.word.toLowerCase() ? updated : e)),
          );
        }
        if (bookId === 'my-favorites') {
          const mapped = bookWordToVocabEntry(updated);
          setVocabEntries((prev) => prev.map((e) => (e.id === mapped.id ? mapped : e)));
        }
      }
    },
    [],
  );

  const handleGradeBookWord = useCallback(
    async (word: string, grade: VocabSrsGrade, bookIdOverride?: string) => {
      await patchBookWord(bookIdOverride || vocabPrefsRef.current.activeBookId || 'my-favorites', word, { grade });
    },
    [patchBookWord],
  );

  const handleSetBookWordStatus = useCallback(
    async (word: string, status: VocabStatus) => {
      await patchBookWord(vocabPrefsRef.current.activeBookId || 'my-favorites', word, { status });
    },
    [patchBookWord],
  );

  const handleMarkFavMastered = useCallback(
    (id: string) => {
      const target = vocabEntriesRef.current.find((e) => e.id === id);
      const word = target?.word || id;
      void patchBookWord('my-favorites', word, { status: 'mastered' });
    },
    [patchBookWord],
  );

  const handleUpdateBookWordTags = useCallback(
    async (word: string, tags: string[]) => {
      const clean = sanitizeVocabTags(tags);
      await patchBookWord(vocabPrefsRef.current.activeBookId || 'my-favorites', word, { tags: clean });
    },
    [patchBookWord],
  );

  const handleUpdateBookWordNote = useCallback(
    async (word: string, userNote: string) => {
      await patchBookWord(vocabPrefsRef.current.activeBookId || 'my-favorites', word, { userNote });
    },
    [patchBookWord],
  );

  const handleDeleteBookWord = useCallback(async (word: string) => {
    const bookId = vocabPrefsRef.current.activeBookId || 'my-favorites';
    const res = await fetch(
      `/api/vocab/books/${encodeURIComponent(bookId)}/words/${encodeURIComponent(word)}`,
      { method: 'DELETE' },
    );
    if (!res.ok) return;
    const data = (await res.json()) as { books?: WordbookSummary[]; sqlite?: SqlitePackageMeta };
    if (data.books) setWordbooks(data.books);
    if (data.sqlite) setSqliteMeta(data.sqlite);
    const lower = word.toLowerCase();
    clientInsightsCache.current.delete(lower);
    setActiveBookEntries((prev) => prev.filter((e) => e.word.toLowerCase() !== lower));
    if (bookId === 'my-favorites') {
      setVocabEntries((prev) => prev.filter((e) => e.id !== normalizeVocabKey(word)));
    }
  }, []);

  const handleCopyOrMoveWord = useCallback(
    async (word: string, toBookId: string, move: boolean) => {
      const fromBookId = vocabPrefsRef.current.activeBookId || 'my-favorites';
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(fromBookId)}/copy-word`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ word, toBookId, move }),
      });
      if (!res.ok) return;
      clientInsightsCache.current.delete(word.toLowerCase());
      const data = (await res.json()) as { books?: WordbookSummary[]; sqlite?: SqlitePackageMeta };
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      await loadBookWords(fromBookId);
    },
    [loadBookWords],
  );

  const handleAddDictWordToBook = useCallback(
    async (dictWord: DictionaryWord, targetBookId: string) => {
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(targetBookId)}/words`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          word: dictWord.word,
          translation: dictWord.translation,
          definition: dictWord.definition,
          phoneticUk: dictWord.phoneticUk,
          phoneticUs: dictWord.phoneticUs,
          pos: dictWord.pos,
          exchange: dictWord.exchange,
          tag: dictWord.tag,
          etymologySummary: dictWord.etymologySummary,
          etymologyMnemonic: dictWord.etymologyMnemonic,
          sourceTitle: 'ECDICT 词典速查',
        }),
      });
      if (!res.ok) return;
      clientInsightsCache.current.delete(dictWord.word.toLowerCase());
      const data = (await res.json()) as {
        entry?: BookWordEntry;
        books?: WordbookSummary[];
        sqlite?: SqlitePackageMeta;
      };
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      if (vocabPrefsRef.current.activeBookId === targetBookId) {
        await loadBookWords(targetBookId);
      }
      if (targetBookId === 'my-favorites' && data.entry) {
        const mapped = bookWordToVocabEntry(data.entry);
        setVocabEntries((prev) => [mapped, ...prev.filter((e) => e.id !== mapped.id)]);
      }
    },
    [loadBookWords],
  );

  const handleImportBookContent = useCallback(
    async (content: string, format: 'json' | 'csv' | 'txt') => {
      const bookId = vocabPrefsRef.current.activeBookId || 'my-favorites';
      const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, format }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '导入词表失败');
      clientInsightsCache.current.clear();
      if (data.books) setWordbooks(data.books);
      if (data.sqlite) setSqliteMeta(data.sqlite);
      await loadBookWords(bookId);
      return {
        importedCount: Number(data.importedCount || 0),
        matchedBaseCount: Number(data.matchedBaseCount || 0),
      };
    },
    [loadBookWords],
  );

  const handleDownloadSqlite = useCallback(async () => {
    try {
      const sizeBytes = sqliteMeta?.fileSizeBytes || 0;
      const sizeLabel =
        sizeBytes >= 1024 * 1024
          ? `${(sizeBytes / 1024 / 1024).toFixed(1)} MB`
          : sizeBytes > 0
            ? `${(sizeBytes / 1024).toFixed(1)} KB`
            : '离线包';

      // Stream large SQLite databases directly via native browser download to avoid buffering 170MB+ in JS RAM
      const a = document.createElement('a');
      a.href = '/api/vocab/sqlite/download';
      a.download = 'lumina-ecdict-offline.sqlite';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => a.remove(), 4_000);

      showDownloadToast(
        'ok',
        `正在流式下载自包含 SQLite 3 离线词库（约 ${sizeLabel} · 含 ${(sqliteMeta?.totalBaseWords || 0).toLocaleString()} 基础词条与全部词书）`,
      );
    } catch {
      showDownloadToast('error', '下载 SQLite 离线包时发生异常，请重试。');
    }
  }, [showDownloadToast, sqliteMeta?.fileSizeBytes, sqliteMeta?.totalBaseWords]);

  const handleAuditionVoice = useCallback(
    (langKey: 'en-us' | 'en-gb' | 'zh' | 'mix', text: string, lang: string) =>
      playTtsAudio(text, lang, { auditionLang: langKey }),
    [playTtsAudio],
  );

  const handleTogglePin = useCallback(() => setPinned((p) => !p), []);

  const handleClosePopover = useCallback(() => {
    setPopoverOpen(false);
    stopAudio();
  }, [stopAudio]);

  const handleSwitchPopoverProvider = useCallback(
    (nextProvider: ProviderId) => {
      setConfig((prev) => ({ ...prev, provider: nextProvider }));
      if (sourceText) {
        runTranslation(sourceText, nextProvider);
      }
    },
    [runTranslation, sourceText],
  );

  const handleSwapPopoverDirection = useCallback(() => {
    const nextTarget = targetLang.startsWith('zh') ? 'en-US' : 'zh-CN';
    setConfig((prev) => ({ ...prev, targetLang: nextTarget }));
    const nextSource = translatedText || sourceText;
    if (nextSource) {
      runTranslation(nextSource, activePopoverProvider, nextTarget);
    }
  }, [activePopoverProvider, runTranslation, sourceText, targetLang, translatedText]);

  const handleOpenSettings = useCallback(() => {
    setPopoverOpen(false);
    document.getElementById('studio')?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const handleTogglePopoverEtymology = useCallback(() => {
    const next = !etymologyExpandedRef.current;
    etymologyExpandedRef.current = next;
    setEtymologyExpanded(next);
    saveEtymologyExpandedPref(next);
    const targetWord =
      wordInsights?.word ||
      extractLookupEnglishWord(sourceText) ||
      extractTranslatedEnglishWord(translatedText);
    if (next && targetWord && (!wordInsights || wordInsights.etymology === null)) {
      void fetchWordInsightsForPopover(targetWord, true, activePopoverProvider);
    }
  }, [activePopoverProvider, fetchWordInsightsForPopover, sourceText, translatedText, wordInsights]);

  const handleSelectPopoverCognate = useCallback(
    (cognateWord: string) => {
      if (!cognateWord) return;
      if (sourceText.trim() && sourceText.trim().toLowerCase() !== cognateWord.toLowerCase()) {
        const nextTrail = [...wordTrailRef.current.slice(-9), sourceText.trim()];
        wordTrailRef.current = nextTrail;
        setWordTrail(nextTrail);
      }
      runTranslation(cognateWord, activePopoverProvider, 'zh-CN');
    },
    [activePopoverProvider, runTranslation, sourceText],
  );

  const handleBackWordTrail = useCallback(() => {
    const prev = wordTrailRef.current;
    if (prev.length === 0) return;
    const targetWord = prev[prev.length - 1];
    const next = prev.slice(0, -1);
    wordTrailRef.current = next;
    setWordTrail(next);
    runTranslation(targetWord, activePopoverProvider);
  }, [activePopoverProvider, runTranslation]);

  const handleSpeakPopoverAccent = useCallback(
    (word: string, accent: 'en-US' | 'en-GB') => {
      playTtsAudio(word, accent, { accentRole: accent });
    },
    [playTtsAudio],
  );

  const handleSpeakPopoverSentence = useCallback(
    (text: string, lang: 'en-US' | 'en-GB' | 'zh-CN') => {
      const resolvedLang = lang === 'zh-CN' ? 'zh-CN' : config.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
      playTtsAudio(text, resolvedLang, {});
    },
    [config.englishAccent, playTtsAudio],
  );

  const handleSpeakPopover = useCallback(
    (role: 'source' | 'target') => {
      const text = role === 'source' ? sourceText : translatedText;
      const lang = role === 'source' ? sourceLang : targetLang;
      playTtsAudio(text, lang, { role });
    },
    [playTtsAudio, sourceLang, sourceText, targetLang, translatedText],
  );

  const activeModelMeta = useMemo(
    () =>
      MODEL_OPTIONS[activePopoverProvider].find((m) => m.id === getModelForProvider(activePopoverProvider))?.label ||
      getModelForProvider(activePopoverProvider),
    [activePopoverProvider, getModelForProvider],
  );

  return (
    <div className="liquid-canvas min-h-screen text-[#111318] dark:text-[#f4f6fa] transition-colors duration-200">
      {/* Top Bar Contract: 1-line wordmark — 4 concise single-line nav links — 1 primary CTA */}
      <header className="liquid-glass-bar sticky top-0 z-30">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="#playground"
            className="font-display text-[18px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white whitespace-nowrap shrink-0"
          >
            Lumina
          </a>

          <nav
            ref={navTrackRef}
            className="liquid-segment gm-pill-track hidden md:flex items-center gap-0.5 p-1 rounded-xl text-[13px] font-medium text-slate-600 dark:text-slate-300"
            aria-label="主导航"
          >
            <ElasticPillIndicator pillRef={navPillRef} variant="segment" className="rounded-lg" />
            {(
              [
                { id: 'playground', label: '划词体验' },
                { id: 'reader', label: '文档对照' },
                { id: 'vocab', label: '单词本' },
                { id: 'studio', label: '模型与语音' },
                { id: 'source', label: '扩展源码' },
              ] as const
            ).map((item) => (
              <a
                key={item.id}
                href={`#${item.id}`}
                data-pill-key={item.id}
                onClick={() => setActiveNav(item.id)}
                className={`relative z-10 px-3 py-1 rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 ${
                  activeNav === item.id
                    ? 'text-slate-950 dark:text-white'
                    : 'hover:text-slate-950 dark:hover:text-white'
                }`}
              >
                {item.label}
              </a>
            ))}
          </nav>

          <button
            type="button"
            onClick={handleDownloadExtension}
            disabled={downloading}
            title="下载完整 Chrome 插件包（内含 10 本离线考试词书与 38,354 词 ECDICT 离线核心词典）"
            className="px-4 py-2 rounded-xl text-xs font-medium bg-slate-950 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {downloading ? '打包词库中…' : '下载插件 .zip（含离线词库）'}
          </button>
        </div>

        {/* Compact mobile quick-jump rail */}
        <nav
          className="md:hidden border-t border-slate-900/[0.06] dark:border-white/[0.08] px-4 py-1.5 flex items-center justify-between gap-1 overflow-x-auto text-[12px] font-medium text-slate-600 dark:text-slate-300"
          aria-label="移动端快捷导航"
        >
          {(
            [
              { id: 'playground', label: '划词体验' },
              { id: 'reader', label: '文档对照' },
              { id: 'vocab', label: '单词本' },
              { id: 'studio', label: '模型与语音' },
              { id: 'source', label: '扩展源码' },
            ] as const
          ).map((item) => (
            <a
              key={item.id}
              href={`#${item.id}`}
              onClick={() => setActiveNav(item.id)}
              className={`px-2.5 py-1 rounded-lg transition-colors whitespace-nowrap shrink-0 ${
                activeNav === item.id
                  ? 'text-[#0071e3] dark:text-[#60aeff] bg-[#0071e3]/[0.08] dark:bg-[#4ea5ff]/[0.14]'
                  : 'hover:text-slate-950 dark:hover:text-white'
              }`}
            >
              {item.label}
            </a>
          ))}
        </nav>
      </header>

      <main>
        <SelectionStage
          config={config}
          isDark={isDark}
          onToggleDark={handleToggleDark}
          onToggleDirection={handleToggleDirection}
          onTriggerTranslate={handleTriggerTranslate}
          onReopenHistoryItem={handleReopenHistoryItem}
          onDownloadExtension={handleDownloadExtension}
          downloading={downloading}
          history={history}
          speakingHistoryKey={speakingHistoryKey}
          onSpeakText={handleSpeakHistory}
          vocabEntries={vocabEntries}
          vocabHighlightEnabled={vocabHighlightEnabled}
          onMarkVocabMastered={handleMarkFavMastered}
        />

        <Suspense
          fallback={
            <section id="reader" className="py-16 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
              <div className="mx-auto max-w-[1200px] px-6 lg:px-8">
                <div className="crystal-panel rounded-[26px] h-[220px] crystal-shimmer" />
              </div>
            </section>
          }
        >
          <DocumentReader
            config={config}
            onConfigChange={handleConfigChange}
            onSpeakText={handleSpeakHistory}
            speakingKey={speakingHistoryKey}
            vocabSavedIds={vocabSavedIds}
            wordbooks={wordbooks}
            onToggleVocabEntry={handleToggleVocabFromReader}
            onRecordReaderLookup={recordReadingLookupHit}
            onInspectInDict={handleInspectWordInDict}
          />
        </Suspense>

        <Suspense
          fallback={
            <section id="vocab" className="py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
              <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
                <div className="crystal-panel rounded-[26px] h-[220px] crystal-shimmer" />
              </div>
            </section>
          }
        >
          <VocabStudio
            books={wordbooks}
            activeBookId={vocabPrefs.activeBookId}
            entries={activeBookEntries}
            chapters={activeBookChapters}
            pagination={activeBookPagination}
            sqliteMeta={sqliteMeta}
            prefs={vocabPrefs}
            loadingBook={loadingBook}
            highlightEnabled={vocabHighlightEnabled}
            onToggleHighlight={() => setVocabHighlightEnabled((v) => !v)}
            onSelectBook={handleSelectWordbook}
            onBookQueryChange={handleBookQueryChange}
            onUpdatePrefs={handleUpdateVocabPrefs}
            onToggleSectionFold={handleToggleSectionFold}
            onSetAllSectionsFold={handleSetAllSectionsFold}
            onCreateBook={handleCreateWordbook}
            onUpdateBook={handleUpdateWordbook}
            onDeleteBook={handleDeleteWordbook}
            onResetBookProgress={handleResetBookProgress}
            onGradeEntry={handleGradeBookWord}
            onSetStatus={handleSetBookWordStatus}
            onUpdateTags={handleUpdateBookWordTags}
            onUpdateNote={handleUpdateBookWordNote}
            onDeleteEntry={handleDeleteBookWord}
            onCopyOrMoveWord={handleCopyOrMoveWord}
            onAddDictWordToBook={handleAddDictWordToBook}
            onImportContent={handleImportBookContent}
            onDownloadSqlite={handleDownloadSqlite}
            onSpeakText={handleSpeakVocab}
            onStopSpeech={stopAudio}
            speakingKey={speakingHistoryKey}
            externalLookupRequest={externalLookupRequest}
            triggerMode={config.triggerMode}
            onTriggerTranslate={handleTriggerTranslate}
          />
        </Suspense>

        <Suspense
          fallback={
            <section id="studio" className="py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
              <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
                <div className="crystal-panel rounded-[28px] h-[300px] crystal-shimmer" />
              </div>
            </section>
          }
        >
          <ConfigStudio
            config={config}
            capabilities={capabilities}
            onChange={handleConfigChange}
            onAuditionVoice={handleAuditionVoice}
            auditioningLang={auditioningLang}
            ttsEngineLabel={ttsEngineLabel}
          />
        </Suspense>

        <Suspense
          fallback={
            <section id="source" className="py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
              <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
                <div className="crystal-panel rounded-[26px] h-[240px] crystal-shimmer" />
              </div>
            </section>
          }
        >
          <ExtensionInspector
            onDownloadExtension={handleDownloadExtension}
            downloading={downloading}
          />
        </Suspense>
      </main>

      <footer className="border-t border-slate-900/[0.06] dark:border-white/[0.08] py-8">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
          <span>Lumina Translate v1.7.13 · Chrome Manifest V3 划词翻译扩展</span>
          <span>DeepSeek · 有道 · 必应 · Google · Gemini · Qwen · 微软免费神经语音</span>
        </div>
      </footer>

      {/* Floating Translation Popover */}
      <CrystalPopover
        visible={popoverOpen}
        anchor={popoverAnchor}
        sourceText={sourceText}
        translatedText={translatedText}
        sourceLang={sourceLang}
        targetLang={targetLang}
        provider={activePopoverProvider}
        modelLabel={activeModelMeta}
        elapsedMs={elapsedMs}
        loading={translating}
        error={translateError}
        missingEnvProvider={missingEnvProvider}
        fallbackNotice={fallbackNotice}
        pinned={pinned}
        speakingRole={speakingRole}
        loadingAudioRole={loadingAudioRole}
        activeAccent={speakingAccent}
        loadingAccent={loadingAccent}
        ttsEngineLabel={ttsEngineLabel}
        wordInsights={wordInsights}
        etymologyExpanded={etymologyExpanded}
        etymologyLoading={etymologyLoading}
        wordTrail={wordTrail}
        onTogglePin={handleTogglePin}
        onClose={handleClosePopover}
        onSwitchProvider={handleSwitchPopoverProvider}
        onSwapDirection={handleSwapPopoverDirection}
        onOpenSettings={handleOpenSettings}
        onSpeak={handleSpeakPopover}
        onSpeakAccent={handleSpeakPopoverAccent}
        onSpeakSentence={handleSpeakPopoverSentence}
        onToggleEtymology={handleTogglePopoverEtymology}
        onSelectCognate={handleSelectPopoverCognate}
        onBackWordTrail={handleBackWordTrail}
        vocabSaved={Boolean(currentVocabEntry || (wordInsights?.dictInfo?.inBooks?.length || 0) > 0)}
        vocabLookupCount={currentVocabEntry?.lookupCount || wordInsights?.dictInfo?.inBooks?.[0]?.lookupCount || 0}
        vocabHotCount={currentHotLookupCount}
        vocabDemoted={Boolean(
          vocabDemotedWord &&
            (vocabDemotedWord === normalizeVocabKey(sourceText) ||
              vocabDemotedWord === normalizeVocabKey(wordInsights?.dictInfo?.canonicalWord || '')),
        )}
        wordbooks={wordbooks}
        defaultTargetBookId="my-favorites"
        onToggleVocab={handleToggleCurrentVocab}
        onToggleVocabInBook={handleToggleCurrentVocabInBook}
        onInspectInDict={handleInspectWordInDict}
        popoverFontSize={config.popoverFontSize}
      />

      {/* Verified ZIP Download Status Toast */}
      {downloadToast && (
        <div
          role="status"
          aria-live="polite"
          className={`crystal-popover fixed bottom-5 right-5 z-50 max-w-sm rounded-2xl px-4 py-3 text-xs font-medium flex items-center gap-2.5 ${
            downloadToast.kind === 'error'
              ? 'text-rose-700 dark:text-rose-200'
              : 'text-slate-800 dark:text-slate-100'
          }`}
        >
          {downloadToast.kind === 'error' ? (
            <AlertCircle className="w-4 h-4 shrink-0 text-rose-500" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          )}
          <span>{downloadToast.message}</span>
        </div>
      )}
    </div>
  );
}
