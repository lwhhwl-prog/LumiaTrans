export type ProviderId = 'gemini' | 'deepseek' | 'qwen' | 'youdao' | 'bing' | 'google';
export const PINNED_QUICK_PROVIDERS: ProviderId[] = ['deepseek', 'youdao', 'bing'];
export const OVERFLOW_QUICK_PROVIDERS: ProviderId[] = ['gemini', 'qwen', 'google'];
export const ALL_QUICK_PROVIDERS: ProviderId[] = ['deepseek', 'youdao', 'bing', 'gemini', 'qwen', 'google'];

export const PROVIDER_META: Record<
  ProviderId,
  { shortLabel: string; label: string; group: 'free' | 'ai'; badge: string; note: string }
> = {
  deepseek: { shortLabel: 'DeepSeek', label: 'DeepSeek', group: 'ai', badge: 'AI', note: 'V4.1-Flash · 高性价比精翻' },
  youdao: { shortLabel: '有道', label: '有道翻译', group: 'ai', badge: '词典', note: '有道智云 v3 · 权威中英词典' },
  bing: { shortLabel: '必应', label: '必应翻译', group: 'free', badge: '免 Key', note: '微软必应官方 · 国内直连稳定快速' },
  google: { shortLabel: 'Google', label: 'Google 翻译', group: 'free', badge: '免 Key', note: '免费神经翻译 · 不可达自动切必应' },
  gemini: { shortLabel: 'Gemini', label: 'Gemini', group: 'ai', badge: 'AI', note: 'Google Gemini · 深度语境理解' },
  qwen: { shortLabel: 'Qwen', label: '通义千问', group: 'ai', badge: 'AI', note: 'Qwen3.8 / Qwen-MT · 细腻中文语感' },
};
export type TriggerMode = 'icon' | 'instant' | 'alt';
export type CrystalTheme = 'adaptive' | 'light' | 'dark';
export type TranslationStyle = 'natural' | 'concise' | 'academic' | 'business';
export type DeepSeekThinkingMode = 'disabled' | 'low' | 'high' | 'max';
export type QwenThinkingMode = 'disabled' | 'enabled';
export type TtsEngineId = 'edge-tts' | 'google-cloud-tts' | 'gemini-tts';
export type EnglishAccent = 'en-US' | 'en-GB';

export interface ExtensionConfig {
  provider: ProviderId;
  geminiModel: string;
  deepseekModel: string;
  deepseekThinking: DeepSeekThinkingMode;
  qwenModel: string;
  qwenThinking: QwenThinkingMode;
  youdaoDomain: string;
  geminiEndpoint: string;
  deepseekEndpoint: string;
  qwenEndpoint: string;
  youdaoEndpoint: string;
  targetLang: string;
  style: TranslationStyle;
  triggerMode: TriggerMode;
  theme: CrystalTheme;
  popoverFontSize: number;
  ttsEngine: TtsEngineId;
  edgeVoice: string;
  geminiTtsModel: string;
  geminiTtsEndpoint: string;
  ttsStylePrompt: string;
  voicePersona: string;
  englishAccent: EnglishAccent;
  speakingRate: number;
  pitch: number;
}

export interface TranslationResult {
  sourceText: string;
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  provider: ProviderId;
  model: string;
  elapsedMs: number;
  timestamp: number;
  fallbackFrom?: string;
  fallbackNotice?: string;
}

export interface WordMorphemePart {
  part: string;
  kind: 'prefix' | 'root' | 'suffix';
  meaning: string;
}

export interface WordCognate {
  word: string;
  gloss: string;
}

export interface WordEtymology {
  hasEtymology: boolean;
  summary: string;
  parts: WordMorphemePart[];
  mnemonic: string;
  cognates: WordCognate[];
  source?: 'ai' | 'local';
}

export interface WordDictBookMembership {
  id: string;
  name: string;
  status: VocabStatus;
  lookupCount: number;
}

export interface WordDictBadgeInfo {
  canonicalWord: string;
  matchedViaLemma?: boolean;
  inflectedFrom?: string;
  pos?: string;
  tag?: string;
  bnc?: number;
  frq?: number;
  collins?: number;
  oxford?: 0 | 1;
  exchange?: string;
  definition?: string;
  translation?: string;
  inBooks: WordDictBookMembership[];
  fromLocalSqlite: boolean;
  demotedFromMastered?: boolean;
}

export interface WordInsightsResult {
  word: string;
  phoneticUk: string;
  phoneticUs: string;
  quickTranslation?: string;
  exampleSentence?: string;
  exampleSentenceZh?: string;
  etymology: WordEtymology | null;
  etymologyEligible: boolean;
  cached?: boolean;
  dictInfo?: WordDictBadgeInfo | null;
}

export type VocabStatus = 'new' | 'learning' | 'mastered';
export type VocabSrsGrade = 'again' | 'hard' | 'good' | 'easy';

export interface VocabEntry {
  id: string;
  word: string;
  translation: string;
  phoneticUs?: string;
  phoneticUk?: string;
  contextSentence?: string;
  contextSentenceZh?: string;
  sourceTitle?: string;
  sourceUrl?: string;
  sourceDomain?: string;
  etymologySummary?: string;
  etymologyMnemonic?: string;
  tags?: string[];
  status: VocabStatus;
  lookupCount: number;
  reviewCount: number;
  nextReviewAt: number;
  createdAt: number;
  updatedAt: number;
}

export interface ServerCapabilities {
  gemini: boolean;
  deepseek: boolean;
  qwen: boolean;
  youdao: boolean;
  bing: boolean;
  google: boolean;
  edgeTtsReady?: boolean;
  googleCloudTts: boolean;
  geminiTtsReady: boolean;
}

export interface ExtensionFile {
  name: string;
  content: string;
  size: number;
}

export interface EndpointPreset {
  label: string;
  url: string;
}

export const DEFAULT_ENDPOINTS: Record<ProviderId, string> = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  deepseek: 'https://api.deepseek.com',
  qwen: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
  youdao: 'https://openapi.youdao.com/api',
  bing: 'https://www.bing.com/translator',
  google: 'https://translate.googleapis.com',
};

export const ENDPOINT_PRESETS: Record<ProviderId, EndpointPreset[]> = {
  gemini: [
    { label: '官方 v1beta', url: 'https://generativelanguage.googleapis.com/v1beta' },
  ],
  deepseek: [
    { label: '官方 Base URL', url: 'https://api.deepseek.com' },
    { label: 'Chat Completions', url: 'https://api.deepseek.com/chat/completions' },
    { label: 'OpenAI v1', url: 'https://api.deepseek.com/v1/chat/completions' },
  ],
  qwen: [
    { label: '千问AI平台官方', url: 'https://maas.qianwenaiapi.com/compatible-mode/v1' },
    { label: '千问平台·北京', url: 'https://cn-beijing.maas.qianwenaiapi.com/compatible-mode/v1' },
    { label: '百炼·北京兼容', url: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { label: '百炼·新加坡', url: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
  ],
  youdao: [
    { label: '有道智云官方 v3', url: 'https://openapi.youdao.com/api' },
  ],
  bing: [
    { label: '微软必应官方免 Key 通道', url: 'https://www.bing.com/translator' },
  ],
  google: [
    { label: 'Google 官方免 Key 通道', url: 'https://translate.googleapis.com' },
  ],
};

export const DEEPSEEK_THINKING_OPTIONS: Array<{ id: DeepSeekThinkingMode; label: string; desc: string }> = [
  { id: 'disabled', label: '关闭思考（默认）', desc: '非思考模式，直接输出译文，延迟低、节省 Token' },
  { id: 'low', label: '轻度思考（low）', desc: '短思维链润色，兼顾速度与准确度' },
  { id: 'high', label: '标准思考（high）', desc: 'DeepSeek 官方默认思考强度，适合复杂长句' },
  { id: 'max', label: '深度思考（max）', desc: '深度推理模式，适合学术论文与专业精翻' },
];

export const QWEN_THINKING_OPTIONS: Array<{ id: QwenThinkingMode; label: string; desc: string }> = [
  { id: 'disabled', label: '关闭思考（默认）', desc: 'enable_thinking: false · 划词直出译文，响应迅速' },
  { id: 'enabled', label: '开启深度思考（enable_thinking）', desc: '适用于 Qwen4 / Qwen3.8 等混合思考模型长难句精翻' },
];

export const MODEL_OPTIONS: Record<ProviderId, Array<{ id: string; label: string; note: string }>> = {
  gemini: [
    { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite', note: '低延迟、高性价比，日常划词默认选择（高负载时自动回退备用）' },
    { id: 'gemini-4-hydrogen', label: 'Gemini 4 Flash', note: 'gemini-4-hydrogen · 低延迟高质量日常翻译' },
    { id: 'gemini-4-hydrogen:medium', label: 'Gemini 4 Flash · 精翻', note: 'gemini-4-hydrogen · 增强语境推理，适合长难句与论文' },
    { id: 'gemini-4-neon', label: 'Gemini 4 Pro', note: 'gemini-4-neon · 专业精翻与复杂语境理解' },
    { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon', note: 'gemini-4-carbon · 深度学术与技术文档翻译' },
    { id: 'gemini-4-argon', label: 'Gemini 4 Argon', note: 'gemini-4-argon · 多语种高质量主力模型' },
  ],
  deepseek: [
    { id: 'deepseek-flash', label: 'DeepSeek-V4.1-Flash（默认）', note: 'DeepSeek-V4.1-Flash-1017 · 1M 上下文 / 384K 输出 · 输入 1~2元/M，输出 4~8元/M（空闲半价）' },
    { id: 'deepseek-v4-pro', label: 'DeepSeek-V4-Pro（深度精翻）', note: 'DeepSeek-V4-Pro-0813 · 1M 上下文 / 384K 输出 · 输入 4.5~9元/M，输出 13.5~27元/M（空闲半价）' },
    { id: 'deepseek-chat', label: 'DeepSeek Chat（兼容旧别名）', note: 'deepseek-chat · 兼容历史配置' },
    { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner（兼容旧别名）', note: 'deepseek-reasoner · 兼容历史配置' },
  ],
  qwen: [
    { id: 'qwen3.8-flash', label: 'Qwen3.8-Flash（推荐主力）', note: '轻量快速多模态 · 1M 上下文 · 输入 ¥0.8 / 输出 ¥2.7/M（含 100 万免费额度）' },
    { id: 'qwen4-max', label: 'Qwen4-Max（高阶主力）', note: '高阶上下文理解 · 1M 上下文 · 输入 ¥10 / 输出 ¥30/M（含 100 万免费额度）' },
    { id: 'qwen3.8-max', label: 'Qwen3.8-Max（深度精翻）', note: '1M 上下文 · 混合思考 · 输入 ¥12 / 输出 ¥36/M（含 100 万免费额度）' },
    { id: 'qwen3.7-plus', label: 'Qwen3.7-Plus（均衡主力）', note: '1M 上下文 · 0~256K 输入 ¥2 / 输出 ¥8/M（含 100 万免费额度）' },
    { id: 'qwen3.7-flash', label: 'Qwen3.7-Flash（高性价比）', note: '1M 上下文 · 0~32K 输入 ¥0.2 / 输出 ¥0.8/M' },
    { id: 'qwen-mt-flash', label: 'Qwen-MT-Flash（专用翻译·轻量）', note: '专用机器翻译 · 自动适配 translation_options · 输入 ¥0.7 / 输出 ¥1.95/M' },
    { id: 'qwen-mt-plus', label: 'Qwen-MT-Plus（专用翻译·精翻）', note: '专用机器翻译 · 自动适配 translation_options · 输入 ¥1.8 / 输出 ¥5.4/M' },
    { id: 'qwen-mt-lite', label: 'Qwen-MT-Lite（专用翻译·经济）', note: '轻量机器翻译 · 自动适配 translation_options · 输入 ¥0.6 / 输出 ¥1.6/M' },
    { id: 'qwen-plus', label: 'Qwen-Plus（经典主力）', note: '经典稳定版 · 0~128K 输入 ¥0.8 / 非思考输出 ¥2/M' },
    { id: 'qwen-flash', label: 'Qwen-Flash（经典轻量）', note: '经典轻量版 · 0~128K 输入 ¥0.15 / 输出 ¥1.5/M' },
    { id: 'qwen-max', label: 'Qwen-Max（经典纯非思考）', note: '经典非思考模型 · 输入 ¥2.4 / 输出 ¥9.6/M' },
    { id: 'qwen-long', label: 'Qwen-Long（超长文档）', note: '超长段落与论文专业翻译 · 输入 ¥0.5 / 输出 ¥2/M' },
  ],
  youdao: [
    { id: 'general', label: '通用领域（general）', note: '有道智云 v3 · 常用中英词典与句段翻译' },
    { id: 'computers', label: '计算机科技（computers）', note: '有道智云 v3 · IT、开发与技术文档术语增强' },
    { id: 'medicine', label: '生物医学（medicine）', note: '有道智云 v3 · 医学论文与专业词汇增强' },
    { id: 'finance', label: '金融财经（finance）', note: '有道智云 v3 · 金融财报与商业术语增强' },
  ],
  bing: [
    { id: 'bing-web-free', label: '微软必应免费通道（免 Key）', note: '国内直连稳定快速，无需申请任何 API 密钥' },
  ],
  google: [
    { id: 'google-gtx-free', label: 'Google 免费翻译（免 Key）', note: 'Google 神经机器翻译 · 不可达时自动静默切换必应翻译' },
  ],
};

export const TARGET_LANGUAGES = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'en-US', label: 'English' },
];

export const TRANSLATION_STYLES: Array<{ id: TranslationStyle; label: string; desc: string }> = [
  { id: 'natural', label: '信达雅', desc: '自然贴合母语表达' },
  { id: 'concise', label: '极简精准', desc: '短小干练直击词义' },
  { id: 'academic', label: '学术专业', desc: '严谨保留学科术语' },
  { id: 'business', label: '商务地道', desc: '得体克制的职场语体' },
];

export interface UnifiedVoiceOption {
  id: string;
  label: string;
  tier: 'Chirp 3: HD / Gemini-TTS';
  gender: '女声' | '男声';
  note: string;
  recommended?: boolean;
}

export const DEFAULT_GEMINI_TTS_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta';

export const GEMINI_TTS_MODEL_OPTIONS: Array<{ id: string; label: string; note: string }> = [
  {
    id: 'gemini-3.8-flash-lite-tts',
    label: 'Gemini 3.8 Flash-Lite TTS（默认）',
    note: '低延迟原生双语语音模型 · 单次请求直出中英混读 WAV，兼顾响应速度与成本',
  },
  {
    id: 'gemini-3.8-flash-tts',
    label: 'Gemini 3.8 Flash TTS（自然表现力）',
    note: '细腻韵律生成式语音 · 细节自然，原生支持 speechMetadata.style 风格指令',
  },
  {
    id: 'gemini-2.5-flash-preview-tts',
    label: 'Gemini 2.5 Flash Preview TTS（经典轻量）',
    note: '经典低延迟生成式语音模型 · 稳定支持多语种与中英自然朗读（自动封装标准 WAV 播放）',
  },
  {
    id: 'gemini-2.5-pro-preview-tts',
    label: 'Gemini 2.5 Pro Preview TTS（经典精读）',
    note: '经典长句语音模型 · 适合长段精读、播客旁白与复杂语境朗读',
  },
];

export const TTS_STYLE_PRESETS: Array<{ label: string; value: string }> = [
  { label: '默认自然双语', value: '' },
  { label: '播客温暖质感', value: 'Warm, refined podcast host with crisp natural pronunciation' },
  { label: '新闻清晰干练', value: 'Crisp, articulate news anchor delivery' },
  { label: '慢速跟读教学', value: 'Calm, patient language tutor enunciating clearly' },
];

export const UNIFIED_BILINGUAL_VOICES: UnifiedVoiceOption[] = [
  { id: 'Kore', label: 'Kore · 双语女声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '女声', note: '知性克制、清晰自然（双引擎原生支持）', recommended: true },
  { id: 'Aoede', label: 'Aoede · 双语女声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '女声', note: '温暖柔和、播客朗读感（双引擎原生支持）', recommended: true },
  { id: 'Leda', label: 'Leda · 双语女声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '女声', note: '轻快柔和、适合长文精读（双引擎原生支持）' },
  { id: 'Zephyr', label: 'Zephyr · 双语女声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '女声', note: '明亮干练、清晰播报感（双引擎原生支持）' },
  { id: 'Charon', label: 'Charon · 双语男声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '男声', note: '沉稳自然、清晰低沉（双引擎原生支持）', recommended: true },
  { id: 'Fenrir', label: 'Fenrir · 双语男声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '男声', note: '饱满有力、纪录片旁白感（双引擎原生支持）' },
  { id: 'Puck', label: 'Puck · 双语男声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '男声', note: '轻快自然、日常口语感（双引擎原生支持）' },
  { id: 'Orus', label: 'Orus · 双语男声', tier: 'Chirp 3: HD / Gemini-TTS', gender: '男声', note: '理性冷静、科技论文感（双引擎原生支持）' },
];

export interface EdgeVoiceOption {
  id: string;
  label: string;
  gender: '女声' | '男声';
  localeTag: string;
  note: string;
  recommended?: boolean;
}

export const DEFAULT_EDGE_VOICE = 'en-US-AvaMultilingualNeural';

export const EDGE_TTS_VOICES: EdgeVoiceOption[] = [
  {
    id: 'en-US-AvaMultilingualNeural',
    label: 'Ava · 旗舰双语女声',
    gender: '女声',
    localeTag: '中英混读 / 美音',
    note: '微软旗舰多语种神经音色，中英混排一句直出、自然温暖',
    recommended: true,
  },
  {
    id: 'zh-CN-XiaoxiaoNeural',
    label: '晓晓 (Xiaoxiao) · 中文女声',
    gender: '女声',
    localeTag: '简体中文',
    note: '微软最受欢迎中文女声，清晰亲切（读纯英自动切配对口音）',
    recommended: true,
  },
  {
    id: 'en-GB-SoniaNeural',
    label: 'Sonia · 英式女声',
    gender: '女声',
    localeTag: '标准英音',
    note: '优雅清晰伦敦英音（读中文时自动切晓晓女声）',
  },
  {
    id: 'en-US-AndrewMultilingualNeural',
    label: 'Andrew · 旗舰双语男声',
    gender: '男声',
    localeTag: '中英混读 / 美音',
    note: '温暖播客质感男声，原生流畅中英混读',
    recommended: true,
  },
  {
    id: 'zh-CN-YunxiNeural',
    label: '云希 (Yunxi) · 中文男声',
    gender: '男声',
    localeTag: '简体中文',
    note: '沉稳自然中文男声，适合长文精读与双语对照',
  },
  {
    id: 'en-GB-RyanNeural',
    label: 'Ryan · 英式男声',
    gender: '男声',
    localeTag: '标准英音',
    note: '地道沉稳英式男声（读中文时自动切云希男声）',
  },
];
