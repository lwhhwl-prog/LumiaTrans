import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Languages, Play, Sun, Moon, Volume2, Square, Download, ArrowLeftRight } from 'lucide-react';
import { READING_PASSAGES } from '../data/passages';
import type { ExtensionConfig, TranslationResult } from '../types';
import type { PopoverAnchor } from './CrystalPopover';

const LIGHT_BACKDROP = '/src/assets/images/crystal_light_backdrop_1796290783383.jpg';
const DARK_BACKDROP = '/src/assets/images/crystal_dark_backdrop_1796290784912.jpg';

interface SelectionStageProps {
  config: ExtensionConfig;
  isDark: boolean;
  onToggleDark: () => void;
  onToggleDirection: () => void;
  onTriggerTranslate: (text: string, anchor: PopoverAnchor) => void;
  onDownloadExtension: () => void;
  downloading: boolean;
  history: TranslationResult[];
  speakingHistoryKey: string | null;
  onSpeakText: (text: string, lang: string, historyKey?: string) => void;
}

export const SelectionStage: React.FC<SelectionStageProps> = React.memo(({
  config,
  isDark,
  onToggleDark,
  onToggleDirection,
  onTriggerTranslate,
  onDownloadExtension,
  downloading,
  history,
  speakingHistoryKey,
  onSpeakText,
}) => {
  const [activePassageId, setActivePassageId] = useState<string>(READING_PASSAGES[0].id);
  const [customText, setCustomText] = useState<string>(
    'Paste any English or Chinese paragraph here, then highlight any phrase to test inline selection translation and bilingual voice playback.',
  );
  const [microTrigger, setMicroTrigger] = useState<{ text: string; x: number; y: number } | null>(null);
  const [imgFailed, setImgFailed] = useState(false);

  const stageCardRef = useRef<HTMLDivElement>(null);
  const stageCardRectRef = useRef<{ left: number; top: number } | null>(null);
  const firstParagraphRef = useRef<HTMLParagraphElement>(null);
  const mouseUpTimerRef = useRef<number | null>(null);
  const sheenRafRef = useRef<number | null>(null);

  useEffect(() => {
    const invalidateRect = () => {
      stageCardRectRef.current = null;
    };
    window.addEventListener('resize', invalidateRect, { passive: true });
    window.addEventListener('scroll', invalidateRect, { passive: true });
    return () => {
      window.removeEventListener('resize', invalidateRect);
      window.removeEventListener('scroll', invalidateRect);
      if (mouseUpTimerRef.current !== null) window.clearTimeout(mouseUpTimerRef.current);
      if (sheenRafRef.current !== null) window.cancelAnimationFrame(sheenRafRef.current);
    };
  }, []);

  const activePassage = useMemo(
    () => READING_PASSAGES.find((p) => p.id === activePassageId) || READING_PASSAGES[0],
    [activePassageId],
  );
  const isCustomMode = activePassageId === 'custom';

  const clampAnchor = useCallback((rawX: number, rawY: number): PopoverAnchor => {
    const cardW = 396;
    const cardH = 240;
    const x = Math.max(16, Math.min(window.innerWidth - cardW - 16, rawX));
    const preferBelow = rawY + cardH + 20 < window.innerHeight;
    const y = preferBelow ? Math.max(76, rawY + 12) : Math.max(76, rawY - cardH - 14);
    return { x, y };
  }, []);

  const handleCardPointerEnter = useCallback(() => {
    const card = stageCardRef.current;
    if (!card) return;
    const rect = card.getBoundingClientRect();
    stageCardRectRef.current = { left: rect.left, top: rect.top };
  }, []);

  // Zero-re-render, zero-forced-reflow rAF pointer sheen update on reading surface
  const handleCardPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const card = stageCardRef.current;
    if (!card || sheenRafRef.current !== null) return;
    const clientX = e.clientX;
    const clientY = e.clientY;
    sheenRafRef.current = window.requestAnimationFrame(() => {
      sheenRafRef.current = null;
      let rect = stageCardRectRef.current;
      if (!rect) {
        const measured = card.getBoundingClientRect();
        rect = { left: measured.left, top: measured.top };
        stageCardRectRef.current = rect;
      }
      card.style.setProperty('--mx', `${Math.round(clientX - rect.left)}px`);
      card.style.setProperty('--my', `${Math.round(clientY - rect.top)}px`);
    });
  }, []);

  const handleMouseUp = useCallback(
    (e: React.MouseEvent) => {
      const altKey = e.altKey;
      const clientX = e.clientX;
      const clientY = e.clientY;
      if (mouseUpTimerRef.current !== null) window.clearTimeout(mouseUpTimerRef.current);
      mouseUpTimerRef.current = window.setTimeout(() => {
        mouseUpTimerRef.current = null;
        const sel = window.getSelection();
        const text = sel ? sel.toString().trim() : '';
        if (!text) {
          setMicroTrigger(null);
          return;
        }

        if (config.triggerMode === 'alt' && !altKey) {
          setMicroTrigger(null);
          return;
        }

        const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
        const rect = range ? range.getBoundingClientRect() : null;
        const baseX = rect && rect.width > 0 ? rect.left : clientX;
        const baseY = rect && rect.height > 0 ? rect.bottom : clientY;

        if (config.triggerMode === 'instant') {
          setMicroTrigger(null);
          onTriggerTranslate(text, clampAnchor(baseX, baseY));
        } else {
          const triggerX = Math.max(16, Math.min(window.innerWidth - 52, (rect ? rect.right : clientX) + 8));
          const triggerY = Math.max(72, Math.min(window.innerHeight - 52, baseY + 6));
          setMicroTrigger({ text, x: triggerX, y: triggerY });
        }
      }, 10);
    },
    [clampAnchor, config.triggerMode, onTriggerTranslate],
  );

  const handleDemoHighlight = useCallback(() => {
    setMicroTrigger(null);
    const targetText = isCustomMode ? customText.trim() : activePassage.demoPhrase;
    if (!targetText) return;

    const el = firstParagraphRef.current || stageCardRef.current;
    const rect = el ? el.getBoundingClientRect() : { left: window.innerWidth / 2 - 190, bottom: 280 };
    const anchor = clampAnchor(rect.left + 24, Math.min(rect.bottom, window.innerHeight - 280));
    onTriggerTranslate(targetText, anchor);
  }, [activePassage.demoPhrase, clampAnchor, customText, isCustomMode, onTriggerTranslate]);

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
          onPointerEnter={handleCardPointerEnter}
          onPointerMove={handleCardPointerMove}
          className="crystal-panel crystal-sheen rounded-[28px] overflow-hidden transition-colors duration-200"
        >
          {/* Workspace Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-4 px-6 py-4 border-b border-slate-900/[0.06] dark:border-white/[0.08]">
            <div
              className="liquid-segment flex items-center gap-1 p-1 rounded-xl"
              role="tablist"
              aria-label="选择测试文本"
            >
              {READING_PASSAGES.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={activePassageId === p.id}
                  onClick={() => {
                    setActivePassageId(p.id);
                    setMicroTrigger(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                    activePassageId === p.id
                      ? 'liquid-segment-active'
                      : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {p.tabLabel}
                </button>
              ))}
              <button
                type="button"
                role="tab"
                aria-selected={isCustomMode}
                onClick={() => {
                  setActivePassageId('custom');
                  setMicroTrigger(null);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all duration-150 whitespace-nowrap shrink-0 cursor-pointer ${
                  isCustomMode
                    ? 'liquid-segment-active'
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
            onMouseDown={() => setMicroTrigger(null)}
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
                  onMouseUp={handleMouseUp}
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

                {activePassage.paragraphs.map((para, idx) => (
                  <p
                    key={idx}
                    ref={idx === 0 ? firstParagraphRef : undefined}
                    className="text-[16px] md:text-[17px] leading-[1.82] text-slate-700 dark:text-slate-200 tracking-[0.005em]"
                  >
                    {para}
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
                TTS：{config.ttsEngine === 'gemini-tts'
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

        {/* Recent Translations Strip (appears cleanly once the user translates) */}
        {history.length > 0 && (
          <div className="mt-8">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-slate-700 dark:text-slate-300">最近划词朗读记录</h3>
              <span className="text-xs text-slate-400 font-mono tabular-nums">{history.length} 条</span>
            </div>
            <div className="divide-y divide-slate-900/[0.06] dark:divide-white/[0.08] border-y border-slate-900/[0.06] dark:border-white/[0.08]">
              {history.slice(0, 4).map((item) => {
                const srcKey = `${item.timestamp}-src`;
                const tgtKey = `${item.timestamp}-tgt`;
                return (
                  <div
                    key={item.timestamp}
                    className="py-3.5 grid grid-cols-1 md:grid-cols-2 gap-3 md:gap-8 items-start"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[13.5px] leading-relaxed text-slate-600 dark:text-slate-400 line-clamp-2">
                        {item.sourceText}
                      </p>
                      <button
                        type="button"
                        onClick={() => onSpeakText(item.sourceText, item.sourceLang, srcKey)}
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
                      <button
                        type="button"
                        onClick={() => onSpeakText(item.translatedText, item.targetLang, tgtKey)}
                        aria-label="朗读历史译文"
                        title="朗读译文"
                        className={`shrink-0 w-7 h-7 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                          speakingHistoryKey === tgtKey
                            ? 'bg-[#0071e3]/12 text-[#0071e3] dark:text-[#60aeff]'
                            : 'text-slate-400 hover:text-slate-900 dark:hover:text-white'
                        }`}
                      >
                        {speakingHistoryKey === tgtKey ? <Square className="w-3 h-3 fill-current" /> : <Volume2 className="w-3.5 h-3.5" />}
                      </button>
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
              onTriggerTranslate(target.text, clampAnchor(target.x - 160, target.y));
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
    </section>
  );
});
