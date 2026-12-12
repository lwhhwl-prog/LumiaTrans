import React from 'react';
import { Bookmark, CheckCircle2 } from 'lucide-react';
import type { DictWordRecord, WordMemoryRecord } from '../../shared/types/index.ts';
import { SpeakButton } from './SpeakButton.tsx';
import { WordEtymologyBlock } from './WordEtymologyBlock.tsx';

const EXAM_LABELS: Record<string, string> = {
  zk: '中考',
  gk: '高考',
  cet4: '四级',
  cet6: '六级',
  ky: '考研',
  toefl: 'TOEFL',
  ielts: 'IELTS',
  gre: 'GRE',
  toeic: 'TOEIC',
};

interface DictionaryEntryCardProps {
  word: string;
  dict?: DictWordRecord | null;
  memory?: WordMemoryRecord | null;
  onToggleFavorite?: () => void;
  onMarkMastered?: () => void;
  onSelectWord?: (word: string) => void;
}

export const DictionaryEntryCard: React.FC<DictionaryEntryCardProps> = ({
  word,
  dict,
  memory,
  onToggleFavorite,
  onMarkMastered,
  onSelectWord,
}) => {
  const tags = (dict?.tag || '')
    .split(/\s+/)
    .map((t) => EXAM_LABELS[t.toLowerCase()] || '')
    .filter(Boolean);

  const statusText =
    memory?.status === 'mastered'
      ? '已掌握'
      : memory?.status === 'learning'
        ? `学习中 · 稳定性 ${memory.stability.toFixed(1)} 天`
        : '未学习';

  const phoneticUs = dict?.phoneticUs || dict?.phonetic || memory?.phoneticUs || '';
  const phoneticUk = dict?.phoneticUk || memory?.phoneticUk || '';
  const translation = dict?.translation || memory?.translation || '暂无中文释义';

  return (
    <div className="rounded-xl border border-stone-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-baseline gap-3">
            <h2 className="font-editorial text-2xl font-semibold text-stone-900 dark:text-slate-50 tracking-tight">
              {word}
            </h2>
            {dict?.pos && (
              <span className="text-xs font-mono-num text-stone-500 dark:text-slate-400">
                {dict.pos}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-slate-400">
            <span>{statusText}</span>
            {dict?.collins ? (
              <>
                <span aria-hidden="true">·</span>
                <span>柯林斯 {dict.collins} 星</span>
              </>
            ) : null}
            {dict?.oxford ? (
              <>
                <span aria-hidden="true">·</span>
                <span>牛津核心 3000</span>
              </>
            ) : null}
            {tags.length > 0 ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{tags.join(' / ')}</span>
              </>
            ) : null}
          </div>
        </div>

        <div className="flex items-center gap-2">
          {onToggleFavorite && (
            <button
              type="button"
              onClick={onToggleFavorite}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                memory?.isFavorited === 1
                  ? 'border-amber-500/60 bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                  : 'border-stone-300 dark:border-slate-700 text-stone-700 dark:text-slate-200 hover:border-stone-500'
              }`}
            >
              <Bookmark className="w-3.5 h-3.5" />
              <span>{memory?.isFavorited === 1 ? '已收藏' : '加入生词本'}</span>
            </button>
          )}
          {onMarkMastered && memory?.status !== 'mastered' && (
            <button
              type="button"
              onClick={onMarkMastered}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600/40 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>标为已掌握</span>
            </button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5">
        <SpeakButton
          text={word}
          lang="en-US"
          label={phoneticUs ? `美 ${phoneticUs}` : '美式发音'}
        />
        <SpeakButton
          text={word}
          lang="en-GB"
          label={phoneticUk && phoneticUk !== phoneticUs ? `英 ${phoneticUk}` : '英式发音'}
        />
      </div>

      <div className="space-y-1.5">
        <p className="text-base text-stone-900 dark:text-slate-100 leading-relaxed whitespace-pre-line">
          {translation}
        </p>
        {dict?.definition && (
          <p className="text-sm text-stone-500 dark:text-slate-400 leading-relaxed">
            {dict.definition}
          </p>
        )}
      </div>

      {memory?.contextSentence && (
        <div className="pt-3 border-t border-stone-200/80 dark:border-slate-800 space-y-1">
          <h4 className="text-xs font-semibold text-stone-500 dark:text-slate-400">捕获语境原句</h4>
          <p className="text-sm text-stone-700 dark:text-slate-300 leading-relaxed">
            {memory.contextSentence}
          </p>
          {memory.sourceTitle && (
            <p className="text-xs text-stone-400 dark:text-slate-500 truncate">
              来源：{memory.sourceTitle}
            </p>
          )}
        </div>
      )}

      <WordEtymologyBlock
        etymology={dict?.etymology}
        mnemonic={dict?.mnemonic}
        examples={dict?.examples}
        cognates={dict?.cognates}
        onSelectCognate={onSelectWord}
      />
    </div>
  );
};
