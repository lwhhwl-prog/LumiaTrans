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

export interface PopoverAnchor {
  x: number;
  y: number;
  originX?: number;
  originY?: number;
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
  onToggleEtymology?: () => void;
  onSelectCognate?: (word: string) => void;
  onBackWordTrail?: () => void;
  vocabSaved?: boolean;
  vocabLookupCount?: number;
  onToggleVocab?: () => void;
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
  onToggleEtymology,
  onSelectCognate,
  onBackWordTrail,
  vocabSaved = false,
  vocabLookupCount = 0,
  onToggleVocab,
}) => {
  const [copied, setCopied] = useState(false);
  const [justSavedAnim, setJustSavedAnim] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [size, setSize] = useState<PopoverSize>(() => loadSavedPopoverSize());
  const copyTimerRef = useRef<number | null>(null);
  const saveAnimTimerRef = useRef<number | null>(null);
  const moreMenuRef = useRef<HTMLDivElement | null>(null);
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
    if (!visible) setMoreMenuOpen(false);
  }, [anchor.x, anchor.y, visible]);

  // Close overflow engine menu on outside pointerdown
  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [moreMenuOpen]);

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
      } else if ((e.key === 's' || e.key === 'S') && onToggleVocab && isVocabEligible(sourceText) && translatedText && !loading) {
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
      } else if (e.key === 'Escape' && moreMenuOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [visible, moreMenuOpen, onSwitchProvider, wordTrail.length, onBackWordTrail, onToggleVocab, sourceText, translatedText, loading, vocabSaved]);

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

            {/* Header: draggable specular glass strip */}
            <div
              onPointerDown={handleDragStart}
              title="按住拖动窗口位置"
              className="relative z-10 shrink-0 flex items-center justify-between px-4 py-2.5 rounded-t-[24px] border-b border-slate-900/[0.06] dark:border-white/[0.09] cursor-grab active:cursor-grabbing select-none touch-none"
            >
              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 min-w-0">
                {wordTrail.length > 0 && onBackWordTrail ? (
                  <button
                    type="button"
                    onClick={onBackWordTrail}
                    title={`返回上一个词：${wordTrail[wordTrail.length - 1]}`}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 -ml-1 rounded-md text-slate-700 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:text-slate-200 dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3 shrink-0" />
                    <span className="max-w-[92px] truncate font-medium">{wordTrail[wordTrail.length - 1]}</span>
                  </button>
                ) : (
                  <span className="font-display font-semibold text-slate-950 dark:text-white tracking-tight whitespace-nowrap shrink-0">
                    Lumina
                  </span>
                )}
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={onSwapDirection}
                  disabled={loading}
                  title="一键中英文互译切换"
                  aria-label="一键中英文互译切换"
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-slate-700 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:text-slate-200 dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
                >
                  <span>{LANG_SHORT[sourceLang] || 'EN'}</span>
                  <ArrowLeftRight className="w-3 h-3 opacity-80" />
                  <span>{LANG_SHORT[targetLang] || '中文'}</span>
                </button>
                {elapsedMs !== null && !loading && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-400 dark:text-slate-500 whitespace-nowrap shrink-0">
                      {elapsedMs}ms
                    </span>
                  </>
                )}
                {vocabSaved && vocabLookupCount >= 2 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums text-[11px] text-[#0071e3] dark:text-[#60aeff] whitespace-nowrap shrink-0">
                      已查 {vocabLookupCount} 次
                    </span>
                  </>
                )}
              </div>

              <div className="flex items-center gap-0.5 shrink-0">
                {onToggleVocab && isVocabEligible(sourceText) && (
                  <button
                    type="button"
                    disabled={loading || !translatedText}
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
                    title={vocabSaved ? '已收入水晶单词本（点击移除 · 快捷键 S）' : '收入水晶单词本（快捷键 S）'}
                    aria-label={vocabSaved ? '已收入水晶单词本' : '收入水晶单词本'}
                    className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-all duration-150 cursor-pointer disabled:opacity-35 ${
                      vocabSaved
                        ? 'bg-sky-500/[0.12] dark:bg-sky-400/[0.18] ring-1 ring-sky-500/25'
                        : 'text-slate-400 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09]'
                    } ${justSavedAnim ? 'scale-115' : 'scale-100'}`}
                  >
                    <CrystalBookmarkIcon filled={vocabSaved} className="w-[15px] h-[15px]" />
                  </button>
                )}
                {sourceText.trim() && (
                  <a
                    href={`https://dict.youdao.com/w/${encodeURIComponent(sourceText.trim())}/`}
                    target="_blank"
                    rel="noopener noreferrer"
                    title="前往网页版有道词典查询"
                    aria-label="前往网页版有道词典查询"
                    className="w-7 h-7 rounded-lg inline-flex items-center justify-center bg-[#e11d48]/[0.1] text-[#e11d48] hover:bg-[#e11d48]/[0.18] dark:bg-[#fb7185]/[0.16] dark:text-[#fb7185] dark:hover:bg-[#fb7185]/[0.26] transition-colors cursor-pointer"
                  >
                    <BookOpen className="w-3.5 h-3.5" strokeWidth={2} />
                  </a>
                )}
                <button
                  type="button"
                  onClick={onTogglePin}
                  title={pinned ? '取消固定' : '固定卡片'}
                  aria-label={pinned ? '取消固定' : '固定卡片'}
                  className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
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
                  className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-900/[0.05] dark:hover:text-white dark:hover:bg-white/[0.09] disabled:opacity-35 transition-colors cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title="前往模型与语音设置"
                  aria-label="前往模型与语音设置"
                  className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-900/[0.05] dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  title="关闭 (Esc)"
                  aria-label="关闭翻译卡片"
                  className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-slate-800 hover:bg-slate-900/[0.05] dark:hover:text-white dark:hover:bg-white/[0.09] transition-colors cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Body: Original + Translated with independent TTS speaker icons */}
            <div
              className={`relative z-10 flex-1 min-h-0 px-4 py-3.5 space-y-3 overflow-y-auto ${
                size.height ? '' : 'max-h-[340px]'
              }`}
            >
              {/* Source text row + US-first dual phonetics for single English word */}
              <div className="space-y-1">
                <div className="flex items-start justify-between gap-2.5">
                  <p className="text-[13.5px] leading-relaxed text-slate-600 dark:text-slate-300 break-words flex-1">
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
              </div>

              <div className="h-px bg-gradient-to-r from-transparent via-slate-900/[0.09] dark:via-white/[0.12] to-transparent" />

              {/* Translated text row */}
              <div className="flex items-start justify-between gap-2.5 min-h-[44px]">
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
                    <p className="text-[15px] leading-[1.65] font-medium text-slate-950 dark:text-white break-words whitespace-pre-wrap">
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

              {/* Single-line collapsible etymology & cognate navigation (zero extra AI token when folded) */}
              {wordInsights?.etymologyEligible && onToggleEtymology && onSelectCognate && (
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
                className={`text-[11px] truncate max-w-[148px] ${
                  fallbackNotice
                    ? 'text-amber-600 dark:text-amber-300 font-medium'
                    : 'text-slate-400 dark:text-slate-500'
                }`}
                title={fallbackNotice || `${modelLabel} · ${ttsEngineLabel}`}
              >
                {fallbackNotice || ttsEngineLabel}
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
