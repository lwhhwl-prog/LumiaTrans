import { LUMINA_DEFAULTS, SETTINGS_STORAGE_KEY, sanitizeSettings } from '../config/index.ts';
import type {
  LuminaSettings,
  ProviderId,
  StreamPortEvent,
  StreamPortRequest,
  TranslateRequest,
  TranslateResponse,
  TtsRequest,
  TtsResponse,
  WordInsightsResult,
} from '../types/index.ts';

export const STREAM_PORT_NAME = 'lumina-translate-stream';

export type LuminaRpcMessage =
  | { type: 'LUMINA_GET_SETTINGS' }
  | { type: 'LUMINA_SAVE_SETTINGS'; payload: Partial<LuminaSettings> }
  | { type: 'LUMINA_TRANSLATE'; payload: TranslateRequest }
  | { type: 'LUMINA_TRANSLATE_BATCH'; payload: { texts: string[]; provider?: ProviderId; targetLang?: 'zh-CN' | 'en-US' } }
  | { type: 'LUMINA_TEST_PROVIDER'; payload: { provider: ProviderId; settingsOverride?: Partial<LuminaSettings> } }
  | { type: 'LUMINA_WORD_INSIGHTS'; payload: { word: string; enrichWithAi?: boolean } }
  | { type: 'LUMINA_TTS'; payload: TtsRequest }
  | { type: 'LUMINA_TTS_STOP' }
  | { type: 'LUMINA_SAVE_FAVORITE'; payload: { word: string; translation?: string; phoneticUs?: string; phoneticUk?: string; contextSentence?: string; sourceUrl?: string; sourceTitle?: string } }
  | { type: 'LUMINA_MARK_MASTERED'; payload: { word: string } }
  | { type: 'LUMINA_SYNC_HIGHLIGHTS' }
  | { type: 'LUMINA_OPEN_PAGE'; payload: { page: 'options' | 'vocab' | 'reader'; query?: string } };

export interface LuminaRpcResult<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export function isChromeExtensionRuntime(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.runtime?.id);
}

/**
 * Type-safe RPC bridge to MV3 Service Worker.
 * Automatically degrades cleanly in non-extension preview mode (localStorage settings + direct offline DB).
 */
export async function sendLuminaMessage<T = unknown>(
  message: LuminaRpcMessage,
): Promise<LuminaRpcResult<T>> {
  if (isChromeExtensionRuntime()) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (resp: LuminaRpcResult<T> | undefined) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message });
            return;
          }
          resolve(resp || { ok: false, error: '后台未返回响应' });
        });
      } catch (err) {
        resolve({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });
  }

  // Standalone browser preview mode (when running via `npm run dev` on port 3000)
  return handlePreviewFallbackRpc<T>(message);
}

export function openTranslateStream(
  payload: TranslateRequest,
  handlers: {
    onStart?: (info: { provider: ProviderId; model: string; streaming: boolean }) => void;
    onChunk?: (delta: string, accumulated: string) => void;
    onDone?: (result: TranslateResponse) => void;
    onError?: (error: string) => void;
  },
): () => void {
  const requestId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  if (!isChromeExtensionRuntime()) {
    // Preview fallback: simulate responsive stream using fallback RPC
    let cancelled = false;
    void (async () => {
      const res = await sendLuminaMessage<TranslateResponse>({
        type: 'LUMINA_TRANSLATE',
        payload,
      });
      if (cancelled) return;
      if (res.ok && res.data) {
        handlers.onStart?.({
          provider: res.data.provider,
          model: res.data.model,
          streaming: true,
        });
        handlers.onChunk?.(res.data.translated, res.data.translated);
        handlers.onDone?.(res.data);
      } else {
        handlers.onError?.(res.error || '翻译失败');
      }
    })();
    return () => {
      cancelled = true;
    };
  }

  const port = chrome.runtime.connect({ name: STREAM_PORT_NAME });
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      port.disconnect();
    } catch {
      // ignore
    }
  };

  port.onMessage.addListener((msg: StreamPortEvent) => {
    if (!msg || msg.requestId !== requestId) return;
    if (msg.type === 'STREAM_START') {
      handlers.onStart?.({ provider: msg.provider, model: msg.model, streaming: msg.streaming });
    } else if (msg.type === 'STREAM_CHUNK') {
      handlers.onChunk?.(msg.delta, msg.accumulated);
    } else if (msg.type === 'STREAM_DONE') {
      handlers.onDone?.(msg.result);
      cleanup();
    } else if (msg.type === 'STREAM_ERROR') {
      handlers.onError?.(msg.error);
      cleanup();
    }
  });

  port.onDisconnect.addListener(() => {
    if (!closed) {
      closed = true;
      const errMsg = chrome.runtime.lastError?.message;
      if (errMsg) handlers.onError?.(errMsg);
    }
  });

  const req: StreamPortRequest = {
    type: 'TRANSLATE_STREAM',
    requestId,
    payload,
  };
  port.postMessage(req);

  return cleanup;
}

// ---------------------------------------------------------------------------
// Standalone Dev/Preview Mode Fallback (keeps Vite preview interactive without Chrome APIs)
// ---------------------------------------------------------------------------
function readPreviewSettings(): LuminaSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (raw) return sanitizeSettings(JSON.parse(raw));
  } catch {
    // ignore
  }
  return sanitizeSettings(LUMINA_DEFAULTS);
}

function writePreviewSettings(patch: Partial<LuminaSettings>): LuminaSettings {
  const cur = readPreviewSettings();
  const next = sanitizeSettings({
    ...cur,
    ...patch,
    models: { ...cur.models, ...(patch.models || {}) },
    endpoints: { ...cur.endpoints, ...(patch.endpoints || {}) },
    apiKeys: { ...cur.apiKeys, ...(patch.apiKeys || {}) },
    customOpenAi: { ...cur.customOpenAi, ...(patch.customOpenAi || {}) },
    highlight: { ...cur.highlight, ...(patch.highlight || {}) },
    tts: { ...cur.tts, ...(patch.tts || {}) },
  });
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  return next;
}

async function handlePreviewFallbackRpc<T>(message: LuminaRpcMessage): Promise<LuminaRpcResult<T>> {
  switch (message.type) {
    case 'LUMINA_GET_SETTINGS':
      return { ok: true, data: readPreviewSettings() as T };
    case 'LUMINA_SAVE_SETTINGS':
      return { ok: true, data: writePreviewSettings(message.payload) as T };
    case 'LUMINA_WORD_INSIGHTS': {
      const { lookupWordOffline } = await import('../db/index.ts');
      const hit = await lookupWordOffline(message.payload.word);
      if (!hit) return { ok: false, error: '离线词典未收录该词' };
      const r = hit.record;
      const insight: WordInsightsResult = {
        word: message.payload.word,
        canonical: hit.canonical,
        source: 'offline',
        phoneticUs: r.phoneticUs || r.phonetic,
        phoneticUk: r.phoneticUk || r.phonetic,
        pos: r.pos,
        translation: r.translation,
        definition: r.definition,
        tag: r.tag,
        collins: r.collins,
        oxford: r.oxford,
        exchange: r.exchange,
        etymology: r.etymology,
        mnemonic: r.mnemonic,
        examples: r.examples,
        cognates: r.cognates,
      };
      return { ok: true, data: insight as T };
    }
    case 'LUMINA_SAVE_FAVORITE': {
      const { saveFavoriteWord } = await import('../db/index.ts');
      const saved = await saveFavoriteWord(message.payload);
      return { ok: true, data: saved as T };
    }
    case 'LUMINA_MARK_MASTERED': {
      const { markWordMastered } = await import('../db/index.ts');
      const updated = await markWordMastered(message.payload.word);
      return { ok: true, data: updated as T };
    }
    case 'LUMINA_TTS': {
      const settings = readPreviewSettings();
      const resp: TtsResponse = {
        fallbackToSystemTts: true,
        engine: 'system-tts',
        voiceName: '浏览器预览系统语音',
        speakingRate: settings.tts.speakingRate,
        englishAccent: settings.tts.englishAccent,
        segments: [{ lang: message.payload.lang || 'en-US', text: message.payload.text, pauseAfterMs: 0 }],
      };
      return { ok: true, data: resp as T };
    }
    case 'LUMINA_TRANSLATE': {
      const settings = readPreviewSettings();
      const text = message.payload.text.trim();
      const { lookupWordOffline } = await import('../db/index.ts');
      const singleWord = /^[a-zA-Z-]+$/.test(text) ? await lookupWordOffline(text) : null;
      const translated = singleWord
        ? singleWord.record.translation
        : `[Chrome 扩展运行时预览] ${text}`;
      const resp: TranslateResponse = {
        translated,
        provider: message.payload.provider || settings.provider,
        model: settings.models[message.payload.provider || settings.provider] || 'preview',
        sourceLang: /[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US',
        targetLang: message.payload.targetLang || settings.targetLang,
        elapsedMs: 12,
        notice: singleWord ? '离线词典直出' : '在 Chrome 扩展中加载 dist/ 可调用真实网络翻译引擎',
      };
      return { ok: true, data: resp as T };
    }
    case 'LUMINA_TRANSLATE_BATCH': {
      const texts = message.payload.texts;
      const results = await Promise.all(
        texts.map(async (t) => {
          const r = await handlePreviewFallbackRpc<TranslateResponse>({
            type: 'LUMINA_TRANSLATE',
            payload: { text: t, provider: message.payload.provider, targetLang: message.payload.targetLang },
          });
          return r.data?.translated || t;
        }),
      );
      return { ok: true, data: results as T };
    }
    case 'LUMINA_OPEN_PAGE': {
      const url = `./${message.payload.page}.html${message.payload.query ? `?${message.payload.query}` : ''}`;
      window.location.href = url;
      return { ok: true };
    }
    default:
      return { ok: true };
  }
}
