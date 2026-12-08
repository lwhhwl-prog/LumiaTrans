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
  return {
    ...base,
    ...raw,
    models: { ...base.models, ...(raw.models || {}) },
    endpoints: { ...base.endpoints, ...(raw.endpoints || {}) },
    apiKeys: { ...base.apiKeys, ...(raw.apiKeys || {}) },
    tts: {
      ...base.tts,
      ...rawTts,
      engine: rawTts.engine === 'gemini-tts' ? 'gemini-tts' : (rawTts.engine === 'google-cloud-tts' ? 'google-cloud-tts' : base.tts.engine),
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
  const resolvedTarget = srcCode === targetLang && targetLang === 'zh-CN' ? 'en-US' : targetLang;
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
  const res = await fetchWithTimeout(url, { method: 'GET' }, 10000);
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

async function translateWithBing(text, targetLang) {
  const toCode = String(targetLang || 'zh-CN').startsWith('zh') ? 'zh-Hans' : 'en';

  const requestOnce = async (forceRefresh) => {
    const session = await getBingWebSession(forceRefresh);
    session.count += 1;
    const url = `${session.baseOrigin}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(`${session.iid}.${session.count}`)}`;
    const res = await fetchWithTimeout(
      url,
      {
        method: 'POST',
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

async function translateWithBingBatch(texts, targetLang) {
  if (!Array.isArray(texts) || texts.length === 0) return [];
  await getBingWebSession(false);
  const out = new Array(texts.length);
  const concurrency = Math.min(4, texts.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < texts.length) {
      const idx = cursor++;
      out[idx] = await translateWithBing(texts[idx], targetLang);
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
  return Promise.all(texts.map((t) => translateWithGoogleFree(t, targetLang)));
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
    model: usedProvider === 'google' ? 'gtx-free' : 'edge-free',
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
              ? 'edge-free'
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
      usedModel = 'edge-free';
    } else if (provider === 'google') {
      try {
        translatedText = await translateWithGoogleFree(text, prompt.resolvedTarget);
        usedModel = 'gtx-free';
      } catch {
        translatedText = await translateWithBing(text, prompt.resolvedTarget);
        actualProvider = 'bing';
        usedModel = 'edge-free';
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
              ? 'edge-free'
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
    usedModel = 'edge-free';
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
      usedModel = 'edge-free';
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
    const out = await Promise.all(
      uncached.map(async (item) => {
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
        return { id: item.id, text: item.text, t };
      })
    );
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
  const key = word.toLowerCase();
  const cached = wordPhoneticCache.get(key);
  if (cached) return cached;
  if (inFlightPhonetics.has(key)) return inFlightPhonetics.get(key);

  const task = (async () => {
    let phoneticUs = '';
    let phoneticUk = '';

    // 1. Primary: Youdao JSON dictionary API (zero key, fast US + UK IPA)
    try {
      const res = await fetchWithTimeout(
        `https://dict.youdao.com/jsonapi?q=${encodeURIComponent(key)}&dicts=%7B%22count%22%3A1%2C%22dicts%22%3A%5B%5B%22ec%22%5D%5D%7D`,
        { method: 'GET' },
        3500
      );
      if (res.ok) {
        const data = await res.json();
        const w = data?.ec?.word?.[0];
        if (w) {
          phoneticUs = formatIpaSlashes(w.usphone || w.phone || '');
          phoneticUk = formatIpaSlashes(w.ukphone || w.phone || '');
        }
      }
    } catch {
      // fall through to secondary source
    }

    // 2. Secondary: Free Dictionary API (only if either accent is still missing)
    if (!phoneticUs || !phoneticUk) {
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
            }
            if (!phoneticUs && fallbackIpa) phoneticUs = fallbackIpa;
            if (!phoneticUk && fallbackIpa) phoneticUk = fallbackIpa;
          }
        }
      } catch {
        // ignore network failure
      }
    }

    const result = { phoneticUs, phoneticUk };
    if (phoneticUs || phoneticUk) {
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

async function fetchWordEtymology(settings, preferredProvider, word) {
  const key = word.toLowerCase();
  const cached = wordEtymologyCache.get(key);
  if (cached) return cached;
  if (inFlightEtymology.has(key)) return inFlightEtymology.get(key);

  const task = (async () => {
    let llmProvider = null;
    if (preferredProvider === 'deepseek' && settings.apiKeys.deepseek) llmProvider = 'deepseek';
    else if (preferredProvider === 'gemini' && settings.apiKeys.gemini) llmProvider = 'gemini';
    else if (preferredProvider === 'qwen' && settings.apiKeys.qwen) llmProvider = 'qwen';
    else if (settings.apiKeys.deepseek) llmProvider = 'deepseek';
    else if (settings.apiKeys.gemini) llmProvider = 'gemini';
    else if (settings.apiKeys.qwen) llmProvider = 'qwen';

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

async function handleWordInsights(payload = {}) {
  const word = normalizeLookupEnglishWord(payload.word || '');
  if (!word) {
    return { word: '', phoneticUs: '', phoneticUk: '', etymology: null, cached: false };
  }
  const settings = await getSettings();
  const includeEtymology = payload.includeEtymology === true;
  const preferredProvider = payload.provider || settings.provider || 'deepseek';

  const phoneticsPromise = fetchDualPhonetics(word);
  // STRICT ZERO-TOKEN GUARD: Never invoke AI etymology when folded (includeEtymology !== true).
  const key = word.toLowerCase();
  const cachedEtym = wordEtymologyCache.get(key) || null;
  const etymologyPromise = includeEtymology
    ? fetchWordEtymology(settings, preferredProvider, word)
    : Promise.resolve(cachedEtym);

  const [phonetics, etymology] = await Promise.all([phoneticsPromise, etymologyPromise]);
  return {
    word,
    phoneticUs: phonetics.phoneticUs,
    phoneticUk: phonetics.phoneticUk,
    etymology,
    cached: Boolean(cachedEtym)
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

  let provider = payload.provider || settings.provider || 'deepseek';
  let useFreeDictionary = false;
  if (provider === 'youdao' || provider === 'bing' || provider === 'google') {
    if (settings.apiKeys.deepseek) provider = 'deepseek';
    else if (settings.apiKeys.gemini) provider = 'gemini';
    else if (settings.apiKeys.qwen) provider = 'qwen';
    else useFreeDictionary = true;
  }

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
    return { latencyMs: Date.now() - startedAt, model: 'edge-free', sampleOutput: out };
  }

  if (provider === 'google') {
    try {
      const out = await translateWithGoogleFree('Hello', 'zh-CN');
      return { latencyMs: Date.now() - startedAt, model: 'gtx-free', sampleOutput: out };
    } catch {
      const out = await translateWithBing('Hello', 'zh-CN');
      return {
        latencyMs: Date.now() - startedAt,
        model: 'edge-free',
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

async function handleTts(payload = {}) {
  const settings = await getSettings();
  const engine = payload.ttsEngine || settings.tts.engine || 'google-cloud-tts';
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
  if (patch.provider && ['deepseek', 'gemini', 'qwen', 'youdao', 'bing', 'google'].includes(patch.provider)) {
    next.provider = patch.provider;
  }
  if (patch.englishAccent === 'en-US' || patch.englishAccent === 'en-GB') {
    next.tts.englishAccent = patch.englishAccent;
  }
  await chrome.storage.local.set({ luminaSettings: next });
  return next;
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

  // Hot-reinject content.js into all already-open tabs so users never hit "Extension context invalidated."
  reinjectContentScriptsInOpenTabs();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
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
