import React, { useEffect, useState } from 'react';
import {
  BookPlus,
  Check,
  ChevronDown,
  ExternalLink,
  FolderInput,
  Plus,
  RotateCcw,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import {
  parseDefinitionLines,
  parseEcdictExchange,
  parseEcdictTags,
  type BookWordEntry,
  type DictionarySectionFoldPrefs,
  type DictionarySectionKey,
  type DictionaryWord,
  type WordbookSummary,
} from '../lib/vocabPrefs';

interface DictionaryEntryCardProps {
  mode: 'book' | 'lookup';
  entry?: BookWordEntry;
  dictWord?: DictionaryWord;
  books: WordbookSummary[];
  activeBookId: string;
  sectionPrefs: DictionarySectionFoldPrefs;
  onToggleSection: (key: DictionarySectionKey) => void;
  onSpeakText: (text: string, lang: string, key?: string) => Promise<void> | void;
  speakingKey: string | null;
  isLoopingThis?: boolean;
  onJumpLookupWord?: (word: string) => void;
  // Book-mode actions
  onSetStatus?: (word: string, status: 'new' | 'learning' | 'mastered') => void;
  onUpdateTags?: (word: string, tags: string[]) => void;
  onUpdateNote?: (word: string, note: string) => void;
  onDeleteFromBook?: (word: string) => void;
  onCopyOrMoveWord?: (word: string, toBookId: string, move: boolean) => void;
  // Lookup-mode actions
  onAddToBook?: (word: DictionaryWord, targetBookId: string) => void;
}

const STATUS_LABELS: Record<'new' | 'learning' | 'mastered', string> = {
  new: '新词',
  learning: '复习中',
  mastered: '已掌握',
};

function renderHighlightedSentence(sentence: string, word: string) {
  if (!sentence || !word) return sentence;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escaped})`, 'gi');
  const parts = sentence.split(re);
  if (parts.length <= 1) return sentence;
  const lower = word.toLowerCase();
  return parts.map((part, idx) =>
    part.toLowerCase() === lower ? (
      <mark
        key={idx}
        className="bg-transparent text-[#1E4D3B] font-semibold underline decoration-[#1E4D3B]/40 decoration-dashed underline-offset-4"
      >
        {part}
      </mark>
    ) : (
      <span key={idx}>{part}</span>
    ),
  );
}

function safeExternalHref(url?: string): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function CollapsibleDictSection({
  title,
  summaryHint,
  isOpen,
  onToggle,
  children,
}: {
  title: string;
  summaryHint?: string;
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="pt-2">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isOpen}
        className="group w-full flex items-center justify-between gap-2 py-1 text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1E4D3B]/35 rounded-md"
      >
        <span className="flex items-center gap-2 min-w-0">
          <ChevronDown
            className={`w-3.5 h-3.5 text-[#7B847E] group-hover:text-[#1E4D3B] transition-transform duration-200 shrink-0 ${
              isOpen ? 'rotate-0' : '-rotate-90'
            }`}
            aria-hidden="true"
          />
          <span className="text-[11.5px] font-semibold text-[#535C56] group-hover:text-[#1F2421] transition-colors whitespace-nowrap shrink-0">
            {title}
          </span>
          {!isOpen && summaryHint && (
            <span className="text-[12px] text-[#7B847E] truncate">
              {summaryHint}
            </span>
          )}
        </span>
        <span className="text-[11px] text-[#7B847E] group-hover:text-[#1E4D3B] transition-colors whitespace-nowrap shrink-0">
          {isOpen ? '收起' : '展开'}
        </span>
      </button>

      <div className={`gm-collapse-grid ${isOpen ? 'is-open' : ''}`}>
        <div className="gm-collapse-inner">
          <div className="pl-5 pt-1.5 pb-1">{children}</div>
        </div>
      </div>
    </div>
  );
}

export const DictionaryEntryCard = React.memo(function DictionaryEntryCard({
  mode,
  entry,
  dictWord,
  books,
  activeBookId,
  sectionPrefs,
  onToggleSection,
  onSpeakText,
  speakingKey,
  isLoopingThis = false,
  onJumpLookupWord,
  onSetStatus,
  onUpdateTags,
  onUpdateNote,
  onDeleteFromBook,
  onCopyOrMoveWord,
  onAddToBook,
}: DictionaryEntryCardProps) {
  const data = entry || dictWord;
  const [tagDraftOpen, setTagDraftOpen] = useState(false);
  const [tagDraftValue, setTagDraftValue] = useState('');
  const [noteDraft, setNoteDraft] = useState<string | null>(null);
  const [transferOpen, setTransferOpen] = useState(false);
  const [targetAddBookId, setTargetAddBookId] = useState<string>(activeBookId);

  useEffect(() => {
    if (books.some((b) => b.id === activeBookId)) {
      setTargetAddBookId(activeBookId);
    } else if (books.length > 0 && !books.some((b) => b.id === targetAddBookId)) {
      setTargetAddBookId(books[0].id);
    }
  }, [activeBookId, books, targetAddBookId]);

  if (!data) return null;

  const word = data.word;
  const wordKey = word.toLowerCase();
  const phoneticUs = data.phoneticUs || data.phonetic || '';
  const phoneticUk = data.phoneticUk || '';
  const zhLines = parseDefinitionLines(data.translation);
  const enLines = parseDefinitionLines(data.definition);
  const exchanges = parseEcdictExchange(data.exchange);
  const examTags = parseEcdictTags(data.tag);
  const hasFreqData =
    examTags.length > 0 || data.bnc > 0 || data.frq > 0 || data.collins > 0 || data.oxford === 1;
  const hasEtymology = Boolean(
    data.etymologySummary || data.etymologyMnemonic || (data.cognates && data.cognates.length > 0),
  );
  const examples = data.examples || [];
  const inBookIds = data.inBookIds || [];
  const otherBooks = books.filter((b) => inBookIds.includes(b.id) && b.id !== activeBookId);

  const isSpeakingWord = speakingKey === `vocab-word-${wordKey}` || isLoopingThis;
  const isSpeakingUk = speakingKey === `vocab-uk-${wordKey}`;

  const commitAddTag = () => {
    const raw = tagDraftValue.trim();
    setTagDraftOpen(false);
    setTagDraftValue('');
    if (!raw || !entry || !onUpdateTags) return;
    onUpdateTags(entry.word, [...(entry.tags || []), raw]);
  };

  const commitNote = () => {
    if (noteDraft === null || !entry || !onUpdateNote) return;
    const cleaned = noteDraft.trim();
    setNoteDraft(null);
    if (cleaned !== (entry.userNote || '')) {
      onUpdateNote(entry.word, cleaned);
    }
  };

  const href = entry ? safeExternalHref(entry.sourceUrl) : null;
  const domainLabel = entry ? entry.sourceTitle || entry.sourceDomain || '' : '';

  return (
    <article
      className={`rounded-2xl border px-5 sm:px-6 py-4.5 transition-all ${
        isLoopingThis
          ? 'bg-[#EAF3EE]/70 border-[#1E4D3B]/35 shadow-[0_4px_16px_-6px_rgba(30,77,59,0.16)]'
          : 'bg-white border-[#1E342A]/10 shadow-[0_2px_10px_-4px_rgba(24,38,30,0.06)] hover:border-[#1E4D3B]/25'
      }`}
    >
      {/* Headword + Dual IPA Audio + Part of Speech + Right Controls */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-w-0">
          <h3 className="font-display text-[21px] font-semibold tracking-[-0.02em] text-[#1F2421] leading-snug">
            {word}
          </h3>

          {data.pos && (
            <span className="font-mono text-[12px] font-semibold text-[#1E4D3B]">
              {data.pos}
            </span>
          )}

          {phoneticUs && (
            <button
              type="button"
              onClick={() => onSpeakText(word, 'en-US', `vocab-word-${wordKey}`)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-[12px] transition-colors cursor-pointer ${
                isSpeakingWord
                  ? 'bg-[#1E4D3B] text-white'
                  : 'bg-[#F6F2E9] text-[#3B4A42] hover:bg-[#EAF3EE] hover:text-[#1E4D3B]'
              }`}
              title="朗读美式发音"
            >
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>美 {phoneticUs}</span>
            </button>
          )}

          {phoneticUk && (
            <button
              type="button"
              onClick={() => onSpeakText(word, 'en-GB', `vocab-uk-${wordKey}`)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg font-mono text-[12px] transition-colors cursor-pointer ${
                isSpeakingUk
                  ? 'bg-[#1E4D3B] text-white'
                  : 'bg-[#F6F2E9] text-[#3B4A42] hover:bg-[#EAF3EE] hover:text-[#1E4D3B]'
              }`}
              title="朗读英式发音"
            >
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>英 {phoneticUk}</span>
            </button>
          )}

          {!phoneticUs && !phoneticUk && (
            <button
              type="button"
              onClick={() => onSpeakText(word, 'en-US', `vocab-word-${wordKey}`)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[12px] transition-colors cursor-pointer ${
                isSpeakingWord
                  ? 'bg-[#1E4D3B] text-white'
                  : 'bg-[#F6F2E9] text-[#3B4A42] hover:bg-[#EAF3EE] hover:text-[#1E4D3B]'
              }`}
              title="朗读发音"
            >
              <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span>朗读</span>
            </button>
          )}
        </div>

        {/* Action controls */}
        {mode === 'book' && entry ? (
          <div className="flex flex-wrap items-center gap-3 text-[12px] text-[#535C56] shrink-0">
            {onSetStatus && (
              <button
                type="button"
                onClick={() =>
                  onSetStatus(entry.word, entry.status === 'mastered' ? 'learning' : 'mastered')
                }
                className={`inline-flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  entry.status === 'mastered'
                    ? 'text-[#1E4D3B] font-medium hover:text-[#535C56]'
                    : 'hover:text-[#1E4D3B]'
                }`}
              >
                {entry.status === 'mastered' ? (
                  <>
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>重新复习</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>标为掌握</span>
                  </>
                )}
              </button>
            )}

            {onCopyOrMoveWord && books.length > 1 && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setTransferOpen((v) => !v)}
                  className="inline-flex items-center gap-1 hover:text-[#1E4D3B] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  title="复制或移动到其他单词本"
                >
                  <FolderInput className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>归类</span>
                </button>
                {transferOpen && (
                  <div className="absolute right-0 top-7 z-30 w-56 rounded-2xl p-2 text-[12px] bg-white border border-[#1E342A]/12 shadow-[0_12px_32px_-8px_rgba(24,38,30,0.18)]">
                    <div className="px-2 py-1 text-[11px] font-semibold text-[#535C56] flex items-center justify-between">
                      <span>添加到其他单词本</span>
                      <button
                        type="button"
                        onClick={() => setTransferOpen(false)}
                        className="text-[#7B847E] hover:text-[#1F2421] cursor-pointer"
                        aria-label="关闭归类菜单"
                      >
                        <X className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                    <div className="max-h-48 overflow-y-auto divide-y divide-[#1E342A]/[0.06]">
                      {books
                        .filter((b) => b.id !== entry.bookId)
                        .map((b) => {
                          const alreadyIn = inBookIds.includes(b.id);
                          return (
                            <div
                              key={b.id}
                              className="flex items-center justify-between gap-2 px-2 py-1.5"
                            >
                              <span className="truncate text-[#1F2421]">
                                {b.name}
                              </span>
                              {alreadyIn ? (
                                <span className="text-[11px] text-[#1E4D3B] font-medium whitespace-nowrap shrink-0">
                                  已在词本
                                </span>
                              ) : (
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onCopyOrMoveWord(entry.word, b.id, false);
                                      setTransferOpen(false);
                                    }}
                                    className="text-[11px] text-[#1E4D3B] font-medium hover:underline cursor-pointer whitespace-nowrap"
                                  >
                                    复制
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onCopyOrMoveWord(entry.word, b.id, true);
                                      setTransferOpen(false);
                                    }}
                                    className="text-[11px] text-[#535C56] hover:text-[#1F2421] cursor-pointer whitespace-nowrap"
                                  >
                                    移动
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {onDeleteFromBook && (
              <button
                type="button"
                onClick={() => onDeleteFromBook(entry.word)}
                className="inline-flex items-center gap-1 hover:text-[#B83A32] transition-colors cursor-pointer"
                aria-label={`从当前词本移除 ${entry.word}`}
                title="从当前词本移除（基础词典库不受影响）"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          dictWord &&
          onAddToBook && (
            <div className="flex items-center gap-2 shrink-0">
              <select
                aria-label="选择加入的目标单词本"
                value={targetAddBookId}
                onChange={(e) => setTargetAddBookId(e.target.value)}
                className="h-8 px-2.5 rounded-lg text-[12px] bg-[#FAF8F3] border border-[#1E342A]/12 text-[#1F2421] max-w-[165px] cursor-pointer focus:outline-none focus:border-[#1E4D3B]/45"
              >
                {books.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => onAddToBook(dictWord, targetAddBookId)}
                className="h-8 px-3 rounded-lg inline-flex items-center gap-1.5 text-[12px] font-medium bg-[#1E4D3B] hover:bg-[#163B2D] text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <BookPlus className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{inBookIds.includes(targetAddBookId) ? '已在词本' : '加入词本'}</span>
              </button>
            </div>
          )
        )}
      </div>

      {/* Quiet Unboxed Single-Line Context Metadata */}
      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-[#7B847E]">
        {entry && (
          <>
            <span
              className={
                entry.status === 'mastered'
                  ? 'text-[#1E4D3B] font-semibold'
                  : entry.status === 'learning'
                    ? 'text-[#C2781E] font-semibold'
                    : 'text-[#535C56] font-medium'
              }
            >
              {STATUS_LABELS[entry.status]}
            </span>
            {entry.chapter && (
              <>
                <span aria-hidden="true">·</span>
                <span>{entry.chapter}</span>
              </>
            )}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">查过 {entry.lookupCount} 次</span>
          </>
        )}
        {otherBooks.length > 0 && (
          <>
            {entry && <span aria-hidden="true">·</span>}
            <span>
              同步收录于 {otherBooks.slice(0, 3).map((b) => b.name).join(' / ')}
              {otherBooks.length > 3 ? ` 等 ${otherBooks.length} 本` : ''}
            </span>
          </>
        )}
      </div>

      {/* Collapsible Dictionary Sections — Each click toggles & persists user habit */}
      <div className="mt-2 divide-y divide-[#1E342A]/[0.06]">
        {/* 1. Chinese Definition */}
        {zhLines.length > 0 && (
          <CollapsibleDictSection
            title="中文释义"
            summaryHint={zhLines[0]?.text}
            isOpen={sectionPrefs.zhDefinition}
            onToggle={() => onToggleSection('zhDefinition')}
          >
            <div className="space-y-1 text-[14.5px] leading-relaxed text-[#1F2421]">
              {zhLines.map((line, idx) => (
                <p key={idx} className="flex items-baseline gap-2">
                  {line.pos && (
                    <span className="font-mono text-[12px] font-semibold text-[#1E4D3B] shrink-0">
                      {line.pos}
                    </span>
                  )}
                  <span className="font-medium">{line.text}</span>
                </p>
              ))}
            </div>
          </CollapsibleDictSection>
        )}

        {/* 2. English-to-English Definition */}
        {enLines.length > 0 && (
          <CollapsibleDictSection
            title="英英释义"
            summaryHint={enLines[0]?.text}
            isOpen={sectionPrefs.enDefinition}
            onToggle={() => onToggleSection('enDefinition')}
          >
            <div className="space-y-1 text-[13px] leading-relaxed text-[#48524C]">
              {enLines.map((line, idx) => (
                <p key={idx} className="flex items-baseline gap-2">
                  {line.pos && (
                    <span className="font-mono text-[11.5px] text-[#7B847E] shrink-0">
                      {line.pos}
                    </span>
                  )}
                  <span>{line.text}</span>
                </p>
              ))}
            </div>
          </CollapsibleDictSection>
        )}

        {/* 3. Word Forms / Exchange */}
        {exchanges.length > 0 && (
          <CollapsibleDictSection
            title="词形变化"
            summaryHint={exchanges.slice(0, 3).map((x) => `${x.label} ${x.value}`).join(' · ')}
            isOpen={sectionPrefs.exchange}
            onToggle={() => onToggleSection('exchange')}
          >
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-[#48524C]">
              {exchanges.map((ex, idx) => (
                <span key={`${ex.code}-${idx}`} className="inline-flex items-baseline gap-1.5">
                  <span className="text-[11.5px] text-[#7B847E]">{ex.label}</span>
                  <span className="font-mono text-[12.5px] text-[#1F2421] font-medium">
                    {ex.value}
                  </span>
                </span>
              ))}
            </div>
          </CollapsibleDictSection>
        )}

        {/* 4. Exam Syllabus Tags & Corpus Frequency */}
        {hasFreqData && (
          <CollapsibleDictSection
            title="考纲与词频"
            summaryHint={
              [
                examTags.slice(0, 3).map((t) => t.label).join(' / '),
                data.bnc > 0 ? `BNC #${data.bnc.toLocaleString()}` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            }
            isOpen={sectionPrefs.frequency}
            onToggle={() => onToggleSection('frequency')}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-[#48524C]">
              {examTags.length > 0 && (
                <span>
                  <span className="text-[#7B847E] mr-1.5">考纲</span>
                  <span className="font-medium text-[#1F2421]">
                    {examTags.map((t) => t.label).join(' / ')}
                  </span>
                </span>
              )}
              {data.bnc > 0 && (
                <>
                  {examTags.length > 0 && <span className="text-[#C7C1B5]" aria-hidden="true">·</span>}
                  <span className="tabular-nums">
                    <span className="text-[#7B847E] mr-1">BNC 词频</span>
                    #{data.bnc.toLocaleString()}
                  </span>
                </>
              )}
              {data.frq > 0 && (
                <>
                  <span className="text-[#C7C1B5]" aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    <span className="text-[#7B847E] mr-1">COCA 词频</span>
                    #{data.frq.toLocaleString()}
                  </span>
                </>
              )}
              {data.collins > 0 && (
                <>
                  <span className="text-[#C7C1B5]" aria-hidden="true">·</span>
                  <span className="tabular-nums">
                    <span className="text-[#7B847E] mr-1">柯林斯</span>
                    <span className="text-[#C2781E]" aria-label={`柯林斯 ${data.collins} 星`}>
                      {'★'.repeat(Math.min(5, data.collins))}
                      {'☆'.repeat(Math.max(0, 5 - data.collins))}
                    </span>
                  </span>
                </>
              )}
              {data.oxford === 1 && (
                <>
                  <span className="text-[#C7C1B5]" aria-hidden="true">·</span>
                  <span className="text-[#1E4D3B] font-semibold">牛津核心 3000</span>
                </>
              )}
            </div>
          </CollapsibleDictSection>
        )}

        {/* 5. Etymology & Cognates */}
        {hasEtymology && (
          <CollapsibleDictSection
            title="词根与助记"
            summaryHint={data.etymologySummary || data.etymologyMnemonic}
            isOpen={sectionPrefs.etymology}
            onToggle={() => onToggleSection('etymology')}
          >
            <div className="rounded-xl bg-[#FBF6EC] border border-[#C2781E]/20 px-3.5 py-2.5 space-y-1.5 text-[13px] leading-relaxed">
              {data.etymologySummary && (
                <div className="flex items-baseline gap-2.5">
                  <span className="text-[11px] font-semibold text-[#1E4D3B] shrink-0">
                    构词
                  </span>
                  <span className="text-[#1F2421]">{data.etymologySummary}</span>
                </div>
              )}
              {data.etymologyMnemonic && (
                <div className="flex items-baseline gap-2.5">
                  <span className="text-[11px] font-semibold text-[#A66312] shrink-0">
                    助记
                  </span>
                  <span className="text-[#3E4742]">{data.etymologyMnemonic}</span>
                </div>
              )}
              {data.cognates && data.cognates.length > 0 && (
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 pt-0.5 text-[12px]">
                  <span className="text-[11px] font-semibold text-[#7B847E] shrink-0">
                    同源词
                  </span>
                  {data.cognates.map((c) => (
                    <button
                      key={c.word}
                      type="button"
                      onClick={() => onJumpLookupWord?.(c.word)}
                      className="inline-flex items-baseline gap-1 text-[#1F2421] hover:text-[#1E4D3B] transition-colors cursor-pointer"
                      title={`在词典中查询 ${c.word}`}
                    >
                      <span className="font-medium underline decoration-[#1E4D3B]/35 underline-offset-2">
                        {c.word}
                      </span>
                      <span className="text-[#7B847E]">{c.gloss}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </CollapsibleDictSection>
        )}

        {/* 6. Bilingual Example Sentences */}
        {examples.length > 0 && (
          <CollapsibleDictSection
            title="双语例句"
            summaryHint={examples[0]?.en}
            isOpen={sectionPrefs.examples}
            onToggle={() => onToggleSection('examples')}
          >
            <div className="space-y-2 text-[13.5px] leading-relaxed">
              {examples.map((ex, idx) => {
                const enKey = `vocab-ctx-en-${wordKey}-${idx}`;
                const zhKey = `vocab-ctx-zh-${wordKey}-${idx}`;
                return (
                  <div
                    key={idx}
                    className="rounded-xl bg-[#F6F2E9] px-3.5 py-2.5 space-y-0.5"
                  >
                    <div className="flex items-start gap-2 text-[#1F2421]">
                      <p className="flex-1 min-w-0">{renderHighlightedSentence(ex.en, word)}</p>
                      <button
                        type="button"
                        onClick={() => onSpeakText(ex.en, 'en-US', enKey)}
                        className={`shrink-0 mt-0.5 p-1 rounded-lg transition-colors cursor-pointer ${
                          speakingKey === enKey
                            ? 'text-[#1E4D3B] bg-[#EAF3EE]'
                            : 'text-[#7B847E] hover:text-[#1E4D3B]'
                        }`}
                        title="朗读英文例句"
                        aria-label="朗读英文例句"
                      >
                        <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                    {ex.zh && (
                      <div className="flex items-start gap-2 text-[12.5px] text-[#535C56]">
                        <p className="flex-1 min-w-0">{ex.zh}</p>
                        <button
                          type="button"
                          onClick={() => onSpeakText(ex.zh, 'zh-CN', zhKey)}
                          className={`shrink-0 mt-0.5 p-1 rounded-lg transition-colors cursor-pointer ${
                            speakingKey === zhKey
                              ? 'text-[#1E4D3B] bg-[#EAF3EE]'
                              : 'text-[#7B847E] hover:text-[#1E4D3B]'
                          }`}
                          title="朗读中文例句"
                          aria-label="朗读中文例句"
                        >
                          <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </CollapsibleDictSection>
        )}

        {/* 7. Personal Notes, Tags & Source (Book Mode) */}
        {mode === 'book' && entry && (
          <CollapsibleDictSection
            title="笔记、标签与来源"
            summaryHint={
              entry.userNote ||
              (entry.tags.length > 0 ? entry.tags.map((t) => `#${t}`).join(' ') : domainLabel || '添加个人助记笔记或标签')
            }
            isOpen={sectionPrefs.notes}
            onToggle={() => onToggleSection('notes')}
          >
            <div className="space-y-2.5 text-[12.5px]">
              {/* Editable Personal Note */}
              <div>
                {noteDraft !== null ? (
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      autoFocus
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      onBlur={commitNote}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitNote();
                        if (e.key === 'Escape') setNoteDraft(null);
                      }}
                      placeholder="记录你的个人联想、搭配或真题出处…"
                      maxLength={300}
                      className="flex-1 h-8 px-2.5 rounded-lg text-[12.5px] bg-[#FAF8F3] border border-[#1E4D3B]/40 text-[#1F2421] focus:outline-none"
                    />
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={commitNote}
                      className="text-[12px] text-[#1E4D3B] font-semibold px-2 cursor-pointer"
                    >
                      保存
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setNoteDraft(entry.userNote || '')}
                    className="text-left w-full text-[#48524C] hover:text-[#1E4D3B] transition-colors cursor-pointer"
                  >
                    <span className="text-[#7B847E] mr-2">笔记</span>
                    {entry.userNote ? (
                      <span>{entry.userNote}</span>
                    ) : (
                      <span className="text-[#7B847E]">点击添加个人笔记（存入本地 SQLite）…</span>
                    )}
                  </button>
                )}
              </div>

              {/* Tags & Source Metadata */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-[#535C56]">
                {domainLabel && (
                  <span>
                    <span className="text-[#7B847E] mr-1">来源</span>
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 hover:text-[#1E4D3B] transition-colors"
                      >
                        <span>{domainLabel}</span>
                        <ExternalLink className="w-3 h-3 opacity-70" aria-hidden="true" />
                      </a>
                    ) : (
                      <span>{domainLabel}</span>
                    )}
                  </span>
                )}

                {entry.tags.map((tag) => (
                  <span
                    key={tag}
                    className="inline-flex items-center gap-0.5 text-[#3E4742]"
                  >
                    <span>#{tag}</span>
                    {onUpdateTags && (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateTags(
                            entry.word,
                            entry.tags.filter((t) => t !== tag),
                          )
                        }
                        className="opacity-50 hover:opacity-100 hover:text-[#B83A32] transition-opacity cursor-pointer"
                        aria-label={`删除标签 ${tag}`}
                      >
                        <X className="w-2.5 h-2.5" aria-hidden="true" />
                      </button>
                    )}
                  </span>
                ))}

                {onUpdateTags &&
                  (tagDraftOpen ? (
                    <form
                      className="inline-flex items-center gap-1"
                      onSubmit={(e) => {
                        e.preventDefault();
                        commitAddTag();
                      }}
                    >
                      <input
                        type="text"
                        autoFocus
                        value={tagDraftValue}
                        onChange={(e) => setTagDraftValue(e.target.value)}
                        onBlur={commitAddTag}
                        placeholder="标签名…"
                        maxLength={24}
                        className="w-24 h-6 px-2 rounded-md text-[11.5px] bg-[#FAF8F3] border border-[#1E4D3B]/40 text-[#1F2421] focus:outline-none"
                      />
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setTagDraftOpen(true);
                        setTagDraftValue('');
                      }}
                      className="inline-flex items-center gap-0.5 text-[#7B847E] hover:text-[#1E4D3B] transition-colors cursor-pointer"
                    >
                      <Plus className="w-3 h-3" aria-hidden="true" />
                      <span>添加标签</span>
                    </button>
                  ))}
              </div>
            </div>
          </CollapsibleDictSection>
        )}
      </div>
    </article>
  );
});
