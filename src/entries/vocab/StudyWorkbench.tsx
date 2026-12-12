import React, { useEffect, useMemo, useState } from 'react';
import { X, Volume2, RotateCw, CheckCircle2, HelpCircle } from 'lucide-react';
import { createEmptyMemory, previewFsrsRatings } from '../../shared/fsrs/index.ts';
import { reviewWordWithFsrs } from '../../shared/db/index.ts';
import { sendLuminaMessage } from '../../shared/messaging/index.ts';
import type { DictWordRecord, FsrsRating, WordMemoryRecord } from '../../shared/types/index.ts';
import { speakTextInPage } from '../ui/SpeakButton.tsx';

export type StudyMode = 'flashcard' | 'choice' | 'dictation' | 'cloze';

export interface StudyDeckItem {
  word: string;
  dict: DictWordRecord | null;
  memory: WordMemoryRecord;
}

interface StudyWorkbenchProps {
  bookTitle: string;
  deck: StudyDeckItem[];
  distractorPool: Array<{ word: string; translation: string }>;
  onClose: () => void;
  onWordReviewed: (updated: WordMemoryRecord) => void;
}

const MODE_TABS: Array<{ id: StudyMode; label: string }> = [
  { id: 'flashcard', label: '闪卡记忆' },
  { id: 'choice', label: '四选一释义' },
  { id: 'dictation', label: '听音拼写' },
  { id: 'cloze', label: '语境填空' },
];

export const StudyWorkbench: React.FC<StudyWorkbenchProps> = ({
  bookTitle,
  deck,
  distractorPool,
  onClose,
  onWordReviewed,
}) => {
  const [mode, setMode] = useState<StudyMode>('flashcard');
  const [queue, setQueue] = useState<StudyDeckItem[]>(deck);
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [completedCount, setCompletedCount] = useState(0);
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null);
  const [typedAnswer, setTypedAnswer] = useState('');
  const [answerFeedback, setAnswerFeedback] = useState<'idle' | 'correct' | 'wrong'>('idle');
  const [showHint, setShowHint] = useState(false);

  const current = queue[index];

  useEffect(() => {
    setFlipped(false);
    setSelectedChoice(null);
    setTypedAnswer('');
    setAnswerFeedback('idle');
    setShowHint(false);
    if (current && (mode === 'dictation' || mode === 'flashcard')) {
      void speakTextInPage(current.word, 'en-US');
    }
  }, [index, mode, current?.word]);

  const fsrsPreviews = useMemo(() => {
    if (!current) return [];
    return previewFsrsRatings(current.memory || createEmptyMemory(current.word));
  }, [current]);

  const choices = useMemo(() => {
    if (!current) return [];
    const correctMeaning = (current.dict?.translation || current.memory.translation || '暂无释义').split('\n')[0];
    const pool = distractorPool.filter(
      (p) => p.word !== current.word && p.translation && p.translation !== correctMeaning,
    );
    const shuffled = [...pool].sort(() => Math.random() - 0.5).slice(0, 3);
    const opts = [
      { word: current.word, label: correctMeaning, isCorrect: true },
      ...shuffled.map((d) => ({
        word: d.word,
        label: d.translation.split('\n')[0],
        isCorrect: false,
      })),
    ];
    return opts.sort(() => Math.random() - 0.5);
  }, [current, distractorPool]);

  const clozeData = useMemo(() => {
    if (!current) return null;
    const rawSentence =
      current.dict?.examples?.[0]?.en ||
      current.memory.contextSentence ||
      `The researchers carefully examined the ${current.word} before publishing the paper.`;
    const zhHint = current.dict?.examples?.[0]?.zh || current.dict?.translation || current.memory.translation;
    const escaped = current.word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}[a-z]*\\b`, 'i');
    const match = regex.exec(rawSentence);
    const expected = match ? match[0] : current.word;
    const masked = match ? rawSentence.replace(regex, '______') : `${rawSentence} (______)`;
    return { masked, expected, zhHint };
  }, [current]);

  const applyRating = async (rating: FsrsRating) => {
    if (!current) return;
    const updated = await reviewWordWithFsrs(current.word, rating, mode);
    onWordReviewed(updated);
    void sendLuminaMessage({ type: 'LUMINA_SYNC_HIGHLIGHTS' });

    if (rating === 1) {
      // Re-queue forgotten word near the end of current session for immediate reinforcement
      setQueue((prev) => [...prev, { ...current, memory: updated }]);
    } else {
      setCompletedCount((c) => c + 1);
    }
    setIndex((i) => i + 1);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      if (mode !== 'flashcard' || !current) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (flipped && e.key >= '1' && e.key <= '4') {
        e.preventDefault();
        void applyRating(Number(e.key) as FsrsRating);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, flipped, current, onClose]);

  const handleSubmitSpelling = (expectedWord: string) => {
    const clean = typedAnswer.trim().toLowerCase();
    if (!clean) return;
    const isCorrect =
      clean === expectedWord.toLowerCase() || (current && clean === current.word.toLowerCase());
    setAnswerFeedback(isCorrect ? 'correct' : 'wrong');
    if (isCorrect) {
      setTimeout(() => void applyRating(3), 550);
    }
  };

  const progressPct = queue.length > 0 ? Math.min(100, Math.round((index / queue.length) * 100)) : 100;

  return (
    <div className="fixed inset-0 z-50 bg-[#FAF7F2] text-stone-900 flex flex-col">
      {/* Top bar */}
      <header className="px-6 py-4 border-b border-stone-200/90 bg-white/80 backdrop-blur flex items-center justify-between gap-6">
        <div className="flex items-center gap-3 min-w-0">
          <span className="font-editorial text-base font-semibold truncate">{bookTitle}</span>
          <span className="text-xs font-mono-num text-stone-500 whitespace-nowrap">
            {Math.min(index + 1, queue.length)} / {queue.length}
          </span>
        </div>

        <div className="flex items-center gap-1 p-1 bg-stone-100 rounded-lg">
          {MODE_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setMode(t.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                mode === t.id
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="inline-flex items-center gap-1 text-xs font-medium text-stone-600 hover:text-stone-900 px-2.5 py-1.5 rounded-lg hover:bg-stone-200/60 cursor-pointer"
        >
          <X className="w-4 h-4" />
          <span>退出 (Esc)</span>
        </button>
      </header>

      {/* Progress line */}
      <div className="h-1 bg-stone-200">
        <div
          className="h-full bg-amber-600 transition-all duration-200"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Main Stage */}
      <main className="flex-1 flex items-center justify-center p-6 overflow-y-auto">
        {!current ? (
          <div className="max-w-md w-full rounded-2xl border border-stone-200 bg-white p-8 text-center space-y-4">
            <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
            <h2 className="font-editorial text-2xl font-semibold">本轮背词已完成</h2>
            <p className="text-sm text-stone-500">
              已完成 {completedCount} 个词条的 FSRS 记忆调度，下次复习间隔已跨词书自动同步。
            </p>
            <button
              type="button"
              onClick={onClose}
              className="px-5 py-2.5 rounded-lg bg-stone-900 text-white text-sm font-medium hover:bg-stone-800 cursor-pointer"
            >
              返回词书书架
            </button>
          </div>
        ) : (
          <div className="max-w-2xl w-full rounded-2xl border border-stone-200 bg-white p-8 shadow-xs space-y-6">
            {/* Mode 1: Flashcard */}
            {mode === 'flashcard' && (
              <>
                <div className="text-center space-y-3 py-4">
                  <h2 className="font-editorial text-4xl font-semibold tracking-tight text-stone-900">
                    {current.word}
                  </h2>
                  <div className="flex items-center justify-center gap-3 text-sm text-stone-500">
                    {(current.dict?.phoneticUs || current.memory.phoneticUs) && (
                      <span className="font-mono-num">
                        {current.dict?.phoneticUs || current.memory.phoneticUs}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => void speakTextInPage(current.word, 'en-US')}
                      className="inline-flex items-center gap-1 rounded-md border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:border-amber-600 cursor-pointer"
                    >
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>朗读</span>
                    </button>
                  </div>
                </div>

                {!flipped ? (
                  <div className="text-center pt-4">
                    <button
                      type="button"
                      onClick={() => setFlipped(true)}
                      className="inline-flex items-center gap-2 rounded-xl bg-stone-900 text-white px-6 py-3 text-sm font-medium hover:bg-stone-800 cursor-pointer"
                    >
                      <RotateCw className="w-4 h-4" />
                      <span>显示释义与助记 (Space)</span>
                    </button>
                  </div>
                ) : (
                  <div className="space-y-5 pt-4 border-t border-stone-200/80">
                    <div className="space-y-1.5 text-center">
                      <p className="text-lg font-medium text-stone-900 whitespace-pre-line">
                        {current.dict?.translation || current.memory.translation || '暂无中文释义'}
                      </p>
                      {current.dict?.mnemonic && (
                        <p className="text-sm text-stone-600">
                          {current.dict.etymology ? `${current.dict.etymology} · ` : ''}
                          {current.dict.mnemonic}
                        </p>
                      )}
                      {current.dict?.examples?.[0]?.en && (
                        <p className="text-xs text-stone-500 pt-1">
                          {current.dict.examples[0].en}
                        </p>
                      )}
                    </div>

                    {/* 4-Button FSRS Dynamic Interval Preview */}
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                      {fsrsPreviews.map((item) => {
                        const toneMap: Record<FsrsRating, string> = {
                          1: 'border-red-300 text-red-700 hover:bg-red-50',
                          2: 'border-amber-300 text-amber-800 hover:bg-amber-50',
                          3: 'border-sky-300 text-sky-800 hover:bg-sky-50',
                          4: 'border-emerald-300 text-emerald-800 hover:bg-emerald-50',
                        };
                        return (
                          <button
                            key={item.rating}
                            type="button"
                            onClick={() => void applyRating(item.rating)}
                            className={`rounded-xl border px-3 py-3 text-center transition-colors cursor-pointer ${toneMap[item.rating]}`}
                          >
                            <div className="text-sm font-semibold">
                              {item.label} ({item.rating})
                            </div>
                            <div className="text-xs font-mono-num opacity-80 mt-0.5">
                              {item.intervalLabel}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* Mode 2: Multiple Choice */}
            {mode === 'choice' && (
              <div className="space-y-6">
                <div className="text-center space-y-2">
                  <h2 className="font-editorial text-3xl font-semibold">{current.word}</h2>
                  <button
                    type="button"
                    onClick={() => void speakTextInPage(current.word, 'en-US')}
                    className="inline-flex items-center gap-1 text-xs text-stone-500 hover:text-stone-900 cursor-pointer"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    <span>{current.dict?.phoneticUs || '播放发音'}</span>
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-2.5">
                  {choices.map((opt) => {
                    const isPicked = selectedChoice === opt.word;
                    let cls = 'border-stone-200 hover:border-stone-400 bg-white';
                    if (selectedChoice) {
                      if (opt.isCorrect) cls = 'border-emerald-500 bg-emerald-50 text-emerald-900';
                      else if (isPicked) cls = 'border-red-400 bg-red-50 text-red-800';
                    }
                    return (
                      <button
                        key={opt.word}
                        type="button"
                        disabled={Boolean(selectedChoice)}
                        onClick={() => {
                          setSelectedChoice(opt.word);
                          setTimeout(() => void applyRating(opt.isCorrect ? 3 : 1), 650);
                        }}
                        className={`w-full text-left rounded-xl border px-4 py-3 text-sm transition-colors cursor-pointer ${cls}`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Mode 3: Dictation */}
            {mode === 'dictation' && (
              <div className="space-y-5 text-center">
                <p className="text-sm text-stone-500">听神经语音发音并拼写对应英文单词</p>
                <button
                  type="button"
                  onClick={() => void speakTextInPage(current.word, 'en-US')}
                  className="mx-auto inline-flex items-center gap-2 rounded-xl border border-stone-300 px-5 py-3 text-sm font-medium hover:border-amber-600 cursor-pointer"
                >
                  <Volume2 className="w-4 h-4 text-amber-700" />
                  <span>重播发音</span>
                </button>
                <p className="text-base text-stone-800">
                  {(current.dict?.translation || current.memory.translation || '').split('\n')[0]}
                </p>
                <div className="max-w-sm mx-auto space-y-3">
                  <input
                    type="text"
                    value={typedAnswer}
                    onChange={(e) => {
                      setTypedAnswer(e.target.value);
                      setAnswerFeedback('idle');
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && handleSubmitSpelling(current.word)}
                    placeholder="输入英文拼写按 Enter 核对…"
                    autoFocus
                    className="w-full text-center font-mono-num text-lg rounded-xl border border-stone-300 px-4 py-2.5 focus:outline-none focus:border-amber-600"
                  />
                  {showHint && (
                    <p className="text-xs font-mono-num text-stone-500">
                      提示：{current.word.slice(0, 2)}{'•'.repeat(Math.max(1, current.word.length - 2))}
                    </p>
                  )}
                  {answerFeedback === 'correct' && (
                    <p className="text-sm font-medium text-emerald-700">拼写正确：{current.word}</p>
                  )}
                  {answerFeedback === 'wrong' && (
                    <p className="text-sm text-red-600">
                      正确拼写：<span className="font-mono-num font-semibold">{current.word}</span>
                    </p>
                  )}
                  <div className="flex items-center justify-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowHint(true)}
                      className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-3 py-2 text-xs text-stone-600 cursor-pointer"
                    >
                      <HelpCircle className="w-3.5 h-3.5" />
                      <span>首字母提示</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSubmitSpelling(current.word)}
                      className="rounded-lg bg-stone-900 text-white px-4 py-2 text-xs font-medium cursor-pointer"
                    >
                      核对拼写
                    </button>
                    {answerFeedback === 'wrong' && (
                      <button
                        type="button"
                        onClick={() => void applyRating(1)}
                        className="rounded-lg border border-red-300 text-red-700 px-3 py-2 text-xs cursor-pointer"
                      >
                        记入错词回炉
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Mode 4: Context Cloze */}
            {mode === 'cloze' && clozeData && (
              <div className="space-y-5">
                <p className="text-xs text-stone-500">根据例句上下文填入缺失单词</p>
                <p className="font-editorial text-xl leading-relaxed text-stone-900">
                  {clozeData.masked}
                </p>
                {clozeData.zhHint && (
                  <p className="text-sm text-stone-500">{clozeData.zhHint}</p>
                )}
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={typedAnswer}
                    onChange={(e) => {
                      setTypedAnswer(e.target.value);
                      setAnswerFeedback('idle');
                    }}
                    onKeyDown={(e) => e.key === 'Enter' && handleSubmitSpelling(clozeData.expected)}
                    placeholder={`填入以 "${clozeData.expected[0]}" 开头的单词…`}
                    autoFocus
                    className="flex-1 font-mono-num text-base rounded-xl border border-stone-300 px-4 py-2.5 focus:outline-none focus:border-amber-600"
                  />
                  <button
                    type="button"
                    onClick={() => handleSubmitSpelling(clozeData.expected)}
                    className="rounded-xl bg-stone-900 text-white px-5 py-2.5 text-sm font-medium cursor-pointer"
                  >
                    提交
                  </button>
                </div>
                {answerFeedback === 'wrong' && (
                  <div className="flex items-center justify-between text-sm text-red-700">
                    <span>参考答案：{clozeData.expected}</span>
                    <button
                      type="button"
                      onClick={() => void applyRating(1)}
                      className="rounded-lg border border-red-300 px-3 py-1 text-xs cursor-pointer"
                    >
                      继续下一题
                    </button>
                  </div>
                )}
                {answerFeedback === 'correct' && (
                  <p className="text-sm font-medium text-emerald-700">回答正确！</p>
                )}
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
};
