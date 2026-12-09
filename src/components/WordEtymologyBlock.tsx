import React from 'react';
import { ChevronDown, Loader2, Square, Volume2 } from 'lucide-react';
import type { WordEtymology } from '../types';

interface PhoneticAccentStripProps {
  word: string;
  phoneticUs?: string;
  phoneticUk?: string;
  fallbackPhonetic?: string;
  activeAccent?: 'en-US' | 'en-GB' | null;
  loadingAccent?: 'en-US' | 'en-GB' | null;
  onSpeakAccent: (word: string, accent: 'en-US' | 'en-GB') => void;
  compact?: boolean;
}

export const PhoneticAccentStrip: React.FC<PhoneticAccentStripProps> = React.memo(({
  word,
  phoneticUs,
  phoneticUk,
  fallbackPhonetic,
  activeAccent = null,
  loadingAccent = null,
  onSpeakAccent,
  compact = false,
}) => {
  const usIpa = (phoneticUs || fallbackPhonetic || '').trim();
  const ukIpa = (phoneticUk || '').trim();
  if (!word || (!usIpa && !ukIpa)) return null;

  const renderBtn = (accent: 'en-US' | 'en-GB', label: string, ipa: string) => {
    const isPlaying = activeAccent === accent;
    const isLoading = loadingAccent === accent;
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onSpeakAccent(word, accent);
        }}
        title={`点击听${accent === 'en-US' ? '美式' : '英式'}发音 (${word})`}
        aria-label={`朗读${accent === 'en-US' ? '美式' : '英式'}发音 ${word}`}
        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors cursor-pointer ${
          compact ? 'text-[11.5px]' : 'text-[12px]'
        } ${
          isPlaying
            ? 'text-[#0071e3] dark:text-[#60aeff] bg-[#0071e3]/10 dark:bg-[#3898ff]/18'
            : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-900/[0.05] dark:hover:bg-white/[0.08]'
        }`}
      >
        {isLoading ? (
          <Loader2 className="w-3 h-3 animate-spin shrink-0 text-[#0071e3] dark:text-[#60aeff]" />
        ) : isPlaying ? (
          <Square className="w-2.5 h-2.5 fill-current shrink-0" />
        ) : (
          <Volume2 className="w-3 h-3 shrink-0 opacity-80" strokeWidth={1.9} />
        )}
        <span className="font-medium text-slate-600 dark:text-slate-300">{label}</span>
        {ipa && <span className="font-mono tracking-tight">{ipa}</span>}
      </button>
    );
  };

  return (
    <div className="flex flex-wrap items-center gap-x-1 gap-y-0.5 -ml-1.5 select-none">
      {/* US pronunciation icon & phonetic FIRST */}
      {renderBtn('en-US', '美', usIpa)}
      <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 text-[11px] px-0.5">
        ·
      </span>
      {renderBtn('en-GB', '英', ukIpa)}
    </div>
  );
});

interface WordEtymologyBlockProps {
  word: string;
  eligible: boolean;
  expanded: boolean;
  loading: boolean;
  etymology: WordEtymology | null;
  onToggleExpand: () => void;
  onSelectCognate: (cognateWord: string) => void;
  variant?: 'popover' | 'reader';
}

export const WordEtymologyBlock: React.FC<WordEtymologyBlockProps> = React.memo(({
  word,
  eligible,
  expanded,
  loading,
  etymology,
  onToggleExpand,
  onSelectCognate,
  variant = 'popover',
}) => {
  if (!word || !eligible) return null;
  // If already analyzed and confirmed no morpheme breakdown, keep UI completely clean
  if (etymology && !etymology.hasEtymology && !loading) return null;

  const summaryPreview = etymology?.hasEtymology && etymology.summary
    ? etymology.summary
    : '词根词缀记忆法';

  return (
    <div
      className={
        variant === 'reader'
          ? 'border-y border-slate-900/[0.06] dark:border-white/[0.08] py-2'
          : 'pt-2 border-t border-slate-900/[0.06] dark:border-white/[0.08]'
      }
    >
      <button
        type="button"
        onClick={onToggleExpand}
        aria-expanded={expanded}
        className="w-full flex items-center justify-between gap-2 text-left py-0.5 rounded-md hover:bg-slate-900/[0.03] dark:hover:bg-white/[0.05] transition-colors cursor-pointer group"
      >
        <div className="min-w-0 flex items-center gap-1.5 text-[11.5px]">
          <span className="font-semibold text-slate-500 dark:text-slate-400 shrink-0">构词</span>
          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
          <span className="truncate font-mono text-slate-700 dark:text-slate-200 group-hover:text-slate-950 dark:group-hover:text-white transition-colors">
            {summaryPreview}
          </span>
        </div>
        <span className="inline-flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500 shrink-0">
          {loading ? (
            <Loader2 className="w-3 h-3 animate-spin text-[#0071e3] dark:text-[#60aeff]" />
          ) : (
            <ChevronDown
              className={`w-3.5 h-3.5 transition-transform duration-150 ${expanded ? 'rotate-180' : ''}`}
            />
          )}
        </span>
      </button>

      <div className={`gm-collapse-grid ${expanded ? 'is-open' : ''}`} aria-hidden={!expanded}>
        <div className="gm-collapse-inner">
          <div className="pt-2 space-y-2 pl-0.5">
            {loading ? (
              <div className="space-y-1.5 py-0.5" aria-busy="true">
                <div className="h-3 w-[74%] rounded crystal-shimmer" />
                <div className="h-3 w-[88%] rounded crystal-shimmer" />
              </div>
            ) : etymology?.hasEtymology ? (
              <>
                {/* Morpheme formula (restrained typography, bold root, zero pills) */}
                {etymology.parts.length > 0 && (
                  <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-1 text-[12px] leading-snug">
                    {etymology.parts.map((part, idx) => (
                      <React.Fragment key={`${part.part}-${idx}`}>
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600 text-[11px]">
                            +
                          </span>
                        )}
                        <span className="inline-flex items-baseline gap-1">
                          <span
                            className={
                              part.kind === 'root'
                                ? 'font-mono font-semibold text-slate-950 dark:text-white underline decoration-[#0071e3]/45 dark:decoration-[#60aeff]/55 underline-offset-4'
                                : 'font-mono text-slate-600 dark:text-slate-300'
                            }
                          >
                            {part.part}
                          </span>
                          {part.meaning && (
                            <span className="text-[11px] text-slate-400 dark:text-slate-500">
                              {part.meaning}
                            </span>
                          )}
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                )}

                {/* Concise 1-line memory hook */}
                {etymology.mnemonic && (
                  <p className="text-[12px] leading-relaxed text-slate-600 dark:text-slate-300">
                    {etymology.mnemonic}
                  </p>
                )}

                {/* Clickable cognate family links (in-place jump) */}
                {etymology.cognates.length > 0 && (
                  <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 pt-0.5 text-[11.5px]">
                    <span className="text-slate-400 dark:text-slate-500 shrink-0">同根</span>
                    {etymology.cognates.map((cog, idx) => (
                      <React.Fragment key={`${cog.word}-${idx}`}>
                        {idx > 0 && (
                          <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                            ·
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectCognate(cog.word);
                          }}
                          title={`点击查看同根词 ${cog.word} 的释义与构词`}
                          className="inline-flex items-baseline gap-1 text-left text-[#0071e3] dark:text-[#60aeff] hover:underline underline-offset-2 cursor-pointer"
                        >
                          <span className="font-mono font-medium">{cog.word}</span>
                          {cog.gloss && (
                            <span className="text-[11px] text-slate-500 dark:text-slate-400 no-underline">
                              {cog.gloss}
                            </span>
                          )}
                        </button>
                      </React.Fragment>
                    ))}
                  </div>
                )}
              </>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});
