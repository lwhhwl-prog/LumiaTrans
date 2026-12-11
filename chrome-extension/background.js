importScripts('config-defaults.js');

class LruCache {
  constructor(maxEntries, ttlMs = 0) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
    this.map = new Map();
  }
  get(key) {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.ttlMs > 0 && Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    // Promote to MRU
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }
  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, {
      value,
      expiresAt: this.ttlMs > 0 ? Date.now() + this.ttlMs : 0
    });
    if (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
  }
}

const translateCache = new LruCache(160, 15 * 60 * 1000);
const explainCache = new LruCache(80, 30 * 60 * 1000);
const wordPhoneticCache = new LruCache(320, 6 * 60 * 60 * 1000);
const wordEtymologyCache = new LruCache(160, 6 * 60 * 60 * 1000);
const ttsCache = new LruCache(48, 30 * 60 * 1000);
const inFlightTranslate = new Map();
const inFlightExplain = new Map();
const inFlightPhonetics = new Map();
const inFlightEtymology = new Map();
const inFlightTts = new Map();
const FETCH_TIMEOUT_MS = 25000;
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x00ff]).buffer)[0] === 0xff;

async function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(`接口请求超时（>${Math.round(timeoutMs / 1000)}s），请检查网络或代理设置。`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function mergeSettings(raw = {}) {
  const base = globalThis.LUMINA_DEFAULTS;
  const rawTts = raw.tts || {};
  const migratedPersona = normalizeVoicePersona(
    rawTts.voicePersona || rawTts.voiceZh || rawTts.voiceEn || base.tts.voicePersona,
    base.tts.voicePersona
  );
  const validRawEngine =
    rawTts.engine === 'edge-tts' || rawTts.engine === 'gemini-tts' || rawTts.engine === 'google-cloud-tts'
      ? rawTts.engine
      : base.tts.engine;
  const resolvedEngine = rawTts.defaultMigratedToEdge ? validRawEngine : 'edge-tts';
  const resolvedFontSize = Math.min(20, Math.max(12, Math.round(Number(raw.popoverFontSize ?? base.popoverFontSize) || 14)));
  return {
    ...base,
    ...raw,
    popoverFontSize: resolvedFontSize,
    models: { ...base.models, ...(raw.models || {}) },
    endpoints: { ...base.endpoints, ...(raw.endpoints || {}) },
    apiKeys: { ...base.apiKeys, ...(raw.apiKeys || {}) },
    tts: {
      ...base.tts,
      ...rawTts,
      engine: resolvedEngine,
      defaultMigratedToEdge: true,
      edgeVoice: normalizeEdgeVoiceId(rawTts.edgeVoice || base.tts.edgeVoice),
      geminiTtsModel: rawTts.geminiTtsModel || base.tts.geminiTtsModel,
      ttsStylePrompt: typeof rawTts.ttsStylePrompt === 'string' ? rawTts.ttsStylePrompt : base.tts.ttsStylePrompt,
      voicePersona: migratedPersona,
      englishAccent: rawTts.englishAccent === 'en-GB' ? 'en-GB' : 'en-US'
    }
  };
}

async function getSettings() {
  const stored = await chrome.storage.local.get('luminaSettings');
  return mergeSettings(stored.luminaSettings || {});
}

function detectLanguageCode(text) {
  const sample = (text || '').trim();
  const zhCount = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (sample.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length;
  if (zhCount === 0) return 'en-US';
  if (enWords === 0) return 'zh-CN';
  return zhCount * 1.4 >= enWords ? 'zh-CN' : 'en-US';
}

function getTargetLanguageName(code) {
  const map = {
    'zh-CN': '简体中文',
    'en-US': 'English'
  };
  return map[code] || '简体中文';
}

function getStyleDirective(style) {
  const map = {
    natural: '信达雅，自然流畅，贴合母语表达习惯，避免翻译腔。',
    concise: '极简精准，直击核心词义，简短干练。',
    academic: '学术严谨，保留专业术语准确度与句式逻辑。',
    business: '地道商务语体，礼貌得体，适合职场沟通。'
  };
  return map[style] || map.natural;
}

function buildTranslationPrompt(text, targetLang, style) {
  const srcCode = detectLanguageCode(text);
  const resolvedTarget =
    srcCode.startsWith('zh') && String(targetLang || '').startsWith('zh')
      ? 'en-US'
      : srcCode.startsWith('en') && String(targetLang || '').startsWith('en')
        ? 'zh-CN'
        : targetLang;
  const targetName = getTargetLanguageName(resolvedTarget);
  return {
    srcCode,
    resolvedTarget,
    system: [
      `你是一位专业多语种译者。请将用户输入准确翻译为${targetName}。`,
      `风格要求：${getStyleDirective(style)}`,
      '严格规则：只输出译文本身，不添加任何解释、引号、前缀、音标说明或多余寒暄。如果原文是单个英文单词或短语，提供最贴切的核心释义即可。'
    ].join('\n'),
    user: text
  };
}

function assertHttpsUrl(url) {
  let parsed;
  try {
    parsed = new URL(String(url || '').trim());
  } catch {
    throw new Error('接口 URL 格式无效，请输入完整的 https:// 地址。');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('接口地址必须使用 HTTPS 协议');
  }
  return parsed;
}

function normalizeOpenAICompatEndpoint(url, provider) {
  const parsed = assertHttpsUrl(url);
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/chat/completions')) {
    if (provider === 'qwen' && (!pathname || pathname === '/')) {
      pathname = '/compatible-mode/v1/chat/completions';
    } else {
      pathname = `${pathname}/chat/completions`;
    }
  }
  parsed.pathname = pathname;
  return parsed.toString();
}

async function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function truncateYoudaoInput(q) {
  const len = q.length;
  if (len <= 20) return q;
  return `${q.slice(0, 10)}${len}${q.slice(len - 10)}`;
}

function mapYoudaoErrorCode(code) {
  const map = {
    '101': '缺少必填参数',
    '108': '有道应用 ID 无效，请核对应用 ID',
    '110': '无相关服务的有效实例，请在有道智云控制台绑定文本翻译服务',
    '202': '签名检验失败，请核对应用密钥是否正确',
    '401': '有道账户欠费或余额不足',
    '411': '访问频率受限，请稍后重试'
  };
  return map[String(code)] || `有道翻译接口返回错误码 ${code}`;
}

async function translateWithYoudao(appKey, appSecret, endpoint, domain, text, srcCode, targetCode) {
  const key = (appKey || '').trim();
  const secret = (appSecret || '').trim();
  if (!key || !secret) {
    throw new Error('尚未配置有道翻译「应用 ID」或「应用密钥」，请前往扩展设置页填入。');
  }
  const safeUrl = assertHttpsUrl(endpoint || 'https://openapi.youdao.com/api').toString();
  const salt = crypto.randomUUID();
  const curtime = String(Math.floor(Date.now() / 1000));
  const sign = await sha256Hex(`${key}${truncateYoudaoInput(text)}${salt}${curtime}${secret}`);

  const form = new URLSearchParams({
    q: text,
    from: srcCode.startsWith('zh') ? 'zh-CHS' : 'en',
    to: targetCode.startsWith('zh') ? 'zh-CHS' : 'en',
    appKey: key,
    salt,
    sign,
    signType: 'v3',
    curtime
  });
  if (domain && domain !== 'general') {
    form.set('domain', domain);
  }

  const res = await fetchWithTimeout(safeUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`有道翻译请求失败 (${res.status})：${errText.slice(0, 140)}`);
  }

  const data = await res.json();
  if (data.errorCode && String(data.errorCode) !== '0') {
    throw new Error(mapYoudaoErrorCode(data.errorCode));
  }
  const translated = Array.isArray(data.translation) ? data.translation.join('\n').trim() : '';
  if (!translated) throw new Error('有道翻译未返回有效译文');
  return translated;
}

async function translateWithGemini(apiKeyRaw, endpointRaw, modelRaw, prompt, allowFallback = true) {
  const apiKey = (apiKeyRaw || '').trim();
  if (!apiKey) throw new Error('尚未配置 Gemini API Key，请点击设置图标完成配置。');
  const preferred = (modelRaw || 'gemini-3.1-flash-lite').trim().replace(/:medium$/, '');
  const fallbackPool = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
  const candidates = allowFallback
    ? [preferred, ...fallbackPool.filter((m) => m !== preferred)]
    : [preferred];
  const baseUrl = assertHttpsUrl(endpointRaw || 'https://generativelanguage.googleapis.com/v1beta')
    .toString()
    .replace(/\/$/, '');

  let lastErr = '';
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const body = {
      systemInstruction: { parts: [{ text: prompt.system }] },
      contents: [{ role: 'user', parts: [{ text: prompt.user }] }]
    };

    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    if (res.ok) {
      const data = await res.json();
      const translated = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('').trim();
      if (translated) return { translated, model };
      lastErr = 'Gemini 未返回有效译文';
      continue;
    }

    const errText = await res.text().catch(() => '');
    lastErr = `Gemini (${model}) 请求失败 (${res.status})：${errText.slice(0, 140)}`;
    if (allowFallback && (res.status === 503 || res.status === 429 || res.status === 404)) {
      await new Promise((r) => setTimeout(r, 350));
      continue;
    }
    throw new Error(lastErr);
  }
  throw new Error(lastErr || 'Gemini 当前高负载（503），请稍后重试或更换模型。');
}

async function translateWithOpenAICompat(providerId, providerName, apiKey, endpoint, model, prompt, options = {}) {
  if (!apiKey) {
    throw new Error(`尚未配置 ${providerName} API Key，请前往扩展设置页填入。`);
  }
  const safeUrl = normalizeOpenAICompatEndpoint(endpoint, providerId);
  let body;
  if (providerId === 'qwen' && /^qwen-mt/i.test(model)) {
    body = {
      model,
      messages: [{ role: 'user', content: prompt.user }],
      translation_options: {
        source_lang: 'auto',
        target_lang: (prompt.resolvedTarget || 'zh-CN').startsWith('zh') ? 'Chinese' : 'English'
      }
    };
  } else {
    body = {
      model,
      messages: [
        { role: 'system', content: prompt.system },
        { role: 'user', content: prompt.user }
      ]
    };

    if (providerId === 'deepseek') {
      const thinkingMode = options.deepseekThinking || 'disabled';
      if (thinkingMode === 'disabled') {
        body.thinking = { type: 'disabled' };
        body.temperature = options.isProbe ? 0.1 : 0.2;
        if (options.isProbe) body.max_tokens = 64;
      } else {
        body.thinking = { type: 'enabled' };
        body.reasoning_effort = thinkingMode;
        if (options.isProbe) body.max_tokens = 512;
      }
    } else if (providerId === 'qwen') {
      const isPureThinking = /^qwen3\.7-max-preview|^qwen3\.8-2\.4t/i.test(model);
      const isHybridThinking = !isPureThinking && /^qwen(?:4|3\.[5-8]|-plus|-flash)/i.test(model);
      if (isPureThinking) {
        if (options.isProbe) body.max_tokens = 512;
      } else if (isHybridThinking) {
        const enableThinking = options.qwenThinking === 'enabled';
        body.enable_thinking = enableThinking;
        if (!enableThinking) {
          body.temperature = options.isProbe ? 0.1 : 0.2;
          if (options.isProbe) body.max_tokens = 64;
        } else if (options.isProbe) {
          body.max_tokens = 512;
        }
      } else {
        body.temperature = options.isProbe ? 0.1 : 0.2;
        if (options.isProbe) body.max_tokens = 64;
      }
    } else {
      body.temperature = options.isProbe ? 0.1 : 0.2;
      if (options.isProbe) body.max_tokens = 64;
    }
  }

  let res = await fetchWithTimeout(safeUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify(body)
  });

  // Fallback for OpenAI-compatible proxies that reject DeepSeek/Qwen thinking parameters
  if (!res.ok && res.status === 400 && (body.thinking !== undefined || body.enable_thinking !== undefined)) {
    const firstErrText = await res.text().catch(() => '');
    if (/thinking|reasoning_effort|unknown|unrecognized|invalid/i.test(firstErrText)) {
      const compatBody = {
        model: body.model,
        messages: body.messages,
        temperature: options.isProbe ? 0.1 : 0.2
      };
      if (options.isProbe) compatBody.max_tokens = 64;
      res = await fetchWithTimeout(safeUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        body: JSON.stringify(compatBody)
      });
    } else {
      throw new Error(`${providerName} 请求失败 (400)：${firstErrText.slice(0, 180)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let detail = errText;
    try {
      const parsed = JSON.parse(errText);
      detail = parsed?.error?.message || parsed?.message || errText;
    } catch {
      // keep raw text
    }
    throw new Error(`${providerName} 请求失败 (${res.status})：${String(detail).slice(0, 180)}`);
  }
  const data = await res.json();
  const translated = data?.choices?.[0]?.message?.content?.trim();
  if (!translated) throw new Error(`${providerName} 未返回有效译文`);
  return translated;
}

const GOOGLE_FREE_TIMEOUT_MS = 4500;
const GOOGLE_FALLBACK_NOTICE = 'Google 暂不可达，已自动切换必应';

let bingWebSession = null;
let bingWebSessionPromise = null;

async function fetchBingWebSessionFrom(url) {
  const res = await fetchWithTimeout(url, { method: 'GET', credentials: 'include' }, 10000);
  if (!res.ok) {
    throw new Error(`必应翻译页面请求失败 (${res.status})`);
  }
  const finalUrl = res.url || url;
  const html = await res.text();
  const igMatch = /IG:"([A-Za-z0-9]+)"/.exec(html);
  const iidMatch = /data-iid="([^"]+)"/.exec(html);
  const apMatch = /var\s+params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)",(\d+)\]/.exec(html);
  if (!igMatch || !apMatch) {
    throw new Error('必应翻译令牌解析失败，请稍后重试');
  }
  const baseOrigin = new URL(finalUrl).origin;
  const durationMs = Number(apMatch[3]) || 3_600_000;
  return {
    baseOrigin,
    ig: igMatch[1],
    iid: iidMatch?.[1] || 'translator.5028',
    key: apMatch[1],
    token: apMatch[2],
    expiresAt: Date.now() + Math.max(120_000, durationMs),
    count: 0
  };
}

async function getBingWebSession(forceRefresh = false) {
  if (!forceRefresh && bingWebSession && Date.now() < bingWebSession.expiresAt - 60_000) {
    return bingWebSession;
  }
  if (!forceRefresh && bingWebSessionPromise) {
    return bingWebSessionPromise;
  }
  const task = (async () => {
    try {
      const s = await fetchBingWebSessionFrom('https://www.bing.com/translator');
      bingWebSession = s;
      return s;
    } catch {
      const s = await fetchBingWebSessionFrom('https://cn.bing.com/translator');
      bingWebSession = s;
      return s;
    }
  })();
  bingWebSessionPromise = task;
  try {
    return await task;
  } finally {
    if (bingWebSessionPromise === task) bingWebSessionPromise = null;
  }
}

async function translateWithBingWeb(text, targetLang) {
  const toCode = String(targetLang || 'zh-CN').startsWith('zh') ? 'zh-Hans' : 'en';

  const requestOnce = async (forceRefresh) => {
    const session = await getBingWebSession(forceRefresh);
    session.count += 1;
    const url = `${session.baseOrigin}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(`${session.iid}.${session.count}`)}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
        },
        body: new URLSearchParams({
          fromLang: 'auto-detect',
          text,
          to: toCode,
          token: session.token,
          key: session.key,
          tryFetchingGenderDebiasedTranslations: 'true'
        })
      },
      12000
    );
    if (!res.ok) {
      return { ok: false, errMsg: `必应翻译请求失败 (${res.status})` };
    }
    const raw = await res.json();
    if (Array.isArray(raw)) {
      const tr = raw[0]?.translations?.[0]?.text;
      if (typeof tr === 'string' && tr.trim()) {
        return { ok: true, translated: tr.trim() };
      }
    }
    const statusCode = typeof raw?.statusCode === 'number' ? raw.statusCode : 0;
    return {
      ok: false,
      errMsg: statusCode ? `必应翻译返回状态 ${statusCode}` : '必应翻译未返回有效译文'
    };
  };

  let res = await requestOnce(false);
  if (!res.ok) {
    res = await requestOnce(true);
  }
  if (!res.ok || !res.translated) {
    throw new Error(res.errMsg || '必应翻译请求失败');
  }
  return res.translated;
}

async function translateWithBing(text, targetLang) {
  return translateWithBingWeb(text, targetLang);
}

async function translateWithBingBatch(texts, targetLang) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  await getBingWebSession(false);
  const out = new Array(texts.length);
  const concurrency = Math.min(4, texts.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < texts.length) {
      const idx = cursor++;
      out[idx] = await translateWithBingWeb(texts[idx], targetLang);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

async function translateWithGoogleFree(text, targetLang) {
  const tl = String(targetLang || 'zh-CN').startsWith('zh') ? 'zh-CN' : 'en';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
  const res = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8'
      },
      body: new URLSearchParams({ q: text })
    },
    GOOGLE_FREE_TIMEOUT_MS
  );
  if (!res.ok) {
    throw new Error(`Google 翻译请求失败 (${res.status})`);
  }
  const data = await res.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error('Google 翻译返回数据结构异常');
  }
  const translated = data[0]
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
  if (!translated) throw new Error('Google 翻译未返回有效译文');
  return translated;
}

async function translateWithGoogleFreeBatch(texts, targetLang) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  if (texts.length === 1) {
    return [await translateWithGoogleFree(texts[0], targetLang)];
  }
  const sep = '\n[[[LMN_SEP_9381]]]\n';
  const combined = texts.join(sep);
  if (combined.length <= 3600) {
    try {
      const translatedCombined = await translateWithGoogleFree(combined, targetLang);
      const parts = translatedCombined.split(/\s*\[\[\[LMN_SEP_9381\]\]\]\s*/);
      if (parts.length === texts.length && parts.every((p) => p.trim().length > 0)) {
        return parts.map((p) => p.trim());
      }
    } catch {
      // Fall through to bounded parallel individual translation
    }
  }
  const out = new Array(texts.length);
  let cursor = 0;
  const concurrency = Math.min(4, texts.length);
  const worker = async () => {
    while (cursor < texts.length) {
      const idx = cursor++;
      out[idx] = await translateWithGoogleFree(texts[idx], targetLang);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

async function explainWithFreeDictionary(selectedText, side, pairedSentenceText) {
  const srcLang = detectLanguageCode(selectedText);
  const tl = srcLang.startsWith('zh') ? 'en' : 'zh-CN';
  let translated = '';
  let phonetic = '';
  let partOfSpeech = '';
  let nuance = '';
  let usedProvider = 'google';

  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&dt=bd&dt=rm`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({ q: selectedText })
      },
      GOOGLE_FREE_TIMEOUT_MS
    );
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data?.[0])) {
      translated = data[0]
        .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
        .join('')
        .trim();
      const rm = data[0].find((seg) => Array.isArray(seg) && (seg[2] || seg[3]));
      if (rm) phonetic = String(rm[3] || rm[2] || '').trim();
    }
    if (Array.isArray(data?.[1]) && data[1].length > 0) {
      const posList = [];
      const synList = [];
      for (const entry of data[1].slice(0, 3)) {
        if (typeof entry?.[0] === 'string' && entry[0]) posList.push(entry[0]);
        if (Array.isArray(entry?.[1])) {
          synList.push(...entry[1].slice(0, 4).filter((x) => typeof x === 'string'));
        }
      }
      if (posList.length > 0) partOfSpeech = `${posList.join(' / ')} · 免费词典模式`;
      if (synList.length > 0) nuance = `常见对应义项：${Array.from(new Set(synList)).slice(0, 8).join('、')}`;
    }
  } catch {
    usedProvider = 'bing';
    translated = await translateWithBing(selectedText, tl);
    partOfSpeech = '免费词典模式（必应）';
  }

  let alignedSpan = '';
  if (translated && pairedSentenceText) {
    const lowerPair = pairedSentenceText.toLowerCase();
    const candidates = translated.split(/[,，;；/、]/).map((s) => s.trim()).filter((s) => s.length >= 2);
    for (const c of candidates) {
      const idx = lowerPair.indexOf(c.toLowerCase());
      if (idx !== -1) {
        alignedSpan = pairedSentenceText.slice(idx, idx + c.length);
        break;
      }
    }
  }

  const speakText = alignedSpan && !detectLanguageCode(alignedSpan).startsWith('zh')
    ? alignedSpan
    : !srcLang.startsWith('zh')
      ? selectedText
      : translated || selectedText;

  return {
    word: selectedText,
    alignedSpan: alignedSpan || translated,
    phonetic,
    partOfSpeech: partOfSpeech || (usedProvider === 'google' ? '免费词典模式（Google）' : '免费词典模式（必应）'),
    contextualMeaning: translated
      ? `基础释义：${translated}。（配置 DeepSeek / Gemini / Qwen 任一密钥后，可解锁结合整句上下文的深度语境精讲与地道例句）`
      : '未能获取释义，请重试或配置大模型密钥。',
    nuance: nuance || (side === 'target' ? '已自动尝试在左侧原文中匹配对应词句。' : '已自动尝试在右侧译文中匹配对应词句。'),
    examples: [],
    speakText,
    speakLang: detectLanguageCode(speakText),
    provider: usedProvider,
    model: usedProvider === 'google' ? 'gtx-free' : 'bing-web-free',
    cached: false
  };
}

async function handleTranslate(payload) {
  const settings = await getSettings();
  const provider = payload.provider || settings.provider || 'deepseek';
  const targetLang = payload.targetLang || settings.targetLang || 'zh-CN';
  const style = payload.style || settings.style || 'natural';
  const text = String(payload.text || '').trim().slice(0, 4000);
  if (!text) throw new Error('请选择需要翻译的文本');

  const prompt = buildTranslationPrompt(text, targetLang, style);
  const configuredModel =
    provider === 'gemini'
      ? (settings.models.gemini || 'gemini-3.1-flash-lite')
      : provider === 'deepseek'
        ? (settings.models.deepseek || 'deepseek-flash')
        : provider === 'qwen'
          ? (settings.models.qwen || 'qwen3.8-flash')
          : provider === 'youdao'
            ? (settings.models.youdao || 'general')
            : provider === 'bing'
              ? 'bing-web-free'
              : provider === 'google'
                ? 'gtx-free'
                : 'general';
  const thinkingTag =
    provider === 'deepseek'
      ? (settings.deepseekThinking || 'disabled')
      : provider === 'qwen'
        ? (settings.qwenThinking || 'disabled')
        : '';
  const cacheKey = `${provider}|${configuredModel}|${thinkingTag}|${prompt.resolvedTarget}|${style}|${text}`;

  const cached = translateCache.get(cacheKey);
  if (cached) {
    return { ...cached, elapsedMs: 0, cached: true };
  }

  if (inFlightTranslate.has(cacheKey)) {
    return inFlightTranslate.get(cacheKey);
  }

  const task = (async () => {
    const startedAt = Date.now();
    let translatedText = '';
    let usedModel = configuredModel;
    let actualProvider = provider;
    let fallbackFrom;
    let fallbackNotice;

    if (provider === 'gemini') {
      const res = await translateWithGemini(
        settings.apiKeys.gemini,
        settings.endpoints.gemini,
        settings.models.gemini,
        prompt,
        true
      );
      translatedText = res.translated;
      usedModel = res.model;
    } else if (provider === 'deepseek') {
      translatedText = await translateWithOpenAICompat(
        'deepseek',
        'DeepSeek',
        (settings.apiKeys.deepseek || '').trim(),
        settings.endpoints.deepseek || 'https://api.deepseek.com',
        usedModel,
        prompt,
        { deepseekThinking: settings.deepseekThinking || 'disabled' }
      );
    } else if (provider === 'qwen') {
      translatedText = await translateWithOpenAICompat(
        'qwen',
        'Qwen',
        (settings.apiKeys.qwen || '').trim(),
        settings.endpoints.qwen || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
        usedModel,
        prompt,
        { qwenThinking: settings.qwenThinking || 'disabled' }
      );
    } else if (provider === 'youdao') {
      translatedText = await translateWithYoudao(
        settings.apiKeys.youdaoAppKey,
        settings.apiKeys.youdaoAppSecret,
        settings.endpoints.youdao || 'https://openapi.youdao.com/api',
        usedModel,
        text,
        prompt.srcCode,
        prompt.resolvedTarget
      );
    } else if (provider === 'bing') {
      translatedText = await translateWithBing(text, prompt.resolvedTarget);
      usedModel = 'bing-web-free';
    } else if (provider === 'google') {
      try {
        translatedText = await translateWithGoogleFree(text, prompt.resolvedTarget);
        usedModel = 'gtx-free';
      } catch {
        translatedText = await translateWithBing(text, prompt.resolvedTarget);
        actualProvider = 'bing';
        usedModel = 'bing-web-free';
        fallbackFrom = 'google';
        fallbackNotice = GOOGLE_FALLBACK_NOTICE;
      }
    } else {
      throw new Error(`不支持的模型引擎：${provider}`);
    }

    const result = {
      translatedText,
      sourceLang: prompt.srcCode,
      targetLang: prompt.resolvedTarget,
      provider: actualProvider,
      model: usedModel,
      elapsedMs: Date.now() - startedAt,
      cached: false,
      ...(fallbackFrom ? { fallbackFrom, fallbackNotice } : {})
    };
    if (!fallbackFrom) {
      translateCache.set(cacheKey, result);
    }
    return result;
  })();

  inFlightTranslate.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTranslate.delete(cacheKey);
  }
}

function extractJsonArrayFromText(raw) {
  const cleaned = String(raw || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('[');
  const end = cleaned.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function extractJsonObjectFromText(raw) {
  const cleaned = String(raw || '').replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function runExtensionLlmRaw(settings, provider, prompt, options = {}) {
  if (provider === 'gemini') {
    const res = await translateWithGemini(
      settings.apiKeys.gemini,
      settings.endpoints.gemini,
      settings.models.gemini,
      prompt,
      true
    );
    return { text: res.translated, model: res.model };
  }
  if (provider === 'deepseek') {
    const model = settings.models.deepseek || 'deepseek-flash';
    const text = await translateWithOpenAICompat(
      'deepseek',
      'DeepSeek',
      (settings.apiKeys.deepseek || '').trim(),
      settings.endpoints.deepseek || 'https://api.deepseek.com',
      model,
      prompt,
      { deepseekThinking: settings.deepseekThinking || 'disabled', ...options }
    );
    return { text, model };
  }
  if (provider === 'qwen') {
    const rawModel = settings.models.qwen || 'qwen3.8-flash';
    const model = /^qwen-mt/i.test(rawModel) ? 'qwen3.8-flash' : rawModel;
    const text = await translateWithOpenAICompat(
      'qwen',
      'Qwen',
      (settings.apiKeys.qwen || '').trim(),
      settings.endpoints.qwen || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      model,
      prompt,
      { qwenThinking: settings.qwenThinking || 'disabled', ...options }
    );
    return { text, model };
  }
  throw new Error(`模型引擎 ${provider} 暂不支持结构化精讲`);
}

async function handleTranslateBatch(payload = {}) {
  const settings = await getSettings();
  const provider = payload.provider || settings.provider || 'deepseek';
  const targetLang = payload.targetLang || settings.targetLang || 'zh-CN';
  const style = payload.style || settings.style || 'natural';
  const items = (Array.isArray(payload.items) ? payload.items : [])
    .slice(0, 40)
    .map((it) => ({ id: String(it?.id || '').trim(), text: String(it?.text || '').trim().slice(0, 1500) }))
    .filter((it) => it.id && it.text);

  if (items.length === 0) throw new Error('缺少待翻译句子列表');

  const configuredModel =
    provider === 'gemini'
      ? (settings.models.gemini || 'gemini-3.1-flash-lite')
      : provider === 'deepseek'
        ? (settings.models.deepseek || 'deepseek-flash')
        : provider === 'qwen'
          ? (settings.models.qwen || 'qwen3.8-flash')
          : provider === 'youdao'
            ? (settings.models.youdao || 'general')
            : provider === 'bing'
              ? 'bing-web-free'
              : provider === 'google'
                ? 'gtx-free'
                : 'general';
  const thinkingTag =
    provider === 'deepseek'
      ? (settings.deepseekThinking || 'disabled')
      : provider === 'qwen'
        ? (settings.qwenThinking || 'disabled')
        : '';

  const startedAt = Date.now();
  const results = {};
  const uncached = [];

  for (const item of items) {
    const ck = `${provider}|${configuredModel}|${thinkingTag}|${targetLang}|${style}|${item.text}`;
    const hit = translateCache.get(ck);
    if (hit?.translatedText) {
      results[item.id] = hit.translatedText;
    } else {
      uncached.push(item);
    }
  }

  if (uncached.length === 0) {
    return { results, provider, model: configuredModel, elapsedMs: 0, cachedCount: items.length };
  }

  let usedModel = configuredModel;
  let actualProvider = provider;
  let fallbackFrom;
  let fallbackNotice;

  if (provider === 'bing') {
    const translatedList = await translateWithBingBatch(
      uncached.map((it) => it.text),
      targetLang
    );
    usedModel = 'bing-web-free';
    uncached.forEach((item, idx) => {
      const t = translatedList[idx] || '';
      if (t) {
        results[item.id] = t;
        const ck = `${provider}|${configuredModel}|${thinkingTag}|${targetLang}|${style}|${item.text}`;
        translateCache.set(ck, { translatedText: t, sourceLang: detectLanguageCode(item.text), targetLang, provider: 'bing', model: usedModel });
      }
    });
  } else if (provider === 'google') {
    let translatedList;
    try {
      translatedList = await translateWithGoogleFreeBatch(
        uncached.map((it) => it.text),
        targetLang
      );
      usedModel = 'gtx-free';
    } catch {
      translatedList = await translateWithBingBatch(
        uncached.map((it) => it.text),
        targetLang
      );
      actualProvider = 'bing';
      usedModel = 'bing-web-free';
      fallbackFrom = 'google';
      fallbackNotice = GOOGLE_FALLBACK_NOTICE;
    }
    uncached.forEach((item, idx) => {
      const t = translatedList[idx] || '';
      if (t) {
        results[item.id] = t;
        if (!fallbackFrom) {
          const ck = `${provider}|${configuredModel}|${thinkingTag}|${targetLang}|${style}|${item.text}`;
          translateCache.set(ck, { translatedText: t, sourceLang: detectLanguageCode(item.text), targetLang, provider: actualProvider, model: usedModel });
        }
      }
    });
  } else if (provider === 'youdao') {
    const out = new Array(uncached.length);
    let cursor = 0;
    const concurrency = Math.min(4, uncached.length);
    const worker = async () => {
      while (cursor < uncached.length) {
        const idx = cursor++;
        const item = uncached[idx];
        const srcLang = detectLanguageCode(item.text);
        const t = await translateWithYoudao(
          settings.apiKeys.youdaoAppKey,
          settings.apiKeys.youdaoAppSecret,
          settings.endpoints.youdao || 'https://openapi.youdao.com/api',
          configuredModel,
          item.text,
          srcLang,
          targetLang
        );
        out[idx] = { id: item.id, text: item.text, t };
      }
    };
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    for (const row of out) {
      results[row.id] = row.t;
      const ck = `${provider}|${configuredModel}|${thinkingTag}|${targetLang}|${style}|${row.text}`;
      translateCache.set(ck, { translatedText: row.t, sourceLang: detectLanguageCode(row.text), targetLang, provider, model: configuredModel });
    }
  } else {
    const targetLabel = targetLang.startsWith('zh') ? '简体中文' : 'English';
    const styleHint =
      style === 'academic'
        ? '学术严谨风格'
        : style === 'business'
          ? '商务正式风格'
          : style === 'concise'
            ? '精炼直白风格'
            : '自然流畅、地道易读的风格';
    const prompt = {
      system: [
        `你是一位专业双语文档译者。请将用户提供的句子 JSON 数组翻译为${targetLabel}（${styleHint}）。`,
        '严格要求：',
        '1. 结合上下文保持段落内术语统一、表达连贯。',
        '2. 必须严格只输出合法 JSON 数组，格式为 [{"id":"原id","t":"译文"}, ...]，条目数量与 id 与输入 100% 一一对应。',
        '3. 禁止输出任何 Markdown 代码块、解释或多余文字。'
      ].join('\n'),
      user: JSON.stringify(uncached.map((it) => ({ id: it.id, text: it.text }))),
      resolvedTarget: targetLang
    };

    const comp = await runExtensionLlmRaw(settings, provider, prompt);
    usedModel = comp.model;
    const parsed = extractJsonArrayFromText(comp.text);
    const mapped = new Map();
    if (parsed) {
      parsed.forEach((entry, idx) => {
        const id = typeof entry?.id === 'string' ? entry.id : uncached[idx]?.id;
        const tr = typeof entry?.t === 'string' ? entry.t.trim() : typeof entry?.translation === 'string' ? entry.translation.trim() : '';
        if (id && tr) mapped.set(id, tr);
      });
    }

    for (const item of uncached) {
      const t = mapped.get(item.id);
      if (t) {
        results[item.id] = t;
        const ck = `${provider}|${configuredModel}|${thinkingTag}|${targetLang}|${style}|${item.text}`;
        translateCache.set(ck, { translatedText: t, sourceLang: detectLanguageCode(item.text), targetLang, provider, model: usedModel });
      } else {
        const fallbackRes = await handleTranslate({ text: item.text, provider, targetLang, style });
        results[item.id] = fallbackRes.translatedText;
      }
    }
  }

  return {
    results,
    provider: actualProvider,
    model: usedModel,
    elapsedMs: Date.now() - startedAt,
    cachedCount: items.length - uncached.length,
    ...(fallbackFrom ? { fallbackFrom, fallbackNotice } : {})
  };
}

function normalizeLookupEnglishWord(raw) {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
  if (!cleaned || cleaned.length < 2 || cleaned.length > 36) return '';
  if (!/^[A-Za-z]+(?:-[A-Za-z]+)?$/.test(cleaned)) return '';
  return cleaned;
}

function formatIpaSlashes(raw) {
  const s = String(raw || '').trim().replace(/^\/+|\/+$/g, '').trim();
  return s ? `/${s}/` : '';
}

async function fetchDualPhonetics(word) {
  const key = String(word || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const cached = wordPhoneticCache.get(key);
  if (cached) return cached;
  if (inFlightPhonetics.has(key)) return inFlightPhonetics.get(key);

  const task = (async () => {
    let phoneticUs = '';
    let phoneticUk = '';
    let quickTranslation = '';
    let fullTranslation = '';
    let enDefinition = '';
    let posSummary = '';
    let exampleSentence = '';
    let exampleSentenceZh = '';

    // 1. Primary: Youdao JSON dictionary API (supports both single words & English phrases, zero key)
    try {
      const res = await fetchWithTimeout(
        `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(key)}&dicts=%7B%22count%22%3A2%2C%22dicts%22%3A%5B%5B%22ec%22%2C%22blng_sents_part%22%5D%5D%7D`,
        { method: 'GET' },
        3500
      );
      if (res.ok) {
        const data = await res.json();
        const w = data?.ec?.word?.[0];
        if (w) {
          phoneticUs = formatIpaSlashes(w.usphone || w.phone || '');
          phoneticUk = formatIpaSlashes(w.ukphone || w.phone || '');
          if (Array.isArray(w.trs)) {
            const defs = [];
            const posList = [];
            for (const item of w.trs.slice(0, 5)) {
              const t = item?.tr?.[0]?.l?.i?.[0];
              if (t) {
                const cleanLine = String(t).trim();
                if (cleanLine) {
                  defs.push(cleanLine);
                  const pm = /^([a-zA-Z]+\.)\s*/.exec(cleanLine);
                  if (pm && !posList.includes(pm[1])) posList.push(pm[1]);
                }
              }
            }
            quickTranslation = defs.slice(0, 2).join('；').slice(0, 240);
            fullTranslation = defs.join('\n').slice(0, 600);
            posSummary = posList.join(' / ');
          }
        }
        const pair = data?.blng_sents_part?.['sentence-pair']?.[0];
        const rawSent = pair?.sentence || pair?.['sentence-eng'] || '';
        const rawSentZh = pair?.['sentence-translation'] || '';
        if (rawSent) {
          exampleSentence = String(rawSent)
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 260);
        }
        if (rawSentZh) {
          exampleSentenceZh = String(rawSentZh)
            .replace(/<[^>]+>/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 260);
        }
      }
    } catch {
      // fall through to secondary source
    }

    // 2. Secondary: Free Dictionary API (single English words only)
    if (!/\s/.test(key) && (!phoneticUs || !phoneticUk || !exampleSentence)) {
      try {
        const res = await fetchWithTimeout(
          `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`,
          { method: 'GET' },
          3500
        );
        if (res.ok) {
          const entries = await res.json();
          if (Array.isArray(entries)) {
            let fallbackIpa = '';
            for (const entry of entries) {
              if (!fallbackIpa && typeof entry?.phonetic === 'string' && entry.phonetic.trim()) {
                fallbackIpa = formatIpaSlashes(entry.phonetic);
              }
              const list = Array.isArray(entry?.phonetics) ? entry.phonetics : [];
              for (const p of list) {
                const text = typeof p?.text === 'string' ? formatIpaSlashes(p.text) : '';
                const audio = String(p?.audio || '').toLowerCase();
                if (!text) continue;
                if (!fallbackIpa) fallbackIpa = text;
                if (!phoneticUs && (/-us\.mp3|_us\./.test(audio) || audio.includes('/us/'))) {
                  phoneticUs = text;
                } else if (!phoneticUk && (/-uk\.mp3|_uk\.|-gb\.mp3/.test(audio) || audio.includes('/uk/'))) {
                  phoneticUk = text;
                }
              }
              if (Array.isArray(entry?.meanings)) {
                const enDefs = [];
                for (const m of entry.meanings) {
                  const pLabel = m?.partOfSpeech ? `${String(m.partOfSpeech).slice(0, 8)}. ` : '';
                  for (const d of m?.definitions || []) {
                    if (!enDefinition && d?.definition && enDefs.length < 2) {
                      enDefs.push(`${pLabel}${String(d.definition).replace(/\s+/g, ' ').trim()}`);
                    }
                    if (!exampleSentence && d?.example && String(d.example).trim().length > 10) {
                      exampleSentence = String(d.example).replace(/\s+/g, ' ').trim().slice(0, 260);
                    }
                  }
                }
                if (!enDefinition && enDefs.length > 0) {
                  enDefinition = enDefs.join('\n').slice(0, 420);
                }
              }
            }
            if (!phoneticUs && fallbackIpa) phoneticUs = fallbackIpa;
            if (!phoneticUk && fallbackIpa) phoneticUk = fallbackIpa;
          }
        }
      } catch {
        // ignore network failure
      }
    }

    const result = {
      phoneticUs,
      phoneticUk,
      quickTranslation,
      fullTranslation,
      enDefinition,
      posSummary,
      exampleSentence,
      exampleSentenceZh
    };
    if (phoneticUs || phoneticUk || quickTranslation || fullTranslation || exampleSentence || exampleSentenceZh) {
      wordPhoneticCache.set(key, result);
    }
    return result;
  })();

  inFlightPhonetics.set(key, task);
  try {
    return await task;
  } finally {
    inFlightPhonetics.delete(key);
  }
}

const OFFLINE_PREFIXES = [
  ['trans', '跨越/转移'], ['inter', '相互/之间'], ['super', '超过/之上'], ['under', '在…之下'],
  ['counter', '相反/对抗'], ['multi', '多/复合'], ['micro', '微小'], ['macro', '宏观'],
  ['auto', '自动/自身'], ['anti', '反/抗'], ['over', '过度/之上'], ['semi', '半'],
  ['pre', '预先/在前'], ['pro', '向前/支持'], ['sub', '向下/次级'], ['dis', '否定/分离'],
  ['mis', '错误'], ['non', '非/无'], ['out', '超过/向外'], ['con', '共同/加强'],
  ['com', '共同/加强'], ['col', '共同'], ['cor', '共同'], ['sym', '共同'], ['syn', '共同'],
  ['per', '贯穿/彻底'], ['uni', '单一'], ['bi', '双/二'], ['tri', '三'], ['re', '再次/回'],
  ['de', '向下/去除'], ['ex', '向外/前任'], ['in', '向内/否定'], ['im', '向内/否定'],
  ['un', '否定/反'], ['en', '使成为'], ['em', '使成为'], ['ab', '偏离'], ['ad', '趋向']
];

const OFFLINE_ROOTS = [
  ['struct', '建造/结构', [{ word: 'construct', gloss: '建造' }, { word: 'structure', gloss: '结构' }, { word: 'instruct', gloss: '指导' }]],
  ['spect', '看/观察', [{ word: 'inspect', gloss: '检查' }, { word: 'perspective', gloss: '视角' }, { word: 'respect', gloss: '尊重' }]],
  ['dict', '说/断言', [{ word: 'predict', gloss: '预测' }, { word: 'contradict', gloss: '反驳' }, { word: 'verdict', gloss: '裁决' }]],
  ['duct', '引导', [{ word: 'conduct', gloss: '引导/实施' }, { word: 'deduce', gloss: '推断' }, { word: 'produce', gloss: '生产' }]],
  ['port', '搬运/携带', [{ word: 'transport', gloss: '运输' }, { word: 'import', gloss: '进口' }, { word: 'support', gloss: '支持' }]],
  ['fer', '带来/承载', [{ word: 'transfer', gloss: '转移' }, { word: 'infer', gloss: '推断' }, { word: 'prefer', gloss: '偏爱' }]],
  ['mit', '发送/派出', [{ word: 'transmit', gloss: '传输' }, { word: 'submit', gloss: '提交' }, { word: 'permit', gloss: '允许' }]],
  ['miss', '发送/派出', [{ word: 'mission', gloss: '任务' }, { word: 'dismiss', gloss: '解散' }, { word: 'emission', gloss: '排放' }]],
  ['pos', '放置', [{ word: 'compose', gloss: '组成' }, { word: 'expose', gloss: '暴露' }, { word: 'propose', gloss: '提议' }]],
  ['pon', '放置', [{ word: 'component', gloss: '组件' }, { word: 'postpone', gloss: '推迟' }, { word: 'opponent', gloss: '对手' }]],
  ['stant', '站立/存在', [{ word: 'constant', gloss: '恒定的' }, { word: 'instance', gloss: '实例' }, { word: 'substance', gloss: '实质' }]],
  ['stat', '站立/状态', [{ word: 'status', gloss: '状态' }, { word: 'static', gloss: '静态的' }, { word: 'establish', gloss: '建立' }]],
  ['sist', '站立/坚持', [{ word: 'persist', gloss: '坚持' }, { word: 'consist', gloss: '组成' }, { word: 'resist', gloss: '抵抗' }]],
  ['press', '压/按', [{ word: 'compress', gloss: '压缩' }, { word: 'express', gloss: '表达' }, { word: 'impress', gloss: '使印象深刻' }]],
  ['tract', '拉/拖', [{ word: 'extract', gloss: '提取' }, { word: 'abstract', gloss: '抽象' }, { word: 'attract', gloss: '吸引' }]],
  ['scrib', '写/刻画', [{ word: 'describe', gloss: '描述' }, { word: 'subscribe', gloss: '订阅' }, { word: 'transcribe', gloss: '转录' }]],
  ['script', '写/文本', [{ word: 'manuscript', gloss: '手稿' }, { word: 'transcript', gloss: '文字记录' }, { word: 'description', gloss: '描述' }]],
  ['vis', '看/见', [{ word: 'visible', gloss: '可见的' }, { word: 'revise', gloss: '修订' }, { word: 'supervise', gloss: '监督' }]],
  ['vid', '看/见', [{ word: 'evident', gloss: '明显的' }, { word: 'provide', gloss: '提供' }, { word: 'video', gloss: '视频' }]],
  ['form', '形状/形成', [{ word: 'transform', gloss: '转变' }, { word: 'reform', gloss: '改革' }, { word: 'inform', gloss: '通知' }]],
  ['rupt', '打破/断裂', [{ word: 'disrupt', gloss: '扰乱' }, { word: 'interrupt', gloss: '打断' }, { word: 'corrupt', gloss: '腐败' }]],
  ['ject', '投掷/抛出', [{ word: 'project', gloss: '投射/项目' }, { word: 'reject', gloss: '拒绝' }, { word: 'inject', gloss: '注入' }]],
  ['vert', '转/改变方向', [{ word: 'convert', gloss: '转换' }, { word: 'invert', gloss: '倒置' }, { word: 'divert', gloss: '转移' }]],
  ['vers', '转/朝向', [{ word: 'reverse', gloss: '逆转' }, { word: 'diverse', gloss: '多样的' }, { word: 'version', gloss: '版本' }]],
  ['tain', '握住/保持', [{ word: 'maintain', gloss: '维持' }, { word: 'contain', gloss: '包含' }, { word: 'retain', gloss: '保留' }]],
  ['tend', '伸展/趋向', [{ word: 'extend', gloss: '延伸' }, { word: 'intend', gloss: '打算' }, { word: 'attend', gloss: '参加' }]],
  ['cept', '拿取/领会', [{ word: 'concept', gloss: '概念' }, { word: 'accept', gloss: '接受' }, { word: 'perceive', gloss: '感知' }]],
  ['cap', '拿取/容纳', [{ word: 'capture', gloss: '捕获' }, { word: 'capable', gloss: '有能力的' }, { word: 'capacity', gloss: '容量' }]],
  ['cred', '相信/信任', [{ word: 'credible', gloss: '可信的' }, { word: 'credit', gloss: '信用' }, { word: 'incredible', gloss: '难以置信的' }]],
  ['log', '言语/学科/逻辑', [{ word: 'logic', gloss: '逻辑' }, { word: 'dialogue', gloss: '对话' }, { word: 'analogy', gloss: '类比' }]],
  ['graph', '书写/记录', [{ word: 'graphic', gloss: '图形的' }, { word: 'paragraph', gloss: '段落' }, { word: 'biography', gloss: '传记' }]],
  ['chron', '时间', [{ word: 'chronic', gloss: '慢性的' }, { word: 'synchronize', gloss: '同步' }, { word: 'chronology', gloss: '年表' }]],
  ['path', '感受/情感', [{ word: 'empathy', gloss: '共情' }, { word: 'sympathy', gloss: '同情' }, { word: 'apathy', gloss: '冷漠' }]],
  ['pel', '推动/驱使', [{ word: 'compel', gloss: '强迫' }, { word: 'propel', gloss: '推进' }, { word: 'expel', gloss: '驱逐' }]],
  ['puls', '推动/搏动', [{ word: 'impulse', gloss: '冲动' }, { word: 'compulsive', gloss: '强迫性的' }, { word: 'repulse', gloss: '击退' }]],
  ['flu', '流动', [{ word: 'fluent', gloss: '流利的' }, { word: 'influence', gloss: '影响' }, { word: 'fluctuate', gloss: '波动' }]],
  ['gen', '产生/种类', [{ word: 'generate', gloss: '生成' }, { word: 'generic', gloss: '通用的' }, { word: 'genuine', gloss: '真正的' }]],
  ['sens', '感觉/知觉', [{ word: 'sensitive', gloss: '敏感的' }, { word: 'consensus', gloss: '共识' }, { word: 'sensation', gloss: '感觉' }]],
  ['sent', '感觉/同意', [{ word: 'consent', gloss: '同意' }, { word: 'resent', gloss: '怨恨' }, { word: 'sentiment', gloss: '情绪' }]],
  ['sign', '标记/信号', [{ word: 'significant', gloss: '显著的' }, { word: 'design', gloss: '设计' }, { word: 'assign', gloss: '分配' }]],
  ['solv', '松开/解决', [{ word: 'resolve', gloss: '解决' }, { word: 'dissolve', gloss: '溶解' }, { word: 'evolve', gloss: '演化' }]],
  ['volv', '滚动/旋转', [{ word: 'evolve', gloss: '演变' }, { word: 'involve', gloss: '涉及' }, { word: 'revolve', gloss: '旋转' }]],
  ['clar', '清楚/明亮', [{ word: 'clarity', gloss: '清晰度' }, { word: 'clarify', gloss: '澄清' }, { word: 'declare', gloss: '声明' }]],
  ['lumin', '光/照亮', [{ word: 'luminous', gloss: '发光的' }, { word: 'illuminate', gloss: '照亮' }, { word: 'luminance', gloss: '亮度' }]],
  ['cogn', '知道/认知', [{ word: 'recognize', gloss: '识别' }, { word: 'cognitive', gloss: '认知的' }, { word: 'incognito', gloss: '隐姓埋名的' }]],
  ['fin', '界限/结束', [{ word: 'define', gloss: '定义' }, { word: 'finite', gloss: '有限的' }, { word: 'refine', gloss: '精炼' }]],
  ['act', '做/行动', [{ word: 'interact', gloss: '互动' }, { word: 'react', gloss: '反应' }, { word: 'activate', gloss: '激活' }]],
  ['fac', '做/制造', [{ word: 'factor', gloss: '因素' }, { word: 'facilitate', gloss: '促进' }, { word: 'manufacture', gloss: '制造' }]],
  ['fect', '做/造成', [{ word: 'effect', gloss: '效果' }, { word: 'affect', gloss: '影响' }, { word: 'perfect', gloss: '完美' }]],
  ['grad', '步/级', [{ word: 'gradual', gloss: '逐渐的' }, { word: 'upgrade', gloss: '升级' }, { word: 'degrade', gloss: '降级' }]],
  ['gress', '走/行进', [{ word: 'progress', gloss: '进步' }, { word: 'regress', gloss: '退步' }, { word: 'aggressive', gloss: '进取的' }]]
];

const OFFLINE_SUFFIXES = [
  ['ization', '名词后缀（…化）'], ['isation', '名词后缀（…化）'], ['ational', '形容词后缀'],
  ['ibility', '名词后缀（可…性）'], ['ability', '名词后缀（可…性）'], ['fulness', '名词后缀'],
  ['ment', '名词后缀（行为/结果）'], ['tion', '名词后缀（行为/状态）'], ['sion', '名词后缀（行为/状态）'],
  ['tial', '形容词后缀（…的）'], ['cial', '形容词后缀（…的）'], ['ible', '形容词后缀（可…的）'],
  ['able', '形容词后缀（可…的）'], ['less', '形容词后缀（无…的）'], ['ness', '名词后缀（性质/状态）'],
  ['ship', '名词后缀（关系/身份）'], ['hood', '名词后缀（时期/状态）'], ['ward', '副词/形容词后缀（朝向）'],
  ['ance', '名词后缀（性质/状态）'], ['ence', '名词后缀（性质/状态）'], ['tive', '形容词后缀（具有…性质）'],
  ['sive', '形容词后缀（具有…性质）'], ['ical', '形容词后缀（…学的）'], ['ious', '形容词后缀（充满…的）'],
  ['eous', '形容词后缀（充满…的）'], ['ize', '动词后缀（使…化）'], ['ise', '动词后缀（使…化）'],
  ['ify', '动词后缀（使…化）'], ['ate', '动词/形容词后缀'], ['ity', '名词后缀（性质/程度）'],
  ['ive', '形容词后缀（…的）'], ['ous', '形容词后缀（充满…的）'], ['ful', '形容词后缀（充满…的）'],
  ['ist', '名词后缀（…者）'], ['ism', '名词后缀（…主义）'], ['ing', '动名词/现在分词后缀'],
  ['ed', '过去分词/形容词后缀'], ['al', '形容词/名词后缀'], ['ic', '形容词后缀（…的）'],
  ['er', '名词后缀（执行者）'], ['or', '名词后缀（执行者）'], ['ly', '副词后缀（…地）']
];

function analyzeOfflineEtymology(word) {
  const lower = word.toLowerCase();
  const parts = [];
  let rest = lower;

  let matchedPrefix = null;
  for (const [p, gloss] of OFFLINE_PREFIXES) {
    if (rest.startsWith(p) && rest.length - p.length >= 3) {
      matchedPrefix = [p, gloss];
      rest = rest.slice(p.length);
      break;
    }
  }

  let matchedSuffix = null;
  for (const [s, gloss] of OFFLINE_SUFFIXES) {
    if (rest.endsWith(s) && rest.length - s.length >= 3) {
      matchedSuffix = [s, gloss];
      rest = rest.slice(0, rest.length - s.length);
      break;
    }
  }

  let matchedRoot = null;
  for (const entry of OFFLINE_ROOTS) {
    if (rest.includes(entry[0]) || lower.includes(entry[0])) {
      matchedRoot = entry;
      break;
    }
  }

  if (matchedPrefix) {
    parts.push({ text: `${matchedPrefix[0]}-`, kind: 'prefix', gloss: matchedPrefix[1] });
  }
  if (matchedRoot) {
    parts.push({ text: matchedRoot[0], kind: 'root', gloss: matchedRoot[1] });
  } else if (rest) {
    parts.push({ text: rest, kind: 'root', gloss: '核心词干' });
  }
  if (matchedSuffix) {
    parts.push({ text: `-${matchedSuffix[0]}`, kind: 'suffix', gloss: matchedSuffix[1] });
  }

  const cognates = matchedRoot
    ? matchedRoot[2].filter((c) => c.word.toLowerCase() !== lower).slice(0, 3)
    : [];

  let mnemonic = '';
  if (matchedRoot && matchedPrefix && matchedSuffix) {
    mnemonic = `前缀 ${matchedPrefix[0]}-（${matchedPrefix[1]}）+ 词根 ${matchedRoot[0]}（${matchedRoot[1]}）+ 后缀 -${matchedSuffix[0]}（${matchedSuffix[1]}），合义即“${word}”。`;
  } else if (matchedRoot && matchedPrefix) {
    mnemonic = `由 ${matchedPrefix[0]}-（${matchedPrefix[1]}）引导核心词根 ${matchedRoot[0]}（${matchedRoot[1]}），顺着动作方向即可记住词义。`;
  } else if (matchedRoot && matchedSuffix) {
    mnemonic = `核心词根 ${matchedRoot[0]}（${matchedRoot[1]}）加后缀 -${matchedSuffix[0]}（${matchedSuffix[1]}），按词根引申记忆更牢固。`;
  } else if (matchedRoot) {
    mnemonic = `抓住核心词根 ${matchedRoot[0]}（${matchedRoot[1]}），结合常见同根词串联记忆。`;
  } else if (matchedPrefix || matchedSuffix) {
    mnemonic = `可拆分为 ${parts.map((p) => `${p.text}（${p.gloss}）`).join(' + ')}；配置大模型密钥可解锁更精准的词源故事与同根词。`;
  } else {
    mnemonic = `基础单根词（${lower}），建议结合语境联想与读音整体记忆；配置 DeepSeek / Gemini / Qwen 密钥后可生成深度词源助记。`;
  }

  return { parts, mnemonic, cognates, source: 'offline' };
}

function sanitizeEtymologyPayload(raw, word, source) {
  if (!raw || typeof raw !== 'object') return null;
  const rawParts = Array.isArray(raw.parts) ? raw.parts : [];
  const parts = rawParts
    .slice(0, 6)
    .map((p) => {
      const text = typeof p?.text === 'string' ? p.text.trim().slice(0, 32) : '';
      const gloss = typeof p?.gloss === 'string' ? p.gloss.trim().slice(0, 36) : '';
      const kind = p?.kind === 'prefix' || p?.kind === 'root' || p?.kind === 'suffix' ? p.kind : 'root';
      return { text, kind, gloss };
    })
    .filter((p) => p.text);

  const mnemonic = typeof raw.mnemonic === 'string' ? raw.mnemonic.trim().slice(0, 200) : '';
  const lower = word.toLowerCase();
  const rawCognates = Array.isArray(raw.cognates) ? raw.cognates : [];
  const seen = new Set([lower]);
  const cognates = [];
  for (const c of rawCognates) {
    const w = normalizeLookupEnglishWord(c?.word || '');
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    cognates.push({
      word: w.toLowerCase(),
      gloss: typeof c?.gloss === 'string' ? c.gloss.trim().slice(0, 24) : ''
    });
    if (cognates.length >= 4) break;
  }

  if (parts.length === 0 && !mnemonic) return null;
  return { parts, mnemonic, cognates, source };
}

const EXTENSION_LLM_PRIORITY = ['deepseek', 'gemini', 'qwen'];

function pickAvailableExtensionLlm(settings, preferredProvider) {
  const keys = settings?.apiKeys || {};
  if (
    EXTENSION_LLM_PRIORITY.includes(preferredProvider) &&
    String(keys[preferredProvider] || '').trim()
  ) {
    return preferredProvider;
  }
  for (const candidate of EXTENSION_LLM_PRIORITY) {
    if (String(keys[candidate] || '').trim()) {
      return candidate;
    }
  }
  return null;
}

async function fetchWordEtymology(settings, preferredProvider, word) {
  const key = word.toLowerCase();
  const cached = wordEtymologyCache.get(key);
  if (cached) return cached;
  if (inFlightEtymology.has(key)) return inFlightEtymology.get(key);

  const task = (async () => {
    const llmProvider = pickAvailableExtensionLlm(settings, preferredProvider);

    if (!llmProvider) {
      return analyzeOfflineEtymology(word);
    }

    const prompt = {
      system: [
        '你是英语词源与词根词缀记忆专家。请对给定英文单词做极简、精准、易记的词根词缀拆解，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
        '{',
        '  "parts": [{"text": "sub-", "kind": "prefix", "gloss": "向下/基础"}, {"text": "stant", "kind": "root", "gloss": "站立/存在"}, {"text": "-ial", "kind": "suffix", "gloss": "形容词"}],',
        '  "mnemonic": "一句话核心助记（不超过45个汉字，直击词根到词义的逻辑桥梁）",',
        '  "cognates": [{"word": "substance", "gloss": "实质"}, {"word": "constant", "gloss": "恒定的"}, {"word": "instance", "gloss": "实例"}]',
        '}',
        '要求：parts 仅含 prefix/root/suffix 三种 kind；若为不可再分的原生基础词，parts 仅放 1 个 root 并在 mnemonic 中给出精准词源/联想记忆；cognates 给 2-3 个高频同根英语单词。'
      ].join('\n'),
      user: key,
      resolvedTarget: 'zh-CN'
    };

    try {
      const comp = await runExtensionLlmRaw(settings, llmProvider, prompt, {
        deepseekThinking: 'disabled',
        qwenThinking: 'disabled'
      });
      const parsed = extractJsonObjectFromText(comp.text);
      const clean = sanitizeEtymologyPayload(parsed, word, 'ai');
      if (clean) {
        wordEtymologyCache.set(key, clean);
        return clean;
      }
    } catch {
      // fall back cleanly to offline heuristics
    }

    return analyzeOfflineEtymology(word);
  })();

  inFlightEtymology.set(key, task);
  try {
    return await task;
  } finally {
    inFlightEtymology.delete(key);
  }
}

let offlineEcdictBundlePromise = null;

async function getOfflineEcdictBundle() {
  if (!offlineEcdictBundlePromise) {
    offlineEcdictBundlePromise = (async () => {
      try {
        const [dictRes, booksRes] = await Promise.all([
          fetch(chrome.runtime.getURL('data/ecdict-core.json')),
          fetch(chrome.runtime.getURL('data/wordbooks.json'))
        ]);
        if (!dictRes.ok || !booksRes.ok) return null;
        const [dictData, booksData] = await Promise.all([dictRes.json(), booksRes.json()]);
        const wordToBooks = new Map();
        const books = Array.isArray(booksData?.books) ? booksData.books : [];
        for (const b of books) {
          const bMeta = { id: b.id, name: b.name };
          const list = Array.isArray(b.words) ? b.words : [];
          for (const item of list) {
            const w = (Array.isArray(item) ? item[0] : item || '').toLowerCase();
            if (!w) continue;
            let arr = wordToBooks.get(w);
            if (!arr) {
              arr = [];
              wordToBooks.set(w, arr);
            }
            arr.push(bMeta);
          }
        }
        return {
          dict: dictData?.dict || {},
          lemmas: dictData?.lemmas || {},
          books,
          wordToBooks,
          wordCount: Number(dictData?.wordCount || 0)
        };
      } catch {
        return null;
      }
    })();
  }
  return offlineEcdictBundlePromise;
}

function decodeOfflineDictRow(word, row, inBooks) {
  if (!Array.isArray(row)) return null;
  const rawPh = String(row[0] || '').trim();
  const phonetic = rawPh ? `/${rawPh.replace(/^\/+|\/+$/g, '')}/` : '';
  const translation = String(row[1] || '');
  const definition = String(row[2] || '');
  const pos = String(row[3] || '');
  const tag = String(row[4] || '');
  const collins = Number(row[5] || 0);
  const oxford = Number(row[6] || 0);
  const bnc = Number(row[7] || 0);
  const frq = Number(row[8] || 0);
  const exchange = String(row[9] || '');
  const etymologySummary = String(row[10] || '');
  const etymologyMnemonic = String(row[11] || '');
  const cognates = Array.isArray(row[12]) ? row[12] : [];
  const examples = Array.isArray(row[13]) ? row[13] : [];
  return {
    word,
    phonetic,
    translation,
    definition,
    pos,
    tag,
    collins,
    oxford,
    bnc,
    frq,
    exchange,
    etymologySummary,
    etymologyMnemonic,
    cognates,
    examples,
    inBooks: inBooks || []
  };
}

async function lookupOfflineEcdictWord(rawWord) {
  const bundle = await getOfflineEcdictBundle();
  if (!bundle) return null;
  const norm = String(rawWord || '').trim().toLowerCase();
  if (!norm) return null;

  const directRow = bundle.dict[norm];
  const directBooks = bundle.wordToBooks.get(norm) || [];
  if (directRow) {
    const directTag = String(directRow[4] || '').trim();
    const directExch = String(directRow[9] || '');
    if (!directTag && directBooks.length === 0) {
      const m0 = /(?:^|\/)0:([a-z][a-z'-]*)/i.exec(directExch);
      const lemmaCandidate = (m0 && m0[1] ? m0[1].toLowerCase() : '') || bundle.lemmas[norm] || '';
      if (lemmaCandidate && lemmaCandidate !== norm && bundle.dict[lemmaCandidate]) {
        return {
          record: decodeOfflineDictRow(lemmaCandidate, bundle.dict[lemmaCandidate], bundle.wordToBooks.get(lemmaCandidate)),
          canonicalWord: lemmaCandidate,
          matchedViaLemma: true,
          inflectedFrom: norm
        };
      }
    }
    return {
      record: decodeOfflineDictRow(norm, directRow, directBooks),
      canonicalWord: norm,
      matchedViaLemma: false
    };
  }

  const lemma = bundle.lemmas[norm];
  if (lemma && bundle.dict[lemma]) {
    return {
      record: decodeOfflineDictRow(lemma, bundle.dict[lemma], bundle.wordToBooks.get(lemma)),
      canonicalWord: lemma,
      matchedViaLemma: true,
      inflectedFrom: norm
    };
  }
  return null;
}

function buildOfflineFallbackExample(word, posStr, transStr) {
  const cleanGloss = String(transStr || '')
    .split(/\n/)[0]
    .replace(/^[a-zA-Z./]+\s+/, '')
    .split(/[;；,，]/)[0]
    .trim()
    .slice(0, 24);
  const posLower = `${posStr || ''} ${transStr || ''}`.toLowerCase();
  if (/\b(v|vt|vi)\b|\bv\./.test(posLower)) {
    return {
      en: `They tried to ${word} the issue carefully before making a decision.`,
      zh: cleanGloss
        ? `在做决定之前，他们尝试认真地「${cleanGloss}」这个问题。`
        : `在做决定之前，他们尝试认真处理「${word}」相关的问题。`
    };
  }
  if (/\b(adj|a)\b|\badj\.|\ba\./.test(posLower)) {
    return {
      en: `This approach proved to be remarkably ${word} in practice.`,
      zh: cleanGloss
        ? `这种方法在实践中证明非常「${cleanGloss}」。`
        : `这种方法在实践中表现出明显的「${word}」特征。`
    };
  }
  if (/\badv\b|\badv\./.test(posLower)) {
    return {
      en: `She explained the concept ${word} during the seminar.`,
      zh: cleanGloss
        ? `她在研讨会上「${cleanGloss}」地阐释了这个概念。`
        : `她在研讨会上以「${word}」的方式阐释了这个概念。`
    };
  }
  return {
    en: `Understanding the role of ${word} is essential in this context.`,
    zh: cleanGloss
      ? `在这个语境下，理解「${cleanGloss}」的作用非常关键。`
      : `在这个语境下，理解「${word}」的作用非常关键。`
  };
}

async function handleWordInsights(payload = {}) {
  const word = normalizeLookupEnglishWord(payload.word || '');
  if (!word) {
    return { word: '', phoneticUs: '', phoneticUk: '', etymology: null, cached: false };
  }
  const settings = await getSettings();
  const includeEtymology = payload.includeEtymology !== false;
  const preferredProvider = payload.provider || settings.provider || 'deepseek';

  const offlineHit = await lookupOfflineEcdictWord(word);
  const offlineRec = offlineHit?.record || null;
  const canonicalWord = offlineHit?.canonicalWord || word;

  const hasOfflineExample = Boolean(offlineRec?.examples?.[0]?.en);
  const phoneticsPromise =
    offlineRec?.phonetic && hasOfflineExample
      ? Promise.resolve({
          phoneticUs: offlineRec.phonetic,
          phoneticUk: offlineRec.phonetic,
          quickTranslation: offlineRec.translation.split('\n')[0] || '',
          fullTranslation: offlineRec.translation || '',
          enDefinition: offlineRec.definition || '',
          posSummary: offlineRec.pos || '',
          exampleSentence: offlineRec.examples[0].en || '',
          exampleSentenceZh: offlineRec.examples[0].zh || ''
        })
      : fetchDualPhonetics(canonicalWord).then((remote) => ({
          phoneticUs: remote.phoneticUs || offlineRec?.phonetic || '',
          phoneticUk: remote.phoneticUk || offlineRec?.phonetic || '',
          quickTranslation: offlineRec?.translation?.split('\n')[0] || remote.quickTranslation || '',
          fullTranslation: offlineRec?.translation || remote.fullTranslation || remote.quickTranslation || '',
          enDefinition: offlineRec?.definition || remote.enDefinition || '',
          posSummary: offlineRec?.pos || remote.posSummary || '',
          exampleSentence: offlineRec?.examples?.[0]?.en || remote.exampleSentence || '',
          exampleSentenceZh: offlineRec?.examples?.[0]?.zh || remote.exampleSentenceZh || ''
        }));

  const key = canonicalWord.toLowerCase();
  let bundledEtym = null;
  if (offlineRec && (offlineRec.etymologySummary || offlineRec.etymologyMnemonic)) {
    const fallbackMorph = analyzeOfflineEtymology(canonicalWord);
    const parsedParts = offlineRec.etymologySummary
      ? offlineRec.etymologySummary
          .split(/\s*\+\s*/)
          .filter(Boolean)
          .map((seg) => ({
            text: seg,
            kind: seg.endsWith('-') ? 'prefix' : seg.startsWith('-') ? 'suffix' : 'root',
            gloss: ''
          }))
      : [];
    const bundledCognates = Array.isArray(offlineRec.cognates) ? offlineRec.cognates.slice(0, 4) : [];
    bundledEtym = {
      parts: parsedParts.length > 0 ? parsedParts : fallbackMorph?.parts || [],
      summary: offlineRec.etymologySummary || fallbackMorph?.summary || '',
      mnemonic: offlineRec.etymologyMnemonic || fallbackMorph?.mnemonic || '',
      cognates: bundledCognates.length > 0 ? bundledCognates : fallbackMorph?.cognates || [],
      source: 'offline'
    };
  }
  const cachedEtym = wordEtymologyCache.get(key) || bundledEtym || null;
  const etymologyPromise = includeEtymology
    ? cachedEtym
      ? Promise.resolve(cachedEtym)
      : fetchWordEtymology(settings, preferredProvider, canonicalWord)
    : Promise.resolve(cachedEtym || analyzeOfflineEtymology(canonicalWord));

  const [phonetics, etymology] = await Promise.all([phoneticsPromise, etymologyPromise]);
  const finalEtymology = etymology || analyzeOfflineEtymology(canonicalWord);

  let finalExampleEn = phonetics.exampleSentence || offlineRec?.examples?.[0]?.en || '';
  let finalExampleZh = phonetics.exampleSentenceZh || offlineRec?.examples?.[0]?.zh || '';
  if (finalExampleEn && !finalExampleZh) {
    try {
      finalExampleZh = await translateFreeVocabHelper(finalExampleEn, 'zh-CN');
    } catch {
      finalExampleZh = '';
    }
  }
  if (!finalExampleEn) {
    const fb = buildOfflineFallbackExample(
      canonicalWord,
      offlineRec?.pos || phonetics.posSummary,
      offlineRec?.translation || phonetics.fullTranslation || phonetics.quickTranslation
    );
    finalExampleEn = fb.en;
    finalExampleZh = fb.zh;
  }

  const dictInfo = offlineRec
    ? {
        fromOfflineDict: true,
        canonicalWord: offlineHit.canonicalWord,
        matchedViaLemma: offlineHit.matchedViaLemma,
        inflectedFrom: offlineHit.inflectedFrom,
        translation: offlineRec.translation || phonetics.fullTranslation || '',
        definition: offlineRec.definition || phonetics.enDefinition || '',
        pos: offlineRec.pos || phonetics.posSummary || '',
        tag: offlineRec.tag,
        collins: offlineRec.collins,
        oxford: offlineRec.oxford,
        bnc: offlineRec.bnc,
        frq: offlineRec.frq,
        exchange: offlineRec.exchange,
        inBooks: offlineRec.inBooks
      }
    : phonetics.fullTranslation || phonetics.enDefinition || phonetics.posSummary
      ? {
          fromOfflineDict: false,
          canonicalWord,
          matchedViaLemma: false,
          translation: phonetics.fullTranslation || phonetics.quickTranslation || '',
          definition: phonetics.enDefinition || '',
          pos: phonetics.posSummary || '',
          tag: '',
          collins: 0,
          oxford: 0,
          bnc: 0,
          frq: 0,
          exchange: '',
          inBooks: []
        }
      : undefined;

  return {
    word: canonicalWord,
    phoneticUs: phonetics.phoneticUs || offlineRec?.phonetic || '',
    phoneticUk: phonetics.phoneticUk || offlineRec?.phonetic || '',
    quickTranslation: phonetics.quickTranslation || offlineRec?.translation?.split('\n')[0] || '',
    exampleSentence: finalExampleEn,
    exampleSentenceZh: finalExampleZh,
    etymology: finalEtymology,
    cached: Boolean(cachedEtym || offlineRec),
    dictInfo
  };
}

async function handleExplain(payload = {}) {
  const settings = await getSettings();
  const selectedText = String(payload.selectedText || '').trim().slice(0, 400);
  if (!selectedText) throw new Error('请先划选需要深度解析的词句');

  const side = payload.side === 'source' ? 'source' : 'target';
  const sentenceText = String(payload.sentenceText || '').trim().slice(0, 1200);
  const pairedSentenceText = String(payload.pairedSentenceText || '').trim().slice(0, 1200);
  const includeEtymology = payload.includeEtymology === true;
  const standaloneWord = payload.standaloneWord === true;

  const requestedProvider = payload.provider || settings.provider || 'deepseek';
  const resolvedLlm = pickAvailableExtensionLlm(settings, requestedProvider);
  const provider = resolvedLlm || requestedProvider;
  const useFreeDictionary = !resolvedLlm;

  const cacheKey = `${useFreeDictionary ? 'free-dict' : provider}|${side}|${includeEtymology ? 'etym1' : 'etym0'}|${standaloneWord ? 'solo' : 'ctx'}|${selectedText}|${sentenceText}|${pairedSentenceText}`;
  const cached = explainCache.get(cacheKey);
  if (cached) return { ...cached, cached: true };
  if (inFlightExplain.has(cacheKey)) return inFlightExplain.get(cacheKey);

  const task = (async () => {
    const directEnglishWord = normalizeLookupEnglishWord(selectedText);
    const directPhoneticsPromise = directEnglishWord
      ? fetchDualPhonetics(directEnglishWord)
      : Promise.resolve({ phoneticUs: '', phoneticUk: '' });

    if (useFreeDictionary) {
      const [freeRes, directPhonetics] = await Promise.all([
        explainWithFreeDictionary(selectedText, side, pairedSentenceText),
        directPhoneticsPromise
      ]);
      const lookupWord = directEnglishWord || normalizeLookupEnglishWord(freeRes.alignedSpan || freeRes.speakText || '');
      let phonetics = directPhonetics;
      if (lookupWord && !directEnglishWord) {
        phonetics = await fetchDualPhonetics(lookupWord);
      }
      const etymology =
        lookupWord && includeEtymology
          ? analyzeOfflineEtymology(lookupWord)
          : (lookupWord ? wordEtymologyCache.get(lookupWord.toLowerCase()) || null : null);

      const enriched = {
        ...freeRes,
        phoneticUs: phonetics.phoneticUs || freeRes.phonetic || '',
        phoneticUk: phonetics.phoneticUk || '',
        phonetic: freeRes.phonetic || phonetics.phoneticUs || phonetics.phoneticUk || '',
        etymology
      };
      explainCache.set(cacheKey, enriched);
      return enriched;
    }

    const schemaLines = [
      '{',
      '  "word": "划选的词或短语",',
      standaloneWord
        ? '  "alignedSpan": "该英文单词最核心的简短中文对应义（1-4个词）",'
        : '  "alignedSpan": "必须是从对面栏对应句子(pairedSentence)中原样截取的最精确对应词或短语子串（保持大小写与原文完全一致，用于精确高亮；若实在找不到可留空）",',
      '  "phonetic": "音标或拼音（优先给出英文对应词的 IPA 音标）",',
      '  "partOfSpeech": "词性及领域标签，例如 n. 名词 · 计算机架构",',
      standaloneWord
        ? '  "contextualMeaning": "该英文单词的核心中文释义与典型使用场景（2-3句）",'
        : '  "contextualMeaning": "结合当前上下文的详细中文释义，点明为什么此处这样翻译或表达（2-3句）",',
      '  "nuance": "细微语义辨析、地道搭配或语域提示（1-2句）",',
      '  "examples": [{"en": "简洁地道的英文例句", "zh": "对应中文译文"}],',
      includeEtymology
        ? '  "speakText": "最适合朗读学习的短语（若划选为中文且有对应英文 alignedSpan，给出英文；否则给出划选内容）",'
        : '  "speakText": "最适合朗读学习的短语（若划选为中文且有对应英文 alignedSpan，给出英文；否则给出划选内容）"',
      // STRICT ZERO-TOKEN GUARD: Only emit etymology schema lines when user actually expanded etymology!
      ...(includeEtymology
        ? [
            '  "etymology": {"parts": [{"text": "sub-", "kind": "prefix", "gloss": "向下/基础"}, {"text": "stant", "kind": "root", "gloss": "站立"}], "mnemonic": "不超过45字的一句话词根助记", "cognates": [{"word": "substance", "gloss": "实质"}, {"word": "constant", "gloss": "恒定的"}]}'
          ]
        : []),
      '}'
    ];

    const prompt = {
      system: [
        standaloneWord
          ? '你是一位资深双语语言学专家。用户点击了一个同根词进行延伸精读，请给出精准实用的独立词条精讲，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：'
          : '你是一位资深双语语言学与翻译精讲专家。用户正在左右双语对照阅读文档，并在其中一栏划选了一个词或短语。请结合当前句子与对面栏对应的句子，给出精准、深刻、实用的语境精讲，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
        ...schemaLines
      ].join('\n'),
      user: standaloneWord
        ? JSON.stringify({ word: selectedText, mode: 'cognate_jump' })
        : JSON.stringify({
            selectedText,
            selectedSide: side === 'target' ? '译文栏（右侧）' : '原文栏（左侧）',
            currentSentence: sentenceText,
            pairedSentence: pairedSentenceText
          }),
      resolvedTarget: 'zh-CN'
    };

    const [comp, directPhonetics] = await Promise.all([
      runExtensionLlmRaw(settings, provider, prompt),
      directPhoneticsPromise
    ]);
    const parsed = extractJsonObjectFromText(comp.text) || {};
    const alignedSpan = typeof parsed.alignedSpan === 'string' ? parsed.alignedSpan.trim() : '';
    const speakText =
      typeof parsed.speakText === 'string' && parsed.speakText.trim()
        ? parsed.speakText.trim()
        : alignedSpan || selectedText;
    const rawExamples = Array.isArray(parsed.examples) ? parsed.examples : [];
    const examples = rawExamples
      .slice(0, 2)
      .map((ex) => ({
        en: typeof ex?.en === 'string' ? ex.en.trim() : '',
        zh: typeof ex?.zh === 'string' ? ex.zh.trim() : ''
      }))
      .filter((ex) => ex.en || ex.zh);

    const lookupWord =
      directEnglishWord ||
      normalizeLookupEnglishWord(alignedSpan) ||
      normalizeLookupEnglishWord(speakText);
    let phonetics = directPhonetics;
    if (lookupWord && !directEnglishWord) {
      phonetics = await fetchDualPhonetics(lookupWord);
    }

    let etymology = null;
    if (lookupWord) {
      if (includeEtymology) {
        etymology =
          sanitizeEtymologyPayload(parsed.etymology, lookupWord, 'ai') ||
          wordEtymologyCache.get(lookupWord.toLowerCase()) ||
          null;
        if (etymology) {
          wordEtymologyCache.set(lookupWord.toLowerCase(), etymology);
        }
      } else {
        etymology = wordEtymologyCache.get(lookupWord.toLowerCase()) || null;
      }
    }

    const llmPhonetic = typeof parsed.phonetic === 'string' ? parsed.phonetic.trim() : '';
    const result = {
      word: typeof parsed.word === 'string' && parsed.word.trim() ? parsed.word.trim() : selectedText,
      alignedSpan,
      phonetic: llmPhonetic || phonetics.phoneticUs || phonetics.phoneticUk || '',
      phoneticUs: phonetics.phoneticUs || '',
      phoneticUk: phonetics.phoneticUk || '',
      etymology,
      partOfSpeech: typeof parsed.partOfSpeech === 'string' ? parsed.partOfSpeech.trim() : '',
      contextualMeaning:
        typeof parsed.contextualMeaning === 'string' && parsed.contextualMeaning.trim()
          ? parsed.contextualMeaning.trim()
          : comp.text.slice(0, 360),
      nuance: typeof parsed.nuance === 'string' ? parsed.nuance.trim() : '',
      examples,
      speakText,
      speakLang: detectLanguageCode(speakText),
      provider,
      model: comp.model,
      cached: false
    };
    explainCache.set(cacheKey, result);
    return result;
  })();

  inFlightExplain.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightExplain.delete(cacheKey);
  }
}

async function handleTestModel(payload) {
  const provider = payload.provider || 'deepseek';
  const startedAt = Date.now();
  const testPrompt = {
    srcCode: 'en-US',
    resolvedTarget: 'zh-CN',
    system: '你是一位专业译者。请仅输出译文本身，不要任何解释。',
    user: 'Hello'
  };

  if (provider === 'gemini') {
    const res = await translateWithGemini(
      payload.apiKey,
      payload.endpoint || 'https://generativelanguage.googleapis.com/v1beta',
      payload.model || 'gemini-3.1-flash-lite',
      testPrompt,
      false
    );
    return { latencyMs: Date.now() - startedAt, model: res.model, sampleOutput: res.translated };
  }

  if (provider === 'deepseek') {
    const model = (payload.model || 'deepseek-flash').trim();
    const out = await translateWithOpenAICompat(
      'deepseek',
      'DeepSeek',
      (payload.apiKey || '').trim(),
      payload.endpoint || 'https://api.deepseek.com',
      model,
      testPrompt,
      { deepseekThinking: payload.deepseekThinking || 'disabled', isProbe: true }
    );
    return { latencyMs: Date.now() - startedAt, model, sampleOutput: out };
  }

  if (provider === 'qwen') {
    const model = (payload.model || 'qwen3.8-flash').trim();
    const out = await translateWithOpenAICompat(
      'qwen',
      'Qwen',
      (payload.apiKey || '').trim(),
      payload.endpoint || 'https://maas.qianwenaiapi.com/compatible-mode/v1',
      model,
      testPrompt,
      { qwenThinking: payload.qwenThinking || 'disabled', isProbe: true }
    );
    return { latencyMs: Date.now() - startedAt, model, sampleOutput: out };
  }

  if (provider === 'youdao') {
    const domain = (payload.model || 'general').trim() || 'general';
    const out = await translateWithYoudao(
      payload.appKey,
      payload.appSecret,
      payload.endpoint || 'https://openapi.youdao.com/api',
      domain,
      'Hello',
      'en-US',
      'zh-CN'
    );
    return { latencyMs: Date.now() - startedAt, model: domain, sampleOutput: out };
  }

  if (provider === 'bing') {
    const out = await translateWithBing('Hello', 'zh-CN');
    return { latencyMs: Date.now() - startedAt, model: 'bing-web-free', sampleOutput: out };
  }

  if (provider === 'google') {
    try {
      const out = await translateWithGoogleFree('Hello', 'zh-CN');
      return { latencyMs: Date.now() - startedAt, model: 'gtx-free', sampleOutput: out };
    } catch {
      const out = await translateWithBing('Hello', 'zh-CN');
      return {
        latencyMs: Date.now() - startedAt,
        model: 'bing-web-free',
        sampleOutput: out,
        fallbackFrom: 'google',
        fallbackNotice: GOOGLE_FALLBACK_NOTICE
      };
    }
  }

  throw new Error(`不支持的模型引擎：${provider}`);
}

function extractLocaleFromVoice(voiceName, fallbackLocale) {
  const parts = String(voiceName || '').split('-');
  if (parts.length >= 2) return `${parts[0]}-${parts[1]}`;
  return fallbackLocale;
}

let cachedOAuthToken = {
  accessToken: '',
  expiresAt: 0,
  clientEmail: ''
};

function base64UrlEncodeBytes(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  return base64UrlEncodeBytes(bytes);
}

function pemToArrayBuffer(pem) {
  const cleaned = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, '')
    .replace(/-----END PRIVATE KEY-----/g, '')
    .replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

async function getGoogleCloudAccessToken(serviceAccountJsonStr) {
  let sa;
  try {
    sa = JSON.parse(serviceAccountJsonStr);
  } catch {
    throw new Error('Google Cloud Service Account JSON 格式无效，请粘贴完整的 JSON 密钥内容。');
  }

  if (!sa?.client_email || !sa?.private_key) {
    throw new Error('Service Account JSON 缺少 client_email 或 private_key 字段。');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    cachedOAuthToken.accessToken &&
    cachedOAuthToken.clientEmail === sa.client_email &&
    Date.now() < cachedOAuthToken.expiresAt - 60_000
  ) {
    return cachedOAuthToken.accessToken;
  }

  const header = base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' });
  const claimSet = base64UrlEncodeJson({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600
  });
  const unsignedJwt = `${header}.${claimSet}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign']
  );

  const signatureBuffer = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(unsignedJwt)
  );
  const assertion = `${unsignedJwt}.${base64UrlEncodeBytes(new Uint8Array(signatureBuffer))}`;

  const tokenRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => '');
    throw new Error(`Google OAuth2 鉴权失败 (${tokenRes.status})：${errText.slice(0, 140)}`);
  }

  const tokenData = await tokenRes.json();
  if (!tokenData.access_token) {
    throw new Error('Google OAuth2 未返回 access_token');
  }

  cachedOAuthToken = {
    accessToken: tokenData.access_token,
    expiresAt: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
    clientEmail: sa.client_email
  };
  return cachedOAuthToken.accessToken;
}

const SHARED_CHIRP3_PERSONAS = new Set([
  'Kore', 'Aoede', 'Leda', 'Zephyr', 'Charon', 'Fenrir', 'Puck', 'Orus'
]);

function normalizeTextForSpeech(raw) {
  return String(raw || '')
    .replace(/[*_`~#]+/g, ' ')
    .replace(/[·•|｜]/g, '，')
    .replace(/\u3000/g, ' ')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function isMixedZhEnText(text) {
  return /[\u4e00-\u9fff]/.test(text) && /[A-Za-z]/.test(text);
}

function extractChirp3Persona(voiceName) {
  const trimmed = String(voiceName || '').trim();
  if (SHARED_CHIRP3_PERSONAS.has(trimmed)) return trimmed;
  const m = /Chirp3-HD-([A-Za-z]+)$/.exec(trimmed);
  return m && SHARED_CHIRP3_PERSONAS.has(m[1]) ? m[1] : null;
}

function normalizeVoicePersona(raw, fallback = 'Kore') {
  if (typeof raw === 'string') {
    const persona = extractChirp3Persona(raw);
    if (persona) return persona;
  }
  return SHARED_CHIRP3_PERSONAS.has(fallback) ? fallback : 'Kore';
}

function resolveUnifiedVoicePair(rawPersona) {
  const persona = normalizeVoicePersona(rawPersona, 'Kore');
  return {
    persona,
    enVoice: `en-US-Chirp3-HD-${persona}`,
    enUsVoice: `en-US-Chirp3-HD-${persona}`,
    enGbVoice: `en-GB-Chirp3-HD-${persona}`,
    zhVoice: `cmn-CN-Chirp3-HD-${persona}`
  };
}

function computePauseAfterMs(text) {
  const trimmed = text.trim();
  if (/[。！？.!?]\s*$/.test(trimmed)) return 160;
  if (/[，、；,;：:]\s*$/.test(trimmed)) return 80;
  return 28;
}

function isSingleWordInlineEnglish(text) {
  const cleaned = text.replace(/^[.,!?;:()\s"'“”‘’]+|[.,!?;:()\s"'“”‘’]+$/g, '').trim();
  if (!cleaned) return true;
  if (/\s|-/.test(cleaned)) return false;
  const letters = (cleaned.match(/[A-Za-z]/g) || []).length;
  return letters > 0 && cleaned.length <= 12;
}

function segmentMixedBilingualText(rawText, options) {
  const text = normalizeTextForSpeech(rawText);
  if (!text) return [];
  const dominant = detectLanguageCode(text);
  if (!options.bilingualMix || !isMixedZhEnText(text)) {
    return [{ lang: dominant, text, pauseAfterMs: 0 }];
  }

  const rawTokens =
    text.match(
      /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+|[A-Za-z][A-Za-z0-9'’._:+/-]*|\d+(?:[.,:/-]\d+)*|[^\u4e00-\u9fff\u3000-\u303f\uff00-\uffefA-Za-z0-9]+/g
    ) || [text];

  const runs = rawTokens.map((tok) => {
    if (/[\u4e00-\u9fff]/.test(tok)) return { lang: 'zh-CN', text: tok };
    if (/[A-Za-z]/.test(tok)) return { lang: 'en-US', text: tok };
    if (/[\u3001-\u303f\uff01-\uff1f]/.test(tok)) return { lang: 'zh-CN', text: tok };
    return { lang: 'neutral', text: tok };
  });

  const resolved = [];
  for (let i = 0; i < runs.length; i++) {
    const cur = runs[i];
    if (cur.lang !== 'neutral') {
      resolved.push({ lang: cur.lang, text: cur.text });
      continue;
    }
    const prev = resolved[resolved.length - 1];
    let nextLang = null;
    for (let j = i + 1; j < runs.length; j++) {
      if (runs[j].lang !== 'neutral') {
        nextLang = runs[j].lang;
        break;
      }
    }
    if (prev && (/^[\s.,!?;:)\]}"'”’—–-]+$/.test(cur.text) || !nextLang)) {
      prev.text += cur.text;
    } else if (nextLang) {
      resolved.push({ lang: nextLang, text: cur.text });
    } else {
      resolved.push({ lang: dominant, text: cur.text });
    }
  }

  const mergeAdjacent = (items) => {
    const out = [];
    for (const item of items) {
      const last = out[out.length - 1];
      if (last && last.lang === item.lang) {
        const needsSpace =
          last.lang === 'en-US' &&
          /[A-Za-z0-9]$/.test(last.text) &&
          /^[A-Za-z0-9]/.test(item.text);
        last.text += (needsSpace ? ' ' : '') + item.text;
      } else {
        out.push({ lang: item.lang, text: item.text });
      }
    }
    return out;
  };

  let merged = mergeAdjacent(resolved);

  // Low-latency Chirp 3: HD folding: single inline English words inside Chinese (e.g. API, Chrome, DeepSeek)
  // stay in ONE fast cmn-CN-Chirp3-HD call; multi-word English phrases or Chinese inside English split & run in parallel.
  if (options.zhVoiceIsChirp3 && merged.length >= 2) {
    const folded = [];
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i];
      const prev = folded[folded.length - 1];
      const next = merged[i + 1];
      const adjacentToZh = prev?.lang === 'zh-CN' || next?.lang === 'zh-CN';
      if (
        cur.lang === 'en-US' &&
        adjacentToZh &&
        dominant === 'zh-CN' &&
        isSingleWordInlineEnglish(cur.text)
      ) {
        if (prev?.lang === 'zh-CN') {
          prev.text = `${prev.text.trimEnd()} ${cur.text.trim()} `;
        } else if (next?.lang === 'zh-CN') {
          next.text = `${cur.text.trim()} ${next.text.trimStart()}`;
        } else {
          folded.push({ ...cur });
        }
        continue;
      }
      folded.push({ ...cur });
    }
    merged = mergeAdjacent(folded);
  }

  let finalChunks = merged
    .map((c) => ({ lang: c.lang, text: c.text.trim() }))
    .filter((c) => c.text.length > 0 && /[\u4e00-\u9fffA-Za-z0-9]/.test(c.text));

  while (finalChunks.length > 8) {
    let minIdx = 1;
    for (let i = 1; i < finalChunks.length - 1; i++) {
      if (finalChunks[i].text.length < finalChunks[minIdx].text.length) {
        minIdx = i;
      }
    }
    finalChunks[minIdx - 1].text = `${finalChunks[minIdx - 1].text} ${finalChunks[minIdx].text}`;
    finalChunks.splice(minIdx, 1);
    finalChunks = mergeAdjacent(finalChunks);
  }

  return finalChunks.map((c, idx) => ({
    lang: c.lang,
    text: c.text,
    pauseAfterMs: idx === finalChunks.length - 1 ? 0 : computePauseAfterMs(c.text)
  }));
}

function base64ToUint8Array(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function uint8ArrayToBase64(bytes) {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function parseWavPcm(wavBytes) {
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  let sampleRate = 24000;
  let dataOffset = 44;
  let dataLength = Math.max(0, wavBytes.byteLength - 44);

  if (
    wavBytes.byteLength >= 44 &&
    wavBytes[0] === 0x52 &&
    wavBytes[1] === 0x49 &&
    wavBytes[2] === 0x46 &&
    wavBytes[3] === 0x46
  ) {
    let offset = 12;
    while (offset + 8 <= wavBytes.byteLength) {
      const id = String.fromCharCode(wavBytes[offset], wavBytes[offset + 1], wavBytes[offset + 2], wavBytes[offset + 3]);
      const size = view.getUint32(offset + 4, true);
      if (id === 'fmt ' && offset + 24 <= wavBytes.byteLength) {
        sampleRate = view.getUint32(offset + 12, true) || 24000;
      } else if (id === 'data') {
        dataOffset = offset + 8;
        dataLength = Math.min(size, wavBytes.byteLength - dataOffset);
        break;
      }
      offset += 8 + size + (size % 2);
    }
  }

  const sampleCount = Math.floor(dataLength / 2);
  if (IS_LITTLE_ENDIAN && (wavBytes.byteOffset + dataOffset) % 2 === 0) {
    const view16 = new Int16Array(wavBytes.buffer, wavBytes.byteOffset + dataOffset, sampleCount);
    const samples = new Int16Array(sampleCount);
    samples.set(view16);
    return { sampleRate, samples };
  }
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = view.getInt16(dataOffset + i * 2, true);
  }
  return { sampleRate, samples };
}

function trimAndFadePcm(samples, sampleRate) {
  const threshold = 180;
  const len = samples.length;
  let start = 0;
  while (start < len && Math.abs(samples[start]) < threshold) start++;
  let end = len - 1;
  while (end > start && Math.abs(samples[end]) < threshold) end--;

  if (start >= end) {
    return { pcm: samples.slice(0, Math.min(len, Math.floor(sampleRate * 0.05))), rms: 0 };
  }

  const leadPad = Math.floor(sampleRate * 0.01);
  const tailPad = Math.floor(sampleRate * 0.014);
  const sliced = samples.slice(Math.max(0, start - leadPad), Math.min(len, end + 1 + tailPad));

  let sumSq = 0;
  for (let i = 0; i < sliced.length; i++) sumSq += sliced[i] * sliced[i];
  const rms = sliced.length > 0 ? Math.sqrt(sumSq / sliced.length) : 0;

  const fadeSamples = Math.min(Math.floor(sampleRate * 0.006), Math.floor(sliced.length / 4));
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    sliced[i] = Math.round(sliced[i] * gain);
    sliced[sliced.length - 1 - i] = Math.round(sliced[sliced.length - 1 - i] * gain);
  }
  return { pcm: sliced, rms };
}

function stitchLinear16WavSegments(segments) {
  if (segments.length === 0) return new Uint8Array(0);
  if (segments.length === 1) return segments[0].wavBytes;

  const parsed = segments.map((seg) => {
    const { sampleRate, samples } = parseWavPcm(seg.wavBytes);
    const { pcm, rms } = trimAndFadePcm(samples, sampleRate);
    return { sampleRate, pcm, rms, pauseAfterMs: seg.pauseAfterMs };
  });

  const sampleRate = parsed[0].sampleRate || 24000;
  const validRms = parsed.map((p) => p.rms).filter((r) => r > 300).sort((a, b) => a - b);
  const targetRms = validRms.length > 0 ? validRms[Math.floor(validRms.length / 2)] : 0;

  if (targetRms > 0) {
    for (const item of parsed) {
      if (item.rms > 300) {
        const gain = Math.min(1.35, Math.max(0.75, targetRms / item.rms));
        if (Math.abs(gain - 1) > 0.04) {
          for (let i = 0; i < item.pcm.length; i++) {
            const v = Math.round(item.pcm[i] * gain);
            item.pcm[i] = v > 32767 ? 32767 : v < -32768 ? -32768 : v;
          }
        }
      }
    }
  }

  let totalSamples = 0;
  const pauseCounts = parsed.map((p, idx) =>
    idx === parsed.length - 1 ? 0 : Math.floor((sampleRate * p.pauseAfterMs) / 1000)
  );
  for (let i = 0; i < parsed.length; i++) {
    totalSamples += parsed[i].pcm.length + pauseCounts[i];
  }

  const dataByteLength = totalSamples * 2;
  const out = new Uint8Array(44 + dataByteLength);
  const view = new DataView(out.buffer);
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let writeIdx = 44;
  for (let sIdx = 0; sIdx < parsed.length; sIdx++) {
    const pcm = parsed[sIdx].pcm;
    if (IS_LITTLE_ENDIAN) {
      out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), writeIdx);
      writeIdx += pcm.byteLength;
    } else {
      for (let i = 0; i < pcm.length; i++) {
        view.setInt16(writeIdx, pcm[i], true);
        writeIdx += 2;
      }
    }
    writeIdx += pauseCounts[sIdx] * 2;
  }
  return out;
}

function ensureWavUint8Array(rawBytes, mimeType) {
  // Gemini 3.8 TTS returns a complete RIFF/WAVE header; keep untouched to avoid double-wrapping
  if (
    rawBytes.byteLength >= 12 &&
    rawBytes[0] === 0x52 &&
    rawBytes[1] === 0x49 &&
    rawBytes[2] === 0x46 &&
    rawBytes[3] === 0x46
  ) {
    return rawBytes;
  }
  const rateMatch = /rate=(\d+)/i.exec(String(mimeType || ''));
  const sampleRate = rateMatch ? Math.min(48000, Math.max(8000, Number(rateMatch[1]) || 24000)) : 24000;
  const dataLen = rawBytes.byteLength;
  const out = new Uint8Array(44 + dataLen);
  const view = new DataView(out.buffer);
  const writeStr = (offset, s) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataLen, true);
  out.set(rawBytes, 44);
  return out;
}

function resolveEffectiveEnglishAccent(payload, settings) {
  const requestedLang = String(payload?.lang || '').trim();
  if (requestedLang === 'en-GB') return 'en-GB';
  if (requestedLang === 'en-US') return 'en-US';
  const requestedAccent = String(payload?.englishAccent || settings?.tts?.englishAccent || 'en-US').trim();
  return requestedAccent === 'en-GB' ? 'en-GB' : 'en-US';
}

function buildSystemTtsFallback(rawText, settings, reason, payload = {}) {
  const normalizedText = normalizeTextForSpeech(String(rawText || '').trim().slice(0, 1500));
  const speakingRate = Math.min(2.0, Math.max(0.5, Number(settings?.tts?.speakingRate || 1.0)));
  const effectiveEnglishAccent = resolveEffectiveEnglishAccent(payload, settings);
  const dominantRaw = detectLanguageCode(normalizedText);
  const dominantLang = dominantRaw === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent;
  const rawSegments = segmentMixedBilingualText(normalizedText, {
    zhVoiceIsChirp3: false,
    bilingualMix: true
  });
  const segments = (rawSegments.length > 0 ? rawSegments : [{ lang: dominantLang, text: normalizedText, pauseAfterMs: 0 }]).map(
    (seg) => ({
      ...seg,
      lang: seg.lang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent
    })
  );
  return {
    fallbackToSystemTts: true,
    engine: 'system-tts',
    voiceName: '系统自带语音',
    speakingRate,
    lang: dominantLang,
    englishAccent: effectiveEnglishAccent,
    normalizedText,
    segments,
    reason: reason || '未配置云端 TTS，已自动降级为系统自带语音'
  };
}

async function handleGeminiTts(settings, payload) {
  const rawText = String(payload.text || '').trim().slice(0, 1500);
  if (!rawText) throw new Error('朗读内容不能为空');

  const apiKey = String(payload.apiKey || settings.apiKeys.geminiTts || settings.apiKeys.gemini || '').trim();
  if (!apiKey) {
    return buildSystemTtsFallback(rawText, settings, '未配置 Gemini API Key，已自动降级为系统自带语音', payload);
  }

  const normalizedText = normalizeTextForSpeech(rawText);
  const mixedText = isMixedZhEnText(normalizedText);
  const dominantLang = detectLanguageCode(normalizedText);
  const effectiveEnglishAccent = resolveEffectiveEnglishAccent(payload, settings);
  const accentLabel = effectiveEnglishAccent === 'en-GB' ? 'British English (Received Pronunciation)' : 'American English';
  const speakingRate = Math.min(2.0, Math.max(0.5, Number(settings.tts.speakingRate || 1.0)));
  const model = String(payload.geminiTtsModel || settings.tts.geminiTtsModel || 'gemini-3.8-flash-lite-tts')
    .trim()
    .replace(/:medium$/, '');
  const voicePair = resolveUnifiedVoicePair(payload.voicePersona || settings.tts.voicePersona || 'Kore');
  const stylePrompt = String(
    payload.ttsStylePrompt !== undefined ? payload.ttsStylePrompt : (settings.tts.ttsStylePrompt || '')
  )
    .trim()
    .slice(0, 200);

  const cacheKey = `gemini-tts|${model}|${voicePair.persona}|${effectiveEnglishAccent}|${speakingRate}|${stylePrompt}|${normalizedText}`;
  const cachedAudio = ttsCache.get(cacheKey);
  if (cachedAudio) {
    return { ...cachedAudio, cached: true };
  }
  if (inFlightTts.has(cacheKey)) {
    return inFlightTts.get(cacheKey);
  }

  const task = (async () => {
    const baseUrl = assertHttpsUrl(
      payload.endpoint || settings.endpoints.geminiTts || settings.endpoints.gemini || 'https://generativelanguage.googleapis.com/v1beta'
    )
      .toString()
      .replace(/\/$/, '');
    const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;

    const isGemini38 = /^gemini-3\.8-/i.test(model);
    const basePaceCue =
      speakingRate >= 1.15
        ? 'Crisp, brisk, clear studio pronunciation'
        : speakingRate <= 0.9
          ? 'Calm, measured, crystal-clear studio pronunciation'
          : 'Natural, refined, articulate studio voice';
    const accentCue = mixedText
      ? `Fluent bilingual Mandarin Chinese and native ${accentLabel} speaker: pronounce Chinese smoothly in standard Mandarin and English words with authentic ${accentLabel} accent, transitioning seamlessly between languages without awkward pauses.`
      : dominantLang !== 'zh-CN'
        ? `Pronounce clearly in authentic native ${accentLabel}.`
        : '';
    const paceCue = [stylePrompt || basePaceCue, accentCue].filter(Boolean).join('. ');

    const partPayload = isGemini38
      ? {
          text: normalizedText,
          speechMetadata: { style: paceCue }
        }
      : {
          text:
            stylePrompt || accentCue
              ? `Say in a ${stylePrompt || basePaceCue} tone${accentCue ? ` (${accentCue})` : ''}: ${normalizedText}`
              : normalizedText
        };

    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [partPayload] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: voicePair.persona
              }
            }
          }
        }
      })
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      let detail = errText;
      try {
        const parsed = JSON.parse(errText);
        detail = parsed?.error?.message || parsed?.message || errText;
      } catch {
        // keep raw text
      }
      throw new Error(`Gemini-TTS (${model}) 合成失败 (${res.status})：${String(detail).slice(0, 160)}`);
    }

    const data = await res.json();
    const inlineData = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inlineData?.data) {
      throw new Error(`Gemini-TTS (${model}) 未返回音频数据`);
    }

    const wavBytes = ensureWavUint8Array(base64ToUint8Array(inlineData.data), inlineData.mimeType);
    const resultPayload = {
      audioContent: uint8ArrayToBase64(wavBytes),
      mimeType: 'audio/wav',
      engine: 'gemini-tts',
      model,
      voiceName: `${model} · ${voicePair.persona}${dominantLang !== 'zh-CN' || mixedText ? ` (${effectiveEnglishAccent === 'en-GB' ? '英音' : '美音'})` : ''}`,
      bilingualStitched: false,
      segmentCount: 1
    };

    ttsCache.set(cacheKey, resultPayload);
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

async function handleGoogleCloudTts(settings, payload) {
  const rawText = String(payload.text || '').trim().slice(0, 1500);
  if (!rawText) throw new Error('朗读内容不能为空');

  const saJson = (settings.apiKeys.googleTtsServiceAccount || '').trim();
  const apiKey = (settings.apiKeys.googleTts || '').trim();
  const preferSa = settings.tts.authMode === 'service_account' ? Boolean(saJson) : !apiKey && Boolean(saJson);

  if (!preferSa && !apiKey) {
    return buildSystemTtsFallback(rawText, settings, '未配置 Google Cloud TTS 凭据，已自动降级为系统自带语音', payload);
  }

  const normalizedText = normalizeTextForSpeech(rawText);
  const mixedText = isMixedZhEnText(normalizedText);
  const dominantLang = detectLanguageCode(normalizedText);
  const effectiveEnglishAccent = resolveEffectiveEnglishAccent(payload, settings);
  const speakingRate = Math.min(2.0, Math.max(0.5, Number(settings.tts.speakingRate || 1.0)));

  const voicePair = resolveUnifiedVoicePair(
    payload.voicePersona ||
      settings.tts.voicePersona ||
      settings.tts.voiceZh ||
      settings.tts.voiceEn ||
      'Kore'
  );
  const activeEnVoice = effectiveEnglishAccent === 'en-GB' ? voicePair.enGbVoice : voicePair.enUsVoice;
  const segments = segmentMixedBilingualText(normalizedText, {
    // Keep British English words routed to en-GB-Chirp3-HD instead of folding into cmn-CN
    zhVoiceIsChirp3: effectiveEnglishAccent !== 'en-GB',
    bilingualMix: true
  });

  const isMultiSegment = mixedText && segments.length > 1;
  const cacheKey = `gcp-tts|${voicePair.persona}|${effectiveEnglishAccent}|${speakingRate}|${normalizedText}`;

  const cachedAudio = ttsCache.get(cacheKey);
  if (cachedAudio) {
    return { ...cachedAudio, cached: true };
  }
  if (inFlightTts.has(cacheKey)) {
    return inFlightTts.get(cacheKey);
  }

  const task = (async () => {
    let endpoint = 'https://texttospeech.googleapis.com/v1/text:synthesize';
    const headers = { 'Content-Type': 'application/json' };

    if (preferSa) {
      const token = await getGoogleCloudAccessToken(saJson);
      headers.Authorization = `Bearer ${token}`;
    } else {
      endpoint = `${endpoint}?key=${encodeURIComponent(apiKey)}`;
    }

    const synthesizeSegment = async (segText, voiceName, fallbackLang, encoding) => {
      const audioConfig =
        encoding === 'LINEAR16'
          ? { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate }
          : { audioEncoding: 'MP3', speakingRate };
      const res = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          input: { text: segText },
          voice: {
            languageCode: extractLocaleFromVoice(
              voiceName,
              fallbackLang.startsWith('zh') ? 'cmn-CN' : effectiveEnglishAccent
            ),
            name: voiceName
          },
          audioConfig
        })
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Google Cloud TTS 合成失败 (${res.status})：${errText.slice(0, 140)}`);
      }
      const data = await res.json();
      if (!data.audioContent) {
        throw new Error('Google Cloud TTS 未返回音频数据');
      }
      return data.audioContent;
    };

    let resultPayload;
    if (isMultiSegment) {
      const audioParts = await Promise.all(
        segments.map(async (seg) => {
          const segVoice = seg.lang === 'zh-CN' ? voicePair.zhVoice : activeEnVoice;
          const segLang = seg.lang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent;
          const b64 = await synthesizeSegment(seg.text, segVoice, segLang, 'LINEAR16');
          return { wavBytes: base64ToUint8Array(b64), pauseAfterMs: seg.pauseAfterMs };
        })
      );
      const stitched = stitchLinear16WavSegments(audioParts);
      resultPayload = {
        audioContent: uint8ArrayToBase64(stitched),
        mimeType: 'audio/wav',
        engine: 'google-cloud-tts',
        voiceName: `Chirp3-HD-${voicePair.persona}（中文 + ${effectiveEnglishAccent === 'en-GB' ? '英音' : '美音'}同音色）`,
        bilingualStitched: true,
        segmentCount: segments.length
      };
    } else {
      const segLang = segments[0]?.lang || dominantLang;
      const singleVoiceName = segLang === 'zh-CN' ? voicePair.zhVoice : activeEnVoice;
      const resolvedLang = segLang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent;
      const b64 = await synthesizeSegment(normalizedText, singleVoiceName, resolvedLang, 'MP3');
      resultPayload = {
        audioContent: b64,
        mimeType: 'audio/mp3',
        engine: 'google-cloud-tts',
        voiceName: singleVoiceName,
        bilingualStitched: false,
        segmentCount: 1
      };
    }

    ttsCache.set(cacheKey, resultPayload);
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

// ============================================================================
// Microsoft Edge Neural TTS (Zero-API-Key, Sec-MS-GEC v2 + MV3 DNR WebSocket)
// ============================================================================
const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_CHROMIUM_FULL_VERSION = '143.0.3650.75';
const EDGE_CHROMIUM_MAJOR = '143';
const EDGE_SEC_MS_GEC_VERSION = `2-${EDGE_CHROMIUM_FULL_VERSION}`;
const EDGE_TTS_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const EDGE_TTS_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR}.0.0.0`;
const EDGE_DNR_RULE_ID = 9381;

const EDGE_VOICE_CATALOG = {
  'en-US-AvaMultilingualNeural': { id: 'en-US-AvaMultilingualNeural', label: 'Ava · 旗舰双语女声', gender: 'female', locale: 'en-US' },
  'zh-CN-XiaoxiaoNeural': { id: 'zh-CN-XiaoxiaoNeural', label: '晓晓 (Xiaoxiao) · 中文女声', gender: 'female', locale: 'zh-CN' },
  'en-GB-SoniaNeural': { id: 'en-GB-SoniaNeural', label: 'Sonia · 英式女声', gender: 'female', locale: 'en-GB' },
  'en-US-AndrewMultilingualNeural': { id: 'en-US-AndrewMultilingualNeural', label: 'Andrew · 旗舰双语男声', gender: 'male', locale: 'en-US' },
  'zh-CN-YunxiNeural': { id: 'zh-CN-YunxiNeural', label: '云希 (Yunxi) · 中文男声', gender: 'male', locale: 'zh-CN' },
  'en-GB-RyanNeural': { id: 'en-GB-RyanNeural', label: 'Ryan · 英式男声', gender: 'male', locale: 'en-GB' }
};

function normalizeEdgeVoiceId(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s && EDGE_VOICE_CATALOG[s] ? s : 'en-US-AvaMultilingualNeural';
}

function resolveEdgeVoiceForText(edgeVoice, text, explicitAccent, defaultEnglishAccent) {
  const base = EDGE_VOICE_CATALOG[normalizeEdgeVoiceId(edgeVoice)];
  const isFemale = base.gender === 'female';
  const hasZh = /[\u4e00-\u9fff]/.test(text);
  const hasEn = /[A-Za-z]/.test(text);

  if (explicitAccent === 'en-GB') {
    const id = isFemale ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural';
    return { voiceId: id, xmlLang: 'en-GB', label: EDGE_VOICE_CATALOG[id].label };
  }
  if (explicitAccent === 'en-US') {
    const id = isFemale ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural';
    return { voiceId: id, xmlLang: 'en-US', label: EDGE_VOICE_CATALOG[id].label };
  }
  if (hasZh && !hasEn && base.locale === 'en-GB') {
    const id = isFemale ? 'zh-CN-XiaoxiaoNeural' : 'zh-CN-YunxiNeural';
    return { voiceId: id, xmlLang: 'zh-CN', label: EDGE_VOICE_CATALOG[id].label };
  }
  if (hasZh && hasEn && base.locale === 'en-GB') {
    const id = isFemale ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural';
    return { voiceId: id, xmlLang: 'en-US', label: EDGE_VOICE_CATALOG[id].label };
  }
  if (hasEn && !hasZh && base.locale === 'zh-CN') {
    const id =
      defaultEnglishAccent === 'en-GB'
        ? (isFemale ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural')
        : (isFemale ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural');
    return { voiceId: id, xmlLang: defaultEnglishAccent === 'en-GB' ? 'en-GB' : 'en-US', label: EDGE_VOICE_CATALOG[id].label };
  }
  if (hasEn && !hasZh && defaultEnglishAccent === 'en-GB' && base.locale === 'en-US') {
    const id = isFemale ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural';
    return { voiceId: id, xmlLang: 'en-GB', label: EDGE_VOICE_CATALOG[id].label };
  }
  return { voiceId: base.id, xmlLang: base.locale, label: base.label };
}

const EDGE_SHA256_INIT = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
const EDGE_SHA256_STATE = [0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2];
const EDGE_SHA256_SCHED = [0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0, 0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564];
const EDGE_SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
const EDGE_SHA256_ADJ = 0xc9dc06a7;
const EDGE_SHA256_BLOCK_K = [...EDGE_SHA256_K.slice(0, 14), EDGE_SHA256_ADJ, ...EDGE_SHA256_K.slice(15)];
const EDGE_CS64_COEFF = [
  [0xe82e91b1, 0xb32700d0], [0x44de24c6, 0x88dff51d], [0x3beb65bc, 0x29514038], [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5], [0x314ef5d5, 0x26e55f3c], [0xe92491b1, 0x607801c6], [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da], [0xda79fa60, 0x207cc464], [0xbed20560, 0x3c3c74f3], [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1], [0xcb49e3c6, 0xc5626167]
];

function edgeRotr32(v, n) { return ((v >>> n) | (v << (32 - n))) >>> 0; }
function edgeRol16(v) { return ((v << 16) | (v >>> 16)) >>> 0; }
function edgeSigma0(v) { return (edgeRotr32(v, 7) ^ edgeRotr32(v, 18) ^ (v >>> 3)) >>> 0; }
function edgeSigma1(v) { return (edgeRotr32(v, 17) ^ edgeRotr32(v, 19) ^ (v >>> 10)) >>> 0; }

function edgeExpandSchedule(words, firstWord) {
  for (let i = firstWord; i < 64; i++) {
    words[i] = (edgeSigma1(words[i - 2]) + words[i - 7] + edgeSigma0(words[i - 15]) + words[i - 16]) >>> 0;
  }
}

function edgeSha256Rounds(state, words, firstRound) {
  let [a, b, c, d, e, f, g, h] = state;
  const k = firstRound === 14 ? EDGE_SHA256_BLOCK_K : EDGE_SHA256_K;
  for (let i = firstRound; i < 64; i++) {
    const S1 = (edgeRotr32(e, 6) ^ edgeRotr32(e, 11) ^ edgeRotr32(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = (h + S1 + ch + k[i] + words[i]) >>> 0;
    const S0 = (edgeRotr32(a, 2) ^ edgeRotr32(a, 13) ^ edgeRotr32(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = (S0 + maj) >>> 0;
    h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function edgeSha256DigestV2(data) {
  const totalLen = 57 + data.length;
  const rem = data.subarray(7);
  const zeroPad = (55 - (totalLen % 64) + 64) % 64;
  const padded = new Uint8Array(rem.length + 1 + zeroPad + 8);
  padded.set(rem, 0);
  padded[rem.length] = 0x80;
  const dv = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  dv.setBigUint64(padded.length - 8, BigInt(totalLen) * 8n, false);

  const words0 = new Array(64).fill(0);
  words0[14] = ((data[0] << 16) | (data[1] << 8) | data[2]) >>> 0;
  words0[15] = ((data[3] << 24) | (data[4] << 16) | (data[5] << 8) | data[6]) >>> 0;
  for (let i = 16; i < 30; i++) {
    let val = EDGE_SHA256_SCHED[i - 16];
    if (i - 2 >= 14) {
      const s1 = edgeSigma1(words0[i - 2]);
      val = (val + (i === 16 ? (s1 ^ 0x000b92c0) >>> 0 : s1)) >>> 0;
    }
    if (i - 7 >= 14) val = (val + words0[i - 7]) >>> 0;
    if (i - 15 >= 14) {
      const s0 = edgeSigma0(words0[i - 15]);
      val = (val + (i === 29 ? (s0 ^ 0x059c0b80) >>> 0 : s0)) >>> 0;
    }
    words0[i] = val >>> 0;
  }
  words0[30] = (edgeSigma1(words0[28]) + words0[23] + edgeSigma0(words0[15]) + words0[14] + EDGE_SHA256_ADJ - EDGE_SHA256_K[14]) >>> 0;
  edgeExpandSchedule(words0, 31);
  const w0 = edgeSha256Rounds(EDGE_SHA256_STATE, words0, 14);
  let state = EDGE_SHA256_INIT.map((x, idx) => (x + w0[idx]) >>> 0);

  for (let off = 0; off < padded.length; off += 64) {
    const words = new Array(64).fill(0);
    for (let i = 0; i < 16; i++) words[i] = dv.getUint32(off + i * 4, false);
    edgeExpandSchedule(words, 16);
    const wrk = edgeSha256Rounds(state, words, 0);
    state = state.map((x, idx) => (x + wrk[idx]) >>> 0);
  }
  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, state[i], false);
  return out;
}

function edgeCs64Digest(data, digest) {
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const keyA = (dv.getUint32(0, true) | 1) >>> 0;
  const keyB = (dv.getUint32(4, true) | 1) >>> 0;
  const factorA = Math.imul(keyA, 0x82893933) >>> 0;
  const factorB = Math.imul(keyB, 0x82893933) >>> 0;
  const terms = [];
  const offsets = [];
  for (let i = 0; i < EDGE_CS64_COEFF.length; i++) {
    terms.push(Math.imul(EDGE_CS64_COEFF[i][0], i % 2 === 0 ? factorA : factorB) >>> 0);
    offsets.push(EDGE_CS64_COEFF[i][1] >>> 0);
  }
  const prefixed = new Uint8Array(1 + data.length);
  prefixed[0] = 0;
  prefixed.set(data, 1);
  const padBytes = (4 - (prefixed.length % 4)) % 4;
  const rawCount = (prefixed.length + padBytes) / 4;
  const wordCount = rawCount % 2 === 1 ? rawCount + 1 : rawCount;
  const wordBuf = new Uint8Array(wordCount * 4);
  wordBuf.set(prefixed, 0);
  const wDv = new DataView(wordBuf.buffer);
  for (let i = 0; i < wordCount; i++) {
    const word = wDv.getUint32(i * 4, true);
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
    let off = Math.imul(edgeRol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (i === 0) {
      term = (term + Math.imul(0xf2f90b1a, factorA)) >>> 0;
      off = (off + 0x0b1a0000) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(off >>> 0);
  }
  let swapAcc = 0, swapLast = 0, state = 0, acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i], y = terms[i + 1];
    let t = edgeRol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(edgeRol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;
    t = edgeRol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(edgeRol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;
    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(edgeRol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(edgeRol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(edgeRol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(edgeRol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;
    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(edgeRol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(edgeRol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(edgeRol16(Math.imul(edgeRol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function edgeBytesToHex(bytes, upper) {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const h = bytes[i].toString(16).padStart(2, '0');
    out += upper ? h.toUpperCase() : h;
  }
  return out;
}

let edgeClockSkewSec = 0;
let edgeCachedGecBucket = -1;
let edgeCachedGecToken = '';

function generateEdgeSecMsGecV2() {
  let ticks = Math.floor(Date.now() / 1000 + edgeClockSkewSec) + 11644473600;
  ticks -= ticks % 300;
  if (ticks === edgeCachedGecBucket && edgeCachedGecToken) {
    return edgeCachedGecToken;
  }
  const ticks100ns = BigInt(ticks) * 10000000n;
  const data = new TextEncoder().encode(`${ticks100ns.toString()}${EDGE_TRUSTED_CLIENT_TOKEN}`);
  const digest = edgeSha256DigestV2(data);
  const [w0, w1] = edgeCs64Digest(data, digest);
  const csBuf = new Uint8Array(8);
  const csDv = new DataView(csBuf.buffer);
  csDv.setUint32(0, w0, true);
  csDv.setUint32(4, w1, true);
  const token = `${edgeBytesToHex(csBuf, true)}-${edgeBytesToHex(digest, true)}`;
  edgeCachedGecBucket = ticks;
  edgeCachedGecToken = token;
  return token;
}

function randomHex16(upper) {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return edgeBytesToHex(bytes, upper);
}

let edgeDnrRuleReady = false;
let edgeDnrRulePromise = null;
async function ensureEdgeTtsDnrRule() {
  if (edgeDnrRuleReady) return true;
  if (edgeDnrRulePromise) return edgeDnrRulePromise;
  const dnr = chrome.declarativeNetRequest;
  if (!dnr?.updateSessionRules && !dnr?.updateDynamicRules) return false;
  edgeDnrRulePromise = (async () => {
    // Chrome MV3 strictly forbids { header: 'Cookie', operation: 'set' } in DNR rules.
    // Microsoft Edge ReadAloud only requires Edge User-Agent (and optionally Origin).
    const headerVariants = [
      [
        { header: 'Origin', operation: 'set', value: EDGE_TTS_ORIGIN },
        { header: 'User-Agent', operation: 'set', value: EDGE_TTS_UA }
      ],
      [{ header: 'User-Agent', operation: 'set', value: EDGE_TTS_UA }]
    ];
    const updaters = [];
    if (typeof dnr.updateSessionRules === 'function') {
      updaters.push((spec) => dnr.updateSessionRules(spec));
    }
    if (typeof dnr.updateDynamicRules === 'function') {
      updaters.push((spec) => dnr.updateDynamicRules(spec));
    }
    try {
      for (const applyRule of updaters) {
        for (const requestHeaders of headerVariants) {
          try {
            await applyRule({
              removeRuleIds: [EDGE_DNR_RULE_ID],
              addRules: [
                {
                  id: EDGE_DNR_RULE_ID,
                  priority: 1,
                  action: {
                    type: 'modifyHeaders',
                    requestHeaders
                  },
                  condition: {
                    urlFilter: '||speech.platform.bing.com/',
                    resourceTypes: ['websocket', 'xmlhttprequest', 'other']
                  }
                }
              ]
            });
            edgeDnrRuleReady = true;
            return true;
          } catch {
            // Try narrower header set or alternate rule store
          }
        }
      }
      return false;
    } finally {
      edgeDnrRulePromise = null;
    }
  })();
  return edgeDnrRulePromise;
}

async function calibrateEdgeClockSkew() {
  try {
    const res = await fetchWithTimeout('https://speech.platform.bing.com/', { method: 'HEAD' }, 3500);
    const dateHdr = res.headers.get('date');
    if (dateHdr) {
      const serverMs = Date.parse(dateHdr);
      if (!Number.isNaN(serverMs)) {
        const skew = serverMs / 1000 - Date.now() / 1000;
        if (Math.abs(skew) > 30) {
          edgeClockSkewSec = skew;
          edgeCachedGecBucket = -1;
          edgeCachedGecToken = '';
          return true;
        }
      }
    }
  } catch {
    // ignore
  }
  return false;
}

function escapeEdgeSsml(text) {
  return String(text || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function synthesizeEdgeTtsWs(ssml, timeoutMs = 9000) {
  return new Promise((resolve, reject) => {
    const connId = randomHex16(false);
    const token = generateEdgeSecMsGecV2();
    const url =
      `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
      `?TrustedClientToken=${EDGE_TRUSTED_CLIENT_TOKEN}&ConnectionId=${connId}` +
      `&Sec-MS-GEC=${token}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`;

    let settled = false;
    const chunks = [];
    let totalBytes = 0;
    let ws;
    const decoder = new TextDecoder('utf-8');

    const cleanup = () => {
      clearTimeout(timer);
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        } catch {
          // ignore
        }
      }
    };

    const doneOk = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (totalBytes === 0) {
        reject(new Error('微软神经语音未返回音频流'));
        return;
      }
      const merged = new Uint8Array(totalBytes);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.length;
      }
      resolve(uint8ArrayToBase64(merged));
    };

    const doneErr = (msg) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const timer = setTimeout(() => doneErr('微软神经语音连接超时'), timeoutMs);

    try {
      ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
    } catch (err) {
      doneErr(err?.message || '无法建立微软神经语音连接');
      return;
    }

    ws.onopen = () => {
      const ts = new Date().toISOString();
      const cfgMsg =
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                outputFormat: 'audio-24khz-48kbitrate-mono-mp3'
              }
            }
          }
        });
      ws.send(cfgMsg);
      const reqId = randomHex16(false);
      const ssmlMsg = `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`;
      ws.send(ssmlMsg);
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        if (event.data.includes('Path:turn.end')) {
          doneOk();
        }
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        const view = new Uint8Array(event.data);
        if (view.length >= 2) {
          const headerLen = (view[0] << 8) | view[1];
          if (2 + headerLen <= view.length) {
            const hdr = decoder.decode(view.subarray(2, 2 + headerLen));
            if (hdr.includes('Path:audio')) {
              const audioSlice = view.subarray(2 + headerLen);
              if (audioSlice.length > 0) {
                chunks.push(audioSlice);
                totalBytes += audioSlice.length;
              }
            }
          }
        }
      }
    };

    ws.onerror = () => doneErr('微软神经语音网络错误');
    ws.onclose = () => {
      if (!settled) {
        if (totalBytes > 0) doneOk();
        else doneErr('微软神经语音连接已关闭');
      }
    };
  });
}

function splitTextForBingTts(text, maxChars = 175) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let remaining = clean;
  while (remaining.length > maxChars) {
    const windowStr = remaining.slice(0, maxChars);
    let cut = -1;
    // Prefer sentence endings, then clause punctuation, then whitespace
    const sentenceMatches = [...windowStr.matchAll(/[。！？!?\n]+|[.;；]\s+/g)];
    if (sentenceMatches.length > 0) {
      const last = sentenceMatches[sentenceMatches.length - 1];
      if (last.index + last[0].length >= Math.floor(maxChars * 0.35)) {
        cut = last.index + last[0].length;
      }
    }
    if (cut < 0) {
      const clauseMatches = [...windowStr.matchAll(/[，、,:：]\s*/g)];
      if (clauseMatches.length > 0) {
        const last = clauseMatches[clauseMatches.length - 1];
        if (last.index + last[0].length >= Math.floor(maxChars * 0.4)) {
          cut = last.index + last[0].length;
        }
      }
    }
    if (cut < 0) {
      const lastSpace = windowStr.lastIndexOf(' ');
      if (lastSpace >= Math.floor(maxChars * 0.45)) {
        cut = lastSpace + 1;
      }
    }
    if (cut < 0) {
      cut = maxChars;
    }
    const piece = remaining.slice(0, cut).trim();
    if (piece) chunks.push(piece);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function isLikelyMp3Bytes(bytes) {
  if (!bytes || bytes.length < 64) return false;
  // MPEG frame sync (0xFF 0xE0..0xFF) or ID3 tag header ("ID3")
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return true;
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true;
  return false;
}

async function synthesizeBingHttpsChunk(chunkText, resolved, rateStr) {
  const ssml = `<speak version="1.0" xml:lang="${resolved.xmlLang}"><voice xml:lang="${resolved.xmlLang}" name="${resolved.voiceId}"><prosody rate="${rateStr}">${escapeEdgeSsml(chunkText)}</prosody></voice></speak>`;

  const requestOnce = async (forceRefresh) => {
    const session = await getBingWebSession(forceRefresh);
    session.count += 1;
    const url = `${session.baseOrigin}/tfettts?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(`${session.iid}.${session.count}`)}`;
    const body = new URLSearchParams({
      ssml,
      token: session.token,
      key: session.key
    });
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: body.toString()
      },
      9000
    );
    if (!res.ok) {
      const err = new Error(`Bing TTS HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    const buf = new Uint8Array(await res.arrayBuffer());
    if (!contentType.includes('audio') && !isLikelyMp3Bytes(buf)) {
      const err = new Error('Bing TTS 返回非音频响应');
      err.status = 401;
      throw err;
    }
    if (buf.length < 64) {
      const err = new Error('Bing TTS 返回空音频');
      err.status = 502;
      throw err;
    }
    return buf;
  };

  try {
    return await requestOnce(false);
  } catch (err) {
    if (err?.status === 401 || err?.status === 403 || err?.status === 429 || err?.status === 502) {
      return await requestOnce(true);
    }
    throw err;
  }
}

async function synthesizeBingHttpsNeuralTts(text, resolved, rateStr) {
  const chunks = splitTextForBingTts(text, 175);
  if (chunks.length === 0) {
    throw new Error('朗读文本不能为空');
  }
  // Ensure session is initialized once before parallel chunk synthesis
  await getBingWebSession(false);

  const audioParts = new Array(chunks.length);
  const concurrency = Math.min(2, chunks.length);
  let cursor = 0;

  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < chunks.length) {
      const idx = cursor++;
      audioParts[idx] = await synthesizeBingHttpsChunk(chunks[idx], resolved, rateStr);
    }
  });
  await Promise.all(workers);

  let totalBytes = 0;
  for (const part of audioParts) {
    totalBytes += part.length;
  }
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const part of audioParts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return uint8ArrayToBase64(merged);
}

async function handleEdgeTts(settings, payload = {}) {
  const rawText = (payload.text || '').trim();
  if (!rawText) throw new Error('朗读文本不能为空。');
  const text = rawText.slice(0, 1200);
  const normalizedText = normalizeTextForSpeech(text);
  const speakingRate = Math.min(1.5, Math.max(0.7, Number(settings.tts.speakingRate) || 1.0));
  const defaultEnglishAccent = settings.tts.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const requestedAccent =
    payload.lang === 'en-GB' ? 'en-GB' : payload.lang === 'en-US' ? 'en-US' : '';
  const effectiveEnglishAccent = requestedAccent || defaultEnglishAccent;
  const edgeVoice = normalizeEdgeVoiceId(payload.edgeVoice || settings.tts.edgeVoice);

  const cacheKey = `edge-tts|${edgeVoice}|${requestedAccent}|${defaultEnglishAccent}|${speakingRate}|${normalizedText}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const existing = inFlightTts.get(cacheKey);
  if (existing) {
    const res = await existing;
    return { ...res, cached: true };
  }

  const task = (async () => {
    const resolved = resolveEdgeVoiceForText(edgeVoice, normalizedText, requestedAccent, defaultEnglishAccent);
    const pct = Math.round((speakingRate - 1.0) * 100);
    const rateStr = pct >= 0 ? `+${pct}%` : `${pct}%`;

    let audioBase64 = '';
    let primaryErr = null;

    // Channel 1 (Primary): Native HTTPS Microsoft Bing Neural TTS (works in all Chrome/Edge/Arc/Brave without WebSocket/DNR restrictions)
    try {
      audioBase64 = await synthesizeBingHttpsNeuralTts(normalizedText, resolved, rateStr);
    } catch (err) {
      primaryErr = err;
    }

    // Channel 2 (Backup): Edge ReadAloud WebSocket with fixed DNR header rules
    if (!audioBase64) {
      const dnrOk = await ensureEdgeTtsDnrRule();
      if (!dnrOk) {
        throw primaryErr || new Error('扩展网络头规则不可用');
      }
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${resolved.xmlLang}'><voice name='${resolved.voiceId}'><prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${escapeEdgeSsml(normalizedText)}</prosody></voice></speak>`;
      try {
        audioBase64 = await synthesizeEdgeTtsWs(ssml, 9000);
      } catch (firstErr) {
        const recalibrated = await calibrateEdgeClockSkew();
        if (!recalibrated) {
          throw firstErr || primaryErr;
        }
        audioBase64 = await synthesizeEdgeTtsWs(ssml, 9000);
      }
    }

    const resultPayload = {
      audioContent: audioBase64,
      mimeType: 'audio/mpeg',
      engine: 'edge-tts',
      voiceName: `微软神经语音 · ${resolved.label}`,
      model: resolved.voiceId
    };
    ttsCache.set(cacheKey, resultPayload);
    return { ...resultPayload, cached: false };
  })();

  inFlightTts.set(cacheKey, task);
  try {
    return await task;
  } catch (err) {
    console.warn('[Lumina EdgeTTS] 合成失败，降级为系统语音:', err);
    const shortReason = String(err?.message || '').replace(/\s+/g, ' ').trim().slice(0, 48);
    const fallbackSegments = segmentMixedBilingualText(normalizedText, {
      zhVoiceIsChirp3: false,
      bilingualMix: true
    }).map((seg) => ({
      ...seg,
      lang: seg.lang === 'zh-CN' ? 'zh-CN' : effectiveEnglishAccent
    }));
    return {
      fallbackToSystemTts: true,
      engine: 'system-tts',
      voiceName: '系统自带语音',
      speakingRate,
      englishAccent: effectiveEnglishAccent,
      segments: fallbackSegments,
      reason: shortReason
        ? `微软神经语音暂时不可用（${shortReason}），已自动降级为系统自带语音`
        : '微软神经语音暂时不可用，已自动降级为系统自带语音'
    };
  } finally {
    inFlightTts.delete(cacheKey);
  }
}

async function handleTts(payload = {}) {
  const settings = await getSettings();
  const engine = payload.ttsEngine || settings.tts.engine || 'edge-tts';
  if (engine === 'edge-tts') {
    return handleEdgeTts(settings, payload);
  }
  if (engine === 'gemini-tts') {
    return handleGeminiTts(settings, payload);
  }
  return handleGoogleCloudTts(settings, payload);
}

async function reinjectContentScriptsInOpenTabs() {
  if (!chrome.scripting?.executeScript) return;
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (!tab?.id || tab.discarded) continue;
      chrome.scripting
        .executeScript({
          target: { tabId: tab.id },
          files: ['content.js']
        })
        .catch(() => {});
    }
  } catch {
    // Ignore restricted tabs
  }
}

async function handleUpdatePref(patch = {}) {
  const current = await getSettings();
  const next = { ...current, tts: { ...current.tts } };
  if (patch.targetLang === 'zh-CN' || patch.targetLang === 'en-US') {
    next.targetLang = patch.targetLang;
  }
  if (
    patch.provider &&
    ['deepseek', 'gemini', 'qwen', 'youdao', 'bing', 'google'].includes(patch.provider)
  ) {
    next.provider = patch.provider;
  }
  if (patch.englishAccent === 'en-US' || patch.englishAccent === 'en-GB') {
    next.tts.englishAccent = patch.englishAccent;
  }
  if (typeof patch.popoverFontSize === 'number' && Number.isFinite(patch.popoverFontSize)) {
    next.popoverFontSize = Math.min(20, Math.max(12, Math.round(patch.popoverFontSize)));
  }
  await chrome.storage.local.set({ luminaSettings: next });
  return next;
}

// ─────────────────────────────────────────────────────────────────────────────
// Vocabulary Book Storage & SRS Helpers (chrome.storage.local)
// ─────────────────────────────────────────────────────────────────────────────
const VOCAB_STORAGE_KEY = 'luminaVocab';
const VOCAB_SETTINGS_KEY = 'luminaVocabSettings';
const DAY_MS = 24 * 60 * 60 * 1000;

function normalizeVocabKey(text) {
  return String(text || '')
    .trim()
    .replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

function isVocabEligibleText(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '');
  if (!cleaned || cleaned.length > 64) return false;
  if (/[\r\n]/.test(cleaned)) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 5;
}

function sanitizeHttpUrl(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString().slice(0, 500);
    }
  } catch {
    // ignore invalid URLs
  }
  return '';
}

const VOCAB_LOOKUP_HISTORY_KEY = 'luminaLookupHistory';
const LOOKUP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

function deriveSourceDomain(sourceUrl, sourceTitle) {
  if (sourceUrl) {
    try {
      const parsed = new URL(sourceUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.hostname.replace(/^www\./i, '').slice(0, 80);
      }
    } catch {
      // ignore invalid URL
    }
  }
  const cleanTitle = String(sourceTitle || '').trim();
  return cleanTitle ? cleanTitle.slice(0, 60) : '';
}

function sanitizeVocabTags(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const clean = String(item || '')
      .trim()
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 6) break;
  }
  return out;
}

const VOCAB_CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;

function cleanEnglishVocabTerm(raw) {
  return String(raw || '')
    .trim()
    .replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 64);
}

function isEnglishVocabTerm(raw) {
  const cleaned = cleanEnglishVocabTerm(raw);
  if (!cleaned || cleaned.length < 2 || cleaned.length > 64) return false;
  if (/[\r\n]/.test(cleaned) || VOCAB_CJK_RE.test(cleaned)) return false;
  if (!/[a-zA-Z]/.test(cleaned)) return false;
  if (/:\/\/|@/.test(cleaned)) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 6;
}

function sanitizeVocabEntry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  let word = cleanEnglishVocabTerm(raw.word || '');
  let translation = String(raw.translation || '').trim().slice(0, 320);
  let contextSentence = raw.contextSentence ? String(raw.contextSentence).trim().slice(0, 320) : '';
  let contextSentenceZh = raw.contextSentenceZh ? String(raw.contextSentenceZh).trim().slice(0, 320) : '';

  // Strictly English Vocabulary Book: auto-swap legacy Chinese-headed entries (e.g. 默契 / tacit agreement)
  if (!isEnglishVocabTerm(word)) {
    if (VOCAB_CJK_RE.test(word) && isEnglishVocabTerm(translation)) {
      const origZh = word;
      word = cleanEnglishVocabTerm(translation);
      translation = origZh;
      if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
        // Clear mismatched Chinese-only context so enrichment fetches a paired EN + ZH bilingual sentence
        contextSentence = '';
      }
    } else {
      return null;
    }
  }

  if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
    if (!contextSentenceZh) contextSentenceZh = contextSentence;
    contextSentence = '';
  }

  const id = normalizeVocabKey(word);
  if (!id || !word) return null;
  const now = Date.now();
  const status = raw.status === 'mastered' || raw.status === 'learning' ? raw.status : 'new';
  const sourceTitle = raw.sourceTitle ? String(raw.sourceTitle).trim().slice(0, 120) : '';
  const sourceUrl = sanitizeHttpUrl(raw.sourceUrl);
  const sourceDomain =
    typeof raw.sourceDomain === 'string' && raw.sourceDomain.trim()
      ? raw.sourceDomain.trim().slice(0, 80)
      : deriveSourceDomain(sourceUrl, sourceTitle);
  return {
    id,
    word,
    translation,
    phoneticUs: raw.phoneticUs ? String(raw.phoneticUs).trim().slice(0, 80) : '',
    phoneticUk: raw.phoneticUk ? String(raw.phoneticUk).trim().slice(0, 80) : '',
    etymologySummary: raw.etymologySummary ? String(raw.etymologySummary).trim().slice(0, 220) : '',
    etymologyMnemonic: raw.etymologyMnemonic ? String(raw.etymologyMnemonic).trim().slice(0, 220) : '',
    contextSentence,
    contextSentenceZh,
    sourceTitle,
    sourceUrl,
    sourceDomain,
    tags: sanitizeVocabTags(raw.tags),
    status,
    lookupCount: Math.max(1, Math.min(999, Math.round(Number(raw.lookupCount) || 1))),
    intervalDays: Math.max(0, Math.min(365, Math.round(Number(raw.intervalDays) || 0))),
    repetitions: Math.max(0, Math.min(999, Math.round(Number(raw.repetitions) || 0))),
    nextReviewAt: Number.isFinite(Number(raw.nextReviewAt)) ? Number(raw.nextReviewAt) : now,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : now,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : now
  };
}

function applyVocabSrsGrade(entry, grade) {
  const now = Date.now();
  if (grade === 'again') {
    return {
      ...entry,
      status: 'learning',
      repetitions: 0,
      intervalDays: 0,
      nextReviewAt: now + 10 * 60 * 1000,
      updatedAt: now
    };
  }
  if (grade === 'hard') {
    return {
      ...entry,
      status: 'learning',
      repetitions: Math.max(1, entry.repetitions || 0),
      intervalDays: 1,
      nextReviewAt: now + 1 * DAY_MS,
      updatedAt: now
    };
  }
  if (grade === 'good') {
    const nextReps = (entry.repetitions || 0) + 1;
    const nextInterval = nextReps <= 1 ? 4 : nextReps === 2 ? 7 : Math.min(60, Math.round(Math.max(7, entry.intervalDays || 7) * 2));
    return {
      ...entry,
      status: nextReps >= 3 ? 'mastered' : 'learning',
      repetitions: nextReps,
      intervalDays: nextInterval,
      nextReviewAt: now + nextInterval * DAY_MS,
      updatedAt: now
    };
  }
  return {
    ...entry,
    status: 'mastered',
    repetitions: Math.max((entry.repetitions || 0) + 1, 3),
    intervalDays: Math.max(entry.intervalDays || 0, 15),
    nextReviewAt: now + 15 * DAY_MS,
    updatedAt: now
  };
}

async function getVocabState() {
  const res = await chrome.storage.local.get([VOCAB_STORAGE_KEY, VOCAB_SETTINGS_KEY]);
  const rawList = Array.isArray(res?.[VOCAB_STORAGE_KEY]) ? res[VOCAB_STORAGE_KEY] : [];
  const entries = rawList.map(sanitizeVocabEntry).filter(Boolean);
  const rawSettings = res?.[VOCAB_SETTINGS_KEY] && typeof res[VOCAB_SETTINGS_KEY] === 'object' ? res[VOCAB_SETTINGS_KEY] : {};
  const settings = {
    highlightEnabled: rawSettings.highlightEnabled !== false,
    disabledHosts: Array.isArray(rawSettings.disabledHosts)
      ? Array.from(new Set(rawSettings.disabledHosts.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean))).slice(0, 200)
      : []
  };
  return { entries, settings };
}

async function saveVocabEntries(entries) {
  const sorted = entries.slice(0, 2000).sort((a, b) => b.updatedAt - a.updatedAt);
  await chrome.storage.local.set({ [VOCAB_STORAGE_KEY]: sorted });
  return sorted;
}

function isVocabEntryMissingFields(entry) {
  if (!entry) return false;
  const cleanWord = normalizeVocabKey(entry.word);
  const cleanTrans = String(entry.translation || '').trim().toLowerCase();
  const missingTrans = !cleanTrans || cleanTrans === cleanWord;
  const lookupWord = normalizeLookupEnglishWord(entry.word);
  const missingPhonetic = Boolean(lookupWord) && !entry.phoneticUs;
  const missingEtym = Boolean(lookupWord) && lookupWord.length >= 3 && !entry.etymologySummary && !entry.etymologyMnemonic;
  const missingContextEn = !entry.contextSentence || VOCAB_CJK_RE.test(entry.contextSentence);
  const missingContextZh = !entry.contextSentenceZh;
  return missingTrans || missingPhonetic || missingEtym || missingContextEn || missingContextZh;
}

async function translateFreeVocabHelper(text, targetLang) {
  const clean = String(text || '').trim();
  if (!clean) return '';
  try {
    return String((await translateWithBing(clean, targetLang)) || '').trim();
  } catch {
    try {
      return String((await translateWithGoogleFree(clean, targetLang)) || '').trim();
    } catch {
      return '';
    }
  }
}

async function computeVocabEnrichment(entry, settings) {
  const lookupWord = normalizeLookupEnglishWord(entry.word);
  const cleanWord = normalizeVocabKey(entry.word);
  const cleanTrans = String(entry.translation || '').trim();
  const needsTrans = !cleanTrans || cleanTrans.toLowerCase() === cleanWord;
  const hasEnContext = Boolean(entry.contextSentence) && !VOCAB_CJK_RE.test(entry.contextSentence);
  const needsDict =
    isEnglishVocabTerm(entry.word) &&
    (!entry.phoneticUs || !entry.phoneticUk || needsTrans || !hasEnContext || !entry.contextSentenceZh);
  const needsEtym = Boolean(lookupWord) && lookupWord.length >= 3 && (!entry.etymologySummary || !entry.etymologyMnemonic);

  const [dictMeta, etymology] = await Promise.all([
    needsDict
      ? fetchDualPhonetics(entry.word)
      : Promise.resolve({
          phoneticUs: '',
          phoneticUk: '',
          quickTranslation: '',
          exampleSentence: '',
          exampleSentenceZh: ''
        }),
    needsEtym
      ? fetchWordEtymology(settings, settings.provider, lookupWord)
      : Promise.resolve(null)
  ]);

  let translation = !needsTrans ? cleanTrans : '';
  if (!translation && dictMeta.quickTranslation) {
    translation = dictMeta.quickTranslation;
  }
  if (!translation && isEnglishVocabTerm(entry.word)) {
    translation = await translateFreeVocabHelper(entry.word, 'zh-CN');
  }

  let contextSentence = hasEnContext ? entry.contextSentence : '';
  let contextSentenceZh = entry.contextSentenceZh || '';
  if (!contextSentence && dictMeta.exampleSentence) {
    contextSentence = dictMeta.exampleSentence;
    if (dictMeta.exampleSentenceZh) {
      contextSentenceZh = dictMeta.exampleSentenceZh;
    }
  }
  if (contextSentence && !contextSentenceZh) {
    contextSentenceZh = await translateFreeVocabHelper(contextSentence, 'zh-CN');
  } else if (!contextSentence && contextSentenceZh) {
    contextSentence = await translateFreeVocabHelper(contextSentenceZh, 'en-US');
  }

  let etymologySummary = entry.etymologySummary || '';
  let etymologyMnemonic = entry.etymologyMnemonic || '';
  if (etymology) {
    if (!etymologySummary && Array.isArray(etymology.parts) && etymology.parts.length > 0) {
      etymologySummary = etymology.parts
        .map((p) => (p.gloss ? `${p.text}(${p.gloss})` : p.text))
        .join(' + ')
        .slice(0, 220);
    }
    if (!etymologyMnemonic && etymology.mnemonic) {
      etymologyMnemonic = String(etymology.mnemonic).trim().slice(0, 220);
    }
  }

  return {
    translation: translation || entry.translation || '',
    phoneticUs: entry.phoneticUs || dictMeta.phoneticUs || '',
    phoneticUk: entry.phoneticUk || dictMeta.phoneticUk || '',
    etymologySummary,
    etymologyMnemonic,
    contextSentence,
    contextSentenceZh
  };
}

async function enrichVocabEntryById(id) {
  const key = normalizeVocabKey(id);
  if (!key) return null;
  const { entries } = await getVocabState();
  const target = entries.find((e) => e.id === key);
  if (!target || !isVocabEntryMissingFields(target)) return target || null;
  const settings = await getSettings();
  const patch = await computeVocabEnrichment(target, settings);
  const latest = await getVocabState();
  const idx = latest.entries.findIndex((e) => e.id === key);
  if (idx < 0) return null;
  const merged = sanitizeVocabEntry({
    ...latest.entries[idx],
    translation: latest.entries[idx].translation || patch.translation,
    phoneticUs: latest.entries[idx].phoneticUs || patch.phoneticUs,
    phoneticUk: latest.entries[idx].phoneticUk || patch.phoneticUk,
    etymologySummary: latest.entries[idx].etymologySummary || patch.etymologySummary,
    etymologyMnemonic: latest.entries[idx].etymologyMnemonic || patch.etymologyMnemonic,
    contextSentence: latest.entries[idx].contextSentence || patch.contextSentence,
    contextSentenceZh: latest.entries[idx].contextSentenceZh || patch.contextSentenceZh,
    updatedAt: Date.now()
  });
  if (!merged) return null;
  const next = latest.entries.slice();
  next[idx] = merged;
  await saveVocabEntries(next);
  return merged;
}

async function handleVocabEnrichAll() {
  const { entries } = await getVocabState();
  const dedupMap = new Map();
  for (const item of entries) {
    if (!dedupMap.has(item.id)) dedupMap.set(item.id, item);
  }
  const cleanEntries = Array.from(dedupMap.values());
  const incomplete = cleanEntries.filter(isVocabEntryMissingFields).slice(0, 40);
  if (incomplete.length === 0) {
    const saved = await saveVocabEntries(cleanEntries);
    return { enrichedCount: 0, entries: saved };
  }
  const settings = await getSettings();
  const patchMap = new Map();
  for (let i = 0; i < incomplete.length; i += 4) {
    const batch = incomplete.slice(i, i + 4);
    const results = await Promise.all(
      batch.map(async (item) => {
        try {
          const patch = await computeVocabEnrichment(item, settings);
          return { id: item.id, patch };
        } catch {
          return null;
        }
      })
    );
    for (const r of results) {
      if (r) patchMap.set(r.id, r.patch);
    }
  }
  const latest = await getVocabState();
  const latestDedup = new Map();
  for (const item of latest.entries) {
    if (!latestDedup.has(item.id)) latestDedup.set(item.id, item);
  }
  let enrichedCount = 0;
  const next = Array.from(latestDedup.values()).map((entry) => {
    const patch = patchMap.get(entry.id);
    if (!patch) return entry;
    const updated = sanitizeVocabEntry({
      ...entry,
      translation: entry.translation || patch.translation,
      phoneticUs: entry.phoneticUs || patch.phoneticUs,
      phoneticUk: entry.phoneticUk || patch.phoneticUk,
      etymologySummary: entry.etymologySummary || patch.etymologySummary,
      etymologyMnemonic: entry.etymologyMnemonic || patch.etymologyMnemonic,
      contextSentence: entry.contextSentence || patch.contextSentence,
      contextSentenceZh: entry.contextSentenceZh || patch.contextSentenceZh,
      updatedAt: Date.now()
    });
    if (updated) {
      enrichedCount += 1;
      return updated;
    }
    return entry;
  });
  const saved = await saveVocabEntries(next);
  return { enrichedCount, entries: saved };
}

async function handleVocabTrackLookup(payload) {
  const word = cleanEnglishVocabTerm(payload?.word || '');
  const key = normalizeVocabKey(word);
  if (!key || !isEnglishVocabTerm(word)) return { recentCount: 0, shouldHint: false };
  const now = Date.now();
  const cutoff = now - LOOKUP_WINDOW_MS;
  const res = await chrome.storage.local.get(VOCAB_LOOKUP_HISTORY_KEY);
  const rawMap = res?.[VOCAB_LOOKUP_HISTORY_KEY] && typeof res[VOCAB_LOOKUP_HISTORY_KEY] === 'object'
    ? res[VOCAB_LOOKUP_HISTORY_KEY]
    : {};
  const pruned = {};
  for (const [k, stamps] of Object.entries(rawMap)) {
    if (!Array.isArray(stamps)) continue;
    const recent = stamps.filter((t) => typeof t === 'number' && t >= cutoff).slice(-20);
    if (recent.length > 0) pruned[k] = recent;
  }
  const cur = pruned[key] || [];
  if (cur.length === 0 || now - cur[cur.length - 1] > 15000) {
    cur.push(now);
  }
  pruned[key] = cur.slice(-20);
  const allKeys = Object.keys(pruned);
  if (allKeys.length > 500) {
    allKeys.slice(0, allKeys.length - 500).forEach((k) => delete pruned[k]);
  }
  await chrome.storage.local.set({ [VOCAB_LOOKUP_HISTORY_KEY]: pruned });
  const recentCount = pruned[key].length;
  return { recentCount, shouldHint: recentCount >= 3 };
}

async function handleVocabToggle(payload) {
  let word = String(payload?.word || '').trim();
  let translation = String(payload?.translation || '').trim();
  let contextSentence = String(payload?.contextSentence || '').trim();
  let contextSentenceZh = String(payload?.contextSentenceZh || '').trim();

  // Strictly English Vocabulary Book: if user highlighted Chinese, save the English translation as headword
  if (!isEnglishVocabTerm(word)) {
    if (VOCAB_CJK_RE.test(word) && isEnglishVocabTerm(translation)) {
      const origZh = word;
      word = cleanEnglishVocabTerm(translation);
      translation = origZh;
      if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
        contextSentence = '';
      }
    } else {
      throw new Error('英文单词本仅支持收藏英文单词或 6 词以内英文短语');
    }
  } else {
    word = cleanEnglishVocabTerm(word);
  }

  if (contextSentence && VOCAB_CJK_RE.test(contextSentence)) {
    if (!contextSentenceZh) contextSentenceZh = contextSentence;
    contextSentence = '';
  }

  const key = normalizeVocabKey(word);
  if (!key) {
    throw new Error('英文单词本仅支持收藏英文单词或 6 词以内英文短语');
  }

  const { entries } = await getVocabState();
  const idx = entries.findIndex((e) => e.id === key);
  if (idx >= 0) {
    const next = entries.filter((e) => e.id !== key);
    await saveVocabEntries(next);
    return { saved: false, entry: null, total: next.length };
  }

  let initialLookupCount = Math.max(1, Number(payload?.lookupCount) || 1);
  try {
    const histRes = await chrome.storage.local.get(VOCAB_LOOKUP_HISTORY_KEY);
    const stamps = histRes?.[VOCAB_LOOKUP_HISTORY_KEY]?.[key];
    if (Array.isArray(stamps)) {
      const cutoff = Date.now() - LOOKUP_WINDOW_MS;
      const recent = stamps.filter((t) => typeof t === 'number' && t >= cutoff).length;
      if (recent > initialLookupCount) initialLookupCount = recent;
    }
  } catch {
    // ignore history read errors
  }

  const now = Date.now();
  const created = sanitizeVocabEntry({
    id: key,
    word,
    translation,
    phoneticUs: payload?.phoneticUs || '',
    phoneticUk: payload?.phoneticUk || '',
    etymologySummary: payload?.etymologySummary || '',
    etymologyMnemonic: payload?.etymologyMnemonic || '',
    contextSentence,
    contextSentenceZh,
    sourceTitle: payload?.sourceTitle || '',
    sourceUrl: payload?.sourceUrl || '',
    tags: payload?.tags || [],
    status: 'new',
    lookupCount: initialLookupCount,
    intervalDays: 0,
    repetitions: 0,
    nextReviewAt: now,
    createdAt: now,
    updatedAt: now
  });
  if (!created) {
    throw new Error('英文单词本仅支持收藏英文单词或 6 词以内英文短语');
  }
  const next = await saveVocabEntries([created, ...entries]);
  if (isVocabEntryMissingFields(created)) {
    void enrichVocabEntryById(created.id).catch(() => {});
  }
  return { saved: true, entry: created, total: next.length };
}

async function handleVocabRecordLookup(payload) {
  const key = normalizeVocabKey(payload?.word);
  if (!key) return { entry: null };
  const { entries } = await getVocabState();
  const idx = entries.findIndex((e) => e.id === key);
  if (idx < 0) return { entry: null };
  const existing = entries[idx];
  const now = Date.now();
  const shouldIncrement = payload?.incrementLookup !== false;
  const rawCtx = String(payload?.contextSentence || '').trim().slice(0, 320);
  const rawCtxZh = String(payload?.contextSentenceZh || '').trim().slice(0, 320);
  const enCtx = rawCtx && !VOCAB_CJK_RE.test(rawCtx) ? rawCtx : '';
  const zhCtx = rawCtxZh && VOCAB_CJK_RE.test(rawCtxZh) ? rawCtxZh : '';
  const updated = sanitizeVocabEntry({
    ...existing,
    lookupCount: shouldIncrement ? Math.min(999, (existing.lookupCount || 1) + 1) : existing.lookupCount || 1,
    translation: existing.translation || String(payload?.translation || '').trim().slice(0, 320),
    phoneticUs: existing.phoneticUs || String(payload?.phoneticUs || '').trim().slice(0, 80),
    phoneticUk: existing.phoneticUk || String(payload?.phoneticUk || '').trim().slice(0, 80),
    etymologySummary: existing.etymologySummary || String(payload?.etymologySummary || '').trim().slice(0, 220),
    etymologyMnemonic: existing.etymologyMnemonic || String(payload?.etymologyMnemonic || '').trim().slice(0, 220),
    contextSentence: existing.contextSentence || enCtx,
    contextSentenceZh: existing.contextSentenceZh || zhCtx,
    updatedAt: now
  });
  if (!updated) return { entry: existing };
  const next = entries.slice();
  next[idx] = updated;
  await saveVocabEntries(next);
  return { entry: updated };
}

async function handleVocabUpdate(payload) {
  const id = normalizeVocabKey(payload?.id || payload?.word);
  if (!id) throw new Error('缺少单词标识');
  const { entries } = await getVocabState();
  if (payload?.action === 'delete') {
    const next = entries.filter((e) => e.id !== id);
    await saveVocabEntries(next);
    return { entries: next };
  }
  const idx = entries.findIndex((e) => e.id === id);
  if (idx < 0) return { entries };
  let updated = entries[idx];
  if (
    payload?.grade === 'again' ||
    payload?.grade === 'hard' ||
    payload?.grade === 'good' ||
    payload?.grade === 'easy'
  ) {
    updated = applyVocabSrsGrade(updated, payload.grade);
  } else if (payload?.status === 'mastered' || payload?.status === 'learning' || payload?.status === 'new') {
    const now = Date.now();
    updated = {
      ...updated,
      status: payload.status,
      intervalDays: payload.status === 'mastered' ? Math.max(updated.intervalDays || 0, 30) : 0,
      nextReviewAt: payload.status === 'mastered' ? now + 30 * DAY_MS : now,
      updatedAt: now
    };
  } else if (payload?.patch && typeof payload.patch === 'object') {
    updated = sanitizeVocabEntry({ ...updated, ...payload.patch, id: updated.id, updatedAt: Date.now() }) || updated;
  }
  const next = entries.slice();
  next[idx] = updated;
  const saved = await saveVocabEntries(next);
  return { entry: updated, entries: saved };
}

async function handleVocabImport(payload) {
  const incomingRaw = Array.isArray(payload?.entries) ? payload.entries : [];
  const valid = incomingRaw.map(sanitizeVocabEntry).filter(Boolean);
  if (valid.length === 0) throw new Error('未检测到有效的词条数据');
  const { entries } = await getVocabState();
  const map = new Map();
  for (const e of entries) map.set(e.id, e);
  for (const item of valid) map.set(item.id, item);
  const saved = await saveVocabEntries(Array.from(map.values()));
  return { imported: valid.length, total: saved.length, entries: saved };
}

async function handleVocabSetHighlight(payload) {
  const { settings } = await getVocabState();
  const next = {
    highlightEnabled:
      typeof payload?.highlightEnabled === 'boolean' ? payload.highlightEnabled : settings.highlightEnabled,
    disabledHosts: settings.disabledHosts.slice()
  };
  const host = String(payload?.disableHost || '').trim().toLowerCase();
  if (host && !next.disabledHosts.includes(host)) {
    next.disabledHosts.push(host);
  }
  const enableHost = String(payload?.enableHost || '').trim().toLowerCase();
  if (enableHost) {
    next.disabledHosts = next.disabledHosts.filter((h) => h !== enableHost);
  }
  if (payload?.clearDisabledHosts) {
    next.disabledHosts = [];
  }
  await chrome.storage.local.set({ [VOCAB_SETTINGS_KEY]: next });
  return { settings: next };
}

chrome.runtime.onInstalled.addListener((details) => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: 'lumina-translate-selection',
        title: '使用 Lumina 翻译选中文本',
        contexts: ['selection']
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
    chrome.contextMenus.create(
      {
        id: 'lumina-open-vocab',
        title: '打开 Lumina 单词本与复习卡片',
        contexts: ['action', 'page']
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
    chrome.contextMenus.create(
      {
        id: 'lumina-open-doc-reader',
        title: '打开 Lumina 双语文档对照阅读器 (PDF/Word/TXT)',
        contexts: ['action', 'page']
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });

  // Preserve all existing API keys & migrate schema non-destructively on in-place updates
  if (details?.reason === 'update') {
    chrome.storage.local.get('luminaSettings', (res) => {
      if (res?.luminaSettings && typeof res.luminaSettings === 'object') {
        const merged = mergeSettings(res.luminaSettings);
        chrome.storage.local.set({ luminaSettings: merged });
      }
    });
  }

  // Pre-warm Edge TTS dynamic header rule so first voice playback has zero extra setup latency
  void ensureEdgeTtsDnrRule();

  // Hot-reinject content.js into all already-open tabs so users never hit "Extension context invalidated."
  reinjectContentScriptsInOpenTabs();
});

if (chrome.runtime.onStartup?.addListener) {
  chrome.runtime.onStartup.addListener(() => {
    void ensureEdgeTtsDnrRule();
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'lumina-open-vocab') {
    chrome.tabs.create({ url: chrome.runtime.getURL('vocab.html') });
    return;
  }
  if (info.menuItemId === 'lumina-open-doc-reader') {
    chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') });
    return;
  }
  if (info.menuItemId === 'lumina-translate-selection' && tab?.id && info.selectionText) {
    chrome.tabs
      .sendMessage(tab.id, {
        type: 'LUMINA_TRIGGER_SELECTION',
        text: info.selectionText
      })
      .catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command === 'translate-selection') {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      chrome.tabs.sendMessage(tab.id, { type: 'LUMINA_COMMAND_TRANSLATE' }).catch(() => {});
    }
  }
});

let creatingOffscreenDoc = null;

async function ensureOffscreenDocument() {
  if (!chrome.offscreen?.createDocument) {
    throw new Error('当前浏览器不支持 Offscreen 音频播放');
  }
  const offscreenUrl = chrome.runtime.getURL('offscreen.html');
  if (typeof chrome.runtime.getContexts === 'function') {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    if (existing.length > 0) return;
  }
  if (creatingOffscreenDoc) {
    await creatingOffscreenDoc;
    return;
  }
  creatingOffscreenDoc = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['AUDIO_PLAYBACK'],
    justification: '在任意网页严格 CSP 策略下可靠播放 Lumina 翻译朗读语音'
  });
  try {
    await creatingOffscreenDoc;
  } catch (err) {
    if (!/single offscreen document/i.test(String(err?.message || ''))) {
      throw err;
    }
  } finally {
    creatingOffscreenDoc = null;
  }
}

async function playAudioInOffscreen(payload, tabId) {
  await ensureOffscreenDocument();
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        target: 'offscreen',
        type: 'LUMINA_OFFSCREEN_PLAY',
        payload: {
          audioContent: payload.audioContent,
          mimeType: payload.mimeType,
          playbackId: payload.playbackId,
          tabId: typeof tabId === 'number' ? tabId : null
        }
      },
      (res) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message || 'Offscreen 通信失败'));
          return;
        }
        if (!res?.ok) {
          reject(new Error(res?.error || 'Offscreen 音频播放失败'));
          return;
        }
        resolve(res);
      }
    );
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === 'offscreen') return false;

  if (message?.type === 'LUMINA_TRANSLATE') {
    handleTranslate(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '翻译失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_TEST_MODEL') {
    handleTestModel(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '连通性测试失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_TTS') {
    handleTts(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '语音合成失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_PLAY_OFFSCREEN_AUDIO') {
    playAudioInOffscreen(message.payload || {}, sender?.tab?.id)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message || 'Offscreen 播放失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_STOP_OFFSCREEN_AUDIO') {
    chrome.runtime.sendMessage({ target: 'offscreen', type: 'LUMINA_OFFSCREEN_STOP' }, () => {
      void chrome.runtime.lastError;
      sendResponse({ ok: true });
    });
    return true;
  }

  if (message?.type === 'LUMINA_OFFSCREEN_ENDED') {
    if (typeof message.tabId === 'number') {
      chrome.tabs
        .sendMessage(message.tabId, {
          type: 'LUMINA_OFFSCREEN_AUDIO_ENDED',
          playbackId: message.playbackId
        })
        .catch(() => {});
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'LUMINA_UPDATE_PREF') {
    handleUpdatePref(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '保存偏好失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_TRANSLATE_BATCH') {
    handleTranslateBatch(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '批量翻译失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_EXPLAIN') {
    handleExplain(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '语境深度解析失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_WORD_INSIGHTS') {
    handleWordInsights(message.payload || {})
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '词源与音标获取失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OFFLINE_DICT_LOOKUP') {
    lookupOfflineEcdictWord(message.payload?.word || '')
      .then((result) => sendResponse({ ok: true, data: result }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '离线词典查询失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_LIST') {
    getVocabState()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '读取单词本失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_TOGGLE') {
    handleVocabToggle(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '收藏失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_RECORD_LOOKUP') {
    handleVocabRecordLookup(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '记录查词次数失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_TRACK_LOOKUP') {
    handleVocabTrackLookup(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '记录查词频次失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_ENRICH') {
    enrichVocabEntryById(message.payload?.id || message.payload?.word)
      .then((entry) => sendResponse({ ok: true, data: { entry } }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '补全词条失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_ENRICH_ALL') {
    handleVocabEnrichAll()
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '批量补全词条失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_UPDATE') {
    handleVocabUpdate(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '更新词条失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_IMPORT') {
    handleVocabImport(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '导入词库失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_VOCAB_SET_HIGHLIGHT') {
    handleVocabSetHighlight(message.payload || {})
      .then((data) => sendResponse({ ok: true, data }))
      .catch((error) => sendResponse({ ok: false, error: error.message || '更新阅读微高亮设置失败' }));
    return true;
  }

  if (message?.type === 'LUMINA_OPEN_VOCAB') {
    const rawWord = String(message.payload?.word || '').trim().slice(0, 80);
    const qs = rawWord ? `?word=${encodeURIComponent(rawWord)}` : '';
    const url = chrome.runtime.getURL(`vocab.html${qs}`);
    chrome.tabs.create({ url });
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'LUMINA_OPEN_READER') {
    const params = new URLSearchParams();
    if (message.payload?.pending) params.set('pending', '1');
    if (message.payload?.sourceUrl) params.set('sourceUrl', String(message.payload.sourceUrl));
    const qs = params.toString();
    const url = chrome.runtime.getURL(`reader.html${qs ? `?${qs}` : ''}`);
    chrome.tabs.create({ url });
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === 'LUMINA_OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});
