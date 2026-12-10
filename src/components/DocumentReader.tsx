import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  ArrowLeft,
  ArrowLeftRight,
  BookOpen,
  Check,
  ChevronDown,
  Download,
  FileText,
  FileUp,
  Languages,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Search,
  Volume2,
  X,
} from 'lucide-react';
import {
  loadCachedDocTranslations,
  parsePlainText,
  parseUploadedFile,
  saveCachedDocTranslations,
  type DocParagraph,
  type ParsedDocument,
} from '../lib/docParser';
import {
  extractLookupEnglishWord,
  isWordEtymologyEligible,
  loadEtymologyExpandedPref,
  saveEtymologyExpandedPref,
  subscribeEtymologyExpandedPref,
} from '../lib/wordLookup';
import { PhoneticAccentStrip, WordEtymologyBlock } from './WordEtymologyBlock';
import { CrystalBookmarkIcon } from './CrystalBookmarkIcon';
import { BorderBeamOverlay, SpotlightOverlay, useSpotlightPointer } from './GlassMotionPrimitives';
import { formatEtymologyForVocab, hasCjk, isEnglishVocabTerm, normalizeVocabKey } from '../lib/vocab';
import { parseEcdictTags, type WordbookSummary } from '../lib/vocabPrefs';
import type { ExtensionConfig, ProviderId, WordDictBadgeInfo, WordEtymology } from '../types';

interface DeepExplainResult {
  word: string;
  alignedSpan: string;
  phonetic: string;
  phoneticUk?: string;
  phoneticUs?: string;
  lookupWord?: string;
  etymologyEligible?: boolean;
  etymology?: WordEtymology | null;
  dictInfo?: WordDictBadgeInfo | null;
  partOfSpeech: string;
  contextualMeaning: string;
  nuance: string;
  examples: Array<{ en: string; zh: string }>;
  speakText: string;
  speakLang: string;
  provider?: string;
  model?: string;
}

interface ExplainTrailItem {
  selectedText: string;
  side: 'source' | 'target';
  sentenceId: string;
  sentenceText: string;
  pairedSentenceText: string;
  standaloneWord?: boolean;
}

interface ExplainCardState {
  open: boolean;
  x: number;
  y: number;
  selectedText: string;
  side: 'source' | 'target';
  sentenceId: string;
  sentenceText: string;
  pairedSentenceText: string;
  standaloneWord?: boolean;
  loading: boolean;
  error: string | null;
  data: DeepExplainResult | null;
}

export interface ReaderVocabSavePayload {
  word: string;
  translation: string;
  phoneticUs?: string;
  phoneticUk?: string;
  etymologySummary?: string;
  etymologyMnemonic?: string;
  contextSentence?: string;
  contextSentenceZh?: string;
  sourceTitle?: string;
  tags?: string[];
}

interface DocumentReaderProps {
  config: ExtensionConfig;
  onConfigChange: (patch: Partial<ExtensionConfig>) => void;
  onSpeakText: (text: string, lang: string, key?: string) => void;
  speakingKey: string | null;
  vocabSavedIds?: Set<string>;
  wordbooks?: WordbookSummary[];
  onToggleVocabEntry?: (
    payload: ReaderVocabSavePayload,
    targetBookId?: string,
    isCurrentlyInBook?: boolean,
  ) => void;
  onRecordReaderLookup?: (word: string) => void;
  onInspectInDict?: (word: string) => void;
}

const SAMPLE_DOC_TEXT = `Clear Reading Interfaces and Bilingual Speech Synthesis

Modern reading tools work best when interface chrome stays quiet and lets typography lead. With clean translucent surfaces and hairline borders, floating panels remain legible over dense technical pages without pulling focus away from the text.

In bilingual technical reading, sentence-level structural alignment eliminates the cognitive friction of hunting back and forth across two dense pages. When a reader selects an unfamiliar phrase in either the source or translated column, instant bidirectional highlighting anchors attention to the exact corresponding expression.

Furthermore, contextual deep explanation bridges the gap between literal dictionary lookup and real comprehension. Rather than isolating a single word, the language model inspects both the source sentence and its rendered translation to clarify register, domain-specific nuance, and idiomatic usage.

Paired with unified-persona neural speech synthesis, readers can audition both English technical terms and Mandarin commentary in a single coherent voice without jarring timbre shifts.`;

const PROVIDER_LABELS: Record<ProviderId, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
  qwen: 'Qwen',
  youdao: '有道翻译',
  bing: '必应翻译',
  google: 'Google 翻译',
};

function renderHighlightedText(text: string, spotlight: string): React.ReactNode {
  if (!spotlight || spotlight.length < 2) return text;
  const idx = text.toLowerCase().indexOf(spotlight.toLowerCase());
  if (idx === -1) return text;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + spotlight.length);
  const after = text.slice(idx + spotlight.length);
  return (
    <>
      {before}
      <mark className="rounded px-1 py-0.5 bg-amber-300/70 dark:bg-amber-400/35 text-slate-950 dark:text-amber-50 underline decoration-amber-500 decoration-2 underline-offset-4 font-medium">
        {match}
      </mark>
      {after}
    </>
  );
}

function getSelectedSentenceIds(selection: Selection, container: HTMLElement | null): {
  ids: string[];
  side: 'source' | 'target' | null;
} {
  if (!container || selection.rangeCount === 0) return { ids: [], side: null };
  const range = selection.getRangeAt(0);
  if (!container.contains(range.commonAncestorContainer)) return { ids: [], side: null };

  // Fast O(1) path: if selection is inside a single sentence span or single paragraph row, avoid scanning the whole document
  const ancestorEl =
    range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
      ? (range.commonAncestorContainer as HTMLElement)
      : range.commonAncestorContainer.parentElement;
  const directSpan = ancestorEl?.closest<HTMLElement>('span[data-sid]');
  if (directSpan && container.contains(directSpan)) {
    const sid = directSpan.dataset.sid;
    const side = (directSpan.dataset.side as 'source' | 'target' | undefined) || null;
    return sid ? { ids: [sid], side } : { ids: [], side: null };
  }

  const scopeRoot = ancestorEl?.closest<HTMLElement>('.doc-para-row') || container;
  const spans = scopeRoot.querySelectorAll<HTMLElement>('span[data-sid]');
  const ids: string[] = [];
  let detectedSide: 'source' | 'target' | null = null;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i];
    if (range.intersectsNode(span)) {
      const sid = span.dataset.sid;
      const side = span.dataset.side as 'source' | 'target' | undefined;
      if (sid && !ids.includes(sid)) {
        if (!detectedSide && side) detectedSide = side;
        if (!side || side === detectedSide) {
          ids.push(sid);
        }
      }
    }
  }
  return { ids, side: detectedSide };
}

interface ParagraphRowProps {
  para: DocParagraph;
  showPageDivider: boolean;
  isTranslating: boolean;
  paraTranslationsKey: string;
  translations: Record<string, string>;
  activeSidSet: Set<string>;
  spotlight: { targetSide: 'source' | 'target'; sid: string; phrase: string } | null;
  onSentenceClick: (sid: string, side: 'source' | 'target') => void;
  registerRow: (pid: string, el: HTMLDivElement | null) => void;
}

const ParagraphRow = React.memo(
  function ParagraphRow({
    para,
    showPageDivider,
    isTranslating,
    translations,
    activeSidSet,
    spotlight,
    onSentenceClick,
    registerRow,
  }: ParagraphRowProps) {
    const rowRef = useRef<HTMLDivElement | null>(null);
    useEffect(() => {
      const el = rowRef.current;
      registerRow(para.id, el);
      return () => registerRow(para.id, null);
    }, [para.id, registerRow]);

    return (
      <div
        data-pid={para.id}
        className="doc-para-row"
        ref={rowRef}
      >
        {showPageDivider && (
          <div className="px-6 py-1.5 text-[11px] font-medium text-slate-400 dark:text-slate-500 bg-slate-900/[0.02] dark:bg-white/[0.02] border-b border-slate-900/[0.05] dark:border-white/[0.05]">
            第 {para.pageNumber} 页 · Page {para.pageNumber}
          </div>
        )}
        <div className="doc-split-grid">
          {/* Left: Source Column */}
          <div className="px-6 py-4 lg:border-r border-slate-900/[0.06] dark:border-white/[0.08]">
            <p
              className={
                para.kind === 'heading'
                  ? 'text-[16.5px] font-semibold leading-snug text-slate-950 dark:text-white tracking-[-0.015em]'
                  : 'text-[14.5px] leading-[1.82] text-slate-800 dark:text-slate-200'
              }
            >
              {para.sentences.map((s) => {
                const isActive = activeSidSet.has(s.id);
                const phrase =
                  spotlight && spotlight.targetSide === 'source' && spotlight.sid === s.id
                    ? spotlight.phrase
                    : '';
                return (
                  <span
                    key={s.id}
                    data-sid={s.id}
                    data-side="source"
                    onClick={() => onSentenceClick(s.id, 'source')}
                    className={`rounded-[6px] px-0.5 py-0.5 transition-colors duration-150 cursor-text ${
                      isActive
                        ? 'bg-sky-500/20 dark:bg-sky-400/24 ring-1 ring-sky-500/40 dark:ring-sky-400/45 text-slate-950 dark:text-white'
                        : ''
                    }`}
                  >
                    {renderHighlightedText(s.text, phrase)}{' '}
                  </span>
                );
              })}
            </p>
          </div>

          {/* Right: Translation Column */}
          <div className="px-6 py-4 bg-white/25 dark:bg-white/[0.015]">
            <p
              className={
                para.kind === 'heading'
                  ? 'text-[16.5px] font-semibold leading-snug text-slate-950 dark:text-white tracking-[-0.015em]'
                  : 'text-[14.5px] leading-[1.84] text-slate-900 dark:text-slate-100'
              }
            >
              {para.sentences.map((s) => {
                const translated = translations[s.id];
                const isActive = activeSidSet.has(s.id);
                const phrase =
                  spotlight && spotlight.targetSide === 'target' && spotlight.sid === s.id
                    ? spotlight.phrase
                    : '';

                if (!translated) {
                  return (
                    <span
                      key={s.id}
                      data-sid={s.id}
                      data-side="target"
                      className="inline-block align-middle mr-1.5 my-1 h-4 w-32 rounded-md crystal-shimmer"
                      title={isTranslating ? '正在对齐翻译…' : '等待翻译…'}
                    />
                  );
                }

                return (
                  <span
                    key={s.id}
                    data-sid={s.id}
                    data-side="target"
                    onClick={() => onSentenceClick(s.id, 'target')}
                    className={`rounded-[6px] px-0.5 py-0.5 transition-colors duration-150 cursor-text ${
                      isActive
                        ? 'bg-sky-500/20 dark:bg-sky-400/24 ring-1 ring-sky-500/40 dark:ring-sky-400/45 text-slate-950 dark:text-white'
                        : ''
                    }`}
                  >
                    {renderHighlightedText(translated, phrase)}{' '}
                  </span>
                );
              })}
            </p>
          </div>
        </div>
      </div>
    );
  },
  (prev, next) => {
    if (
      prev.para !== next.para ||
      prev.showPageDivider !== next.showPageDivider ||
      prev.isTranslating !== next.isTranslating ||
      prev.paraTranslationsKey !== next.paraTranslationsKey ||
      prev.onSentenceClick !== next.onSentenceClick
    ) {
      return false;
    }
    // Only re-render if active selection touches a sentence in THIS paragraph
    for (const s of prev.para.sentences) {
      if (prev.activeSidSet.has(s.id) !== next.activeSidSet.has(s.id)) return false;
    }
    const prevSpotInPara = prev.spotlight && prev.spotlight.sid.startsWith(`${prev.para.id}-`) ? prev.spotlight : null;
    const nextSpotInPara = next.spotlight && next.spotlight.sid.startsWith(`${next.para.id}-`) ? next.spotlight : null;
    if (prevSpotInPara !== nextSpotInPara) {
      if (!prevSpotInPara || !nextSpotInPara) return false;
      if (
        prevSpotInPara.sid !== nextSpotInPara.sid ||
        prevSpotInPara.targetSide !== nextSpotInPara.targetSide ||
        prevSpotInPara.phrase !== nextSpotInPara.phrase
      ) {
        return false;
      }
    }
    return true;
  },
);

export const DocumentReader = React.memo(function DocumentReader({
  config,
  onConfigChange,
  onSpeakText,
  speakingKey,
  vocabSavedIds,
  wordbooks = [],
  onToggleVocabEntry,
  onRecordReaderLookup,
  onInspectInDict,
}: DocumentReaderProps) {
  const [readerBookMenuOpen, setReaderBookMenuOpen] = useState(false);
  const readerBookMenuRef = useRef<HTMLDivElement | null>(null);
  const lastRecordedLookupRef = useRef<string>('');
  const [doc, setDoc] = useState<ParsedDocument | null>(null);
  const [parsing, setParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const [translations, setTranslations] = useState<Record<string, string>>({});
  const [translatingPids, setTranslatingPids] = useState<Set<string>>(() => new Set());
  const [translateAllActive, setTranslateAllActive] = useState(false);
  const [batchError, setBatchError] = useState<string | null>(null);
  const [autoFallbackNote, setAutoFallbackNote] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Bidirectional highlight state (hover handled via zero-re-render O(1) row-scoped DOM classList delegation)
  const [activeSids, setActiveSids] = useState<string[]>([]);
  const activeSidSet = useMemo(() => new Set(activeSids), [activeSids]);
  const [spotlightMap, setSpotlightMap] = useState<{
    targetSide: 'source' | 'target';
    sid: string;
    phrase: string;
  } | null>(null);

  // Deep explain floating popover state
  const [explainCard, setExplainCard] = useState<ExplainCardState>({
    open: false,
    x: 0,
    y: 0,
    selectedText: '',
    side: 'target',
    sentenceId: '',
    sentenceText: '',
    pairedSentenceText: '',
    loading: false,
    error: null,
    data: null,
  });

  // Reader window position/size + split ratio + explain card size (all persisted cleanly)
  const [floatingMode, setFloatingMode] = useState(false);
  const [floatRect, setFloatRect] = useState<{ x: number; y: number; width: number; height: number }>(() => {
    try {
      const raw = window.localStorage.getItem('lumina_reader_float_v1');
      if (raw) {
        const p = JSON.parse(raw) as { x?: number; y?: number; width?: number; height?: number };
        if (p.width && p.height) {
          return {
            x: Math.max(12, Math.min(window.innerWidth - 360, Number(p.x) || 48)),
            y: Math.max(12, Math.min(window.innerHeight - 240, Number(p.y) || 72)),
            width: Math.max(540, Math.min(window.innerWidth - 24, Number(p.width))),
            height: Math.max(360, Math.min(window.innerHeight - 24, Number(p.height))),
          };
        }
      }
    } catch {
      // ignore
    }
    const w = Math.min(1080, Math.max(640, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 96));
    const h = Math.min(720, Math.max(460, (typeof window !== 'undefined' ? window.innerHeight : 820) - 120));
    return {
      x: Math.max(20, Math.round(((typeof window !== 'undefined' ? window.innerWidth : 1200) - w) / 2)),
      y: 74,
      width: w,
      height: h,
    };
  });
  const [embedHeight, setEmbedHeight] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('lumina_reader_height_v1'));
      if (Number.isFinite(n) && n >= 360 && n <= 980) return Math.round(n);
    } catch {
      // ignore
    }
    return 680;
  });
  const [splitPct, setSplitPct] = useState<number>(() => {
    try {
      const n = Number(window.localStorage.getItem('lumina_reader_split_v1'));
      if (Number.isFinite(n) && n >= 25 && n <= 75) return n;
    } catch {
      // ignore
    }
    return 50;
  });
  const [explainSize, setExplainSize] = useState<{ width: number; height: number | null }>(() => {
    try {
      const raw = window.localStorage.getItem('lumina_explain_size_v1');
      if (raw) {
        const p = JSON.parse(raw) as { width?: number; height?: number | null };
        return {
          width:
            typeof p.width === 'number' && Number.isFinite(p.width)
              ? Math.max(300, Math.min(720, Math.round(p.width)))
              : 376,
          height:
            typeof p.height === 'number' && Number.isFinite(p.height)
              ? Math.max(200, Math.min(720, Math.round(p.height)))
              : null,
        };
      }
    } catch {
      // ignore
    }
    return { width: 376, height: null };
  });

  const [etymologyExpanded, setEtymologyExpanded] = useState<boolean>(() => loadEtymologyExpandedPref());
  const etymologyExpandedRef = useRef<boolean>(etymologyExpanded);
  const [etymologyLoading, setEtymologyLoading] = useState(false);
  const [explainTrail, setExplainTrail] = useState<ExplainTrailItem[]>([]);
  const explainTrailRef = useRef<ExplainTrailItem[]>(explainTrail);
  const etymAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    explainTrailRef.current = explainTrail;
  }, [explainTrail]);

  useEffect(() => {
    etymologyExpandedRef.current = etymologyExpanded;
  }, [etymologyExpanded]);

  useEffect(() => {
    return subscribeEtymologyExpandedPref((next) => {
      etymologyExpandedRef.current = next;
      setEtymologyExpanded(next);
    });
  }, []);

  const readerExplainVocabCandidate = useMemo<ReaderVocabSavePayload | null>(() => {
    if (!explainCard.open || !explainCard.data) return null;
    const d = explainCard.data;
    const candidates = [d.lookupWord, d.word, d.alignedSpan, explainCard.selectedText]
      .map((v) => String(v || '').trim())
      .filter(Boolean);
    const englishWord = candidates.find((c) => isEnglishVocabTerm(c)) || '';
    if (!englishWord) return null;

    let translation = (d.contextualMeaning || '').trim();
    if (!translation || normalizeVocabKey(translation) === normalizeVocabKey(englishWord)) {
      const zhFallback = [explainCard.selectedText, d.alignedSpan, d.word]
        .map((v) => String(v || '').trim())
        .find((v) => v && hasCjk(v));
      translation = zhFallback || '';
    }

    const formattedEtym = formatEtymologyForVocab(d.etymology);
    const sentenceA = (explainCard.sentenceText || '').trim();
    const sentenceB = (explainCard.pairedSentenceText || '').trim();
    let contextSentence = '';
    let contextSentenceZh = '';
    if (sentenceA && !hasCjk(sentenceA) && /[A-Za-z]/.test(sentenceA)) {
      contextSentence = sentenceA;
      if (sentenceB && hasCjk(sentenceB)) contextSentenceZh = sentenceB;
    } else if (sentenceB && !hasCjk(sentenceB) && /[A-Za-z]/.test(sentenceB)) {
      contextSentence = sentenceB;
      if (sentenceA && hasCjk(sentenceA)) contextSentenceZh = sentenceA;
    }
    if (!contextSentence && d.examples?.[0]?.en) {
      contextSentence = d.examples[0].en.trim();
      if (d.examples[0].zh) contextSentenceZh = d.examples[0].zh.trim();
    }

    const canonicalWord = d.dictInfo?.canonicalWord || englishWord;

    return {
      word: canonicalWord,
      translation,
      phoneticUs: d.phoneticUs || undefined,
      phoneticUk: d.phoneticUk || undefined,
      etymologySummary: formattedEtym.summary,
      etymologyMnemonic: formattedEtym.mnemonic,
      contextSentence: contextSentence.slice(0, 260) || undefined,
      contextSentenceZh: contextSentenceZh.slice(0, 260) || undefined,
      sourceTitle: doc?.fileName || '双语文档阅读器',
      tags: ['文档精读'],
    };
  }, [doc?.fileName, explainCard.data, explainCard.open, explainCard.pairedSentenceText, explainCard.selectedText, explainCard.sentenceText]);

  const isExplainWordSaved = useMemo(() => {
    if (!readerExplainVocabCandidate || !vocabSavedIds) return false;
    const key = normalizeVocabKey(readerExplainVocabCandidate.word);
    return (
      vocabSavedIds.has(key) ||
      Boolean(explainCard.data?.dictInfo?.inBooks && explainCard.data.dictInfo.inBooks.length > 0)
    );
  }, [explainCard.data?.dictInfo?.inBooks, readerExplainVocabCandidate, vocabSavedIds]);

  const handleReaderBookToggle = useCallback(
    (targetBookId = 'my-favorites') => {
      if (!readerExplainVocabCandidate || !onToggleVocabEntry) return;
      const key = normalizeVocabKey(readerExplainVocabCandidate.word);
      const memberIds = explainCard.data?.dictInfo?.inBooks?.map((b) => b.id) || [];
      const isCurrentlyInTarget =
        memberIds.includes(targetBookId) ||
        (targetBookId === 'my-favorites' && Boolean(vocabSavedIds?.has(key)));
      const bookMeta = wordbooks.find((b) => b.id === targetBookId);

      // Optimistically keep explainCard.data.dictInfo.inBooks synchronized
      setExplainCard((prev) => {
        if (!prev.data?.dictInfo) return prev;
        const nextBooks = isCurrentlyInTarget
          ? prev.data.dictInfo.inBooks.filter((b) => b.id !== targetBookId)
          : prev.data.dictInfo.inBooks.some((b) => b.id === targetBookId)
            ? prev.data.dictInfo.inBooks
            : [
                ...prev.data.dictInfo.inBooks,
                {
                  id: targetBookId,
                  name: bookMeta?.name || '我的生词本',
                  status: 'new' as const,
                  lookupCount: 1,
                },
              ];
        return {
          ...prev,
          data: {
            ...prev.data,
            dictInfo: {
              ...prev.data.dictInfo,
              inBooks: nextBooks,
            },
          },
        };
      });

      onToggleVocabEntry(readerExplainVocabCandidate, targetBookId, isCurrentlyInTarget);
    },
    [explainCard.data?.dictInfo, onToggleVocabEntry, readerExplainVocabCandidate, vocabSavedIds, wordbooks],
  );

  // Trigger reading-lookup SRS feedback when reader explains an English word
  useEffect(() => {
    if (!explainCard.open || !readerExplainVocabCandidate?.word || !onRecordReaderLookup) return;
    const key = `${explainCard.sentenceId}:${readerExplainVocabCandidate.word.toLowerCase()}`;
    if (lastRecordedLookupRef.current === key) return;
    lastRecordedLookupRef.current = key;
    onRecordReaderLookup(readerExplainVocabCandidate.word);
  }, [explainCard.open, explainCard.sentenceId, onRecordReaderLookup, readerExplainVocabCandidate?.word]);

  useEffect(() => {
    if (!explainCard.open) {
      setReaderBookMenuOpen(false);
      lastRecordedLookupRef.current = '';
    }
  }, [explainCard.open]);

  useEffect(() => {
    if (!readerBookMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (readerBookMenuRef.current && !readerBookMenuRef.current.contains(e.target as Node)) {
        setReaderBookMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [readerBookMenuOpen]);

  useEffect(() => {
    if (!explainCard.open || !readerExplainVocabCandidate || !onToggleVocabEntry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        handleReaderBookToggle('my-favorites');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [explainCard.open, handleReaderBookToggle, onToggleVocabEntry, readerExplainVocabCandidate]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const readerPanelRef = useRef<HTMLDivElement | null>(null);
  const readerBodyWrapRef = useRef<HTMLDivElement | null>(null);
  const readerHudRef = useRef<HTMLDivElement | null>(null);
  const deckRef = useRef<HTMLDivElement | null>(null);
  const hoveredSidRef = useRef<string | null>(null);
  const hoveredRowRef = useRef<HTMLElement | null>(null);
  const explainCardRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{ startX: number; startY: number; dx: number; dy: number } | null>(null);
  const activePointerCleanupRef = useRef<(() => void) | null>(null);
  const translationsRef = useRef<Record<string, string>>({});
  const inFlightPidsRef = useRef<Set<string>>(new Set());
  const batchAbortControllersRef = useRef<Set<AbortController>>(new Set());
  const docRunSeqRef = useRef(0);
  const translateAllRef = useRef(false);
  const explainAbortRef = useRef<AbortController | null>(null);
  const cacheSaveTimerRef = useRef<number | null>(null);
  const rowRefsMap = useRef<Map<string, HTMLDivElement>>(new Map());

  const registerRow = useCallback((pid: string, el: HTMLDivElement | null) => {
    if (el) rowRefsMap.current.set(pid, el);
    else rowRefsMap.current.delete(pid);
  }, []);

  // Clean up all timers, in-flight requests, and active window pointer listeners on unmount
  useEffect(() => {
    return () => {
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
      if (cacheSaveTimerRef.current !== null) window.clearTimeout(cacheSaveTimerRef.current);
      explainAbortRef.current?.abort();
      etymAbortRef.current?.abort();
      batchAbortControllersRef.current.forEach((c) => c.abort());
      batchAbortControllersRef.current.clear();
    };
  }, []);

  // Escape key closes Deep Explain card cleanly; '/' focuses search when document is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && explainCard.open) {
        if (readerBookMenuOpen) {
          setReaderBookMenuOpen(false);
          return;
        }
        setExplainCard((prev) => ({ ...prev, open: false }));
        return;
      }
      if (!doc) return;
      const target = e.target as HTMLElement | null;
      const isTyping = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (e.key === '/' && !isTyping && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc, explainCard.open, readerBookMenuOpen]);

  // Zero-re-render O(1) row-scoped bidirectional hover highlight across both columns
  const clearHoverHighlight = useCallback(() => {
    const prevSid = hoveredSidRef.current;
    const prevRow = hoveredRowRef.current;
    if (!prevSid) return;
    hoveredSidRef.current = null;
    hoveredRowRef.current = null;
    (prevRow || deckRef.current)
      ?.querySelectorAll<HTMLElement>(`span[data-sid="${prevSid}"]`)
      .forEach((el) => el.classList.remove('doc-sent-hover'));
  }, []);

  const handleDeckMouseOver = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('span[data-sid]');
    const sid = target?.dataset.sid || null;
    if (sid === hoveredSidRef.current) return;
    if (hoveredSidRef.current) {
      (hoveredRowRef.current || deckRef.current)
        ?.querySelectorAll<HTMLElement>(`span[data-sid="${hoveredSidRef.current}"]`)
        .forEach((el) => el.classList.remove('doc-sent-hover'));
    }
    hoveredSidRef.current = sid;
    const row = target?.closest<HTMLElement>('.doc-para-row') || null;
    hoveredRowRef.current = row;
    if (sid && (row || deckRef.current)) {
      (row || deckRef.current)!
        .querySelectorAll<HTMLElement>(`span[data-sid="${sid}"]`)
        .forEach((el) => el.classList.add('doc-sent-hover'));
    }
  }, []);

  // Zero-re-render, rAF-coalesced GPU translate3d drag for the Deep Explain floating card
  const handleExplainHeaderPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('button, a')) return;
      const card = explainCardRef.current;
      if (!card) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const cardW = card.offsetWidth || explainSize.width;
      dragStateRef.current = { startX, startY, dx: 0, dy: 0 };
      card.style.willChange = 'transform';
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        const state = dragStateRef.current;
        if (!state) return;
        card.style.transform = `translate3d(${state.dx}px, ${state.dy}px, 0)`;
      };

      const onMove = (ev: PointerEvent) => {
        const state = dragStateRef.current;
        if (!state) return;
        state.dx = ev.clientX - state.startX;
        state.dy = ev.clientY - state.startY;
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        window.removeEventListener('blur', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        const state = dragStateRef.current;
        dragStateRef.current = null;
        card.style.transform = '';
        card.style.willChange = '';
        if (state && (state.dx !== 0 || state.dy !== 0)) {
          setExplainCard((prev) => ({
            ...prev,
            x: Math.max(12, Math.min(window.innerWidth - Math.min(cardW, window.innerWidth - 24) - 12, prev.x + state.dx)),
            y: Math.max(68, Math.min(window.innerHeight - 120, prev.y + state.dy)),
          }));
        }
      };
      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
      window.addEventListener('blur', onUp, { passive: true });
    },
    [explainSize.width],
  );

  // Zero-re-render edge & corner resize for Deep Explain floating card
  const handleExplainResizeStart = useCallback(
    (dir: 'e' | 'w' | 's' | 'se' | 'sw') => (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const card = explainCardRef.current;
      if (!card) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();

      const startX = e.clientX;
      const startY = e.clientY;
      const startW = card.offsetWidth || explainSize.width;
      const startH = card.offsetHeight || explainSize.height || 300;
      const origLeft = explainCard.x;
      const maxW = Math.min(720, window.innerWidth - 24);
      const maxH = Math.min(720, window.innerHeight - 24);

      let nextW = startW;
      let nextH: number | null = dir.includes('s') ? startH : explainSize.height;
      let nextLeft = origLeft;
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        card.style.width = `${nextW}px`;
        if (nextH !== null) card.style.height = `${nextH}px`;
        if (dir.includes('w')) card.style.left = `${nextLeft}px`;
      };

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dir.includes('e')) {
          const rightSpaceMax = Math.max(300, window.innerWidth - origLeft - 12);
          nextW = Math.max(300, Math.min(maxW, rightSpaceMax, Math.round(startW + dx)));
        }
        if (dir.includes('w')) {
          const leftSpaceMax = Math.max(300, startW + (origLeft - 12));
          const clampedW = Math.max(300, Math.min(maxW, leftSpaceMax, Math.round(startW - dx)));
          nextLeft = origLeft + (startW - clampedW);
          nextW = clampedW;
        }
        if (dir.includes('s')) {
          nextH = Math.max(200, Math.min(maxH, Math.round(startH + dy)));
        }
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        const finalSize = { width: nextW, height: nextH };
        setExplainSize(finalSize);
        if (dir.includes('w')) {
          setExplainCard((prev) => ({ ...prev, x: nextLeft }));
        }
        try {
          window.localStorage.setItem('lumina_explain_size_v1', JSON.stringify(finalSize));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [explainCard.x, explainSize.height, explainSize.width],
  );

  // Zero-re-render center column split resize (updates CSS variable --doc-split-left + live HUD)
  const handleSplitPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const wrap = readerBodyWrapRef.current;
    if (!wrap) return;
    if (activePointerCleanupRef.current) activePointerCleanupRef.current();
    const rect = wrap.getBoundingClientRect();
    let latestPct = splitPct;
    let rafId: number | null = null;

    const flush = () => {
      rafId = null;
      wrap.style.setProperty('--doc-split-left', `${latestPct.toFixed(2)}%`);
      if (readerHudRef.current) {
        const leftInt = Math.round(latestPct);
        readerHudRef.current.textContent = `${leftInt}% / ${100 - leftInt}%`;
        readerHudRef.current.style.opacity = '1';
      }
    };

    const onMove = (ev: PointerEvent) => {
      const raw = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * 100;
      latestPct = Math.max(25, Math.min(75, raw));
      if (rafId === null) rafId = window.requestAnimationFrame(flush);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      activePointerCleanupRef.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (readerHudRef.current) readerHudRef.current.style.opacity = '0';
      const rounded = Math.round(latestPct * 10) / 10;
      setSplitPct(rounded);
      try {
        window.localStorage.setItem('lumina_reader_split_v1', String(rounded));
      } catch {
        // ignore
      }
    };

    activePointerCleanupRef.current = onUp;
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
  }, [splitPct]);

  // Embedded mode bottom height resize handle
  const handleEmbedHeightResize = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const deckEl = deckRef.current;
    if (!deckEl) return;
    if (activePointerCleanupRef.current) activePointerCleanupRef.current();
    const startY = e.clientY;
    const startH = deckEl.offsetHeight || embedHeight;
    let nextH = startH;
    let rafId: number | null = null;

    const flush = () => {
      rafId = null;
      deckEl.style.maxHeight = `${nextH}px`;
      deckEl.style.height = `${nextH}px`;
      if (readerHudRef.current) {
        readerHudRef.current.textContent = `高度 ${nextH}px`;
        readerHudRef.current.style.opacity = '1';
      }
    };

    const onMove = (ev: PointerEvent) => {
      nextH = Math.max(360, Math.min(980, Math.round(startH + (ev.clientY - startY))));
      if (rafId === null) rafId = window.requestAnimationFrame(flush);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      activePointerCleanupRef.current = null;
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      if (readerHudRef.current) readerHudRef.current.style.opacity = '0';
      setEmbedHeight(nextH);
      try {
        window.localStorage.setItem('lumina_reader_height_v1', String(nextH));
      } catch {
        // ignore
      }
    };

    activePointerCleanupRef.current = onUp;
    window.addEventListener('pointermove', onMove, { passive: true });
    window.addEventListener('pointerup', onUp, { passive: true });
    window.addEventListener('pointercancel', onUp, { passive: true });
  }, [embedHeight]);

  // Floating bilingual window drag (header)
  const handleFloatDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!floatingMode) return;
      if ((e.target as HTMLElement).closest('button, a, select, input')) return;
      const panel = readerPanelRef.current;
      if (!panel) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();
      e.preventDefault();

      const startX = e.clientX;
      const startY = e.clientY;
      const origX = floatRect.x;
      const origY = floatRect.y;
      let nextX = origX;
      let nextY = origY;
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        panel.style.left = `${nextX}px`;
        panel.style.top = `${nextY}px`;
      };

      const onMove = (ev: PointerEvent) => {
        const w = panel.offsetWidth || floatRect.width;
        const h = panel.offsetHeight || floatRect.height;
        nextX = Math.max(8, Math.min(window.innerWidth - Math.min(w, window.innerWidth - 16) - 8, origX + (ev.clientX - startX)));
        nextY = Math.max(8, Math.min(window.innerHeight - Math.min(h, window.innerHeight - 16) - 8, origY + (ev.clientY - startY)));
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        const updated = { ...floatRect, x: nextX, y: nextY };
        setFloatRect(updated);
        try {
          window.localStorage.setItem('lumina_reader_float_v1', JSON.stringify(updated));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [floatRect, floatingMode],
  );

  // Floating bilingual window edge & corner resize
  const handleFloatResizeStart = useCallback(
    (dir: 'e' | 'w' | 's' | 'se' | 'sw') => (e: React.PointerEvent<HTMLDivElement>) => {
      if (!floatingMode) return;
      e.preventDefault();
      e.stopPropagation();
      const panel = readerPanelRef.current;
      if (!panel) return;
      if (activePointerCleanupRef.current) activePointerCleanupRef.current();

      const startX = e.clientX;
      const startY = e.clientY;
      const orig = { ...floatRect };
      const maxW = window.innerWidth - 20;
      const maxH = window.innerHeight - 20;

      let next = { ...orig };
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        panel.style.left = `${next.x}px`;
        panel.style.width = `${next.width}px`;
        panel.style.height = `${next.height}px`;
        if (readerHudRef.current) {
          readerHudRef.current.textContent = `${next.width} × ${next.height}`;
          readerHudRef.current.style.opacity = '1';
        }
      };

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (dir.includes('e')) {
          next.width = Math.max(540, Math.min(maxW - orig.x, Math.round(orig.width + dx)));
        }
        if (dir.includes('w')) {
          const leftSpaceMax = Math.max(540, orig.x + orig.width - 10);
          const clampedW = Math.max(540, Math.min(leftSpaceMax, Math.round(orig.width - dx)));
          next.x = orig.x + (orig.width - clampedW);
          next.width = clampedW;
        }
        if (dir.includes('s')) {
          next.height = Math.max(360, Math.min(maxH - orig.y, Math.round(orig.height + dy)));
        }
        if (rafId === null) rafId = window.requestAnimationFrame(flush);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        activePointerCleanupRef.current = null;
        if (rafId !== null) window.cancelAnimationFrame(rafId);
        if (readerHudRef.current) readerHudRef.current.style.opacity = '0';
        setFloatRect(next);
        try {
          window.localStorage.setItem('lumina_reader_float_v1', JSON.stringify(next));
        } catch {
          // ignore
        }
      };

      activePointerCleanupRef.current = onUp;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', onUp, { passive: true });
      window.addEventListener('pointercancel', onUp, { passive: true });
    },
    [floatRect, floatingMode],
  );

  useEffect(() => {
    translationsRef.current = translations;
  }, [translations]);

  const activeModel = useMemo(() => {
    if (config.provider === 'gemini') return config.geminiModel;
    if (config.provider === 'deepseek') return config.deepseekModel;
    if (config.provider === 'qwen') return config.qwenModel;
    if (config.provider === 'bing') return 'bing-web-free';
    if (config.provider === 'google') return 'google-gtx-free';
    return config.youdaoDomain;
  }, [config.deepseekModel, config.geminiModel, config.provider, config.qwenModel, config.youdaoDomain]);

  const activeEndpoint = useMemo(() => {
    if (config.provider === 'gemini') return config.geminiEndpoint;
    if (config.provider === 'deepseek') return config.deepseekEndpoint;
    if (config.provider === 'qwen') return config.qwenEndpoint;
    if (config.provider === 'bing') return 'https://www.bing.com/translator';
    if (config.provider === 'google') return 'https://translate.googleapis.com';
    return config.youdaoEndpoint;
  }, [config.deepseekEndpoint, config.geminiEndpoint, config.provider, config.qwenEndpoint, config.youdaoEndpoint]);

  const docCacheKey = useMemo(() => {
    if (!doc) return '';
    return `${doc.id}|${config.provider}|${activeModel}|${config.targetLang}|${config.style}`;
  }, [activeModel, config.provider, config.style, config.targetLang, doc]);

  // O(1) paragraph & sentence lookup indexes for large documents
  const paragraphById = useMemo(() => {
    const map = new Map<string, DocParagraph>();
    if (!doc) return map;
    for (const p of doc.paragraphs) map.set(p.id, p);
    return map;
  }, [doc]);

  const sentenceIndex = useMemo(() => {
    const map = new Map<string, { text: string; paragraphId: string }>();
    if (!doc) return map;
    for (const p of doc.paragraphs) {
      for (const s of p.sentences) {
        map.set(s.id, { text: s.text, paragraphId: p.id });
      }
    }
    return map;
  }, [doc]);

  const orderedSentenceIds = useMemo(() => {
    if (!doc) return [] as string[];
    const list: string[] = [];
    for (const p of doc.paragraphs) {
      for (const s of p.sentences) list.push(s.id);
    }
    return list;
  }, [doc]);

  // Fast deferred client-side live search across both Source & Translation paragraphs (60fps on long PDFs)
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const filteredParagraphs = useMemo(() => {
    if (!doc) return [] as DocParagraph[];
    const q = deferredSearchQuery.trim().toLowerCase();
    if (!q) return doc.paragraphs;
    return doc.paragraphs.filter((p) => {
      if (p.text.toLowerCase().includes(q)) return true;
      return p.sentences.some((s) => (translations[s.id] || '').toLowerCase().includes(q));
    });
  }, [doc, deferredSearchQuery, translations]);

  // ArrowUp / ArrowDown sentence-by-sentence keyboard stepping when a sentence is active
  useEffect(() => {
    if (!doc || activeSids.length === 0 || orderedSentenceIds.length === 0) return;
    const onArrow = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      const curIdx = orderedSentenceIds.indexOf(activeSids[0]);
      if (curIdx === -1) return;
      const nextIdx = e.key === 'ArrowDown' ? Math.min(orderedSentenceIds.length - 1, curIdx + 1) : Math.max(0, curIdx - 1);
      if (nextIdx === curIdx) return;
      e.preventDefault();
      const nextSid = orderedSentenceIds[nextIdx];
      setActiveSids([nextSid]);
      setSpotlightMap(null);
      const nextEl = deckRef.current?.querySelector<HTMLElement>(`span[data-sid="${nextSid}"]`);
      nextEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    };
    window.addEventListener('keydown', onArrow);
    return () => window.removeEventListener('keydown', onArrow);
  }, [activeSids, doc, orderedSentenceIds]);

  const translatedCount = useMemo(() => {
    if (!doc) return 0;
    let n = 0;
    for (const p of doc.paragraphs) {
      for (const s of p.sentences) {
        if (translations[s.id]) n++;
      }
    }
    return n;
  }, [doc, translations]);

  const progressPct = doc && doc.sentenceCount > 0 ? Math.round((translatedCount / doc.sentenceCount) * 100) : 0;

  // Export aligned bilingual document as clean Markdown
  const handleExportBilingualMarkdown = useCallback(() => {
    if (!doc) return;
    const lines: string[] = [`# ${doc.fileName} (双语对照)`, ''];
    for (const p of doc.paragraphs) {
      const src = p.sentences.map((s) => s.text).join(' ');
      const tgt = p.sentences.map((s) => translationsRef.current[s.id] || '').filter(Boolean).join(' ');
      if (p.kind === 'heading') {
        lines.push(`## ${src}`);
        if (tgt) lines.push(`### ${tgt}`);
      } else {
        lines.push(src);
        if (tgt) lines.push(`> ${tgt}`);
      }
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const baseName = doc.fileName.replace(/\.[^.]+$/, '');
    a.download = `${baseName}-bilingual.md`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    window.setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 10_000);
  }, [doc]);

  // Debounced persist to IndexedDB
  const scheduleSaveCache = useCallback(
    (key: string, nextMap: Record<string, string>) => {
      if (!key) return;
      if (cacheSaveTimerRef.current) window.clearTimeout(cacheSaveTimerRef.current);
      cacheSaveTimerRef.current = window.setTimeout(() => {
        cacheSaveTimerRef.current = null;
        saveCachedDocTranslations(key, nextMap);
      }, 350);
    },
    [],
  );

  // Translate one paragraph via /api/translate-batch (abort-safe & sequence-guarded against stale switches)
  const translateParagraph = useCallback(
    async (paragraph: DocParagraph, cacheKeyForRun: string, expectedRunSeq: number) => {
      if (expectedRunSeq !== docRunSeqRef.current) return;
      const missing = paragraph.sentences.filter((s) => !translationsRef.current[s.id]);
      if (missing.length === 0) return;
      if (inFlightPidsRef.current.has(paragraph.id)) return;

      inFlightPidsRef.current.add(paragraph.id);
      setTranslatingPids((prev) => new Set(prev).add(paragraph.id));
      const controller = new AbortController();
      batchAbortControllersRef.current.add(controller);

      try {
        // Chunk large paragraphs into groups of up to 12 sentences for crisp alignment & fast response
        const chunkSize = 12;
        for (let i = 0; i < missing.length; i += chunkSize) {
          if (expectedRunSeq !== docRunSeqRef.current || controller.signal.aborted) return;
          const chunk = missing.slice(i, i + chunkSize);
          const res = await fetch('/api/translate-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              items: chunk.map((s) => ({ id: s.id, text: s.text })),
              provider: config.provider,
              model: activeModel,
              endpoint: activeEndpoint,
              deepseekThinking: config.deepseekThinking,
              qwenThinking: config.qwenThinking,
              targetLang: config.targetLang,
              style: config.style,
            }),
          });
          if (expectedRunSeq !== docRunSeqRef.current) return;
          const data = await res.json();
          if (expectedRunSeq !== docRunSeqRef.current) return;
          if (!res.ok) {
            setBatchError(data.error || '段落翻译失败，请检查模型配置');
            return;
          }
          if (data.fallbackNotice) {
            setAutoFallbackNote(data.fallbackNotice);
          } else if (data.autoFallback) {
            const actualProvider = (data.fallbackTo || data.provider || 'deepseek') as ProviderId;
            setAutoFallbackNote(
              `网页预览未配置 ${PROVIDER_LABELS[data.autoFallback as ProviderId] || data.autoFallback} 密钥，已自动切换 ${PROVIDER_LABELS[actualProvider] || actualProvider} 实时演示（也可直接切换免 Key 的必应/Google 翻译）。`,
            );
          }
          const incoming = (data.results || {}) as Record<string, string>;
          setTranslations((prev) => {
            if (expectedRunSeq !== docRunSeqRef.current) return prev;
            const merged = { ...prev, ...incoming };
            translationsRef.current = merged;
            if (!data.fallbackNotice) {
              scheduleSaveCache(cacheKeyForRun, merged);
            }
            return merged;
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (expectedRunSeq === docRunSeqRef.current) {
          setBatchError('网络请求异常，请重试。');
        }
      } finally {
        batchAbortControllersRef.current.delete(controller);
        if (expectedRunSeq === docRunSeqRef.current) {
          inFlightPidsRef.current.delete(paragraph.id);
          setTranslatingPids((prev) => {
            const next = new Set(prev);
            next.delete(paragraph.id);
            return next;
          });
        }
      }
    },
    [
      activeEndpoint,
      activeModel,
      config.deepseekThinking,
      config.provider,
      config.qwenThinking,
      config.style,
      config.targetLang,
      scheduleSaveCache,
    ],
  );

  // Load IndexedDB cache whenever document or model/lang changes, aborting all stale in-flight fetches
  useEffect(() => {
    if (!doc || !docCacheKey) return;
    const runSeq = ++docRunSeqRef.current;
    batchAbortControllersRef.current.forEach((c) => c.abort());
    batchAbortControllersRef.current.clear();
    if (cacheSaveTimerRef.current !== null) {
      window.clearTimeout(cacheSaveTimerRef.current);
      cacheSaveTimerRef.current = null;
    }

    let cancelled = false;
    setBatchError(null);
    setAutoFallbackNote(null);
    setTranslateAllActive(false);
    translateAllRef.current = false;
    inFlightPidsRef.current.clear();
    setTranslatingPids(new Set());

    loadCachedDocTranslations(docCacheKey).then((cached) => {
      if (cancelled || runSeq !== docRunSeqRef.current) return;
      translationsRef.current = cached;
      setTranslations(cached);
      // Immediately prioritize first 3 paragraphs for instant first-screen rendering
      const initial = doc.paragraphs.slice(0, 3);
      initial.forEach((p) => {
        if (p.sentences.some((s) => !cached[s.id])) {
          void translateParagraph(p, docCacheKey, runSeq);
        }
      });
    });

    return () => {
      cancelled = true;
    };
  }, [doc, docCacheKey, translateParagraph]);

  // Viewport-priority IntersectionObserver: O(1) Map lookup translates paragraphs as user scrolls
  useEffect(() => {
    if (!doc || !docCacheKey) return;
    const runSeq = docRunSeqRef.current;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const pid = (entry.target as HTMLElement).dataset.pid;
          if (!pid) continue;
          const para = paragraphById.get(pid);
          if (para && para.sentences.some((s) => !translationsRef.current[s.id])) {
            void translateParagraph(para, docCacheKey, runSeq);
          }
        }
      },
      { rootMargin: '260px 0px' },
    );

    rowRefsMap.current.forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, [doc, docCacheKey, filteredParagraphs.length, paragraphById, translateParagraph]);

  // "Translate All" worker with concurrency 3
  const handleToggleTranslateAll = useCallback(async () => {
    if (!doc || !docCacheKey) return;
    if (translateAllRef.current) {
      translateAllRef.current = false;
      setTranslateAllActive(false);
      return;
    }
    translateAllRef.current = true;
    setTranslateAllActive(true);
    setBatchError(null);

    const runSeq = docRunSeqRef.current;
    const queue = doc.paragraphs.filter((p) => p.sentences.some((s) => !translationsRef.current[s.id]));
    let cursor = 0;
    const workers = Array.from({ length: 3 }, async () => {
      while (translateAllRef.current && runSeq === docRunSeqRef.current && cursor < queue.length) {
        const para = queue[cursor++];
        await translateParagraph(para, docCacheKey, runSeq);
      }
    });
    await Promise.all(workers);
    if (runSeq === docRunSeqRef.current) {
      translateAllRef.current = false;
      setTranslateAllActive(false);
    }
  }, [doc, docCacheKey, translateParagraph]);

  const handleLoadFile = useCallback(
    async (file: File) => {
      setParsing(true);
      setParseError(null);
      setParseProgress(`正在解析 ${file.name}…`);
      setActiveSids([]);
      setSpotlightMap(null);
      setExplainTrail([]);
      setExplainCard((c) => ({ ...c, open: false }));

      try {
        const parsed = await parseUploadedFile(file, (page, total) => {
          setParseProgress(`正在解析 PDF 第 ${page} / ${total} 页…`);
        });
        setDoc(parsed);
        // Smart default translation direction based on document language
        const suggestedTarget = parsed.detectedLang === 'zh-CN' ? 'en-US' : 'zh-CN';
        if (suggestedTarget !== config.targetLang) {
          onConfigChange({ targetLang: suggestedTarget });
        }
      } catch (err) {
        setParseError(err instanceof Error ? err.message : '文档解析失败，请检查文件格式。');
      } finally {
        setParsing(false);
        setParseProgress('');
      }
    },
    [config.targetLang, onConfigChange],
  );

  const handleLoadSample = useCallback(() => {
    setParseError(null);
    setActiveSids([]);
    setSpotlightMap(null);
    setExplainTrail([]);
    setExplainCard((c) => ({ ...c, open: false }));
    const sample = parsePlainText(SAMPLE_DOC_TEXT, 'Bilingual-Reading-Interfaces-Paper.txt', SAMPLE_DOC_TEXT.length);
    setDoc(sample);
    if (config.targetLang !== 'zh-CN') {
      onConfigChange({ targetLang: 'zh-CN' });
    }
  }, [config.targetLang, onConfigChange]);

  const runDeepExplain = useCallback(
    async (params: {
      selectedText: string;
      side: 'source' | 'target';
      sentenceId: string;
      sentenceText: string;
      pairedSentenceText: string;
      x: number;
      y: number;
      standaloneWord?: boolean;
      keepPosition?: boolean;
    }) => {
      explainAbortRef.current?.abort();
      etymAbortRef.current?.abort();
      setEtymologyLoading(false);
      const controller = new AbortController();
      explainAbortRef.current = controller;

      // Clamp popover coordinates cleanly inside viewport using user's persisted explainSize
      const cardW = Math.min(explainSize.width || 376, window.innerWidth - 24);
      const cardH = Math.min(explainSize.height || 340, window.innerHeight - 96);
      const clampedX = params.keepPosition
        ? params.x
        : Math.max(16, Math.min(window.innerWidth - cardW - 16, params.x - cardW / 2));
      const clampedY = params.keepPosition
        ? params.y
        : Math.max(80, Math.min(window.innerHeight - cardH - 16, params.y + 14));

      setExplainCard({
        open: true,
        x: clampedX,
        y: clampedY,
        selectedText: params.selectedText,
        side: params.side,
        sentenceId: params.sentenceId,
        sentenceText: params.sentenceText,
        pairedSentenceText: params.pairedSentenceText,
        standaloneWord: Boolean(params.standaloneWord),
        loading: true,
        error: null,
        data: null,
      });

      try {
        const res = await fetch('/api/explain', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            selectedText: params.selectedText,
            side: params.side,
            sentenceText: params.sentenceText,
            pairedSentenceText: params.pairedSentenceText,
            includeEtymology: etymologyExpandedRef.current,
            standaloneWord: Boolean(params.standaloneWord),
            provider: config.provider,
            model: activeModel,
            endpoint: activeEndpoint,
            deepseekThinking: config.deepseekThinking,
            qwenThinking: config.qwenThinking,
          }),
        });
        const data = (await res.json()) as DeepExplainResult & { error?: string };
        if (!res.ok) {
          setExplainCard((prev) => ({ ...prev, loading: false, error: data.error || '深度解析失败' }));
          return;
        }
        setExplainCard((prev) => ({ ...prev, loading: false, data }));
        // Apply word-level spotlight on the OPPOSITE side for contextual selections!
        if (!params.standaloneWord && data.alignedSpan && params.sentenceId) {
          setSpotlightMap({
            targetSide: params.side === 'target' ? 'source' : 'target',
            sid: params.sentenceId,
            phrase: data.alignedSpan,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setExplainCard((prev) => ({ ...prev, loading: false, error: '网络请求异常，请重试。' }));
      }
    },
    [activeEndpoint, activeModel, config.deepseekThinking, config.provider, config.qwenThinking, explainSize.height, explainSize.width],
  );

  const handleToggleExplainEtymology = useCallback(async () => {
    const next = !etymologyExpandedRef.current;
    etymologyExpandedRef.current = next;
    setEtymologyExpanded(next);
    saveEtymologyExpandedPref(next);

    if (!next) return;
    const data = explainCard.data;
    if (!data || data.etymology !== null && data.etymology !== undefined) return;
    const lookupWord =
      data.lookupWord ||
      extractLookupEnglishWord(explainCard.selectedText) ||
      extractLookupEnglishWord(data.alignedSpan) ||
      extractLookupEnglishWord(data.speakText);
    if (!lookupWord || !isWordEtymologyEligible(lookupWord)) return;

    etymAbortRef.current?.abort();
    const controller = new AbortController();
    etymAbortRef.current = controller;
    setEtymologyLoading(true);
    try {
      const res = await fetch('/api/word-insights', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          word: lookupWord,
          includeEtymology: true,
          provider: config.provider,
          model: activeModel,
          endpoint: activeEndpoint,
        }),
      });
      if (!res.ok) return;
      const insights = (await res.json()) as {
        phoneticUk?: string;
        phoneticUs?: string;
        etymology?: WordEtymology | null;
      };
      setExplainCard((prev) => {
        if (!prev.data) return prev;
        const currentWord = (
          prev.data.lookupWord ||
          extractLookupEnglishWord(prev.selectedText) ||
          extractLookupEnglishWord(prev.data.alignedSpan) ||
          extractLookupEnglishWord(prev.data.speakText) ||
          ''
        ).toLowerCase();
        if (currentWord && currentWord !== lookupWord.toLowerCase()) return prev;
        return {
          ...prev,
          data: {
            ...prev.data,
            phoneticUk: prev.data.phoneticUk || insights.phoneticUk || '',
            phoneticUs: prev.data.phoneticUs || insights.phoneticUs || '',
            etymology: insights.etymology ?? null,
          },
        };
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
    } finally {
      setEtymologyLoading(false);
    }
  }, [activeEndpoint, activeModel, config.provider, explainCard.data, explainCard.selectedText]);

  const handleJumpExplainCognate = useCallback(
    (cognateWord: string) => {
      if (!cognateWord) return;
      setExplainTrail((prev) => [
        ...prev.slice(-9),
        {
          selectedText: explainCard.selectedText,
          side: explainCard.side,
          sentenceId: explainCard.sentenceId,
          sentenceText: explainCard.sentenceText,
          pairedSentenceText: explainCard.pairedSentenceText,
          standaloneWord: explainCard.standaloneWord,
        },
      ]);
      void runDeepExplain({
        selectedText: cognateWord,
        side: 'source',
        sentenceId: explainCard.sentenceId,
        sentenceText: explainCard.sentenceText,
        pairedSentenceText: explainCard.pairedSentenceText,
        x: explainCard.x,
        y: explainCard.y,
        standaloneWord: true,
        keepPosition: true,
      });
    },
    [
      explainCard.pairedSentenceText,
      explainCard.selectedText,
      explainCard.sentenceId,
      explainCard.sentenceText,
      explainCard.side,
      explainCard.standaloneWord,
      explainCard.x,
      explainCard.y,
      runDeepExplain,
    ],
  );

  const handleBackExplainTrail = useCallback(() => {
    const prev = explainTrailRef.current;
    if (prev.length === 0) return;
    const target = prev[prev.length - 1];
    const next = prev.slice(0, -1);
    explainTrailRef.current = next;
    setExplainTrail(next);
    void runDeepExplain({
      ...target,
      x: explainCard.x,
      y: explainCard.y,
      keepPosition: true,
    });
  }, [explainCard.x, explainCard.y, runDeepExplain]);

  // Alt+ArrowLeft navigates back in cognate explain trail while card is open
  useEffect(() => {
    if (!explainCard.open || explainTrail.length === 0) return;
    const onAltBack = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handleBackExplainTrail();
      }
    };
    window.addEventListener('keydown', onAltBack);
    return () => window.removeEventListener('keydown', onAltBack);
  }, [explainCard.open, explainTrail.length, handleBackExplainTrail]);

  // Handle selection inside either Left (source) or Right (target) column
  const handleDeckMouseUp = useCallback(() => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const selectedText = sel.toString().trim();
    if (!selectedText || selectedText.length > 360) return;

    const { ids, side } = getSelectedSentenceIds(sel, deckRef.current);
    if (ids.length === 0 || !side) return;

    setActiveSids(ids);
    const primarySid = ids[0];

    // Smoothly ensure the opposite side counterpart sentence is visible
    const oppositeSide = side === 'source' ? 'target' : 'source';
    const oppositeEl = deckRef.current?.querySelector<HTMLElement>(
      `span[data-sid="${primarySid}"][data-side="${oppositeSide}"]`,
    );
    oppositeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    const range = sel.getRangeAt(0);
    const rect = range.getBoundingClientRect();
    const srcSentence = sentenceIndex.get(primarySid)?.text || '';
    const tgtSentence = translationsRef.current[primarySid] || '';

    // Always trigger contextual deep explain + opposite word highlight when selecting in right column
    // or selecting a short word/phrase (<= 60 chars) in left column
    if (side === 'target' || selectedText.length <= 60) {
      setExplainTrail([]);
      void runDeepExplain({
        selectedText,
        side,
        sentenceId: primarySid,
        sentenceText: side === 'target' ? tgtSentence : srcSentence,
        pairedSentenceText: side === 'target' ? srcSentence : tgtSentence,
        x: rect.left + rect.width / 2,
        y: rect.bottom,
      });
    }
  }, [runDeepExplain, sentenceIndex]);

  const handleSentenceClick = useCallback((sid: string, side: 'source' | 'target') => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    setActiveSids([sid]);
    setSpotlightMap(null);
    const oppositeSide = side === 'source' ? 'target' : 'source';
    const oppositeEl = deckRef.current?.querySelector<HTMLElement>(
      `span[data-sid="${sid}"][data-side="${oppositeSide}"]`,
    );
    oppositeEl?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setIsDragging(false);
      const file = e.dataTransfer.files?.[0];
      if (file) void handleLoadFile(file);
    },
    [handleLoadFile],
  );

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget === e.target) setIsDragging(false);
  }, []);

  const formatSize = (bytes: number) => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  // Gentle 2° 3D tilt + spotlight ONLY on decorative empty dropzone; zero tilt once a document is open for reading
  const dropzoneSpotlight = useSpotlightPointer<HTMLDivElement>({ tiltDeg: 2.0 });

  return (
    <section
      id="reader"
      className="py-16 lg:py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
          <div>
            <h2 className="font-display text-2xl sm:text-[28px] font-semibold tracking-[-0.03em] text-slate-950 dark:text-white">
              文档双语对照精读工作台
            </h2>
            <p className="mt-2 text-[14px] text-slate-600 dark:text-slate-300 max-w-2xl leading-relaxed">
              拖入 PDF、Word (.docx) 或 TXT 文件，左侧原文与右侧译文按句严格对齐。任选一侧自动高亮对面对应句词，在右侧译文划词即可弹出语境深度精讲与双语语音。
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.txt,.md,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleLoadFile(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={handleLoadSample}
              className="liquid-btn-glass px-3.5 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
              载入演示文档
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="liquid-btn-primary px-4 py-2 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileUp className="w-3.5 h-3.5" />
              {doc ? '更换文档' : '导入 PDF / Word / TXT'}
            </button>
          </div>
        </div>

        {/* Main Bilingual Reader Deck (Embedded OR Floating Movable/Resizable Window) */}
        <div
          ref={readerPanelRef}
          onPointerMove={!doc ? dropzoneSpotlight.onPointerMove : undefined}
          onPointerLeave={!doc ? dropzoneSpotlight.onPointerLeave : undefined}
          style={
            floatingMode && doc
              ? {
                  left: `${floatRect.x}px`,
                  top: `${floatRect.y}px`,
                  width: `${floatRect.width}px`,
                  height: `${floatRect.height}px`,
                }
              : undefined
          }
          className={`${
            floatingMode && doc
              ? 'crystal-popover fixed z-40 flex flex-col max-w-[calc(100vw-20px)] max-h-[calc(100vh-20px)]'
              : 'crystal-panel relative'
          } rounded-[26px] transition-shadow duration-200 overflow-hidden ${
            isDragging ? 'ring-2 ring-[#0071e3]/70 dark:ring-[#4ea5ff]/70' : ''
          }`}
        >
          {!doc && <SpotlightOverlay />}
          <BorderBeamOverlay active={isDragging || parsing} />

          {/* Full-deck Drag Overlay */}
          {isDragging && (
            <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-sky-500/12 dark:bg-sky-400/16 backdrop-blur-xl pointer-events-none">
              <div className="w-14 h-14 rounded-2xl bg-white/85 dark:bg-slate-900/85 border border-white/80 dark:border-white/20 flex items-center justify-center shadow-lg mb-3">
                <FileUp className="w-7 h-7 text-[#0071e3] dark:text-[#4ea5ff]" />
              </div>
              <p className="text-base font-semibold text-slate-900 dark:text-white">
                松开鼠标，立即解析并开启双语对照精读
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1">
                纯本地解析 PDF · Word (.docx) · TXT / Markdown，零上传隐私泄露
              </p>
            </div>
          )}

          {!doc ? (
            /* Empty Dropzone */
            <div
              onClick={() => fileInputRef.current?.click()}
              className="p-10 sm:p-14 flex flex-col items-center justify-center text-center cursor-pointer group"
            >
              <div className="w-16 h-16 rounded-2xl liquid-well flex items-center justify-center mb-4 group-hover:scale-105 transition-transform">
                {parsing ? (
                  <Loader2 className="w-7 h-7 text-[#0071e3] dark:text-[#4ea5ff] animate-spin" />
                ) : (
                  <FileText className="w-7 h-7 text-[#0071e3] dark:text-[#4ea5ff]" />
                )}
              </div>
              <h3 className="text-[17px] font-semibold text-slate-900 dark:text-white">
                {parsing ? parseProgress || '正在解析文档…' : '将 PDF、Word (.docx) 或 TXT 文件拖拽至此'}
              </h3>
              <p className="mt-2 text-[13px] text-slate-600 dark:text-slate-300 max-w-lg leading-relaxed">
                支持中英文文档离线解析、PDF 智能断行修复、按句双栏对齐与本地 IndexedDB 缓存。点击右上角「载入演示文档」也可立即体验右侧划词深度精讲与双语语音。
              </p>
              {parseError && (
                <div className="mt-4 px-4 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-600 dark:text-rose-300">
                  {parseError}
                </div>
              )}
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span>PDF 智能段落重排</span>
                <span aria-hidden="true">·</span>
                <span>DOCX 标题与正文提取</span>
                <span aria-hidden="true">·</span>
                <span>TXT 自动识别 UTF-8 / GBK</span>
                <span aria-hidden="true">·</span>
                <span>左右双向高亮与右侧精讲语音</span>
              </div>
            </div>
          ) : (
            /* Loaded Side-by-Side Bilingual Reader */
            <div className={floatingMode ? 'flex flex-col flex-1 min-h-0' : ''}>
              {/* Reader Glass Toolbar (draggable when in Floating Window Mode) */}
              <div
                onPointerDown={handleFloatDragStart}
                title={floatingMode ? '按住拖动悬浮对照窗口位置' : undefined}
                className={`px-5 py-3.5 border-b border-slate-900/[0.07] dark:border-white/[0.09] flex flex-wrap items-center justify-between gap-3 bg-white/40 dark:bg-white/[0.02] shrink-0 ${
                  floatingMode ? 'cursor-grab active:cursor-grabbing select-none' : ''
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl liquid-well flex items-center justify-center shrink-0">
                    <FileText className="w-4 h-4 text-[#0071e3] dark:text-[#4ea5ff]" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-[13.5px] font-semibold text-slate-900 dark:text-white truncate max-w-[240px] sm:max-w-[340px]">
                        {doc.fileName}
                      </span>
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-semibold uppercase tracking-wide bg-sky-500/12 text-[#0071e3] dark:text-[#4ea5ff]">
                        {doc.format}
                      </span>
                    </div>
                    <p className="text-[11.5px] text-slate-500 dark:text-slate-400 tabular-nums">
                      {doc.paragraphs.length} 段 · {doc.sentenceCount} 句 · {formatSize(doc.fileSize)}
                      {doc.format === 'pdf' ? ` · ${doc.pageCount} 页` : ''}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Live Bilingual Search */}
                  <div className="relative flex items-center">
                    <Search className="w-3.5 h-3.5 text-slate-400 pointer-events-none absolute left-2.5" aria-hidden="true" />
                    <input
                      ref={searchInputRef}
                      type="text"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="检索原/译文 (/)"
                      aria-label="检索原文或译文内容"
                      className="liquid-input pl-7 pr-6 py-1.5 rounded-xl text-xs text-slate-800 dark:text-slate-100 w-36 focus:w-48 transition-[width] duration-200"
                    />
                    {searchQuery && (
                      <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        aria-label="清除搜索"
                        className="absolute right-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {/* Export Bilingual Markdown */}
                  <button
                    type="button"
                    onClick={handleExportBilingualMarkdown}
                    className="liquid-btn-glass px-3 py-1.5 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                    title="导出当前双语对照文档为 Markdown"
                  >
                    <Download className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                    导出对照
                  </button>

                  {/* Floating Movable/Resizable Window Mode Toggle */}
                  <button
                    type="button"
                    onClick={() => setFloatingMode((v) => !v)}
                    className={`liquid-btn-glass px-3 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                      floatingMode ? 'text-[#0071e3] dark:text-[#4ea5ff]' : 'text-slate-700 dark:text-slate-200'
                    }`}
                    title={floatingMode ? '还原嵌入页面模式' : '切换为可自由拖动和缩放的悬浮窗口'}
                  >
                    {floatingMode ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
                    {floatingMode ? '还原嵌入' : '悬浮窗口'}
                  </button>

                  {/* Direction Toggle */}
                  <button
                    type="button"
                    onClick={() =>
                      onConfigChange({ targetLang: config.targetLang.startsWith('zh') ? 'en-US' : 'zh-CN' })
                    }
                    className="liquid-btn-glass px-3 py-1.5 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                    title="切换文档翻译方向"
                  >
                    <ArrowLeftRight className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#4ea5ff]" />
                    {config.targetLang.startsWith('zh') ? '英译中' : '中译英'}
                  </button>

                  {/* Grouped Provider Selector (Compact, zero-overflow for 6 engines) */}
                  <select
                    value={config.provider}
                    onChange={(e) => onConfigChange({ provider: e.target.value as ProviderId })}
                    aria-label="选择文档翻译引擎"
                    title="切换文档翻译引擎"
                    className="liquid-input px-2.5 py-1.5 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 cursor-pointer"
                  >
                    <optgroup label="免配置免费（免 Key）">
                      <option value="bing" className="bg-white dark:bg-slate-900">必应翻译（免费）</option>
                      <option value="google" className="bg-white dark:bg-slate-900">Google 翻译（免费）</option>
                    </optgroup>
                    <optgroup label="AI 大模型与词典">
                      <option value="deepseek" className="bg-white dark:bg-slate-900">DeepSeek</option>
                      <option value="youdao" className="bg-white dark:bg-slate-900">有道翻译</option>
                      <option value="gemini" className="bg-white dark:bg-slate-900">Gemini</option>
                      <option value="qwen" className="bg-white dark:bg-slate-900">通义千问 Qwen</option>
                    </optgroup>
                  </select>

                  {/* Translate All / Pause */}
                  <button
                    type="button"
                    onClick={handleToggleTranslateAll}
                    className="liquid-btn-primary px-3.5 py-1.5 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer tabular-nums whitespace-nowrap shrink-0"
                  >
                    {translateAllActive ? (
                      <>
                        <Pause className="w-3.5 h-3.5" />
                        暂停 ({progressPct}%)
                      </>
                    ) : progressPct >= 100 ? (
                      <>
                        <Languages className="w-3.5 h-3.5" />
                        已全部对齐 (100%)
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        翻译全文 ({progressPct}%)
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Progress hairline */}
              <div className="h-[2.5px] w-full shrink-0 bg-slate-900/[0.04] dark:bg-white/[0.05] overflow-hidden">
                <div
                  className="h-full bg-gradient-to-r from-[#0071e3] via-[#38bdf8] to-[#6366f1] transition-[width] duration-300"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              {(autoFallbackNote || batchError) && (
                <div className="px-5 py-2 shrink-0 border-b border-slate-900/[0.06] dark:border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-xs bg-sky-500/[0.05] dark:bg-sky-400/[0.08]">
                  <span className={batchError ? 'text-rose-600 dark:text-rose-300' : 'text-slate-600 dark:text-slate-300'}>
                    {batchError || autoFallbackNote}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setBatchError(null);
                      setAutoFallbackNote(null);
                    }}
                    className="text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {/* Split Body Wrapper (CSS var --doc-split-left drives both headers & all rows at 120fps) */}
              <div
                ref={readerBodyWrapRef}
                style={{ ['--doc-split-left' as string]: `${splitPct}%` }}
                className={`relative ${floatingMode ? 'flex flex-col flex-1 min-h-0' : ''}`}
              >
                {/* Draggable Center Column Split Handle (Desktop) */}
                <div
                  onPointerDown={handleSplitPointerDown}
                  onDoubleClick={() => {
                    setSplitPct(50);
                    try {
                      window.localStorage.setItem('lumina_reader_split_v1', '50');
                    } catch {
                      // ignore
                    }
                  }}
                  style={{ left: 'var(--doc-split-left, 50%)' }}
                  title="左右拖动调整原文/译文栏宽比例（双击还原 50/50）"
                  className="hidden lg:block absolute top-0 bottom-0 -ml-1.5 w-3 z-20 cursor-col-resize group"
                >
                  <div className="mx-auto w-[2px] h-full bg-transparent group-hover:bg-[#0071e3]/60 dark:group-hover:bg-[#4ea5ff]/70 transition-colors" />
                </div>

                {/* Column Header Bar */}
                <div className="hidden lg:grid doc-split-grid shrink-0 border-b border-slate-900/[0.06] dark:border-white/[0.08] text-[11.5px] font-medium text-slate-500 dark:text-slate-400 bg-white/30 dark:bg-white/[0.015]">
                  <div className="px-6 py-2.5 border-r border-slate-900/[0.06] dark:border-white/[0.08] flex items-center justify-between">
                    <span>原文 · Source（点击或划选自动高亮右侧对应译文）</span>
                    <span className="text-[11px] opacity-80">{doc.detectedLang === 'zh-CN' ? '中文' : 'English'}</span>
                  </div>
                  <div className="px-6 py-2.5 flex items-center justify-between">
                    <span>译文 · Translation（划选任意词句弹出语境精讲 + 语音）</span>
                    <span className="text-[11px] opacity-80">
                      {config.targetLang.startsWith('zh') ? '简体中文' : 'English'}
                    </span>
                  </div>
                </div>

                {/* Synchronized Split Reading Deck */}
                <div
                  ref={deckRef}
                  onMouseOver={handleDeckMouseOver}
                  onMouseLeave={clearHoverHighlight}
                  onMouseUp={handleDeckMouseUp}
                  style={floatingMode ? undefined : { maxHeight: `${embedHeight}px` }}
                  className={`crystal-scroll ${
                    floatingMode ? 'flex-1 min-h-0' : ''
                  } overflow-y-auto divide-y divide-slate-900/[0.05] dark:divide-white/[0.06]`}
                >
                  {filteredParagraphs.length === 0 ? (
                    <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                      未找到包含「{searchQuery}」的原文或译文段落
                    </div>
                  ) : (
                    filteredParagraphs.map((para, pIdx) => {
                      const prevPage = pIdx > 0 ? filteredParagraphs[pIdx - 1].pageNumber : undefined;
                      const showPageDivider = Boolean(
                        doc.format === 'pdf' && para.pageNumber && para.pageNumber !== prevPage,
                      );
                      const paraTranslationsKey = para.sentences
                        .map((s) => translations[s.id] || '')
                        .join('\u0001');

                      return (
                        <ParagraphRow
                          key={para.id}
                          para={para}
                          showPageDivider={showPageDivider}
                          isTranslating={translatingPids.has(para.id)}
                          paraTranslationsKey={paraTranslationsKey}
                          translations={translations}
                          activeSidSet={activeSidSet}
                          spotlight={spotlightMap}
                          onSentenceClick={handleSentenceClick}
                          registerRow={registerRow}
                        />
                      );
                    })
                  )}
                </div>

                {/* Transient Optical Dimension / Split Ratio HUD */}
                <div
                  ref={readerHudRef}
                  aria-hidden="true"
                  style={{ opacity: 0 }}
                  className="crystal-hud pointer-events-none absolute right-4 bottom-4 z-30 rounded-lg px-2.5 py-1 text-[11px] font-mono transition-opacity duration-150"
                />
              </div>

              {/* Embedded Mode Bottom Height Resize Strip */}
              {!floatingMode && (
                <div
                  onPointerDown={handleEmbedHeightResize}
                  onDoubleClick={() => {
                    setEmbedHeight(680);
                    if (deckRef.current) {
                      deckRef.current.style.height = '';
                      deckRef.current.style.maxHeight = '680px';
                    }
                    try {
                      window.localStorage.setItem('lumina_reader_height_v1', '680');
                    } catch {
                      // ignore
                    }
                  }}
                  title="上下拖动调整对照窗口高度（双击还原默认高度）"
                  className="h-3 w-full cursor-ns-resize flex items-center justify-center border-t border-slate-900/[0.05] dark:border-white/[0.07] bg-white/25 dark:bg-white/[0.015] hover:bg-sky-500/10 transition-colors"
                >
                  <span className="w-10 h-1 rounded-full bg-slate-400/50 dark:bg-white/25" />
                </div>
              )}
            </div>
          )}

          {/* Floating Mode Edge & Corner Resize Handles */}
          {floatingMode && doc && (
            <>
              <div onPointerDown={handleFloatResizeStart('e')} title="拖动调整窗口宽度" className="absolute top-4 bottom-4 right-0 w-1.5 z-30 cursor-ew-resize" />
              <div onPointerDown={handleFloatResizeStart('w')} title="拖动调整窗口宽度" className="absolute top-4 bottom-4 left-0 w-1.5 z-30 cursor-ew-resize" />
              <div onPointerDown={handleFloatResizeStart('s')} title="拖动调整窗口高度" className="absolute left-4 right-4 bottom-0 h-1.5 z-30 cursor-ns-resize" />
              <div onPointerDown={handleFloatResizeStart('sw')} title="拖动调整窗口大小" className="absolute left-0 bottom-0 w-4 h-4 z-30 cursor-nesw-resize" />
              <div
                onPointerDown={handleFloatResizeStart('se')}
                onDoubleClick={() => {
                  const w = Math.min(1080, window.innerWidth - 96);
                  const h = Math.min(720, window.innerHeight - 120);
                  const reset = { x: Math.max(20, Math.round((window.innerWidth - w) / 2)), y: 74, width: w, height: h };
                  setFloatRect(reset);
                  try {
                    window.localStorage.setItem('lumina_reader_float_v1', JSON.stringify(reset));
                  } catch {
                    // ignore
                  }
                }}
                title="拖动调整窗口大小（双击还原默认尺寸）"
                className="absolute right-0 bottom-0 w-4 h-4 z-30 cursor-nwse-resize"
              />
            </>
          )}
        </div>
      </div>

      {/* Floating Deep-Explain & TTS Card (Movable & Resizable) */}
      <AnimatePresence>
        {explainCard.open && (
          <motion.div
            ref={explainCardRef}
            initial={{ opacity: 0, scale: 0.92, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.94, y: 4 }}
            transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="crystal-popover fixed z-50 flex flex-col max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] rounded-[22px] overflow-hidden"
            style={{
              left: `${explainCard.x}px`,
              top: `${explainCard.y}px`,
              width: `${explainSize.width}px`,
              height: explainSize.height ? `${explainSize.height}px` : undefined,
              transformOrigin: 'top center',
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {/* State-driven orbiting border beam strictly while fetching deep explanation */}
            <BorderBeamOverlay active={explainCard.loading} />

            {/* Card Header (drag handle) */}
          <div
            onPointerDown={handleExplainHeaderPointerDown}
            title="按住拖动精讲窗口位置"
            className="px-4 py-3 shrink-0 border-b border-slate-900/[0.07] dark:border-white/[0.1] flex items-center justify-between gap-2 cursor-grab active:cursor-grabbing select-none"
          >
            <div className="min-w-0 flex items-center gap-2">
              {explainTrail.length > 0 && (
                <button
                  type="button"
                  onClick={handleBackExplainTrail}
                  title={`返回：${explainTrail[explainTrail.length - 1].selectedText}`}
                  className="inline-flex items-center gap-0.5 px-1.5 py-0.5 -ml-1 rounded-md text-[11.5px] text-slate-600 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3" />
                  <span>返回</span>
                </button>
              )}
              <span className="text-[14.5px] font-semibold text-slate-950 dark:text-white truncate">
                {explainCard.data?.word || explainCard.selectedText}
              </span>
              {explainCard.data?.partOfSpeech && (
                <span className="px-1.5 py-0.5 rounded-md text-[10.5px] font-medium bg-sky-500/12 text-[#0071e3] dark:text-[#4ea5ff] shrink-0">
                  {explainCard.data.partOfSpeech}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {readerExplainVocabCandidate && onToggleVocabEntry && (
                <div ref={readerBookMenuRef} className="relative inline-flex items-center">
                  <button
                    type="button"
                    onClick={() => handleReaderBookToggle('my-favorites')}
                    title={isExplainWordSaved ? '已收入单词本（点击切换「我的生词本」 · 快捷键 S）' : '收入单词本并关联当前文档（快捷键 S）'}
                    aria-label={isExplainWordSaved ? '已收入单词本' : '收入单词本'}
                    className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                      isExplainWordSaved
                        ? 'bg-sky-500/[0.12] dark:bg-sky-400/[0.18] ring-1 ring-sky-500/25'
                        : 'text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.06] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.1]'
                    }`}
                  >
                    <CrystalBookmarkIcon filled={isExplainWordSaved} className="w-4 h-4" />
                  </button>
                  {wordbooks.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setReaderBookMenuOpen((v) => !v)}
                      title="选择收藏到指定单词本"
                      aria-label="选择收藏到指定单词本"
                      className="w-4 h-7 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.06] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.1] transition-colors cursor-pointer"
                    >
                      <ChevronDown className={`w-3 h-3 transition-transform ${readerBookMenuOpen ? 'rotate-180' : ''}`} />
                    </button>
                  )}
                  {readerBookMenuOpen && wordbooks.length > 0 && (
                    <div className="crystal-popover absolute right-0 top-8 z-40 w-52 rounded-2xl p-2 text-[12px]">
                      <div className="px-2 py-1 text-[10.5px] font-medium text-slate-400 dark:text-slate-500">
                        收藏到单词本
                      </div>
                      <div className="max-h-48 overflow-y-auto crystal-scroll divide-y divide-slate-900/[0.05] dark:divide-white/[0.06]">
                        {wordbooks.map((book) => {
                          const memberIds = explainCard.data?.dictInfo?.inBooks?.map((b) => b.id) || [];
                          const key = normalizeVocabKey(readerExplainVocabCandidate.word);
                          const isInBook =
                            memberIds.includes(book.id) ||
                            (book.id === 'my-favorites' && Boolean(vocabSavedIds?.has(key)));
                          return (
                            <button
                              key={book.id}
                              type="button"
                              onClick={() => {
                                handleReaderBookToggle(book.id);
                                setReaderBookMenuOpen(false);
                              }}
                              className="w-full px-2 py-1.5 flex items-center justify-between gap-2 text-left rounded-lg hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                            >
                              <span className="truncate text-slate-700 dark:text-slate-200">{book.name}</span>
                              {isInBook ? (
                                <Check className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#60aeff] shrink-0" />
                              ) : (
                                <span className="text-[10.5px] text-slate-400 shrink-0 tabular-nums">{book.totalCount}</span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
              <a
                href={`https://dict.youdao.com/w/${encodeURIComponent(
                  explainCard.data?.lookupWord || explainCard.data?.alignedSpan || explainCard.selectedText,
                )}/`}
                target="_blank"
                rel="noopener noreferrer"
                title="前往网页版有道词典查询"
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-rose-500/12 text-rose-600 dark:bg-rose-400/18 dark:text-rose-300 hover:bg-rose-500/20 transition-colors"
              >
                <BookOpen className="w-3.5 h-3.5" />
              </a>
              <button
                type="button"
                onClick={() =>
                  onSpeakText(
                    explainCard.selectedText,
                    explainCard.side === 'target' ? config.targetLang : doc?.detectedLang || 'en-US',
                    `explain-sel-${explainCard.selectedText}`,
                  )
                }
                title="朗读所选词句"
                className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                  speakingKey === `explain-sel-${explainCard.selectedText}`
                    ? 'bg-[#0071e3] text-white'
                    : 'text-slate-500 dark:text-slate-300 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1]'
                }`}
              >
                <Volume2 className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setExplainTrail([]);
                  setExplainCard((prev) => ({ ...prev, open: false }));
                }}
                title="关闭"
                className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-500 dark:text-slate-300 hover:bg-slate-900/[0.06] dark:hover:bg-white/[0.1] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Card Body */}
          <div
            className={`px-4 py-3.5 flex-1 min-h-0 space-y-3 overflow-y-auto text-[13px] ${
              explainSize.height ? '' : 'max-h-[380px]'
            }`}
          >
            {explainCard.loading ? (
              <div className="flex items-center gap-2.5 py-4 text-slate-500 dark:text-slate-300">
                <Loader2 className="w-4 h-4 animate-spin text-[#0071e3] dark:text-[#4ea5ff]" />
                <span>
                  {explainCard.standaloneWord
                    ? `正在解析同根词 ${explainCard.selectedText}…`
                    : '正在结合上下文生成深度释义并定位对应原文…'}
                </span>
              </div>
            ) : explainCard.error ? (
              <div className="text-rose-600 dark:text-rose-300 text-xs py-1">{explainCard.error}</div>
            ) : explainCard.data ? (
              (() => {
                const d = explainCard.data;
                const lookupWord =
                  d.lookupWord ||
                  extractLookupEnglishWord(explainCard.selectedText) ||
                  extractLookupEnglishWord(d.alignedSpan) ||
                  extractLookupEnglishWord(d.speakText) ||
                  '';
                const etymEligible =
                  typeof d.etymologyEligible === 'boolean'
                    ? d.etymologyEligible
                    : isWordEtymologyEligible(lookupWord);
                const hasDualPhonetics = Boolean(lookupWord && (d.phoneticUs || d.phoneticUk || d.phonetic));
                const activeAccent: 'en-US' | 'en-GB' | null =
                  speakingKey === `explain-accent-en-US-${lookupWord}`
                    ? 'en-US'
                    : speakingKey === `explain-accent-en-GB-${lookupWord}`
                      ? 'en-GB'
                      : null;

                return (
                  <>
                    {/* Quiet unboxed SQLite ECDICT dictionary metadata strip */}
                    {d.dictInfo && (() => {
                      const di = d.dictInfo;
                      const tags = parseEcdictTags(di.tag);
                      const parts: string[] = [];
                      if (di.matchedViaLemma) parts.push(`原形 ${di.canonicalWord}`);
                      if (tags.length > 0) parts.push(tags.slice(0, 4).map((t) => t.label).join(' / '));
                      if (di.collins && di.collins > 0) parts.push(`柯林斯 ${'★'.repeat(Math.min(5, di.collins))}`);
                      if (di.oxford === 1) parts.push('牛津 3000');
                      const hasBooks = di.inBooks && di.inBooks.length > 0;
                      if (parts.length === 0 && !hasBooks) return null;
                      return (
                        <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <div className="flex flex-wrap items-center gap-x-1.5 min-w-0">
                            {parts.map((p, i) => (
                              <React.Fragment key={i}>
                                {i > 0 && <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>}
                                <span className={p.startsWith('原形 ') ? 'text-[#0071e3] dark:text-[#60aeff] font-medium' : ''}>
                                  {p}
                                </span>
                              </React.Fragment>
                            ))}
                            {hasBooks && (
                              <>
                                {parts.length > 0 && <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>}
                                <span className="text-emerald-700 dark:text-emerald-400">
                                  已收录：{di.inBooks.slice(0, 2).map((b) => b.name).join(' / ')}
                                  {di.inBooks.length > 2 ? ` 等 ${di.inBooks.length} 本` : ''}
                                </span>
                              </>
                            )}
                          </div>
                          {onInspectInDict && (
                            <button
                              type="button"
                              onClick={() => onInspectInDict(di.canonicalWord)}
                              className="text-[#0071e3] dark:text-[#60aeff] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              词典详情 →
                            </button>
                          )}
                        </div>
                      );
                    })()}

                    {/* Top Expression + US-first Clickable Dual Phonetics */}
                    {(d.alignedSpan || hasDualPhonetics) && (
                      <div className="liquid-well rounded-xl px-3 py-2 space-y-1.5">
                        {d.alignedSpan && (
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="text-[10.5px] uppercase tracking-wider text-slate-400 block">
                                {explainCard.standaloneWord
                                  ? '核心中文对应义'
                                  : explainCard.side === 'target'
                                    ? '对应原文表达（左侧已高亮）'
                                    : '对应译文表达（右侧已高亮）'}
                              </span>
                              <div className="flex items-baseline gap-2 flex-wrap mt-0.5">
                                <span className="font-semibold text-[13.5px] text-slate-950 dark:text-white">
                                  {d.alignedSpan}
                                </span>
                                {!hasDualPhonetics && d.phonetic && (
                                  <span className="text-[11.5px] text-slate-500 dark:text-slate-400 font-mono">
                                    {d.phonetic}
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                onSpeakText(
                                  d.speakText || d.alignedSpan,
                                  d.speakLang || 'en-US',
                                  `explain-aligned-${d.alignedSpan}`,
                                )
                              }
                              title="朗读对应表达"
                              className={`w-8 h-8 rounded-xl inline-flex items-center justify-center shrink-0 transition-colors cursor-pointer ${
                                speakingKey === `explain-aligned-${d.alignedSpan}`
                                  ? 'bg-[#0071e3] text-white'
                                  : 'liquid-btn-glass text-[#0071e3] dark:text-[#4ea5ff]'
                              }`}
                            >
                              <Volume2 className="w-4 h-4" />
                            </button>
                          </div>
                        )}
                        {hasDualPhonetics && (
                          <PhoneticAccentStrip
                            word={lookupWord}
                            phoneticUs={d.phoneticUs}
                            phoneticUk={d.phoneticUk}
                            fallbackPhonetic={d.phonetic}
                            activeAccent={activeAccent}
                            onSpeakAccent={(w, accent) =>
                              onSpeakText(w, accent, `explain-accent-${accent}-${w}`)
                            }
                          />
                        )}
                      </div>
                    )}

                    {/* Collapsible Etymology & Cognates — AT TOP right below phonetics, BEFORE 语境深度释义 */}
                    {lookupWord && etymEligible && (
                      <WordEtymologyBlock
                        word={lookupWord}
                        eligible={etymEligible}
                        expanded={etymologyExpanded}
                        loading={etymologyLoading}
                        etymology={d.etymology ?? null}
                        onToggleExpand={handleToggleExplainEtymology}
                        onSelectCognate={handleJumpExplainCognate}
                        variant="reader"
                      />
                    )}

                    {/* Contextual Deep Meaning */}
                    <div>
                      <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mb-1">
                        {explainCard.standaloneWord ? '核心释义' : '语境深度释义'}
                      </div>
                  <p className="text-slate-800 dark:text-slate-100 leading-relaxed">
                    {explainCard.data.contextualMeaning}
                  </p>
                </div>

                {/* Nuance */}
                {explainCard.data.nuance && (
                  <div>
                    <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500 mb-1">
                      辨析与搭配
                    </div>
                    <p className="text-slate-600 dark:text-slate-300 leading-relaxed text-[12.5px]">
                      {explainCard.data.nuance}
                    </p>
                  </div>
                )}

                {/* Bilingual Examples */}
                {explainCard.data.examples.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
                    <div className="text-[11px] font-semibold text-slate-400 dark:text-slate-500">
                      语境例句
                    </div>
                    {explainCard.data.examples.map((ex, i) => (
                      <div key={i} className="liquid-well rounded-xl px-3 py-2 flex items-start justify-between gap-2">
                        <div className="min-w-0 text-[12px] leading-relaxed">
                          {ex.en && <p className="text-slate-800 dark:text-slate-100">{ex.en}</p>}
                          {ex.zh && <p className="text-slate-500 dark:text-slate-400 mt-0.5">{ex.zh}</p>}
                        </div>
                        {ex.en && (
                          <button
                            type="button"
                            onClick={() => onSpeakText(ex.en, 'en-US', `explain-ex-${i}-${ex.en.slice(0, 12)}`)}
                            title="朗读例句"
                            className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-[#0071e3] dark:hover:text-[#4ea5ff] shrink-0 cursor-pointer"
                          >
                            <Volume2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                  </>
                );
              })()
            ) : null}
          </div>

          {/* Deep-Explain Edge & Corner Resize Handles */}
          <div onPointerDown={handleExplainResizeStart('e')} title="拖动调整宽度" className="absolute top-4 bottom-4 right-0 w-1.5 z-20 cursor-ew-resize" />
          <div onPointerDown={handleExplainResizeStart('w')} title="拖动调整宽度" className="absolute top-4 bottom-4 left-0 w-1.5 z-20 cursor-ew-resize" />
          <div onPointerDown={handleExplainResizeStart('s')} title="拖动调整高度" className="absolute left-4 right-4 bottom-0 h-1.5 z-20 cursor-ns-resize" />
          <div onPointerDown={handleExplainResizeStart('sw')} title="拖动调整窗口大小" className="absolute left-0 bottom-0 w-3.5 h-3.5 z-20 cursor-nesw-resize" />
          <div
            onPointerDown={handleExplainResizeStart('se')}
            onDoubleClick={() => {
              const reset = { width: 376, height: null };
              setExplainSize(reset);
              try {
                window.localStorage.setItem('lumina_explain_size_v1', JSON.stringify(reset));
              } catch {
                // ignore
              }
            }}
            title="拖动调整大小（双击还原默认尺寸）"
            className="absolute right-0 bottom-0 w-3.5 h-3.5 z-20 cursor-nwse-resize"
          />
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
});
