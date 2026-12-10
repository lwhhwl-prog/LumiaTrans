import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  Headphones,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type { VocabEntry, VocabSrsGrade, VocabStatus } from '../types';
import {
  exportVocabToAnkiCsv,
  exportVocabToJson,
  isVocabDueForReview,
  parseImportedVocabJson,
} from '../lib/vocab';
import { CrystalBookmarkIcon } from './CrystalBookmarkIcon';
import { ElasticPillIndicator, useElasticPill } from './GlassMotionPrimitives';

type VocabFilterId = 'all' | 'due' | 'new' | 'frequent' | 'mastered';

interface VocabStudioProps {
  entries: VocabEntry[];
  highlightEnabled: boolean;
  onToggleHighlight: () => void;
  onGradeEntry: (id: string, grade: VocabSrsGrade) => void;
  onSetStatus: (id: string, status: VocabStatus) => void;
  onDeleteEntry: (id: string) => void;
  onImportEntries: (entries: VocabEntry[]) => number;
  onSeedStarterDemo: () => void;
  onSpeakText: (text: string, lang: string, key?: string) => Promise<void> | void;
  onStopSpeech: () => void;
  speakingKey: string | null;
}

const FILTER_TABS: Array<{ id: VocabFilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'due', label: '待复习' },
  { id: 'new', label: '新收藏' },
  { id: 'frequent', label: '高频忘词' },
  { id: 'mastered', label: '已掌握' },
];

function renderHighlightedSentence(sentence: string, word: string, cloze = false) {
  if (!sentence) return null;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (!escaped) return sentence;
  const regex = new RegExp(`(${escaped})`, 'ig');
  const parts = sentence.split(regex);
  return parts.map((part, idx) => {
    if (part.toLowerCase() === word.toLowerCase()) {
      if (cloze) {
        return (
          <span
            key={idx}
            className="inline-block mx-0.5 px-2 py-0.5 rounded-md bg-sky-500/12 dark:bg-sky-400/18 text-sky-700 dark:text-sky-300 font-mono text-[13px] tracking-wider align-baseline"
          >
            {part.replace(/[A-Za-z]/g, '·')}
          </span>
        );
      }
      return (
        <mark
          key={idx}
          className="bg-sky-500/12 dark:bg-sky-400/18 text-sky-900 dark:text-sky-200 px-1 rounded-[4px] font-medium"
        >
          {part}
        </mark>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function statusLabel(status: VocabStatus): string {
  if (status === 'mastered') return '已掌握';
  if (status === 'learning') return '复习中';
  return '新收藏';
}

export const VocabStudio: React.FC<VocabStudioProps> = React.memo(({
  entries,
  highlightEnabled,
  onToggleHighlight,
  onGradeEntry,
  onSetStatus,
  onDeleteEntry,
  onImportEntries,
  onSeedStarterDemo,
  onSpeakText,
  onStopSpeech,
  speakingKey,
}) => {
  const [filter, setFilter] = useState<VocabFilterId>('all');
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const [visibleLimit, setVisibleLimit] = useState(60);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewQueue, setReviewQueue] = useState<string[]>([]);
  const [reviewIndex, setReviewIndex] = useState(0);
  const [reviewRevealed, setReviewRevealed] = useState(false);
  const [clozeContext, setClozeContext] = useState(true);
  const [audioLooping, setAudioLooping] = useState(false);
  const [audioLoopWordId, setAudioLoopWordId] = useState<string | null>(null);

  const filterTrackRef = useRef<HTMLDivElement>(null);
  const filterPillRef = useElasticPill(filterTrackRef, filter);
  const importInputRef = useRef<HTMLInputElement>(null);
  const statusTimerRef = useRef<number | null>(null);
  const loopStopRef = useRef(false);
  const loopSeqRef = useRef(0);
  const loopWaitCancelRef = useRef<(() => void) | null>(null);

  const flashNote = useCallback((msg: string) => {
    setStatusNote(msg);
    if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    statusTimerRef.current = window.setTimeout(() => setStatusNote(null), 3200);
  }, []);

  useEffect(() => {
    setVisibleLimit(60);
  }, [filter, deferredQuery]);

  useEffect(() => {
    if (!reviewOpen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [reviewOpen]);

  useEffect(() => {
    return () => {
      loopStopRef.current = true;
      loopSeqRef.current += 1;
      loopWaitCancelRef.current?.();
      onStopSpeech();
      if (statusTimerRef.current !== null) window.clearTimeout(statusTimerRef.current);
    };
  }, [onStopSpeech]);

  const stats = useMemo(() => {
    const now = Date.now();
    let due = 0;
    let mastered = 0;
    let frequent = 0;
    for (const e of entries) {
      if (e.status === 'mastered') mastered += 1;
      else if (isVocabDueForReview(e, now)) due += 1;
      if (e.lookupCount >= 2 && e.status !== 'mastered') frequent += 1;
    }
    return { total: entries.length, due, mastered, frequent };
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = deferredQuery.trim().toLowerCase();
    const now = Date.now();
    return entries.filter((e) => {
      if (filter === 'due' && !isVocabDueForReview(e, now)) return false;
      if (filter === 'new' && e.status !== 'new') return false;
      if (filter === 'mastered' && e.status !== 'mastered') return false;
      if (filter === 'frequent' && !(e.lookupCount >= 2 && e.status !== 'mastered')) return false;
      if (!q) return true;
      return (
        e.word.toLowerCase().includes(q) ||
        e.translation.toLowerCase().includes(q) ||
        (e.contextSentence || '').toLowerCase().includes(q) ||
        (e.sourceTitle || '').toLowerCase().includes(q)
      );
    });
  }, [entries, filter, deferredQuery]);

  const visibleEntries = useMemo(() => filteredEntries.slice(0, visibleLimit), [filteredEntries, visibleLimit]);
  const remainingCount = Math.max(0, filteredEntries.length - visibleEntries.length);

  const entryMap = useMemo(() => {
    const m = new Map<string, VocabEntry>();
    for (const e of entries) m.set(e.id, e);
    return m;
  }, [entries]);

  const activeReviewEntry = reviewOpen && reviewQueue[reviewIndex] ? entryMap.get(reviewQueue[reviewIndex]) || null : null;

  const stopAudioLoop = useCallback(() => {
    loopStopRef.current = true;
    loopSeqRef.current += 1;
    loopWaitCancelRef.current?.();
    loopWaitCancelRef.current = null;
    setAudioLooping(false);
    setAudioLoopWordId(null);
    onStopSpeech();
  }, [onStopSpeech]);

  const closeReviewModal = useCallback(() => {
    setReviewOpen(false);
    onStopSpeech();
  }, [onStopSpeech]);

  const startAudioLoop = useCallback(async () => {
    if (audioLooping) {
      stopAudioLoop();
      return;
    }
    const targets = filteredEntries.filter((e) => e.status !== 'mastered');
    const list = targets.length > 0 ? targets : filteredEntries;
    if (list.length === 0) {
      flashNote('当前列表暂无可连播的生词。');
      return;
    }
    const mySeq = ++loopSeqRef.current;
    loopStopRef.current = false;
    setAudioLooping(true);
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const id = window.setTimeout(() => {
          loopWaitCancelRef.current = null;
          resolve();
        }, ms);
        loopWaitCancelRef.current = () => {
          window.clearTimeout(id);
          loopWaitCancelRef.current = null;
          resolve();
        };
      });

    for (const item of list) {
      if (loopStopRef.current || loopSeqRef.current !== mySeq) break;
      setAudioLoopWordId(item.id);
      const wordLang = /[\u4e00-\u9fff]/.test(item.word) ? 'zh-CN' : 'en-US';
      await onSpeakText(item.word, wordLang, `vocab-loop-word-${item.id}`);
      if (loopStopRef.current || loopSeqRef.current !== mySeq) break;
      await wait(450);
      if (loopStopRef.current || loopSeqRef.current !== mySeq) break;
      if (item.translation) {
        const transLang = /[\u4e00-\u9fff]/.test(item.translation) ? 'zh-CN' : 'en-US';
        await onSpeakText(item.translation, transLang, `vocab-loop-trans-${item.id}`);
      }
      if (loopStopRef.current || loopSeqRef.current !== mySeq) break;
      if (item.contextSentence) {
        await wait(350);
        if (loopStopRef.current || loopSeqRef.current !== mySeq) break;
        const ctxLang = /[\u4e00-\u9fff]/.test(item.contextSentence) ? 'zh-CN' : 'en-US';
        await onSpeakText(item.contextSentence, ctxLang, `vocab-loop-ctx-${item.id}`);
      }
      if (loopStopRef.current || loopSeqRef.current !== mySeq) break;
      await wait(650);
    }
    if (loopSeqRef.current === mySeq) {
      setAudioLooping(false);
      setAudioLoopWordId(null);
    }
  }, [audioLooping, filteredEntries, flashNote, onSpeakText, stopAudioLoop]);

  const handleStartReview = useCallback(() => {
    stopAudioLoop();
    const now = Date.now();
    const dueIds = entries.filter((e) => isVocabDueForReview(e, now)).map((e) => e.id);
    const fallbackIds = entries.filter((e) => e.status !== 'mastered').map((e) => e.id);
    const queue = dueIds.length > 0 ? dueIds : fallbackIds.length > 0 ? fallbackIds : entries.map((e) => e.id);
    if (queue.length === 0) {
      flashNote('单词本还是空的，先去划词点击水晶图标收藏生词吧。');
      return;
    }
    setReviewQueue(queue);
    setReviewIndex(0);
    setReviewRevealed(false);
    setReviewOpen(true);
    const first = entryMap.get(queue[0]);
    if (first) {
      const lang = /[\u4e00-\u9fff]/.test(first.word) ? 'zh-CN' : 'en-US';
      void onSpeakText(first.word, lang, `vocab-review-${first.id}`);
    }
  }, [entries, entryMap, flashNote, onSpeakText, stopAudioLoop]);

  const handleGradeCurrent = useCallback(
    (grade: VocabSrsGrade) => {
      if (!activeReviewEntry) return;
      onGradeEntry(activeReviewEntry.id, grade);
      const nextIdx = reviewIndex + 1;
      if (nextIdx >= reviewQueue.length) {
        closeReviewModal();
        flashNote(`本轮复习完成，共巩固 ${reviewQueue.length} 个词条。`);
        return;
      }
      setReviewIndex(nextIdx);
      setReviewRevealed(false);
      const nextEntry = entryMap.get(reviewQueue[nextIdx]);
      if (nextEntry) {
        const lang = /[\u4e00-\u9fff]/.test(nextEntry.word) ? 'zh-CN' : 'en-US';
        void onSpeakText(nextEntry.word, lang, `vocab-review-${nextEntry.id}`);
      }
    },
    [activeReviewEntry, closeReviewModal, entryMap, flashNote, onGradeEntry, onSpeakText, reviewIndex, reviewQueue],
  );

  // Keyboard shortcuts during SRS flashcard review (Space flip, R replay, 1/2/3 grade, Esc close)
  useEffect(() => {
    if (!reviewOpen || !activeReviewEntry) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      if (e.key === 'Escape') {
        closeReviewModal();
        return;
      }
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        setReviewRevealed((v) => !v);
        return;
      }
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        const lang = /[\u4e00-\u9fff]/.test(activeReviewEntry.word) ? 'zh-CN' : 'en-US';
        void onSpeakText(activeReviewEntry.word, lang, `vocab-review-${activeReviewEntry.id}`);
        return;
      }
      if (reviewRevealed) {
        if (e.key === '1') handleGradeCurrent('hard');
        else if (e.key === '2') handleGradeCurrent('good');
        else if (e.key === '3') handleGradeCurrent('easy');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeReviewEntry, closeReviewModal, handleGradeCurrent, onSpeakText, reviewOpen, reviewRevealed]);

  const triggerDownload = useCallback((content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, []);

  const handleExportAnki = useCallback(() => {
    if (entries.length === 0) {
      flashNote('单词本暂无词条可导出。');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(exportVocabToAnkiCsv(entries), `lumina-vocab-anki-${stamp}.csv`, 'text/csv;charset=utf-8');
    flashNote(`已导出 ${entries.length} 条 Anki CSV 词卡。`);
  }, [entries, flashNote, triggerDownload]);

  const handleExportJson = useCallback(() => {
    if (entries.length === 0) {
      flashNote('单词本暂无词条可备份。');
      return;
    }
    const stamp = new Date().toISOString().slice(0, 10);
    triggerDownload(exportVocabToJson(entries), `lumina-vocab-backup-${stamp}.json`, 'application/json;charset=utf-8');
    flashNote(`已备份 ${entries.length} 条生词记录。`);
  }, [entries, flashNote, triggerDownload]);

  const handleImportFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const parsed = parseImportedVocabJson(text);
        const added = onImportEntries(parsed);
        flashNote(`导入完成，新增或合并 ${added} 条生词记录。`);
      } catch (err) {
        flashNote(err instanceof Error ? err.message : '导入失败，请检查文件格式。');
      }
    },
    [flashNote, onImportEntries],
  );

  return (
    <section
      id="vocab"
      className="py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]"
    >
      <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
        {/* Section Heading & Quiet Unboxed Stats */}
        <div className="flex flex-wrap items-end justify-between gap-6 mb-8">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2.5">
              <CrystalBookmarkIcon filled className="w-5 h-5 shrink-0" />
              <h2 className="font-display text-2xl sm:text-[28px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white">
                水晶单词本
              </h2>
            </div>
            <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
              划词时点亮水晶即可自动收纳原句语境、音标与词源；尚未掌握的生词在阅读文章时以极淡虚线温和回显，悬停即看释义与微软神经语音。
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              <span>共收录 {stats.total} 词</span>
              <span aria-hidden="true">·</span>
              <span className={stats.due > 0 ? 'text-[#0071e3] dark:text-[#60aeff] font-medium' : ''}>
                待复习 {stats.due}
              </span>
              <span aria-hidden="true">·</span>
              <span>已掌握 {stats.mastered}</span>
              {stats.frequent > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-600 dark:text-amber-400">高频忘词 {stats.frequent}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onToggleHighlight}
              className="liquid-btn-glass inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
              title="控制阅读区中是否以淡虚线温和回显未掌握生词"
            >
              <span
                className={`inline-block w-3.5 border-b-[1.5px] border-dashed ${
                  highlightEnabled ? 'border-sky-500' : 'border-slate-400 opacity-45'
                }`}
                aria-hidden="true"
              />
              <span>阅读微高亮：{highlightEnabled ? '已开启' : '已关闭'}</span>
            </button>

            <button
              type="button"
              onClick={() => void startAudioLoop()}
              disabled={entries.length === 0}
              className={`liquid-btn-glass inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45 ${
                audioLooping
                  ? 'text-[#0071e3] dark:text-[#60aeff] ring-1 ring-[#0071e3]/30'
                  : 'text-slate-700 dark:text-slate-200'
              }`}
            >
              {audioLooping ? <Square className="w-3.5 h-3.5 fill-current" /> : <Headphones className="w-3.5 h-3.5" />}
              <span>{audioLooping ? '停止连播' : '磨耳朵连播'}</span>
            </button>

            <button
              type="button"
              onClick={handleStartReview}
              disabled={entries.length === 0}
              className="liquid-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-45"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{stats.due > 0 ? `今日复习 (${stats.due})` : '闪卡复习'}</span>
            </button>
          </div>
        </div>

        {/* Main Single-Elevation Glass Container */}
        <div className="crystal-panel rounded-[26px] overflow-hidden">
          {/* Search, Segmented Filter & Export Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 px-6 py-4 border-b border-slate-900/[0.06] dark:border-white/[0.08]">
            <div className="flex flex-wrap items-center gap-3 min-w-0">
              <div
                ref={filterTrackRef}
                className="liquid-segment gm-pill-track flex items-center gap-1 p-1 rounded-xl"
                role="tablist"
                aria-label="筛选单词状态"
              >
                <ElasticPillIndicator pillRef={filterPillRef} variant="segment" className="rounded-lg" />
                {FILTER_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    data-pill-key={tab.id}
                    aria-selected={filter === tab.id}
                    onClick={() => setFilter(tab.id)}
                    className={`relative z-10 px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      filter === tab.id
                        ? 'text-slate-950 dark:text-white'
                        : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索单词、释义或例句…"
                  className="liquid-input w-56 sm:w-64 rounded-xl pl-8 pr-3 py-1.5 text-xs text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
                />
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleExportAnki}
                disabled={entries.length === 0}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-slate-600 hover:text-slate-950 hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出 Anki</span>
              </button>
              <button
                type="button"
                onClick={handleExportJson}
                disabled={entries.length === 0}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-slate-600 hover:text-slate-950 hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
              >
                <Download className="w-3.5 h-3.5" />
                <span>备份 JSON</span>
              </button>
              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs text-slate-600 hover:text-slate-950 hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>导入</span>
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportFile}
                className="hidden"
              />
            </div>
          </div>

          {statusNote && (
            <div className="px-6 py-2.5 text-xs text-[#0071e3] dark:text-[#60aeff] bg-sky-500/[0.06] border-b border-slate-900/[0.06] dark:border-white/[0.08]">
              {statusNote}
            </div>
          )}

          {/* Vocab List / Empty State */}
          {entries.length === 0 ? (
            <div className="px-6 py-14 text-center max-w-md mx-auto">
              <div className="mx-auto w-12 h-12 rounded-2xl bg-sky-500/10 dark:bg-sky-400/12 flex items-center justify-center mb-4">
                <CrystalBookmarkIcon filled className="w-6 h-6" />
              </div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                还没有收藏任何生词
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-slate-500 dark:text-slate-400">
                在上方阅读区划选任意英文单词或短语，点击翻译卡片顶栏的冰蓝水晶图标（或按快捷键 S），即可将词汇连同原句语境收入这里。
              </p>
              <div className="mt-5 flex items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={onSeedStarterDemo}
                  className="liquid-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  <span>载入 3 个阅读示例生词（同步点亮上方微高亮）</span>
                </button>
              </div>
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="px-6 py-12 text-center text-xs text-slate-500 dark:text-slate-400">
              当前筛选条件下没有匹配的词条，试试切换分组或清空搜索词。
            </div>
          ) : (
            <div className="divide-y divide-slate-900/[0.06] dark:divide-white/[0.08]">
              {visibleEntries.map((entry) => {
                const isMastered = entry.status === 'mastered';
                const wordKey = `vocab-word-${entry.id}`;
                const ctxKey = `vocab-ctx-${entry.id}`;
                const isLoopActive = audioLoopWordId === entry.id;
                const wordLang = /[\u4e00-\u9fff]/.test(entry.word) ? 'zh-CN' : 'en-US';
                return (
                  <div
                    key={entry.id}
                    className={`px-6 py-4 transition-colors ${
                      isLoopActive
                        ? 'bg-sky-500/[0.07] dark:bg-sky-400/[0.09]'
                        : 'hover:bg-slate-900/[0.02] dark:hover:bg-white/[0.025]'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                          <span
                            className={`text-[16px] font-semibold tracking-[-0.01em] ${
                              isMastered
                                ? 'text-slate-400 dark:text-slate-500 line-through decoration-slate-400/50'
                                : 'text-slate-950 dark:text-white'
                            }`}
                          >
                            {entry.word}
                          </span>
                          <button
                            type="button"
                            onClick={() => void onSpeakText(entry.word, wordLang, wordKey)}
                            title="朗读该词（微软神经语音）"
                            className={`inline-flex items-center gap-1 text-xs font-mono transition-colors cursor-pointer ${
                              speakingKey === wordKey
                                ? 'text-[#0071e3] dark:text-[#60aeff]'
                                : 'text-slate-500 hover:text-[#0071e3] dark:text-slate-400 dark:hover:text-[#60aeff]'
                            }`}
                          >
                            {speakingKey === wordKey ? (
                              <Square className="w-3 h-3 fill-current" />
                            ) : (
                              <Volume2 className="w-3.5 h-3.5" />
                            )}
                            {entry.phoneticUs && <span>美 {entry.phoneticUs}</span>}
                            {entry.phoneticUk && entry.phoneticUk !== entry.phoneticUs && (
                              <span className="ml-1">英 {entry.phoneticUk}</span>
                            )}
                          </button>
                          <span className="text-[14px] font-medium text-slate-800 dark:text-slate-100">
                            {entry.translation}
                          </span>
                        </div>

                        {entry.contextSentence && (
                          <div className="flex items-start gap-2 text-[13px] leading-relaxed text-slate-600 dark:text-slate-300">
                            <p className="flex-1 min-w-0">
                              {renderHighlightedSentence(entry.contextSentence, entry.word, false)}
                            </p>
                            <button
                              type="button"
                              onClick={() => {
                                const ctxLang = /[\u4e00-\u9fff]/.test(entry.contextSentence || '') ? 'zh-CN' : 'en-US';
                                void onSpeakText(entry.contextSentence || '', ctxLang, ctxKey);
                              }}
                              title="朗读原句语境"
                              className={`shrink-0 mt-0.5 w-6 h-6 rounded-md inline-flex items-center justify-center transition-colors cursor-pointer ${
                                speakingKey === ctxKey
                                  ? 'text-[#0071e3] bg-sky-500/12 dark:text-[#60aeff]'
                                  : 'text-slate-400 hover:text-slate-800 dark:hover:text-white'
                              }`}
                            >
                              {speakingKey === ctxKey ? (
                                <Square className="w-2.5 h-2.5 fill-current" />
                              ) : (
                                <Volume2 className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400 dark:text-slate-500 font-mono tabular-nums">
                          <span>{statusLabel(entry.status)}</span>
                          <span aria-hidden="true">·</span>
                          <span>查询 {entry.lookupCount} 次</span>
                          {entry.etymologySummary && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-sans text-slate-500 dark:text-slate-400 truncate max-w-[300px]">
                                {entry.etymologySummary}
                              </span>
                            </>
                          )}
                          {entry.sourceTitle && (
                            <>
                              <span aria-hidden="true">·</span>
                              {entry.sourceUrl ? (
                                <a
                                  href={entry.sourceUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-sans hover:text-[#0071e3] dark:hover:text-[#60aeff] hover:underline truncate max-w-[220px]"
                                >
                                  {entry.sourceTitle}
                                </a>
                              ) : (
                                <span className="font-sans truncate max-w-[220px]">{entry.sourceTitle}</span>
                              )}
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => onSetStatus(entry.id, isMastered ? 'learning' : 'mastered')}
                          title={isMastered ? '恢复为待复习' : '标记为已掌握（同步隐藏阅读微高亮）'}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            isMastered
                              ? 'text-slate-500 hover:text-slate-900 hover:bg-slate-900/[0.05] dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.08]'
                              : 'text-emerald-700 hover:bg-emerald-500/12 dark:text-emerald-400 dark:hover:bg-emerald-400/15'
                          }`}
                        >
                          {isMastered ? <RotateCcw className="w-3.5 h-3.5" /> : <Check className="w-3.5 h-3.5" />}
                          <span>{isMastered ? '重学' : '已掌握'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeleteEntry(entry.id)}
                          title="移出单词本"
                          aria-label={`移出 ${entry.word}`}
                          className="w-7 h-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-rose-600 hover:bg-rose-500/10 dark:hover:text-rose-400 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
              {remainingCount > 0 && (
                <div className="px-6 py-3.5 text-center">
                  <button
                    type="button"
                    onClick={() => setVisibleLimit((n) => n + 60)}
                    className="liquid-btn-glass inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                  >
                    <span>展开更多词条（剩余 {remainingCount} 条）</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Immersive SRS Flashcard Review Modal */}
      {reviewOpen && activeReviewEntry && (
        <div
          onClick={(e) => {
            if (e.target === e.currentTarget) closeReviewModal();
          }}
          className="fixed inset-0 z-[65] flex items-center justify-center p-4 sm:p-6 bg-slate-950/40 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label="间隔重复闪卡复习"
        >
          <div className="crystal-panel relative w-full max-w-[560px] rounded-[28px] overflow-hidden p-6 sm:p-8 shadow-2xl border border-white/60 dark:border-white/12">
            {/* Razor-thin ice-blue progress hairline */}
            <div className="absolute top-0 left-0 right-0 h-[2.5px] bg-slate-900/[0.05] dark:bg-white/[0.07]">
              <div
                className="h-full bg-gradient-to-r from-[#38BDF8] via-[#3B82F6] to-[#6366F1] transition-[width] duration-300 ease-out"
                style={{ width: `${Math.round(((reviewIndex + 1) / Math.max(1, reviewQueue.length)) * 100)}%` }}
              />
            </div>

            <div className="flex items-center justify-between gap-3 mb-6">
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                <CrystalBookmarkIcon filled className="w-4 h-4" />
                <span>
                  语境闪卡 · {reviewIndex + 1} / {reviewQueue.length}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {activeReviewEntry.contextSentence && (
                  <button
                    type="button"
                    onClick={() => setClozeContext((v) => !v)}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-medium text-slate-600 hover:text-slate-950 hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/[0.08] cursor-pointer"
                  >
                    {clozeContext ? '显示例句原词' : '挖空例句原词'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={closeReviewModal}
                  aria-label="关闭复习"
                  className="w-8 h-8 rounded-xl inline-flex items-center justify-center text-slate-500 hover:text-slate-950 hover:bg-slate-900/[0.06] dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.08] cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="text-center py-4">
              <h3 className="font-display text-3xl sm:text-[34px] font-semibold tracking-tight text-slate-950 dark:text-white">
                {activeReviewEntry.word}
              </h3>
              <div className="mt-2.5 flex items-center justify-center gap-3 text-xs font-mono text-slate-500 dark:text-slate-400">
                {activeReviewEntry.phoneticUs && <span>美 {activeReviewEntry.phoneticUs}</span>}
                {activeReviewEntry.phoneticUk && activeReviewEntry.phoneticUk !== activeReviewEntry.phoneticUs && (
                  <span>英 {activeReviewEntry.phoneticUk}</span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const lang = /[\u4e00-\u9fff]/.test(activeReviewEntry.word) ? 'zh-CN' : 'en-US';
                    void onSpeakText(activeReviewEntry.word, lang, `vocab-review-${activeReviewEntry.id}`);
                  }}
                  title="重听发音 (快捷键 R)"
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[#0071e3] dark:text-[#60aeff] hover:bg-sky-500/10 cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>朗读 (R)</span>
                </button>
              </div>

              {activeReviewEntry.contextSentence && (
                <p className="mt-5 text-[14.5px] leading-relaxed text-slate-700 dark:text-slate-200 max-w-md mx-auto">
                  {renderHighlightedSentence(
                    activeReviewEntry.contextSentence,
                    activeReviewEntry.word,
                    clozeContext && !reviewRevealed,
                  )}
                </p>
              )}
            </div>

            {!reviewRevealed ? (
              <div className="mt-6 pt-5 border-t border-slate-900/[0.06] dark:border-white/[0.08] flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => setReviewRevealed(true)}
                  className="liquid-btn-primary px-6 py-2.5 rounded-xl text-xs font-medium cursor-pointer"
                >
                  查看释义（空格）
                </button>
              </div>
            ) : (
              <div className="mt-6 pt-5 border-t border-slate-900/[0.06] dark:border-white/[0.08] space-y-5">
                <div className="text-center space-y-1.5">
                  <p className="text-lg font-semibold text-slate-950 dark:text-white">
                    {activeReviewEntry.translation}
                  </p>
                  {activeReviewEntry.etymologySummary && (
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      词源速记：{activeReviewEntry.etymologySummary}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => handleGradeCurrent('hard')}
                    className="px-3 py-2.5 rounded-xl text-xs font-medium bg-rose-500/[0.09] text-rose-700 hover:bg-rose-500/[0.16] dark:bg-rose-500/15 dark:text-rose-300 transition-colors cursor-pointer"
                  >
                    1 · 陌生（1天后）
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGradeCurrent('good')}
                    className="px-3 py-2.5 rounded-xl text-xs font-medium bg-amber-500/[0.1] text-amber-700 hover:bg-amber-500/[0.18] dark:bg-amber-500/15 dark:text-amber-300 transition-colors cursor-pointer"
                  >
                    2 · 模糊（3天后）
                  </button>
                  <button
                    type="button"
                    onClick={() => handleGradeCurrent('easy')}
                    className="px-3 py-2.5 rounded-xl text-xs font-medium bg-emerald-500/[0.11] text-emerald-700 hover:bg-emerald-500/[0.19] dark:bg-emerald-500/16 dark:text-emerald-300 transition-colors cursor-pointer"
                  >
                    3 · 已掌握
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
});
