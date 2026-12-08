import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Check, Download } from 'lucide-react';
import type { ExtensionFile } from '../types';

interface ExtensionInspectorProps {
  onDownloadExtension: () => void;
  downloading: boolean;
}

export const ExtensionInspector: React.FC<ExtensionInspectorProps> = React.memo(({
  onDownloadExtension,
  downloading,
}) => {
  const [files, setFiles] = useState<ExtensionFile[]>([]);
  const [selectedName, setSelectedName] = useState<string>('content.js');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const sectionRef = useRef<HTMLElement | null>(null);
  const hasFetchedRef = useRef(false);

  useEffect(() => {
    const controller = new AbortController();

    const loadFiles = () => {
      if (hasFetchedRef.current) return;
      hasFetchedRef.current = true;
      fetch('/api/extension/files', { signal: controller.signal })
        .then((res) => res.json())
        .then((data: { files?: ExtensionFile[] }) => {
          if (Array.isArray(data.files) && data.files.length > 0) {
            setFiles(data.files);
            if (!data.files.some((f) => f.name === 'content.js')) {
              setSelectedName(data.files[0].name);
            }
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    };

    const el = sectionRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      loadFiles();
    } else {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            observer.disconnect();
            loadFiles();
          }
        },
        { rootMargin: '420px 0px' },
      );
      observer.observe(el);
      return () => {
        observer.disconnect();
        controller.abort();
        if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      };
    }

    return () => {
      controller.abort();
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const currentFile = useMemo(
    () => files.find((f) => f.name === selectedName) || files[0],
    [files, selectedName],
  );

  const handleCopy = useCallback(async () => {
    if (!currentFile) return;
    await navigator.clipboard.writeText(currentFile.content).catch(() => {});
    setCopied(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1400);
  }, [currentFile]);

  return (
    <>
      {/* Real Manifest V3 Source Browser */}
      <section ref={sectionRef} id="source" className="cv-section py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
          <div className="flex flex-wrap items-end justify-between gap-6 mb-10">
            <div className="max-w-2xl">
              <h2 className="font-display text-[28px] md:text-[32px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white">
                完整 Chrome Manifest V3 源码一览
              </h2>
              <p className="mt-2.5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-400">
                采用 Shadow DOM 样式隔离、LRU 翻译与音频缓存、请求并发去重及 Offscreen 稳定音频通道，导出的压缩包解压即可直接在 Chrome 中加载运行。
              </p>
            </div>
            <button
              type="button"
              onClick={onDownloadExtension}
              disabled={downloading}
              className="liquid-btn-primary inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{downloading ? '正在打包…' : '下载完整扩展 .zip'}</span>
            </button>
          </div>

          <div className="crystal-panel rounded-[26px] overflow-hidden">
            {/* File Tab Bar */}
            <div className="flex items-center justify-between gap-4 px-4 py-2.5 border-b border-slate-900/[0.07] dark:border-white/[0.08] overflow-x-auto">
              <div className="flex items-center gap-1" role="tablist" aria-label="扩展源码文件">
                {files.map((f) => (
                  <button
                    key={f.name}
                    type="button"
                    role="tab"
                    aria-selected={currentFile?.name === f.name}
                    onClick={() => setSelectedName(f.name)}
                    className={`px-3 py-1.5 rounded-lg font-mono text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      currentFile?.name === f.name
                        ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950'
                        : 'text-slate-600 hover:text-slate-950 hover:bg-slate-900/[0.05] dark:text-slate-400 dark:hover:text-white dark:hover:bg-white/[0.08]'
                    }`}
                  >
                    {f.name}
                  </button>
                ))}
              </div>

              {currentFile && (
                <div className="flex items-center gap-3 shrink-0">
                  <span className="text-[11.5px] font-mono tabular-nums text-slate-400">
                    {(currentFile.size / 1024).toFixed(1)} KB
                  </span>
                  <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs text-slate-600 hover:text-slate-950 hover:bg-slate-900/[0.05] dark:text-slate-300 dark:hover:text-white dark:hover:bg-white/[0.08] transition-colors whitespace-nowrap cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copied ? '已复制' : '复制代码'}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Code Viewport */}
            <div className="crystal-scroll max-h-[420px] overflow-auto p-5 bg-white/55 dark:bg-[#090d14]/70">
              {loading ? (
                <div className="space-y-2.5 py-4">
                  <div className="h-3.5 w-2/3 rounded-md crystal-shimmer" />
                  <div className="h-3.5 w-4/5 rounded-md crystal-shimmer" />
                  <div className="h-3.5 w-1/2 rounded-md crystal-shimmer" />
                </div>
              ) : (
                <pre className="font-mono text-[12.5px] leading-[1.7] text-slate-800 dark:text-slate-200 whitespace-pre">
                  <code>{currentFile?.content}</code>
                </pre>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Clean 3-Step Chrome Installation Guide */}
      <section id="install" className="cv-section py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
        <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
          <div className="max-w-2xl mb-12">
            <h2 className="font-display text-[28px] md:text-[32px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white">
              三步装入 Chrome 浏览器
            </h2>
            <p className="mt-2.5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-400">
              无需构建命令，内置已生成的扩展图标与完整配置页，解压即可运行。
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-10">
            <div className="space-y-2.5">
              <div className="font-display text-sm font-semibold text-[#0071e3] dark:text-[#60aeff] tabular-nums">
                01. 下载并解压扩展包
              </div>
              <p className="text-[14.5px] leading-[1.7] text-slate-600 dark:text-slate-400">
                点击顶部「下载插件 .zip」获取已同步你当前偏好的完整压缩包，解压到本地文件夹（根目录直接包含 <span className="font-mono text-xs text-slate-800 dark:text-slate-200">manifest.json</span>，无多层嵌套）。
              </p>
            </div>

            <div className="space-y-2.5">
              <div className="font-display text-sm font-semibold text-[#0071e3] dark:text-[#60aeff] tabular-nums">
                02. 加载已解压的扩展程序
              </div>
              <p className="text-[14.5px] leading-[1.7] text-slate-600 dark:text-slate-400">
                在 Chrome 地址栏输入 <span className="font-mono text-xs text-slate-800 dark:text-slate-200">chrome://extensions</span>，开启右上角「开发者模式」，点击「加载已解压的扩展程序」并选中解压后的文件夹。
              </p>
            </div>

            <div className="space-y-2.5">
              <div className="font-display text-sm font-semibold text-[#0071e3] dark:text-[#60aeff] tabular-nums">
                03. 配置模型与语音密钥
              </div>
              <p className="text-[14.5px] leading-[1.7] text-slate-600 dark:text-slate-400">
                打开插件设置页，填入 Gemini / DeepSeek / Qwen API Key 或有道翻译「应用 ID + 应用密钥」，并导入 Google Cloud Service Account <span className="font-mono text-xs text-slate-800 dark:text-slate-200">.json</span> 密钥文件，即可测试连通与双语朗读。
              </p>
            </div>
          </div>

          <div className="crystal-panel mt-10 rounded-2xl px-5 py-4 text-[13.5px] leading-[1.7] text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-white">后续更新插件免重新配置 API：</span>
            请勿在 <span className="font-mono text-xs text-slate-800 dark:text-slate-200">chrome://extensions</span> 点击「移除」，只需将新版 ZIP 直接解压覆盖到原插件目录后点击扩展卡片上的「刷新（↻）」即可 100% 自动保留全部已有密钥；如需彻底重装或更换电脑，扩展设置页顶部内置「导出配置备份 / 导入配置恢复」，一键即可还原全部密钥。
          </div>
        </div>
      </section>
    </>
  );
});
