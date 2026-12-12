import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Download,
  FileText,
  FolderOpen,
  Languages,
  Loader2,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import '../../index.css';
import { LUMINA_DEFAULTS, LUMINA_PROVIDERS } from '../../shared/config/index.ts';
import { deleteDocument, listDocuments, saveDocument } from '../../shared/db/index.ts';
import { sendLuminaMessage } from '../../shared/messaging/index.ts';
import type {
  DocParagraph,
  DocumentRecord,
  LuminaSettings,
  ProviderId,
} from '../../shared/types/index.ts';
import { SpeakButton } from '../ui/SpeakButton.tsx';
import {
  exportBilingualMarkdown,
  parsePlainTextDocument,
  parseUploadedDocument,
} from './parser.ts';
import { ViewportPriorityQueue } from './priorityQueue.ts';

const SAMPLE_ACADEMIC_TEXT = `# Attention Is All You Need (Excerpt)

The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. The best performing models also connect the encoder and decoder through an attention mechanism. We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely.

Experiments on two machine translation tasks show these models to be superior in quality while being more parallelizable and requiring significantly less time to train. Our model achieves 28.4 BLEU on the WMT 2014 English-to-German translation task, improving over the existing best results, including ensembles, by over 2 BLEU.

## 1. Background

The goal of reducing sequential computation also forms the foundation of the Extended Neural GPU, ByteNet and ConvS2S, all of which use convolutional neural networks as basic building block, computing hidden representations in parallel for all input and output positions. In these models, the number of operations required to relate signals from two arbitrary input or output positions grows in the distance between positions.`;

interface ParagraphRowProps {
  paragraph: DocParagraph;
  translations: Record<string, string>;
  onTranslateOne: (paragraph: DocParagraph) => void;
  registerRowEl: (id: string, el: HTMLDivElement | null) => void;
}

/**
 * Isolated memoized paragraph row — zero parent hover state (Lesson 02).
 * Hover highlights are applied via delegated DOM class toggling on the list container.
 */
const ParagraphRow = React.memo<ParagraphRowProps>(
  ({ paragraph, translations, onTranslateOne, registerRowEl }) => {
    const hasTranslation = paragraph.sentences.some((s) => Boolean(translations[s.id]));
    const isHeading = paragraph.kind === 'heading';

    return (
      <div
        ref={(el) => registerRowEl(paragraph.id, el)}
        data-paragraph-id={paragraph.id}
        className="grid grid-cols-1 md:grid-cols-2 gap-6 py-4 border-b border-slate-200/70 dark:border-slate-800/80"
      >
        {/* Source column */}
        <div className="space-y-1.5">
          <div className={isHeading ? 'font-editorial text-lg font-semibold leading-snug' : 'text-[15px] leading-relaxed text-slate-900 dark:text-slate-100'}>
            {paragraph.sentences.map((s) => (
              <span
                key={s.id}
                data-sentence-id={s.id}
                className="transition-colors duration-100 px-0.5 cursor-text"
              >
                {s.text}{' '}
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            {paragraph.pageNumber ? <span>第 {paragraph.pageNumber} 页</span> : null}
            <SpeakButton text={paragraph.text} lang="en-US" title="朗读该段" />
          </div>
        </div>

        {/* Translation column */}
        <div className="space-y-1.5">
          {hasTranslation ? (
            <div className={isHeading ? 'font-editorial text-lg font-semibold leading-snug text-sky-900 dark:text-sky-200' : 'text-[15px] leading-relaxed text-slate-700 dark:text-slate-300'}>
              {paragraph.sentences.map((s) => (
                <span
                  key={s.id}
                  data-sentence-id={s.id}
                  className="transition-colors duration-100 px-0.5"
                >
                  {translations[s.id] || ''}{' '}
                </span>
              ))}
            </div>
          ) : (
            <div className="flex items-center justify-between text-xs text-slate-400 py-1">
              <span>待翻译段落</span>
              <button
                type="button"
                onClick={() => onTranslateOne(paragraph)}
                className="text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
              >
                翻译此段
              </button>
            </div>
          )}
        </div>
      </div>
    );
  },
);
ParagraphRow.displayName = 'ParagraphRow';

const ESTIMATED_ROW_HEIGHT = 148;
const OVERSCAN_ROWS = 6;

export const ReaderApp: React.FC = () => {
  const [settings, setSettings] = useState<LuminaSettings>(LUMINA_DEFAULTS);
  const [provider, setProvider] = useState<ProviderId>(LUMINA_DEFAULTS.provider);
  const [shelf, setShelf] = useState<DocumentRecord[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null);
  const [parsingText, setParsingText] = useState('');
  const [errorText, setErrorText] = useState('');
  const [translating, setTranslating] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [showShelf, setShowShelf] = useState(true);

  // Virtualized scroll window state
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(800);
  const heightMapRef = useRef<Map<string, number>>(new Map());
  const visibleParagraphsRef = useRef<Set<string>>(new Set());
  const queueRef = useRef<ViewportPriorityQueue | null>(null);
  const rowObserverRef = useRef<IntersectionObserver | null>(null);
  const rowElementsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastHoveredSentenceRef = useRef<string | null>(null);

  const loadShelf = useCallback(async () => {
    const docs = await listDocuments();
    setShelf(docs);
  }, []);

  useEffect(() => {
    void sendLuminaMessage<LuminaSettings>({ type: 'LUMINA_GET_SETTINGS' }).then((res) => {
      if (res.ok && res.data) {
        setSettings(res.data);
        setProvider(res.data.provider);
      }
    });
    void loadShelf();
  }, [loadShelf]);

  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const pId = (entry.target as HTMLElement).dataset.paragraphId;
          if (!pId) continue;
          if (entry.isIntersecting) visibleParagraphsRef.current.add(pId);
          else visibleParagraphsRef.current.delete(pId);
        }
        queueRef.current?.setVisibleParagraphs(visibleParagraphsRef.current);
      },
      { rootMargin: '600px 0px' },
    );
    rowObserverRef.current = observer;
    return () => observer.disconnect();
  }, []);

  const registerRowEl = useCallback((id: string, el: HTMLDivElement | null) => {
    const prev = rowElementsRef.current.get(id);
    if (prev && prev !== el) {
      rowObserverRef.current?.unobserve(prev);
    }
    if (el) {
      rowElementsRef.current.set(id, el);
      rowObserverRef.current?.observe(el);
      const h = el.getBoundingClientRect().height;
      if (h > 40) heightMapRef.current.set(id, h);
    } else {
      rowElementsRef.current.delete(id);
    }
  }, []);

  // Delegated zero-re-render hover synchronization between source & translated sentences (Lesson 02)
  const handleListPointerOver = (e: React.PointerEvent<HTMLDivElement>) => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-sentence-id]');
    const sid = target?.dataset.sentenceId || null;
    if (sid === lastHoveredSentenceRef.current) return;
    const container = scrollContainerRef.current;
    if (!container) return;
    if (lastHoveredSentenceRef.current) {
      container
        .querySelectorAll(`[data-sentence-id="${lastHoveredSentenceRef.current}"]`)
        .forEach((el) => el.classList.remove('is-hovered'));
    }
    lastHoveredSentenceRef.current = sid;
    if (sid) {
      container
        .querySelectorAll(`[data-sentence-id="${sid}"]`)
        .forEach((el) => el.classList.add('is-hovered'));
    }
  };

  const handleListPointerLeave = () => {
    if (!lastHoveredSentenceRef.current || !scrollContainerRef.current) return;
    scrollContainerRef.current
      .querySelectorAll(`[data-sentence-id="${lastHoveredSentenceRef.current}"]`)
      .forEach((el) => el.classList.remove('is-hovered'));
    lastHoveredSentenceRef.current = null;
  };

  const openDocument = async (doc: DocumentRecord) => {
    queueRef.current?.stop();
    setTranslating(false);
    setErrorText('');
    heightMapRef.current.clear();
    setActiveDoc(doc);
    await saveDocument(doc);
    await loadShelf();
    requestAnimationFrame(() => {
      if (scrollContainerRef.current) {
        scrollContainerRef.current.scrollTop = doc.scrollPosition || 0;
        setScrollTop(doc.scrollPosition || 0);
        setViewportHeight(scrollContainerRef.current.clientHeight || 800);
      }
    });
  };

  const handleFileUpload = async (file: File) => {
    setErrorText('');
    setParsingText(`正在解析 ${file.name}…`);
    try {
      const parsed = await parseUploadedDocument(file, (page, total) => {
        setParsingText(`双栏版面分析与提取中 (${page}/${total} 页)…`);
      });
      await openDocument(parsed);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : '文档解析失败');
    } finally {
      setParsingText('');
    }
  };

  const handleLoadSample = async () => {
    const sample = parsePlainTextDocument(SAMPLE_ACADEMIC_TEXT, 'Attention-Is-All-You-Need-Excerpt.md');
    await openDocument(sample);
  };

  const persistTranslationPatch = useCallback((patch: Record<string, string>) => {
    setActiveDoc((prev) => {
      if (!prev) return prev;
      const updated: DocumentRecord = {
        ...prev,
        translations: { ...prev.translations, ...patch },
        updatedAt: Date.now(),
      };
      void saveDocument(updated);
      return updated;
    });
  }, []);

  const translateSingleParagraph = useCallback(
    async (p: DocParagraph) => {
      const res = await sendLuminaMessage<string[]>({
        type: 'LUMINA_TRANSLATE_BATCH',
        payload: {
          texts: p.sentences.map((s) => s.text),
          provider,
          targetLang: settings.targetLang,
        },
      });
      if (res.ok && Array.isArray(res.data)) {
        const patch: Record<string, string> = {};
        p.sentences.forEach((s, idx) => {
          if (res.data?.[idx]) patch[s.id] = res.data[idx];
        });
        persistTranslationPatch(patch);
      }
    },
    [provider, settings.targetLang, persistTranslationPatch],
  );

  const startFullTranslation = () => {
    if (!activeDoc) return;
    queueRef.current?.stop();

    const untranslated = activeDoc.paragraphs.filter((p) =>
      p.sentences.some((s) => !activeDoc.translations[s.id]),
    );
    if (untranslated.length === 0) return;

    const isFree = provider === 'bing' || provider === 'google';
    const queue = new ViewportPriorityQueue({
      concurrency: isFree ? 4 : 3,
      executor: async (texts) => {
        const res = await sendLuminaMessage<string[]>({
          type: 'LUMINA_TRANSLATE_BATCH',
          payload: { texts, provider, targetLang: settings.targetLang },
        });
        if (!res.ok || !Array.isArray(res.data)) {
          throw new Error(res.error || '翻译失败');
        }
        return res.data;
      },
      onParagraphDone: (_pId, patch) => {
        persistTranslationPatch(patch);
      },
      onProgress: (done, total) => {
        setProgress({ done, total });
        if (done >= total) setTranslating(false);
      },
    });

    queue.setVisibleParagraphs(visibleParagraphsRef.current);
    queueRef.current = queue;
    setTranslating(true);
    queue.enqueue(
      untranslated.map((p) => ({
        paragraphId: p.id,
        texts: p.sentences.map((s) => s.text),
        sentenceIds: p.sentences.map((s) => s.id),
      })),
    );
  };

  const stopTranslation = () => {
    queueRef.current?.stop();
    setTranslating(false);
  };

  const handleExportMd = () => {
    if (!activeDoc) return;
    const md = exportBilingualMarkdown(activeDoc);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeDoc.fileName.replace(/\.[^.]+$/, '')}-bilingual.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Virtual window computation
  const virtualSlice = useMemo(() => {
    if (!activeDoc) return { startIdx: 0, endIdx: 0, topSpacer: 0, bottomSpacer: 0, items: [] as DocParagraph[] };
    const list = activeDoc.paragraphs;
    if (list.length <= 30) {
      return { startIdx: 0, endIdx: list.length, topSpacer: 0, bottomSpacer: 0, items: list };
    }
    const offsets: number[] = new Array(list.length + 1);
    offsets[0] = 0;
    for (let i = 0; i < list.length; i++) {
      const h = heightMapRef.current.get(list[i].id) || ESTIMATED_ROW_HEIGHT;
      offsets[i + 1] = offsets[i] + h;
    }
    const totalHeight = offsets[list.length];

    let startIdx = 0;
    while (startIdx < list.length && offsets[startIdx + 1] < scrollTop) startIdx++;
    startIdx = Math.max(0, startIdx - OVERSCAN_ROWS);

    let endIdx = startIdx;
    while (endIdx < list.length && offsets[endIdx] < scrollTop + viewportHeight) endIdx++;
    endIdx = Math.min(list.length, endIdx + OVERSCAN_ROWS);

    return {
      startIdx,
      endIdx,
      topSpacer: offsets[startIdx],
      bottomSpacer: Math.max(0, totalHeight - offsets[endIdx]),
      items: list.slice(startIdx, endIdx),
    };
  }, [activeDoc, scrollTop, viewportHeight]);

  return (
    <div className="h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 overflow-hidden">
      {/* 3-Zone Top Bar */}
      <header className="bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-6 py-3.5 flex items-center justify-between gap-8 shrink-0">
        <a
          href="./reader.html"
          className="font-editorial text-lg font-semibold tracking-tight whitespace-nowrap shrink-0"
        >
          Lumina 双语精读器
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
          <button
            type="button"
            onClick={() => setShowShelf((s) => !s)}
            className="hover:text-sky-600 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {showShelf ? '收起书架' : '历史书架'}
          </button>
          <a href="./vocab.html" className="hover:text-sky-600 whitespace-nowrap shrink-0">生词本</a>
          <a href="./options.html" className="hover:text-sky-600 whitespace-nowrap shrink-0">设置中心</a>
        </nav>

        <label className="inline-flex items-center gap-2 rounded-lg bg-sky-600 hover:bg-sky-700 px-4 py-2 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer">
          <Upload className="w-3.5 h-3.5" />
          <span>导入 PDF / Word / TXT</span>
          <input
            type="file"
            accept=".pdf,.docx,.txt,.md"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFileUpload(f);
              e.target.value = '';
            }}
            className="hidden"
          />
        </label>
      </header>

      <div className="flex-1 flex min-h-0">
        {/* Local IndexedDB Document Bookshelf */}
        {showShelf && (
          <aside className="w-64 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-col shrink-0">
            <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">本地历史书架 ({shelf.length})</span>
              <button
                type="button"
                onClick={() => void handleLoadSample()}
                className="text-xs text-sky-600 hover:underline cursor-pointer"
              >
                载入论文示例
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/80">
              {shelf.length === 0 ? (
                <div className="p-5 text-xs text-slate-400 leading-relaxed">
                  导入 PDF 论文、Word 或 Markdown 文档后将自动保存在本地 IndexedDB，下次打开秒级续读。
                </div>
              ) : (
                shelf.map((doc) => {
                  const translatedCount = Object.keys(doc.translations || {}).length;
                  return (
                    <div
                      key={doc.docId}
                      onClick={() => void openDocument(doc)}
                      className={`px-4 py-3 hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer transition-colors ${
                        activeDoc?.docId === doc.docId ? 'bg-sky-50/70 dark:bg-sky-950/30' : ''
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-xs font-medium truncate">{doc.fileName}</span>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void deleteDocument(doc.docId).then(() => {
                              if (activeDoc?.docId === doc.docId) setActiveDoc(null);
                              return loadShelf();
                            });
                          }}
                          className="text-slate-400 hover:text-red-500 shrink-0 cursor-pointer"
                          title="从书架删除"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="text-[11px] font-mono-num text-slate-400 mt-1">
                        {doc.pageCount} 页 · 已译 {translatedCount}/{doc.sentenceCount} 句
                      </p>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* Main Bilingual Workspace */}
        <main className="flex-1 flex flex-col min-w-0">
          {activeDoc ? (
            <>
              {/* Workspace Toolbar */}
              <div className="px-6 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="min-w-0">
                  <p className="text-sm font-semibold truncate">{activeDoc.fileName}</p>
                  <p className="text-xs font-mono-num text-slate-500">
                    {activeDoc.pageCount} 页 · {activeDoc.paragraphs.length} 段 · 视口优先调度队列
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={provider}
                    onChange={(e) => setProvider(e.target.value as ProviderId)}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    {LUMINA_PROVIDERS.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>

                  {translating ? (
                    <button
                      type="button"
                      onClick={stopTranslation}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 text-red-600 px-3 py-1.5 text-xs font-medium cursor-pointer"
                    >
                      <Square className="w-3 h-3" />
                      <span>
                        停止 ({progress.done}/{progress.total})
                      </span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={startFullTranslation}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 dark:bg-sky-600 text-white px-3.5 py-1.5 text-xs font-medium cursor-pointer"
                    >
                      <Languages className="w-3.5 h-3.5" />
                      <span>全文双语翻译</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleExportMd}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3 py-1.5 text-xs font-medium hover:border-sky-600 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出 Markdown</span>
                  </button>
                </div>
              </div>

              {/* Virtualized Dual-Column Bilingual Stage */}
              <div
                ref={scrollContainerRef}
                onScroll={(e) => {
                  const el = e.currentTarget;
                  setScrollTop(el.scrollTop);
                  setViewportHeight(el.clientHeight);
                }}
                onPointerOver={handleListPointerOver}
                onPointerLeave={handleListPointerLeave}
                className="flex-1 overflow-y-auto px-6 py-4 lumina-reader-list"
              >
                <div className="max-w-5xl mx-auto">
                  {virtualSlice.topSpacer > 0 && <div style={{ height: virtualSlice.topSpacer }} />}
                  {virtualSlice.items.map((p) => (
                    <ParagraphRow
                      key={p.id}
                      paragraph={p}
                      translations={activeDoc.translations}
                      onTranslateOne={(para) => void translateSingleParagraph(para)}
                      registerRowEl={registerRowEl}
                    />
                  ))}
                  {virtualSlice.bottomSpacer > 0 && <div style={{ height: virtualSlice.bottomSpacer }} />}
                </div>
              </div>
            </>
          ) : (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const f = e.dataTransfer.files?.[0];
                if (f) void handleFileUpload(f);
              }}
              className="flex-1 flex items-center justify-center p-8"
            >
              <div className="max-w-lg w-full rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 p-10 text-center space-y-4">
                {parsingText ? (
                  <>
                    <Loader2 className="w-8 h-8 animate-spin text-sky-600 mx-auto" />
                    <p className="text-sm font-medium">{parsingText}</p>
                  </>
                ) : (
                  <>
                    <FolderOpen className="w-9 h-9 text-sky-600 mx-auto" />
                    <h1 className="font-editorial text-2xl font-semibold">
                      双栏学术 PDF 智能重排与双语精读
                    </h1>
                    <p className="text-sm text-slate-500 dark:text-slate-400 leading-relaxed">
                      自动识别 arXiv / IEEE 双栏沟槽并按左栏→右栏正确重排，过滤页眉页脚，支持百页长文档虚拟滚动、视口优先翻译队列与 Markdown 导出。
                    </p>
                    {errorText && <p className="text-xs text-red-600">{errorText}</p>}
                    <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                      <label className="inline-flex items-center gap-2 rounded-lg bg-sky-600 hover:bg-sky-700 px-4 py-2.5 text-xs font-medium text-white cursor-pointer">
                        <Upload className="w-4 h-4" />
                        <span>选择或拖拽文件 (.pdf / .docx / .txt)</span>
                        <input
                          type="file"
                          accept=".pdf,.docx,.txt,.md"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) void handleFileUpload(f);
                            e.target.value = '';
                          }}
                          className="hidden"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() => void handleLoadSample()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs font-medium hover:border-sky-600 cursor-pointer"
                      >
                        <FileText className="w-4 h-4" />
                        <span>打开示例论文</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <ReaderApp />
    </React.StrictMode>,
  );
}
