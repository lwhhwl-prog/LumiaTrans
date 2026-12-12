import type { LuminaSettings, ProviderId } from '../types/index.ts';

export interface ModelOption {
  id: string;
  label: string;
}

export interface ProviderMeta {
  id: ProviderId;
  name: string;
  shortName: string;
  hotkey: string;
  supportsStreaming: boolean;
  requiresKey: boolean;
  description: string;
}

export const LUMINA_PROVIDERS: ProviderMeta[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    hotkey: '1',
    supportsStreaming: true,
    requiresKey: true,
    description: '高性价比主力模型，支持关闭/分级思考链与实时流式输出',
  },
  {
    id: 'qwen',
    name: '通义千问 Qwen',
    shortName: '千问',
    hotkey: '2',
    supportsStreaming: true,
    requiresKey: true,
    description: '阿里云 Qwen3.8 / Qwen-MT 专业翻译与混合推理模型',
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    shortName: 'Gemini',
    hotkey: '3',
    supportsStreaming: true,
    requiresKey: true,
    description: 'Google 原生多语言大模型，支持流式 SSE 精翻',
  },
  {
    id: 'custom-openai',
    name: '自定义 OpenAI 兼容',
    shortName: '自定义',
    hotkey: '4',
    supportsStreaming: true,
    requiresKey: false,
    description: '兼容 OpenRouter、SiliconFlow、OneAPI、Ollama 本地模型等',
  },
  {
    id: 'youdao',
    name: '有道智云',
    shortName: '有道',
    hotkey: '5',
    supportsStreaming: false,
    requiresKey: true,
    description: '支持通用、计算机、医学、金融专业领域术语翻译',
  },
  {
    id: 'bing',
    name: '必应免费翻译',
    shortName: '必应',
    hotkey: '6',
    supportsStreaming: false,
    requiresKey: false,
    description: '免 Key 微软神经机器翻译，国内直连稳定',
  },
  {
    id: 'google',
    name: 'Google 免费翻译',
    shortName: 'Google',
    hotkey: '7',
    supportsStreaming: false,
    requiresKey: false,
    description: '免 Key Google GTX 翻译，不可达时自动平滑降级至必应',
  },
];

export const LUMINA_PROVIDER_MODELS: Record<
  'deepseek' | 'gemini' | 'qwen' | 'youdao' | 'geminiTts' | 'edgeTts',
  ModelOption[]
> = {
  deepseek: [
    { id: 'deepseek-flash', label: 'DeepSeek-V4.1-Flash (deepseek-flash · 默认)' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro (deepseek-v4-pro · 深度精翻)' },
    { id: 'deepseek-chat', label: 'DeepSeek Chat（兼容旧别名）' },
    { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner（兼容旧别名）' },
  ],
  gemini: [
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite（轻量默认）' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Flash（速度与质量均衡）' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Pro（复杂长难句与专业精翻）' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon（深度学术与技术推理）' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon（多语种高质量主力）' },
  ],
  qwen: [
    { id: 'qwen3.8-flash', label: 'Qwen3.8-Flash（推荐主力）' },
    { id: 'qwen4-max', label: 'Qwen4-Max（高阶主力）' },
    { id: 'qwen3.8-max', label: 'Qwen3.8-Max（深度精翻）' },
    { id: 'qwen3.7-plus', label: 'Qwen3.7-Plus（均衡主力）' },
    { id: 'qwen3.7-flash', label: 'Qwen3.7-Flash（高性价比）' },
    { id: 'qwen-mt-flash', label: 'Qwen-MT-Flash（专用翻译·轻量）' },
    { id: 'qwen-mt-plus', label: 'Qwen-MT-Plus（专用翻译·精翻）' },
    { id: 'qwen-mt-lite', label: 'Qwen-MT-Lite（专用翻译·经济）' },
    { id: 'qwen-plus', label: 'Qwen-Plus（经典主力）' },
    { id: 'qwen-flash', label: 'Qwen-Flash（经典轻量）' },
    { id: 'qwen-max', label: 'Qwen-Max（经典纯非思考）' },
    { id: 'qwen-long', label: 'Qwen-Long（超长文档）' },
  ],
  youdao: [
    { id: 'general', label: '通用领域 (general)' },
    { id: 'computers', label: '计算机科技 (computers)' },
    { id: 'medicine', label: '生物医学 (medicine)' },
    { id: 'finance', label: '金融财经 (finance)' },
  ],
  geminiTts: [
    { id: 'gemini-3.8-flash-lite-tts', label: 'Gemini 3.8 Flash-Lite TTS（默认 · 低延迟原生双语）' },
    { id: 'gemini-3.8-flash-tts', label: 'Gemini 3.8 Flash TTS（自然表现力）' },
    { id: 'gemini-2.5-flash-preview-tts', label: 'Gemini 2.5 Flash Preview TTS（经典轻量）' },
    { id: 'gemini-2.5-pro-preview-tts', label: 'Gemini 2.5 Pro Preview TTS（经典精读）' },
  ],
  edgeTts: [
    { id: 'en-US-AvaMultilingualNeural', label: 'Ava · 旗舰双语女声（推荐）' },
    { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 (Xiaoxiao) · 中文女声（推荐）' },
    { id: 'en-GB-SoniaNeural', label: 'Sonia · 英式女声' },
    { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew · 旗舰双语男声（推荐）' },
    { id: 'zh-CN-YunxiNeural', label: '云希 (Yunxi) · 中文男声' },
    { id: 'en-GB-RyanNeural', label: 'Ryan · 英式男声' },
  ],
};

export const LUMINA_DEFAULTS: LuminaSettings = {
  provider: 'bing',
  targetLang: 'zh-CN',
  style: 'natural',
  triggerMode: 'icon',
  theme: 'adaptive',
  popoverFontSize: 14,
  streamingEnabled: true,
  deepseekThinking: 'disabled',
  qwenThinking: 'disabled',
  models: {
    gemini: 'gemini-3.1-flash-lite',
    deepseek: 'deepseek-flash',
    qwen: 'qwen3.8-flash',
    'custom-openai': 'gpt-4o-mini',
    youdao: 'general',
    bing: 'bing-web-free',
    google: 'gtx-free',
  },
  endpoints: {
    gemini: 'https://generativelanguage.googleapis.com/v1beta',
    deepseek: 'https://api.deepseek.com',
    qwen: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    youdao: 'https://openapi.youdao.com/api',
    bing: 'https://www.bing.com/translator',
    google: 'https://translate.googleapis.com/translate_a/single',
    geminiTts: 'https://generativelanguage.googleapis.com/v1beta',
  },
  apiKeys: {
    gemini: '',
    deepseek: '',
    qwen: '',
    youdaoAppKey: '',
    youdaoAppSecret: '',
    googleTts: '',
    googleTtsServiceAccount: '',
    geminiTts: '',
  },
  customOpenAi: {
    providerName: 'Custom OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    temperature: 0.2,
    thinkingEnabled: false,
  },
  highlight: {
    enabled: true,
    mode: 'blacklist',
    domains: [],
  },
  tts: {
    enabled: true,
    engine: 'edge-tts',
    edgeVoice: 'en-US-AvaMultilingualNeural',
    authMode: 'service_account',
    geminiTtsModel: 'gemini-3.8-flash-lite-tts',
    ttsStylePrompt: '',
    voicePersona: 'Kore',
    englishAccent: 'en-US',
    speakingRate: 1.0,
    pitch: 0.0,
  },
};

export const SETTINGS_STORAGE_KEY = 'luminaSettings';
export const HIGHLIGHT_SET_STORAGE_KEY = 'luminaHighlightSet';

const VALID_PROVIDERS = new Set<ProviderId>([
  'deepseek',
  'qwen',
  'gemini',
  'custom-openai',
  'youdao',
  'bing',
  'google',
]);

export function isLocalhostUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
}

export function assertSafeEndpointUrl(rawUrl: string, allowLocalHttp = false): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`无效的接口地址：${rawUrl}`);
  }
  if (parsed.protocol === 'https:') {
    return parsed;
  }
  if (allowLocalHttp && parsed.protocol === 'http:' && isLocalhostUrl(parsed)) {
    return parsed;
  }
  throw new Error(
    allowLocalHttp
      ? '自定义接口仅允许 https:// 或本地 http://localhost / http://127.0.0.1'
      : '接口地址必须使用安全的 https:// 协议',
  );
}

export function normalizeOpenAiChatEndpoint(rawBaseUrl: string, allowLocalHttp = false): string {
  const parsed = assertSafeEndpointUrl(rawBaseUrl, allowLocalHttp);
  const cleaned = parsed.toString().replace(/\/+$/, '');
  if (/\/chat\/completions$/i.test(cleaned)) {
    return cleaned;
  }
  if (/\/v\d+(?:alpha|beta)?$/i.test(cleaned) || /\/compatible-mode\/v1$/i.test(cleaned)) {
    return `${cleaned}/chat/completions`;
  }
  return `${cleaned}/v1/chat/completions`;
}

export function sanitizeSettings(raw: unknown): LuminaSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<LuminaSettings>;
  const provider: ProviderId =
    input.provider && VALID_PROVIDERS.has(input.provider) ? input.provider : LUMINA_DEFAULTS.provider;
  const fontSizeNum = Number(input.popoverFontSize);
  const popoverFontSize = Number.isFinite(fontSizeNum)
    ? Math.min(20, Math.max(12, Math.round(fontSizeNum)))
    : LUMINA_DEFAULTS.popoverFontSize;

  const tempRaw = Number(input.customOpenAi?.temperature);
  const customTemp = Number.isFinite(tempRaw) ? Math.min(2, Math.max(0, tempRaw)) : 0.2;

  const rateRaw = Number(input.tts?.speakingRate);
  const speakingRate = Number.isFinite(rateRaw) ? Math.min(2.0, Math.max(0.5, rateRaw)) : 1.0;

  const pitchRaw = Number(input.tts?.pitch);
  const pitch = Number.isFinite(pitchRaw) ? Math.min(6.0, Math.max(-6.0, pitchRaw)) : 0.0;

  return {
    provider,
    targetLang: input.targetLang === 'en-US' ? 'en-US' : 'zh-CN',
    style:
      input.style === 'concise' || input.style === 'academic' || input.style === 'literal'
        ? input.style
        : 'natural',
    triggerMode:
      input.triggerMode === 'instant' || input.triggerMode === 'alt' ? input.triggerMode : 'icon',
    theme: input.theme === 'light' || input.theme === 'dark' ? input.theme : 'adaptive',
    popoverFontSize,
    streamingEnabled:
      typeof input.streamingEnabled === 'boolean' ? input.streamingEnabled : LUMINA_DEFAULTS.streamingEnabled,
    deepseekThinking:
      input.deepseekThinking === 'low' ||
      input.deepseekThinking === 'high' ||
      input.deepseekThinking === 'max'
        ? input.deepseekThinking
        : 'disabled',
    qwenThinking: input.qwenThinking === 'enabled' ? 'enabled' : 'disabled',
    models: {
      ...LUMINA_DEFAULTS.models,
      ...(input.models || {}),
    },
    endpoints: {
      ...LUMINA_DEFAULTS.endpoints,
      ...(input.endpoints || {}),
    },
    apiKeys: {
      ...LUMINA_DEFAULTS.apiKeys,
      ...(input.apiKeys || {}),
    },
    customOpenAi: {
      providerName: String(input.customOpenAi?.providerName || LUMINA_DEFAULTS.customOpenAi.providerName).trim() || 'Custom OpenAI',
      baseUrl: String(input.customOpenAi?.baseUrl || LUMINA_DEFAULTS.customOpenAi.baseUrl).trim(),
      apiKey: String(input.customOpenAi?.apiKey || '').trim(),
      model: String(input.customOpenAi?.model || LUMINA_DEFAULTS.customOpenAi.model).trim() || 'gpt-4o-mini',
      temperature: customTemp,
      thinkingEnabled: Boolean(input.customOpenAi?.thinkingEnabled),
    },
    highlight: {
      enabled:
        typeof input.highlight?.enabled === 'boolean'
          ? input.highlight.enabled
          : LUMINA_DEFAULTS.highlight.enabled,
      mode:
        input.highlight?.mode === 'all' || input.highlight?.mode === 'whitelist'
          ? input.highlight.mode
          : 'blacklist',
      domains: Array.isArray(input.highlight?.domains)
        ? Array.from(new Set(input.highlight.domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean)))
        : [],
    },
    tts: {
      ...LUMINA_DEFAULTS.tts,
      ...(input.tts || {}),
      speakingRate,
      pitch,
      englishAccent: input.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US',
      engine:
        input.tts?.engine === 'google-cloud-tts' || input.tts?.engine === 'gemini-tts'
          ? input.tts.engine
          : 'edge-tts',
      authMode: input.tts?.authMode === 'api_key' ? 'api_key' : 'service_account',
    },
  };
}
