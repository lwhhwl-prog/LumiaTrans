import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, AlertCircle } from 'lucide-react';
import { SelectionStage } from './components/SelectionStage';
import { CrystalPopover, type PopoverAnchor } from './components/CrystalPopover';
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
  loadEtymologyExpandedPref,
  saveEtymologyExpandedPref,
  subscribeEtymologyExpandedPref,
} from './lib/wordLookup';
import {
  STARTER_DEMO_VOCAB,
  applyVocabSrsGrade,
  isVocabEligible,
  loadStudioVocab,
  loadVocabHighlightEnabled,
  normalizeVocabKey,
  saveStudioVocab,
  saveVocabHighlightEnabled,
} from './lib/vocab';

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

  // Plan A Crystal Vocabulary Book state (persisted locally)
  const [vocabEntries, setVocabEntries] = useState<VocabEntry[]>(() => loadStudioVocab());
  const [vocabHighlightEnabled, setVocabHighlightEnabled] = useState<boolean>(() => loadVocabHighlightEnabled());
  const selectionMetaRef = useRef<{ contextSentence?: string; sourceTitle?: string }>({});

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
    saveStudioVocab(vocabEntries);
  }, [vocabEntries]);

  useEffect(() => {
    saveVocabHighlightEnabled(vocabHighlightEnabled);
  }, [vocabHighlightEnabled]);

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

  const handleTriggerTranslate = useCallback(
    (text: string, anchor: PopoverAnchor, meta?: { contextSentence?: string; sourceTitle?: string }) => {
      selectionMetaRef.current = meta || {};
      wordTrailRef.current = [];
      setWordTrail([]);
      setPopoverAnchor(anchor);
      setPopoverOpen(true);
      const key = normalizeVocabKey(text);
      if (key && isVocabEligible(text)) {
        setVocabEntries((prev) => {
          const idx = prev.findIndex((e) => e.id === key);
          if (idx === -1) return prev;
          const next = [...prev];
          next[idx] = {
            ...next[idx],
            lookupCount: (next[idx].lookupCount || 1) + 1,
            updatedAt: Date.now(),
          };
          return next;
        });
      }
      runTranslation(text);
    },
    [runTranslation],
  );

  const handleReopenHistoryItem = useCallback(
    (item: TranslationResult, anchor: PopoverAnchor) => {
      selectionMetaRef.current = {};
      wordTrailRef.current = [];
      setWordTrail([]);
      setPopoverAnchor(anchor);
      setPopoverOpen(true);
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
      if (opts.historyKey && speakingHistoryKeyRef.current === opts.historyKey) {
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

  const showDownloadToast = useCallback((kind: 'ok' | 'error', message: string) => {
    setDownloadToast({ kind, message });
    if (downloadToastTimerRef.current !== null) window.clearTimeout(downloadToastTimerRef.current);
    downloadToastTimerRef.current = window.setTimeout(() => {
      downloadToastTimerRef.current = null;
      setDownloadToast(null);
    }, 4500);
  }, []);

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
      let extVersion = '1.6.1';
      let verifiedCrc32 = '';

      // Primary path: direct binary download with client-side PK magic + EOCD + CRC-32 validation
      try {
        const res = await fetch('/api/extension/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        });
        if (res.ok) {
          extVersion = res.headers.get('X-Lumina-Version') || extVersion;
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
        };
        if (!json.base64) {
          showDownloadToast('error', '未收到有效的扩展包数据，请重试。');
          return;
        }
        extVersion = json.version || extVersion;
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

      const kb = (verifiedBytes.byteLength / 1024).toFixed(0);
      showDownloadToast('ok', `已通过 CRC-32 校验（${verifiedCrc32.toUpperCase()} · ${kb} KB），解压即可加载`);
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

  const currentVocabEntry = useMemo(() => {
    const key = normalizeVocabKey(sourceText);
    if (!key) return null;
    return vocabEntries.find((e) => e.id === key) || null;
  }, [sourceText, vocabEntries]);

  const handleToggleCurrentVocab = useCallback(() => {
    const cleanWord = sourceText.trim().replace(/\s+/g, ' ');
    if (!cleanWord || !isVocabEligible(cleanWord)) return;
    const key = normalizeVocabKey(cleanWord);
    setVocabEntries((prev) => {
      const existing = prev.find((e) => e.id === key);
      if (existing) {
        return prev.filter((e) => e.id !== key);
      }
      const now = Date.now();
      const entry: VocabEntry = {
        id: key,
        word: cleanWord,
        translation: translatedText.trim() || cleanWord,
        phoneticUs: wordInsights?.phoneticUs || undefined,
        phoneticUk: wordInsights?.phoneticUk || undefined,
        contextSentence: selectionMetaRef.current.contextSentence || undefined,
        sourceTitle: selectionMetaRef.current.sourceTitle || 'Lumina 划词工作台',
        etymologySummary: wordInsights?.etymology?.summary || undefined,
        status: 'new',
        lookupCount: 1,
        reviewCount: 0,
        nextReviewAt: now,
        createdAt: now,
        updatedAt: now,
      };
      return [entry, ...prev];
    });
  }, [sourceText, translatedText, wordInsights]);

  const handleGradeVocab = useCallback((id: string, grade: VocabSrsGrade) => {
    setVocabEntries((prev) => prev.map((e) => (e.id === id ? applyVocabSrsGrade(e, grade) : e)));
  }, []);

  const handleSetVocabStatus = useCallback((id: string, status: VocabStatus) => {
    const now = Date.now();
    setVocabEntries((prev) =>
      prev.map((e) =>
        e.id === id
          ? {
              ...e,
              status,
              nextReviewAt: status === 'mastered' ? now + 30 * 24 * 60 * 60 * 1000 : now,
              updatedAt: now,
            }
          : e,
      ),
    );
  }, []);

  const handleDeleteVocab = useCallback((id: string) => {
    setVocabEntries((prev) => prev.filter((e) => e.id !== id));
  }, []);

  const handleImportVocab = useCallback((incoming: VocabEntry[]) => {
    setVocabEntries((prev) => {
      const map = new Map<string, VocabEntry>();
      for (const e of prev) map.set(e.id, e);
      for (const item of incoming) {
        map.set(item.id, item);
      }
      return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    });
    return incoming.length;
  }, []);

  const handleSeedStarterVocab = useCallback(() => {
    setVocabEntries((prev) => {
      const map = new Map<string, VocabEntry>();
      for (const e of prev) map.set(e.id, e);
      for (const item of STARTER_DEMO_VOCAB) {
        if (!map.has(item.id)) map.set(item.id, item);
      }
      return Array.from(map.values());
    });
  }, []);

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
    if (next && sourceText && (!wordInsights || wordInsights.etymology === null)) {
      void fetchWordInsightsForPopover(sourceText, true, activePopoverProvider);
    }
  }, [activePopoverProvider, fetchWordInsightsForPopover, sourceText, wordInsights]);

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
            className="px-4 py-2 rounded-xl text-xs font-medium bg-slate-950 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            {downloading ? '打包中…' : '下载插件 .zip'}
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
          onMarkVocabMastered={(id) => handleSetVocabStatus(id, 'mastered')}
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
            entries={vocabEntries}
            highlightEnabled={vocabHighlightEnabled}
            onToggleHighlight={() => setVocabHighlightEnabled((v) => !v)}
            onGradeEntry={handleGradeVocab}
            onSetStatus={handleSetVocabStatus}
            onDeleteEntry={handleDeleteVocab}
            onImportEntries={handleImportVocab}
            onSeedStarterDemo={handleSeedStarterVocab}
            onSpeakText={handleSpeakVocab}
            onStopSpeech={stopAudio}
            speakingKey={speakingHistoryKey}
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
          <span>Lumina Translate v1.6.1 · Chrome Manifest V3 划词翻译扩展</span>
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
        onToggleEtymology={handleTogglePopoverEtymology}
        onSelectCognate={handleSelectPopoverCognate}
        onBackWordTrail={handleBackWordTrail}
        vocabSaved={Boolean(currentVocabEntry)}
        vocabLookupCount={currentVocabEntry?.lookupCount || 0}
        onToggleVocab={handleToggleCurrentVocab}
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
