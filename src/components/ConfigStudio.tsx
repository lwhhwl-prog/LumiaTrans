import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Volume2, Square, CheckCircle2, AlertCircle, Loader2, PlugZap } from 'lucide-react';
import {
  DEFAULT_ENDPOINTS,
  DEFAULT_GEMINI_TTS_ENDPOINT,
  DEEPSEEK_THINKING_OPTIONS,
  QWEN_THINKING_OPTIONS,
  ENDPOINT_PRESETS,
  GEMINI_TTS_MODEL_OPTIONS,
  MODEL_OPTIONS,
  TARGET_LANGUAGES,
  TRANSLATION_STYLES,
  TTS_STYLE_PRESETS,
  UNIFIED_BILINGUAL_VOICES,
  type DeepSeekThinkingMode,
  type QwenThinkingMode,
  type TtsEngineId,
  type ExtensionConfig,
  type ProviderId,
  type ServerCapabilities,
} from '../types';

interface ConfigStudioProps {
  config: ExtensionConfig;
  capabilities: ServerCapabilities | null;
  onChange: (patch: Partial<ExtensionConfig>) => void;
  onAuditionVoice: (langKey: 'en' | 'zh' | 'mix', text: string, lang: string) => Promise<void>;
  auditioningLang: 'en' | 'zh' | 'mix' | null;
  ttsEngineLabel: string;
}

interface ModelTestState {
  status: 'idle' | 'testing' | 'ok' | 'error';
  message: string;
  latencyMs?: number;
  sampleOutput?: string;
}

const PROVIDER_TABS: Array<{ id: ProviderId; label: string }> = [
  { id: 'deepseek', label: 'DeepSeek' },
  { id: 'youdao', label: '有道翻译' },
  { id: 'bing', label: '必应 · 免费' },
  { id: 'google', label: 'Google · 免费' },
  { id: 'gemini', label: 'Google Gemini' },
  { id: 'qwen', label: 'Alibaba Qwen' },
];

const TTS_ENGINE_TABS: Array<{ id: TtsEngineId; label: string }> = [
  { id: 'google-cloud-tts', label: 'Google Cloud TTS (Chirp 3: HD)' },
  { id: 'gemini-tts', label: 'Gemini-TTS 系列模型' },
];

const TRIGGER_MODES = [
  { id: 'icon', label: '划词显标' },
  { id: 'instant', label: '划词即译' },
  { id: 'alt', label: 'Alt + 划词' },
] as const;

const FEMALE_VOICES = UNIFIED_BILINGUAL_VOICES.filter((v) => v.gender === '女声');
const MALE_VOICES = UNIFIED_BILINGUAL_VOICES.filter((v) => v.gender === '男声');

export const ConfigStudio: React.FC<ConfigStudioProps> = React.memo(({
  config,
  capabilities,
  onChange,
  onAuditionVoice,
  auditioningLang,
  ttsEngineLabel,
}) => {
  const [testState, setTestState] = useState<ModelTestState>({ status: 'idle', message: '' });

  const activeModelValue =
    config.provider === 'gemini'
      ? config.geminiModel
      : config.provider === 'deepseek'
        ? config.deepseekModel
        : config.provider === 'qwen'
          ? config.qwenModel
          : config.provider === 'bing'
            ? 'edge-bing-free'
            : config.provider === 'google'
              ? 'google-gtx-free'
              : config.youdaoDomain;

  const activeEndpointValue =
    config.provider === 'gemini'
      ? config.geminiEndpoint
      : config.provider === 'deepseek'
        ? config.deepseekEndpoint
        : config.provider === 'qwen'
          ? config.qwenEndpoint
          : config.provider === 'bing'
            ? DEFAULT_ENDPOINTS.bing
            : config.provider === 'google'
              ? DEFAULT_ENDPOINTS.google
              : config.youdaoEndpoint;

  const setActiveModel = useCallback(
    (value: string) => {
      if (config.provider === 'gemini') onChange({ geminiModel: value });
      else if (config.provider === 'deepseek') onChange({ deepseekModel: value });
      else if (config.provider === 'qwen') onChange({ qwenModel: value });
      else if (config.provider === 'youdao') onChange({ youdaoDomain: value });
    },
    [config.provider, onChange],
  );

  const setActiveEndpoint = useCallback(
    (value: string) => {
      if (config.provider === 'gemini') onChange({ geminiEndpoint: value });
      else if (config.provider === 'deepseek') onChange({ deepseekEndpoint: value });
      else if (config.provider === 'qwen') onChange({ qwenEndpoint: value });
      else if (config.provider === 'youdao') onChange({ youdaoEndpoint: value });
    },
    [config.provider, onChange],
  );

  useEffect(() => {
    setTestState({ status: 'idle', message: '' });
  }, [config.provider, activeModelValue, activeEndpointValue, config.deepseekThinking, config.qwenThinking]);

  const presetList = MODEL_OPTIONS[config.provider];
  const matchedPreset = useMemo(
    () => presetList.find((m) => m.id === activeModelValue),
    [presetList, activeModelValue],
  );
  const matchedGeminiTts = useMemo(
    () => GEMINI_TTS_MODEL_OPTIONS.find((m) => m.id === config.geminiTtsModel),
    [config.geminiTtsModel],
  );
  const endpointPresets = ENDPOINT_PRESETS[config.provider];
  const isFreeEngine = config.provider === 'bing' || config.provider === 'google';
  const isYoudao = config.provider === 'youdao';
  const isDeepSeek = config.provider === 'deepseek';
  const isQwen = config.provider === 'qwen';
  const isQwenMt = isQwen && /^qwen-mt/i.test(activeModelValue.trim());
  const isGemini38Tts = /^gemini-3\.8-/i.test(config.geminiTtsModel.trim());

  const handleTestConnectivity = useCallback(async () => {
    setTestState({ status: 'testing', message: '正在测试接口连通性…' });
    try {
      const res = await fetch('/api/test-model', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          provider: config.provider,
          model: activeModelValue.trim(),
          endpoint: activeEndpointValue.trim(),
          deepseekThinking: config.deepseekThinking,
          qwenThinking: config.qwenThinking,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setTestState({
          status: 'error',
          message: data.error || `连接失败（HTTP ${res.status}）`,
        });
        return;
      }
      setTestState({
        status: 'ok',
        message: data.fallbackNotice ? `${data.fallbackNotice}（${data.model}）` : `已连通（${data.model}）`,
        latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : undefined,
        sampleOutput: data.sampleOutput,
      });
    } catch {
      setTestState({
        status: 'error',
        message: '网络请求异常，未能连接到测试服务。',
      });
    }
  }, [activeEndpointValue, activeModelValue, config.deepseekThinking, config.provider, config.qwenThinking]);

  const handleTestEnTts = useCallback(() => {
    onAuditionVoice(
      'en',
      'Precision and restraint turn software into an effortless instrument.',
      'en-US',
    );
  }, [onAuditionVoice]);

  const handleTestZhTts = useCallback(() => {
    onAuditionVoice(
      'zh',
      '极简与克制，让阅读与翻译在指尖自然流淌。',
      'zh-CN',
    );
  }, [onAuditionVoice]);

  const handleTestMixTts = useCallback(() => {
    onAuditionVoice(
      'mix',
      '采用 Apple Liquid Glass 设计语言，让 clarity and tactile precision 融入每一次划词阅读。',
      'zh-CN',
    );
  }, [onAuditionVoice]);

  return (
    <section id="studio" className="py-20 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
      <div className="mx-auto max-w-[1160px] px-6 lg:px-8">
        <div className="max-w-2xl mb-10">
          <h2 className="font-display text-[28px] md:text-[32px] font-semibold tracking-[-0.025em] text-slate-950 dark:text-white">
            翻译引擎与双引擎语音配置
          </h2>
          <p className="mt-2.5 text-[15px] leading-relaxed text-slate-600 dark:text-slate-400">
            预置官方最新翻译与语音模型（含 Gemini 3.8 / 2.5 TTS 与 Google Cloud Chirp 3: HD），支持下拉快选或手工自定义，并可一键测试连通性；所有配置在导出 Chrome 扩展时自动写入默认参数，密钥则在插件本机设置页安全填入。
          </p>
        </div>

        {/* Unified Single-Elevation Apple Liquid Glass Configuration Deck */}
        <div className="crystal-panel rounded-[28px] p-6 sm:p-8 lg:p-10">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-10 lg:gap-14 items-start">
            {/* Left Column: Translation Engine (Gemini / DeepSeek / Qwen / Youdao) */}
            <div className="space-y-7">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-display text-[16px] font-semibold text-slate-950 dark:text-white">
                    01. 翻译模型与接口配置
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    DeepSeek · 有道 · 必应 · Google · Gemini · Qwen
                  </span>
                </div>

                <div
                  className="liquid-segment grid grid-cols-2 sm:grid-cols-3 gap-1 p-1 rounded-xl"
                  role="tablist"
                  aria-label="选择翻译引擎"
                >
                  {PROVIDER_TABS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={config.provider === item.id}
                      onClick={() => onChange({ provider: item.id })}
                      className={`py-2 px-2.5 rounded-lg text-xs font-medium transition-all duration-150 whitespace-nowrap cursor-pointer ${
                        config.provider === item.id
                          ? 'liquid-segment-active'
                          : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Free Zero-Key Engine Summary OR Preset/Manual Model Configuration */}
                <div className="space-y-4 pt-1">
                  {isFreeEngine ? (
                    <div className="liquid-well rounded-2xl p-4 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-white">
                          {config.provider === 'bing' ? '微软必应翻译（免费免 Key）' : 'Google 翻译（免费免 Key）'}
                        </span>
                        <span className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          开箱即用 · 无需密钥
                        </span>
                      </div>
                      <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                        {config.provider === 'bing'
                          ? '采用微软 Edge 官方免费翻译通道，国内网络直连极速稳定，原生支持双语文档批量整段对齐翻译；已默认固定在划词浮窗底部快捷栏。'
                          : '采用 Google 免费神经机器翻译接口，语感自然流畅；若国内环境无法直连或超过 4.5 秒无响应，系统将自动静默切换为必应翻译并在角落轻量提示。'}
                      </p>
                      <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                        划词浮窗底部默认固定「DeepSeek · 有道 · 必应」，点击第 4 格「更多 ▾」或按数字键 1–6 可 0ms 秒切全部引擎。
                      </p>
                    </div>
                  ) : (
                    <>
                  <label className="block space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                        {isYoudao ? '官方预设翻译领域（下拉选择）' : '官方最新模型预设（下拉选择）'}
                      </span>
                      <span className="text-[11px] text-slate-400 tabular-nums">
                        共 {presetList.length} 项预设
                      </span>
                    </div>
                    <select
                      value={matchedPreset ? matchedPreset.id : '__custom__'}
                      onChange={(e) => {
                        if (e.target.value !== '__custom__') {
                          setActiveModel(e.target.value);
                        }
                      }}
                      className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
                    >
                      {presetList.map((m) => (
                        <option key={m.id} value={m.id} className="bg-white dark:bg-slate-900">
                          {m.label} — {m.id}
                        </option>
                      ))}
                      {!matchedPreset && (
                        <option value="__custom__" className="bg-white dark:bg-slate-900">
                          自定义：{activeModelValue || '手工输入'}
                        </option>
                      )}
                    </select>
                    {matchedPreset && (
                      <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                        {matchedPreset.note}
                      </p>
                    )}
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      {isYoudao ? '领域参数（支持手工输入）' : '模型名称（支持手工输入任意最新型号）'}
                    </span>
                    <input
                      type="text"
                      value={activeModelValue}
                      onChange={(e) => setActiveModel(e.target.value)}
                      placeholder={isYoudao ? 'general' : presetList[0]?.id}
                      spellCheck={false}
                      className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm font-mono text-slate-900 dark:text-white"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label htmlFor="activeEndpointInput" className="text-xs font-medium text-slate-600 dark:text-slate-300">
                        API 接口地址（URL）
                      </label>
                      <div className="flex items-center gap-2.5 text-[11.5px]">
                        {endpointPresets.map((preset) => (
                          <button
                            key={preset.url}
                            type="button"
                            onClick={() => setActiveEndpoint(preset.url)}
                            className={`transition-colors cursor-pointer ${
                              activeEndpointValue === preset.url
                                ? 'text-[#0071e3] dark:text-[#60aeff] font-medium'
                                : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                            }`}
                          >
                            {preset.label}
                          </button>
                        ))}
                        {activeEndpointValue !== DEFAULT_ENDPOINTS[config.provider] && (
                          <button
                            type="button"
                            onClick={() => setActiveEndpoint(DEFAULT_ENDPOINTS[config.provider])}
                            className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 transition-colors cursor-pointer"
                          >
                            恢复默认
                          </button>
                        )}
                      </div>
                    </div>
                    <input
                      id="activeEndpointInput"
                      type="url"
                      value={activeEndpointValue}
                      onChange={(e) => setActiveEndpoint(e.target.value)}
                      placeholder={DEFAULT_ENDPOINTS[config.provider]}
                      spellCheck={false}
                      className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-[13px] font-mono text-slate-900 dark:text-white"
                    />
                  </div>

                  {isDeepSeek && (
                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                          DeepSeek 思考模式（官方 thinking / reasoning_effort）
                        </span>
                        <span className="text-[11px] text-slate-400">
                          1M 上下文 · 384K 输出
                        </span>
                      </div>
                      <select
                        value={config.deepseekThinking}
                        onChange={(e) => onChange({ deepseekThinking: e.target.value as DeepSeekThinkingMode })}
                        className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
                      >
                        {DEEPSEEK_THINKING_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id} className="bg-white dark:bg-slate-900">
                            {opt.label} — {opt.desc}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {isQwen && !isQwenMt && (
                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                          千问思考模式（官方 enable_thinking）
                        </span>
                        <span className="text-[11px] text-slate-400">
                          qianwenai.com · 1M 上下文
                        </span>
                      </div>
                      <select
                        value={config.qwenThinking}
                        onChange={(e) => onChange({ qwenThinking: e.target.value as QwenThinkingMode })}
                        className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
                      >
                        {QWEN_THINKING_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id} className="bg-white dark:bg-slate-900">
                            {opt.label} — {opt.desc}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {isQwenMt && (
                    <div className="liquid-well rounded-xl px-3.5 py-2.5 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                      已选择千问专用机器翻译模型（<code className="font-mono">{activeModelValue}</code>），调用时将自动启用官方 <code className="font-mono">translation_options</code> 专用翻译协议。
                    </div>
                  )}
                    </>
                  )}

                  {/* Connectivity Test Row */}
                  <div className="pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-900/[0.06] dark:border-white/[0.08]">
                    <div className="flex items-center gap-2 min-w-0 flex-1 text-xs">
                      {testState.status === 'testing' && (
                        <span className="inline-flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                          <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                          <span>{testState.message}</span>
                        </span>
                      )}
                      {testState.status === 'ok' && (
                        <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            {testState.message}
                            {typeof testState.latencyMs === 'number' && (
                              <span className="font-mono tabular-nums"> · {testState.latencyMs}ms</span>
                            )}
                            {testState.sampleOutput ? ` · “${testState.sampleOutput}”` : ''}
                          </span>
                        </span>
                      )}
                      {testState.status === 'error' && (
                        <span className="inline-flex items-start gap-1.5 text-rose-600 dark:text-rose-400 leading-relaxed">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                          <span>{testState.message}</span>
                        </span>
                      )}
                      {testState.status === 'idle' && (
                        <span className="text-slate-500 dark:text-slate-400">
                          {isFreeEngine
                            ? '免配置免费通道已就绪，点击右侧可立即实测翻译延迟'
                            : capabilities && capabilities[config.provider]
                              ? '服务端密钥已就绪，点击右侧立即探测连通性'
                              : isYoudao
                                ? '有道翻译需配置「应用 ID」与「应用密钥」（插件本机设置页可直填）'
                                : '导出 Chrome 插件后可在本机设置页填入该引擎 API Key 与自定义 URL'}
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={handleTestConnectivity}
                      disabled={testState.status === 'testing'}
                      className="liquid-btn-glass inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-medium text-slate-900 dark:text-white hover:text-[#0071e3] dark:hover:text-[#60aeff] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                    >
                      <PlugZap className="w-3.5 h-3.5" />
                      <span>{testState.status === 'testing' ? '测试中…' : '测试模型连通'}</span>
                    </button>
                  </div>

                  {isYoudao && (
                    <div className="liquid-well rounded-xl px-4 py-3 text-xs leading-relaxed text-slate-600 dark:text-slate-400 space-y-1">
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        有道翻译认证说明（应用 ID + 应用密钥）
                      </div>
                      <p>
                        采用有道智云官方 OpenAPI v3（SHA-256 签名）。导出的 Chrome 扩展设置页已内置独立的「管理有道翻译密钥」表单，直接填入你的<strong>应用 ID</strong>与<strong>应用密钥</strong>（支持明文/密文眼睛切换）并点击测试连通即可使用；网页预览环境可通过 Settings &gt; Secrets 配置 <code className="font-mono">YOUDAO_APP_KEY</code> 与 <code className="font-mono">YOUDAO_APP_SECRET</code>。
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Target Language & Style */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5 pt-2">
                <label className="block space-y-2">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">默认目标语言</span>
                  <select
                    value={config.targetLang}
                    onChange={(e) => onChange({ targetLang: e.target.value })}
                    className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
                  >
                    {TARGET_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code} className="bg-white dark:bg-slate-900">
                        {l.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-2">
                  <span className="text-xs font-medium text-slate-600 dark:text-slate-300">译文风格</span>
                  <select
                    value={config.style}
                    onChange={(e) => onChange({ style: e.target.value as ExtensionConfig['style'] })}
                    className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
                  >
                    {TRANSLATION_STYLES.map((s) => (
                      <option key={s.id} value={s.id} className="bg-white dark:bg-slate-900">
                        {s.label} — {s.desc}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Interaction Trigger Mode */}
              <div className="space-y-2.5">
                <span className="text-xs font-medium text-slate-600 dark:text-slate-300 block">划词触发交互</span>
                <div className="liquid-segment grid grid-cols-3 gap-1 p-1 rounded-xl">
                  {TRIGGER_MODES.map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => onChange({ triggerMode: mode.id })}
                      className={`py-2 px-2.5 rounded-lg text-xs font-medium transition-all duration-150 whitespace-nowrap cursor-pointer ${
                        config.triggerMode === mode.id
                          ? 'liquid-segment-active'
                          : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Right Column: Dual-Engine Bilingual Voice Studio (Google Cloud TTS + Gemini-TTS) */}
            <div className="space-y-8 lg:pl-6 lg:border-l lg:border-slate-900/[0.06] lg:dark:border-white/[0.08]">
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <h3 className="font-display text-[16px] font-semibold text-slate-950 dark:text-white">
                    02. 语音朗读引擎（Cloud TTS / Gemini-TTS）
                  </h3>
                  <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    {config.ttsEngine === 'gemini-tts'
                      ? `Gemini-TTS · ${GEMINI_TTS_MODEL_OPTIONS.length} 款预设`
                      : `Chirp 3: HD · ${UNIFIED_BILINGUAL_VOICES.length} 款同声线`}
                  </span>
                </div>

                {/* TTS Engine Switcher */}
                <div
                  className="liquid-segment grid grid-cols-2 gap-1 p-1 rounded-xl"
                  role="tablist"
                  aria-label="选择语音朗读引擎"
                >
                  {TTS_ENGINE_TABS.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={config.ttsEngine === item.id}
                      onClick={() => onChange({ ttsEngine: item.id })}
                      className={`py-2 px-2.5 rounded-lg text-xs font-medium transition-all duration-150 whitespace-nowrap cursor-pointer ${
                        config.ttsEngine === item.id
                          ? 'liquid-segment-active'
                          : 'text-slate-600 hover:text-slate-950 dark:text-slate-400 dark:hover:text-white'
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>

                {/* Gemini-TTS Specific Model + Endpoint + Style Controls */}
                {config.ttsEngine === 'gemini-tts' && (
                  <div className="space-y-4 pt-1">
                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                          Gemini-TTS 官方最新语音模型预设
                        </span>
                        <span className="text-[11px] text-slate-400 tabular-nums">
                          共 {GEMINI_TTS_MODEL_OPTIONS.length} 款模型
                        </span>
                      </div>
                      <select
                        value={matchedGeminiTts ? matchedGeminiTts.id : '__custom__'}
                        onChange={(e) => {
                          if (e.target.value !== '__custom__') {
                            onChange({ geminiTtsModel: e.target.value });
                          }
                        }}
                        className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
                      >
                        {GEMINI_TTS_MODEL_OPTIONS.map((m) => (
                          <option key={m.id} value={m.id} className="bg-white dark:bg-slate-900">
                            {m.label} — {m.id}
                          </option>
                        ))}
                        {!matchedGeminiTts && (
                          <option value="__custom__" className="bg-white dark:bg-slate-900">
                            自定义：{config.geminiTtsModel || '手工输入'}
                          </option>
                        )}
                      </select>
                      {matchedGeminiTts && (
                        <p className="text-[11.5px] text-slate-500 dark:text-slate-400">
                          {matchedGeminiTts.note}
                        </p>
                      )}
                    </label>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <label className="block space-y-1.5">
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                          语音模型名称（支持手工输入）
                        </span>
                        <input
                          type="text"
                          value={config.geminiTtsModel}
                          onChange={(e) => onChange({ geminiTtsModel: e.target.value })}
                          placeholder="gemini-3.8-flash-lite-tts"
                          spellCheck={false}
                          className="liquid-input w-full rounded-xl px-3 py-2 text-[13px] font-mono text-slate-900 dark:text-white"
                        />
                      </label>

                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <label htmlFor="geminiTtsEndpointInput" className="text-xs font-medium text-slate-600 dark:text-slate-300">
                            Gemini-TTS 接口 URL
                          </label>
                          {config.geminiTtsEndpoint !== DEFAULT_GEMINI_TTS_ENDPOINT && (
                            <button
                              type="button"
                              onClick={() => onChange({ geminiTtsEndpoint: DEFAULT_GEMINI_TTS_ENDPOINT })}
                              className="text-[11px] text-[#0071e3] dark:text-[#60aeff] hover:underline cursor-pointer"
                            >
                              恢复默认
                            </button>
                          )}
                        </div>
                        <input
                          id="geminiTtsEndpointInput"
                          type="url"
                          value={config.geminiTtsEndpoint}
                          onChange={(e) => onChange({ geminiTtsEndpoint: e.target.value })}
                          placeholder={DEFAULT_GEMINI_TTS_ENDPOINT}
                          spellCheck={false}
                          className="liquid-input w-full rounded-xl px-3 py-2 text-[12.5px] font-mono text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label htmlFor="ttsStylePromptInput" className="text-xs font-medium text-slate-600 dark:text-slate-300">
                          朗读风格指令（可选{isGemini38Tts ? ' · 原生 speechMetadata.style' : ' · 语调提示'}）
                        </label>
                        <div className="flex items-center gap-2 text-[11px]">
                          {TTS_STYLE_PRESETS.map((preset) => (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => onChange({ ttsStylePrompt: preset.value })}
                              className={`transition-colors cursor-pointer ${
                                config.ttsStylePrompt === preset.value
                                  ? 'text-[#0071e3] dark:text-[#60aeff] font-medium'
                                  : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                              }`}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <input
                        id="ttsStylePromptInput"
                        type="text"
                        value={config.ttsStylePrompt}
                        onChange={(e) => onChange({ ttsStylePrompt: e.target.value })}
                        placeholder="留空即自动根据语速与中英混读语境生成最佳自然口音"
                        className="liquid-input w-full rounded-xl px-3.5 py-2 text-[13px] text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                )}

                {/* Unified Single Voice Persona Selector (Shared by BOTH Chirp 3: HD and Gemini-TTS) */}
                <div className="space-y-4">
                  <label className="block space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                        统一双语音色（自动适配纯中文 / 纯英文 / 中英混读）
                      </span>
                      <span className="text-[11px] font-mono text-slate-400">
                        {config.ttsEngine === 'gemini-tts' ? 'Gemini Prebuilt Voice' : 'Chirp 3: HD'}
                      </span>
                    </div>
                    <select
                      value={config.voicePersona}
                      onChange={(e) => onChange({ voicePersona: e.target.value })}
                      className="liquid-input w-full rounded-xl px-3.5 py-2.5 text-sm text-slate-900 dark:text-white"
                    >
                      <optgroup label="女声（Chirp 3: HD & Gemini-TTS 通用）">
                        {FEMALE_VOICES.map((v) => (
                          <option key={v.id} value={v.id} className="bg-white dark:bg-slate-900">
                            {v.recommended ? '★ ' : ''}{v.label} — {v.note}
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="男声（Chirp 3: HD & Gemini-TTS 通用）">
                        {MALE_VOICES.map((v) => (
                          <option key={v.id} value={v.id} className="bg-white dark:bg-slate-900">
                            {v.recommended ? '★ ' : ''}{v.label} — {v.note}
                          </option>
                        ))}
                      </optgroup>
                    </select>
                  </label>

                  {config.ttsEngine === 'gemini-tts' ? (
                    <div className="liquid-well rounded-xl px-4 py-3 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400 space-y-1">
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        Gemini-TTS 原生端到端双语合成（<code className="font-mono">{config.geminiTtsModel}</code> · <code className="font-mono">{config.voicePersona}</code>）
                      </div>
                      <p>
                        单次请求即可在统一声线下自然完成纯中、纯英及复杂中英混读；导出 Chrome 插件后<strong>默认自动复用 Gemini API Key</strong>（无需重复填写，也可单独配置专用 Key），并自动兼容 Gemini 3.8 原生 WAV 与 Gemini 2.5 PCM 音频流。
                      </p>
                    </div>
                  ) : (
                    <div className="liquid-well rounded-xl px-4 py-3 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-400 space-y-1">
                      <div className="font-medium text-slate-800 dark:text-slate-200">
                        低延时中英混读架构（自动映射 <code className="font-mono">cmn-CN / en-US-Chirp3-HD-{config.voicePersona}</code>）
                      </div>
                      <p>
                        纯中、纯英或含单个英文词的中文句走<strong>单次直出快车道</strong>；遇到多词英文短语或英文夹中文时，自动切分并<strong>全并发请求同一说话人声线</strong>，本地执行静音裁剪与响度均衡无缝拼接，确保同音色、地道口音且总延时接近单次请求。
                      </p>
                    </div>
                  )}
                </div>

                {/* Speaking Rate Slider */}
                <div className="pt-2 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-600 dark:text-slate-300">朗读语速</span>
                    <span className="font-mono tabular-nums text-slate-900 dark:text-white">
                      {config.speakingRate.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min="0.75"
                    max="1.40"
                    step="0.05"
                    value={config.speakingRate}
                    onChange={(e) => onChange({ speakingRate: Number(e.target.value) })}
                    className="w-full accent-[#0071e3] cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] font-mono tabular-nums text-slate-400">
                    <span>0.75× 慢速精听</span>
                    <span>1.00× 标准</span>
                    <span>1.40× 快捷</span>
                  </div>
                </div>

                {/* Dedicated English, Chinese & Mixed Bilingual TTS Test Buttons */}
                <div className="pt-4 border-t border-slate-900/[0.06] dark:border-white/[0.08] space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      onClick={handleTestEnTts}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                        auditioningLang === 'en'
                          ? 'liquid-btn-primary'
                          : 'bg-slate-950 text-white hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100'
                      }`}
                    >
                      {auditioningLang === 'en' ? (
                        <Square className="w-3.5 h-3.5 fill-current" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span>{auditioningLang === 'en' ? '停止英文' : '测试英文朗读'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleTestZhTts}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                        auditioningLang === 'zh'
                          ? 'liquid-btn-primary'
                          : 'liquid-btn-glass text-slate-900 dark:text-white hover:text-[#0071e3] dark:hover:text-[#60aeff]'
                      }`}
                    >
                      {auditioningLang === 'zh' ? (
                        <Square className="w-3.5 h-3.5 fill-current" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span>{auditioningLang === 'zh' ? '停止中文' : '测试中文朗读'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={handleTestMixTts}
                      className={`inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-medium transition-all whitespace-nowrap cursor-pointer ${
                        auditioningLang === 'mix'
                          ? 'liquid-btn-primary'
                          : 'liquid-btn-glass text-slate-900 dark:text-white hover:text-[#0071e3] dark:hover:text-[#60aeff]'
                      }`}
                    >
                      {auditioningLang === 'mix' ? (
                        <Square className="w-3.5 h-3.5 fill-current" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5" />
                      )}
                      <span>{auditioningLang === 'mix' ? '停止混读' : '测试中英混读'}</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-500 dark:text-slate-400">
                    <span>
                      {auditioningLang === 'en'
                        ? config.ttsEngine === 'gemini-tts'
                          ? `正在试听英文：${config.geminiTtsModel} · ${config.voicePersona}`
                          : `正在试听英文：en-US-Chirp3-HD-${config.voicePersona}`
                        : auditioningLang === 'zh'
                          ? config.ttsEngine === 'gemini-tts'
                            ? `正在试听中文：${config.geminiTtsModel} · ${config.voicePersona}`
                            : `正在试听中文：cmn-CN-Chirp3-HD-${config.voicePersona}`
                          : auditioningLang === 'mix'
                            ? config.ttsEngine === 'gemini-tts'
                              ? `正在试听中英混读：${config.geminiTtsModel} · ${config.voicePersona}`
                              : `正在试听中英混读：Chirp 3: HD · ${config.voicePersona}`
                            : `当前朗读引擎：${ttsEngineLabel}`}
                    </span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {config.ttsEngine === 'gemini-tts'
                        ? 'generativelanguage.googleapis.com'
                        : 'texttospeech.googleapis.com'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
});
