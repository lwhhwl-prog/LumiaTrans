import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Headphones,
  HelpCircle,
  Keyboard,
  ListChecks,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
} from 'lucide-react';
import {
  parseDefinitionLines,
  parseEcdictExchange,
  parseEcdictTags,
  type BookWordEntry,
  type WordbookSummary,
} from '../lib/vocabPrefs';
import type { VocabSrsGrade } from '../types';

export type StudyMode = 'flashcard' | 'quiz' | 'spelling' | 'cloze';
export type StudyScope = 'due' | 'new' | 'learning' | 'random';

interface DistractorItem {
  word: string;
  pos: string;
  translation: string;
}

interface QueueItem extends BookWordEntry {
  isRetry?: boolean;
  uid: string;
}

interface QuizOption {
  id: string;
  word: string;
  label: string;
  isCorrect: boolean;
}

export interface StudyDailyStats {
  date: string;
  dailyGoal: number;
  todayReviewed: number;
  streakDays: number;
  lastActiveDate: string;
}

interface StudySetupPrefs {
  scope: StudyScope;
  batchSize: number;
  mode: StudyMode;
}

export interface VocabStudyWorkbenchProps {
  open: boolean;
  books: WordbookSummary[];
  initialBookId: string;
  initialChapter: string;
  initialChapters: string[];
  onClose: () => void;
  onGradeWord: (word: string, grade: VocabSrsGrade, bookId: string) => Promise<void>;
  onSpeakText: (text: string, lang: string, key?: string) => Promise<void> | void;
  speakingKey: string | null;
  onDailyStatsChange?: (stats: StudyDailyStats) => void;
}

const DAILY_STATS_KEY = 'lumina_vocab_study_daily_v1';
const SETUP_PREFS_KEY = 'lumina_vocab_study_setup_v1';
const BATCH_PRESETS = [10, 20, 30, 50, 100];
const DAILY_GOAL_PRESETS = [10, 20, 30, 50];

function getTodayKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getYesterdayKey(): string {
  const d = new Date(Date.now() - 86400000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function loadStudyDailyStats(): StudyDailyStats {
  const today = getTodayKey();
  try {
    const raw = localStorage.getItem(DAILY_STATS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StudyDailyStats>;
      const dailyGoal = Math.max(5, Math.min(200, Number(parsed.dailyGoal) || 20));
      const sameDay = parsed.date === today;
      const yesterday = getYesterdayKey();
      const streak = sameDay
        ? Number(parsed.streakDays) || (Number(parsed.todayReviewed) > 0 ? 1 : 0)
        : parsed.lastActiveDate === yesterday
          ? Number(parsed.streakDays) || 1
          : 0;
      return {
        date: today,
        dailyGoal,
        todayReviewed: sameDay ? Math.max(0, Number(parsed.todayReviewed) || 0) : 0,
        streakDays: streak,
        lastActiveDate: String(parsed.lastActiveDate || ''),
      };
    }
  } catch {
    // ignore storage errors
  }
  return {
    date: today,
    dailyGoal: 20,
    todayReviewed: 0,
    streakDays: 0,
    lastActiveDate: '',
  };
}

function saveStudyDailyStats(stats: StudyDailyStats): void {
  try {
    localStorage.setItem(DAILY_STATS_KEY, JSON.stringify(stats));
  } catch {
    // ignore
  }
}

function loadSetupPrefs(): StudySetupPrefs {
  try {
    const raw = localStorage.getItem(SETUP_PREFS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<StudySetupPrefs>;
      const scope: StudyScope =
        p.scope === 'new' || p.scope === 'learning' || p.scope === 'random' ? p.scope : 'due';
      const mode: StudyMode =
        p.mode === 'quiz' || p.mode === 'spelling' || p.mode === 'cloze' ? p.mode : 'flashcard';
      const batchSize = Math.max(5, Math.min(200, Number(p.batchSize) || 20));
      return { scope, batchSize, mode };
    }
  } catch {
    // ignore
  }
  return { scope: 'due', batchSize: 20, mode: 'flashcard' };
}

function saveSetupPrefs(prefs: StudySetupPrefs): void {
  try {
    localStorage.setItem(SETUP_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore
  }
}

function compactGloss(translation: string): string {
  const lines = parseDefinitionLines(translation);
  if (lines.length === 0) return translation.trim().slice(0, 48) || '暂无中文释义';
  const firstTwo = lines.slice(0, 2).map((l) => (l.pos ? `${l.pos} ${l.text}` : l.text));
  const joined = firstTwo.join('；');
  return joined.length > 56 ? `${joined.slice(0, 54)}…` : joined;
}

function buildClozeSentence(entry: BookWordEntry): { en: string; zh: string; masked: string } {
  const word = entry.word.trim();
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRegex = new RegExp(`\\b${escaped}[a-z]*\\b`, 'gi');

  const stored = entry.examples.find((ex) => ex.en && ex.en.trim().length > 8);
  if (stored) {
    const en = stored.en.trim();
    const zh = stored.zh?.trim() || '';
    const hasMatch = wordRegex.test(en);
    wordRegex.lastIndex = 0;
    const masked = hasMatch ? en.replace(wordRegex, '________') : `${en} (________)`;
    return { en, zh, masked };
  }

  // Synthesize a clean POS-aware contextual sentence when dictionary entry has no stored example
  const posLower = `${entry.pos || ''} ${entry.translation || ''}`.toLowerCase();
  const cleanGloss = compactGloss(entry.translation).replace(/^[a-zA-Z./]+\s+/, '').split(/[；;，,]/)[0]?.trim() || word;

  if (/\b(v|vt|vi)\b|\bv\./.test(posLower)) {
    const en = `The team decided to ${word} the proposal carefully before the deadline.`;
    return {
      en,
      zh: `团队决定在截止日期前仔细「${cleanGloss}」这项提案。`,
      masked: en.replace(wordRegex, '________'),
    };
  }
  if (/\b(adj|a)\b|\badj\.|\ba\./.test(posLower)) {
    const en = `Her explanation was remarkably ${word} during the discussion.`;
    return {
      en,
      zh: `她在讨论中的解释显得格外「${cleanGloss}」。`,
      masked: en.replace(wordRegex, '________'),
    };
  }
  if (/\badv\b|\badv\./.test(posLower)) {
    const en = `The policy changed ${word} over the past two quarters.`;
    return {
      en,
      zh: `这项政策在过去两个季度里「${cleanGloss}」地发生了变化。`,
      masked: en.replace(wordRegex, '________'),
    };
  }
  const en = `Understanding the concept of ${word} is essential for mastering this topic.`;
  return {
    en,
    zh: `理解「${cleanGloss}」这一概念对于掌握该主题至关重要。`,
    masked: en.replace(wordRegex, '________'),
  };
}

function buildQuizOptions(entry: BookWordEntry, pool: DistractorItem[]): QuizOption[] {
  const correctLabel = compactGloss(entry.translation);
  const targetLower = entry.word.toLowerCase();
  const targetPosPrefix = (entry.pos || '').split(/[^a-zA-Z]/)[0]?.toLowerCase() || '';

  const candidates = pool.filter(
    (d) =>
      d.word.toLowerCase() !== targetLower &&
      d.translation.trim() !== '' &&
      compactGloss(d.translation) !== correctLabel,
  );

  // Prefer same part-of-speech distractors first for professional challenge
  const samePos = targetPosPrefix
    ? candidates.filter((d) => (d.pos || '').toLowerCase().includes(targetPosPrefix))
    : [];
  const otherPos = candidates.filter((d) => !samePos.includes(d));
  const ordered = [...samePos, ...otherPos];

  const picked: QuizOption[] = [
    { id: `opt-correct-${entry.word}`, word: entry.word, label: correctLabel, isCorrect: true },
  ];
  const seenLabels = new Set<string>([correctLabel]);

  for (const item of ordered) {
    if (picked.length >= 4) break;
    const lbl = compactGloss(item.translation);
    if (seenLabels.has(lbl)) continue;
    seenLabels.add(lbl);
    picked.push({ id: `opt-${item.word}`, word: item.word, label: lbl, isCorrect: false });
  }

  // Fallback distractors if book has fewer than 4 words
  const fallbackPool = [
    'n. 结构，框架；体制',
    'v. 阐明，使清楚；澄清',
    'adj. 显著的，非凡的；值得注意的',
    'n. 策略，战略；规划方案',
  ];
  for (let i = 0; picked.length < 4 && i < fallbackPool.length; i++) {
    if (!seenLabels.has(fallbackPool[i])) {
      seenLabels.add(fallbackPool[i]);
      picked.push({ id: `opt-fb-${i}`, word: `fb-${i}`, label: fallbackPool[i], isCorrect: false });
    }
  }

  // Fisher-Yates shuffle
  for (let i = picked.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [picked[i], picked[j]] = [picked[j], picked[i]];
  }
  return picked;
}

const MODE_TABS: Array<{ id: StudyMode; label: string; desc: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'flashcard', label: '看词回忆', desc: '听音闪卡主动回忆', icon: BookOpen },
  { id: 'quiz', label: '四选一速测', desc: '同词性释义快选', icon: ListChecks },
  { id: 'spelling', label: '听音拼写', desc: '逐字母实时默写纠错', icon: Headphones },
  { id: 'cloze', label: '例句填空', desc: '双语语境完形回忆', icon: Keyboard },
];

const SCOPE_OPTIONS: Array<{ id: StudyScope; label: string; desc: string }> = [
  { id: 'due', label: '待背优先', desc: '到期复习与未学新词优先' },
  { id: 'new', label: '仅背新词', desc: '只抽取尚未学过的词' },
  { id: 'learning', label: '复习巩固', desc: '专注强化已学未熟词' },
  { id: 'random', label: '随机抽测', desc: '全范围随机含已掌握词' },
];

export const VocabStudyWorkbench: React.FC<VocabStudyWorkbenchProps> = ({
  open,
  books,
  initialBookId,
  initialChapter,
  initialChapters,
  onClose,
  onGradeWord,
  onSpeakText,
  speakingKey,
  onDailyStatsChange,
}) => {
  const initialPrefs = useMemo(() => loadSetupPrefs(), []);
  const [phase, setPhase] = useState<'setup' | 'studying' | 'summary'>('setup');

  // Setup state (Scope + Word Count + Mode)
  const [selectedBookId, setSelectedBookId] = useState(initialBookId);
  const [selectedChapter, setSelectedChapter] = useState(initialChapter || 'all');
  const [bookChapters, setBookChapters] = useState<string[]>(initialChapters);
  const [scope, setScope] = useState<StudyScope>(initialPrefs.scope);
  const [batchSize, setBatchSize] = useState<number>(initialPrefs.batchSize);
  const [customBatchDraft, setCustomBatchDraft] = useState<string>(String(initialPrefs.batchSize));
  const [mode, setMode] = useState<StudyMode>(initialPrefs.mode);
  const [availableCount, setAvailableCount] = useState<number | null>(null);
  const [loadingCount, setLoadingCount] = useState(false);
  const [startingSession, setStartingSession] = useState(false);
  const [setupError, setSetupError] = useState<string | null>(null);

  // Daily goal & streak state
  const [dailyStats, setDailyStats] = useState<StudyDailyStats>(() => loadStudyDailyStats());

  // Studying session state
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [initialQueueSize, setInitialQueueSize] = useState(0);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [distractorPool, setDistractorPool] = useState<DistractorItem[]>([]);
  const [completedUniqueCount, setCompletedUniqueCount] = useState(0);
  const [firstTryCorrectCount, setFirstTryCorrectCount] = useState(0);
  const [mistakeMap, setMistakeMap] = useState<Record<string, BookWordEntry>>({});
  const [seenWordsSet, setSeenWordsSet] = useState<Set<string>>(new Set());

  // Per-card interaction state
  const [revealed, setRevealed] = useState(false);
  const [selectedQuizId, setSelectedQuizId] = useState<string | null>(null);
  const [spellingInput, setSpellingInput] = useState('');
  const [spellingHintLen, setSpellingHintLen] = useState(0);
  const [spellingResult, setSpellingResult] = useState<'idle' | 'correct' | 'wrong'>('idle');
  const [showClozeZh, setShowClozeZh] = useState(true);
  const [clozeInput, setClozeInput] = useState('');
  const [clozeResult, setClozeResult] = useState<'idle' | 'correct' | 'wrong' | 'revealed'>('idle');
  const [gradingBusy, setGradingBusy] = useState(false);

  const spellingInputRef = useRef<HTMLInputElement | null>(null);
  const clozeInputRef = useRef<HTMLInputElement | null>(null);
  const autoSpokenUidRef = useRef<string>('');

  // Sync initial book & chapter when opened
  useEffect(() => {
    if (!open) return;
    setPhase('setup');
    setSelectedBookId(initialBookId);
    setSelectedChapter(initialChapter || 'all');
    setBookChapters(initialChapters);
    setSetupError(null);
    setDailyStats(loadStudyDailyStats());
  }, [open, initialBookId, initialChapter, initialChapters]);

  // Lock page scroll while full-screen workbench is open
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Fetch live available count & chapters whenever setup scope/book/chapter changes
  useEffect(() => {
    if (!open || phase !== 'setup' || !selectedBookId) return;
    let cancelled = false;
    setLoadingCount(true);
    setSetupError(null);
    const params = new URLSearchParams({
      countOnly: '1',
      scope,
      chapter: selectedChapter,
    });
    fetch(`/api/vocab/books/${encodeURIComponent(selectedBookId)}/review-queue?${params.toString()}`, {
      cache: 'no-store',
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error('无法读取词书范围'))))
      .then((data: { availableCount?: number; chapters?: string[] }) => {
        if (cancelled) return;
        const chs = Array.isArray(data.chapters) ? data.chapters : [];
        setBookChapters(chs);
        if (selectedChapter !== 'all' && chs.length > 0 && !chs.includes(selectedChapter)) {
          setSelectedChapter('all');
        }
        setAvailableCount(typeof data.availableCount === 'number' ? data.availableCount : 0);
      })
      .catch(() => {
        if (!cancelled) setAvailableCount(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingCount(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, phase, selectedBookId, selectedChapter, scope]);

  const activeBook = useMemo(
    () => books.find((b) => b.id === selectedBookId) || books[0],
    [books, selectedBookId],
  );

  const currentCard = queue[currentIdx] || null;

  const quizOptions = useMemo(() => {
    if (!currentCard || mode !== 'quiz') return [];
    return buildQuizOptions(currentCard, distractorPool);
  }, [currentCard, mode, distractorPool]);

  const clozeData = useMemo(() => {
    if (!currentCard || mode !== 'cloze') return null;
    return buildClozeSentence(currentCard);
  }, [currentCard, mode]);

  const resetCardInteraction = useCallback(() => {
    setRevealed(false);
    setSelectedQuizId(null);
    setSpellingInput('');
    setSpellingHintLen(0);
    setSpellingResult('idle');
    setClozeInput('');
    setClozeResult('idle');
  }, []);

  // Auto-speak word & focus input on card/mode arrival
  useEffect(() => {
    if (!open || phase !== 'studying' || !currentCard) return;
    const speakToken = `${currentCard.uid}:${mode}`;
    if (autoSpokenUidRef.current !== speakToken) {
      autoSpokenUidRef.current = speakToken;
      if (mode === 'flashcard' || mode === 'quiz' || mode === 'spelling') {
        void onSpeakText(currentCard.word, 'en-US', `study-auto-${currentCard.word}`);
      }
    }
    if (mode === 'spelling') {
      window.setTimeout(() => spellingInputRef.current?.focus(), 60);
    } else if (mode === 'cloze') {
      window.setTimeout(() => clozeInputRef.current?.focus(), 60);
    }
  }, [open, phase, currentCard, mode, onSpeakText]);

  const recordDailyProgress = useCallback(() => {
    setDailyStats((prev) => {
      const today = getTodayKey();
      const nextReviewed = prev.date === today ? prev.todayReviewed + 1 : 1;
      const nextStreak =
        prev.lastActiveDate === today
          ? Math.max(1, prev.streakDays)
          : prev.lastActiveDate === getYesterdayKey()
            ? prev.streakDays + 1
            : 1;
      const updated: StudyDailyStats = {
        date: today,
        dailyGoal: prev.dailyGoal,
        todayReviewed: nextReviewed,
        streakDays: nextStreak,
        lastActiveDate: today,
      };
      saveStudyDailyStats(updated);
      onDailyStatsChange?.(updated);
      return updated;
    });
  }, [onDailyStatsChange]);

  const updateDailyGoal = useCallback(
    (goal: number) => {
      const clamped = Math.max(5, Math.min(200, goal));
      setDailyStats((prev) => {
        const updated = { ...prev, dailyGoal: clamped };
        saveStudyDailyStats(updated);
        onDailyStatsChange?.(updated);
        return updated;
      });
    },
    [onDailyStatsChange],
  );

  const launchStudySession = useCallback(
    async (overrideScope?: StudyScope) => {
      const activeScope = overrideScope || scope;
      const clampedBatch = Math.max(5, Math.min(200, batchSize || 20));
      setStartingSession(true);
      setSetupError(null);
      saveSetupPrefs({ scope: activeScope, batchSize: clampedBatch, mode });
      try {
        const params = new URLSearchParams({
          limit: String(clampedBatch),
          chapter: selectedChapter,
          scope: activeScope,
        });
        const res = await fetch(
          `/api/vocab/books/${encodeURIComponent(selectedBookId)}/review-queue?${params.toString()}`,
          { cache: 'no-store' },
        );
        if (!res.ok) throw new Error('拉取背词队列失败');
        const data = (await res.json()) as {
          entries?: BookWordEntry[];
          distractors?: DistractorItem[];
        };
        const entries = Array.isArray(data.entries) ? data.entries : [];
        if (entries.length === 0) {
          setSetupError('当前所选词汇范围暂无可背单词，可尝试切换为「待背优先」或「随机抽测」。');
          return;
        }
        const items: QueueItem[] = entries.map((e, i) => ({
          ...e,
          isRetry: false,
          uid: `${e.word}-${i}-init`,
        }));
        const poolFromEntries: DistractorItem[] = entries.map((e) => ({
          word: e.word,
          pos: e.pos,
          translation: e.translation,
        }));
        const extraPool = Array.isArray(data.distractors) ? data.distractors : [];
        setDistractorPool([...extraPool, ...poolFromEntries]);
        setQueue(items);
        setInitialQueueSize(items.length);
        setCurrentIdx(0);
        setCompletedUniqueCount(0);
        setFirstTryCorrectCount(0);
        setMistakeMap({});
        setSeenWordsSet(new Set());
        autoSpokenUidRef.current = '';
        resetCardInteraction();
        setPhase('studying');
      } catch (err) {
        setSetupError(err instanceof Error ? err.message : '启动背词失败，请重试');
      } finally {
        setStartingSession(false);
      }
    },
    [scope, batchSize, mode, selectedChapter, selectedBookId, resetCardInteraction],
  );

  const commitGradeAndAdvance = useCallback(
    async (grade: VocabSrsGrade, reQueueAsMistake: boolean) => {
      if (!currentCard || gradingBusy) return;
      setGradingBusy(true);
      const wordKey = currentCard.word.toLowerCase();
      const isFirstAttempt = !seenWordsSet.has(wordKey);

      try {
        await onGradeWord(currentCard.word, grade, currentCard.bookId || selectedBookId);
      } catch {
        // Keep session flowing smoothly even if network glitches
      }

      if (isFirstAttempt) {
        setSeenWordsSet((prev) => {
          const next = new Set(prev);
          next.add(wordKey);
          return next;
        });
        if (!reQueueAsMistake) {
          setFirstTryCorrectCount((c) => c + 1);
        }
      }

      if (reQueueAsMistake) {
        setMistakeMap((prev) => ({ ...prev, [wordKey]: currentCard }));
      } else {
        setCompletedUniqueCount((c) => c + 1);
        recordDailyProgress();
      }

      setQueue((prevQueue) => {
        const nextQueue = reQueueAsMistake
          ? [
              ...prevQueue,
              {
                ...currentCard,
                isRetry: true,
                uid: `${currentCard.word}-retry-${Date.now()}`,
              },
            ]
          : prevQueue;

        const nextIdx = currentIdx + 1;
        if (nextIdx >= nextQueue.length) {
          setPhase('summary');
        } else {
          setCurrentIdx(nextIdx);
          resetCardInteraction();
        }
        return nextQueue;
      });
      setGradingBusy(false);
    },
    [
      currentCard,
      gradingBusy,
      seenWordsSet,
      onGradeWord,
      selectedBookId,
      recordDailyProgress,
      currentIdx,
      resetCardInteraction,
    ],
  );

  const handleSelectQuizOption = useCallback(
    (opt: QuizOption) => {
      if (!currentCard || selectedQuizId) return;
      setSelectedQuizId(opt.id);
      setRevealed(true);
      if (!opt.isCorrect) {
        setMistakeMap((prev) => ({ ...prev, [currentCard.word.toLowerCase()]: currentCard }));
      }
    },
    [currentCard, selectedQuizId],
  );

  const handleQuizNext = useCallback(() => {
    if (!selectedQuizId) return;
    const chosen = quizOptions.find((o) => o.id === selectedQuizId);
    const isRight = Boolean(chosen?.isCorrect);
    void commitGradeAndAdvance(isRight ? 'good' : 'again', !isRight);
  }, [selectedQuizId, quizOptions, commitGradeAndAdvance]);

  const handleCheckSpelling = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!currentCard) return;
      if (spellingResult !== 'idle') {
        void commitGradeAndAdvance(
          spellingResult === 'correct' ? 'good' : 'again',
          spellingResult !== 'correct',
        );
        return;
      }
      const typed = spellingInput.trim().toLowerCase();
      const target = currentCard.word.trim().toLowerCase();
      if (!typed) return;
      if (typed === target) {
        setSpellingResult('correct');
        setRevealed(true);
        void onSpeakText(currentCard.word, 'en-US', `study-ok-${currentCard.word}`);
      } else {
        setSpellingResult('wrong');
        setRevealed(true);
        setMistakeMap((prev) => ({ ...prev, [target]: currentCard }));
        void onSpeakText(currentCard.word, 'en-US', `study-wrong-${currentCard.word}`);
      }
    },
    [currentCard, spellingResult, spellingInput, commitGradeAndAdvance, onSpeakText],
  );

  const handleGiveUpSpelling = useCallback(() => {
    if (!currentCard || spellingResult !== 'idle') return;
    setSpellingResult('wrong');
    setRevealed(true);
    setMistakeMap((prev) => ({ ...prev, [currentCard.word.toLowerCase()]: currentCard }));
  }, [currentCard, spellingResult]);

  const handleRevealSpellingLetter = useCallback(() => {
    if (!currentCard || spellingResult !== 'idle') return;
    const target = currentCard.word.trim();
    const nextLen = Math.min(target.length, Math.max(spellingHintLen, spellingInput.length) + 1);
    setSpellingHintLen(nextLen);
    setSpellingInput(target.slice(0, nextLen));
    spellingInputRef.current?.focus();
  }, [currentCard, spellingResult, spellingHintLen, spellingInput]);

  const handleCheckCloze = useCallback(
    (e?: React.FormEvent) => {
      e?.preventDefault();
      if (!currentCard) return;
      if (clozeResult === 'correct' || clozeResult === 'wrong') {
        void commitGradeAndAdvance(
          clozeResult === 'correct' ? 'good' : 'again',
          clozeResult !== 'correct',
        );
        return;
      }
      const typed = clozeInput.trim().toLowerCase();
      const target = currentCard.word.trim().toLowerCase();
      if (!typed) {
        setClozeResult('revealed');
        setRevealed(true);
        return;
      }
      if (typed === target || (typed.length >= 3 && target.startsWith(typed) && typed.length === target.length)) {
        setClozeResult('correct');
        setRevealed(true);
        void onSpeakText(currentCard.word, 'en-US', `study-cloze-ok-${currentCard.word}`);
      } else {
        setClozeResult('wrong');
        setRevealed(true);
        setMistakeMap((prev) => ({ ...prev, [target]: currentCard }));
      }
    },
    [currentCard, clozeResult, clozeInput, commitGradeAndAdvance, onSpeakText],
  );

  // Full keyboard workflow inside Study Stage
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (phase !== 'studying' || !currentCard) return;

      const targetTag = (e.target as HTMLElement | null)?.tagName;
      const inInput = targetTag === 'INPUT' || targetTag === 'TEXTAREA' || targetTag === 'SELECT';

      if (inInput) {
        if (mode === 'spelling' && e.key === 'Tab') {
          e.preventDefault();
          handleRevealSpellingLetter();
        }
        return;
      }

      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        void onSpeakText(currentCard.word, 'en-US', `study-key-${currentCard.word}`);
        return;
      }

      if (mode === 'flashcard') {
        if (!revealed && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault();
          setRevealed(true);
        } else if (revealed) {
          if (e.key === '1') {
            e.preventDefault();
            void commitGradeAndAdvance('again', true);
          } else if (e.key === '2') {
            e.preventDefault();
            void commitGradeAndAdvance('hard', false);
          } else if (e.key === '3') {
            e.preventDefault();
            void commitGradeAndAdvance('good', false);
          } else if (e.key === '4') {
            e.preventDefault();
            void commitGradeAndAdvance('easy', false);
          }
        }
      } else if (mode === 'quiz') {
        if (!selectedQuizId && ['1', '2', '3', '4'].includes(e.key)) {
          const opt = quizOptions[Number(e.key) - 1];
          if (opt) {
            e.preventDefault();
            handleSelectQuizOption(opt);
          }
        } else if (selectedQuizId && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault();
          handleQuizNext();
        }
      } else if (mode === 'spelling' && spellingResult !== 'idle' && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        void commitGradeAndAdvance(
          spellingResult === 'correct' ? 'good' : 'again',
          spellingResult !== 'correct',
        );
      } else if (mode === 'cloze') {
        if (clozeResult === 'revealed') {
          if (e.key === '1') {
            e.preventDefault();
            void commitGradeAndAdvance('again', true);
          } else if (e.key === '2') {
            e.preventDefault();
            void commitGradeAndAdvance('hard', false);
          } else if (e.key === '3') {
            e.preventDefault();
            void commitGradeAndAdvance('good', false);
          } else if (e.key === '4') {
            e.preventDefault();
            void commitGradeAndAdvance('easy', false);
          }
        } else if ((clozeResult === 'correct' || clozeResult === 'wrong') && (e.key === ' ' || e.key === 'Enter')) {
          e.preventDefault();
          void commitGradeAndAdvance(
            clozeResult === 'correct' ? 'good' : 'again',
            clozeResult !== 'correct',
          );
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    open,
    phase,
    currentCard,
    mode,
    revealed,
    selectedQuizId,
    quizOptions,
    spellingResult,
    clozeResult,
    onClose,
    onSpeakText,
    commitGradeAndAdvance,
    handleSelectQuizOption,
    handleQuizNext,
    handleRevealSpellingLetter,
  ]);

  if (!open) return null;

  const effectiveBatch =
    availableCount !== null ? Math.min(batchSize, availableCount) : batchSize;
  const progressPct =
    queue.length > 0 ? Math.min(100, Math.round(((currentIdx + (revealed ? 1 : 0)) / queue.length) * 100)) : 0;
  const dailyPct = Math.min(100, Math.round((dailyStats.todayReviewed / Math.max(1, dailyStats.dailyGoal)) * 100));
  const accuracyPct =
    initialQueueSize > 0 ? Math.round((firstTryCorrectCount / initialQueueSize) * 100) : 100;
  const mistakeList = Object.values(mistakeMap);

  const scopeLabel = SCOPE_OPTIONS.find((s) => s.id === scope)?.label || '待背优先';

  const renderRichBreakdown = (entry: BookWordEntry) => {
    const zhLines = parseDefinitionLines(entry.translation);
    const exchanges = parseEcdictExchange(entry.exchange);
    const hasEtym = Boolean(
      entry.etymologySummary || entry.etymologyMnemonic || (entry.cognates && entry.cognates.length > 0),
    );
    const ex = entry.examples[0];

    return (
      <div className="space-y-4 pt-5 border-t border-[#1E342A]/10 text-left">
        {/* Definitions */}
        <div className="space-y-1.5">
          {zhLines.map((line, idx) => (
            <p key={idx} className="text-[16px] leading-relaxed font-medium text-[#1F2421]">
              {line.pos && (
                <span className="font-mono text-[12.5px] font-semibold text-[#1E4D3B] mr-2">
                  {line.pos}
                </span>
              )}
              {line.text}
            </p>
          ))}
          {entry.definition && (
            <p className="text-[13px] text-[#535C56] leading-relaxed pt-0.5">
              {entry.definition.replace(/\n+/g, ' · ')}
            </p>
          )}
        </div>

        {/* Etymology & Cognates */}
        {hasEtym && (
          <div className="rounded-xl bg-[#FBF6EC] border border-[#C2781E]/20 px-4 py-3 space-y-1.5">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[#9A5B10]">
              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>词根词缀与记忆法</span>
            </div>
            {entry.etymologySummary && (
              <p className="text-[13.5px] font-medium text-[#1F2421]">{entry.etymologySummary}</p>
            )}
            {entry.etymologyMnemonic && (
              <p className="text-[13.5px] leading-relaxed text-[#4A4338]">{entry.etymologyMnemonic}</p>
            )}
            {entry.cognates && entry.cognates.length > 0 && (
              <p className="text-[12.5px] text-[#6B5B45] pt-0.5">
                同根词：
                {entry.cognates.map((c) => `${c.word}${c.gloss ? ` (${c.gloss})` : ''}`).join(' · ')}
              </p>
            )}
          </div>
        )}

        {/* Word forms */}
        {exchanges.length > 0 && (
          <p className="text-[12.5px] text-[#535C56]">
            词形变化：
            {exchanges.map((exItem) => `${exItem.label} ${exItem.value}`).join(' · ')}
          </p>
        )}

        {/* Bilingual example */}
        {ex?.en && (
          <div className="rounded-xl bg-[#F5F1E8] px-4 py-3 space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <p className="text-[14px] leading-relaxed text-[#1F2421]">{ex.en}</p>
              <button
                type="button"
                onClick={() => onSpeakText(ex.en, 'en-US', `study-ex-${entry.word}`)}
                className="p-1.5 rounded-lg text-[#535C56] hover:text-[#1E4D3B] hover:bg-white/70 transition-colors shrink-0 cursor-pointer"
                title="朗读英文例句"
                aria-label="朗读英文例句"
              >
                <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
            {ex.zh && (
              <div className="flex items-start justify-between gap-3">
                <p className="text-[13px] text-[#535C56] leading-relaxed">{ex.zh}</p>
                <button
                  type="button"
                  onClick={() => onSpeakText(ex.zh, 'zh-CN', `study-ex-zh-${entry.word}`)}
                  className="p-1.5 rounded-lg text-[#535C56] hover:text-[#1E4D3B] hover:bg-white/70 transition-colors shrink-0 cursor-pointer"
                  title="朗读中文例句"
                  aria-label="朗读中文例句"
                >
                  <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  const renderFourGradeDeck = (entry: BookWordEntry) => {
    const goodDays = entry.reviewCount <= 0 ? 4 : entry.reviewCount === 1 ? 7 : 14;
    return (
      <div className="pt-5">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <button
            type="button"
            disabled={gradingBusy}
            onClick={() => void commitGradeAndAdvance('again', true)}
            className="flex flex-col items-center justify-center py-2.5 px-3 rounded-xl border border-[#B83A32]/25 bg-[#FBECEB] hover:bg-[#F7DDD9] text-[#9E2B24] transition-colors cursor-pointer disabled:opacity-50"
          >
            <span className="text-[14px] font-semibold">1 忘记</span>
            <span className="text-[11.5px] text-[#B83A32]/85 mt-0.5 tabular-nums">本轮重练 · 10分钟后</span>
          </button>
          <button
            type="button"
            disabled={gradingBusy}
            onClick={() => void commitGradeAndAdvance('hard', false)}
            className="flex flex-col items-center justify-center py-2.5 px-3 rounded-xl border border-[#C2781E]/25 bg-[#FBF2E2] hover:bg-[#F6E6CA] text-[#995B10] transition-colors cursor-pointer disabled:opacity-50"
          >
            <span className="text-[14px] font-semibold">2 模糊</span>
            <span className="text-[11.5px] text-[#995B10]/85 mt-0.5 tabular-nums">1 天后复习</span>
          </button>
          <button
            type="button"
            disabled={gradingBusy}
            onClick={() => void commitGradeAndAdvance('good', false)}
            className="flex flex-col items-center justify-center py-2.5 px-3 rounded-xl border border-[#1E4D3B]/25 bg-[#EAF3EE] hover:bg-[#DCECE4] text-[#1E4D3B] transition-colors cursor-pointer disabled:opacity-50"
          >
            <span className="text-[14px] font-semibold">3 认识</span>
            <span className="text-[11.5px] text-[#1E4D3B]/85 mt-0.5 tabular-nums">{goodDays} 天后复习</span>
          </button>
          <button
            type="button"
            disabled={gradingBusy}
            onClick={() => void commitGradeAndAdvance('easy', false)}
            className="flex flex-col items-center justify-center py-2.5 px-3 rounded-xl border border-[#1E4D3B] bg-[#1E4D3B] hover:bg-[#163B2D] text-white transition-colors cursor-pointer disabled:opacity-50"
          >
            <span className="text-[14px] font-semibold">4 太简单</span>
            <span className="text-[11.5px] text-white/80 mt-0.5 tabular-nums">已掌握 · 15天后</span>
          </button>
        </div>
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#F6F2E9] text-[#1F2421] overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="专业背单词工作台"
    >
      {/* Top Distraction-Free Header Bar */}
      <header className="sticky top-0 z-10 bg-[#F6F2E9]/95 backdrop-blur-md border-b border-[#1E342A]/10">
        <div className="mx-auto max-w-[1120px] px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          {/* Left: Return + Book/Scope info */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[13px] font-medium text-[#3D4640] hover:text-[#1F2421] hover:bg-[#EAE3D5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              <span>返回单词本</span>
            </button>
            <span className="hidden sm:inline text-[#1E342A]/20" aria-hidden="true">
              |
            </span>
            <div className="hidden sm:flex items-center gap-1.5 text-[13px] text-[#535C56] truncate">
              <span className="font-medium text-[#1F2421] truncate">{activeBook?.name || '单词本'}</span>
              {phase === 'studying' && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="truncate">
                    {selectedChapter === 'all' ? scopeLabel : selectedChapter}
                  </span>
                </>
              )}
            </div>
          </div>

          {/* Center: 4-mode switcher while studying */}
          {phase === 'studying' && (
            <nav
              className="hidden md:flex items-center gap-1 p-1 rounded-xl bg-[#EAE3D5]/90"
              aria-label="切换背词模式"
            >
              {MODE_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setMode(tab.id);
                      resetCardInteraction();
                      saveSetupPrefs({ scope, batchSize, mode: tab.id });
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      active
                        ? 'bg-white text-[#1E4D3B] shadow-xs'
                        : 'text-[#535C56] hover:text-[#1F2421]'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          )}

          {/* Right: Daily Goal + Session Counter / Reconfigure */}
          <div className="flex items-center gap-3 shrink-0 text-[12.5px] text-[#535C56] tabular-nums">
            {phase === 'studying' && (
              <button
                type="button"
                onClick={() => setPhase('setup')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-[#3D4640] hover:text-[#1E4D3B] hover:bg-[#EAE3D5] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="调整词汇范围与数量"
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">调整范围</span>
              </button>
            )}
            <span className="whitespace-nowrap">
              今日 <strong className="font-mono text-[#1E4D3B]">{dailyStats.todayReviewed}</strong> /{' '}
              {dailyStats.dailyGoal}
            </span>
            {phase === 'studying' && queue.length > 0 && (
              <span className="font-mono font-semibold text-[#1F2421] whitespace-nowrap">
                {Math.min(currentIdx + 1, queue.length)} / {queue.length}
              </span>
            )}
          </div>
        </div>

        {/* Mobile Mode Switcher */}
        {phase === 'studying' && (
          <div className="md:hidden px-4 pb-2.5 flex items-center gap-1 overflow-x-auto">
            {MODE_TABS.map((tab) => {
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setMode(tab.id);
                    resetCardInteraction();
                    saveSetupPrefs({ scope, batchSize, mode: tab.id });
                  }}
                  className={`px-3 py-1 rounded-lg text-[12px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'bg-[#1E4D3B] text-white' : 'bg-[#EAE3D5] text-[#535C56]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        )}

        {/* Thin session progress rail */}
        {phase === 'studying' && (
          <div className="h-[3px] w-full bg-[#E5DEC9]">
            <div
              className="h-full bg-[#1E4D3B] transition-all duration-200"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}
      </header>

      {/* Main Content Stage */}
      <main className="flex-1 flex items-center justify-center px-4 sm:px-6 py-7 sm:py-10">
        {/* ==================== PHASE 1: SETUP (SCOPE + WORD COUNT) ==================== */}
        {phase === 'setup' && (
          <div className="w-full max-w-[680px] rounded-2xl bg-white border border-[#1E342A]/10 shadow-[0_18px_46px_-24px_rgba(24,38,30,0.16)] p-6 sm:p-8 space-y-6">
            {/* Title + Daily goal bar */}
            <div className="flex flex-wrap items-start justify-between gap-4 pb-5 border-b border-[#1E342A]/10">
              <div className="space-y-1">
                <h2 className="font-display text-[24px] font-semibold tracking-[-0.02em] text-[#1F2421]">
                  配置本轮背单词
                </h2>
                <p className="text-[13.5px] text-[#535C56]">
                  自由选择词汇范围、本轮词量与训练模式，中途可随时切换 4 种专业模式。
                </p>
              </div>
              <div className="text-right space-y-1 shrink-0">
                <div className="text-[12.5px] text-[#535C56] tabular-nums">
                  今日目标 <strong className="font-mono text-[#1E4D3B]">{dailyStats.todayReviewed}</strong> /{' '}
                  {dailyStats.dailyGoal} 词
                  {dailyStats.streakDays > 0 && ` · 连续 ${dailyStats.streakDays} 天`}
                </div>
                <div className="flex items-center justify-end gap-1.5">
                  <span className="text-[11px] text-[#7B847E]">日目标</span>
                  {DAILY_GOAL_PRESETS.map((g) => (
                    <button
                      key={g}
                      type="button"
                      onClick={() => updateDailyGoal(g)}
                      className={`px-2 py-0.5 rounded text-[11.5px] font-mono tabular-nums transition-colors cursor-pointer ${
                        dailyStats.dailyGoal === g
                          ? 'bg-[#1E4D3B] text-white'
                          : 'bg-[#F3EFE5] text-[#535C56] hover:bg-[#E7E0D1]'
                      }`}
                    >
                      {g}
                    </button>
                  ))}
                </div>
                <div className="w-40 ml-auto h-1.5 rounded-full bg-[#ECE6D8] overflow-hidden">
                  <div
                    className="h-full bg-[#1E4D3B] transition-all duration-200"
                    style={{ width: `${dailyPct}%` }}
                  />
                </div>
              </div>
            </div>

            {/* 1. Vocabulary Scope: Book + Chapter + Status Filter */}
            <div className="space-y-3.5">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#1F2421]">1. 选择词汇范围</h3>
                <span className="text-[12.5px] text-[#1E4D3B] font-medium tabular-nums">
                  {loadingCount
                    ? '正在统计范围内词数…'
                    : availableCount !== null
                      ? `当前范围共 ${availableCount.toLocaleString()} 词可背`
                      : ''}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#535C56]">目标词书</span>
                  <select
                    value={selectedBookId}
                    onChange={(e) => {
                      setSelectedBookId(e.target.value);
                      setSelectedChapter('all');
                    }}
                    className="w-full h-10 px-3 rounded-xl text-[13.5px] bg-[#FAF8F3] border border-[#1E342A]/14 text-[#1F2421] focus:outline-none focus:border-[#1E4D3B] cursor-pointer"
                  >
                    {books.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}（{b.totalCount.toLocaleString()} 词）
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-[12px] font-medium text-[#535C56]">章节 / 专题范围</span>
                  <select
                    value={selectedChapter}
                    onChange={(e) => setSelectedChapter(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl text-[13.5px] bg-[#FAF8F3] border border-[#1E342A]/14 text-[#1F2421] focus:outline-none focus:border-[#1E4D3B] cursor-pointer"
                  >
                    <option value="all">
                      全书全部章节{bookChapters.length > 0 ? `（共 ${bookChapters.length} 章）` : ''}
                    </option>
                    {bookChapters.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {SCOPE_OPTIONS.map((opt) => {
                  const active = scope === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setScope(opt.id)}
                      className={`text-left px-3 py-2.5 rounded-xl border transition-colors cursor-pointer ${
                        active
                          ? 'border-[#1E4D3B] bg-[#EAF3EE] text-[#1E4D3B]'
                          : 'border-[#1E342A]/12 bg-[#FAF8F3] text-[#3D4640] hover:border-[#1E4D3B]/40'
                      }`}
                    >
                      <div className="text-[13px] font-semibold">{opt.label}</div>
                      <div className="text-[11px] text-[#535C56] mt-0.5 leading-snug">{opt.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Batch Word Count */}
            <div className="space-y-3">
              <div className="flex items-baseline justify-between gap-2">
                <h3 className="text-[14px] font-semibold text-[#1F2421]">2. 本轮单词数量</h3>
                <span className="text-[12px] text-[#7B847E]">支持快捷档位或自定义 5–200 词</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {BATCH_PRESETS.map((n) => {
                  const active = batchSize === n;
                  return (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setBatchSize(n);
                        setCustomBatchDraft(String(n));
                      }}
                      className={`h-9 px-4 rounded-xl text-[13.5px] font-mono font-medium tabular-nums border transition-colors cursor-pointer ${
                        active
                          ? 'border-[#1E4D3B] bg-[#1E4D3B] text-white'
                          : 'border-[#1E342A]/14 bg-[#FAF8F3] text-[#1F2421] hover:border-[#1E4D3B]/45'
                      }`}
                    >
                      {n} 词
                    </button>
                  );
                })}
                <div className="inline-flex items-center gap-1.5 ml-auto">
                  <span className="text-[12.5px] text-[#535C56]">自定义</span>
                  <input
                    type="number"
                    min={5}
                    max={200}
                    value={customBatchDraft}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomBatchDraft(val);
                      const num = Number.parseInt(val, 10);
                      if (!Number.isNaN(num)) {
                        setBatchSize(Math.max(5, Math.min(200, num)));
                      }
                    }}
                    onBlur={() => setCustomBatchDraft(String(batchSize))}
                    className="w-20 h-9 px-2.5 rounded-xl text-center font-mono text-[13.5px] tabular-nums bg-[#FAF8F3] border border-[#1E342A]/16 text-[#1F2421] focus:outline-none focus:border-[#1E4D3B]"
                    aria-label="自定义本轮单词数量"
                  />
                  <span className="text-[12.5px] text-[#535C56]">词</span>
                </div>
              </div>
            </div>

            {/* 3. Initial Mode Selection */}
            <div className="space-y-3">
              <h3 className="text-[14px] font-semibold text-[#1F2421]">3. 选择初始背词模式</h3>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {MODE_TABS.map((tab) => {
                  const Icon = tab.icon;
                  const active = mode === tab.id;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setMode(tab.id)}
                      className={`text-left px-3 py-2.5 rounded-xl border transition-colors cursor-pointer ${
                        active
                          ? 'border-[#1E4D3B] bg-[#EAF3EE] text-[#1E4D3B]'
                          : 'border-[#1E342A]/12 bg-[#FAF8F3] text-[#3D4640] hover:border-[#1E4D3B]/40'
                      }`}
                    >
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold">
                        <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>{tab.label}</span>
                      </div>
                      <div className="text-[11px] text-[#535C56] mt-0.5">{tab.desc}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Error or zero-word helper */}
            {(setupError || availableCount === 0) && (
              <div className="rounded-xl bg-[#FBF2E2] border border-[#C2781E]/25 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-[13px] text-[#8E530D]">
                <span>
                  {setupError ||
                    `当前「${scopeLabel}」范围内暂无单词，可切换为「随机抽测」复习全范围词汇。`}
                </span>
                {scope !== 'random' && (
                  <button
                    type="button"
                    onClick={() => {
                      setScope('random');
                      setSetupError(null);
                    }}
                    className="px-3 py-1 rounded-lg bg-white border border-[#C2781E]/30 text-[#8E530D] font-medium hover:bg-[#FAF6EC] cursor-pointer whitespace-nowrap"
                  >
                    切换为随机抽测
                  </button>
                )}
              </div>
            )}

            {/* Start CTA */}
            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={onClose}
                className="h-11 px-5 rounded-xl border border-[#1E342A]/14 bg-[#FAF8F3] hover:bg-[#EFE9DC] text-[13.5px] font-medium text-[#3D4640] transition-colors cursor-pointer"
              >
                取消返回
              </button>
              <button
                type="button"
                disabled={startingSession || availableCount === 0}
                onClick={() => void launchStudySession()}
                className="h-11 px-7 rounded-xl bg-[#1E4D3B] hover:bg-[#163B2D] disabled:opacity-45 text-white text-[14.5px] font-semibold shadow-sm transition-colors cursor-pointer"
              >
                {startingSession
                  ? '正在准备词队…'
                  : `开始本轮背词（${Math.max(1, effectiveBatch)} 词）`}
              </button>
            </div>
          </div>
        )}

        {/* ==================== PHASE 2: STUDYING STAGE ==================== */}
        {phase === 'studying' && currentCard && (
          <div className="w-full max-w-[740px] space-y-4">
            <div className="rounded-2xl bg-white border border-[#1E342A]/10 shadow-[0_18px_46px_-24px_rgba(24,38,30,0.16)] px-6 sm:px-9 py-7 sm:py-8">
              {/* Quiet unboxed metadata line */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-5 text-[12.5px] text-[#7B847E]">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  {currentCard.chapter && <span className="text-[#535C56]">{currentCard.chapter}</span>}
                  {parseEcdictTags(currentCard.tag)
                    .slice(0, 3)
                    .map((t) => (
                      <React.Fragment key={t.code}>
                        <span aria-hidden="true">·</span>
                        <span>{t.label}</span>
                      </React.Fragment>
                    ))}
                  {currentCard.isRetry && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-[#C2781E]">错词回炉巩固</span>
                    </>
                  )}
                </div>
                <span className="font-mono text-[12px] tabular-nums">
                  {currentCard.status === 'mastered'
                    ? '已掌握'
                    : currentCard.status === 'learning'
                      ? `复习第 ${currentCard.reviewCount + 1} 次`
                      : '新词'}
                </span>
              </div>

              {/* ---------- MODE 1: FLASHCARD RECALL ---------- */}
              {mode === 'flashcard' && (
                <div>
                  <div className="text-center space-y-3 py-2">
                    <h2 className="font-display text-[36px] sm:text-[44px] font-semibold tracking-[-0.03em] text-[#1F2421] leading-tight">
                      {currentCard.word}
                    </h2>
                    <div className="flex flex-wrap items-center justify-center gap-3 text-[13.5px] font-mono text-[#535C56]">
                      {currentCard.pos && <span className="text-[#1E4D3B] font-semibold">{currentCard.pos}</span>}
                      <button
                        type="button"
                        onClick={() => onSpeakText(currentCard.word, 'en-US', `study-us-${currentCard.word}`)}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                          speakingKey === `study-us-${currentCard.word}`
                            ? 'bg-[#EAF3EE] text-[#1E4D3B]'
                            : 'bg-[#F6F2E9] hover:bg-[#EAE3D5] text-[#3D4640]'
                        }`}
                      >
                        <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>美 {currentCard.phoneticUs || currentCard.phonetic || '朗读'}</span>
                      </button>
                      {currentCard.phoneticUk && currentCard.phoneticUk !== currentCard.phoneticUs && (
                        <button
                          type="button"
                          onClick={() => onSpeakText(currentCard.word, 'en-GB', `study-uk-${currentCard.word}`)}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg transition-colors cursor-pointer ${
                            speakingKey === `study-uk-${currentCard.word}`
                              ? 'bg-[#EAF3EE] text-[#1E4D3B]'
                              : 'bg-[#F6F2E9] hover:bg-[#EAE3D5] text-[#3D4640]'
                          }`}
                        >
                          <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>英 {currentCard.phoneticUk}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {!revealed ? (
                    <div className="mt-6 space-y-6">
                      {currentCard.examples[0]?.en && (
                        <div className="rounded-xl bg-[#F6F2E9] px-4 py-3.5 text-center text-[14.5px] leading-relaxed text-[#3D4640]">
                          {buildClozeSentence(currentCard).masked}
                        </div>
                      )}
                      <div className="flex flex-col items-center gap-2 pt-2">
                        <button
                          type="button"
                          onClick={() => setRevealed(true)}
                          className="h-11 px-8 rounded-xl bg-[#1E4D3B] hover:bg-[#163B2D] text-white text-[14.5px] font-semibold transition-colors cursor-pointer"
                        >
                          显示释义与词根记忆
                        </button>
                        <span className="text-[12px] text-[#7B847E]">
                          按 Space / Enter 翻面 · 按 R 重听发音
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-5">
                      {renderRichBreakdown(currentCard)}
                      {renderFourGradeDeck(currentCard)}
                    </div>
                  )}
                </div>
              )}

              {/* ---------- MODE 2: 4-CHOICE QUICK QUIZ ---------- */}
              {mode === 'quiz' && (
                <div className="space-y-6">
                  <div className="text-center space-y-2.5">
                    <h2 className="font-display text-[36px] sm:text-[42px] font-semibold tracking-[-0.03em] text-[#1F2421]">
                      {currentCard.word}
                    </h2>
                    <div className="flex items-center justify-center gap-2.5 font-mono text-[13px] text-[#535C56]">
                      {currentCard.pos && <span className="text-[#1E4D3B] font-semibold">{currentCard.pos}</span>}
                      <button
                        type="button"
                        onClick={() => onSpeakText(currentCard.word, 'en-US', `study-quiz-${currentCard.word}`)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#F6F2E9] hover:bg-[#EAE3D5] text-[#3D4640] cursor-pointer"
                      >
                        <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{currentCard.phoneticUs || currentCard.phonetic || '播放发音'}</span>
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5">
                    {quizOptions.map((opt, idx) => {
                      const answered = Boolean(selectedQuizId);
                      const isPicked = selectedQuizId === opt.id;
                      let btnStyle =
                        'border-[#1E342A]/14 bg-[#FAF8F3] hover:border-[#1E4D3B]/60 hover:bg-white text-[#1F2421]';
                      if (answered) {
                        if (opt.isCorrect) {
                          btnStyle = 'border-[#1E4D3B] bg-[#EAF3EE] text-[#163B2D] font-medium';
                        } else if (isPicked && !opt.isCorrect) {
                          btnStyle = 'border-[#B83A32] bg-[#FBECEB] text-[#9E2B24]';
                        } else {
                          btnStyle = 'border-[#1E342A]/8 bg-[#FAF8F3]/60 text-[#7B847E]';
                        }
                      }
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={answered}
                          onClick={() => handleSelectQuizOption(opt)}
                          className={`w-full text-left px-4 py-3.5 rounded-xl border transition-colors flex items-center justify-between gap-3 ${btnStyle} ${
                            answered ? 'cursor-default' : 'cursor-pointer'
                          }`}
                        >
                          <div className="flex items-center gap-3 min-w-0">
                            <span className="w-6 h-6 rounded-md bg-white/80 border border-current/15 flex items-center justify-center font-mono text-[12px] shrink-0">
                              {idx + 1}
                            </span>
                            <span className="text-[15px] leading-snug">{opt.label}</span>
                          </div>
                          {answered && opt.isCorrect && (
                            <Check className="w-4 h-4 text-[#1E4D3B] shrink-0" aria-hidden="true" />
                          )}
                          {answered && isPicked && !opt.isCorrect && (
                            <X className="w-4 h-4 text-[#B83A32] shrink-0" aria-hidden="true" />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {selectedQuizId && (
                    <div className="space-y-4">
                      {!quizOptions.find((o) => o.id === selectedQuizId)?.isCorrect && (
                        <div className="text-[13px] font-medium text-[#B83A32] bg-[#FBECEB] rounded-xl px-4 py-2.5">
                          已答错，该词已自动加入本轮「错词回炉」队列稍后重练。
                        </div>
                      )}
                      {renderRichBreakdown(currentCard)}
                      <div className="flex justify-end pt-2">
                        <button
                          type="button"
                          onClick={handleQuizNext}
                          className="h-11 px-7 rounded-xl bg-[#1E4D3B] hover:bg-[#163B2D] text-white text-[14px] font-semibold cursor-pointer"
                        >
                          下一词（Space / Enter）
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ---------- MODE 3: AUDIO SPELLING DICTATION ---------- */}
              {mode === 'spelling' && (
                <div className="space-y-6">
                  <div className="flex flex-col items-center text-center space-y-3">
                    <button
                      type="button"
                      onClick={() => onSpeakText(currentCard.word, 'en-US', `study-spell-${currentCard.word}`)}
                      className="w-16 h-16 rounded-full bg-[#1E4D3B] hover:bg-[#163B2D] text-white flex items-center justify-center shadow-sm transition-transform active:scale-95 cursor-pointer"
                      aria-label="播放单词发音"
                      title="重听发音 (R)"
                    >
                      <Volume2 className="w-7 h-7" aria-hidden="true" />
                    </button>
                    <div className="text-[12.5px] font-mono text-[#535C56]">
                      {currentCard.phoneticUs || currentCard.phonetic || '点击上方按钮重听发音'} · 按 R 重播
                    </div>
                    <div className="space-y-1 max-w-[540px]">
                      {parseDefinitionLines(currentCard.translation)
                        .slice(0, 2)
                        .map((line, i) => (
                          <p key={i} className="text-[16px] font-medium text-[#1F2421]">
                            {line.pos && (
                              <span className="font-mono text-[12.5px] text-[#1E4D3B] mr-1.5">
                                {line.pos}
                              </span>
                            )}
                            {line.text}
                          </p>
                        ))}
                    </div>
                  </div>

                  {/* Per-letter visual slots */}
                  <div className="flex flex-wrap items-center justify-center gap-1.5 py-1" aria-hidden="true">
                    {currentCard.word.split('').map((ch, idx) => {
                      const typedCh = spellingInput[idx] || '';
                      const isSpaceOrDash = ch === ' ' || ch === '-';
                      const matches = typedCh.toLowerCase() === ch.toLowerCase();
                      const slotClass = isSpaceOrDash
                        ? 'w-3 border-transparent text-[#7B847E]'
                        : spellingResult === 'correct'
                          ? 'w-7 border-[#1E4D3B] bg-[#EAF3EE] text-[#1E4D3B]'
                          : spellingResult === 'wrong'
                            ? matches
                              ? 'w-7 border-[#1E4D3B]/40 bg-[#EAF3EE]/60 text-[#1E4D3B]'
                              : 'w-7 border-[#B83A32] bg-[#FBECEB] text-[#B83A32]'
                            : typedCh
                              ? matches
                                ? 'w-7 border-[#1E4D3B]/60 bg-[#F6F2E9] text-[#1F2421]'
                                : 'w-7 border-[#C2781E] bg-[#FBF2E2] text-[#995B10]'
                              : 'w-7 border-[#1E342A]/20 bg-[#FAF8F3] text-transparent';
                      return (
                        <span
                          key={idx}
                          className={`h-9 rounded-lg border-b-2 flex items-center justify-center font-mono text-[16px] font-semibold ${slotClass}`}
                        >
                          {isSpaceOrDash ? ch : spellingResult === 'wrong' ? ch : typedCh || '_'}
                        </span>
                      );
                    })}
                  </div>

                  <form onSubmit={handleCheckSpelling} className="space-y-3">
                    <input
                      ref={spellingInputRef}
                      type="text"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      disabled={spellingResult !== 'idle'}
                      value={spellingInput}
                      onChange={(e) => setSpellingInput(e.target.value)}
                      placeholder={`输入 ${currentCard.word.length} 个字母的英文单词…`}
                      className="w-full h-12 px-4 rounded-xl text-center font-mono text-[18px] tracking-wide bg-[#FAF8F3] border border-[#1E342A]/18 text-[#1F2421] focus:outline-none focus:border-[#1E4D3B] disabled:opacity-70"
                    />

                    {spellingResult === 'idle' ? (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleRevealSpellingLetter}
                            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-xl bg-[#F3EFE5] hover:bg-[#E7E0D1] text-[13px] font-medium text-[#3D4640] cursor-pointer"
                          >
                            <HelpCircle className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>提示字母 (Tab)</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleGiveUpSpelling}
                            className="h-9 px-3.5 rounded-xl bg-[#FAF8F3] border border-[#1E342A]/14 hover:bg-[#F3EFE5] text-[13px] text-[#535C56] cursor-pointer"
                          >
                            不会，看答案
                          </button>
                        </div>
                        <button
                          type="submit"
                          className="h-10 px-6 rounded-xl bg-[#1E4D3B] hover:bg-[#163B2D] text-white text-[14px] font-semibold cursor-pointer"
                        >
                          核对拼写 (Enter)
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-4">
                        <div
                          className={`rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-[14px] font-medium ${
                            spellingResult === 'correct'
                              ? 'bg-[#EAF3EE] text-[#1E4D3B]'
                              : 'bg-[#FBECEB] text-[#9E2B24]'
                          }`}
                        >
                          <span>
                            {spellingResult === 'correct'
                              ? `拼写完全正确：${currentCard.word}`
                              : `正确拼写为「${currentCard.word}」——已加入本轮错词回炉`}
                          </span>
                          <button
                            type="submit"
                            className="h-9 px-5 rounded-lg bg-[#1E4D3B] hover:bg-[#163B2D] text-white text-[13px] font-semibold cursor-pointer"
                          >
                            下一词 (Enter)
                          </button>
                        </div>
                        {renderRichBreakdown(currentCard)}
                      </div>
                    )}
                  </form>
                </div>
              )}

              {/* ---------- MODE 4: CLOZE CONTEXT RECALL ---------- */}
              {mode === 'cloze' && clozeData && (
                <div className="space-y-5">
                  <div className="rounded-xl bg-[#F6F2E9] px-5 py-5 space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <p className="text-[18px] sm:text-[20px] leading-relaxed font-medium text-[#1F2421]">
                        {clozeResult === 'idle' ? clozeData.masked : clozeData.en}
                      </p>
                      {clozeResult !== 'idle' && clozeData.en && (
                        <button
                          type="button"
                          onClick={() => onSpeakText(clozeData.en, 'en-US', `study-cloze-ex-${currentCard.word}`)}
                          className="p-1.5 rounded-lg text-[#535C56] hover:text-[#1E4D3B] hover:bg-white/70 transition-colors shrink-0 cursor-pointer mt-0.5"
                          title="朗读完整英文例句"
                          aria-label="朗读完整英文例句"
                        >
                          <Volume2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      )}
                    </div>
                    {showClozeZh && clozeData.zh && (
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-[14px] text-[#535C56] leading-relaxed">{clozeData.zh}</p>
                        <button
                          type="button"
                          onClick={() => onSpeakText(clozeData.zh, 'zh-CN', `study-cloze-zh-${currentCard.word}`)}
                          className="p-1.5 rounded-lg text-[#535C56] hover:text-[#1E4D3B] hover:bg-white/70 transition-colors shrink-0 cursor-pointer"
                          title="朗读中文例句"
                          aria-label="朗读中文例句"
                        >
                          <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12.5px] text-[#7B847E]">
                      <span>
                        提示：首字母 <strong className="font-mono text-[#1E4D3B]">{currentCard.word[0]}</strong> · 共{' '}
                        <strong className="font-mono text-[#1F2421]">{currentCard.word.length}</strong> 字母
                        {currentCard.pos ? ` · ${currentCard.pos}` : ''}
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowClozeZh((v) => !v)}
                          className="inline-flex items-center gap-1 text-[#535C56] hover:text-[#1E4D3B] cursor-pointer"
                        >
                          {showClozeZh ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                          <span>{showClozeZh ? '隐藏译文' : '显示译文'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onSpeakText(currentCard.word, 'en-US', `study-cloze-${currentCard.word}`)}
                          className="inline-flex items-center gap-1 text-[#535C56] hover:text-[#1E4D3B] cursor-pointer"
                        >
                          <Volume2 className="w-3.5 h-3.5" />
                          <span>听词发音</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <form onSubmit={handleCheckCloze} className="space-y-3">
                    {clozeResult === 'idle' ? (
                      <>
                        <input
                          ref={clozeInputRef}
                          type="text"
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          value={clozeInput}
                          onChange={(e) => setClozeInput(e.target.value)}
                          placeholder="输入空缺处的英文单词，或留空直接核对…"
                          className="w-full h-12 px-4 rounded-xl text-center font-mono text-[17px] bg-[#FAF8F3] border border-[#1E342A]/18 text-[#1F2421] focus:outline-none focus:border-[#1E4D3B]"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setClozeResult('revealed');
                              setRevealed(true);
                              void onSpeakText(currentCard.word, 'en-US', `study-cloze-rev-${currentCard.word}`);
                            }}
                            className="h-10 px-4 rounded-xl bg-[#F3EFE5] hover:bg-[#E7E0D1] text-[13.5px] font-medium text-[#3D4640] cursor-pointer"
                          >
                            直接看答案自评
                          </button>
                          <button
                            type="submit"
                            className="h-10 px-6 rounded-xl bg-[#1E4D3B] hover:bg-[#163B2D] text-white text-[14px] font-semibold cursor-pointer"
                          >
                            核对填空 (Enter)
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="space-y-4">
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3 bg-[#F6F2E9]">
                          <div className="flex items-baseline gap-2.5">
                            <span className="font-display text-[24px] font-semibold text-[#1F2421]">
                              {currentCard.word}
                            </span>
                            <span className="font-mono text-[12.5px] text-[#535C56]">
                              {currentCard.phoneticUs || currentCard.phonetic}
                            </span>
                          </div>
                          {clozeResult === 'correct' && (
                            <span className="text-[13px] font-semibold text-[#1E4D3B]">语境填空正确</span>
                          )}
                          {clozeResult === 'wrong' && (
                            <span className="text-[13px] font-semibold text-[#B83A32]">
                              已加入本轮错词回炉
                            </span>
                          )}
                        </div>
                        {renderRichBreakdown(currentCard)}
                        {clozeResult === 'revealed' ? (
                          renderFourGradeDeck(currentCard)
                        ) : (
                          <div className="flex justify-end pt-2">
                            <button
                              type="submit"
                              className="h-11 px-7 rounded-xl bg-[#1E4D3B] hover:bg-[#163B2D] text-white text-[14px] font-semibold cursor-pointer"
                            >
                              下一词 (Enter)
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </form>
                </div>
              )}
            </div>

            {/* Subtle footer keyboard hints */}
            <div className="text-center text-[12px] text-[#7B847E] tabular-nums">
              快捷键：Space / Enter 翻面或下一题 · 1–4 评分或快选 · R 重听发音 · Esc 退出
            </div>
          </div>
        )}

        {/* ==================== PHASE 3: SESSION SUMMARY ==================== */}
        {phase === 'summary' && (
          <div className="w-full max-w-[660px] rounded-2xl bg-white border border-[#1E342A]/10 shadow-[0_18px_46px_-24px_rgba(24,38,30,0.16)] p-6 sm:p-8 space-y-6">
            <div className="text-center space-y-2 pb-4 border-b border-[#1E342A]/10">
              <div className="w-12 h-12 mx-auto rounded-full bg-[#EAF3EE] text-[#1E4D3B] flex items-center justify-center">
                <CheckCircle2 className="w-6 h-6" aria-hidden="true" />
              </div>
              <h2 className="font-display text-[26px] font-semibold tracking-[-0.02em] text-[#1F2421]">
                本轮背诵圆满完成
              </h2>
              <p className="text-[13.5px] text-[#535C56]">
                {activeBook?.name} · {selectedChapter === 'all' ? scopeLabel : selectedChapter}
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-xl bg-[#FAF8F3] border border-[#1E342A]/10 px-4 py-3 text-center">
                <div className="text-[12px] text-[#7B847E]">本轮完成</div>
                <div className="font-mono text-[22px] font-semibold text-[#1F2421] tabular-nums mt-0.5">
                  {completedUniqueCount} 词
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF8F3] border border-[#1E342A]/10 px-4 py-3 text-center">
                <div className="text-[12px] text-[#7B847E]">首次正确率</div>
                <div className="font-mono text-[22px] font-semibold text-[#1E4D3B] tabular-nums mt-0.5">
                  {accuracyPct}%
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF8F3] border border-[#1E342A]/10 px-4 py-3 text-center">
                <div className="text-[12px] text-[#7B847E]">今日目标</div>
                <div className="font-mono text-[22px] font-semibold text-[#1F2421] tabular-nums mt-0.5">
                  {dailyStats.todayReviewed}/{dailyStats.dailyGoal}
                </div>
              </div>
              <div className="rounded-xl bg-[#FAF8F3] border border-[#1E342A]/10 px-4 py-3 text-center">
                <div className="text-[12px] text-[#7B847E]">连续打卡</div>
                <div className="font-mono text-[22px] font-semibold text-[#C2781E] tabular-nums mt-0.5">
                  {dailyStats.streakDays} 天
                </div>
              </div>
            </div>

            {mistakeList.length > 0 && (
              <div className="space-y-2.5">
                <h3 className="text-[13.5px] font-semibold text-[#1F2421]">
                  本轮易错词回顾（{mistakeList.length} 词，已回炉巩固）
                </h3>
                <div className="divide-y divide-[#1E342A]/8 rounded-xl border border-[#1E342A]/10 bg-[#FAF8F3] max-h-56 overflow-y-auto">
                  {mistakeList.map((m) => (
                    <div key={m.word} className="px-4 py-2.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <span className="font-semibold text-[14.5px] text-[#1F2421] mr-2">{m.word}</span>
                        <span className="text-[13px] text-[#535C56] truncate">{compactGloss(m.translation)}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => onSpeakText(m.word, 'en-US', `summary-${m.word}`)}
                        className="p-1.5 rounded-lg text-[#535C56] hover:text-[#1E4D3B] hover:bg-white cursor-pointer shrink-0"
                        aria-label={`朗读 ${m.word}`}
                      >
                        <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="h-11 px-5 rounded-xl border border-[#1E342A]/14 bg-[#FAF8F3] hover:bg-[#EFE9DC] text-[13.5px] font-medium text-[#3D4640] cursor-pointer"
              >
                返回单词本
              </button>
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => setPhase('setup')}
                  className="inline-flex items-center gap-1.5 h-11 px-4 rounded-xl border border-[#1E4D3B]/30 bg-white hover:bg-[#EAF3EE] text-[13.5px] font-medium text-[#1E4D3B] cursor-pointer"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>调整范围与词量</span>
                </button>
                <button
                  type="button"
                  onClick={() => void launchStudySession()}
                  className="inline-flex items-center gap-1.5 h-11 px-6 rounded-xl bg-[#1E4D3B] hover:bg-[#163B2D] text-white text-[14px] font-semibold cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>继续背下一组</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
