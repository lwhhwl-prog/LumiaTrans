// Lumina Translate — Default Configuration & Official Model Catalog
const LUMINA_DEFAULTS = {
  provider: 'deepseek',
  targetLang: 'zh-CN',
  style: 'natural',
  triggerMode: 'icon', // 'icon' | 'instant' | 'alt'
  theme: 'adaptive',   // 'light' | 'dark' | 'adaptive'
  popoverFontSize: 14, // 12 - 20 px
  deepseekThinking: 'disabled', // 'disabled' | 'low' | 'high' | 'max'
  qwenThinking: 'disabled', // 'disabled' | 'enabled'
  models: {
    gemini: 'gemini-3.1-flash-lite',
    deepseek: 'deepseek-flash',
    qwen: 'qwen3.8-flash',
    youdao: 'general',
    bing: 'bing-web-free',
    google: 'gtx-free'
  },
  endpoints: {
    gemini: 'https://generativelanguage.googleapis.com/v1beta',
    deepseek: 'https://api.deepseek.com',
    qwen: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
    youdao: 'https://openapi.youdao.com/api',
    bing: 'https://www.bing.com/translator',
    google: 'https://translate.googleapis.com/translate_a/single',
    geminiTts: 'https://generativelanguage.googleapis.com/v1beta'
  },
  apiKeys: {
    gemini: '',
    deepseek: '',
    qwen: '',
    youdaoAppKey: '',
    youdaoAppSecret: '',
    googleTts: '',
    googleTtsServiceAccount: '',
    geminiTts: ''
  },
  tts: {
    enabled: true,
    engine: 'edge-tts', // 'edge-tts' | 'google-cloud-tts' | 'gemini-tts'
    defaultMigratedToEdge: true,
    edgeVoice: 'en-US-AvaMultilingualNeural',
    authMode: 'service_account', // 'service_account' | 'api_key'
    geminiTtsModel: 'gemini-3.8-flash-lite-tts',
    ttsStylePrompt: '',
    voicePersona: 'Kore',
    englishAccent: 'en-US', // 'en-US' | 'en-GB'
    speakingRate: 1.0,
    pitch: 0.0
  }
};

const LUMINA_PROVIDER_MODELS = {
  deepseek: [
    { id: 'deepseek-flash', label: 'DeepSeek-V4.1-Flash (deepseek-flash · 默认)' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro (deepseek-v4-pro · 深度精翻)' },
    { id: 'deepseek-chat', label: 'DeepSeek Chat（兼容旧别名）' },
    { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner（兼容旧别名）' }
  ],
  gemini: [
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite（轻量默认）' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Flash（速度与质量均衡）' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Pro（复杂长难句与专业精翻）' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon（深度学术与技术推理）' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon（多语种高质量主力）' }
  ],
  qwen: [
    { id: 'qwen3.8-flash', label: 'Qwen3.8-Flash（推荐主力 · ¥0.8/¥2.7/M）' },
    { id: 'qwen4-max', label: 'Qwen4-Max（高阶主力 · ¥10/¥30/M）' },
    { id: 'qwen3.8-max', label: 'Qwen3.8-Max（深度精翻 · ¥12/¥36/M）' },
    { id: 'qwen3.7-plus', label: 'Qwen3.7-Plus（均衡主力 · ¥2/¥8/M）' },
    { id: 'qwen3.7-flash', label: 'Qwen3.7-Flash（高性价比 · ¥0.2/¥0.8/M）' },
    { id: 'qwen-mt-flash', label: 'Qwen-MT-Flash（专用翻译·轻量）' },
    { id: 'qwen-mt-plus', label: 'Qwen-MT-Plus（专用翻译·精翻）' },
    { id: 'qwen-mt-lite', label: 'Qwen-MT-Lite（专用翻译·经济）' },
    { id: 'qwen-plus', label: 'Qwen-Plus（经典主力）' },
    { id: 'qwen-flash', label: 'Qwen-Flash（经典轻量）' },
    { id: 'qwen-max', label: 'Qwen-Max（经典纯非思考）' },
    { id: 'qwen-long', label: 'Qwen-Long（超长文档）' }
  ],
  youdao: [
    { id: 'general', label: '通用领域 (general)' },
    { id: 'computers', label: '计算机科技 (computers)' },
    { id: 'medicine', label: '生物医学 (medicine)' },
    { id: 'finance', label: '金融财经 (finance)' }
  ],
  geminiTts: [
    { id: 'gemini-3.8-flash-lite-tts', label: 'Gemini 3.8 Flash-Lite TTS（默认 · 低延迟原生双语）' },
    { id: 'gemini-3.8-flash-tts', label: 'Gemini 3.8 Flash TTS（自然表现力）' },
    { id: 'gemini-2.5-flash-preview-tts', label: 'Gemini 2.5 Flash Preview TTS（经典轻量）' },
    { id: 'gemini-2.5-pro-preview-tts', label: 'Gemini 2.5 Pro Preview TTS（经典精读）' }
  ],
  edgeTts: [
    { id: 'en-US-AvaMultilingualNeural', label: 'Ava · 旗舰双语女声（推荐）' },
    { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 (Xiaoxiao) · 中文女声（推荐）' },
    { id: 'en-GB-SoniaNeural', label: 'Sonia · 英式女声' },
    { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew · 旗舰双语男声（推荐）' },
    { id: 'zh-CN-YunxiNeural', label: '云希 (Yunxi) · 中文男声' },
    { id: 'en-GB-RyanNeural', label: 'Ryan · 英式男声' }
  ]
};

if (typeof globalThis !== 'undefined') {
  globalThis.LUMINA_DEFAULTS = LUMINA_DEFAULTS;
  globalThis.LUMINA_PROVIDER_MODELS = LUMINA_PROVIDER_MODELS;
}
