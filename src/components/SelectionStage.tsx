import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Languages, Play, Sun, Moon, Volume2, Square, Download, ArrowLeftRight, Copy, Check } from 'lucide-react';
import { READING_PASSAGES } from '../data/passages';
import type { ExtensionConfig, TranslationResult, VocabEntry } from '../types';
import type { PopoverAnchor } from './CrystalPopover';
import { extractContextSentence } from '../lib/vocab';
import {
  ElasticPillIndicator,
  SpotlightOverlay,
  useElasticPill,
  useSpotlightPointer,
} from './GlassMotionPrimitives';

const LIGHT_BACKDROP = '/src/assets/images/crystal_light_backdrop_1796290783383.jpg';
const DARK_BACKDROP = '/src/assets/images/crystal_dark_backdrop_1796290784912.jpg';

const HISTORY_PROVIDER_LABEL: Record<string, string> = {
  deepseek: 'DeepSeek',
  gemini: 'Gemini',
  qwen: 'Qwen',
  youdao: '有道',
  bing: '必应',
  google: 'Google',
};

interface SelectionStageProps {
  config: ExtensionConfig;
  isDark: boolean;
  onToggleDark: () => void;
  onToggleDirection: () => void;
  onTriggerTranslate: (text: string, anchor: PopoverAnchor, meta?: { contextSentence?: string; sourceTitle?: string }) => void;
  onReopenHistoryItem: (item: TranslationResult, anchor: PopoverAnchor) => void;
  onDownloadExtension: () => void;
  downloading: boolean;
  history: TranslationResult[];
  speakingHistoryKey: string | null;
  onSpeakText: (text: string, lang: string, historyKey?: string) => void;
  vocabEntries: VocabEntry[];
  vocabHighlightEnabled: boolean;
  onMarkVocabMastered: (id: string) => void;
}

export const SelectionStage: React.FC<SelectionStageProps> = React.memo(({
  config,
  isDark,
  onToggleDark,
  onToggleDirection,
  onTriggerTranslate,
  onReopenHistoryItem,
  onDownloadExtension,
  downloading,
  history,
  speakingHistoryKey,
  onSpeakText,
  vocabEntries,
  vocabHighlightEnabled,
  onMarkVocabMastered,
}) => {
  const [activePassageId, setActivePassageId] = useState<string>(READING_PASSAGES[0].id);
  const [customText, setCustomText] = useState<string>(
    'Paste any English or Chinese paragraph here, then highlight any phrase to test inline selection translation and bilingual voice playback.',
  );
  const [microTrigger, setMicroTrigger] = useState<{
    text: string;
    x: number;
    y: number;
    contextSentence?: string;
    sourceTitle?: string;
  } | null>(null);
  const [imgFailed, setImgFailed] = useState(false);
  const [copiedHistoryTs, setCopiedHistoryTs] = useState<number | null>(null);
  const [hoverRecall, setHoverRecall] = useState<{
    entry: VocabEntry;
    x: number;
    y: number;
    placement: 'above' | 'below';
  } | null>(null);
  const copyHistoryTimerRef = useRef<number | null>(null);
  const hoverHideTimerRef = useRef<number | null>(null);

  const stageCardRef = useRef<HTMLDivElement>(null);
  const tabTrackRef = useRef<HTMLDivElement>(null);
  const firstParagraphRef = useRef<HTMLParagraphElement>(null);
  const mouseUpTimerRef = useRef<number | null>(null);

  const tabPillRef = useElasticPill(tabTrackRef, activePassageId);
  // Localized border spotlight only — ZERO 3D tilt so reading text stays razor-sharp and easy to select
  const spotlightHandlers = useSpotlightPointer<HTMLDivElement>({ tiltDeg: 0 });

  const activeVocabMap = useMemo(() => {
    const m = new Map<string, VocabEntry>();
    if (!vocabHighlightEnabled) return m;
    for (const e of vocabEntries) {
      if (e.status === 'mastered') continue;
      if (e.word.length >= 2) m.set(e.word.toLowerCase(), e);
    }
    return m;
  }, [vocabEntries, vocabHighlightEnabled]);

  const activeVocabRegex = useMemo(() => {
    if (!vocabHighlightEnabled || activeVocabMap.size === 0) return null;
    const sorted = Array.from(activeVocabMap.keys()).sort((a, b) => b.length - a.length);
    const escaped = sorted.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    try {
      return new RegExp(`(?<![A-Za-z])(${escaped.join('|')})(?![A-Za-z])`, 'gi');
    } catch {
      return null;
    }
  }, [activeVocabMap, vocabHighlightEnabled]);

  const scheduleHideRecall = useCallback(() => {
    if (hoverHideTimerRef.current !== null) window.clearTimeout(hoverHideTimerRef.current);
    hoverHideTimerRef.current = window.setTimeout(() => {
      hoverHideTimerRef.current = null;
      setHoverRecall(null);
    }, 180);
  }, []);

  const cancelHideRecall = useCallback(() => {
    if (hoverHideTimerRef.current !== null) {
      window.clearTimeout(hoverHideTimerRef.current);
      hoverHideTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    // Preload opposite theme backdrop during idle time for instant zero-flash theme toggles
    const alt = new Image();
    alt.decoding = 'async';
    alt.src = isDark ? LIGHT_BACKDROP : DARK_BACKDROP;
    return () => {
      if (mouseUpTimerRef.current !== null) window.clearTimeout(mouseUpTimerRef.current);
      if (copyHistoryTimerRef.current !== null) window.clearTimeout(copyHistoryTimerRef.current);
      if (hoverHideTimerRef.current !== null) window.clearTimeout(hoverHideTimerRef.current);
    };
  }, [isDark]);

  // Dismiss floating micro-trigger & hover recall cleanly if the page scrolls or resizes
  useEffect(() => {
    if (!microTrigger && !hoverRecall) return;
    const dismiss = () => {
      setMicroTrigger(null);
      setHoverRecall(null);
    };
    window.addEventListener('scroll', dismiss, { passive: true });
    window.addEventListener('resize', dismiss, { passive: true });
    return () => {
      window.removeEventListener('scroll', dismiss);
      window.removeEventListener('resize', dismiss);
    };
  }, [microTrigger, hoverRecall]);

  const activePassage = useMemo(
    () => READING_PASSAGES.find((p) => p.id === activePassageId) || READING_PASSAGES[0],
    [activePassageId],
  );
  const isCustomMode = activePassageId === 'custom';

  // Pre-tokenize highlighted paragraphs only when passage or active vocab changes (zero regex work on hover)
  const tokenizedParagraphs = useMemo(() => {
    return activePassage.paragraphs.map((para) => {
      if (!activeVocabRegex) return [{ text: para, entry: null as VocabEntry | null }];
      return para.split(activeVocabRegex).map((segment) => ({
        text: segment,
        entry: activeVocabMap.get(segment.toLowerCase()) || null,
      }));
    });
  }, [activePassage.paragraphs, activeVocabMap, activeVocabRegex]);

  const clampAnchor = useCallback((rawX: number, rawY: number, originX?: number, originY?: number): PopoverAnchor => {
    const cardW = 396;
    const cardH = 240;
    const x = Math.max(16, Math.min(window.innerWidth - cardW - 16, rawX));
    const preferBelow = rawY + cardH + 20 < window.innerHeight;
    const y = preferBelow ? Math.max(76, rawY + 12) : Math.max(76, rawY - cardH - 14);
    return { x, y, originX, originY };
  }, []);

  const handleMouseUp = useCallback(
    (e: React.MouseEvent) => {
      const altKey = e.altKey;
      const clientX = e.clientX;
      const clientY = e.clientY;
      const targetEl = e.target as HTMLElement | null;
      if (mouseUpTimerRef.current !== null) window.clearTimeout(mouseUpTimerRef.current);
      mouseUpTimerRef.current = window.setTimeout(() => {
        mouseUpTimerRef.current = null;

        let text = '';
        let rect: DOMRect | null = null;
        let containerFullText = '';
        if (targetEl instanceof HTMLTextAreaElement || targetEl instanceof HTMLInputElement) {
          const start = targetEl.selectionStart ?? 0;
          const end = targetEl.selectionEnd ?? 0;
          if (end > start) {
            text = targetEl.value.slice(start, end).trim();
            containerFullText = targetEl.value;
          }
        } else {
          const sel = window.getSelection();
          text = sel ? sel.toString().trim() : '';
          const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
          const rawRect = range ? range.getBoundingClientRect() : null;
          if (rawRect && (rawRect.width > 0 || rawRect.height > 0)) {
            rect = rawRect;
          }
          const anchorNode = sel?.anchorNode;
          const hostBlock =
            anchorNode instanceof Element
              ? anchorNode.closest('p, li, blockquote, article')
              : anchorNode?.parentElement?.closest('p, li, blockquote, article');
          containerFullText = hostBlock?.textContent || '';
        }

        if (!text) {
          setMicroTrigger(null);
          return;
        }

        if (config.triggerMode === 'alt' && !altKey) {
          setMicroTrigger(null);
          return;
        }

        const contextSentence = extractContextSentence(containerFullText, text);
        const sourceTitle = isCustomMode ? '自定义粘贴文本' : activePassage.title;
        const baseX = rect ? rect.left : clientX;
        const baseY = rect ? rect.bottom : clientY;

        if (config.triggerMode === 'instant') {
          setMicroTrigger(null);
          onTriggerTranslate(
            text,
            clampAnchor(baseX, baseY, rect ? rect.left + rect.width / 2 : clientX, baseY),
            { contextSentence, sourceTitle },
          );
        } else {
          const triggerX = Math.max(16, Math.min(window.innerWidth - 52, (rect ? rect.right : clientX) + 8));
          const triggerY = Math.max(72, Math.min(window.innerHeight - 52, baseY + 6));
          setMicroTrigger({ text, x: triggerX, y: triggerY, contextSentence, sourceTitle });
        }
      }, 10);
    },
    [activePassage.title, clampAnchor, config.triggerMode, isCustomMode, onTriggerTranslate],
  );

  const handleCopyHistoryTranslation = useCallback(async (ts: number, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedHistoryTs(ts);
    if (copyHistoryTimerRef.current !== null) window.clearTimeout(copyHistoryTimerRef.current);
    copyHistoryTimerRef.current = window.setTimeout(() => setCopiedHistoryTs(null), 1300);
  }, []);

  const handleDemoHighlight = useCallback(() => {
    setMicroTrigger(null);
    const targetText = isCustomMode ? customText.trim() : activePassage.demoPhrase;
    if (!targetText) return;

    const el = firstParagraphRef.current || stageCardRef.current;
    const rect = el ? el.getBoundingClientRect() : { left: window.innerWidth / 2 - 190, bottom: 280 };
    const anchor = clampAnchor(rect.left + 24, Math.min(rect.bottom, window.innerHeight - 280));
    const contextSentence = isCustomMode
      ? extractContextSentence(customText, targetText)
      : extractContextSentence(activePassage.paragraphs.join(' '), targetText);
    onTriggerTranslate(targetText, anchor, {
      contextSentence,
      sourceTitle: isCustomMode ? '自定义粘贴文本' : activePassage.title,
    });
  }, [activePassage.demoPhrase, activePassage.paragraphs, activePassage.title, clampAnchor, customText, isCustomMode, onTriggerTranslate]);

  const activeModelDisplay =
    config.provider === 'bing'
      ? '必应翻译（免费）'
      : config.provider === 'google'
        ? 'Google 翻译（免费）'
        : config.provider === 'gemini'
          ? config.geminiModel
          : config.provider === 'deepseek'
            ? config.deepseekModel
            : config.provider === 'qwen'
              ? config.qwenModel
              : `有道翻译 (${config.youdaoDomain || 'general'})`;

  return (
    <section id="playground" className="relative overflow-hidden pt-20 pb-20 lg:pt-24 lg:pb-24">
      {/* Subtle architectural glass refraction canvas */}
      <div className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
        {!imgFailed ? (
          <img
            src={isDark ? DARK_BACKDROP : LIGHT_BACKDROP}
            alt=""
            aria-hidden="true"
            decoding="async"
            fetchPriority="high"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover opacity-50 dark:opacity-45 scale-[1.01] transition-opacity duration-300"
          />
        ) : (
          <div className="h-full w-full bg-gradient-to-br from-sky-50/80 via-white to-indigo-50/70 dark:from-[#070a10] dark:via-[#0d1322] dark:to-[#0f172a]" />
        )}
        <div className="absolute inset-0 bg-gradient-to-b from-[#eef2f8]/50 via-[#eef2f8]/30 to-[#eef2f8] dark:from-[#070a10]/55 dark:via-[#070a10]/38 dark:to-[#070a10]" />
      </div>

      <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
        {/* Restrained Hero Header */}
        <div className="max-w-2xl mb-10">
          <h1
            className="font-display text-[clamp(2.15rem,4vw,3.35rem)] font-semibold tracking-[-0.03em] leading-[1.12] text-slate-950 dark:text-white"
            style={{ textWrap: 'balance' }}
          >
            划词即译，安静清晰的阅读体验
          </h1>
          <p className="mt-4 text-[16px] leading-[1.68] text-slate-600 dark:text-slate-300">
            内置免配置必应与 Google 免费翻译，支持 DeepSeek、有道、Gemini、Qwen 引擎切换，结合云端与系统语音一键朗读原文和译文。在下方文章中拖选任意词句即可体验悬浮翻译卡片。
          </p>
        </div>

        {/* Interactive Reading Surface */}
        <div
          ref={stageCardRef}
          onPointerMove={spotlightHandlers.onPointerMove}
          onPointerLeave={spotlightHandlers.onPointerLeave}
          className="crystal-panel rounded-[28px] overflow-hidden transition-colors duration-200"
        >
          <SpotlightOverlay />
          {/* Workspace Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-900/[0.06] dark:border-white/[0.08]">
            <div
              ref={tabTrackRef}
              className="liquid-segment gm-pill-track flex items-center gap-1 p-1 rounded-xl"
              role="tablist"
              aria-label="选择测试文本"
            >
              <ElasticPillIndicator pillRef={tabPillRef} variant="segment" className="rounded-lg" />
              {READING_PASSAGES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  data-pill-key={p.id}
                  aria-selected={activePassageId === p.id}
                  onClick={() => {
                    setActivePassageId(p.id);
                    setMicroTrigger(null);
                  }}
                  className={`relative z-10 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    activePassageId === p.id
                      ? 'text-slate-950 dark:text-white'
                      : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {p.tabLabel}
                </button>
              ))}
              <button
                type="button"
                role="tab"
                data-pill-key="custom"
                aria-selected={isCustomMode}
                onClick={() => {
                  setActivePassageId('custom');
                  setMicroTrigger(null);
                }}
                className={`relative z-10 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                  isCustomMode
                    ? 'text-slate-950 dark:text-white'
                    : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                }`}
              >
                自由粘贴
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onToggleDirection}
                title="点击快速切换英译中 / 中译英"
                aria-label="切换中英文翻译方向"
                className="liquid-btn-glass inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-800 dark:text-slate-100 hover:text-[#0071e3] dark:hover:text-[#60aeff] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <span>{config.targetLang.startsWith('zh') ? '英' : '中'}</span>
                <ArrowLeftRight className="w-3.5 h-3.5" />
                <span>{config.targetLang.startsWith('zh') ? '中' : '英'}</span>
              </button>

              <button
                type="button"
                onClick={onToggleDark}
                aria-label={isDark ? '切换浅色模式' : '切换深色模式'}
                className="liquid-btn-glass inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 hover:text-slate-950 dark:hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
                <span>{isDark ? '浅色' : '深色'}</span>
              </button>

              <button
                type="button"
                onClick={handleDemoHighlight}
                className="liquid-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>一键演示划词</span>
              </button>
            </div>
          </div>

          {/* Reading Body — Real mouse-selection zone */}
          <div
            onMouseUp={handleMouseUp}
            onMouseDown={() => {
              setMicroTrigger(null);
              setHoverRecall(null);
            }}
            className="px-6 py-8 md:px-10 md:py-10 cursor-text"
          >
            {isCustomMode ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                  <span>自定义文本阅读区 · 选中任意片段即可触发翻译</span>
                  <span className="font-mono tabular-nums">{customText.length} chars</span>
                </div>
                <textarea
                  value={customText}
                  onChange={(e) => setCustomText(e.target.value)}
                  rows={5}
                  className="liquid-input w-full rounded-2xl px-5 py-4 text-[16px] leading-[1.78] text-slate-800 dark:text-slate-100 resize-y"
                />
              </div>
            ) : (
              <article className="max-w-[74ch] space-y-5">
                <div className="text-xs text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-2">
                  <span>{activePassage.sourceMeta}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {config.triggerMode === 'instant'
                      ? '划词后立即弹出翻译卡片'
                      : config.triggerMode === 'alt'
                        ? '按住 Alt 键拖选文本触发翻译'
                        : '拖选任意词句后点击浮现的翻译图标'}
                  </span>
                </div>

                <h2 className="font-display text-[22px] md:text-[26px] font-semibold tracking-[-0.02em] text-slate-950 dark:text-white leading-snug">
                  {activePassage.title}
                </h2>

                {tokenizedParagraphs.map((tokens, idx) => (
                  <p
                    key={idx}
                    ref={idx === 0 ? firstParagraphRef : undefined}
                    className="text-[16px] md:text-[17px] leading-[1.82] text-slate-700 dark:text-slate-200 tracking-[0.005em]"
                  >
                    {tokens.map((tok, segIdx) => {
                      if (!tok.entry) return <React.Fragment key={segIdx}>{tok.text}</React.Fragment>;
                      const matched = tok.entry;
                      return (
                        <span
                          key={segIdx}
                          onMouseEnter={(e) => {
                            cancelHideRecall();
                            const r = e.currentTarget.getBoundingClientRect();
                            const x = Math.max(16, Math.min(window.innerWidth - 296, r.left + r.width / 2 - 138));
                            const placement: 'above' | 'below' = r.top < 176 ? 'below' : 'above';
                            const y = placement === 'above' ? r.top - 8 : r.bottom + 8;
                            setHoverRecall({ entry: matched, x, y, placement });
                          }}
                          onMouseLeave={scheduleHideRecall}
                          className="border-b-[1.5px] border-dashed border-sky-500/65 dark:border-sky-400/65 hover:bg-sky-500/[0.08] dark:hover:bg-sky-400/[0.12] rounded-[2px] transition-colors cursor-help"
                        >
                          {tok.text}
                        </span>
                      );
                    })}
                  </p>
                ))}
              </article>
            )}
          </div>

          {/* Quiet Action Footer Strip */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-3.5 border-t border-slate-900/[0.06] dark:border-white/[0.08] bg-white/30 dark:bg-white/[0.02] text-xs text-slate-500 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-2">
              <span>当前引擎：{activeModelDisplay}</span>
              <span aria-hidden="true">·</span>
              <span>
                TTS：{config.ttsEngine === 'edge-tts'
                  ? `微软神经语音 · ${config.edgeVoice.replace(/^(en-US|zh-CN|en-GB)-|MultilingualNeural$|Neural$/g, '')}（免 Key）`
                  : config.ttsEngine === 'gemini-tts'
                    ? `Gemini-TTS · ${config.geminiTtsModel} (${config.voicePersona})`
                    : `Chirp 3: HD · ${config.voicePersona}（中英双语）`}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums">语速 {config.speakingRate.toFixed(2)}×</span>
            </div>

            <button
              type="button"
              onClick={onDownloadExtension}
              disabled={downloading}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#0071e3] dark:text-[#60aeff] hover:underline whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloading ? '正在打包 Chrome 扩展…' : '导出为 Chrome 插件 (.zip)'}</span>
            </button>
          </div>
        </div>

        {/* Recent Translations Strip (clickable to reopen in floating popover with 0ms cache) */}
        {history.length > 0 && (
          <div className="mt-8">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-medium text-slate-700 dark:text-slate-300">最近划词朗读记录</h3>
                <span className="text-xs text-slate-400 dark:text-slate-500">点击条目可即时唤出翻译卡片</span>
              </div>
              <span className="text-xs text-slate-400 font-mono tabular-nums">{history.length} 条</span>
            </div>
            <div className="divide-y divide-slate-900/[0.06] dark:divide-white/[0.08] border-y border-slate-900/[0.06] dark:border-white/[0.08]">
              {history.slice(0, 4).map((item) => {
                const srcKey = `${item.timestamp}-src`;
                const tgtKey = `${item.timestamp}-tgt`;
                const isCopied = copiedHistoryTs === item.timestamp;
                return (
                  <div
                    key={item.timestamp}
                    onClick={(e) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      onReopenHistoryItem(item, clampAnchor(rect.left + 24, rect.top, e.clientX, e.clientY));
                    }}
                    className="py-3.5 px-2 -mx-2 rounded-xl grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-8 items-start hover:bg-slate-900/[0.025] dark:hover:bg-white/[0.03] transition-colors cursor-pointer group"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
                        <p className="text-[13.5px] leading-relaxed text-slate-600 dark:text-slate-400 group-hover:text-slate-900 dark:group-hover:text-slate-200 transition-colors line-clamp-2">
                          {item.sourceText}
                        </p>
                        <div className="text-[11px] text-slate-400 dark:text-slate-500 font-mono tabular-nums">
                          {HISTORY_PROVIDER_LABEL[item.provider] || item.provider}
                          <span className="mx-1.5" aria-hidden="true">·</span>
                          {item.elapsedMs}ms
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onSpeakText(item.sourceText, item.sourceLang, srcKey);
                        }}
                        aria-label="朗读历史原文"
                        title="朗读原文"
                        className={`shrink-0 w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                          speakingHistoryKey === srcKey
                            ? 'bg-[#0071e3]/12 text-[#0071e3] dark:text-[#60aeff]'
                            : 'text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {speakingHistoryKey === srcKey ? <Square className="w-3 h-3 fill-current" /> : <Volume2 className="w-3.5 h-3.5" />}
                      </button>
                    </div>
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[14px] leading-relaxed font-medium text-slate-900 dark:text-slate-100 line-clamp-2">
                        {item.translatedText}
                      </p>
                      <div className="flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleCopyHistoryTranslation(item.timestamp, item.translatedText);
                          }}
                          aria-label="复制历史译文"
                          title={isCopied ? '已复制译文' : '复制译文'}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-slate-900 dark:hover:text-white transition-colors cursor-pointer"
                        >
                          {isCopied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSpeakText(item.translatedText, item.targetLang, tgtKey);
                          }}
                          aria-label="朗读历史译文"
                          title="朗读译文"
                          className={`w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                            speakingHistoryKey === tgtKey
                              ? 'bg-[#0071e3]/12 text-[#0071e3] dark:text-[#60aeff]'
                              : 'text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {speakingHistoryKey === tgtKey ? <Square className="w-3 h-3 fill-current" /> : <Volume2 className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Floating Micro-Trigger on text selection */}
      <AnimatePresence>
        {microTrigger && (
          <motion.button
            type="button"
            initial={{ opacity: 0, scale: 0.86, y: 4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.9, y: 2 }}
            transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => {
              const target = microTrigger;
              setMicroTrigger(null);
              onTriggerTranslate(
                target.text,
                clampAnchor(target.x - 160, target.y, target.x + 18, target.y + 18),
                { contextSentence: target.contextSentence, sourceTitle: target.sourceTitle },
              );
            }}
            style={{ left: `${microTrigger.x}px`, top: `${microTrigger.y}px` }}
            aria-label="使用 Lumina 翻译选中文本"
            title="点击展开 Lumina 翻译"
            className="crystal-trigger fixed z-40 w-9 h-9 rounded-[12px] inline-flex items-center justify-center text-slate-900 dark:text-white hover:text-[#0071e3] dark:hover:text-[#60aeff] cursor-pointer"
          >
            <Languages className="w-4 h-4" strokeWidth={1.9} />
          </motion.button>
        )}
      </AnimatePresence>

      {/* 0ms Hover Recall Mini-Card for Unmastered Vocabulary Words */}
      <AnimatePresence>
        {hoverRecall && (
          <motion.div
            initial={{ opacity: 0, y: hoverRecall.placement === 'above' ? 4 : -4, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: hoverRecall.placement === 'above' ? 2 : -2, scale: 0.98 }}
            transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
            onMouseEnter={cancelHideRecall}
            onMouseLeave={scheduleHideRecall}
            style={{
              left: `${hoverRecall.x}px`,
              top: `${hoverRecall.y}px`,
              ...(hoverRecall.placement === 'above' ? { transform: 'translateY(-100%)' } : {}),
            }}
            className="crystal-popover fixed z-40 w-[276px] rounded-2xl px-3.5 py-2.5 text-xs shadow-xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-baseline gap-1.5 flex-wrap">
                  <span className="font-semibold text-[13px] text-slate-950 dark:text-white">
                    {hoverRecall.entry.word}
                  </span>
                  {hoverRecall.entry.phoneticUs && (
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {hoverRecall.entry.phoneticUs}
                    </span>
                  )}
                </div>
                <p className="mt-1 text-[12.5px] leading-snug text-slate-700 dark:text-slate-200">
                  {hoverRecall.entry.translation}
                </p>
              </div>
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const lang = /[\u4e00-\u9fff]/.test(hoverRecall.entry.word) ? 'zh-CN' : 'en-US';
                    onSpeakText(hoverRecall.entry.word, lang, `recall-${hoverRecall.entry.id}`);
                  }}
                  title="朗读发音"
                  className="w-6 h-6 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-[#0071e3] hover:bg-slate-900/[0.05] dark:text-slate-400 dark:hover:text-[#60aeff] dark:hover:bg-white/[0.09] cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onMarkVocabMastered(hoverRecall.entry.id);
                    setHoverRecall(null);
                  }}
                  title="标记已掌握（立即消除虚线）"
                  className="inline-flex items-center gap-0.5 px-1.5 h-6 rounded-lg text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/12 dark:text-emerald-400 dark:hover:bg-emerald-400/15 cursor-pointer whitespace-nowrap"
                >
                  <Check className="w-3 h-3" />
                  <span>已掌握</span>
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
});
