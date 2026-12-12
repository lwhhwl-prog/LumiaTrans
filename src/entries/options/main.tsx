import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Check, Download, Loader2, Play, RefreshCw, Trash2, Upload } from 'lucide-react';
import '../../index.css';
import {
  LUMINA_DEFAULTS,
  LUMINA_PROVIDERS,
  LUMINA_PROVIDER_MODELS,
} from '../../shared/config/index.ts';
import {
  clearTtsAudioCache,
  getAllWordMemories,
  getStorageOverview,
  upsertWordMemory,
} from '../../shared/db/index.ts';
import { sendLuminaMessage } from '../../shared/messaging/index.ts';
import type {
  LuminaSettings,
  ProviderId,
  TranslateResponse,
  WordMemoryRecord,
} from '../../shared/types/index.ts';
import { speakTextInPage } from '../ui/SpeakButton.tsx';

export const OptionsApp: React.FC = () => {
  const [settings, setSettings] = useState<LuminaSettings>(LUMINA_DEFAULTS);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState('');
  const [testingProvider, setTestingProvider] = useState<ProviderId | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [domainInput, setDomainInput] = useState('');
  const [storageInfo, setStorageInfo] = useState({
    dictWordCount: 0,
    wordbookCount: 0,
    memoryCount: 0,
    documentCount: 0,
    ttsCacheCount: 0,
    ttsCacheBytes: 0,
  });

  const refreshStorage = () => {
    void getStorageOverview().then(setStorageInfo).catch(() => {});
  };

  useEffect(() => {
    void sendLuminaMessage<LuminaSettings>({ type: 'LUMINA_GET_SETTINGS' }).then((res) => {
      if (res.ok && res.data) setSettings(res.data);
    });
    refreshStorage();
  }, []);

  const handleSave = async () => {
    setSaving(true);
    setSavedToast('');
    const res = await sendLuminaMessage<LuminaSettings>({
      type: 'LUMINA_SAVE_SETTINGS',
      payload: settings,
    });
    setSaving(false);
    if (res.ok && res.data) {
      setSettings(res.data);
      setSavedToast('配置已保存并实时同步到所有标签页');
      setTimeout(() => setSavedToast(''), 2600);
    }
  };

  const handleTestConnectivity = async (providerId: ProviderId) => {
    setTestingProvider(providerId);
    setTestResult(null);
    const res = await sendLuminaMessage<TranslateResponse>({
      type: 'LUMINA_TEST_PROVIDER',
      payload: { provider: providerId, settingsOverride: settings },
    });
    setTestingProvider(null);
    if (res.ok && res.data) {
      setTestResult({
        ok: true,
        text: `${providerId} 连通正常（${res.data.model} · ${res.data.elapsedMs}ms）：${res.data.translated}`,
      });
    } else {
      setTestResult({ ok: false, text: res.error || '连通性测试失败' });
    }
  };

  const handleExportJson = async () => {
    const memories = await getAllWordMemories();
    const payload = {
      schemaVersion: 'lumina-backup-v2',
      exportedAt: new Date().toISOString(),
      settings,
      memories,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lumina-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportAnkiTsv = async () => {
    const memories = await getAllWordMemories();
    const lines = memories
      .filter((m) => m.isFavorited === 1 || m.reps > 0)
      .map((m) => {
        const front = `${m.word}${m.phoneticUs ? ` ${m.phoneticUs}` : ''}`;
        const back = [m.translation, m.contextSentence].filter(Boolean).join('<br>').replace(/\t|\n/g, ' ');
        return `${front}\t${back}\tlumina`;
      });
    const blob = new Blob([lines.join('\n')], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lumina-anki-${new Date().toISOString().slice(0, 10)}.tsv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as {
        settings?: Partial<LuminaSettings>;
        memories?: WordMemoryRecord[];
      };
      if (parsed.settings) {
        const res = await sendLuminaMessage<LuminaSettings>({
          type: 'LUMINA_SAVE_SETTINGS',
          payload: parsed.settings,
        });
        if (res.ok && res.data) setSettings(res.data);
      }
      if (Array.isArray(parsed.memories)) {
        for (const mem of parsed.memories) {
          if (mem?.word) await upsertWordMemory(mem);
        }
        await sendLuminaMessage({ type: 'LUMINA_SYNC_HIGHLIGHTS' });
      }
      refreshStorage();
      setSavedToast(`已恢复备份（导入 ${parsed.memories?.length || 0} 条记忆记录）`);
    } catch {
      setSavedToast('备份文件格式无效，请检查 JSON 内容');
    } finally {
      e.target.value = '';
    }
  };

  const addDomain = () => {
    const cleaned = domainInput.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
    if (!cleaned) return;
    setSettings((prev) => ({
      ...prev,
      highlight: {
        ...prev.highlight,
        domains: Array.from(new Set([...prev.highlight.domains, cleaned])),
      },
    }));
    setDomainInput('');
  };

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-20 bg-white/90 dark:bg-slate-900/90 backdrop-blur border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-5xl mx-auto px-6 py-4 flex items-center justify-between gap-8">
          <a
            href="./options.html"
            className="text-lg font-semibold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0"
          >
            Lumina Translate
          </a>
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-300">
            <a href="#engines" className="hover:text-sky-600 whitespace-nowrap shrink-0">翻译引擎</a>
            <a href="#custom-openai" className="hover:text-sky-600 whitespace-nowrap shrink-0">自定义接口</a>
            <a href="#tts-highlight" className="hover:text-sky-600 whitespace-nowrap shrink-0">语音与高亮</a>
            <a href="#storage" className="hover:text-sky-600 whitespace-nowrap shrink-0">存储与备份</a>
            <a href="./vocab.html" className="hover:text-sky-600 whitespace-nowrap shrink-0">生词本</a>
            <a href="./reader.html" className="hover:text-sky-600 whitespace-nowrap shrink-0">文档阅读器</a>
          </nav>
          <button
            type="button"
            onClick={() => void handleSave()}
            disabled={saving}
            className="px-4 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-xs font-medium text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {saving ? '保存中…' : '保存设置'}
          </button>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-8 space-y-10">
        {savedToast && (
          <div className="rounded-lg border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-800 dark:text-emerald-200 flex items-center gap-2">
            <Check className="w-4 h-4 shrink-0" />
            <span>{savedToast}</span>
          </div>
        )}

        {/* Section 1: Translation Engines & Streaming */}
        <section id="engines" className="space-y-5">
          <div className="space-y-1">
            <h1 className="text-xl font-semibold tracking-tight">翻译引擎与流式传输</h1>
            <p className="text-sm text-slate-500 dark:text-slate-400">
              所有大模型引擎均支持 Fetch ReadableStream SSE 流式推送，自动过滤推理思考块。
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              <label className="space-y-1.5 text-sm">
                <span className="font-medium text-slate-700 dark:text-slate-200">默认翻译引擎</span>
                <select
                  value={settings.provider}
                  onChange={(e) => setSettings({ ...settings, provider: e.target.value as ProviderId })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {LUMINA_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}（快捷键 {p.hotkey}）
                    </option>
                  ))}
                </select>
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium text-slate-700 dark:text-slate-200">划词触发方式</span>
                <select
                  value={settings.triggerMode}
                  onChange={(e) =>
                    setSettings({ ...settings, triggerMode: e.target.value as LuminaSettings['triggerMode'] })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="icon">划词后显示晶透图标</option>
                  <option value="instant">划词立即展开译文浮窗</option>
                  <option value="alt">按住 Alt 键划词触发</option>
                </select>
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium text-slate-700 dark:text-slate-200">译文风格</span>
                <select
                  value={settings.style}
                  onChange={(e) =>
                    setSettings({ ...settings, style: e.target.value as LuminaSettings['style'] })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  <option value="natural">自然流畅</option>
                  <option value="academic">学术严谨</option>
                  <option value="concise">简明直译</option>
                  <option value="literal">忠实原构</option>
                </select>
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-slate-100 dark:border-slate-800">
              <div>
                <p className="text-sm font-medium">启用全链路 SSE 流式翻译输出</p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  DeepSeek、通义千问、Gemini 与自定义 OpenAI 兼容通道实时逐字流式渲染，关闭后回退整句返回。
                </p>
              </div>
              <label className="inline-flex items-center gap-2 cursor-pointer text-sm">
                <input
                  type="checkbox"
                  checked={settings.streamingEnabled}
                  onChange={(e) => setSettings({ ...settings, streamingEnabled: e.target.checked })}
                  className="w-4 h-4 accent-sky-600"
                />
                <span>{settings.streamingEnabled ? '已开启' : '已关闭'}</span>
              </label>
            </div>

            {/* Built-in API Keys Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pt-4 border-t border-slate-100 dark:border-slate-800">
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">DeepSeek API Key & 模型</span>
                  <button
                    type="button"
                    onClick={() => void handleTestConnectivity('deepseek')}
                    className="text-xs text-sky-600 hover:underline cursor-pointer"
                  >
                    {testingProvider === 'deepseek' ? '测试中…' : '测试连通'}
                  </button>
                </div>
                <input
                  type="password"
                  value={settings.apiKeys.deepseek}
                  onChange={(e) =>
                    setSettings({ ...settings, apiKeys: { ...settings.apiKeys, deepseek: e.target.value } })
                  }
                  placeholder="sk-..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={settings.models.deepseek}
                    onChange={(e) =>
                      setSettings({ ...settings, models: { ...settings.models, deepseek: e.target.value } })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    {LUMINA_PROVIDER_MODELS.deepseek.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </select>
                  <select
                    value={settings.deepseekThinking}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        deepseekThinking: e.target.value as LuminaSettings['deepseekThinking'],
                      })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="disabled">关闭思考链（极速）</option>
                    <option value="low">轻量思考 (low)</option>
                    <option value="high">深度思考 (high)</option>
                    <option value="max">极限推理 (max)</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">通义千问 Qwen API Key & 模型</span>
                  <button
                    type="button"
                    onClick={() => void handleTestConnectivity('qwen')}
                    className="text-xs text-sky-600 hover:underline cursor-pointer"
                  >
                    {testingProvider === 'qwen' ? '测试中…' : '测试连通'}
                  </button>
                </div>
                <input
                  type="password"
                  value={settings.apiKeys.qwen}
                  onChange={(e) =>
                    setSettings({ ...settings, apiKeys: { ...settings.apiKeys, qwen: e.target.value } })
                  }
                  placeholder="sk-..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={settings.models.qwen}
                    onChange={(e) =>
                      setSettings({ ...settings, models: { ...settings.models, qwen: e.target.value } })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    {LUMINA_PROVIDER_MODELS.qwen.map((m) => (
                      <option key={m.id} value={m.id}>{m.label}</option>
                    ))}
                  </select>
                  <select
                    value={settings.qwenThinking}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        qwenThinking: e.target.value as LuminaSettings['qwenThinking'],
                      })
                    }
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                  >
                    <option value="disabled">关闭思考</option>
                    <option value="enabled">开启混合思考</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">Google Gemini API Key & 模型</span>
                  <button
                    type="button"
                    onClick={() => void handleTestConnectivity('gemini')}
                    className="text-xs text-sky-600 hover:underline cursor-pointer"
                  >
                    {testingProvider === 'gemini' ? '测试中…' : '测试连通'}
                  </button>
                </div>
                <input
                  type="password"
                  value={settings.apiKeys.gemini}
                  onChange={(e) =>
                    setSettings({ ...settings, apiKeys: { ...settings.apiKeys, gemini: e.target.value } })
                  }
                  placeholder="AIza..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
                <select
                  value={settings.models.gemini}
                  onChange={(e) =>
                    setSettings({ ...settings, models: { ...settings.models, gemini: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                >
                  {LUMINA_PROVIDER_MODELS.gemini.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium">有道智云 AppKey / Secret</span>
                  <button
                    type="button"
                    onClick={() => void handleTestConnectivity('youdao')}
                    className="text-xs text-sky-600 hover:underline cursor-pointer"
                  >
                    {testingProvider === 'youdao' ? '测试中…' : '测试连通'}
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={settings.apiKeys.youdaoAppKey}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        apiKeys: { ...settings.apiKeys, youdaoAppKey: e.target.value },
                      })
                    }
                    placeholder="应用 ID"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                  <input
                    type="password"
                    value={settings.apiKeys.youdaoAppSecret}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        apiKeys: { ...settings.apiKeys, youdaoAppSecret: e.target.value },
                      })
                    }
                    placeholder="应用密钥"
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                  />
                </div>
                <select
                  value={settings.models.youdao}
                  onChange={(e) =>
                    setSettings({ ...settings, models: { ...settings.models, youdao: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
                >
                  {LUMINA_PROVIDER_MODELS.youdao.map((m) => (
                    <option key={m.id} value={m.id}>{m.label}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Custom OpenAI Compatible Provider */}
        <section id="custom-openai" className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-xl font-semibold tracking-tight">自定义 OpenAI 兼容通道</h2>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                支持 OpenRouter、SiliconFlow、OneAPI/NewAPI 或本地 Ollama（允许 http://localhost / http://127.0.0.1）。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleTestConnectivity('custom-openai')}
              disabled={testingProvider === 'custom-openai'}
              className="inline-flex items-center gap-1.5 rounded-lg border border-sky-600/40 px-3.5 py-2 text-xs font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-50 dark:hover:bg-sky-950/40 cursor-pointer"
            >
              {testingProvider === 'custom-openai' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>一键测试连通性</span>
            </button>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="space-y-1.5 text-sm">
                <span className="font-medium">通道显示名称</span>
                <input
                  type="text"
                  value={settings.customOpenAi.providerName}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      customOpenAi: { ...settings.customOpenAi, providerName: e.target.value },
                    })
                  }
                  placeholder="如：OpenRouter / 本地 Ollama"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">Base URL</span>
                <input
                  type="url"
                  value={settings.customOpenAi.baseUrl}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      customOpenAi: { ...settings.customOpenAi, baseUrl: e.target.value },
                    })
                  }
                  placeholder="https://api.openai.com/v1 或 http://127.0.0.1:11434/v1"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">Model ID</span>
                <input
                  type="text"
                  value={settings.customOpenAi.model}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      customOpenAi: { ...settings.customOpenAi, model: e.target.value },
                    })
                  }
                  placeholder="如：gpt-4o-mini / qwen2.5:14b"
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm font-mono-num"
                />
              </label>

              <label className="space-y-1.5 text-sm">
                <span className="font-medium">API Key（本地 Ollama 可留空）</span>
                <input
                  type="password"
                  value={settings.customOpenAi.apiKey}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      customOpenAi: { ...settings.customOpenAi, apiKey: e.target.value },
                    })
                  }
                  placeholder="sk-..."
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-slate-100 dark:border-slate-800">
              <label className="flex items-center gap-3 text-sm">
                <span className="font-medium">采样温度：{settings.customOpenAi.temperature.toFixed(1)}</span>
                <input
                  type="range"
                  min="0"
                  max="1.5"
                  step="0.1"
                  value={settings.customOpenAi.temperature}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      customOpenAi: {
                        ...settings.customOpenAi,
                        temperature: Number(e.target.value),
                      },
                    })
                  }
                  className="w-36 accent-sky-600"
                />
              </label>
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.customOpenAi.thinkingEnabled}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      customOpenAi: { ...settings.customOpenAi, thinkingEnabled: e.target.checked },
                    })
                  }
                  className="w-4 h-4 accent-sky-600"
                />
                <span>透传 enable_thinking 思考开关</span>
              </label>
            </div>

            {testResult && (
              <div
                className={`rounded-lg px-4 py-2.5 text-xs ${
                  testResult.ok
                    ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border border-emerald-200 dark:border-emerald-800'
                    : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border border-red-200 dark:border-red-800'
                }`}
              >
                {testResult.text}
              </div>
            )}
          </div>
        </section>

        {/* Section 3: Neural TTS & CSS.highlights */}
        <section id="tts-highlight" className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">三引擎神经语音朗读</h2>
              <button
                type="button"
                onClick={() => void speakTextInPage('Lumina Translate neural voice is ready.', 'en-US')}
                className="inline-flex items-center gap-1 text-xs text-sky-600 hover:underline cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                <span>试听</span>
              </button>
            </div>

            <label className="block space-y-1.5 text-sm">
              <span className="font-medium">语音合成引擎</span>
              <select
                value={settings.tts.engine}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    tts: { ...settings.tts, engine: e.target.value as LuminaSettings['tts']['engine'] },
                  })
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="edge-tts">微软 Edge 神经语音（免费免 Key · 推荐）</option>
                <option value="gemini-tts">Gemini 原生双语 TTS</option>
                <option value="google-cloud-tts">Google Cloud TTS (Chirp 3: HD)</option>
              </select>
            </label>

            {settings.tts.engine === 'edge-tts' && (
              <label className="block space-y-1.5 text-sm">
                <span className="font-medium">Edge 神经发音人</span>
                <select
                  value={settings.tts.edgeVoice}
                  onChange={(e) =>
                    setSettings({ ...settings, tts: { ...settings.tts, edgeVoice: e.target.value } })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
                >
                  {LUMINA_PROVIDER_MODELS.edgeTts.map((v) => (
                    <option key={v.id} value={v.id}>{v.label}</option>
                  ))}
                </select>
              </label>
            )}

            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-sm">
                <span className="font-medium">默认英语口音</span>
                <select
                  value={settings.tts.englishAccent}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      tts: { ...settings.tts, englishAccent: e.target.value as 'en-US' | 'en-GB' },
                    })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 text-sm"
                >
                  <option value="en-US">美式英语 (US)</option>
                  <option value="en-GB">英式英语 (UK)</option>
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span className="font-medium">语速：{settings.tts.speakingRate.toFixed(1)}x</span>
                <input
                  type="range"
                  min="0.7"
                  max="1.5"
                  step="0.1"
                  value={settings.tts.speakingRate}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      tts: { ...settings.tts, speakingRate: Number(e.target.value) },
                    })
                  }
                  className="w-full mt-2 accent-sky-600"
                />
              </label>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold">零侵入网页生词划线 (CSS.highlights)</h2>
              <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.highlight.enabled}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      highlight: { ...settings.highlight, enabled: e.target.checked },
                    })
                  }
                  className="w-4 h-4 accent-sky-600"
                />
                <span>{settings.highlight.enabled ? '启用' : '停用'}</span>
              </label>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
              基于浏览器原生 CSS Custom Highlight API 绘制冰蓝虚线，不修改网页任何文本节点，完整识别词形变化。
            </p>

            <label className="block space-y-1.5 text-sm">
              <span className="font-medium">站点过滤模式</span>
              <select
                value={settings.highlight.mode}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    highlight: {
                      ...settings.highlight,
                      mode: e.target.value as LuminaSettings['highlight']['mode'],
                    },
                  })
                }
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-sm"
              >
                <option value="blacklist">黑名单模式（排除以下站点）</option>
                <option value="whitelist">白名单模式（仅在以下站点高亮）</option>
                <option value="all">全部站点启用</option>
              </select>
            </label>

            <div className="flex gap-2">
              <input
                type="text"
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addDomain()}
                placeholder="输入域名如 github.com"
                className="flex-1 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-1.5 text-sm"
              />
              <button
                type="button"
                onClick={addDomain}
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium hover:border-sky-500 cursor-pointer"
              >
                添加
              </button>
            </div>

            {settings.highlight.domains.length > 0 && (
              <div className="flex flex-wrap gap-2 text-xs">
                {settings.highlight.domains.map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() =>
                      setSettings({
                        ...settings,
                        highlight: {
                          ...settings.highlight,
                          domains: settings.highlight.domains.filter((x) => x !== d),
                        },
                      })
                    }
                    className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:text-red-600 cursor-pointer"
                  >
                    <span>{d}</span>
                    <span>×</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Section 4: IndexedDB Storage Overview & Backup */}
        <section id="storage" className="space-y-4">
          <h2 className="text-xl font-semibold tracking-tight">IndexedDB 存储与数据备份</h2>
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-4 text-sm">
              <div>
                <p className="text-xs text-slate-500">离线词典词条</p>
                <p className="text-lg font-semibold font-mono-num">{storageInfo.dictWordCount.toLocaleString()}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">已加载词书</p>
                <p className="text-lg font-semibold font-mono-num">{storageInfo.wordbookCount}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">FSRS 记忆词条</p>
                <p className="text-lg font-semibold font-mono-num">{storageInfo.memoryCount}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">历史精读文档</p>
                <p className="text-lg font-semibold font-mono-num">{storageInfo.documentCount}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500">持久化语音缓存</p>
                <p className="text-lg font-semibold font-mono-num">
                  {storageInfo.ttsCacheCount} 条 · {(storageInfo.ttsCacheBytes / 1024 / 1024).toFixed(1)} MB
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
              <button
                type="button"
                onClick={() => void handleExportJson()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-sky-600 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出 JSON 完整备份</span>
              </button>
              <button
                type="button"
                onClick={() => void handleExportAnkiTsv()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-sky-600 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出 Anki TSV 词卡</span>
              </button>
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-slate-700 px-3.5 py-2 text-xs font-medium hover:border-sky-600 cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                <span>导入 JSON 备份恢复</span>
                <input type="file" accept=".json" onChange={(e) => void handleImportJson(e)} className="hidden" />
              </label>
              <button
                type="button"
                onClick={() => {
                  void clearTtsAudioCache().then(() => {
                    refreshStorage();
                    setSavedToast('已清空持久化 TTS 音频缓存');
                  });
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 dark:border-red-900 px-3.5 py-2 text-xs font-medium text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/30 cursor-pointer ml-auto"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>清空语音缓存</span>
              </button>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
};

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <OptionsApp />
    </React.StrictMode>,
  );
}
