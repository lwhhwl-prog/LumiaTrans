import {
  assertSafeEndpointUrl,
  normalizeOpenAiChatEndpoint,
} from '../../shared/config/index.ts';
import type {
  LuminaSettings,
  ProviderId,
  TargetLanguage,
  TranslateRequest,
  TranslateResponse,
  TranslationStyle,
} from '../../shared/types/index.ts';
import { consumeGeminiSseStream, consumeOpenAiSseStream } from '../streaming/sse.ts';

const DEFAULT_TIMEOUT_MS = 25_000;
const GOOGLE_FREE_TIMEOUT_MS = 4_500;
const GOOGLE_FALLBACK_NOTICE = 'Google 暂不可达，已自动切换必应';

export async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`网络请求超时 (${Math.round(timeoutMs / 1000)}s)`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export function detectSourceLang(text: string): 'zh-CN' | 'en-US' {
  const zhCount = (text.match(/[\u4e00-\u9fff]/g) || []).length;
  const enCount = (text.match(/[A-Za-z]/g) || []).length;
  if (zhCount === 0) return 'en-US';
  if (enCount === 0) return 'zh-CN';
  return zhCount * 2.2 >= enCount ? 'zh-CN' : 'en-US';
}

export function resolveTargetLang(
  text: string,
  preferredTarget: TargetLanguage,
): { sourceLang: 'zh-CN' | 'en-US'; targetLang: TargetLanguage } {
  const sourceLang = detectSourceLang(text);
  if (sourceLang === 'zh-CN' && preferredTarget === 'zh-CN') {
    return { sourceLang, targetLang: 'en-US' };
  }
  return { sourceLang, targetLang: preferredTarget };
}

function buildTranslationPrompt(
  text: string,
  targetLang: TargetLanguage,
  style: TranslationStyle,
): { system: string; user: string; targetLang: TargetLanguage } {
  const targetName = targetLang === 'zh-CN' ? 'Simplified Chinese' : 'idiomatic English';
  const styleCue: Record<TranslationStyle, string> = {
    natural: 'fluent, natural, and idiomatic',
    concise: 'concise and direct',
    academic: 'precise, formal, and academic',
    literal: 'faithful and close to the original structure',
  };
  return {
    system: `You are a professional translator. Translate the user's text into ${targetName} in a ${styleCue[style]} tone. Output ONLY the translation without explanations, quotes, or prefixes.`,
    user: text,
    targetLang,
  };
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

// ---------------------------------------------------------------------------
// 1. Youdao API v3 (Web Crypto SHA-256)
// ---------------------------------------------------------------------------
function truncateYoudaoInput(q: string): string {
  return q.length <= 20 ? q : `${q.slice(0, 10)}${q.length}${q.slice(q.length - 10)}`;
}

function mapYoudaoError(code: string): string {
  const map: Record<string, string> = {
    '101': '缺少必填参数',
    '108': '有道应用 ID 无效，请核对应用 ID',
    '110': '无相关服务的有效实例，请在有道智云控制台绑定文本翻译服务',
    '202': '签名检验失败，请核对应用密钥是否正确',
    '401': '有道账户欠费或余额不足',
    '411': '访问频率受限，请稍后重试',
  };
  return map[code] || `有道翻译接口返回错误码 ${code}`;
}

async function translateYoudao(
  settings: LuminaSettings,
  text: string,
  srcLang: 'zh-CN' | 'en-US',
  targetLang: TargetLanguage,
): Promise<{ translated: string; model: string }> {
  const appKey = settings.apiKeys.youdaoAppKey.trim();
  const appSecret = settings.apiKeys.youdaoAppSecret.trim();
  if (!appKey || !appSecret) {
    throw new Error('尚未配置有道翻译「应用 ID」或「应用密钥」，请前往设置页填入。');
  }
  const safeUrl = assertSafeEndpointUrl(settings.endpoints.youdao || 'https://openapi.youdao.com/api').toString();
  const salt = crypto.randomUUID();
  const curtime = String(Math.floor(Date.now() / 1000));
  const sign = await sha256Hex(`${appKey}${truncateYoudaoInput(text)}${salt}${curtime}${appSecret}`);
  const domain = settings.models.youdao || 'general';

  const form = new URLSearchParams({
    q: text,
    from: srcLang.startsWith('zh') ? 'zh-CHS' : 'en',
    to: targetLang.startsWith('zh') ? 'zh-CHS' : 'en',
    appKey,
    salt,
    sign,
    signType: 'v3',
    curtime,
  });
  if (domain && domain !== 'general') form.set('domain', domain);

  const res = await fetchWithTimeout(safeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`有道翻译请求失败 (${res.status})：${errText.slice(0, 140)}`);
  }
  const data = (await res.json()) as { errorCode?: string; translation?: string[] };
  if (data.errorCode && String(data.errorCode) !== '0') {
    throw new Error(mapYoudaoError(String(data.errorCode)));
  }
  const translated = Array.isArray(data.translation) ? data.translation.join('\n').trim() : '';
  if (!translated) throw new Error('有道翻译未返回有效译文');
  return { translated, model: domain };
}

// ---------------------------------------------------------------------------
// 2. Bing Free Web Translator (Session + Auto Failover)
// ---------------------------------------------------------------------------
interface BingSession {
  baseOrigin: string;
  ig: string;
  iid: string;
  key: string;
  token: string;
  expiresAt: number;
  count: number;
}

let bingSession: BingSession | null = null;
let bingSessionPromise: Promise<BingSession> | null = null;

async function fetchBingSessionFrom(url: string): Promise<BingSession> {
  const res = await fetchWithTimeout(url, { method: 'GET', credentials: 'include' }, 10_000);
  if (!res.ok) throw new Error(`必应翻译页面请求失败 (${res.status})`);
  const html = await res.text();
  const igMatch = /IG:"([A-Za-z0-9]+)"/.exec(html);
  const iidMatch = /data-iid="([^"]+)"/.exec(html);
  const apMatch = /var\s+params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)\]/.exec(html);
  if (!igMatch || !apMatch) throw new Error('必应翻译令牌解析失败，请稍后重试');
  const baseOrigin = new URL(res.url || url).origin;
  const durationMs = Number(apMatch[3]) || 3_600_000;
  return {
    baseOrigin,
    ig: igMatch[1],
    iid: iidMatch?.[1] || 'translator.5028',
    key: apMatch[1],
    token: apMatch[2],
    expiresAt: Date.now() + Math.max(120_000, durationMs),
    count: 0,
  };
}

export async function getBingWebSession(forceRefresh = false): Promise<BingSession> {
  if (!forceRefresh && bingSession && Date.now() < bingSession.expiresAt - 60_000) {
    return bingSession;
  }
  if (!forceRefresh && bingSessionPromise) return bingSessionPromise;
  const task = (async () => {
    try {
      const s = await fetchBingSessionFrom('https://www.bing.com/translator');
      bingSession = s;
      return s;
    } catch {
      const s = await fetchBingSessionFrom('https://cn.bing.com/translator');
      bingSession = s;
      return s;
    }
  })();
  bingSessionPromise = task;
  try {
    return await task;
  } finally {
    if (bingSessionPromise === task) bingSessionPromise = null;
  }
}

async function translateBing(text: string, targetLang: TargetLanguage): Promise<string> {
  const toCode = targetLang.startsWith('zh') ? 'zh-Hans' : 'en';
  const attempt = async (forceRefresh: boolean): Promise<{ ok: boolean; translated?: string; err?: string }> => {
    const session = await getBingWebSession(forceRefresh);
    session.count += 1;
    const url = `${session.baseOrigin}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(`${session.iid}.${session.count}`)}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({
          fromLang: 'auto-detect',
          text,
          to: toCode,
          token: session.token,
          key: session.key,
          tryFetchingGenderDebiasedTranslations: 'true',
        }),
      },
      12_000,
    );
    if (!res.ok) return { ok: false, err: `必应翻译请求失败 (${res.status})` };
    const raw = (await res.json()) as unknown;
    if (Array.isArray(raw)) {
      const tr = (raw[0] as { translations?: Array<{ text?: string }> })?.translations?.[0]?.text;
      if (typeof tr === 'string' && tr.trim()) return { ok: true, translated: tr.trim() };
    }
    return { ok: false, err: '必应翻译未返回有效译文' };
  };

  let res = await attempt(false);
  if (!res.ok) res = await attempt(true);
  if (!res.ok || !res.translated) throw new Error(res.err || '必应翻译请求失败');
  return res.translated;
}

// ---------------------------------------------------------------------------
// 3. Google Free GTX Translator (with Bing Fallback)
// ---------------------------------------------------------------------------
async function translateGoogleFree(text: string, targetLang: TargetLanguage): Promise<string> {
  const tl = targetLang.startsWith('zh') ? 'zh-CN' : 'en';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: text }),
    },
    GOOGLE_FREE_TIMEOUT_MS,
  );
  if (!res.ok) throw new Error(`Google 翻译请求失败 (${res.status})`);
  const data = (await res.json()) as unknown;
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Google 翻译返回数据结构异常');
  }
  const translated = (data[0] as unknown[])
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
  if (!translated) throw new Error('Google 翻译未返回有效译文');
  return translated;
}

// ---------------------------------------------------------------------------
// 4. Gemini (Streaming SSE & Non-Streaming)
// ---------------------------------------------------------------------------
async function translateGemini(
  settings: LuminaSettings,
  prompt: { system: string; user: string },
  options: { streaming: boolean; onDelta?: (delta: string, acc: string) => void; allowFallback?: boolean },
): Promise<{ translated: string; model: string }> {
  const apiKey = settings.apiKeys.gemini.trim();
  if (!apiKey) throw new Error('尚未配置 Gemini API Key，请前往设置页填入。');

  const preferred = (settings.models.gemini || 'gemini-3.1-flash-lite').trim().replace(/:medium$/, '');
  const fallbackPool = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
  const candidates =
    options.allowFallback !== false ? [preferred, ...fallbackPool.filter((m) => m !== preferred)] : [preferred];
  const baseUrl = assertSafeEndpointUrl(
    settings.endpoints.gemini || 'https://generativelanguage.googleapis.com/v1beta',
  )
    .toString()
    .replace(/\/+$/, '');

  let lastErr = '';
  for (const model of candidates) {
    const method = options.streaming ? 'streamGenerateContent?alt=sse&' : 'generateContent?';
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:${method}key=${encodeURIComponent(apiKey)}`;
    const body = {
      systemInstruction: { parts: [{ text: prompt.system }] },
      contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
    };

    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    if (res.ok) {
      if (options.streaming && options.onDelta) {
        const translated = await consumeGeminiSseStream(res, { onDelta: options.onDelta });
        if (translated) return { translated, model };
      } else {
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
        };
        const translated = (data.candidates?.[0]?.content?.parts || [])
          .filter((p) => !p.thought)
          .map((p) => p.text || '')
          .join('')
          .trim();
        if (translated) return { translated, model };
      }
      lastErr = 'Gemini 未返回有效译文';
      continue;
    }

    const errText = await res.text().catch(() => '');
    lastErr = `Gemini (${model}) 请求失败 (${res.status})：${errText.slice(0, 140)}`;
    if (options.allowFallback !== false && (res.status === 503 || res.status === 429 || res.status === 404)) {
      await new Promise((r) => setTimeout(r, 300));
      continue;
    }
    throw new Error(lastErr);
  }
  throw new Error(lastErr || 'Gemini 请求失败');
}

// ---------------------------------------------------------------------------
// 5. OpenAI-Compatible Providers (DeepSeek, Qwen, Custom OpenAI / Ollama)
// ---------------------------------------------------------------------------
async function translateOpenAiCompat(
  providerId: 'deepseek' | 'qwen' | 'custom-openai',
  settings: LuminaSettings,
  prompt: { system: string; user: string; targetLang: TargetLanguage },
  options: { streaming: boolean; isProbe?: boolean; onDelta?: (delta: string, acc: string) => void },
): Promise<{ translated: string; model: string }> {
  let providerName = 'DeepSeek';
  let apiKey = '';
  let baseUrl = '';
  let model = '';
  let allowLocalHttp = false;

  if (providerId === 'deepseek') {
    providerName = 'DeepSeek';
    apiKey = settings.apiKeys.deepseek.trim();
    baseUrl = settings.endpoints.deepseek || 'https://api.deepseek.com';
    model = settings.models.deepseek || 'deepseek-flash';
    if (!apiKey) throw new Error('尚未配置 DeepSeek API Key，请前往设置页填入。');
  } else if (providerId === 'qwen') {
    providerName = '通义千问 Qwen';
    apiKey = settings.apiKeys.qwen.trim();
    baseUrl = settings.endpoints.qwen || 'https://maas.qianwenaiapi.com/compatible-mode/v1';
    model = settings.models.qwen || 'qwen3.8-flash';
    if (!apiKey) throw new Error('尚未配置通义千问 API Key，请前往设置页填入。');
  } else {
    providerName = settings.customOpenAi.providerName || '自定义 OpenAI';
    apiKey = settings.customOpenAi.apiKey.trim();
    baseUrl = settings.customOpenAi.baseUrl.trim();
    model = settings.customOpenAi.model.trim() || 'gpt-4o-mini';
    allowLocalHttp = true;
    if (!baseUrl) throw new Error('尚未配置自定义 OpenAI Base URL，请前往设置页填入。');
  }

  const endpoint = normalizeOpenAiChatEndpoint(baseUrl, allowLocalHttp);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const body: Record<string, unknown> =
    providerId === 'qwen' && /^qwen-mt/i.test(model)
      ? {
          model,
          messages: [{ role: 'user', content: prompt.user }],
          translation_options: {
            source_lang: 'auto',
            target_lang: prompt.targetLang.startsWith('zh') ? 'Chinese' : 'English',
          },
        }
      : {
          model,
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user },
          ],
        };

  if (providerId === 'deepseek') {
    if (settings.deepseekThinking === 'disabled') {
      body.thinking = { type: 'disabled' };
      body.temperature = options.isProbe ? 0.1 : 0.2;
    } else {
      body.thinking = { type: 'enabled' };
      body.reasoning_effort = settings.deepseekThinking;
    }
  } else if (providerId === 'qwen' && !/^qwen-mt/i.test(model)) {
    const isHybrid = /^qwen(?:4|3\.[5-8]|-plus|-flash)/i.test(model);
    if (isHybrid) {
      const enabled = settings.qwenThinking === 'enabled';
      body.enable_thinking = enabled;
      if (!enabled) body.temperature = options.isProbe ? 0.1 : 0.2;
    } else {
      body.temperature = options.isProbe ? 0.1 : 0.2;
    }
  } else if (providerId === 'custom-openai') {
    body.temperature = options.isProbe ? 0.1 : settings.customOpenAi.temperature;
    if (settings.customOpenAi.thinkingEnabled) {
      body.enable_thinking = true;
    }
  }

  if (options.isProbe) {
    body.max_tokens = 128;
  }

  const useStream = Boolean(options.streaming && options.onDelta && !options.isProbe);
  if (useStream) {
    body.stream = true;
  }

  let res = await fetchWithTimeout(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  // Fallback for proxies rejecting thinking/reasoning_effort fields
  if (!res.ok && res.status === 400 && (body.thinking !== undefined || body.enable_thinking !== undefined)) {
    const firstErr = await res.text().catch(() => '');
    if (/thinking|reasoning_effort|unknown|unrecognized|invalid/i.test(firstErr)) {
      const compatBody: Record<string, unknown> = {
        model,
        messages: body.messages,
        temperature: options.isProbe ? 0.1 : 0.2,
      };
      if (useStream) compatBody.stream = true;
      if (options.isProbe) compatBody.max_tokens = 128;
      res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(compatBody),
      });
    } else {
      throw new Error(`${providerName} 请求失败 (400)：${firstErr.slice(0, 180)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let detail = errText;
    try {
      const parsed = JSON.parse(errText) as { error?: { message?: string }; message?: string };
      detail = parsed.error?.message || parsed.message || errText;
    } catch {
      // keep raw
    }
    throw new Error(`${providerName} 请求失败 (${res.status})：${String(detail).slice(0, 180)}`);
  }

  if (useStream && options.onDelta) {
    const translated = await consumeOpenAiSseStream(res, { onDelta: options.onDelta });
    if (!translated) throw new Error(`${providerName} 未返回有效译文`);
    return { translated, model };
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawContent = data.choices?.[0]?.message?.content?.trim() || '';
  const translated = rawContent.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!translated) throw new Error(`${providerName} 未返回有效译文`);
  return { translated, model };
}

// ---------------------------------------------------------------------------
// Unified Translation Entry Point (Streaming & Non-Streaming)
// ---------------------------------------------------------------------------
export function providerSupportsStreaming(provider: ProviderId): boolean {
  return (
    provider === 'deepseek' ||
    provider === 'qwen' ||
    provider === 'gemini' ||
    provider === 'custom-openai'
  );
}

export async function executeTranslation(
  settings: LuminaSettings,
  req: TranslateRequest,
  streamCallbacks?: {
    onStart?: (info: { provider: ProviderId; model: string; streaming: boolean }) => void;
    onDelta?: (delta: string, accumulated: string) => void;
  },
): Promise<TranslateResponse> {
  const startedAt = Date.now();
  const text = req.text.trim();
  if (!text) throw new Error('待翻译文本不能为空');

  const provider: ProviderId = req.provider || settings.provider;
  const preferredTarget = req.targetLang || settings.targetLang;
  const style = req.style || settings.style;
  const { sourceLang, targetLang } = resolveTargetLang(text, preferredTarget);
  const prompt = buildTranslationPrompt(text, targetLang, style);
  const canStream =
    Boolean(streamCallbacks?.onDelta) &&
    settings.streamingEnabled &&
    providerSupportsStreaming(provider) &&
    !req.isProbe;

  const modelHint =
    provider === 'custom-openai'
      ? settings.customOpenAi.model
      : settings.models[provider] || provider;

  streamCallbacks?.onStart?.({ provider, model: modelHint, streaming: canStream });

  let translated = '';
  let resolvedModel = modelHint;
  let notice: string | undefined;

  if (provider === 'deepseek' || provider === 'qwen' || provider === 'custom-openai') {
    const res = await translateOpenAiCompat(provider, settings, prompt, {
      streaming: canStream,
      isProbe: req.isProbe,
      onDelta: streamCallbacks?.onDelta,
    });
    translated = res.translated;
    resolvedModel = res.model;
  } else if (provider === 'gemini') {
    const res = await translateGemini(settings, prompt, {
      streaming: canStream,
      onDelta: streamCallbacks?.onDelta,
      allowFallback: !req.isProbe,
    });
    translated = res.translated;
    resolvedModel = res.model;
  } else if (provider === 'youdao') {
    const res = await translateYoudao(settings, text, sourceLang, targetLang);
    translated = res.translated;
    resolvedModel = res.model;
  } else if (provider === 'bing') {
    translated = await translateBing(text, targetLang);
    resolvedModel = 'bing-web-free';
  } else if (provider === 'google') {
    try {
      translated = await translateGoogleFree(text, targetLang);
      resolvedModel = 'gtx-free';
    } catch {
      translated = await translateBing(text, targetLang);
      resolvedModel = 'bing-web-free';
      notice = GOOGLE_FALLBACK_NOTICE;
    }
  }

  // Ensure non-streaming providers also emit one clean frame when called through stream port
  if (!canStream && streamCallbacks?.onDelta && translated) {
    streamCallbacks.onDelta(translated, translated);
  }

  return {
    translated,
    provider,
    model: resolvedModel,
    sourceLang,
    targetLang,
    notice,
    elapsedMs: Date.now() - startedAt,
  };
}

export async function executeBatchTranslation(
  settings: LuminaSettings,
  texts: string[],
  providerOverride?: ProviderId,
  targetLangOverride?: TargetLanguage,
): Promise<string[]> {
  if (texts.length === 0) return [];
  const provider = providerOverride || settings.provider;
  const targetLang = targetLangOverride || settings.targetLang;
  const isFreeChannel = provider === 'bing' || provider === 'google';
  const concurrency = Math.min(isFreeChannel ? 4 : 3, texts.length);

  // Fast batched path for Google Free using separator
  if (provider === 'google' && texts.length > 1) {
    const sep = '\n[[[LMN_SEP_9381]]]\n';
    const combined = texts.join(sep);
    if (combined.length <= 3600) {
      try {
        const translated = await translateGoogleFree(combined, targetLang);
        const parts = translated.split(/\s*\[\[\[LMN_SEP_9381\]\]\]\s*/);
        if (parts.length === texts.length && parts.every((p) => p.trim().length > 0)) {
          return parts.map((p) => p.trim());
        }
      } catch {
        // Fall through to per-item queue with Bing fallback
      }
    }
  }

  const out = new Array<string>(texts.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < texts.length) {
      const idx = cursor++;
      const res = await executeTranslation(settings, {
        text: texts[idx],
        provider,
        targetLang,
      });
      out[idx] = res.translated;
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}
