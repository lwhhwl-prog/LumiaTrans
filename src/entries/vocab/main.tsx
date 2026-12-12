import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BookOpen, GraduationCap, Plus, Search, Trash2 } from 'lucide-react';
import '../../index.css';
import {
  createCustomWordbook,
  deleteCustomWordbook,
  ensureOfflineDatabaseSeeded,
  getAllWordMemories,
  getAllWordbooksMeta,
  getStudyStatsSummary,
  getWordbookItems,
  lookupWordOffline,
  markWordMastered,
  removeFavoriteWord,
  saveFavoriteWord,
  searchDictPrefix,
} from '../../shared/db/index.ts';
import { createEmptyMemory } from '../../shared/fsrs/index.ts';
import { sendLuminaMessage } from '../../shared/messaging/index.ts';
import type {
  DictWordRecord,
  WordMemoryRecord,
  WordbookCategory,
  WordbookItemRecord,
  WordbookMetaRecord,
} from '../../shared/types/index.ts';
import { DictionaryEntryCard } from '../ui/DictionaryEntryCard.tsx';
import { SpeakButton } from '../ui/SpeakButton.tsx';
import { StudyWorkbench, type StudyDeckItem } from './StudyWorkbench.tsx';

const CATEGORY_TABS: Array<{ id: 'all' | WordbookCategory; label: string }> = [
  { id: 'all', label: '全部词书' },
  { id: 'personal', label: '我的生词本' },
  { id: 'k12', label: '中小学' },
  { id: 'academic', label: '大学·考研·出国' },
  { id: 'career', label: '职场托业' },
  { id: 'custom', label: '自定义' },
];

const PAGE_SIZE = 40;

export const VocabApp: React.FC = () => {
  const [seedingText, setSeedingText] = useState('');
  const [wordbooks, setWordbooks] = useState<WordbookMetaRecord[]>([]);
  const [memories, setMemories] = useState<Map<string, WordMemoryRecord>>(new Map());
  const [stats, setStats] = useState({ completedToday: 0, streakDays: 0, totalReviews: 0 });
  const [category, setCategory] = useState<'all' | WordbookCategory>('all');
  const [activeBookId, setActiveBookId] = useState<string>('my-favorites');
  const [bookItems, setBookItems] = useState<WordbookItemRecord[]>([]);
  const [chapter, setChapter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'new' | 'learning' | 'mastered'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);

  const [selectedWord, setSelectedWord] = useState<string>('');
  const [selectedDict, setSelectedDict] = useState<DictWordRecord | null>(null);
  const [dictSearch, setDictSearch] = useState('');
  const [dictHits, setDictHits] = useState<DictWordRecord[]>([]);

  const [showNewBookModal, setShowNewBookModal] = useState(false);
  const [newBookName, setNewBookName] = useState('');
  const [newBookWords, setNewBookWords] = useState('');

  const [studyDeck, setStudyDeck] = useState<StudyDeckItem[] | null>(null);
  const [studyDistractors, setStudyDistractors] = useState<Array<{ word: string; translation: string }>>([]);

  const loadCoreData = useCallback(async () => {
    const [books, allMems, statSum] = await Promise.all([
      getAllWordbooksMeta(),
      getAllWordMemories(),
      getStudyStatsSummary(),
    ]);
    setWordbooks(books);
    const map = new Map<string, WordMemoryRecord>();
    for (const m of allMems) map.set(m.word, m);
    setMemories(map);
    setStats(statSum);
  }, []);

  useEffect(() => {
    void (async () => {
      await loadCoreData();
      // Trigger non-blocking IndexedDB seed if wordbooks haven't been populated yet
      await ensureOfflineDatabaseSeeded((stage, done, total) => {
        if (done < total) {
          setSeedingText(`正在建立离线词库索引 (${stage}: ${done}/${total})…`);
        } else {
          setSeedingText('');
        }
      });
      setSeedingText('');
      await loadCoreData();
    })();
  }, [loadCoreData]);

  useEffect(() => {
    setPage(1);
    setChapter('all');
    if (activeBookId === 'my-favorites') {
      setBookItems([]);
      return;
    }
    void getWordbookItems(activeBookId).then(setBookItems);
  }, [activeBookId]);

  useEffect(() => {
    if (!selectedWord) {
      setSelectedDict(null);
      return;
    }
    void lookupWordOffline(selectedWord).then((hit) => {
      setSelectedDict(hit?.record || null);
    });
  }, [selectedWord]);

  useEffect(() => {
    const q = dictSearch.trim();
    if (!q) {
      setDictHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchDictPrefix(q, 18).then(setDictHits);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [dictSearch]);

  const activeBookMeta = useMemo(
    () => wordbooks.find((b) => b.id === activeBookId) || null,
    [wordbooks, activeBookId],
  );

  const personalFavorites = useMemo(
    () =>
      Array.from(memories.values())
        .filter((m) => m.isFavorited === 1)
        .sort((a, b) => b.updatedAt - a.updatedAt),
    [memories],
  );

  const visibleWordList = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const rawWords: Array<{ word: string; chapter: string; memory?: WordMemoryRecord }> =
      activeBookId === 'my-favorites'
        ? personalFavorites.map((m) => ({ word: m.word, chapter: '个人收藏', memory: m }))
        : bookItems
            .filter((it) => chapter === 'all' || it.chapter === chapter)
            .map((it) => ({
              word: it.word,
              chapter: it.chapter,
              memory: memories.get(it.word),
            }));

    return rawWords.filter((row) => {
      if (q && !row.word.includes(q)) return false;
      const st = row.memory?.status || 'new';
      if (statusFilter !== 'all' && st !== statusFilter) return false;
      return true;
    });
  }, [activeBookId, personalFavorites, bookItems, chapter, memories, searchQuery, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(visibleWordList.length / PAGE_SIZE));
  const pagedWords = visibleWordList.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const filteredShelfBooks = useMemo(() => {
    if (category === 'all') return wordbooks;
    if (category === 'personal') return [];
    return wordbooks.filter((b) => b.category === category);
  }, [wordbooks, category]);

  const launchStudySession = async () => {
    // Prioritize due or unmastered words from current filtered list (up to 25 per session)
    const now = Date.now();
    const candidates = visibleWordList
      .filter((w) => (w.memory?.status || 'new') !== 'mastered' || (w.memory?.nextReviewAt || 0) <= now)
      .slice(0, 25);

    const chosen = candidates.length > 0 ? candidates : visibleWordList.slice(0, 20);
    if (chosen.length === 0) return;

    const deckItems: StudyDeckItem[] = await Promise.all(
      chosen.map(async (item) => {
        const hit = await lookupWordOffline(item.word);
        return {
          word: item.word,
          dict: hit?.record || null,
          memory: item.memory || createEmptyMemory(item.word),
        };
      }),
    );

    const distractors = deckItems
      .filter((d) => d.dict?.translation || d.memory.translation)
      .map((d) => ({
        word: d.word,
        translation: d.dict?.translation || d.memory.translation,
      }));

    setStudyDistractors(distractors);
    setStudyDeck(deckItems);
  };

  const handleToggleFavorite = async (word: string) => {
    const existing = memories.get(word);
    if (existing?.isFavorited === 1) {
      await removeFavoriteWord(word);
    } else {
      const hit = await lookupWordOffline(word);
      await saveFavoriteWord({
        word,
        translation: hit?.record.translation || '',
        phoneticUs: hit?.record.phoneticUs || '',
        phoneticUk: hit?.record.phoneticUk || '',
      });
    }
    void sendLuminaMessage({ type: 'LUMINA_SYNC_HIGHLIGHTS' });
    await loadCoreData();
  };

  const handleMarkMastered = async (word: string) => {
    await markWordMastered(word);
    void sendLuminaMessage({ type: 'LUMINA_SYNC_HIGHLIGHTS' });
    await loadCoreData();
  };

  const handleCreateCustomBook = async () => {
    const words = newBookWords
      .split(/[\n,;]+/)
      .map((w) => w.trim())
      .filter(Boolean)
      .map((word) => ({ word, chapter: '自定义词表' }));
    if (!newBookName.trim() || words.length === 0) return;
    const created = await createCustomWordbook(newBookName, '自定义导入词书', words);
    setShowNewBookModal(false);
    setNewBookName('');
    setNewBookWords('');
    await loadCoreData();
    setActiveBookId(created.id);
  };

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-stone-900">
      {/* 3-Zone Top Bar */}
      <header className="sticky top-0 z-20 bg-[#FAF7F2]/92 backdrop-blur border-b border-stone-200/80">
        <div className="max-w-6xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="./vocab.html"
            className="font-editorial text-lg font-semibold tracking-tight text-stone-900 whitespace-nowrap shrink-0"
          >
            Lumina 词库工作台
          </a>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-stone-600">
            <a href="#shelf" className="hover:text-stone-900 whitespace-nowrap shrink-0">词书书架</a>
            <a href="#wordlist" className="hover:text-stone-900 whitespace-nowrap shrink-0">词条列表</a>
            <a href="./reader.html" className="hover:text-stone-900 whitespace-nowrap shrink-0">双语阅读器</a>
            <a href="./options.html" className="hover:text-stone-900 whitespace-nowrap shrink-0">设置中心</a>
          </nav>
          <button
            type="button"
            onClick={() => void launchStudySession()}
            disabled={visibleWordList.length === 0}
            className="inline-flex items-center gap-2 rounded-lg bg-stone-900 hover:bg-stone-800 disabled:opacity-40 px-4 py-2 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <GraduationCap className="w-4 h-4" />
            <span>开始 FSRS 背词</span>
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-6 py-8 space-y-8">
        {/* Quiet Summary Bar (unboxed metadata with · separators) */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200/80 pb-5">
          <div className="space-y-1">
            <h1 className="font-editorial text-2xl font-semibold tracking-tight text-stone-900">
              跨词书统一记忆 · 毫秒级离线词典
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 font-mono-num">
              <span>今日复习 {stats.completedToday} 词</span>
              <span aria-hidden="true">·</span>
              <span>连续打卡 {stats.streakDays} 天</span>
              <span aria-hidden="true">·</span>
              <span>个人收藏 {personalFavorites.length} 词</span>
              <span aria-hidden="true">·</span>
              <span>
                全局已掌握 {Array.from(memories.values()).filter((m) => m.status === 'mastered').length} 词
              </span>
              {seedingText && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700">{seedingText}</span>
                </>
              )}
            </div>
          </div>

          {/* Instant Offline ECDICT Prefix Search */}
          <div className="relative w-full sm:w-80">
            <Search className="w-4 h-4 text-stone-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={dictSearch}
              onChange={(e) => setDictSearch(e.target.value)}
              placeholder="离线秒查 38,600+ ECDICT 词条…"
              className="w-full rounded-lg border border-stone-300/90 bg-white pl-9 pr-3 py-2 text-sm focus:outline-none focus:border-stone-600"
            />
            {dictHits.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl border border-stone-200 bg-white shadow-lg max-h-72 overflow-y-auto divide-y divide-stone-100">
                {dictHits.map((hit) => (
                  <button
                    key={hit.word}
                    type="button"
                    onClick={() => {
                      setSelectedWord(hit.word);
                      setDictSearch('');
                      setDictHits([]);
                    }}
                    className="w-full px-3.5 py-2 text-left hover:bg-stone-50 flex items-baseline justify-between gap-3 cursor-pointer"
                  >
                    <span className="font-semibold text-sm text-stone-900">{hit.word}</span>
                    <span className="text-xs text-stone-500 truncate">{hit.translation.split('\n')[0]}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Section 1: Wordbook Shelf */}
        <section id="shelf" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-stone-200/60 rounded-lg overflow-x-auto">
              {CATEGORY_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setCategory(t.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    category === t.id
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
              onClick={() => setShowNewBookModal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:border-stone-500 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建自定义词书</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
            {(category === 'all' || category === 'personal') && (
              <button
                type="button"
                onClick={() => setActiveBookId('my-favorites')}
                className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                  activeBookId === 'my-favorites'
                    ? 'border-stone-900 bg-white shadow-xs'
                    : 'border-stone-200/90 bg-white/70 hover:bg-white'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sm text-stone-900">我的生词本</span>
                  <BookOpen className="w-4 h-4 text-amber-700" />
                </div>
                <p className="text-xs text-stone-500 mt-1 line-clamp-2">
                  网页划词与阅读器收藏的个人核心生词，跨词书共享熟练度。
                </p>
                <p className="text-xs font-mono-num text-stone-600 mt-3">
                  {personalFavorites.length} 词
                </p>
              </button>
            )}

            {filteredShelfBooks.map((book) => (
              <button
                key={book.id}
                type="button"
                onClick={() => setActiveBookId(book.id)}
                className={`text-left rounded-xl border p-4 transition-colors cursor-pointer ${
                  activeBookId === book.id
                    ? 'border-stone-900 bg-white shadow-xs'
                    : 'border-stone-200/90 bg-white/70 hover:bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-sm text-stone-900 truncate">{book.name}</span>
                  {!book.isBuiltin && (
                    <span
                      role="button"
                      tabIndex={0}
                      onClick={(e) => {
                        e.stopPropagation();
                        void deleteCustomWordbook(book.id).then(() => {
                          if (activeBookId === book.id) setActiveBookId('my-favorites');
                          return loadCoreData();
                        });
                      }}
                      className="text-stone-400 hover:text-red-600"
                      title="删除自定义词书"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </span>
                  )}
                </div>
                <p className="text-xs text-stone-500 mt-1 line-clamp-2">{book.description}</p>
                <p className="text-xs font-mono-num text-stone-600 mt-3">
                  {book.wordCount.toLocaleString()} 词 · {book.chapters.length} 章节
                </p>
              </button>
            ))}
          </div>
        </section>

        {/* Section 2: Active Wordlist + Detail Inspector Split */}
        <section id="wordlist" className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 rounded-xl border border-stone-200 bg-white overflow-hidden">
            <div className="p-4 border-b border-stone-200/80 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-editorial text-lg font-semibold">
                  {activeBookId === 'my-favorites' ? '我的生词本' : activeBookMeta?.name || '词书详情'}
                </h2>
                <span className="text-xs font-mono-num text-stone-500">
                  共 {visibleWordList.length.toLocaleString()} 词
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="筛选当前词表…"
                  className="flex-1 min-w-[140px] rounded-lg border border-stone-300 px-3 py-1.5 text-xs focus:outline-none focus:border-stone-600"
                />

                {activeBookMeta && activeBookMeta.chapters.length > 1 && (
                  <select
                    value={chapter}
                    onChange={(e) => {
                      setChapter(e.target.value);
                      setPage(1);
                    }}
                    className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option value="all">全部章节</option>
                    {activeBookMeta.chapters.map((ch) => (
                      <option key={ch} value={ch}>{ch}</option>
                    ))}
                  </select>
                )}

                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as typeof statusFilter);
                    setPage(1);
                  }}
                  className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="all">全部状态</option>
                  <option value="new">未学习</option>
                  <option value="learning">学习中</option>
                  <option value="mastered">已掌握</option>
                </select>
              </div>
            </div>

            {pagedWords.length === 0 ? (
              <div className="p-10 text-center text-sm text-stone-500">
                当前筛选条件下暂无词条。
              </div>
            ) : (
              <div className="divide-y divide-stone-100">
                {pagedWords.map((row) => {
                  const st = row.memory?.status || 'new';
                  const stText = st === 'mastered' ? '已掌握' : st === 'learning' ? '学习中' : '新词';
                  return (
                    <div
                      key={`${row.word}-${row.chapter}`}
                      onClick={() => setSelectedWord(row.word)}
                      className={`px-4 py-3 flex items-center justify-between gap-3 hover:bg-stone-50 transition-colors cursor-pointer ${
                        selectedWord === row.word ? 'bg-amber-50/60' : ''
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-baseline gap-2.5">
                          <span className="font-semibold text-sm text-stone-900">{row.word}</span>
                          <span className="text-xs text-stone-400">
                            {row.chapter} · {stText}
                          </span>
                        </div>
                        {row.memory?.translation && (
                          <p className="text-xs text-stone-500 truncate mt-0.5">
                            {row.memory.translation.split('\n')[0]}
                          </p>
                        )}
                      </div>
                      <SpeakButton text={row.word} lang="en-US" title="朗读" />
                    </div>
                  );
                })}
              </div>
            )}

            {totalPages > 1 && (
              <div className="px-4 py-3 border-t border-stone-200/80 flex items-center justify-between text-xs text-stone-600">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1 rounded border border-stone-300 disabled:opacity-40 cursor-pointer"
                >
                  上一页
                </button>
                <span className="font-mono-num">
                  第 {page} / {totalPages} 页
                </span>
                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="px-3 py-1 rounded border border-stone-300 disabled:opacity-40 cursor-pointer"
                >
                  下一页
                </button>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 lg:sticky lg:top-20">
            {selectedWord ? (
              <DictionaryEntryCard
                word={selectedWord}
                dict={selectedDict}
                memory={memories.get(selectedWord)}
                onToggleFavorite={() => void handleToggleFavorite(selectedWord)}
                onMarkMastered={() => void handleMarkMastered(selectedWord)}
                onSelectWord={(w) => setSelectedWord(w)}
              />
            ) : (
              <div className="rounded-xl border border-stone-200 bg-white/80 p-8 text-center text-sm text-stone-500">
                点击左侧任意词条或在顶部检索离线词典，即可查看音标、词根助记、双语例句与跨词书 FSRS 记忆状态。
              </div>
            )}
          </div>
        </section>
      </main>

      {/* New Custom Wordbook Modal */}
      {showNewBookModal && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center p-4">
          <div className="max-w-md w-full rounded-2xl bg-white border border-stone-200 p-6 space-y-4">
            <h3 className="font-editorial text-lg font-semibold">新建自定义词书</h3>
            <input
              type="text"
              value={newBookName}
              onChange={(e) => setNewBookName(e.target.value)}
              placeholder="词书名称，如：论文高频动词"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
            <textarea
              value={newBookWords}
              onChange={(e) => setNewBookWords(e.target.value)}
              rows={6}
              placeholder="每行或用逗号输入一个英文单词…"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm font-mono-num"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewBookModal(false)}
                className="px-4 py-2 rounded-lg border border-stone-300 text-xs font-medium cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleCreateCustomBook()}
                className="px-4 py-2 rounded-lg bg-stone-900 text-white text-xs font-medium cursor-pointer"
              >
                创建词书
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full-Screen 4-Mode Study Workbench */}
      {studyDeck && (
        <StudyWorkbench
          bookTitle={activeBookId === 'my-favorites' ? '我的生词本' : activeBookMeta?.name || '背词练习'}
          deck={studyDeck}
          distractorPool={studyDistractors}
          onClose={() => {
            setStudyDeck(null);
            void loadCoreData();
          }}
          onWordReviewed={(updated) => {
            setMemories((prev) => {
              const next = new Map(prev);
              next.set(updated.word, updated);
              return next;
            });
          }}
        />
      )}
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <VocabApp />
    </React.StrictMode>,
  );
}
