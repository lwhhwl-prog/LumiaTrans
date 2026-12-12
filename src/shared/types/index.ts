export type ProviderId =
  | 'deepseek'
  | 'qwen'
  | 'gemini'
  | 'custom-openai'
  | 'youdao'
  | 'bing'
  | 'google';

export type TtsEngine = 'edge-tts' | 'google-cloud-tts' | 'gemini-tts';

export type TargetLanguage = 'zh-CN' | 'en-US';
export type TranslationStyle = 'natural' | 'concise' | 'academic' | 'literal';
export type TriggerMode = 'icon' | 'instant' | 'alt';
export type ThemeMode = 'light' | 'dark' | 'adaptive';
export type DeepSeekThinkingMode = 'disabled' | 'low' | 'high' | 'max';
export type QwenThinkingMode = 'disabled' | 'enabled';

export interface CustomOpenAiConfig {
  providerName: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  thinkingEnabled: boolean;
}

export interface HighlightConfig {
  enabled: boolean;
  mode: 'all' | 'whitelist' | 'blacklist';
  domains: string[];
}

export interface TtsConfig {
  enabled: boolean;
  engine: TtsEngine;
  edgeVoice: string;
  authMode: 'service_account' | 'api_key';
  geminiTtsModel: string;
  ttsStylePrompt: string;
  voicePersona: string;
  englishAccent: 'en-US' | 'en-GB';
  speakingRate: number;
  pitch: number;
}

export interface LuminaSettings {
  provider: ProviderId;
  targetLang: TargetLanguage;
  style: TranslationStyle;
  triggerMode: TriggerMode;
  theme: ThemeMode;
  popoverFontSize: number;
  streamingEnabled: boolean;
  deepseekThinking: DeepSeekThinkingMode;
  qwenThinking: QwenThinkingMode;
  models: Record<ProviderId, string>;
  endpoints: {
    gemini: string;
    deepseek: string;
    qwen: string;
    youdao: string;
    bing: string;
    google: string;
    geminiTts: string;
  };
  apiKeys: {
    gemini: string;
    deepseek: string;
    qwen: string;
    youdaoAppKey: string;
    youdaoAppSecret: string;
    googleTts: string;
    googleTtsServiceAccount: string;
    geminiTts: string;
  };
  customOpenAi: CustomOpenAiConfig;
  highlight: HighlightConfig;
  tts: TtsConfig;
}

export interface DictExample {
  en: string;
  zh: string;
}

export interface DictCognate {
  word: string;
  meaning: string;
}

export interface DictWordRecord {
  word: string;
  sw: string;
  phonetic: string;
  phoneticUs: string;
  phoneticUk: string;
  translation: string;
  definition: string;
  pos: string;
  tag: string;
  collins: number;
  oxford: number;
  bnc: number;
  frq: number;
  exchange: string;
  etymology: string;
  mnemonic: string;
  examples: DictExample[];
  cognates: DictCognate[];
}

export interface DictLemmaRecord {
  inflected: string;
  canonical: string;
}

export type WordbookCategory = 'personal' | 'k12' | 'academic' | 'career' | 'custom';

export interface WordbookMetaRecord {
  id: string;
  name: string;
  category: WordbookCategory;
  description: string;
  wordCount: number;
  isBuiltin: boolean;
  sortOrder: number;
  chapters: string[];
  createdAt: number;
}

export interface WordbookItemRecord {
  bookId: string;
  seq: number;
  word: string;
  chapter: string;
}

export type FsrsCardState = 'new' | 'learning' | 'review' | 'relearning';
export type MemoryStatus = 'new' | 'learning' | 'mastered';
export type FsrsRating = 1 | 2 | 3 | 4;

export interface WordMemoryRecord {
  word: string;
  status: MemoryStatus;
  isFavorited: 0 | 1;
  // FSRS parameters
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  state: FsrsCardState;
  lastReviewAt: number;
  nextReviewAt: number;
  // Capture & lookup metadata
  translation: string;
  phonetic: string;
  phoneticUs: string;
  phoneticUk: string;
  contextSentence: string;
  sourceUrl: string;
  sourceTitle: string;
  lookupCount: number;
  customNote: string;
  createdAt: number;
  updatedAt: number;
}

export interface StudyLogRecord {
  id?: number;
  dateKey: string; // YYYY-MM-DD
  word: string;
  mode: 'flashcard' | 'choice' | 'dictation' | 'cloze' | 'quick';
  rating: FsrsRating;
  timestamp: number;
}

export interface DocSentence {
  id: string;
  paragraphId: string;
  index: number;
  text: string;
}

export interface DocParagraph {
  id: string;
  index: number;
  kind: 'heading' | 'paragraph';
  pageNumber?: number;
  text: string;
  sentences: DocSentence[];
}

export type DocumentFormat = 'pdf' | 'docx' | 'txt';

export interface DocumentRecord {
  docId: string;
  fileName: string;
  format: DocumentFormat;
  fileSize: number;
  pageCount: number;
  charCount: number;
  sentenceCount: number;
  detectedLang: 'zh-CN' | 'en-US';
  paragraphs: DocParagraph[];
  translations: Record<string, string>;
  scrollPosition: number;
  createdAt: number;
  updatedAt: number;
}

export interface TtsAudioCacheRecord {
  cacheKey: string;
  blob: Blob;
  mimeType: string;
  byteSize: number;
  engine: TtsEngine;
  voiceName: string;
  createdAt: number;
  lastAccessedAt: number;
}

export interface MetaRecord {
  key: string;
  value: unknown;
  updatedAt: number;
}

export interface WordInsightsResult {
  word: string;
  canonical: string;
  source: 'offline' | 'ai' | 'hybrid';
  phoneticUs: string;
  phoneticUk: string;
  pos: string;
  translation: string;
  definition: string;
  tag: string;
  collins: number;
  oxford: number;
  exchange: string;
  etymology: string;
  mnemonic: string;
  examples: DictExample[];
  cognates: DictCognate[];
}

export interface TranslateRequest {
  text: string;
  provider?: ProviderId;
  targetLang?: TargetLanguage;
  style?: TranslationStyle;
  isProbe?: boolean;
}

export interface TranslateResponse {
  translated: string;
  provider: ProviderId;
  model: string;
  sourceLang: 'zh-CN' | 'en-US';
  targetLang: TargetLanguage;
  notice?: string;
  elapsedMs: number;
}

export interface TtsRequest {
  text: string;
  lang?: string;
  englishAccent?: 'en-US' | 'en-GB';
  ttsEngine?: TtsEngine;
  edgeVoice?: string;
  voicePersona?: string;
  geminiTtsModel?: string;
  ttsStylePrompt?: string;
  playViaOffscreen?: boolean;
  playbackId?: string;
}

export interface TtsResponse {
  audioContent?: string;
  mimeType?: string;
  engine: TtsEngine | 'system-tts';
  voiceName: string;
  model?: string;
  cached?: boolean;
  playedOffscreen?: boolean;
  fallbackToSystemTts?: boolean;
  speakingRate?: number;
  englishAccent?: 'en-US' | 'en-GB';
  segments?: Array<{ lang: string; text: string; pauseAfterMs: number }>;
  reason?: string;
}

export type StreamPortRequest = {
  type: 'TRANSLATE_STREAM';
  requestId: string;
  payload: TranslateRequest;
};

export type StreamPortEvent =
  | { type: 'STREAM_START'; requestId: string; provider: ProviderId; model: string; streaming: boolean }
  | { type: 'STREAM_CHUNK'; requestId: string; delta: string; accumulated: string }
  | { type: 'STREAM_DONE'; requestId: string; result: TranslateResponse }
  | { type: 'STREAM_ERROR'; requestId: string; error: string };
