import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BookOpen, FileText, Settings, Send, Copy, Bookmark, Check } from 'lucide-react';
import '../../index.css';
import { LUMINA_DEFAULTS, LUMINA_PROVIDERS } from '../../shared/config/index.ts';
import { openTranslateStream, sendLuminaMessage } from '../../shared/messaging/index.ts';
import type { LuminaSettings, ProviderId, WordInsightsResult } from '../../shared/types/index.ts';
import { SpeakButton } from '../ui/SpeakButton.tsx';

export const PopupApp: React.FC = () => {
  const [settings, setSettings] = useState<LuminaSettings>(LUMINA_DEFAULTS);
  const [provider, setProvider] = useState<ProviderId>(LUMINA_DEFAULTS.provider);
  const [input, setInput] = useState('');
  const [output, setOutput] = useState('');
  const [metaText, setMetaText] = useState('');
  const [error, setError] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [insights, setInsights] = useState<WordInsightsResult | null>(null);
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);
  const cancelRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    void sendLuminaMessage<LuminaSettings>({ type: 'LUMINA_GET_SETTINGS' }).then((res) => {
      if (res.ok && res.data) {
        setSettings(res.data);
        setProvider(res.data.provider);
      }
    });
    return () => cancelRef.current?.();
  }, []);

  const handleTranslate = (overrideProvider?: ProviderId) => {
    const clean = input.trim();
    if (!clean) return;
    cancelRef.current?.();
    const activeProvider = overrideProvider || provider;

    setOutput('');
    setError('');
    setSaved(false);
    setInsights(null);
    setStreaming(true);
    setMetaText('连接中…');

    cancelRef.current = openTranslateStream(
      { text: clean, provider: activeProvider, targetLang: settings.targetLang, style: settings.style },
      {
        onStart: ({ model, streaming: isStream }) => {
          setMetaText(isStream ? `${model} · 流式传输` : model);
        },
        onChunk: (_delta, acc) => {
          setOutput(acc);
        },
        onDone: (res) => {
          setOutput(res.translated);
          setStreaming(false);
          setMetaText(res.notice ? `${res.model} · ${res.notice}` : `${res.model} · ${res.elapsedMs}ms`);
        },
        onError: (errMsg) => {
          setStreaming(false);
          setError(errMsg);
          setMetaText('');
        },
      },
    );

    if (/^[A-Za-z][A-Za-z'-]{1,34}$/.test(clean)) {
      void sendLuminaMessage<WordInsightsResult>({
        type: 'LUMINA_WORD_INSIGHTS',
        payload: { word: clean },
      }).then((res) => {
        if (res.ok && res.data) setInsights(res.data);
      });
    }
  };

  const handleSave = async () => {
    const clean = input.trim();
    if (!clean) return;
    const word = insights?.canonical || clean.split(/\s+/)[0] || clean;
    const res = await sendLuminaMessage({
      type: 'LUMINA_SAVE_FAVORITE',
      payload: {
        word,
        translation: insights?.translation || output,
        phoneticUs: insights?.phoneticUs,
        phoneticUk: insights?.phoneticUk,
        contextSentence: clean,
      },
    });
    if (res.ok) setSaved(true);
  };

  const handleCopy = () => {
    if (!output) return;
    void navigator.clipboard?.writeText(output).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    });
  };

  const openPage = (page: 'vocab' | 'reader' | 'options') => {
    void sendLuminaMessage({ type: 'LUMINA_OPEN_PAGE', payload: { page } });
  };

  return (
    <div className="w-[348px] min-h-[420px] bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 flex flex-col">
      {/* Header */}
      <header className="flex items-center justify-between px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
        <span className="font-semibold text-sm tracking-tight text-sky-700 dark:text-sky-400 whitespace-nowrap">
          Lumina Translate
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => openPage('vocab')}
            title="生词本与背词台"
            className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <BookOpen className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => openPage('reader')}
            title="双语文档阅读器"
            className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <FileText className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => openPage('options')}
            title="设置中心"
            className="p-1.5 rounded-md text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Engine selector */}
      <div className="px-3 py-2 flex items-center gap-1 overflow-x-auto border-b border-slate-200/70 dark:border-slate-800 bg-white/70 dark:bg-slate-900/60">
        {LUMINA_PROVIDERS.map((p) => (
          <button
            key={p.id}
            type="button"
            onClick={() => {
              setProvider(p.id);
              if (input.trim()) handleTranslate(p.id);
            }}
            className={`px-2 py-1 text-xs rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              provider === p.id
                ? 'bg-sky-600 text-white font-medium'
                : 'text-slate-600 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800'
            }`}
          >
            {p.shortName}
          </button>
        ))}
      </div>

      {/* Input & Output */}
      <main className="p-3.5 flex-1 flex flex-col gap-3">
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 space-y-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleTranslate();
              }
            }}
            rows={3}
            placeholder="输入单词或段落，按 Enter 立即流式翻译…"
            className="w-full resize-none bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
          />
          <div className="flex items-center justify-between">
            <SpeakButton text={input} lang="en-US" label="朗读" />
            <button
              type="button"
              onClick={() => handleTranslate()}
              disabled={!input.trim() || streaming}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white transition-colors cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              <span>{streaming ? '翻译中' : '翻译'}</span>
            </button>
          </div>
        </div>

        {(output || error || streaming) && (
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3 space-y-2.5">
            {insights && (insights.phoneticUs || insights.phoneticUk) && (
              <div className="flex items-center gap-2 text-xs text-slate-500">
                {insights.phoneticUs && (
                  <SpeakButton text={insights.canonical} lang="en-US" label={`美 ${insights.phoneticUs}`} />
                )}
                {insights.phoneticUk && (
                  <SpeakButton text={insights.canonical} lang="en-GB" label={`英 ${insights.phoneticUk}`} />
                )}
              </div>
            )}

            {error ? (
              <p className="text-xs text-red-600 dark:text-red-400 leading-relaxed">{error}</p>
            ) : (
              <p className="text-sm text-slate-900 dark:text-slate-100 leading-relaxed whitespace-pre-wrap">
                {output || '等待首字响应…'}
              </p>
            )}

            {insights?.mnemonic && (
              <p className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                {insights.etymology ? `${insights.etymology} · ` : ''}
                {insights.mnemonic}
              </p>
            )}

            <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-slate-800 text-[11px] text-slate-500">
              <span className="truncate max-w-[170px]">{metaText}</span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 hover:border-sky-500 cursor-pointer"
                >
                  {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                  <span>{copied ? '已复制' : '复制'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSave()}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded border cursor-pointer ${
                    saved
                      ? 'border-emerald-500 text-emerald-600'
                      : 'border-slate-200 dark:border-slate-700 hover:border-sky-500'
                  }`}
                >
                  <Bookmark className="w-3 h-3" />
                  <span>{saved ? '已收藏' : '收藏'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <PopupApp />
    </React.StrictMode>,
  );
}
