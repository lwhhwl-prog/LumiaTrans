import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  Database,
  Download,
  Eye,
  EyeOff,
  FolderPlus,
  Globe,
  Headphones,
  Layers,
  Pencil,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { TriggerMode, VocabSrsGrade, VocabStatus } from '../types';
import type { PopoverAnchor } from './CrystalPopover';
import {
  DICTIONARY_SECTION_META,
  WORDBOOK_CATEGORY_OPTIONS,
  WORDBOOK_CATEGORY_TABS,
  bookWordToVocabEntry,
  formatBytesCompact,
  type BookWordEntry,
  type DictionarySectionFoldPrefs,
  type DictionarySectionKey,
  type DictionaryWord,
  type SqlitePackageMeta,
  type VocabUserPrefs,
  type WordbookCategory,
  type WordbookSummary,
} from '../lib/vocabPrefs';
import {
  exportVocabToAnkiCsv,
  exportVocabToAnkiTsv,
  exportVocabToJson,
  exportVocabToMarkdown,
} from '../lib/vocab';
import { DictionaryEntryCard } from './DictionaryEntryCard';
import {
  VocabStudyWorkbench,
  loadStudyDailyStats,
  type StudyDailyStats,
} from './VocabStudyWorkbench';

interface VocabStudioProps {
  books: WordbookSummary[];
  activeBookId: string;
  entries: BookWordEntry[];
  chapters: string[];
  pagination: {
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalPages: number;
  };
  sqliteMeta: SqlitePackageMeta | null;
  prefs: VocabUserPrefs;
  loadingBook: boolean;
  highlightEnabled: boolean;
  onToggleHighlight: () => void;
  onSelectBook: (bookId: string) => void;
  onBookQueryChange: (query: {
    page: number;
    filter: 'all' | 'due' | 'new' | 'hot' | 'mastered';
    chapter: string;
    search: string;
    sortBy: VocabUserPrefs['sortBy'];
  }) => void;
  onUpdatePrefs: (patch: Partial<VocabUserPrefs>) => void;
  onToggleSectionFold: (key: DictionarySectionKey) => void;
  onSetAllSectionsFold: (sections: DictionarySectionFoldPrefs) => void;
  onCreateBook: (input: { name: string; category: WordbookCategory; description: string }) => Promise<void>;
  onUpdateBook: (
    bookId: string,
    patch: { name: string; category: WordbookCategory; description: string },
  ) => Promise<void>;
  onDeleteBook: (bookId: string) => Promise<void>;
  onResetBookProgress: (bookId: string) => Promise<void>;
  onGradeEntry: (word: string, grade: VocabSrsGrade, bookId?: string) => Promise<void>;
  onSetStatus: (word: string, status: VocabStatus) => Promise<void>;
  onUpdateTags: (word: string, tags: string[]) => Promise<void>;
  onUpdateNote: (word: string, note: string) => Promise<void>;
  onDeleteEntry: (word: string) => Promise<void>;
  onCopyOrMoveWord: (word: string, toBookId: string, move: boolean) => Promise<void>;
  onAddDictWordToBook: (word: DictionaryWord, targetBookId: string) => Promise<void>;
  onImportContent: (
    content: string,
    format: 'json' | 'csv' | 'txt',
  ) => Promise<{ importedCount: number; matchedBaseCount: number }>;
  onDownloadSqlite: () => Promise<void>;
  onSpeakText: (text: string, lang: string, key?: string) => Promise<void> | void;
  onStopSpeech: () => void;
  speakingKey: string | null;
  externalLookupRequest?: { word: string; seq: number } | null;
  triggerMode?: TriggerMode;
  onTriggerTranslate?: (
    text: string,
    anchor: PopoverAnchor,
    meta?: { contextSentence?: string; sourceTitle?: string },
  ) => void;
}

type FilterTab = 'all' | 'due' | 'new' | 'hot' | 'mastered';

const CATEGORY_LABELS: Record<WordbookCategory, string> = {
  custom: '个人词本',
  k12: '中小学',
  university: '大学与考研',
  abroad: '出国留学',
  career: '职场商务',
};

function triggerFileDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 15_000);
}

export const VocabStudio: React.FC<VocabStudioProps> = ({
  books,
  activeBookId,
  entries,
  chapters,
  pagination,
  sqliteMeta,
  prefs,
  loadingBook,
  highlightEnabled,
  onToggleHighlight,
  onSelectBook,
  onBookQueryChange,
  onUpdatePrefs,
  onToggleSectionFold,
  onSetAllSectionsFold,
  onCreateBook,
  onUpdateBook,
  onDeleteBook,
  onResetBookProgress,
  onGradeEntry,
  onSetStatus,
  onUpdateTags,
  onUpdateNote,
  onDeleteEntry,
  onCopyOrMoveWord,
  onAddDictWordToBook,
  onImportContent,
  onDownloadSqlite,
  onSpeakText,
  onStopSpeech,
  speakingKey,
  externalLookupRequest = null,
  triggerMode = 'icon',
  onTriggerTranslate,
}) => {
  const vocabSectionRef = useRef<HTMLElement | null>(null);
  const [vocabSelTrigger, setVocabSelTrigger] = useState<{
    text: string;
    x: number;
    y: number;
    contextSentence?: string;
  } | null>(null);
  const [filter, setFilter] = useState<FilterTab>('all');
  const [selectedChapter, setSelectedChapter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const wordListTopRef = useRef<HTMLDivElement | null>(null);

  // Built-in ECDICT Dictionary lookup state
  const [dictQuery, setDictQuery] = useState('');
  const [dictMatches, setDictMatches] = useState<DictionaryWord[]>([]);
  const [dictSelected, setDictSelected] = useState<DictionaryWord | null>(null);
  const [dictLoading, setDictLoading] = useState(false);
  const [dictRemoteLoading, setDictRemoteLoading] = useState(false);
  const [dictHint, setDictHint] = useState<string | null>(null);
  const lookupSectionRef = useRef<HTMLDivElement | null>(null);

  // Create / Edit wordbook modal state
  const [bookModalMode, setBookModalMode] = useState<'create' | 'edit' | null>(null);
  const [editingBookId, setEditingBookId] = useState<string | null>(null);
  const [bookNameDraft, setBookNameDraft] = useState('');
  const [bookCategoryDraft, setBookCategoryDraft] = useState<WordbookCategory>('custom');
  const [bookDescDraft, setBookDescDraft] = useState('');
  const [bookSaving, setBookSaving] = useState(false);
  const [confirmDeleteBookId, setConfirmDeleteBookId] = useState<string | null>(null);

  // Audio loop (磨耳朵)
  const [loopActive, setLoopActive] = useState(false);
  const [loopWord, setLoopWord] = useState<string | null>(null);
  const loopActiveRef = useRef(false);

  // Full-Screen 4-Mode Study Workbench
  const [reviewOpen, setReviewOpen] = useState(false);
  const [dailyStats, setDailyStats] = useState<StudyDailyStats>(() => loadStudyDailyStats());

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const activeBook = useMemo(
    () => books.find((b) => b.id === activeBookId) || books[0] || null,
    [books, activeBookId],
  );

  const lastEmittedQueryRef = useRef<string>(`1|all|all||${prefs.sortBy}`);

  // Reset chapter, filter, page & delete confirmation when switching books
  useEffect(() => {
    lastEmittedQueryRef.current = `1|all|all||${prefs.sortBy}`;
    setSelectedChapter('all');
    setSearch('');
    setDebouncedSearch('');
    setFilter('all');
    setPage(1);
    setConfirmDeleteBookId(null);
  }, [activeBookId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Debounce search query before querying SQLite
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search.trim());
      setPage(1);
    }, 200);
    return () => window.clearTimeout(timer);
  }, [search]);

  // Push active SQLite pagination & filter query upstream whenever filters/sort/page change
  useEffect(() => {
    const key = `${page}|${filter}|${selectedChapter}|${debouncedSearch}|${prefs.sortBy}`;
    if (key === lastEmittedQueryRef.current) return;
    lastEmittedQueryRef.current = key;
    onBookQueryChange({
      page,
      filter,
      chapter: selectedChapter,
      search: debouncedSearch,
      sortBy: prefs.sortBy,
    });
  }, [debouncedSearch, filter, onBookQueryChange, page, prefs.sortBy, selectedChapter]);

  const showNotice = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      setNotice(null);
    }, 4200);
  }, []);

  useEffect(() => {
    return () => {
      loopActiveRef.current = false;
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    };
  }, []);

  // Category-filtered wordbooks for the shelf
  const visibleBooks = useMemo(() => {
    if (prefs.activeCategory === 'all') return books;
    return books.filter((b) => b.category === prefs.activeCategory);
  }, [books, prefs.activeCategory]);

  // Accurate book-wide stats from SQLite WordbookSummary
  const stats = useMemo(
    () => ({
      total: activeBook?.totalCount ?? entries.length,
      due: activeBook?.dueCount ?? 0,
      newCount: activeBook?.newCount ?? 0,
      mastered: activeBook?.masteredCount ?? 0,
      hot: activeBook?.hotCount ?? 0,
    }),
    [activeBook, entries.length],
  );

  const filteredEntries = entries;

  // Live SQLite dictionary lookup with monotonic request guard
  const lookupSeqRef = useRef<number>(0);
  const skipNextDebounceQueryRef = useRef<string | null>(null);

  const runDictLookup = useCallback(async (q: string, remote = false) => {
    const trimmed = q.trim();
    const seq = ++lookupSeqRef.current;
    if (!trimmed) {
      setDictMatches([]);
      setDictSelected(null);
      setDictHint(null);
      return;
    }
    if (remote) setDictRemoteLoading(true);
    else setDictLoading(true);
    setDictHint(null);
    try {
      const params = new URLSearchParams({ q: trimmed });
      if (remote) params.set('remote', '1');
      const res = await fetch(`/api/dict/lookup?${params.toString()}`);
      if (!res.ok) throw new Error('查询失败');
      const data = (await res.json()) as {
        exact: DictionaryWord | null;
        matches: DictionaryWord[];
        fetchedRemote: boolean;
      };
      if (seq !== lookupSeqRef.current) return;
      setDictMatches(data.matches || []);
      const picked = data.exact || data.matches?.[0] || null;
      setDictSelected(picked);
      if (data.fetchedRemote && picked) {
        setDictHint(`已联网获取「${picked.word}」并永久写入本地 SQLite 词典底座`);
      } else if (!picked && !remote) {
        setDictHint('离线底座暂未收录该词，点击右侧「联网查词并写入离线库」可自动扩展至本地 SQLite');
      } else if (!picked && remote) {
        setDictHint('未查到该词条的权威词典记录，请检查拼写');
      }
    } catch {
      if (seq === lookupSeqRef.current) {
        setDictHint('词典查询暂时异常，请稍后重试');
      }
    } finally {
      if (seq === lookupSeqRef.current) {
        setDictLoading(false);
        setDictRemoteLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const trimmed = dictQuery.trim();
    if (!trimmed) {
      setDictMatches([]);
      setDictSelected(null);
      setDictHint(null);
      return;
    }
    if (skipNextDebounceQueryRef.current === trimmed) {
      skipNextDebounceQueryRef.current = null;
      return;
    }
    const timer = window.setTimeout(() => {
      void runDictLookup(trimmed, false);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [dictQuery, runDictLookup]);

  const handleJumpLookupWord = useCallback(
    (word: string) => {
      const trimmed = word.trim();
      if (!trimmed) return;
      if (prefs.dictLookupCollapsed) {
        onUpdatePrefs({ dictLookupCollapsed: false });
      }
      skipNextDebounceQueryRef.current = trimmed;
      setDictQuery(trimmed);
      void runDictLookup(trimmed, true);
      lookupSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
    [onUpdatePrefs, prefs.dictLookupCollapsed, runDictLookup],
  );

  const lastExtLookupSeqRef = useRef<number>(0);
  useEffect(() => {
    if (!externalLookupRequest?.word || externalLookupRequest.seq === lastExtLookupSeqRef.current) return;
    lastExtLookupSeqRef.current = externalLookupRequest.seq;
    handleJumpLookupWord(externalLookupRequest.word);
  }, [externalLookupRequest, handleJumpLookupWord]);

  // Selection translation inside the wordbook workspace
  useEffect(() => {
    if (!vocabSelTrigger) return;
    const clear = (ev: MouseEvent) => {
      const target = ev.target as HTMLElement | null;
      if (target?.closest('[data-lumina-vocab-trigger="1"]')) return;
      setVocabSelTrigger(null);
    };
    const clearScroll = () => setVocabSelTrigger(null);
    document.addEventListener('mousedown', clear);
    window.addEventListener('scroll', clearScroll, { passive: true });
    return () => {
      document.removeEventListener('mousedown', clear);
      window.removeEventListener('scroll', clearScroll);
    };
  }, [vocabSelTrigger]);

  const handleVocabMouseUp = useCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (!onTriggerTranslate || reviewOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        !target ||
        target.closest('input, textarea, select, [contenteditable="true"], [data-lumina-vocab-trigger="1"]')
      ) {
        return;
      }
      window.setTimeout(() => {
        const sel = window.getSelection();
        const text = sel?.toString().trim() || '';
        if (!text || text.length > 1800) {
          setVocabSelTrigger(null);
          return;
        }
        const sectionEl = vocabSectionRef.current;
        if (sectionEl && sel && sel.rangeCount > 0) {
          const range = sel.getRangeAt(0);
          if (!sectionEl.contains(range.commonAncestorContainer)) return;
          const rect = range.getBoundingClientRect();
          if (rect.width === 0 && rect.height === 0) return;

          let contextSentence = '';
          const anchorNode = range.commonAncestorContainer;
          const hostEl =
            anchorNode.nodeType === Node.ELEMENT_NODE
              ? (anchorNode as HTMLElement)
              : anchorNode.parentElement;
          const blockText = hostEl?.closest('p, li, div')?.textContent?.replace(/\s+/g, ' ').trim() || '';
          if (blockText && blockText.length > text.length && blockText.length <= 260) {
            contextSentence = blockText;
          }

          const anchor: PopoverAnchor = {
            x: rect.left + rect.width / 2,
            y: rect.bottom,
            rect,
          };

          if (triggerMode === 'instant') {
            setVocabSelTrigger(null);
            onTriggerTranslate(text, anchor, { contextSentence, sourceTitle: 'Lumina 单词本' });
            return;
          }
          if (triggerMode === 'alt') {
            if (e.altKey) {
              setVocabSelTrigger(null);
              onTriggerTranslate(text, anchor, { contextSentence, sourceTitle: 'Lumina 单词本' });
            } else {
              setVocabSelTrigger(null);
            }
            return;
          }

          setVocabSelTrigger({
            text,
            x: Math.min(window.innerWidth - 46, Math.max(18, rect.right + 6)),
            y: Math.min(window.innerHeight - 46, Math.max(18, rect.bottom + 6)),
            contextSentence,
          });
        }
      }, 15);
    },
    [onTriggerTranslate, reviewOpen, triggerMode],
  );

  // Stop audio loop cleanly
  const stopAudioLoop = useCallback(() => {
    loopActiveRef.current = false;
    setLoopActive(false);
    setLoopWord(null);
    onStopSpeech();
  }, [onStopSpeech]);

  const startAudioLoop = useCallback(async () => {
    const list = filteredEntries.length > 0 ? filteredEntries : entries;
    if (list.length === 0) {
      showNotice('当前词本暂无可播放词条');
      return;
    }
    loopActiveRef.current = true;
    setLoopActive(true);
    for (let i = 0; i < list.length; i++) {
      if (!loopActiveRef.current) break;
      const item = list[i];
      setLoopWord(item.word);
      await onSpeakText(item.word, 'en-US', `vocab-loop-en-${item.word}`);
      if (!loopActiveRef.current) break;
      await new Promise((r) => setTimeout(r, 320));
      if (!loopActiveRef.current) break;
      const zhBrief = item.translation.replace(/\n+/g, '，').slice(0, 48);
      if (zhBrief) {
        await onSpeakText(zhBrief, 'zh-CN', `vocab-loop-zh-${item.word}`);
        if (!loopActiveRef.current) break;
      }
      const firstEx = item.examples[0]?.en;
      if (firstEx) {
        await new Promise((r) => setTimeout(r, 260));
        if (!loopActiveRef.current) break;
        await onSpeakText(firstEx, 'en-US', `vocab-loop-ctx-${item.word}`);
      }
      if (!loopActiveRef.current) break;
      await new Promise((r) => setTimeout(r, 650));
    }
    loopActiveRef.current = false;
    setLoopActive(false);
    setLoopWord(null);
  }, [entries, filteredEntries, onSpeakText, showNotice]);

  // Open Full-Screen 4-Mode Study Workbench
  const openStudyWorkbench = useCallback(() => {
    if (books.length === 0) {
      showNotice('当前暂无可用单词本');
      return;
    }
    if (loopActiveRef.current) stopAudioLoop();
    setVocabSelTrigger(null);
    setReviewOpen(true);
  }, [books.length, showNotice, stopAudioLoop]);

  // Wordbook modal helpers
  const openCreateBookModal = () => {
    setBookModalMode('create');
    setEditingBookId(null);
    setBookNameDraft('');
    setBookCategoryDraft('custom');
    setBookDescDraft('');
  };

  const openEditBookModal = (book: WordbookSummary) => {
    setBookModalMode('edit');
    setEditingBookId(book.id);
    setBookNameDraft(book.name);
    setBookCategoryDraft(book.category);
    setBookDescDraft(book.description);
  };

  const handleSaveBookModal = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = bookNameDraft.trim();
    if (!cleanName || bookSaving) return;
    setBookSaving(true);
    try {
      if (bookModalMode === 'create') {
        await onCreateBook({
          name: cleanName,
          category: bookCategoryDraft,
          description: bookDescDraft.trim(),
        });
        showNotice(`已创建单词本「${cleanName}」`);
      } else if (bookModalMode === 'edit' && editingBookId) {
        await onUpdateBook(editingBookId, {
          name: cleanName,
          category: bookCategoryDraft,
          description: bookDescDraft.trim(),
        });
        showNotice(`已更新单词本「${cleanName}」`);
      }
      setBookModalMode(null);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '保存单词本失败');
    } finally {
      setBookSaving(false);
    }
  };

  // Export helpers for active book
  const safeFileSlug = (activeBook?.id || 'vocab').replace(/[^a-z0-9_-]/gi, '-');

  const handleExport = async (kind: 'anki-csv' | 'anki-tsv' | 'markdown' | 'json') => {
    const bookId = activeBook?.id || activeBookId;
    if (stats.total === 0) {
      showNotice('当前词本为空，无法导出');
      return;
    }
    let list = entries;
    if (pagination.totalFiltered > entries.length || stats.total > entries.length) {
      showNotice(`正在从 SQLite 准备「${activeBook?.name || '当前词本'}」完整词表…`);
      try {
        const res = await fetch(`/api/vocab/books/${encodeURIComponent(bookId)}/words?all=1`);
        if (res.ok) {
          const data = (await res.json()) as { entries?: BookWordEntry[] };
          if (data.entries && data.entries.length > 0) list = data.entries;
        }
      } catch {
        // fallback to current page
      }
    }
    const exportList = list.map(bookWordToVocabEntry);
    const stamp = new Date().toISOString().slice(0, 10);
    if (kind === 'anki-csv') {
      triggerFileDownload(`lumina-${safeFileSlug}-anki-${stamp}.csv`, exportVocabToAnkiCsv(exportList), 'text/csv;charset=utf-8');
      showNotice(`已导出 ${exportList.length.toLocaleString()} 条 Anki CSV`);
    } else if (kind === 'anki-tsv') {
      triggerFileDownload(`lumina-${safeFileSlug}-anki-${stamp}.tsv`, exportVocabToAnkiTsv(exportList), 'text/tab-separated-values;charset=utf-8');
      showNotice(`已导出 ${exportList.length.toLocaleString()} 条 Anki TSV`);
    } else if (kind === 'markdown') {
      triggerFileDownload(`lumina-${safeFileSlug}-${stamp}.md`, exportVocabToMarkdown(exportList), 'text/markdown;charset=utf-8');
      showNotice(`已导出 ${exportList.length.toLocaleString()} 条 Markdown 词表`);
    } else {
      triggerFileDownload(`lumina-${safeFileSlug}-${stamp}.json`, exportVocabToJson(exportList), 'application/json;charset=utf-8');
      showNotice(`已导出 ${exportList.length.toLocaleString()} 条 JSON 词表备份`);
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      const format: 'json' | 'csv' | 'txt' = lower.endsWith('.json')
        ? 'json'
        : lower.endsWith('.csv')
          ? 'csv'
          : 'txt';
      const result = await onImportContent(text, format);
      showNotice(
        `已导入 ${result.importedCount} 个单词到「${activeBook?.name || '当前词本'}」（其中 ${result.matchedBaseCount} 词自动复用 ECDICT 词典释义）`,
      );
    } catch (err) {
      showNotice(err instanceof Error ? err.message : '导入词表失败，请检查文件格式');
    }
  };

  const handleAddLookupWord = async (word: DictionaryWord, targetBookId: string) => {
    await onAddDictWordToBook(word, targetBookId);
    const targetName = books.find((b) => b.id === targetBookId)?.name || '目标词本';
    setDictSelected((prev) =>
      prev && prev.word.toLowerCase() === word.word.toLowerCase()
        ? { ...prev, inBookIds: Array.from(new Set([...(prev.inBookIds || []), targetBookId])) }
        : prev,
    );
    showNotice(`已将「${word.word}」收录至「${targetName}」`);
  };

  const handleExpandAllSections = () => {
    onSetAllSectionsFold({
      zhDefinition: true,
      enDefinition: true,
      exchange: true,
      frequency: true,
      etymology: true,
      examples: true,
      notes: true,
    });
    showNotice('已展开全部 7 个词典模块，并记住当前折叠习惯');
  };

  const handleCompactSections = () => {
    onSetAllSectionsFold({
      zhDefinition: true,
      enDefinition: false,
      exchange: false,
      frequency: false,
      etymology: false,
      examples: false,
      notes: false,
    });
    showNotice('已切换为精简模式（仅展开中文释义），下次自动保持');
  };

  const expandedSectionCount = useMemo(
    () => Object.values(prefs.sections).filter(Boolean).length,
    [prefs.sections],
  );

  return (
    <section
      id="vocab"
      ref={vocabSectionRef}
      onMouseUp={handleVocabMouseUp}
      className="py-16 lg:py-20 bg-[#F6F2E9] text-[#1F2421] border-t border-[#1E342A]/10"
    >
      <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
        {/* Section Header: Warm Bookish Paper Ivory with Deep Forest Green Primary CTA */}
        <div className="flex flex-wrap items-end justify-between gap-6 mb-7">
          <div className="space-y-2 min-w-0">
            <h2 className="font-display text-[28px] sm:text-[32px] font-semibold tracking-[-0.03em] text-[#1F2421] leading-tight">
              多词本词典与背词工作台
            </h2>
            <p className="text-[13.5px] text-[#535C56] flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[#1F2421] font-semibold">
                {activeBook ? activeBook.name : '我的生词本'}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">共 {stats.total.toLocaleString()} 词</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums text-[#C2781E] font-medium">待背 {stats.due.toLocaleString()}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums text-[#1E4D3B] font-medium">已掌握 {stats.mastered.toLocaleString()}</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums text-[#1E4D3B] font-medium">
                今日背词 {dailyStats.todayReviewed}/{dailyStats.dailyGoal}
              </span>
              {sqliteMeta && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums text-[#7B847E]">
                    词典底座 {sqliteMeta.totalBaseWords.toLocaleString()} 词 / {sqliteMeta.totalBooks} 本词书 ({formatBytesCompact(sqliteMeta.fileSizeBytes)})
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openStudyWorkbench}
              disabled={books.length === 0}
              className="h-9 px-4 rounded-xl inline-flex items-center gap-1.5 text-[13px] font-semibold bg-[#1E4D3B] hover:bg-[#163B2D] disabled:opacity-45 text-white shadow-[0_6px_16px_-6px_rgba(30,77,59,0.45)] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{stats.due > 0 ? `开始背单词 (${stats.due.toLocaleString()})` : '开始背单词'}</span>
            </button>

            <button
              type="button"
              onClick={openCreateBookModal}
              className="h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 text-[13px] font-medium bg-white hover:bg-[#FAF8F3] text-[#1F2421] border border-[#1E342A]/12 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5 text-[#1E4D3B]" aria-hidden="true" />
              <span>新建词本</span>
            </button>

            <button
              type="button"
              onClick={() => (loopActive ? stopAudioLoop() : void startAudioLoop())}
              disabled={entries.length === 0 && !loopActive}
              className={`h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 text-[13px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 disabled:opacity-45 ${
                loopActive
                  ? 'bg-[#EAF3EE] text-[#1E4D3B] border-[#1E4D3B]/30'
                  : 'bg-white hover:bg-[#FAF8F3] text-[#1F2421] border-[#1E342A]/12'
              }`}
            >
              {loopActive ? (
                <>
                  <Square className="w-3.5 h-3.5 text-[#1E4D3B]" aria-hidden="true" />
                  <span>停止连播</span>
                </>
              ) : (
                <>
                  <Headphones className="w-3.5 h-3.5 text-[#535C56]" aria-hidden="true" />
                  <span>磨耳朵</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onToggleHighlight}
              className={`h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 text-[13px] font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                highlightEnabled
                  ? 'bg-[#EAF3EE] text-[#1E4D3B] border-[#1E4D3B]/25'
                  : 'bg-white hover:bg-[#FAF8F3] text-[#1F2421] border-[#1E342A]/12'
              }`}
              title="在划词体验段落中用淡虚线下划线标记生词本词条"
            >
              {highlightEnabled ? (
                <Eye className="w-3.5 h-3.5 text-[#1E4D3B]" aria-hidden="true" />
              ) : (
                <EyeOff className="w-3.5 h-3.5 text-[#535C56]" aria-hidden="true" />
              )}
              <span>阅读微高亮</span>
            </button>

            <button
              type="button"
              onClick={() => void onDownloadSqlite()}
              className="h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 text-[13px] font-medium bg-white hover:bg-[#FAF8F3] text-[#1F2421] border border-[#1E342A]/12 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              title="导出完整自包含 SQLite 3 离线词库文件（含基础词典表、词书映射与折叠习惯）"
            >
              <Database className="w-3.5 h-3.5 text-[#535C56]" aria-hidden="true" />
              <span>离线 .sqlite</span>
            </button>
          </div>
        </div>

        {/* Main Bright Bookish Paper Sheet */}
        <div className="rounded-[24px] bg-white border border-[#1E342A]/10 shadow-[0_10px_32px_-14px_rgba(24,38,30,0.1)] overflow-hidden divide-y divide-[#1E342A]/[0.08]">
          {/* STRIP 1: Collapsible Multi-Wordbook Shelf */}
          <div>
            <button
              type="button"
              onClick={() => onUpdatePrefs({ bookShelfCollapsed: !prefs.bookShelfCollapsed })}
              aria-expanded={!prefs.bookShelfCollapsed}
              className="w-full px-5 sm:px-6 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F3] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <ChevronDown
                  className={`w-4 h-4 text-[#7B847E] transition-transform duration-200 shrink-0 ${
                    prefs.bookShelfCollapsed ? '-rotate-90' : 'rotate-0'
                  }`}
                  aria-hidden="true"
                />
                <Layers className="w-4 h-4 text-[#1E4D3B] shrink-0" aria-hidden="true" />
                <span className="text-[13.5px] font-semibold text-[#1F2421] whitespace-nowrap shrink-0">
                  词书管理书架
                </span>
                <span className="text-[12px] text-[#535C56] truncate">
                  {books.length} 本词书 · 覆盖个人生词 / 中小学 / 四六级考研 / 托福 GRE / 托业职场
                </span>
              </span>
              <span className="text-[12px] text-[#7B847E] whitespace-nowrap shrink-0">
                {prefs.bookShelfCollapsed ? '展开书架' : '收起书架'}
              </span>
            </button>

            <div className={`gm-collapse-grid ${!prefs.bookShelfCollapsed ? 'is-open' : ''}`}>
              <div className="gm-collapse-inner">
                <div className="px-5 sm:px-6 pb-5 pt-1 space-y-3.5 bg-[#FAF8F3]/60">
                  {/* Category Filter Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-xl bg-[#EFE9DC] text-[12px] font-medium">
                      {WORDBOOK_CATEGORY_TABS.map((tab) => {
                        const active = prefs.activeCategory === tab.id;
                        const count =
                          tab.id === 'all'
                            ? books.length
                            : books.filter((b) => b.category === tab.id).length;
                        return (
                          <button
                            key={tab.id}
                            type="button"
                            onClick={() => onUpdatePrefs({ activeCategory: tab.id })}
                            className={`px-2.5 py-1 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                              active
                                ? 'bg-white text-[#1E4D3B] font-semibold shadow-[0_1px_2px_rgba(24,38,30,0.08)]'
                                : 'text-[#535C56] hover:text-[#1F2421]'
                            }`}
                          >
                            {tab.label} {count}
                          </button>
                        );
                      })}
                    </div>

                    <span className="text-[11.5px] text-[#7B847E]">
                      共用 ECDICT 基础字典底座，跨词书重复词自动去重同步
                    </span>
                  </div>

                  {/* Crisp Warm White Wordbook Grid */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {visibleBooks.map((book) => {
                      const isSelected = book.id === activeBook?.id;
                      const progressPct =
                        book.totalCount > 0 ? Math.round((book.masteredCount / book.totalCount) * 100) : 0;
                      const isConfirmingDelete = confirmDeleteBookId === book.id;

                      return (
                        <div
                          key={book.id}
                          onClick={() => onSelectBook(book.id)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              onSelectBook(book.id);
                            }
                          }}
                          className={`group relative rounded-2xl px-4 py-3 text-left transition-all cursor-pointer border ${
                            isSelected
                              ? 'bg-[#EAF3EE] border-[#1E4D3B]/40 shadow-[0_4px_14px_-6px_rgba(30,77,59,0.2)]'
                              : 'bg-white border-[#1E342A]/10 hover:border-[#1E4D3B]/30 hover:bg-[#FFFEFA]'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`text-[14px] font-semibold truncate ${
                                    isSelected ? 'text-[#1E4D3B]' : 'text-[#1F2421]'
                                  }`}
                                >
                                  {book.name}
                                </span>
                              </div>
                              <p className="mt-0.5 text-[11.5px] text-[#535C56] truncate">
                                {book.stageLabel} · {CATEGORY_LABELS[book.category]}
                              </p>
                            </div>

                            {/* Book management actions */}
                            <div
                              className="flex items-center gap-1 shrink-0 opacity-75 group-hover:opacity-100 transition-opacity"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => openEditBookModal(book)}
                                className="p-1 rounded-md text-[#7B847E] hover:text-[#1E4D3B] transition-colors cursor-pointer"
                                title="重命名或编辑词本简介"
                                aria-label={`编辑 ${book.name}`}
                              >
                                <Pencil className="w-3.5 h-3.5" aria-hidden="true" />
                              </button>
                              {book.totalCount > 0 && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await onResetBookProgress(book.id);
                                    showNotice(`已重置「${book.name}」的学习进度`);
                                  }}
                                  className="p-1 rounded-md text-[#7B847E] hover:text-[#C2781E] transition-colors cursor-pointer"
                                  title="重置本词书复习进度"
                                  aria-label={`重置 ${book.name} 进度`}
                                >
                                  <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                                </button>
                              )}
                              {!book.isPreset && book.id !== 'my-favorites' && (
                                isConfirmingDelete ? (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      setConfirmDeleteBookId(null);
                                      await onDeleteBook(book.id);
                                      showNotice(`已删除自定义词本「${book.name}」`);
                                    }}
                                    className="px-1.5 py-0.5 rounded text-[11px] font-semibold text-[#B83A32] hover:bg-[#FBECEB] cursor-pointer whitespace-nowrap"
                                  >
                                    确认删
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteBookId(book.id)}
                                    className="p-1 rounded-md text-[#7B847E] hover:text-[#B83A32] transition-colors cursor-pointer"
                                    title="删除此自定义词本"
                                    aria-label={`删除 ${book.name}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                                  </button>
                                )
                              )}
                            </div>
                          </div>

                          {book.description && (
                            <p className="mt-1.5 text-[12px] text-[#535C56] line-clamp-1">
                              {book.description}
                            </p>
                          )}

                          {/* Bottom counts + thin forest-green progress hairline */}
                          <div className="mt-2.5 flex items-center justify-between text-[11.5px] text-[#535C56] tabular-nums">
                            <span>
                              {book.totalCount.toLocaleString()} 词 · 待复习 {book.dueCount.toLocaleString()}
                            </span>
                            <span
                              className={
                                progressPct === 100 && book.totalCount > 0
                                  ? 'text-[#1E4D3B] font-semibold'
                                  : ''
                              }
                            >
                              掌握 {progressPct}%
                            </span>
                          </div>
                          <div className="mt-1.5 h-[3px] w-full rounded-full bg-[#1E342A]/10 overflow-hidden">
                            <div
                              className="h-full rounded-full bg-[#1E4D3B] transition-all duration-300"
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* STRIP 2: Collapsible Built-in ECDICT Dictionary Lookup */}
          <div ref={lookupSectionRef}>
            <button
              type="button"
              onClick={() => onUpdatePrefs({ dictLookupCollapsed: !prefs.dictLookupCollapsed })}
              aria-expanded={!prefs.dictLookupCollapsed}
              className="w-full px-5 sm:px-6 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-[#FAF8F3] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <ChevronDown
                  className={`w-4 h-4 text-[#7B847E] transition-transform duration-200 shrink-0 ${
                    prefs.dictLookupCollapsed ? '-rotate-90' : 'rotate-0'
                  }`}
                  aria-hidden="true"
                />
                <BookOpen className="w-4 h-4 text-[#C2781E] shrink-0" aria-hidden="true" />
                <span className="text-[13.5px] font-semibold text-[#1F2421] whitespace-nowrap shrink-0">
                  ECDICT 词典速查与入库
                </span>
                <span className="text-[12px] text-[#535C56] truncate">
                  离线秒查音标 / 双解 / 词形 / 词频 / 词根例句，支持联网查词自动扩展本地库并一键加入任意词本
                </span>
              </span>
              <span className="text-[12px] text-[#7B847E] whitespace-nowrap shrink-0">
                {prefs.dictLookupCollapsed ? '展开查词' : '收起查词'}
              </span>
            </button>

            <div className={`gm-collapse-grid ${!prefs.dictLookupCollapsed ? 'is-open' : ''}`}>
              <div className="gm-collapse-inner">
                <div className="px-5 sm:px-6 pb-5 pt-2 space-y-3 bg-[#FAF8F3]/60">
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void runDictLookup(dictQuery, true);
                    }}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <label className="relative flex-1 min-w-[220px]">
                      <Search
                        className="w-4 h-4 text-[#7B847E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={dictQuery}
                        onChange={(e) => setDictQuery(e.target.value)}
                        placeholder="输入英文单词或中文释义即时检索本地 SQLite 词典（如 ubiquitous、amortize、procurement）…"
                        className="w-full h-9 pl-9 pr-3 rounded-xl text-[13px] bg-white border border-[#1E342A]/12 text-[#1F2421] placeholder:text-[#8E9691] focus:outline-none focus:border-[#1E4D3B]/50"
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={!dictQuery.trim() || dictRemoteLoading}
                      className="h-9 px-3.5 rounded-xl inline-flex items-center gap-1.5 text-[12.5px] font-medium bg-white hover:bg-[#EAF3EE] hover:text-[#1E4D3B] text-[#1F2421] border border-[#1E342A]/12 disabled:opacity-45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <Globe className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>{dictRemoteLoading ? '联网查询中…' : '联网查词并写入离线库'}</span>
                    </button>
                    {dictQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setDictQuery('');
                          setDictMatches([]);
                          setDictSelected(null);
                          setDictHint(null);
                        }}
                        className="text-[12px] text-[#7B847E] hover:text-[#1F2421] px-2 cursor-pointer"
                      >
                        清空
                      </button>
                    )}
                  </form>

                  {/* Candidate quick-switch strip */}
                  {dictMatches.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
                      <span className="text-[#7B847E] mr-1">匹配词条：</span>
                      {dictMatches.slice(0, 10).map((m) => {
                        const selected = dictSelected?.word.toLowerCase() === m.word.toLowerCase();
                        return (
                          <button
                            key={m.word}
                            type="button"
                            onClick={() => setDictSelected(m)}
                            className={`px-2 py-0.5 rounded-lg transition-colors cursor-pointer ${
                              selected
                                ? 'bg-[#EAF3EE] text-[#1E4D3B] font-semibold'
                                : 'text-[#535C56] hover:bg-[#EFE9DC]'
                            }`}
                          >
                            {m.word}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {(dictLoading || dictHint) && (
                    <p className="text-[12px] text-[#535C56]">
                      {dictLoading ? '正在检索本地 SQLite 词典底座…' : dictHint}
                    </p>
                  )}

                  {dictSelected && (
                    <DictionaryEntryCard
                      mode="lookup"
                      dictWord={dictSelected}
                      books={books}
                      activeBookId={activeBook?.id || activeBookId}
                      sectionPrefs={prefs.sections}
                      onToggleSection={onToggleSectionFold}
                      onSpeakText={onSpeakText}
                      speakingKey={speakingKey}
                      onJumpLookupWord={handleJumpLookupWord}
                      onAddToBook={handleAddLookupWord}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* STRIP 3: Active Wordbook Toolbar + Persistent 7-Section Fold Habit Bar */}
          <div className="px-5 sm:px-6 py-4 space-y-3.5 bg-white">
            {/* Active Book Title & Source Meta */}
            {activeBook && (
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1 min-w-0">
                  <h3 className="font-display text-[17px] font-semibold tracking-[-0.02em] text-[#1F2421]">
                    {activeBook.name}
                  </h3>
                  <span className="text-[12px] text-[#535C56]">
                    {activeBook.stageLabel}
                  </span>
                  {activeBook.sourceRef && (
                    <>
                      <span className="text-[#C7C1B5]" aria-hidden="true">·</span>
                      <span className="text-[11.5px] text-[#7B847E] truncate">
                        数据源：{activeBook.sourceRef}
                      </span>
                    </>
                  )}
                </div>
                <div className="flex items-center gap-3 text-[12px] text-[#535C56] shrink-0">
                  <button
                    type="button"
                    onClick={() => openEditBookModal(activeBook)}
                    className="hover:text-[#1E4D3B] transition-colors cursor-pointer"
                  >
                    编辑词本
                  </button>
                  {entries.length > 0 && (
                    <button
                      type="button"
                      onClick={async () => {
                        await onResetBookProgress(activeBook.id);
                        showNotice(`已重置「${activeBook.name}」的复习进度`);
                      }}
                      className="hover:text-[#C2781E] transition-colors cursor-pointer"
                    >
                      重置进度
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Filter + Chapter + Sort + Search */}
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="inline-flex flex-wrap items-center gap-0.5 p-1 rounded-xl bg-[#EFE9DC] text-[12px] font-medium">
                {(
                  [
                    { id: 'all', label: `全部 ${stats.total.toLocaleString()}` },
                    { id: 'due', label: `待复习 ${stats.due.toLocaleString()}` },
                    { id: 'new', label: `新词 ${stats.newCount.toLocaleString()}` },
                    { id: 'hot', label: `高频忘词 ${stats.hot.toLocaleString()}` },
                    { id: 'mastered', label: `已掌握 ${stats.mastered.toLocaleString()}` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setFilter(tab.id);
                      setPage(1);
                    }}
                    className={`px-2.5 py-1 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                      filter === tab.id
                        ? 'bg-white text-[#1E4D3B] font-semibold shadow-[0_1px_2px_rgba(24,38,30,0.08)]'
                        : 'text-[#535C56] hover:text-[#1F2421]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 flex-1 sm:flex-initial justify-end">
                {chapters.length > 0 && (
                  <select
                    aria-label="按章节筛选"
                    value={selectedChapter}
                    onChange={(e) => {
                      setSelectedChapter(e.target.value);
                      setPage(1);
                    }}
                    className="h-8 px-2.5 rounded-xl text-[12px] bg-[#FAF8F3] border border-[#1E342A]/12 text-[#1F2421] cursor-pointer max-w-[175px] focus:outline-none focus:border-[#1E4D3B]/45"
                  >
                    <option value="all">全部章节 ({chapters.length})</option>
                    {chapters.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                )}

                <select
                  aria-label="词条排序方式"
                  value={prefs.sortBy}
                  onChange={(e) => {
                    setPage(1);
                    onUpdatePrefs({
                      sortBy: e.target.value as VocabUserPrefs['sortBy'],
                    });
                  }}
                  className="h-8 px-2.5 rounded-xl text-[12px] bg-[#FAF8F3] border border-[#1E342A]/12 text-[#1F2421] cursor-pointer focus:outline-none focus:border-[#1E4D3B]/45"
                >
                  <option value="order">词书原序</option>
                  <option value="due">待复习优先</option>
                  <option value="freq">BNC 高频优先</option>
                  <option value="alpha">字母 A-Z</option>
                  <option value="recent">最近学习</option>
                </select>

                <label className="relative flex-1 sm:flex-initial sm:w-52">
                  <Search
                    className="w-3.5 h-3.5 text-[#7B847E] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="筛选当前词本…"
                    className="w-full h-8 pl-8 pr-3 rounded-xl text-[12.5px] bg-[#FAF8F3] border border-[#1E342A]/12 text-[#1F2421] placeholder:text-[#8E9691] focus:outline-none focus:border-[#1E4D3B]/50"
                  />
                </label>
              </div>
            </div>

            {/* Persistent 7-Section Fold-Habit Control Strip */}
            <div className="pt-2.5 border-t border-[#1E342A]/[0.06] flex flex-wrap items-center justify-between gap-2.5 text-[12px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[#535C56] mr-1 whitespace-nowrap">
                  卡片展开模块 ({expandedSectionCount}/7)：
                </span>
                {DICTIONARY_SECTION_META.map((sec) => {
                  const isOpen = prefs.sections[sec.key];
                  return (
                    <button
                      key={sec.key}
                      type="button"
                      onClick={() => onToggleSectionFold(sec.key)}
                      aria-pressed={isOpen}
                      className={`px-2 py-0.5 rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                        isOpen
                          ? 'bg-[#EAF3EE] border-[#1E4D3B]/30 text-[#1E4D3B] font-semibold'
                          : 'bg-[#FAF8F3] border-[#1E342A]/10 text-[#7B847E] hover:text-[#1F2421]'
                      }`}
                      title={`点击${isOpen ? '折叠' : '展开'}「${sec.label}」（自动记忆习惯）`}
                    >
                      {sec.shortLabel}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-3 text-[11.5px] text-[#535C56] shrink-0">
                <button
                  type="button"
                  onClick={handleExpandAllSections}
                  className="hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap"
                >
                  全部展开
                </button>
                <button
                  type="button"
                  onClick={handleCompactSections}
                  className="hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap"
                >
                  仅看中释
                </button>
                <span className="hidden md:inline text-[#7B847E]">
                  已自动记忆折叠偏好
                </span>
              </div>
            </div>
          </div>

          {/* Quiet Data Transfer & Status Hairline Strip */}
          <div
            ref={wordListTopRef}
            className="px-5 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3 text-[12px] text-[#535C56] bg-[#FAF8F3]"
          >
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <span className="tabular-nums">
                {pagination.totalPages > 1
                  ? `第 ${pagination.page} / ${pagination.totalPages} 页 · 共 ${pagination.totalFiltered.toLocaleString()} 条`
                  : `当前显示 ${pagination.totalFiltered.toLocaleString()} 条`}
              </span>
              {loopActive && loopWord && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#1E4D3B] font-semibold">
                    正在磨耳朵朗读：{loopWord}
                  </span>
                </>
              )}
              {notice && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#1E4D3B] font-medium">{notice}</span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3.5">
              <button
                type="button"
                onClick={() => handleExport('anki-csv')}
                className="inline-flex items-center gap-1 hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Anki CSV</span>
              </button>
              <button
                type="button"
                onClick={() => handleExport('anki-tsv')}
                className="hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap"
              >
                Anki TSV
              </button>
              <button
                type="button"
                onClick={() => handleExport('markdown')}
                className="hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap"
              >
                Markdown
              </button>
              <button
                type="button"
                onClick={() => handleExport('json')}
                className="hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap"
              >
                JSON
              </button>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap"
                title="支持导入 Lumina JSON、ECDICT 标准 CSV 或每行一词的 TXT 词表"
              >
                <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                <span>导入词表</span>
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,.csv,.txt,application/json,text/csv,text/plain"
                onChange={handleImportFile}
                className="hidden"
              />
            </div>
          </div>

          {/* STRIP 4: Bright Pure-White Information Cards on Warm Paper Ivory Canvas */}
          {loadingBook ? (
            <div className="px-6 py-14 text-center text-[13px] text-[#535C56] bg-[#F6F2E9]/70">
              正在从本地 SQLite 词库加载「{activeBook?.name || '词本'}」…
            </div>
          ) : filteredEntries.length === 0 ? (
            <div className="px-6 py-16 text-center space-y-3 bg-[#F6F2E9]/70">
              <p className="text-[15px] font-semibold text-[#1F2421]">
                {entries.length === 0
                  ? `「${activeBook?.name || '当前词本'}」还没有收录词条`
                  : '没有匹配当前筛选条件的词条'}
              </p>
              <p className="text-[13px] text-[#535C56] max-w-md mx-auto leading-relaxed">
                {entries.length === 0
                  ? '你可以在上方划词体验区、双语文档阅读器或 ECDICT 词典速查中一键收录单词，或直接导入 JSON / ECDICT CSV / TXT 词表。'
                  : '尝试切换章节、状态标签或清空关键词，即可查看词本内全部词条。'}
              </p>
              <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                {entries.length === 0 ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdatePrefs({ dictLookupCollapsed: false });
                        lookupSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                      }}
                      className="h-9 px-4 rounded-xl inline-flex items-center gap-1.5 text-[13px] font-medium bg-white hover:bg-[#EAF3EE] hover:text-[#1E4D3B] text-[#1F2421] border border-[#1E342A]/12 cursor-pointer"
                    >
                      <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>从词典检索添加</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="h-9 px-4 rounded-xl inline-flex items-center gap-1.5 text-[13px] font-medium bg-white hover:bg-[#EAF3EE] hover:text-[#1E4D3B] text-[#1F2421] border border-[#1E342A]/12 cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>导入 JSON / CSV / TXT</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      setFilter('all');
                      setSelectedChapter('all');
                      setSearch('');
                      setDebouncedSearch('');
                      setPage(1);
                    }}
                    className="h-8 px-3.5 rounded-xl text-[12.5px] font-medium bg-white hover:bg-[#EAF3EE] text-[#1E4D3B] border border-[#1E342A]/12 cursor-pointer"
                  >
                    重置筛选条件
                  </button>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="p-4 sm:p-5 space-y-3 bg-[#F6F2E9]/75">
                {filteredEntries.map((entry) => (
                  <DictionaryEntryCard
                    key={`${entry.bookId}:${entry.word}`}
                    mode="book"
                    entry={entry}
                    books={books}
                    activeBookId={activeBook?.id || activeBookId}
                    sectionPrefs={prefs.sections}
                    onToggleSection={onToggleSectionFold}
                    onSpeakText={onSpeakText}
                    speakingKey={speakingKey}
                    isLoopingThis={loopActive && loopWord === entry.word}
                    onJumpLookupWord={handleJumpLookupWord}
                    onSetStatus={(word, status) => void onSetStatus(word, status)}
                    onUpdateTags={(word, tags) => void onUpdateTags(word, tags)}
                    onUpdateNote={(word, note) => void onUpdateNote(word, note)}
                    onDeleteFromBook={(word) => void onDeleteEntry(word)}
                    onCopyOrMoveWord={async (word, toBookId, move) => {
                      await onCopyOrMoveWord(word, toBookId, move);
                      const targetName = books.find((b) => b.id === toBookId)?.name || '目标词本';
                      showNotice(
                        move
                          ? `已将「${word}」移动到「${targetName}」`
                          : `已将「${word}」复制到「${targetName}」`,
                      );
                    }}
                  />
                ))}
              </div>

              {pagination.totalPages > 1 && (
                <div className="px-5 sm:px-6 py-3.5 flex flex-wrap items-center justify-between gap-3 border-t border-[#1E342A]/10 bg-[#FAF8F3] text-[12.5px]">
                  <span className="text-[#535C56] tabular-nums">
                    第 {pagination.page} / {pagination.totalPages} 页 · 共 {pagination.totalFiltered.toLocaleString()} 个词条（每页 {pagination.pageSize} 词）
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={pagination.page <= 1}
                      onClick={() => {
                        setPage((p) => Math.max(1, p - 1));
                        wordListTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                      }}
                      className="h-8 px-3.5 rounded-xl text-[12px] font-medium bg-white hover:bg-[#EAF3EE] hover:text-[#1E4D3B] text-[#1F2421] border border-[#1E342A]/12 disabled:opacity-40 cursor-pointer"
                    >
                      上一页
                    </button>
                    <button
                      type="button"
                      disabled={pagination.page >= pagination.totalPages}
                      onClick={() => {
                        setPage((p) => Math.min(pagination.totalPages, p + 1));
                        wordListTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                      }}
                      className="h-8 px-3.5 rounded-xl text-[12px] font-medium bg-white hover:bg-[#EAF3EE] hover:text-[#1E4D3B] text-[#1F2421] border border-[#1E342A]/12 disabled:opacity-40 cursor-pointer"
                    >
                      下一页
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Create / Edit Wordbook Modal (Warm Bookish Ivory) */}
      {bookModalMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#1F2421]/30 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label={bookModalMode === 'create' ? '新建单词本' : '编辑单词本'}
          onClick={() => setBookModalMode(null)}
        >
          <form
            onSubmit={handleSaveBookModal}
            className="w-full max-w-[460px] rounded-[24px] bg-[#FBF9F4] border border-[#1E342A]/12 shadow-[0_24px_60px_-20px_rgba(24,38,30,0.28)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 bg-white border-b border-[#1E342A]/10 flex items-center justify-between">
              <h3 className="font-display text-[17px] font-semibold text-[#1F2421]">
                {bookModalMode === 'create' ? '新建自定义单词本' : '编辑单词本信息'}
              </h3>
              <button
                type="button"
                onClick={() => setBookModalMode(null)}
                className="p-1.5 rounded-lg text-[#7B847E] hover:text-[#1F2421] cursor-pointer"
                aria-label="关闭窗口"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="px-6 py-5 space-y-4">
              <label className="block space-y-1.5">
                <span className="text-[12.5px] font-semibold text-[#48524C]">
                  词本名称
                </span>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={48}
                  value={bookNameDraft}
                  onChange={(e) => setBookNameDraft(e.target.value)}
                  placeholder="例如：计算机论文精读词本 / 雅思口语高频词"
                  className="w-full h-10 px-3 rounded-xl text-[13.5px] bg-white border border-[#1E342A]/15 text-[#1F2421] placeholder:text-[#8E9691] focus:outline-none focus:border-[#1E4D3B]"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-[12.5px] font-semibold text-[#48524C]">
                  所属分类
                </span>
                <select
                  value={bookCategoryDraft}
                  onChange={(e) => setBookCategoryDraft(e.target.value as WordbookCategory)}
                  className="w-full h-10 px-3 rounded-xl text-[13.5px] bg-white border border-[#1E342A]/15 text-[#1F2421] focus:outline-none focus:border-[#1E4D3B] cursor-pointer"
                >
                  {WORDBOOK_CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1.5">
                <span className="text-[12.5px] font-semibold text-[#48524C]">
                  词本简介（可选）
                </span>
                <textarea
                  rows={2}
                  maxLength={160}
                  value={bookDescDraft}
                  onChange={(e) => setBookDescDraft(e.target.value)}
                  placeholder="记录适用考试、学习目标或词汇来源…"
                  className="w-full px-3 py-2 rounded-xl text-[13px] bg-white border border-[#1E342A]/15 text-[#1F2421] placeholder:text-[#8E9691] focus:outline-none focus:border-[#1E4D3B] resize-none"
                />
              </label>
            </div>

            <div className="px-6 py-4 bg-white border-t border-[#1E342A]/10 flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setBookModalMode(null)}
                className="h-9 px-4 rounded-xl text-[13px] font-medium bg-[#F6F2E9] hover:bg-[#EFE9DC] text-[#1F2421] cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={bookSaving || !bookNameDraft.trim()}
                className="h-9 px-5 rounded-xl text-[13px] font-semibold bg-[#1E4D3B] hover:bg-[#163B2D] disabled:opacity-45 text-white cursor-pointer"
              >
                {bookSaving ? '保存中…' : bookModalMode === 'create' ? '创建词本' : '保存修改'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Full-Screen 4-Mode Warm Ivory Study Workbench */}
      <VocabStudyWorkbench
        open={reviewOpen}
        books={books}
        initialBookId={activeBook?.id || activeBookId}
        initialChapter={selectedChapter}
        initialChapters={chapters}
        onClose={() => setReviewOpen(false)}
        onGradeWord={onGradeEntry}
        onSpeakText={onSpeakText}
        speakingKey={speakingKey}
        onDailyStatsChange={setDailyStats}
      />

      {vocabSelTrigger && onTriggerTranslate && (
        <button
          type="button"
          data-lumina-vocab-trigger="1"
          aria-label="划词翻译所选内容"
          title="点击翻译所选内容"
          onMouseDown={(ev) => {
            ev.preventDefault();
            ev.stopPropagation();
          }}
          onClick={(ev) => {
            ev.stopPropagation();
            const current = vocabSelTrigger;
            setVocabSelTrigger(null);
            onTriggerTranslate(
              current.text,
              { x: current.x, y: current.y },
              { contextSentence: current.contextSentence, sourceTitle: 'Lumina 单词本' },
            );
          }}
          style={{ left: `${vocabSelTrigger.x}px`, top: `${vocabSelTrigger.y}px` }}
          className="fixed z-50 w-8 h-8 rounded-full bg-white border border-[#1E342A]/15 flex items-center justify-center text-[#1E4D3B] shadow-[0_6px_18px_-4px_rgba(24,38,30,0.22)] cursor-pointer hover:scale-105 transition-transform"
        >
          <Sparkles className="w-3.5 h-3.5" />
        </button>
      )}
    </section>
  );
};
