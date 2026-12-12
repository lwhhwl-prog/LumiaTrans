import React from 'react';
import type { DictCognate, DictExample } from '../../shared/types/index.ts';
import { SpeakButton } from './SpeakButton.tsx';

interface WordEtymologyBlockProps {
  etymology?: string;
  mnemonic?: string;
  examples?: DictExample[];
  cognates?: DictCognate[];
  onSelectCognate?: (word: string) => void;
}

export const WordEtymologyBlock: React.FC<WordEtymologyBlockProps> = ({
  etymology,
  mnemonic,
  examples = [],
  cognates = [],
  onSelectCognate,
}) => {
  if (!etymology && !mnemonic && examples.length === 0 && cognates.length === 0) {
    return null;
  }

  return (
    <div className="space-y-4 pt-4 border-t border-stone-200/80 dark:border-slate-800">
      {(etymology || mnemonic) && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-semibold text-stone-500 dark:text-slate-400">词根与记忆助记</h4>
          {etymology && (
            <p className="text-sm font-medium text-stone-800 dark:text-slate-100 leading-relaxed">
              {etymology}
            </p>
          )}
          {mnemonic && (
            <p className="text-sm text-stone-600 dark:text-slate-300 leading-relaxed">{mnemonic}</p>
          )}
        </div>
      )}

      {examples.length > 0 && (
        <div className="space-y-2.5">
          <h4 className="text-xs font-semibold text-stone-500 dark:text-slate-400">双语例句</h4>
          <ul className="space-y-2.5">
            {examples.slice(0, 3).map((ex, idx) => (
              <li
                key={idx}
                className="flex items-start justify-between gap-3 text-sm leading-relaxed"
              >
                <div className="space-y-0.5">
                  <p className="text-stone-900 dark:text-slate-100">{ex.en}</p>
                  {ex.zh && <p className="text-stone-500 dark:text-slate-400 text-xs">{ex.zh}</p>}
                </div>
                <SpeakButton text={ex.en} lang="en-US" title="朗读例句" />
              </li>
            ))}
          </ul>
        </div>
      )}

      {cognates.length > 0 && (
        <div className="space-y-1.5">
          <h4 className="text-xs font-semibold text-stone-500 dark:text-slate-400">同根关联词</h4>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
            {cognates.slice(0, 6).map((c) => (
              <button
                key={c.word}
                type="button"
                onClick={() => onSelectCognate?.(c.word)}
                className="text-left hover:text-sky-700 dark:hover:text-sky-300 transition-colors cursor-pointer"
              >
                <span className="font-semibold text-stone-800 dark:text-slate-100">{c.word}</span>
                {c.meaning && (
                  <span className="ml-1.5 text-xs text-stone-500 dark:text-slate-400">{c.meaning}</span>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
