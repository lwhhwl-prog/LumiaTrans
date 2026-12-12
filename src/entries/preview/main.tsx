import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../../index.css';

type PreviewPage = 'vocab' | 'reader' | 'options' | 'popup';

const PAGES: Array<{ id: PreviewPage; label: string; src: string; widthClass: string }> = [
  { id: 'vocab', label: '生词本与 FSRS 背词台', src: './vocab.html', widthClass: 'w-full' },
  { id: 'reader', label: '双栏 PDF 双语阅读器', src: './reader.html', widthClass: 'w-full' },
  { id: 'options', label: '设置中心与自定义接口', src: './options.html', widthClass: 'w-full' },
  { id: 'popup', label: '348px 快译弹窗', src: './popup.html', widthClass: 'w-[348px] mx-auto shadow-xl rounded-xl border border-slate-200 my-8 h-[520px]' },
];

const ExtensionPreviewHub: React.FC = () => {
  const [active, setActive] = useState<PreviewPage>('vocab');
  const current = PAGES.find((p) => p.id === active) || PAGES[0];

  return (
    <div className="h-screen flex flex-col bg-slate-100">
      <header className="px-6 py-3 bg-white border-b border-slate-200 flex items-center justify-between gap-8 shrink-0">
        <span className="font-semibold text-sm tracking-tight text-slate-900 whitespace-nowrap shrink-0">
          Lumina Translate
        </span>
        <nav className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
          {PAGES.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setActive(p.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active === p.id
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <a
          href={current.src}
          className="px-3.5 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 whitespace-nowrap shrink-0"
        >
          全屏打开当前页
        </a>
      </header>
      <div className="flex-1 min-h-0 flex justify-center overflow-auto">
        <iframe
          key={current.src}
          src={current.src}
          title={current.label}
          className={`${current.widthClass} ${active === 'popup' ? '' : 'h-full'} border-0 bg-white`}
        />
      </div>
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <ExtensionPreviewHub />
    </React.StrictMode>,
  );
}
