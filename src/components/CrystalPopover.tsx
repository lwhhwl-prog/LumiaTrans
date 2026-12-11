import React, { useCallback, useEffect, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Volume2, Square, Copy, Check, Pin, X, AlertCircle, ArrowLeft, ArrowLeftRight, Settings, BookOpen, ChevronDown } from 'lucide-react';
import {
  ALL_QUICK_PROVIDERS,
  OVERFLOW_QUICK_PROVIDERS,
  PINNED_QUICK_PROVIDERS,
  PROVIDER_META,
  type ProviderId,
  type WordInsightsResult,
} from '../types';
import { PhoneticAccentStrip, WordEtymologyBlock } from './WordEtymologyBlock';
import { BorderBeamOverlay, ElasticPillIndicator, useElasticPill } from './GlassMotionPrimitives';
import { CrystalBookmarkIcon } from './CrystalBookmarkIcon';
import { isVocabEligible } from '../lib/vocab';
import { extractLookupEnglishWord } from '../lib/wordLookup';
import { parseDefinitionLines, parseEcdictTags, type WordbookSummary } from '../lib/vocabPrefs';

export interface PopoverAnchor {
  x: number;
  y: number;
  originX?: number;
  originY?: number;
  rect?: DOMRect;
}

interface CrystalPopoverProps {
  visible: boolean;
  anchor: PopoverAnchor;
  sourceText: string;
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  provider: ProviderId;
  modelLabel: string;
  elapsedMs: number | null;
  loading: boolean;
  error: string | null;
  missingEnvProvider: ProviderId | null;
  fallbackNotice?: string | null;
  pinned: boolean;
  speakingRole: 'source' | 'target' | null;
  loadingAudioRole: 'source' | 'target' | null;
  activeAccent?: 'en-US' | 'en-GB' | null;
  loadingAccent?: 'en-US' | 'en-GB' | null;
  ttsEngineLabel: string;
  wordInsights?: WordInsightsResult | null;
  etymologyExpanded?: boolean;
  etymologyLoading?: boolean;
  wordTrail?: string[];
  onTogglePin: () => void;
  onClose: () => void;
  onSwitchProvider: (provider: ProviderId) => void;
  onSwapDirection: () => void;
  onOpenSettings: () => void;
  onSpeak: (role: 'source' | 'target') => void;
  onSpeakAccent?: (word: string, accent: 'en-US' | 'en-GB') => void;
  onSpeakSentence?: (text: string, lang: 'en-US' | 'en-GB' | 'zh-CN') => void;
  onToggleEtymology?: () => void;
  onSelectCognate?: (word: string) => void;
  onBackWordTrail?: () => void;
  vocabSaved?: boolean;
  vocabLookupCount?: number;
  vocabHotCount?: number;
  vocabDemoted?: boolean;
  wordbooks?: WordbookSummary[];
  defaultTargetBookId?: string;
  onToggleVocab?: () => void;
  onToggleVocabInBook?: (bookId: string) => void;
  onInspectInDict?: (word: string) => void;
  popoverFontSize?: number;
}

const LANG_SHORT: Record<string, string> = {
  'en-US': 'EN',
  'en-GB': 'EN',
  'zh-CN': '中文',
};

const FREE_MENU_PROVIDERS: ProviderId[] = ['bing', 'google'];
const AI_MENU_PROVIDERS: ProviderId[] = ['deepseek', 'youdao', 'gemini', 'qwen'];

const VoiceButton = React.memo(function VoiceButton({
  role,
  label,
  active,
  loading,
  disabled,
  onClick,
}: {
  role: 'source' | 'target';
  label: string;
  active: boolean;
  loading: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      data-role={`speak-${role}`}
      className={`shrink-0 inline-flex items-center justify-center w-8 h-8 rounded-xl transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0071e3]/60 ${
        active
          ? 'bg-[#0071e3]/14 text-[#0071e3] dark:bg-[#3898ff]/22 dark:text-[#60aeff]'
          : 'text-slate-500 hover:text-slate-900 hover:bg-slate-900/[0.06] dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.1]'
      } ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
    >
      {loading ? (
        <span className="flex items-center gap-[2.5px] h-3.5" aria-hidden="true">
          <span className="w-[2px] h-3 rounded-full bg-current voice-bar" style={{ animationDelay: '0ms' }} />
          <span className="w-[2px] h-3 rounded-full bg-current voice-bar" style={{ animationDelay: '150ms' }} />
          <span className="w-[2px] h-3 rounded-full bg-current voice-bar" style={{ animationDelay: '300ms' }} />
        </span>
      ) : active ? (
        <Square className="w-3.5 h-3.5 fill-current" />
      ) : (
        <Volume2 className="w-4 h-4" strokeWidth={1.85} />
      )}
    </button>
  );
});

const POPOVER_SIZE_KEY = 'lumina_popover_size_v1';
const DEFAULT_POPOVER_WIDTH = 396;
const MIN_POPOVER_WIDTH = 304;
const MIN_POPOVER_HEIGHT = 188;

interface PopoverSize {
  width: number;
  height: number | null;
}

function loadSavedPopoverSize(): PopoverSize {
  try {
    const raw = window.localStorage.getItem(POPOVER_SIZE_KEY);
    if (!raw) return { width: DEFAULT_POPOVER_WIDTH, height: null };
    const parsed = JSON.parse(raw) as { width?: number; height?: number | null };
    const width =
      typeof parsed.width === 'number' && Number.isFinite(parsed.width)
        ? Math.max(MIN_POPOVER_WIDTH, Math.min(760, Math.round(parsed.width)))
        : DEFAULT_POPOVER_WIDTH;
    const height =
      typeof parsed.height === 'number' && Number.isFinite(parsed.height)
        ? Math.max(MIN_POPOVER_HEIGHT, Math.min(760, Math.round(parsed.height)))
        : null;
    return { width, height };
  } catch {
    return { width: DEFAULT_POPOVER_WIDTH, height: null };
  }
}

export const CrystalPopover: React.FC<CrystalPopoverProps> = React.memo(({
  visible,
  anchor,
  sourceText,
  translatedText,
  sourceLang,
  targetLang,
  provider,
  modelLabel,
  elapsedMs,
  loading,
  error,
  missingEnvProvider,
  pinned,
  speakingRole,
  loadingAudioRole,
  activeAccent = null,
  loadingAccent = null,
  ttsEngineLabel,
  fallbackNotice,
  wordInsights = null,
  etymologyExpanded = false,
  etymologyLoading = false,
  wordTrail = [],
  onTogglePin,
  onClose,
  onSwitchProvider,
  onSwapDirection,
  onOpenSettings,
  onSpeak,
  onSpeakAccent,
  onSpeakSentence,
  onToggleEtymology,
  onSelectCognate,
  onBackWordTrail,
  vocabSaved = false,
  vocabLookupCount = 0,
  vocabHotCount = 0,
  vocabDemoted = false,
  wordbooks = [],
  defaultTargetBookId = 'my-favorites',
  onToggleVocab,
  onToggleVocabInBook,
  onInspectInDict,
  popoverFontSize = 14,
}) => {
  const baseFs = Math.min(20, Math.max(12, Math.round(Number(popoverFontSize) || 14)));
  const [copied, setCopied] = useState(false);
  const [justSavedAnim, setJustSavedAnim] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [bookPickerOpen, setBookPickerOpen] = useState(false);
  const [size, setSize] = useState<PopoverSize>(() => loadSavedPopoverSize());
  const copyTimerRef = useRef<number | null>(null);
  const saveAnimTimerRef = useRef<number | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
  const bookPickerRef = useRef<HTMLDivElement | null>(null);
  const outerRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const resizeHudRef = useRef<HTMLDivElement | null>(null);
  const offsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const isOverflowActive = OVERFLOW_QUICK_PROVIDERS.includes(provider);
  const activeFooterPillKey = isOverflowActive || moreMenuOpen ? '__more__' : provider;
  const footerPillRef = useElasticPill(moreMenuRef, activeFooterPillKey, {
    deps: [visible, isOverflowActive, moreMenuOpen, provider],
  });
  const isBeamActive = loading || loadingAudioRole !== null || loadingAccent !== null;

  // Compute transform-origin relative to the popover card so it morphs cleanly out of the micro-trigger icon
  const morphOriginX =
    typeof anchor.originX === 'number'
      ? Math.max(18, Math.min(size.width - 18, Math.round(anchor.originX - anchor.x)))
      : Math.round(size.width / 2);
  const morphOriginY =
    typeof anchor.originY === 'number'
      ? Math.max(12, Math.min(240, Math.round(anchor.originY - anchor.y)))
      : 16;

  // Reset compositor drag offset & close overflow menu whenever popover moves or closes
  useEffect(() => {
    offsetRef.current = { dx: 0, dy: 0 };
    if (outerRef.current) {
      outerRef.current.style.transform = 'translate3d(0px, 0px, 0px)';
    }
    if (!visible) {
      setMoreMenuOpen(false);
      setBookPickerOpen(false);
    }
  }, [anchor.x, anchor.y, visible]);

  // Close overflow engine menu & wordbook picker on outside pointerdown
  useEffect(() => {
    if (!moreMenuOpen && !bookPickerOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
      if (bookPickerOpen && bookPickerRef.current && !bookPickerRef.current.contains(e.target as Node)) {
        setBookPickerOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [moreMenuOpen, bookPickerOpen]);

  // Keep popover cleanly inside viewport bottom when etymology expands
  useEffect(() => {
    if (!visible || !outerRef.current) return;
    const raf = window.requestAnimationFrame(() => {
      const el = outerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const overflowBottom = rect.bottom - (window.innerHeight - 12);
      if (overflowBottom > 0) {
        const nextDy = Math.max(8 - anchor.y, offsetRef.current.dy - overflowBottom);
        offsetRef.current = { dx: offsetRef.current.dx, dy: nextDy };
        el.style.transform = `translate3d(${offsetRef.current.dx}px, ${nextDy}px, 0px)`;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [visible, etymologyExpanded, wordInsights?.etymology, anchor.y]);

  // Keyboard 1-6 instant engine switching & Alt+Left cognate back trail while popover is visible
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === 'ArrowLeft' && wordTrail.length > 0 && onBackWordTrail) {
        e.preventDefault();
        onBackWordTrail();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const idx = Number(e.key) - 1;
      if (idx >= 0 && idx < ALL_QUICK_PROVIDERS.length && e.key >= '1' && e.key <= '6') {
        e.preventDefault();
        setMoreMenuOpen(false);
        onSwitchProvider(ALL_QUICK_PROVIDERS[idx]);
      } else if ((e.key === 's' || e.key === 'S') && onToggleVocab && isVocabEligible(sourceText, translatedText) && translatedText && !loading) {
        e.preventDefault();
        if (!vocabSaved) {
          setJustSavedAnim(true);
          if (saveAnimTimerRef.current !== null) window.clearTimeout(saveAnimTimerRef.current);
          saveAnimTimerRef.current = window.setTimeout(() => {
            saveAnimTimerRef.current = null;
            setJustSavedAnim(false);
          }, 360);
        }
        onToggleVocab();
      } else if (e.key === 'Escape' && (moreMenuOpen || bookPickerOpen)) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setMoreMenuOpen(false);
        setBookPickerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [visible, moreMenuOpen, bookPickerOpen, onSwitchProvider, wordTrail.length, onBackWordTrail, onToggleVocab, sourceText, translatedText, loading, vocabSaved]);

  // Clean up any active drag/resize listener or timers on unmount
  useEffect(() => {
    return () => {
      if (dragCleanupRef.current) dragCleanupRef.current();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (saveAnimTimerRef.current !== null) window.clearTimeout(saveAnimTimerRef.current);
    };
  }, []);

  const persistSize = useCallback((next: PopoverSize) => {
    try {
      window.localStorage.setItem(POPOVER_SIZE_KEY, JSON.stringify(next));
    } catch {
      // ignore quota errors
    }
  }, []);

  const handleResetSize = useCallback(() => {
    const next: PopoverSize = { width: DEFAULT_POPOVER_WIDTH, height: null };
    setSize(next);
    persistSize(next);
  }, [persistSize]);

  const handleCopy = useCallback(async () => {
    if (!translatedText) return;
    await navigator.clipboard.writeText(translatedText).catch(() => {});
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
  }, [translatedText]);

  // Zero-re-render, rAF-coalesced GPU transform drag (unified mouse/touch/stylus via Pointer Events)
  const handleDragStart = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('button, a')) return;
      if (dragCleanupRef.current) dragCleanupRef.current();

      const outer = outerRef.current;
      const startX = e.clientX;
      const startY = e.clientY;
      const baseX = offsetRef.current.dx;
      const baseY = offsetRef.current.dy;
      const cardW = outer?.offsetWidth || size.width;
      const cardH = outer?.offsetHeight || 220;
      let pendingDx = baseX;
      let pendingDy = baseY;
      let rafId: number | null = null;
      if (outer) outer.style.willChange = 'transform';

      const flush = () => {
        rafId = null;
        if (outerRef.current) {
          outerRef.current.style.transform = `translate3d(${pendingDx}px, ${pendingDy}px, 0px)`;
        }
      };

      const onMove = (ev: PointerEvent) => {
        const minDx = 8 - anchor.x;
        const maxDx = Math.max(minDx, window.innerWidth - Math.min(cardW, window.innerWidth - 16) - 8 - anchor.x);
        const minDy = 8 - anchor.y;
        const maxDy = Math.max(minDy, window.innerHeight - Math.min(cardH, window.innerHeight - 16) - 8 - anchor.y);
        pendingDx = Math.max(minDx, Math.min(maxDx, baseX + (ev.clientX - startX)));
        pendingDy = Math.max(minDy, Math.min(maxDy, baseY + (ev.clientY - startY)));
        offsetRef.current = { dx: pendingDx, dy: pendingDy };
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flush);
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        window.removeEventListener('blur', cleanup);
        if (outerRef.current) outerRef.current.style.willChange = '';
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        dragCleanupRef.current = null;
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', cleanup, { passive: true });
      window.addEventListener('pointercancel', cleanup, { passive: true });
      window.addEventListener('blur', cleanup, { passive: true });
    },
    [anchor.x, anchor.y, size.width],
  );

  // Zero-re-render, rAF-coalesced multi-direction edge & corner resize
  const handleResizeStart = useCallback(
    (dir: 'e' | 'w' | 's' | 'se' | 'sw') => (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      if (dragCleanupRef.current) dragCleanupRef.current();

      const outer = outerRef.current;
      const card = cardRef.current;
      if (!outer || !card) return;

      const startX = e.clientX;
      const startY = e.clientY;
      const startW = outer.offsetWidth || size.width;
      const startH = card.offsetHeight || size.height || 240;
      const baseDx = offsetRef.current.dx;
      const baseDy = offsetRef.current.dy;
      const maxW = Math.min(760, window.innerWidth - 24);
      const maxH = Math.min(760, window.innerHeight - 24);

      let nextW = startW;
      let nextH: number | null = dir.includes('s') ? startH : size.height;
      let nextDx = baseDx;
      let rafId: number | null = null;

      const flush = () => {
        rafId = null;
        outer.style.width = `${nextW}px`;
        if (nextH !== null) {
          card.style.height = `${nextH}px`;
        }
        if (dir.includes('w')) {
          outer.style.transform = `translate3d(${nextDx}px, ${baseDy}px, 0px)`;
        }
        if (resizeHudRef.current) {
          resizeHudRef.current.textContent = `${nextW} × ${nextH ?? Math.round(card.offsetHeight)}`;
          resizeHudRef.current.style.opacity = '1';
        }
      };

      const onMove = (ev: PointerEvent) => {
        const deltaX = ev.clientX - startX;
        const deltaY = ev.clientY - startY;

        if (dir.includes('e')) {
          const rightSpaceMax = Math.max(MIN_POPOVER_WIDTH, window.innerWidth - (anchor.x + baseDx) - 8);
          nextW = Math.max(MIN_POPOVER_WIDTH, Math.min(maxW, rightSpaceMax, Math.round(startW + deltaX)));
        }
        if (dir.includes('w')) {
          const leftSpaceMax = Math.max(MIN_POPOVER_WIDTH, startW + (anchor.x + baseDx - 8));
          const clampedW = Math.max(MIN_POPOVER_WIDTH, Math.min(maxW, leftSpaceMax, Math.round(startW - deltaX)));
          const appliedDelta = startW - clampedW;
          nextW = clampedW;
          nextDx = baseDx + appliedDelta;
          offsetRef.current = { dx: nextDx, dy: baseDy };
        }
        if (dir.includes('s')) {
          nextH = Math.max(MIN_POPOVER_HEIGHT, Math.min(maxH, Math.round(startH + deltaY)));
        }

        if (rafId === null) {
          rafId = window.requestAnimationFrame(flush);
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        window.removeEventListener('blur', cleanup);
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        if (resizeHudRef.current) {
          resizeHudRef.current.style.opacity = '0';
        }
        dragCleanupRef.current = null;
        const finalSize: PopoverSize = { width: nextW, height: nextH };
        setSize(finalSize);
        persistSize(finalSize);
      };

      dragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', cleanup, { passive: true });
      window.addEventListener('pointercancel', cleanup, { passive: true });
      window.addEventListener('blur', cleanup, { passive: true });
    },
    [anchor.x, persistSize, size.height, size.width],
  );

  const handleSpeakSource = useCallback(() => onSpeak('source'), [onSpeak]);
  const handleSpeakTarget = useCallback(() => onSpeak('target'), [onSpeak]);

  return (
    <AnimatePresence>
      {visible && (
        <div
          ref={outerRef}
          style={{
            left: `${anchor.x}px`,
            top: `${anchor.y}px`,
            width: `${size.width}px`,
            transform: 'translate3d(0px, 0px, 0px)',
          }}
          className="fixed z-50 max-w-[calc(100vw-24px)]"
        >
          <motion.div
            ref={cardRef}
            role="dialog"
            aria-label="Lumina 划词翻译卡片"
            style={{
              ...(size.height ? { height: `${size.height}px` } : {}),
              transformOrigin: `${morphOriginX}px ${morphOriginY}px`,
            }}
            initial={{ opacity: 0, scale: 0.88, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.92, y: 3 }}
            transition={{ duration: 0.24, ease: [0.22, 1, 0.36, 1] }}
            onMouseDown={(e) => e.stopPropagation()}
            className="crystal-popover relative flex flex-col max-h-[calc(100vh-24px)] rounded-[24px] overflow-visible text-slate-900 dark:text-slate-100 select-text"
          >
            {/* State-driven orbiting border beam: visible strictly while translating or fetching audio */}
            <BorderBeamOverlay active={isBeamActive} />

            {/* Header: draggable glass strip with compact single-deck controls */}
            <div
              onPointerDown={handleDragStart}
              title="按住拖动窗口位置"
              className="relative z-10 shrink-0 flex items-center justify-between gap-2 px-3 py-2 rounded-t-[24px] border-b border-slate-900/[0.06] dark:border-white/[0.09] cursor-grab active:cursor-grabbing select-none touch-none"
            >
              {wordTrail.length > 0 && onBackWordTrail ? (
                <button
                  type="button"
                  onClick={onBackWordTrail}
                  title={`返回上一个词：${wordTrail[wordTrail.length - 1]}`}
                  className="inline-flex items-center gap-1 text-xs text-slate-700 hover:text-[#0071e3] dark:text-slate-200 dark:hover:text-[#60aeff] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <ArrowLeft className="w-3 h-3 shrink-0" />
                  <span className="max-w-[96px] truncate font-medium">{wordTrail[wordTrail.length - 1]}</span>
                </button>
              ) : (
                <span className="font-display text-xs font-semibold text-slate-950 dark:text-white tracking-tight whitespace-nowrap shrink-0">
                  Lumina
                  {elapsedMs !== null && !loading ? (
                    <span className="ml-1.5 font-mono font-normal tabular-nums text-[10.5px] text-slate-400 dark:text-slate-500">
                      {elapsedMs}ms
                    </span>
                  ) : null}
                </span>
              )}

              {/* Unified Compact Action Deck */}
              <div
                ref={bookPickerRef}
                role="toolbar"
                aria-label="翻译窗口快捷工具栏"
                className="relative flex items-center gap-0.5 shrink-0"
              >
                <button
                  type="button"
                  onClick={onSwapDirection}
                  disabled={loading}
                  title="一键中英文互译切换"
                  aria-label="一键中英文互译切换"
                  className="inline-flex items-center gap-0.5 h-6 px-1.5 rounded-md text-[11px] font-medium text-slate-600 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
                >
                  <span>{LANG_SHORT[sourceLang] || 'EN'}</span>
                  <ArrowLeftRight className="w-2.5 h-2.5 opacity-80" />
                  <span>{LANG_SHORT[targetLang] || '中文'}</span>
                </button>
                {onToggleVocab && isVocabEligible(sourceText, translatedText) && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        if (!vocabSaved) {
                          setJustSavedAnim(true);
                          if (saveAnimTimerRef.current !== null) window.clearTimeout(saveAnimTimerRef.current);
                          saveAnimTimerRef.current = window.setTimeout(() => {
                            saveAnimTimerRef.current = null;
                            setJustSavedAnim(false);
                          }, 360);
                        }
                        onToggleVocab();
                      }}
                      title={
                        vocabSaved
                          ? `已收入单词本${vocabLookupCount >= 2 ? `（已查 ${vocabLookupCount} 次）` : ''} · 点击快速移除（快捷键 S）`
                          : vocabHotCount >= 3
                            ? `7 天内已查 ${vocabHotCount} 次 · 点击收入单词本（快捷键 S）`
                            : '一键收入当前词本（快捷键 S）'
                      }
                      aria-label={vocabSaved ? '已收入单词本' : '收入单词本'}
                      className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-all duration-150 cursor-pointer ${
                        vocabSaved
                          ? 'bg-sky-500/[0.12] dark:bg-sky-400/[0.18]'
                          : vocabHotCount >= 3
                            ? 'text-[#0284c7] dark:text-[#38bdf8] bg-sky-500/[0.08]'
                            : 'text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09]'
                      } ${justSavedAnim ? 'scale-115' : 'scale-100'}`}
                    >
                      <CrystalBookmarkIcon filled={vocabSaved} className="w-[14px] h-[14px]" />
                    </button>
                    {wordbooks.length > 1 && onToggleVocabInBook && (
                      <button
                        type="button"
                        onClick={() => setBookPickerOpen((v) => !v)}
                        title="选择收藏到指定单词本"
                        aria-label="选择收藏到指定单词本"
                        aria-expanded={bookPickerOpen}
                        className="w-4 h-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                      >
                        <ChevronDown className={`w-3 h-3 transition-transform ${bookPickerOpen ? 'rotate-180' : ''}`} />
                      </button>
                    )}
                    <AnimatePresence>
                      {bookPickerOpen && wordbooks.length > 0 && onToggleVocabInBook && (
                        <motion.div
                          initial={{ opacity: 0, scale: 0.94, y: -4 }}
                          animate={{ opacity: 1, scale: 1, y: 0 }}
                          exit={{ opacity: 0, scale: 0.95, y: -4 }}
                          transition={{ duration: 0.14 }}
                          className="crystal-popover absolute right-0 top-7 z-40 w-56 rounded-2xl p-2 text-[12px]"
                        >
                          <div className="px-2 py-1 text-[10.5px] font-medium text-slate-400 dark:text-slate-500 flex items-center justify-between">
                            <span>
                              收藏到单词本
                              {wordInsights?.dictInfo?.matchedViaLemma
                                ? `（原形 ${wordInsights.dictInfo.canonicalWord}）`
                                : ''}
                            </span>
                          </div>
                          <div className="max-h-52 overflow-y-auto crystal-scroll divide-y divide-slate-900/[0.05] dark:divide-white/[0.06]">
                            {wordbooks.map((book) => {
                              const memberIds = wordInsights?.dictInfo?.inBooks?.map((b) => b.id) || [];
                              const isInBook =
                                memberIds.includes(book.id) ||
                                (book.id === defaultTargetBookId && vocabSaved && memberIds.length === 0);
                              return (
                                <button
                                  key={book.id}
                                  type="button"
                                  onClick={() => onToggleVocabInBook(book.id)}
                                  className="w-full px-2 py-1.5 flex items-center justify-between gap-2 text-left rounded-lg hover:bg-slate-900/[0.04] dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
                                >
                                  <span className="truncate text-slate-700 dark:text-slate-200">
                                    {book.name}
                                  </span>
                                  {isInBook ? (
                                    <Check className="w-3.5 h-3.5 text-[#0071e3] dark:text-[#60aeff] shrink-0" />
                                  ) : (
                                    <span className="text-[10.5px] text-slate-400 shrink-0 tabular-nums">
                                      {book.totalCount}
                                    </span>
                                  )}
                                </button>
                              );
                            })}
                          </div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </>
                )}
                {(wordInsights?.word || sourceText.trim()) && (
                  <a
                    href={`https://dict.youdao.com/w/${encodeURIComponent((wordInsights?.word || sourceText).trim())}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="前往网页版有道词典查询"
                    aria-label="前往网页版有道词典查询"
                    className="w-6 h-6 rounded-md inline-flex items-center justify-center bg-[#e11d48]/[0.1] text-[#e11d48] hover:bg-[#e11d48]/[0.18] dark:bg-[#fb7185]/[0.16] dark:text-[#fb7185] dark:hover:bg-[#fb7185]/[0.26] transition-colors cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" strokeWidth={2} />
                  </a>
                )}
                <button
                  type="button"
                  onClick={onTogglePin}
                  title={pinned ? '取消固定' : '固定卡片'}
                  aria-label={pinned ? '取消固定' : '固定卡片'}
                  className={`w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer ${
                    pinned
                      ? 'bg-[#0071e3]/14 text-[#0071e3] dark:bg-[#3898ff]/22 dark:text-[#60aeff]'
                      : 'text-slate-400 hover:text-slate-800 hover:bg-slate-900/[0.05] dark:hover:text-white dark:hover:bg-white/[0.09]'
                  }`}
                >
                  <Pin className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={!translatedText}
                  title="复制译文"
                  aria-label="复制译文"
                  className="w-6 h-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-900/[0.05] dark:hover:text-white dark:hover:bg-white/[0.09] disabled:opacity-35 transition-colors cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title="前往模型与语音设置"
                  aria-label="前往模型与语音设置"
                  className="w-6 h-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-900/[0.05] dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  title="关闭 (Esc)"
                  aria-label="关闭翻译卡片"
                  className="w-6 h-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-900/[0.05] dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Body: Original + Translated + Complete Single-Word Info (POS, Meanings, Etymology, Examples) */}
            <div
              className={`relative z-10 flex-1 min-h-0 px-4 py-3 space-y-2.5 overflow-y-auto ${
                size.height ? '' : 'max-h-[420px]'
              }`}
            >
              {(() => {
                const insightsForTarget = Boolean(wordInsights && !extractLookupEnglishWord(sourceText));
                const renderInsightsHeaderStrip = () => (
                  <>
                    {wordInsights && (wordInsights.phoneticUs || wordInsights.phoneticUk) && onSpeakAccent && (
                      <PhoneticAccentStrip
                        word={wordInsights.word}
                        phoneticUs={wordInsights.phoneticUs}
                        phoneticUk={wordInsights.phoneticUk}
                        activeAccent={activeAccent}
                        loadingAccent={loadingAccent}
                        onSpeakAccent={onSpeakAccent}
                        compact
                      />
                    )}
                    {/* Quiet SQLite ECDICT metadata strip (lemma, POS summary, exam tags, wordbook membership) */}
                    {wordInsights?.dictInfo && (() => {
                      const di = wordInsights.dictInfo;
                      const tags = parseEcdictTags(di.tag);
                      const metaParts: string[] = [];
                      if (di.matchedViaLemma) metaParts.push(`原形 ${di.canonicalWord}`);
                      if (di.pos) metaParts.push(di.pos);
                      if (tags.length > 0) metaParts.push(tags.slice(0, 4).map((t) => t.label).join(' / '));
                      if (di.collins && di.collins > 0) metaParts.push(`柯林斯 ${'★'.repeat(Math.min(5, di.collins))}`);
                      if (di.oxford === 1) metaParts.push('牛津 3000');
                      const hasBooks = di.inBooks && di.inBooks.length > 0;
                      if (metaParts.length === 0 && !hasBooks && !vocabDemoted && !di.demotedFromMastered) {
                        return null;
                      }
                      return (
                        <div className="pt-0.5 space-y-0.5 text-[11px] leading-snug text-slate-500 dark:text-slate-400">
                          {metaParts.length > 0 && (
                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                              {metaParts.map((part, i) => (
                                <React.Fragment key={i}>
                                  {i > 0 && <span className="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>}
                                  <span
                                    className={
                                      part.startsWith('原形 ')
                                        ? 'text-[#0071e3] dark:text-[#60aeff] font-medium'
                                        : ''
                                    }
                                  >
                                    {part}
                                  </span>
                                </React.Fragment>
                              ))}
                            </div>
                          )}
                          {(hasBooks || vocabDemoted || di.demotedFromMastered) && (
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                              {hasBooks && (
                                <span className="text-emerald-700 dark:text-emerald-400 truncate">
                                  已收录：{di.inBooks.slice(0, 3).map((b) => b.name).join(' / ')}
                                  {di.inBooks.length > 3 ? ` 等 ${di.inBooks.length} 本` : ''}
                                </span>
                              )}
                              {(vocabDemoted || di.demotedFromMastered) && (
                                <span className="text-amber-600 dark:text-amber-400 font-medium">
                                  复查已退回待复习
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </>
                );

                return (
                  <>
                    {/* Source text row + US-first dual phonetics when source is a single English word */}
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2.5">
                        <p
                          style={{ fontSize: `${Math.max(11, baseFs - 0.5)}px` }}
                          className="leading-relaxed text-slate-700 dark:text-slate-200 font-medium break-words flex-1"
                        >
                          {sourceText}
                        </p>
                        <VoiceButton
                          role="source"
                          label="朗读原文"
                          active={speakingRole === 'source'}
                          loading={loadingAudioRole === 'source'}
                          disabled={!sourceText}
                          onClick={handleSpeakSource}
                        />
                      </div>
                      {!insightsForTarget && renderInsightsHeaderStrip()}
                    </div>

                    <div className="h-px bg-gradient-to-r from-transparent via-slate-900/[0.09] dark:via-white/[0.12] to-transparent" />

                    {/* Translated text row + US-first dual phonetics when target is a single English word (ZH -> EN) */}
                    <div className="space-y-1">
                      <div className="flex items-start justify-between gap-2.5 min-h-[38px]">
                        <div className="flex-1 min-w-0">
                          {loading ? (
                            <div className="space-y-2 py-1" aria-busy="true" aria-label="正在翻译">
                              <div className="h-3.5 w-[92%] rounded-md crystal-shimmer" />
                              <div className="h-3.5 w-[68%] rounded-md crystal-shimmer" />
                            </div>
                          ) : error ? (
                            <div className="space-y-2">
                              <div className="flex items-start gap-2 text-[13px] leading-relaxed text-rose-600 dark:text-rose-400">
                                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                                <span>{error}</span>
                              </div>
                              {missingEnvProvider && (
                                <div className="flex flex-wrap items-center gap-3">
                                  <button
                                    type="button"
                                    onClick={() => onSwitchProvider('bing')}
                                    className="text-xs font-medium text-[#0071e3] dark:text-[#60aeff] hover:underline cursor-pointer"
                                  >
                                    一键切换免 Key 必应翻译 →
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onSwitchProvider('gemini')}
                                    className="text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-[#0071e3] dark:hover:text-[#60aeff] hover:underline cursor-pointer"
                                  >
                                    或切换 Gemini
                                  </button>
                                </div>
                              )}
                            </div>
                          ) : (
                            <p
                              style={{ fontSize: `${baseFs + 0.5}px` }}
                              className="leading-[1.6] font-medium text-slate-950 dark:text-white break-words whitespace-pre-wrap"
                            >
                              {translatedText}
                            </p>
                          )}
                        </div>

                        <VoiceButton
                          role="target"
                          label="朗读译文"
                          active={speakingRole === 'target'}
                          loading={loadingAudioRole === 'target'}
                          disabled={loading || !translatedText}
                          onClick={handleSpeakTarget}
                        />
                      </div>
                      {!loading && !error && insightsForTarget && renderInsightsHeaderStrip()}
                    </div>
                  </>
                );
              })()}

              {/* Complete Single-Word POS & Multi-Sense Definitions (Chinese + English) */}
              {wordInsights?.dictInfo && (wordInsights.dictInfo.translation || wordInsights.dictInfo.definition) && (() => {
                const zhLines = parseDefinitionLines(wordInsights.dictInfo.translation || '');
                const enLines = parseDefinitionLines(wordInsights.dictInfo.definition || '').slice(0, 2);
                if (zhLines.length === 0 && enLines.length === 0) return null;
                return (
                  <div
                    style={{ fontSize: `${Math.max(11, baseFs - 1.5)}px` }}
                    className="pt-2 border-t border-slate-900/[0.06] dark:border-white/[0.08] space-y-1 leading-relaxed"
                  >
                    {zhLines.slice(0, 5).map((item, idx) => (
                      <div key={`zh-${idx}`} className="flex items-baseline gap-1.5 text-slate-700 dark:text-slate-200">
                        {item.pos ? (
                          <span className="font-mono text-[0.85em] font-semibold text-[#0071e3] dark:text-[#60aeff] shrink-0">
                            {item.pos}
                          </span>
                        ) : null}
                        <span className="break-words">{item.text}</span>
                      </div>
                    ))}
                    {enLines.length > 0 && (
                      <div className="pt-0.5 text-[0.92em] text-slate-500 dark:text-slate-400 space-y-0.5">
                        {enLines.map((item, idx) => (
                          <div key={`en-${idx}`} className="flex items-baseline gap-1.5">
                            {item.pos ? (
                              <span className="font-mono text-[0.85em] text-slate-400 dark:text-slate-500 shrink-0">
                                {item.pos}
                              </span>
                            ) : null}
                            <span className="break-words">{item.text}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Etymology & Morpheme Memory Section */}
              {wordInsights?.etymologyEligible && onToggleEtymology && onSelectCognate && (
                <div style={{ fontSize: `${Math.max(11, baseFs - 2)}px` }}>
                  <WordEtymologyBlock
                    word={wordInsights.word}
                    eligible={wordInsights.etymologyEligible}
                    expanded={etymologyExpanded}
                    loading={etymologyLoading}
                    etymology={wordInsights.etymology}
                    onToggleExpand={onToggleEtymology}
                    onSelectCognate={onSelectCognate}
                    variant="popover"
                  />
                </div>
              )}

              {/* Bilingual Example Sentence for Single Word */}
              {wordInsights?.exampleSentence && (
                <div
                  style={{ fontSize: `${Math.max(11, baseFs - 1.5)}px` }}
                  className="pt-2 border-t border-slate-900/[0.06] dark:border-white/[0.08] space-y-1 leading-relaxed"
                >
                  <div className="text-[11px] font-medium text-slate-400 dark:text-slate-500">例句</div>
                  <div className="flex items-start gap-1.5">
                    <p className="flex-1 min-w-0 text-slate-700 dark:text-slate-200 break-words">
                      {wordInsights.exampleSentence}
                    </p>
                    {onSpeakSentence && (
                      <button
                        type="button"
                        onClick={() => onSpeakSentence(wordInsights.exampleSentence!, 'en-US')}
                        title="朗读英文例句"
                        aria-label="朗读英文例句"
                        className="shrink-0 w-6 h-6 mt-0.5 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" strokeWidth={1.9} />
                      </button>
                    )}
                  </div>
                  {wordInsights.exampleSentenceZh && (
                    <div className="flex items-start gap-1.5">
                      <p className="flex-1 min-w-0 text-[0.93em] text-slate-500 dark:text-slate-400 break-words">
                        {wordInsights.exampleSentenceZh}
                      </p>
                      {onSpeakSentence && (
                        <button
                          type="button"
                          onClick={() => onSpeakSentence(wordInsights.exampleSentenceZh!, 'zh-CN')}
                          title="朗读中文例句"
                          aria-label="朗读中文例句"
                          className="shrink-0 w-6 h-6 mt-0.5 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" strokeWidth={1.9} />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Footer: Plan A Quick Switcher (3 Pinned + Smart Overflow Menu) & Corner Notice/TTS */}
            <div className="relative z-20 shrink-0 flex items-center justify-between gap-2 pl-3.5 pr-4 py-2 rounded-b-[24px] border-t border-slate-900/[0.06] dark:border-white/[0.09] bg-white/35 dark:bg-white/[0.025]">
              <div
                ref={moreMenuRef}
                className="gm-pill-track relative flex items-center gap-0.5 shrink-0"
                role="group"
                aria-label="快速切换翻译引擎"
              >
                <ElasticPillIndicator pillRef={footerPillRef} variant="accent" className="rounded-lg" />
                {PINNED_QUICK_PROVIDERS.map((id, idx) => (
                  <button
                    key={id}
                    type="button"
                    data-pill-key={id}
                    onClick={() => {
                      setMoreMenuOpen(false);
                      onSwitchProvider(id);
                    }}
                    title={`${PROVIDER_META[id].label}（快捷键 ${idx + 1}）`}
                    className={`relative z-10 inline-flex items-center justify-center h-[26px] px-2 text-[11.5px] leading-none font-medium rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                      provider === id && !moreMenuOpen
                        ? 'text-[#0071e3] dark:text-[#60aeff]'
                        : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    {PROVIDER_META[id].shortLabel}
                  </button>
                ))}

                {/* 4th Smart Overflow Slot: shows active overflow engine or '更多' */}
                <div className="relative z-10 inline-flex items-center shrink-0">
                  <button
                    type="button"
                    data-pill-key="__more__"
                    onClick={() => setMoreMenuOpen((v) => !v)}
                    aria-expanded={moreMenuOpen}
                    aria-haspopup="menu"
                    title="更多引擎：Gemini · 通义千问 · Google（快捷键 1-6）"
                    className={`inline-flex items-center justify-center gap-0.5 h-[26px] px-2 text-[11.5px] leading-none font-medium rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                      isOverflowActive || moreMenuOpen
                        ? 'text-[#0071e3] dark:text-[#60aeff]'
                        : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    <span>{isOverflowActive ? PROVIDER_META[provider].shortLabel : '更多'}</span>
                    <ChevronDown className={`w-3 h-3 shrink-0 transition-transform duration-200 ${moreMenuOpen ? 'rotate-180' : ''}`} />
                  </button>

                  <AnimatePresence>
                    {moreMenuOpen && (
                      <motion.div
                        role="menu"
                        aria-label="全部翻译引擎"
                        initial={{ opacity: 0, scale: 0.94, y: 6 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 4 }}
                        transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
                        style={{ transformOrigin: 'bottom left' }}
                        className="crystal-popover absolute bottom-[calc(100%+10px)] left-0 z-30 w-[244px] rounded-2xl p-2 space-y-2"
                      >
                        <div>
                          <div className="px-2 pb-1 text-[10px] font-medium text-slate-400 dark:text-slate-500 flex items-center justify-between">
                            <span>免配置免费</span>
                            <span>免 Key</span>
                          </div>
                          <div className="grid grid-cols-2 gap-1">
                            {FREE_MENU_PROVIDERS.map((id) => {
                              const shortcut = ALL_QUICK_PROVIDERS.indexOf(id) + 1;
                              const active = provider === id;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setMoreMenuOpen(false);
                                    onSwitchProvider(id);
                                  }}
                                  className={`flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-xl text-[11.5px] font-medium transition-colors cursor-pointer ${
                                    active
                                      ? 'bg-[#0071e3]/14 text-[#0071e3] dark:bg-[#3898ff]/22 dark:text-[#60aeff]'
                                      : 'text-slate-700 hover:bg-slate-900/[0.05] dark:text-slate-200 dark:hover:bg-white/[0.08]'
                                  }`}
                                >
                                  <span className="truncate">{PROVIDER_META[id].shortLabel}</span>
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0">{shortcut}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>

                        <div className="h-px bg-slate-900/[0.07] dark:bg-white/[0.09]" />

                        <div>
                          <div className="px-2 pb-1 text-[10px] font-medium text-slate-400 dark:text-slate-500 flex items-center justify-between">
                            <span>AI 与词典引擎</span>
                            <span>按 1–6 秒切</span>
                          </div>
                          <div className="grid grid-cols-2 gap-1">
                            {AI_MENU_PROVIDERS.map((id) => {
                              const shortcut = ALL_QUICK_PROVIDERS.indexOf(id) + 1;
                              const active = provider === id;
                              return (
                                <button
                                  key={id}
                                  type="button"
                                  role="menuitem"
                                  onClick={() => {
                                    setMoreMenuOpen(false);
                                    onSwitchProvider(id);
                                  }}
                                  className={`flex items-center justify-between gap-1 px-2.5 py-1.5 rounded-xl text-[11.5px] font-medium transition-colors cursor-pointer ${
                                    active
                                      ? 'bg-[#0071e3]/14 text-[#0071e3] dark:bg-[#3898ff]/22 dark:text-[#60aeff]'
                                      : 'text-slate-700 hover:bg-slate-900/[0.05] dark:text-slate-200 dark:hover:bg-white/[0.08]'
                                  }`}
                                >
                                  <span className="truncate">{PROVIDER_META[id].shortLabel}</span>
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0">{shortcut}</span>
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </div>
              <span
                role="link"
                tabIndex={0}
                onClick={() => {
                  const target =
                    wordInsights?.dictInfo?.canonicalWord ||
                    wordInsights?.word ||
                    sourceText.trim();
                  if (target && onInspectInDict) {
                    onInspectInDict(target);
                  } else {
                    document.getElementById('vocab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    const target =
                      wordInsights?.dictInfo?.canonicalWord ||
                      wordInsights?.word ||
                      sourceText.trim();
                    if (target && onInspectInDict) {
                      onInspectInDict(target);
                    } else {
                      document.getElementById('vocab')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }
                  }
                }}
                className="text-[11px] text-slate-500 dark:text-slate-400 cursor-pointer shrink-0 select-none"
                title={fallbackNotice || `${modelLabel} · ${ttsEngineLabel}`}
              >
                单词本
              </span>
            </div>

            {/* Invisible Edge & Corner Resize Handles */}
            <div
              onPointerDown={handleResizeStart('e')}
              title="拖动调整宽度"
              className="absolute top-4 bottom-4 right-0 w-1.5 z-20 cursor-ew-resize"
            />
            <div
              onPointerDown={handleResizeStart('w')}
              title="拖动调整宽度"
              className="absolute top-4 bottom-4 left-0 w-1.5 z-20 cursor-ew-resize"
            />
            <div
              onPointerDown={handleResizeStart('s')}
              title="拖动调整高度"
              className="absolute left-4 right-4 bottom-0 h-1.5 z-20 cursor-ns-resize"
            />
            <div
              onPointerDown={handleResizeStart('sw')}
              title="拖动调整窗口大小"
              className="absolute left-0 bottom-0 w-3.5 h-3.5 z-20 cursor-nesw-resize"
            />
            <div
              onPointerDown={handleResizeStart('se')}
              onDoubleClick={handleResetSize}
              title="拖动调整窗口大小（双击还原默认尺寸）"
              className="absolute right-0 bottom-0 w-3.5 h-3.5 z-20 cursor-nwse-resize"
            />
            <div
              ref={resizeHudRef}
              aria-hidden="true"
              style={{ opacity: 0 }}
              className="crystal-hud pointer-events-none absolute right-2.5 bottom-2.5 z-30 rounded-lg px-2 py-0.5 text-[10.5px] font-mono transition-opacity duration-150"
            />
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
});
