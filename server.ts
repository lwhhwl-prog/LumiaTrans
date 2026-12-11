import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { assembleStandardZip, prepareZipEntry, type PreparedZipEntry } from './src/lib/standardZip';
import {
  detectDominantLanguage,
  isMixedZhEnText,
  normalizeTextForSpeech,
  normalizeVoicePersona,
  resolveUnifiedVoicePair,
  segmentMixedBilingualText,
  stitchLinear16WavSegments,
} from './src/lib/bilingualTts';
import {
  DEFAULT_EDGE_VOICE,
  normalizeEdgeVoice,
  synthesizeWithEdgeTtsNode,
} from './src/lib/edgeTts';
import { getEcdictDb, normalizeDictWord } from './src/lib/ecdictDb';

const PORT = 3000;
const EXTENSION_DIR = path.resolve(process.cwd(), 'chrome-extension');

const ALLOWED_EXTENSION_FILES = [
  'manifest.json',
  'config-defaults.js',
  'doc-parser.js',
  'background.js',
  'content.js',
  'offscreen.html',
  'offscreen.js',
  'popup.html',
  'popup.js',
  'reader.html',
  'reader.js',
  'vocab.html',
  'vocab.js',
  'offline-library.js',
  'options.html',
  'options.js',
  'README.md',
  'GEMINI_VIDEO_PROMPT.md',
] as const;

const VENDOR_BUNDLE_SOURCES: ReadonlyArray<{ zipPath: string; diskPath: string }> = [
  { zipPath: 'vendor/jszip.min.js', diskPath: path.resolve(process.cwd(), 'node_modules/jszip/dist/jszip.min.js') },
  { zipPath: 'vendor/pdf.min.mjs', diskPath: path.resolve(process.cwd(), 'node_modules/pdfjs-dist/build/pdf.min.mjs') },
  { zipPath: 'vendor/pdf.worker.min.mjs', diskPath: path.resolve(process.cwd(), 'node_modules/pdfjs-dist/build/pdf.worker.min.mjs') },
];

let cachedVendorZipEntries: PreparedZipEntry[] | null = null;
async function getVendorPreparedZipEntries(): Promise<PreparedZipEntry[]> {
  if (cachedVendorZipEntries) return cachedVendorZipEntries;
  const loaded = await Promise.all(
    VENDOR_BUNDLE_SOURCES.map(async (entry) => {
      const [buf, stat] = await Promise.all([
        fs.promises.readFile(entry.diskPath),
        fs.promises.stat(entry.diskPath),
      ]);
      return prepareZipEntry({
        name: entry.zipPath,
        data: buf,
        mtime: stat.mtime,
      });
    }),
  );
  cachedVendorZipEntries = loaded;
  return loaded;
}

interface CachedOfflineVocabBundle {
  mtimeMs: number;
  entries: PreparedZipEntry[];
  stats: {
    bookCount: number;
    mappingCount: number;
    dictWordCount: number;
    lemmaCount: number;
  };
}

let cachedOfflineVocabBundle: CachedOfflineVocabBundle | null = null;
function getOfflineVocabPreparedZipEntries(): CachedOfflineVocabBundle {
  const db = getEcdictDb();
  const mtimeMs = db.getDbFileMtimeMs();
  if (cachedOfflineVocabBundle && cachedOfflineVocabBundle.mtimeMs === mtimeMs && mtimeMs > 0) {
    return cachedOfflineVocabBundle;
  }
  const exported = db.exportChromeExtensionOfflineBundle();

  // If the local SQLite DB only has tiny starter seeds (< 5000 words),
  // fall back to the committed static extension dictionaries under chrome-extension/data/.
  if (exported.stats.dictWordCount < 5000) {
    const staticWordbooksPath = path.join(EXTENSION_DIR, 'data', 'wordbooks.json');
    const staticCoreDictPath = path.join(EXTENSION_DIR, 'data', 'ecdict-core.json');
    if (fs.existsSync(staticWordbooksPath) && fs.existsSync(staticCoreDictPath)) {
      const wbStat = fs.statSync(staticWordbooksPath);
      const dictStat = fs.statSync(staticCoreDictPath);
      const staticMtimeMs = Math.max(wbStat.mtimeMs, dictStat.mtimeMs);
      if (cachedOfflineVocabBundle && cachedOfflineVocabBundle.mtimeMs === -staticMtimeMs) {
        return cachedOfflineVocabBundle;
      }
      const wbBuf = fs.readFileSync(staticWordbooksPath);
      const dictBuf = fs.readFileSync(staticCoreDictPath);
      let bookCount = 0;
      let mappingCount = 0;
      let dictWordCount = 0;
      let lemmaCount = 0;
      try {
        const wbParsed = JSON.parse(wbBuf.toString('utf-8')) as {
          books?: Array<{ words?: unknown[] }>;
        };
        bookCount = wbParsed.books?.length || 0;
        mappingCount = (wbParsed.books || []).reduce(
          (sum, b) => sum + (Array.isArray(b.words) ? b.words.length : 0),
          0,
        );
      } catch {
        // ignore stats parse error
      }
      try {
        const dictParsed = JSON.parse(dictBuf.toString('utf-8')) as {
          dict?: Record<string, unknown>;
          words?: Record<string, unknown>;
          lemmas?: Record<string, unknown>;
        };
        const mapObj = dictParsed.dict || dictParsed.words;
        dictWordCount = mapObj ? Object.keys(mapObj).length : 0;
        lemmaCount = dictParsed.lemmas ? Object.keys(dictParsed.lemmas).length : 0;
      } catch {
        // ignore stats parse error
      }
      const staticMtime = new Date(staticMtimeMs);
      const entries: PreparedZipEntry[] = [
        prepareZipEntry({ name: 'data/wordbooks.json', data: wbBuf, mtime: staticMtime }),
        prepareZipEntry({ name: 'data/ecdict-core.json', data: dictBuf, mtime: staticMtime }),
      ];
      cachedOfflineVocabBundle = {
        mtimeMs: -staticMtimeMs,
        entries,
        stats: { bookCount, mappingCount, dictWordCount, lemmaCount },
      };
      return cachedOfflineVocabBundle;
    }
  }

  const mtime = mtimeMs > 0 ? new Date(mtimeMs) : new Date();
  const entries: PreparedZipEntry[] = [
    prepareZipEntry({
      name: 'data/wordbooks.json',
      data: Buffer.from(exported.wordbooksJson, 'utf-8'),
      mtime,
    }),
    prepareZipEntry({
      name: 'data/ecdict-core.json',
      data: Buffer.from(exported.ecdictCoreJson, 'utf-8'),
      mtime,
    }),
  ];
  cachedOfflineVocabBundle = { mtimeMs, entries, stats: exported.stats };
  return cachedOfflineVocabBundle;
}

type ServerProvider = 'gemini' | 'deepseek' | 'qwen' | 'youdao' | 'bing' | 'google';
const ALLOWED_PROVIDERS = new Set<ServerProvider>([
  'gemini',
  'deepseek',
  'qwen',
  'youdao',
  'bing',
  'google',
]);
const SAFE_MODEL_ID_RE = /^[a-zA-Z0-9._:-]{2,80}$/;
const SAFE_GEMINI_MODEL_RE = /^gemini-[a-zA-Z0-9._:-]{2,64}$/;
const ALLOWED_TARGET_LANGS = new Set(['zh-CN', 'en-US']);
const ALLOWED_STYLES = new Set(['natural', 'concise', 'academic', 'business']);
const ALLOWED_TRIGGERS = new Set(['icon', 'instant', 'alt']);
const ALLOWED_THEMES = new Set(['adaptive', 'light', 'dark']);
const ALLOWED_DEEPSEEK_THINKING = new Set(['disabled', 'low', 'high', 'max']);
const ALLOWED_QWEN_THINKING = new Set(['disabled', 'enabled']);
const ALLOWED_TTS_ENGINES = new Set(['edge-tts', 'google-cloud-tts', 'gemini-tts']);

const DEFAULT_PROVIDER_ENDPOINTS: Record<ServerProvider, string> = {
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  deepseek: 'https://api.deepseek.com',
  qwen: 'https://maas.qianwenaiapi.com/compatible-mode/v1',
  youdao: 'https://openapi.youdao.com/api',
  bing: 'https://www.bing.com/translator',
  google: 'https://translate.googleapis.com',
};

function sanitizeDeepSeekThinking(raw: unknown): 'disabled' | 'low' | 'high' | 'max' {
  if (typeof raw === 'string' && ALLOWED_DEEPSEEK_THINKING.has(raw)) {
    return raw as 'disabled' | 'low' | 'high' | 'max';
  }
  return 'disabled';
}

function sanitizeQwenThinking(raw: unknown): 'disabled' | 'enabled' {
  if (typeof raw === 'string' && ALLOWED_QWEN_THINKING.has(raw)) {
    return raw as 'disabled' | 'enabled';
  }
  return 'disabled';
}

function buildDeepSeekPayload(params: {
  model: string;
  thinkingMode: 'disabled' | 'low' | 'high' | 'max';
  systemContent: string;
  userContent: string;
  isProbe?: boolean;
}) {
  const base: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: params.systemContent },
      { role: 'user', content: params.userContent },
    ],
  };

  if (params.thinkingMode === 'disabled') {
    base.thinking = { type: 'disabled' };
    base.temperature = params.isProbe ? 0.1 : 0.2;
    if (params.isProbe) base.max_tokens = 64;
  } else {
    // Official DeepSeek thinking mode: omit temperature; allow enough tokens for chain-of-thought + final text
    base.thinking = { type: 'enabled' };
    base.reasoning_effort = params.thinkingMode;
    if (params.isProbe) base.max_tokens = 512;
  }
  return base;
}

function buildQwenPayload(params: {
  model: string;
  thinkingMode: 'disabled' | 'enabled';
  systemContent: string;
  userContent: string;
  targetLang: string;
  isProbe?: boolean;
}) {
  // Dedicated Qwen-MT models (qwen-mt-flash / qwen-mt-plus / qwen-mt-lite) use translation_options without system role
  if (/^qwen-mt/i.test(params.model)) {
    return {
      model: params.model,
      messages: [{ role: 'user', content: params.userContent }],
      translation_options: {
        source_lang: 'auto',
        target_lang: params.targetLang.startsWith('zh') ? 'Chinese' : 'English',
      },
    };
  }

  const isPureThinking = /^qwen3\.7-max-preview|^qwen3\.8-2\.4t/i.test(params.model);
  const isHybridThinking = !isPureThinking && /^qwen(?:4|3\.[5-8]|-plus|-flash)/i.test(params.model);

  const base: Record<string, unknown> = {
    model: params.model,
    messages: [
      { role: 'system', content: params.systemContent },
      { role: 'user', content: params.userContent },
    ],
  };

  if (isPureThinking) {
    if (params.isProbe) base.max_tokens = 512;
    return base;
  }

  if (isHybridThinking) {
    const enableThinking = params.thinkingMode === 'enabled';
    base.enable_thinking = enableThinking;
    if (!enableThinking) {
      base.temperature = params.isProbe ? 0.1 : 0.2;
      if (params.isProbe) base.max_tokens = 64;
    } else if (params.isProbe) {
      base.max_tokens = 512;
    }
    return base;
  }

  base.temperature = params.isProbe ? 0.1 : 0.2;
  if (params.isProbe) base.max_tokens = 64;
  return base;
}

const OFFICIAL_ENDPOINT_HOSTS: Record<ServerProvider, Set<string>> = {
  gemini: new Set(['generativelanguage.googleapis.com']),
  deepseek: new Set(['api.deepseek.com']),
  qwen: new Set([
    'maas.qianwenaiapi.com',
    'cn-beijing.maas.qianwenaiapi.com',
    'dashscope.aliyuncs.com',
    'dashscope-intl.aliyuncs.com',
  ]),
  youdao: new Set(['openapi.youdao.com']),
  bing: new Set(['www.bing.com', 'cn.bing.com']),
  google: new Set(['translate.googleapis.com']),
};

function sanitizeModelId(provider: ServerProvider, raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;
  if (provider === 'gemini') {
    return SAFE_GEMINI_MODEL_RE.test(trimmed) ? trimmed : fallback;
  }
  return SAFE_MODEL_ID_RE.test(trimmed) ? trimmed : fallback;
}

function sanitizeExportHttpsUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'https:') return fallback;
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return fallback;
  }
}

function resolveSafeServerEndpoint(
  provider: ServerProvider,
  rawEndpoint: unknown,
): { ok: true; url: string } | { ok: false; error: string } {
  const input = typeof rawEndpoint === 'string' && rawEndpoint.trim()
    ? rawEndpoint.trim()
    : DEFAULT_PROVIDER_ENDPOINTS[provider];

  let parsed: URL;
  try {
    parsed = new URL(input);
  } catch {
    return { ok: false, error: '接口 URL 格式无效，请输入完整的 https:// 地址。' };
  }

  if (parsed.protocol !== 'https:') {
    return { ok: false, error: '接口地址必须使用 HTTPS 协议。' };
  }

  if (!OFFICIAL_ENDPOINT_HOSTS[provider].has(parsed.hostname)) {
    const allowedList = Array.from(OFFICIAL_ENDPOINT_HOSTS[provider]).join(' / ');
    return {
      ok: false,
      error: `出于安全限制，网页沙盒服务端仅支持直连官方域名（${allowedList}）；自定义代理地址会在导出 Chrome 扩展后由本机直连生效。`,
    };
  }

  if (
    provider === 'gemini' ||
    provider === 'youdao' ||
    provider === 'bing' ||
    provider === 'google'
  ) {
    return { ok: true, url: parsed.toString().replace(/\/$/, '') };
  }

  // Normalize OpenAI-compatible base URLs so users can enter either base URL or /chat/completions
  let pathname = parsed.pathname.replace(/\/+$/, '');
  if (!pathname.endsWith('/chat/completions')) {
    if (provider === 'qwen' && (!pathname || pathname === '/')) {
      pathname = '/compatible-mode/v1/chat/completions';
    } else {
      pathname = `${pathname}/chat/completions`;
    }
  }
  parsed.pathname = pathname;
  parsed.search = '';
  parsed.hash = '';
  return { ok: true, url: parsed.toString() };
}

function truncateYoudaoInput(q: string): string {
  const len = q.length;
  if (len <= 20) return q;
  return `${q.slice(0, 10)}${len}${q.slice(len - 10)}`;
}

function mapYoudaoErrorCode(code: string): string {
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

const UPSTREAM_TIMEOUT_MS = 25_000;

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = UPSTREAM_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`上游接口请求超时（>${Math.round(timeoutMs / 1000)}s），请稍后重试。`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function callYoudaoTranslate(params: {
  text: string;
  sourceLang: string;
  targetLang: string;
  domain: string;
  endpoint: string;
  appKey: string;
  appSecret: string;
}): Promise<string> {
  const salt = crypto.randomUUID();
  const curtime = String(Math.floor(Date.now() / 1000));
  const signStr = `${params.appKey}${truncateYoudaoInput(params.text)}${salt}${curtime}${params.appSecret}`;
  const sign = crypto.createHash('sha256').update(signStr, 'utf-8').digest('hex');

  const form = new URLSearchParams({
    q: params.text,
    from: params.sourceLang.startsWith('zh') ? 'zh-CHS' : 'en',
    to: params.targetLang.startsWith('zh') ? 'zh-CHS' : 'en',
    appKey: params.appKey,
    salt,
    sign,
    signType: 'v3',
    curtime,
  });
  if (params.domain && params.domain !== 'general') {
    form.set('domain', params.domain);
  }

  const upstream = await fetchWithTimeout(params.endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form,
  });

  if (!upstream.ok) {
    throw new Error(`有道翻译接口返回 HTTP ${upstream.status}`);
  }
  const data = (await upstream.json()) as { errorCode?: string; translation?: string[] };
  if (data.errorCode && data.errorCode !== '0') {
    throw new Error(mapYoudaoErrorCode(String(data.errorCode)));
  }
  const translated = Array.isArray(data.translation) ? data.translation.join('\n').trim() : '';
  if (!translated) {
    throw new Error('有道翻译未返回有效译文');
  }
  return translated;
}

const GOOGLE_FREE_TIMEOUT_MS = 4_500;
const GOOGLE_BATCH_SEP = '\n[[[LMN_SEP_9381]]]\n';
const BING_WEB_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';

interface BingWebSession {
  baseOrigin: string;
  referer: string;
  ig: string;
  iid: string;
  key: string;
  token: string;
  cookieHeader: string;
  expiresAt: number;
  count: number;
}

let cachedBingSession: BingWebSession | null = null;
let bingSessionPromise: Promise<BingWebSession> | null = null;

function extractCookieHeaderFromResponse(resp: Response): string {
  const rawList: string[] = [];
  const hdrs = resp.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof hdrs.getSetCookie === 'function') {
    rawList.push(...hdrs.getSetCookie());
  } else {
    const single = resp.headers.get('set-cookie');
    if (single) {
      rawList.push(...single.split(/,(?=\s*[A-Za-z0-9_.-]+=)/));
    }
  }
  const map = new Map<string, string>();
  for (const item of rawList) {
    const pair = item.split(';')[0]?.trim();
    if (!pair) continue;
    const eqIdx = pair.indexOf('=');
    if (eqIdx <= 0) continue;
    map.set(pair.slice(0, eqIdx).trim(), pair.slice(eqIdx + 1).trim());
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function fetchBingWebSessionFrom(url: string): Promise<BingWebSession> {
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers: {
        'User-Agent': BING_WEB_UA,
      },
    },
    10_000,
  );
  if (!resp.ok) {
    throw new Error(`必应翻译页面请求失败 (${resp.status})`);
  }
  const cookieHeader = extractCookieHeaderFromResponse(resp);
  const finalUrl = resp.url || url;
  const html = await resp.text();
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
    referer: finalUrl,
    ig: igMatch[1],
    iid: iidMatch?.[1] || 'translator.5028',
    key: apMatch[1],
    token: apMatch[2],
    cookieHeader,
    expiresAt: Date.now() + Math.max(120_000, durationMs),
    count: 0,
  };
}

async function getBingWebSession(forceRefresh = false): Promise<BingWebSession> {
  if (!forceRefresh && cachedBingSession && Date.now() < cachedBingSession.expiresAt - 60_000) {
    return cachedBingSession;
  }
  if (!forceRefresh && bingSessionPromise) {
    return bingSessionPromise;
  }
  const task = (async () => {
    try {
      const session = await fetchBingWebSessionFrom('https://www.bing.com/translator');
      cachedBingSession = session;
      return session;
    } catch {
      const session = await fetchBingWebSessionFrom('https://cn.bing.com/translator');
      cachedBingSession = session;
      return session;
    }
  })();
  bingSessionPromise = task;
  try {
    return await task;
  } finally {
    if (bingSessionPromise === task) bingSessionPromise = null;
  }
}

async function callBingWebTranslate(text: string, targetLang: string): Promise<string> {
  const to = targetLang.startsWith('zh') ? 'zh-Hans' : 'en';

  const requestOnce = async (forceRefresh: boolean): Promise<{ ok: boolean; status: number; translated?: string; errMsg?: string }> => {
    const session = await getBingWebSession(forceRefresh);
    session.count += 1;
    const url = `${session.baseOrigin}/ttranslatev3?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(`${session.iid}.${session.count}`)}`;
    const body = new URLSearchParams({
      fromLang: 'auto-detect',
      text,
      to,
      token: session.token,
      key: session.key,
      tryFetchingGenderDebiasedTranslations: 'true',
    });
    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'User-Agent': BING_WEB_UA,
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          Referer: session.referer,
          Origin: session.baseOrigin,
          ...(session.cookieHeader ? { Cookie: session.cookieHeader } : {}),
        },
        body,
      },
      12_000,
    );
    if (!resp.ok) {
      return { ok: false, status: resp.status, errMsg: `必应翻译接口返回 HTTP ${resp.status}` };
    }
    const raw = (await resp.json()) as unknown;
    if (Array.isArray(raw)) {
      const translated = (raw[0] as { translations?: Array<{ text?: string }> })?.translations?.[0]?.text?.trim();
      if (translated) return { ok: true, status: 200, translated };
    }
    const statusCode = typeof (raw as { statusCode?: unknown })?.statusCode === 'number'
      ? ((raw as { statusCode: number }).statusCode)
      : 0;
    return {
      ok: false,
      status: statusCode || 500,
      errMsg: statusCode ? `必应翻译返回状态 ${statusCode}` : '必应翻译未返回有效译文',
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

async function callBingTranslate(text: string, targetLang: string): Promise<string> {
  return callBingWebTranslate(text, targetLang);
}

async function callBingTranslateBatch(texts: string[], targetLang: string): Promise<string[]> {
  if (texts.length === 0) return [];
  await getBingWebSession(false);
  const out = new Array<string>(texts.length);
  const concurrency = Math.min(4, texts.length);
  let cursor = 0;

  const worker = async () => {
    while (cursor < texts.length) {
      const idx = cursor++;
      out[idx] = await callBingWebTranslate(texts[idx], targetLang);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return out;
}

async function callGoogleFreeTranslate(text: string, targetLang: string): Promise<string> {
  const tl = targetLang.startsWith('zh') ? 'zh-CN' : 'en';
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t`;
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
      body: new URLSearchParams({ q: text }),
    },
    GOOGLE_FREE_TIMEOUT_MS,
  );
  if (!resp.ok) {
    throw new Error(`Google 翻译接口返回 HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as unknown[];
  const segments = Array.isArray(data?.[0]) ? (data[0] as unknown[]) : [];
  const translated = segments
    .map((seg) => (Array.isArray(seg) && typeof seg[0] === 'string' ? seg[0] : ''))
    .join('')
    .trim();
  if (!translated) {
    throw new Error('Google 翻译未返回有效译文');
  }
  return translated;
}

async function callGoogleFreeTranslateBatch(texts: string[], targetLang: string): Promise<string[]> {
  if (texts.length === 0) return [];
  if (texts.length === 1) {
    return [await callGoogleFreeTranslate(texts[0], targetLang)];
  }
  const canJoin = texts.every((t) => !t.includes('LMN_SEP_9381')) && texts.join(GOOGLE_BATCH_SEP).length <= 3600;
  if (canJoin) {
    const joined = await callGoogleFreeTranslate(texts.join(GOOGLE_BATCH_SEP), targetLang);
    const parts = joined.split(/\s*\[\[\[LMN_SEP_9381\]\]\]\s*/);
    if (parts.length === texts.length) {
      return parts.map((p, idx) => p.trim() || texts[idx]);
    }
  }
  return Promise.all(texts.map((t) => callGoogleFreeTranslate(t, targetLang)));
}

async function callFreeDictionaryExplain(params: {
  selectedText: string;
  side: 'source' | 'target';
  pairedSentenceText: string;
}): Promise<DeepExplainPayload> {
  const isZh = detectLanguageCode(params.selectedText).startsWith('zh');
  const tl = isZh ? 'en' : 'zh-CN';
  let translated = '';
  let phonetic = '';
  let partOfSpeech = '';
  let nuance = '';
  let usedProvider: ServerProvider = 'google';
  let usedModel = 'google-gtx-free';

  try {
    const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&dt=bd&dt=rm`;
    const resp = await fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({ q: params.selectedText }),
      },
      GOOGLE_FREE_TIMEOUT_MS,
    );
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as unknown[];
    const segs = Array.isArray(data?.[0]) ? (data[0] as unknown[]) : [];
    translated = segs
      .map((s) => (Array.isArray(s) && typeof s[0] === 'string' ? s[0] : ''))
      .join('')
      .trim();
    const romanSeg = segs.find((s) => Array.isArray(s) && (typeof s[3] === 'string' || typeof s[2] === 'string')) as
      | unknown[]
      | undefined;
    if (romanSeg) {
      phonetic = String(romanSeg[3] || romanSeg[2] || '').trim();
    }
    const dict = Array.isArray(data?.[1]) ? (data[1] as unknown[]) : [];
    if (dict.length > 0 && Array.isArray(dict[0])) {
      partOfSpeech = String(dict[0][0] || '').trim();
      const terms = Array.isArray(dict[0][1]) ? (dict[0][1] as string[]).slice(0, 6).join('；') : '';
      if (terms) nuance = `常见义项：${terms}`;
    }
  } catch {
    usedProvider = 'bing';
    usedModel = 'bing-web-free';
    translated = await callBingTranslate(params.selectedText, isZh ? 'en-US' : 'zh-CN');
  }

  let alignedSpan = '';
  if (params.pairedSentenceText && translated) {
    const idx = params.pairedSentenceText.toLowerCase().indexOf(translated.toLowerCase());
    if (idx !== -1) {
      alignedSpan = params.pairedSentenceText.slice(idx, idx + translated.length);
    }
  }
  const speakText = isZh ? alignedSpan || translated || params.selectedText : params.selectedText;

  return {
    word: params.selectedText,
    alignedSpan: alignedSpan || translated,
    phonetic,
    partOfSpeech: partOfSpeech || (usedProvider === 'bing' ? '免 Key 必应释义' : '免 Key 词典释义'),
    contextualMeaning: translated ? `对应核心释义：${translated}` : params.selectedText,
    nuance:
      nuance ||
      '当前为免配置免费词典精简模式；在设置中填入 DeepSeek / Gemini / Qwen 密钥后即可解锁 AI 深度语境辨析与地道例句。',
    examples: [],
    speakText,
    speakLang: detectLanguageCode(speakText),
    provider: usedProvider,
    model: usedModel,
  };
}

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
  },
});

class LruCache<T> {
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly map = new Map<string, { value: T; expiresAt: number }>();

  constructor(maxEntries: number, ttlMs = 0) {
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (this.ttlMs > 0 && Date.now() > entry.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, {
      value,
      expiresAt: this.ttlMs > 0 ? Date.now() + this.ttlMs : 0,
    });
    if (this.map.size > this.maxEntries) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) this.map.delete(oldestKey);
    }
  }
}

interface CachedTranslationPayload {
  translatedText: string;
  sourceLang: string;
  targetLang: string;
  provider: ServerProvider;
  model: string;
  fallbackFrom?: string;
  fallbackNotice?: string;
}

interface WordMorphemePartPayload {
  part: string;
  kind: 'prefix' | 'root' | 'suffix';
  meaning: string;
}

interface WordCognatePayload {
  word: string;
  gloss: string;
}

interface WordEtymologyPayload {
  hasEtymology: boolean;
  summary: string;
  parts: WordMorphemePartPayload[];
  mnemonic: string;
  cognates: WordCognatePayload[];
  source?: 'ai' | 'local';
}

interface DeepExplainPayload {
  word: string;
  alignedSpan: string;
  phonetic: string;
  phoneticUk?: string;
  phoneticUs?: string;
  lookupWord?: string;
  etymologyEligible?: boolean;
  etymology?: WordEtymologyPayload | null;
  partOfSpeech: string;
  contextualMeaning: string;
  nuance: string;
  examples: Array<{ en: string; zh: string }>;
  speakText: string;
  speakLang: string;
  provider: ServerProvider;
  model: string;
}

const explainCache = new LruCache<DeepExplainPayload>(80, 30 * 60_000);
const inFlightExplain = new Map<string, Promise<DeepExplainPayload>>();
interface WordDictionaryMeta {
  phoneticUk: string;
  phoneticUs: string;
  quickTranslation: string;
  exampleSentence: string;
  exampleSentenceZh: string;
}

const wordPhoneticCache = new LruCache<WordDictionaryMeta>(600, 24 * 60 * 60_000);
const inFlightWordPhonetic = new Map<string, Promise<WordDictionaryMeta>>();
const wordEtymologyCache = new LruCache<WordEtymologyPayload>(400, 24 * 60 * 60_000);
const inFlightWordEtymology = new Map<string, Promise<WordEtymologyPayload>>();

function extractLookupEnglishWordServer(raw: string): string | null {
  if (!raw) return null;
  const cleaned = raw
    .trim()
    .replace(/^[\s"'“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'“”‘’()[\]{}<>,.;:!?—–·]+$/g, '');
  if (!cleaned || /\s/.test(cleaned)) return null;
  if (!/^[A-Za-z][A-Za-z'-]{1,34}$/.test(cleaned)) return null;
  return cleaned;
}

function isWordEtymologyEligibleServer(word: string | null | undefined): boolean {
  if (!word) return false;
  if (word.length < 3) return false;
  if (/^[A-Z]{2,6}$/.test(word)) return false;
  return true;
}

function normalizePhoneticSlash(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const firstVariant = raw.split(/[;,|]/)[0]?.trim() || '';
  const inner = firstVariant.replace(/^\/+|\/+$/g, '').replace(/^\[+|\]+$/g, '').trim();
  if (!inner || inner.length > 48) return '';
  return `/${inner}/`;
}

async function fetchDualPhonetics(word: string): Promise<WordDictionaryMeta> {
  const key = word.trim().replace(/\s+/g, ' ').toLowerCase();
  const cached = wordPhoneticCache.get(key);
  if (cached) return cached;
  const existing = inFlightWordPhonetic.get(key);
  if (existing) return existing;

  const task = (async () => {
    let phoneticUk = '';
    let phoneticUs = '';
    let quickTranslation = '';
    let exampleSentence = '';
    let exampleSentenceZh = '';

    // 1. Primary: Youdao public dictionary JSON API (supports both single words & English phrases, 0 key, 0 AI tokens)
    try {
      const ydUrl = `https://dict.youdao.com/jsonapi_s?doctype=json&jsonversion=4&q=${encodeURIComponent(key)}&le=en`;
      const resp = await fetchWithTimeout(
        ydUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'application/json',
            'User-Agent': 'Mozilla/5.0 (compatible; LuminaTranslate/1.6)',
          },
        },
        2800,
      );
      if (resp.ok) {
        const data = (await resp.json()) as {
          ec?: {
            word?:
              | {
                  ukphone?: string;
                  usphone?: string;
                  phone?: string;
                  trs?: Array<{
                    pos?: string;
                    tran?: string;
                    tr?: Array<{ l?: { i?: string[] } }>;
                  }>;
                }
              | Array<{
                  ukphone?: string;
                  usphone?: string;
                  phone?: string;
                  trs?: Array<{
                    pos?: string;
                    tran?: string;
                    tr?: Array<{ l?: { i?: string[] } }>;
                  }>;
                }>;
          };
          simple?: { word?: Array<{ ukphone?: string; usphone?: string; phone?: string }> };
          blng_sents_part?: {
            'sentence-pair'?: Array<{
              sentence?: string;
              'sentence-eng'?: string;
              'sentence-translation'?: string;
            }>;
          };
        };
        const ecWordRaw = data?.ec?.word;
        const ecWord = Array.isArray(ecWordRaw) ? ecWordRaw[0] : ecWordRaw;
        const simpleWord = Array.isArray(data?.simple?.word) ? data.simple.word[0] : undefined;
        phoneticUk = normalizePhoneticSlash(ecWord?.ukphone || simpleWord?.ukphone || ecWord?.phone || '');
        phoneticUs = normalizePhoneticSlash(ecWord?.usphone || simpleWord?.usphone || ecWord?.phone || '');

        if (Array.isArray(ecWord?.trs)) {
          const defs: string[] = [];
          for (const item of ecWord.trs.slice(0, 2)) {
            if (item?.tran) {
              const pos = item.pos ? `${item.pos} ` : '';
              defs.push(`${pos}${item.tran}`.trim());
            } else if (Array.isArray(item?.tr)) {
              const txt = item.tr[0]?.l?.i?.[0];
              if (txt) defs.push(String(txt).trim());
            }
          }
          quickTranslation = defs.filter(Boolean).join('；').slice(0, 240);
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
      // fall through to secondary dictionary
    }

    // 2. Secondary fallback: Free Dictionary API (single English words only)
    if (!/\s/.test(key) && (!phoneticUk || !phoneticUs || !exampleSentence)) {
      try {
        const dictUrl = `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`;
        const resp = await fetchWithTimeout(dictUrl, { method: 'GET', headers: { Accept: 'application/json' } }, 2800);
        if (resp.ok) {
          const entries = (await resp.json()) as Array<{
            phonetic?: string;
            phonetics?: Array<{ text?: string; audio?: string }>;
            meanings?: Array<{ definitions?: Array<{ example?: string }> }>;
          }>;
          const first = Array.isArray(entries) ? entries[0] : undefined;
          const list = Array.isArray(first?.phonetics) ? first.phonetics : [];
          for (const p of list) {
            const norm = normalizePhoneticSlash(p?.text);
            if (!norm) continue;
            const audio = String(p?.audio || '').toLowerCase();
            if (!phoneticUk && (audio.includes('-uk') || audio.includes('-gb'))) {
              phoneticUk = norm;
            } else if (!phoneticUs && audio.includes('-us')) {
              phoneticUs = norm;
            }
          }
          const generic = normalizePhoneticSlash(first?.phonetic || list.find((p) => p?.text)?.text || '');
          if (!phoneticUk && generic) phoneticUk = generic;
          if (!phoneticUs && generic) phoneticUs = generic;

          if (!exampleSentence && Array.isArray(entries)) {
            outer: for (const entry of entries) {
              for (const m of entry?.meanings || []) {
                for (const d of m?.definitions || []) {
                  if (d?.example && String(d.example).trim().length > 10) {
                    exampleSentence = String(d.example).replace(/\s+/g, ' ').trim().slice(0, 260);
                    break outer;
                  }
                }
              }
            }
          }
        }
      } catch {
        // silent fallback
      }
    }

    if (phoneticUk && !phoneticUs) phoneticUs = phoneticUk;
    if (phoneticUs && !phoneticUk) phoneticUk = phoneticUs;

    const result: WordDictionaryMeta = {
      phoneticUk,
      phoneticUs,
      quickTranslation,
      exampleSentence,
      exampleSentenceZh,
    };
    if (phoneticUk || phoneticUs || quickTranslation || exampleSentence || exampleSentenceZh) {
      wordPhoneticCache.set(key, result);
    }
    return result;
  })();

  inFlightWordPhonetic.set(key, task);
  try {
    return await task;
  } finally {
    inFlightWordPhonetic.delete(key);
  }
}

const OFFLINE_PREFIXES: ReadonlyArray<{ affix: string; meaning: string }> = [
  { affix: 'counter', meaning: '反、相对' },
  { affix: 'inter', meaning: '在……之间、相互' },
  { affix: 'trans', meaning: '跨越、转换' },
  { affix: 'super', meaning: '超、在……之上' },
  { affix: 'under', meaning: '在……之下、不足' },
  { affix: 'micro', meaning: '微小' },
  { affix: 'macro', meaning: '宏观、大' },
  { affix: 'multi', meaning: '多' },
  { affix: 'extra', meaning: '超出、额外' },
  { affix: 'hyper', meaning: '过度、超' },
  { affix: 'infra', meaning: '在……之下' },
  { affix: 'intra', meaning: '在……之内' },
  { affix: 'anti', meaning: '反、抗' },
  { affix: 'auto', meaning: '自动、自身' },
  { affix: 'over', meaning: '过度、在……上' },
  { affix: 'post', meaning: '在……之后' },
  { affix: 'semi', meaning: '半' },
  { affix: 'tele', meaning: '远距离' },
  { affix: 'mono', meaning: '单一' },
  { affix: 'poly', meaning: '多' },
  { affix: 'fore', meaning: '预先、在前' },
  { affix: 'sub', meaning: '在……之下、次级' },
  { affix: 'pre', meaning: '预先、在……之前' },
  { affix: 'pro', meaning: '向前、支持' },
  { affix: 'per', meaning: '贯穿、彻底' },
  { affix: 'dis', meaning: '否定、分离' },
  { affix: 'mis', meaning: '错误' },
  { affix: 'non', meaning: '非、无' },
  { affix: 'out', meaning: '超出、向外' },
  { affix: 'con', meaning: '共同、加强' },
  { affix: 'com', meaning: '共同、加强' },
  { affix: 'col', meaning: '共同' },
  { affix: 'sym', meaning: '共同、相同' },
  { affix: 'syn', meaning: '共同、同步' },
  { affix: 'bio', meaning: '生命' },
  { affix: 're', meaning: '再、回' },
  { affix: 'un', meaning: '不、相反' },
  { affix: 'de', meaning: '向下、去除' },
  { affix: 'ex', meaning: '向外、前任' },
  { affix: 'in', meaning: '向内、否定' },
  { affix: 'im', meaning: '向内、否定' },
  { affix: 'co', meaning: '共同' },
];

const OFFLINE_SUFFIXES: ReadonlyArray<{ affix: string; meaning: string }> = [
  { affix: 'ation', meaning: '名词后缀（过程/状态）' },
  { affix: 'ition', meaning: '名词后缀（行为/结果）' },
  { affix: 'ment', meaning: '名词后缀（行为/结果）' },
  { affix: 'ness', meaning: '名词后缀（性质/状态）' },
  { affix: 'tion', meaning: '名词后缀（动作/状态）' },
  { affix: 'sion', meaning: '名词后缀（动作/状态）' },
  { affix: 'able', meaning: '形容词后缀（可……的）' },
  { affix: 'ible', meaning: '形容词后缀（可……的）' },
  { affix: 'ious', meaning: '形容词后缀（充满……的）' },
  { affix: 'eous', meaning: '形容词后缀（具有……性质）' },
  { affix: 'less', meaning: '形容词后缀（无……的）' },
  { affix: 'ical', meaning: '形容词后缀（……学的）' },
  { affix: 'ance', meaning: '名词后缀（状态/性质）' },
  { affix: 'ence', meaning: '名词后缀（状态/性质）' },
  { affix: 'ship', meaning: '名词后缀（关系/身份）' },
  { affix: 'ward', meaning: '方向副词/形容词后缀' },
  { affix: 'ity', meaning: '名词后缀（性质）' },
  { affix: 'ial', meaning: '形容词后缀（属于……的）' },
  { affix: 'ive', meaning: '形容词后缀（具有……倾向）' },
  { affix: 'ous', meaning: '形容词后缀（……的）' },
  { affix: 'ful', meaning: '形容词后缀（充满……的）' },
  { affix: 'ize', meaning: '动词后缀（使……化）' },
  { affix: 'ise', meaning: '动词后缀（使……化）' },
  { affix: 'ify', meaning: '动词后缀（使成为）' },
  { affix: 'ate', meaning: '动词/形容词后缀' },
  { affix: 'ist', meaning: '名词后缀（……者）' },
  { affix: 'ism', meaning: '名词后缀（主义/现象）' },
  { affix: 'ant', meaning: '形容词/名词后缀' },
  { affix: 'ent', meaning: '形容词/名词后缀' },
  { affix: 'ary', meaning: '形容词/名词后缀' },
  { affix: 'ory', meaning: '形容词/名词后缀' },
  { affix: 'al', meaning: '形容词/名词后缀' },
  { affix: 'ic', meaning: '形容词后缀' },
  { affix: 'er', meaning: '名词后缀（人/物）' },
  { affix: 'or', meaning: '名词后缀（人/物）' },
  { affix: 'ly', meaning: '副词后缀（……地）' },
];

const OFFLINE_ROOTS: ReadonlyArray<{
  patterns: string[];
  label: string;
  meaning: string;
  cognates: Array<{ word: string; gloss: string }>;
}> = [
  {
    patterns: ['stant', 'stat', 'sist', 'stan'],
    label: 'stant / sta',
    meaning: '站立、确立',
    cognates: [
      { word: 'substance', gloss: '实质、物质' },
      { word: 'constant', gloss: '恒定的' },
      { word: 'distant', gloss: '遥远的' },
    ],
  },
  {
    patterns: ['struct'],
    label: 'struct',
    meaning: '建造、构筑',
    cognates: [
      { word: 'structure', gloss: '结构' },
      { word: 'construct', gloss: '构建' },
      { word: 'infrastructure', gloss: '基础设施' },
    ],
  },
  {
    patterns: ['spect', 'spic'],
    label: 'spect',
    meaning: '看、观察',
    cognates: [
      { word: 'perspective', gloss: '视角' },
      { word: 'inspect', gloss: '检查' },
      { word: 'respect', gloss: '尊重' },
    ],
  },
  {
    patterns: ['tract'],
    label: 'tract',
    meaning: '拉、牵引',
    cognates: [
      { word: 'abstract', gloss: '抽象的' },
      { word: 'extract', gloss: '提取' },
      { word: 'contract', gloss: '契约、收缩' },
    ],
  },
  {
    patterns: ['duct', 'duc'],
    label: 'duc / duct',
    meaning: '引导、带来',
    cognates: [
      { word: 'introduce', gloss: '引入' },
      { word: 'conduct', gloss: '传导、执行' },
      { word: 'deduce', gloss: '推断' },
    ],
  },
  {
    patterns: ['port'],
    label: 'port',
    meaning: '搬运、携带',
    cognates: [
      { word: 'transport', gloss: '运输' },
      { word: 'portable', gloss: '便携的' },
      { word: 'export', gloss: '导出、出口' },
    ],
  },
  {
    patterns: ['ject'],
    label: 'ject',
    meaning: '投掷、发射',
    cognates: [
      { word: 'project', gloss: '投射、项目' },
      { word: 'inject', gloss: '注入' },
      { word: 'reject', gloss: '拒绝' },
    ],
  },
  {
    patterns: ['mit', 'miss'],
    label: 'mit / miss',
    meaning: '发送、派出',
    cognates: [
      { word: 'transmit', gloss: '传输' },
      { word: 'submit', gloss: '提交' },
      { word: 'permission', gloss: '许可' },
    ],
  },
  {
    patterns: ['form'],
    label: 'form',
    meaning: '形状、形成',
    cognates: [
      { word: 'transform', gloss: '转换' },
      { word: 'perform', gloss: '执行、表现' },
      { word: 'inform', gloss: '通知' },
    ],
  },
  {
    patterns: ['cept', 'cap', 'cip'],
    label: 'cept / cap',
    meaning: '拿、抓取、领会',
    cognates: [
      { word: 'concept', gloss: '概念' },
      { word: 'perceive', gloss: '感知' },
      { word: 'capture', gloss: '捕获' },
    ],
  },
  {
    patterns: ['vers', 'vert'],
    label: 'vers / vert',
    meaning: '转、改变方向',
    cognates: [
      { word: 'convert', gloss: '转换' },
      { word: 'reverse', gloss: '反转' },
      { word: 'diverse', gloss: '多样的' },
    ],
  },
  {
    patterns: ['press'],
    label: 'press',
    meaning: '压、按',
    cognates: [
      { word: 'compress', gloss: '压缩' },
      { word: 'express', gloss: '表达' },
      { word: 'impress', gloss: '留下印象' },
    ],
  },
  {
    patterns: ['scrib', 'script'],
    label: 'scrib / script',
    meaning: '写、记录',
    cognates: [
      { word: 'describe', gloss: '描述' },
      { word: 'subscribe', gloss: '订阅' },
      { word: 'transcript', gloss: '文字稿' },
    ],
  },
  {
    patterns: ['dict'],
    label: 'dict',
    meaning: '说、断言',
    cognates: [
      { word: 'predict', gloss: '预测' },
      { word: 'contradict', gloss: '矛盾' },
      { word: 'verdict', gloss: '裁决' },
    ],
  },
  {
    patterns: ['vis', 'vid'],
    label: 'vis / vid',
    meaning: '看、可见',
    cognates: [
      { word: 'visual', gloss: '视觉的' },
      { word: 'visible', gloss: '可见的' },
      { word: 'evidence', gloss: '证据' },
    ],
  },
  {
    patterns: ['fer'],
    label: 'fer',
    meaning: '带来、承载',
    cognates: [
      { word: 'transfer', gloss: '转移' },
      { word: 'prefer', gloss: '偏好' },
      { word: 'infer', gloss: '推断' },
    ],
  },
  {
    patterns: ['pos', 'pon'],
    label: 'pos / pon',
    meaning: '放置',
    cognates: [
      { word: 'compose', gloss: '组成' },
      { word: 'expose', gloss: '暴露' },
      { word: 'component', gloss: '组件' },
    ],
  },
  {
    patterns: ['tain', 'ten', 'tin'],
    label: 'tain / ten',
    meaning: '握住、保持',
    cognates: [
      { word: 'contain', gloss: '包含' },
      { word: 'maintain', gloss: '维持' },
      { word: 'retain', gloss: '保留' },
    ],
  },
  {
    patterns: ['fact', 'fect', 'fic'],
    label: 'fact / fect',
    meaning: '做、制造',
    cognates: [
      { word: 'effective', gloss: '有效的' },
      { word: 'artifact', gloss: '制品' },
      { word: 'efficient', gloss: '高效的' },
    ],
  },
  {
    patterns: ['grad', 'gress'],
    label: 'grad / gress',
    meaning: '步、走',
    cognates: [
      { word: 'progress', gloss: '进展' },
      { word: 'upgrade', gloss: '升级' },
      { word: 'gradual', gloss: '渐进的' },
    ],
  },
  {
    patterns: ['graph', 'gram'],
    label: 'graph / gram',
    meaning: '写、画、记录',
    cognates: [
      { word: 'paragraph', gloss: '段落' },
      { word: 'diagram', gloss: '图表' },
      { word: 'typography', gloss: '排版' },
    ],
  },
  {
    patterns: ['chron'],
    label: 'chron',
    meaning: '时间',
    cognates: [
      { word: 'synchronous', gloss: '同步的' },
      { word: 'chronic', gloss: '长期的' },
      { word: 'chronology', gloss: '时间线' },
    ],
  },
  {
    patterns: ['rupt'],
    label: 'rupt',
    meaning: '破、断裂',
    cognates: [
      { word: 'interrupt', gloss: '打断' },
      { word: 'disrupt', gloss: '颠覆、扰乱' },
      { word: 'corrupt', gloss: '损坏' },
    ],
  },
  {
    patterns: ['solv', 'solut'],
    label: 'solv / solut',
    meaning: '松开、解决',
    cognates: [
      { word: 'resolve', gloss: '解析、解决' },
      { word: 'solution', gloss: '方案' },
      { word: 'absolute', gloss: '绝对的' },
    ],
  },
];

function splitBasicSyllables(word: string): string {
  const lower = word.toLowerCase();
  if (lower.length <= 4) return lower;
  const parts = lower.match(/[^aeiouy]*[aeiouy]+(?:[^aeiouy](?![aeiouy]))?/gi);
  if (!parts || parts.length <= 1) return lower;
  return parts.join('·');
}

function analyzeOfflineEtymology(word: string): WordEtymologyPayload {
  const lower = word.toLowerCase();
  if (!isWordEtymologyEligibleServer(word) || lower.length < 3) {
    return { hasEtymology: false, summary: '', parts: [], mnemonic: '', cognates: [], source: 'local' };
  }

  let stem = lower;
  let matchedPrefix: { affix: string; meaning: string } | null = null;
  let matchedSuffix: { affix: string; meaning: string } | null = null;

  for (const p of OFFLINE_PREFIXES) {
    if (stem.startsWith(p.affix) && stem.length - p.affix.length >= 3) {
      matchedPrefix = p;
      stem = stem.slice(p.affix.length);
      break;
    }
  }

  for (const s of OFFLINE_SUFFIXES) {
    if (stem.endsWith(s.affix) && stem.length - s.affix.length >= 3) {
      matchedSuffix = s;
      stem = stem.slice(0, stem.length - s.affix.length);
      break;
    }
  }

  const matchedRoot = OFFLINE_ROOTS.find((r) => r.patterns.some((pat) => stem.includes(pat) || lower.includes(pat)));
  const parts: WordMorphemePartPayload[] = [];
  if (matchedPrefix) {
    parts.push({ part: `${matchedPrefix.affix}-`, kind: 'prefix', meaning: matchedPrefix.meaning });
  }
  if (matchedRoot) {
    parts.push({ part: stem || matchedRoot.label, kind: 'root', meaning: matchedRoot.meaning });
  } else if (matchedPrefix || matchedSuffix) {
    parts.push({ part: stem, kind: 'root', meaning: '核心词干' });
  }
  if (matchedSuffix) {
    parts.push({ part: `-${matchedSuffix.affix}`, kind: 'suffix', meaning: matchedSuffix.meaning });
  }

  if (parts.length < 2 && !matchedRoot) {
    const syllables = splitBasicSyllables(lower);
    return {
      hasEtymology: true,
      summary: syllables,
      parts: [{ part: lower, kind: 'root', meaning: '基础词根' }],
      mnemonic: `基础独立词根「${lower}」${syllables !== lower ? `（按音节切分：${syllables}）` : ''}，建议结合读音节奏与语境例句整体记忆。`,
      cognates: [],
      source: 'local',
    };
  }

  const summary = parts.map((p) => p.part).join(' + ');
  const mnemonic = matchedRoot
    ? `围绕核心词根「${matchedRoot.label}（${matchedRoot.meaning}）」${matchedPrefix ? `加上前缀 ${matchedPrefix.affix}-（${matchedPrefix.meaning}）` : ''}${matchedSuffix ? `与后缀 -${matchedSuffix.affix}` : ''}构词理解更牢。`
    : `拆分为「${parts.map((p) => `${p.part}（${p.meaning}）`).join(' + ')}」，按词缀方向记忆词义。`;
  const cognates = (matchedRoot?.cognates || []).filter((c) => c.word.toLowerCase() !== lower).slice(0, 3);

  return {
    hasEtymology: true,
    summary,
    parts,
    mnemonic,
    cognates,
    source: 'local',
  };
}

function sanitizeEtymologyPayload(
  raw: unknown,
  currentWord: string,
  source: 'ai' | 'local' = 'ai',
): WordEtymologyPayload {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawParts = Array.isArray(obj.parts) ? obj.parts : [];
  const parts: WordMorphemePartPayload[] = rawParts
    .slice(0, 5)
    .map((item) => {
      const p = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      const kindRaw = String(p.kind || '').toLowerCase();
      const kind: 'prefix' | 'root' | 'suffix' =
        kindRaw === 'prefix' ? 'prefix' : kindRaw === 'suffix' ? 'suffix' : 'root';
      return {
        part: typeof p.part === 'string' ? p.part.trim().slice(0, 24) : '',
        kind,
        meaning: typeof p.meaning === 'string' ? p.meaning.trim().slice(0, 28) : '',
      };
    })
    .filter((p) => p.part);

  const curLower = currentWord.toLowerCase();
  const rawCognates = Array.isArray(obj.cognates) ? obj.cognates : [];
  const seen = new Set<string>([curLower]);
  const cognates: WordCognatePayload[] = [];
  for (const item of rawCognates) {
    if (cognates.length >= 4) break;
    const c = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
    const w = extractLookupEnglishWordServer(typeof c.word === 'string' ? c.word : '');
    if (!w || seen.has(w.toLowerCase())) continue;
    seen.add(w.toLowerCase());
    cognates.push({
      word: w,
      gloss: typeof c.gloss === 'string' ? c.gloss.trim().slice(0, 20) : '',
    });
  }

  const mnemonic = typeof obj.mnemonic === 'string' ? obj.mnemonic.trim().slice(0, 120) : '';
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim()
      ? obj.summary.trim().slice(0, 64)
      : parts.map((p) => p.part).join(' + ');
  const hasExplicitFalse = obj.hasEtymology === false;
  const hasEtymology = !hasExplicitFalse && (parts.length > 0 || Boolean(mnemonic));

  return {
    hasEtymology,
    summary: hasEtymology ? summary : '',
    parts: hasEtymology ? parts : [],
    mnemonic: hasEtymology ? mnemonic : '',
    cognates: hasEtymology ? cognates : [],
    source,
  };
}

const SERVER_LLM_PRIORITY = ['deepseek', 'gemini', 'qwen'] as const;
type ServerLlmProvider = (typeof SERVER_LLM_PRIORITY)[number];

function hasServerLlmKey(provider: ServerLlmProvider): boolean {
  if (provider === 'deepseek') return Boolean(process.env.DEEPSEEK_API_KEY?.trim());
  if (provider === 'gemini') return Boolean(process.env.GEMINI_API_KEY?.trim());
  return Boolean(process.env.QWEN_API_KEY?.trim());
}

function pickAvailableServerLlm(requestedProvider: ServerProvider): ServerLlmProvider | null {
  if (
    (requestedProvider === 'deepseek' || requestedProvider === 'gemini' || requestedProvider === 'qwen') &&
    hasServerLlmKey(requestedProvider)
  ) {
    return requestedProvider;
  }
  for (const candidate of SERVER_LLM_PRIORITY) {
    if (hasServerLlmKey(candidate)) return candidate;
  }
  return null;
}

async function fetchWordEtymology(params: {
  word: string;
  requestedProvider: ServerProvider;
  model?: unknown;
  endpoint?: unknown;
}): Promise<WordEtymologyPayload> {
  const key = params.word.toLowerCase();
  const cached = wordEtymologyCache.get(key);
  if (cached) return cached;
  const existing = inFlightWordEtymology.get(key);
  if (existing) return existing;

  const task = (async (): Promise<WordEtymologyPayload> => {
    if (!isWordEtymologyEligibleServer(params.word)) {
      const empty: WordEtymologyPayload = { hasEtymology: false, summary: '', parts: [], mnemonic: '', cognates: [], source: 'local' };
      wordEtymologyCache.set(key, empty);
      return empty;
    }

    const llmProvider = pickAvailableServerLlm(params.requestedProvider);
    if (!llmProvider) {
      const local = analyzeOfflineEtymology(params.word);
      wordEtymologyCache.set(key, local);
      return local;
    }

    const sanitizedModel =
      llmProvider === 'gemini'
        ? sanitizeModelId('gemini', llmProvider === params.requestedProvider ? params.model : undefined, 'gemini-3.1-flash-lite')
        : llmProvider === 'deepseek'
          ? sanitizeModelId('deepseek', llmProvider === params.requestedProvider ? params.model : undefined, 'deepseek-flash')
          : sanitizeModelId('qwen', llmProvider === params.requestedProvider ? params.model : undefined, 'qwen3.8-flash');
    const endpointCheck =
      llmProvider === 'gemini'
        ? null
        : resolveSafeServerEndpoint(
            llmProvider,
            llmProvider === params.requestedProvider ? params.endpoint : undefined,
          );

    const systemContent = [
      '你是英语词源与词根词缀专家。给定一个英文单词，请用极简 JSON 输出词根词缀拆解与记忆法（严格仅输出 JSON，禁止 Markdown 围栏）：',
      '{',
      '  "hasEtymology": true,',
      '  "summary": "如 sub- + stant + -ial",',
      '  "parts": [{"part":"sub-","kind":"prefix","meaning":"在下面"},{"part":"stant","kind":"root","meaning":"站立"},{"part":"-ial","kind":"suffix","meaning":"形容词后缀"}],',
      '  "mnemonic": "1句凝练直观的词根联想记忆法（不超过45字）",',
      '  "cognates": [{"word":"substance","gloss":"实质"},{"word":"constant","gloss":"恒定的"},{"word":"distant","gloss":"遥远的"}]',
      '}',
      '规则：若该词为无明显词根词缀拆解的极简基础词/专有名词，请将 hasEtymology 设为 false 并留空其余数组；绝不编造虚假词源；cognates 最多 3 个且不得包含原词。',
    ].join('\n');

    try {
      const completion = await runLlmRawCompletion({
        provider: llmProvider,
        model: sanitizedModel,
        endpointUrl: endpointCheck?.ok ? endpointCheck.url : '',
        systemContent,
        userContent: params.word,
        deepseekThinking: 'disabled',
        qwenThinking: 'disabled',
        targetLang: 'zh-CN',
      });
      const parsed = extractJsonObjectFromLlm(completion.text);
      const sanitized = parsed ? sanitizeEtymologyPayload(parsed, params.word, 'ai') : analyzeOfflineEtymology(params.word);
      wordEtymologyCache.set(key, sanitized);
      return sanitized;
    } catch {
      const local = analyzeOfflineEtymology(params.word);
      wordEtymologyCache.set(key, local);
      return local;
    }
  })();

  inFlightWordEtymology.set(key, task);
  try {
    return await task;
  } finally {
    inFlightWordEtymology.delete(key);
  }
}

function extractJsonArrayFromLlm(raw: string): Array<{ id?: string; t?: string; translation?: string }> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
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

function extractJsonObjectFromLlm(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, '').replace(/```/g, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function runLlmRawCompletion(params: {
  provider: 'gemini' | 'deepseek' | 'qwen';
  model: string;
  endpointUrl: string;
  systemContent: string;
  userContent: string;
  deepseekThinking: 'disabled' | 'low' | 'high' | 'max';
  qwenThinking: 'disabled' | 'enabled';
  targetLang: string;
}): Promise<{ text: string; usedModel: string }> {
  if (params.provider === 'gemini') {
    const requestedModel = params.model.replace(/:medium$/, '');
    const candidates = [
      requestedModel,
      ...['gemini-3.1-flash-lite', 'gemini-2.5-flash', 'gemini-4-hydrogen'].filter((m) => m !== requestedModel),
    ];
    let lastError: unknown = null;
    for (const candidate of candidates) {
      try {
        const config: { systemInstruction: string; thinkingConfig?: { thinkingLevel: ThinkingLevel } } = {
          systemInstruction: params.systemContent,
        };
        if (candidate === 'gemini-3.1-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        } else if (candidate === 'gemini-4-hydrogen') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
        }
        let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
        let response;
        try {
          response = await Promise.race([
            ai.models.generateContent({
              model: candidate,
              contents: params.userContent,
              config,
            }),
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(() => reject(new Error('Gemini 请求超时 (503)')), 12_000);
            }),
          ]);
        } finally {
          if (timeoutHandle !== null) clearTimeout(timeoutHandle);
        }
        const text = (response.text ?? '').trim();
        if (text) return { text, usedModel: candidate };
      } catch (err) {
        lastError = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (!/503|429|404|UNAVAILABLE|NOT_FOUND|RESOURCE_EXHAUSTED|high demand|超时/i.test(msg)) throw err;
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    throw lastError instanceof Error ? lastError : new Error('Gemini 响应失败，请稍后重试。');
  }

  if (params.provider === 'deepseek') {
    const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
    if (!apiKey) {
      throw Object.assign(new Error('当前网页预览未配置 DEEPSEEK_API_KEY。'), { statusCode: 424, missingEnv: 'DEEPSEEK_API_KEY' });
    }
    const upstream = await fetchWithTimeout(params.endpointUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(
        buildDeepSeekPayload({
          model: params.model,
          thinkingMode: params.deepseekThinking,
          systemContent: params.systemContent,
          userContent: params.userContent,
        }),
      ),
    });
    if (!upstream.ok) {
      throw Object.assign(new Error(`DeepSeek 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
    }
    const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = data?.choices?.[0]?.message?.content?.trim() ?? '';
    return { text, usedModel: params.model };
  }

  const apiKey = process.env.QWEN_API_KEY?.trim();
  if (!apiKey) {
    throw Object.assign(new Error('当前网页预览未配置 QWEN_API_KEY。'), { statusCode: 424, missingEnv: 'QWEN_API_KEY' });
  }
  const effectiveModel = /^qwen-mt/i.test(params.model) ? 'qwen3.8-flash' : params.model;
  const upstream = await fetchWithTimeout(params.endpointUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(
      buildQwenPayload({
        model: effectiveModel,
        thinkingMode: params.qwenThinking,
        systemContent: params.systemContent,
        userContent: params.userContent,
        targetLang: params.targetLang,
      }),
    ),
  });
  if (!upstream.ok) {
    throw Object.assign(new Error(`Qwen 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
  }
  const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
  const text = data?.choices?.[0]?.message?.content?.trim() ?? '';
  return { text, usedModel: effectiveModel };
}

interface CachedTtsPayload {
  audioContent: string;
  mimeType: string;
  engine: string;
  voiceName: string;
  model?: string;
  bilingualStitched?: boolean;
  segmentCount?: number;
}

const translateCache = new LruCache<CachedTranslationPayload>(100, 15 * 60 * 1000);
const ttsCache = new LruCache<CachedTtsPayload>(50, 30 * 60 * 1000);
const inFlightTranslate = new Map<string, Promise<CachedTranslationPayload>>();
const inFlightTts = new Map<string, Promise<CachedTtsPayload>>();

function ensureWavBase64(base64Data: string, mimeType?: string): string {
  const raw = Buffer.from(base64Data, 'base64');
  // Gemini 3.8 TTS returns a complete RIFF/WAVE file; return untouched to avoid double-wrapping
  if (raw.length >= 12 && raw[0] === 0x52 && raw[1] === 0x49 && raw[2] === 0x46 && raw[3] === 0x46) {
    return base64Data;
  }
  const rateMatch = /rate=(\d+)/i.exec(String(mimeType || ''));
  const sampleRate = rateMatch ? Math.min(48000, Math.max(8000, Number(rateMatch[1]) || 24000)) : 24000;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + raw.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(raw.length, 40);
  return Buffer.concat([header, raw]).toString('base64');
}

let cachedServerGcpToken: { accessToken: string; expiresAt: number; clientEmail: string } = {
  accessToken: '',
  expiresAt: 0,
  clientEmail: '',
};

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf-8') : input;
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function getServerGcpAccessToken(saJsonRaw: string): Promise<string | null> {
  try {
    const sa = JSON.parse(saJsonRaw) as { client_email?: string; private_key?: string };
    if (!sa?.client_email || !sa?.private_key) return null;

    if (
      cachedServerGcpToken.accessToken &&
      cachedServerGcpToken.clientEmail === sa.client_email &&
      Date.now() < cachedServerGcpToken.expiresAt - 60_000
    ) {
      return cachedServerGcpToken.accessToken;
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claimSet = base64Url(
      JSON.stringify({
        iss: sa.client_email,
        scope: 'https://www.googleapis.com/auth/cloud-platform',
        aud: 'https://oauth2.googleapis.com/token',
        iat: nowSec,
        exp: nowSec + 3600,
      }),
    );
    const unsigned = `${header}.${claimSet}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = base64Url(signer.sign(sa.private_key));
    const assertion = `${unsigned}.${signature}`;

    const tokenRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });

    if (!tokenRes.ok) return null;
    const tokenData = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
    if (!tokenData.access_token) return null;

    cachedServerGcpToken = {
      accessToken: tokenData.access_token,
      expiresAt: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
      clientEmail: sa.client_email,
    };
    return cachedServerGcpToken.accessToken;
  } catch {
    return null;
  }
}

function detectLanguageCode(text: string): string {
  return detectDominantLanguage(text);
}

function getTargetLanguageLabel(code: string): string {
  const labels: Record<string, string> = {
    'zh-CN': '简体中文',
    'en-US': 'English',
  };
  return labels[code] ?? '简体中文';
}

function getStyleDirective(style: string): string {
  const map: Record<string, string> = {
    natural: '信达雅，自然流畅，贴合母语表达习惯，杜绝生硬翻译腔。',
    concise: '极简精准，直击核心词义，简短干练。',
    academic: '学术严谨，保留专业术语准确度与严密句式逻辑。',
    business: '地道商务语体，礼貌得体，适合跨国职场沟通。',
  };
  return map[style] ?? map.natural;
}

function buildSystemInstruction(targetLang: string, style: string): string {
  return [
    `你是一位精通多国语言的资深译者。请将用户输入精准翻译为${getTargetLanguageLabel(targetLang)}。`,
    `风格要求：${getStyleDirective(style)}`,
    '严格规则：仅输出译文本身，不要添加任何解释、前缀、引号或额外寒暄。若用户输入为单个英文词或短语，给出最准确贴切的核心中文/目标语释义即可。',
  ].join('\n');
}

// Pure Node PNG generator for crisp Chrome Extension icons (no native deps)
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function generateCrystalIconPng(size: number): Buffer {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const half = (size - 1) / 2;
  const cornerRadius = size * 0.24;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (size * 4 + 1);
    raw[rowOffset] = 0;
    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;
      const dx = Math.abs(x - half) - (half - cornerRadius);
      const dy = Math.abs(y - half) - (half - cornerRadius);
      const dist = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - cornerRadius;

      if (dist > 0.8) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alpha = Math.max(0, Math.min(1, 0.8 - dist));
      const nx = x / size;
      const ny = y / size;

      // Luminous sapphire gradient for extension icon
      let r = 24 + nx * 36 + (1 - ny) * 32;
      let g = 112 + (1 - ny) * 58 + nx * 24;
      let b = 228 + (1 - ny) * 24;

      // Top glass specular sheen
      const sheen = Math.exp(-Math.pow((ny - 0.16) / 0.14, 2)) * 0.42;
      r += (255 - r) * sheen;
      g += (255 - g) * sheen;
      b += (255 - b) * sheen;

      // Minimal centered crystal diamond facet glyph
      const cx = Math.abs(nx - 0.5);
      const cy = Math.abs(ny - 0.5);
      const diamond = cx + cy;
      if (diamond < 0.26) {
        const inner = Math.max(0, Math.min(1, (0.26 - diamond) * 22));
        r = r * (1 - inner) + 255 * inner;
        g = g * (1 - inner) + 255 * inner;
        b = b * (1 - inner) + 255 * inner;
      }

      raw[px] = Math.round(Math.min(255, Math.max(0, r)));
      raw[px + 1] = Math.round(Math.min(255, Math.max(0, g)));
      raw[px + 2] = Math.round(Math.min(255, Math.max(0, b)));
      raw[px + 3] = Math.round(alpha * 255);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', zlib.deflateSync(raw)),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Pre-compute and memoize Chrome extension PNG icons once (0ms icon packaging per ZIP export, stored uncompressed since PNG is already deflated)
const CRYSTAL_ICON_CACHE: Record<16 | 48 | 128, Buffer> = {
  16: generateCrystalIconPng(16),
  48: generateCrystalIconPng(48),
  128: generateCrystalIconPng(128),
};

const CRYSTAL_ICON_ZIP_ENTRIES: PreparedZipEntry[] = [
  prepareZipEntry({ name: 'icons/icon16.png', data: CRYSTAL_ICON_CACHE[16], storeOnly: true }),
  prepareZipEntry({ name: 'icons/icon48.png', data: CRYSTAL_ICON_CACHE[48], storeOnly: true }),
  prepareZipEntry({ name: 'icons/icon128.png', data: CRYSTAL_ICON_CACHE[128], storeOnly: true }),
];

// mtime-validated async extension file cache + pre-compressed ZIP entries (<1ms ZIP builds)
const extensionFileCache = new Map<
  string,
  { mtimeMs: number; content: string; size: number; zipEntry: PreparedZipEntry }
>();

async function readExtensionFileCached(
  name: string,
): Promise<{ name: string; content: string; size: number; zipEntry: PreparedZipEntry }> {
  const resolved = path.resolve(EXTENSION_DIR, name);
  if (!resolved.startsWith(EXTENSION_DIR + path.sep)) {
    throw new Error('Invalid file path');
  }
  const stat = await fs.promises.stat(resolved);
  const cached = extensionFileCache.get(name);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return { name, content: cached.content, size: cached.size, zipEntry: cached.zipEntry };
  }
  const rawBuf = await fs.promises.readFile(resolved);
  const content = rawBuf.toString('utf-8');
  const size = rawBuf.length;
  const zipEntry = prepareZipEntry({ name, data: rawBuf, mtime: stat.mtime });
  extensionFileCache.set(name, { mtimeMs: stat.mtimeMs, content, size, zipEntry });
  return { name, content, size, zipEntry };
}

function mapCloudVoiceToGeminiVoice(cloudVoice: string, _langCode: string): string {
  const v = cloudVoice.toLowerCase();
  if (v.includes('charon') || v.includes('studio-q') || v.includes('neural2-d') || v.includes('neural2-b')) {
    return 'Charon';
  }
  if (v.includes('fenrir') || v.includes('orus') || v.includes('wavenet-c') || v.includes('neural2-c')) {
    return 'Fenrir';
  }
  if (v.includes('puck')) {
    return 'Puck';
  }
  if (v.includes('zephyr') || v.includes('leda') || v.includes('despina')) {
    return 'Zephyr';
  }
  if (v.includes('kore') || v.includes('aoede') || v.includes('callirrhoe') || v.includes('studio-o') || v.includes('wavenet-a') || v.includes('neural2-f')) {
    return 'Kore';
  }
  return 'Kore';
}

async function startServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '6mb' }));
  // Initialize local SQLite ECDICT offline database on startup
  const ecdictDb = getEcdictDb();

  // Lightweight sliding-window rate guard for upstream API routes (generous burst for active readers)
  const apiRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const RATE_WINDOW_MS = 60_000;
  const RATE_MAX_REQUESTS = 180;
  const RATE_LIMITED_PATHS = new Set([
    '/api/translate',
    '/api/translate-batch',
    '/api/explain',
    '/api/tts',
    '/api/test-model',
    '/api/word-insights',
  ]);

  const checkRateLimit = (ip: string): boolean => {
    const now = Date.now();
    if (apiRateBuckets.size > 500) {
      for (const [k, v] of apiRateBuckets) {
        if (now >= v.resetAt) apiRateBuckets.delete(k);
      }
    }
    const bucket = apiRateBuckets.get(ip);
    if (!bucket || now >= bucket.resetAt) {
      apiRateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
      return true;
    }
    if (bucket.count >= RATE_MAX_REQUESTS) return false;
    bucket.count += 1;
    return true;
  };

  // Baseline security headers (iframe-safe) + non-blocking async gzip compression for large JSON API responses
  // (explicitly bypasses binary /api/extension/download to keep Content-Encoding: identity)
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');

    if (req.method === 'POST' && RATE_LIMITED_PATHS.has(req.path)) {
      const clientIp = req.ip || req.socket.remoteAddress || 'local';
      if (!checkRateLimit(clientIp)) {
        return res.status(429).json({ error: '请求过于频繁，请稍候几秒再试。' });
      }
    }

    const acceptEncoding = String(req.headers['accept-encoding'] || '');
    const isBinaryDownload =
      (req.path === '/api/extension/download' || req.path === '/api/vocab/sqlite/download') &&
      req.query.encoding !== 'base64';
    if (!isBinaryDownload && req.path.startsWith('/api/') && /\bgzip\b/i.test(acceptEncoding)) {
      const origJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        if (res.headersSent) return res;
        const jsonBuf = Buffer.from(JSON.stringify(body), 'utf-8');
        if (jsonBuf.length < 1024) {
          return origJson(body);
        }
        zlib.gzip(jsonBuf, { level: 4 }, (err, gz) => {
          if (res.headersSent) return;
          if (err) {
            origJson(body);
            return;
          }
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(gz.length));
          res.send(gz);
        });
        return res;
      }) as typeof res.json;
    }
    next();
  });

  // Pre-warm vendor ZIP entries in background so first extension download completes in ~2ms
  void getVendorPreparedZipEntries().catch(() => {});

  app.get('/api/capabilities', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json({
      gemini: Boolean(process.env.GEMINI_API_KEY),
      deepseek: Boolean(process.env.DEEPSEEK_API_KEY),
      qwen: Boolean(process.env.QWEN_API_KEY),
      youdao: Boolean(process.env.YOUDAO_APP_KEY?.trim() && process.env.YOUDAO_APP_SECRET?.trim()),
      bing: true,
      google: true,
      googleCloudTts: Boolean(
        process.env.GOOGLE_CLOUD_TTS_SERVICE_ACCOUNT_JSON?.trim() || process.env.GOOGLE_CLOUD_TTS_API_KEY?.trim(),
      ),
      geminiTtsReady: Boolean(process.env.GEMINI_API_KEY),
      edgeTtsReady: true,
    });
  });

  app.post('/api/test-model', async (req, res) => {
    try {
      const provider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const endpointCheck = resolveSafeServerEndpoint(provider, req.body?.endpoint);
      if (!endpointCheck.ok) {
        return res.status(400).json({ ok: false, error: endpointCheck.error });
      }

      const startedAt = Date.now();
      const testSystem = '你是一位专业译者。请仅输出译文本身，不要任何解释。';
      const testPrompt = '将 "Hello" 翻译为简体中文。';

      if (provider === 'gemini') {
        if (!process.env.GEMINI_API_KEY) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'GEMINI_API_KEY',
            error: '当前网页预览未配置 GEMINI_API_KEY（可在 Settings > Secrets 中配置）。',
          });
        }
        const rawRequested = sanitizeModelId('gemini', req.body?.model, 'gemini-3.1-flash-lite');
        const wantsMediumThinking = rawRequested.endsWith(':medium');
        const actualModel = wantsMediumThinking ? rawRequested.replace(/:medium$/, '') : rawRequested;

        const config: { systemInstruction: string; thinkingConfig?: { thinkingLevel: ThinkingLevel } } = {
          systemInstruction: testSystem,
        };
        if (actualModel === 'gemini-4-hydrogen') {
          config.thinkingConfig = {
            thinkingLevel: wantsMediumThinking ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
          };
        } else if (actualModel === 'gemini-3.1-flash-lite') {
          config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
        }

        const response = await ai.models.generateContent({
          model: actualModel,
          contents: testPrompt,
          config,
        });
        const sampleOutput = (response.text ?? '').trim();
        if (!sampleOutput) {
          return res.status(502).json({ ok: false, error: `模型 ${actualModel} 已响应，但未返回文本内容。` });
        }
        return res.json({
          ok: true,
          provider,
          model: actualModel,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput,
        });
      }

      if (provider === 'deepseek') {
        const apiKey = process.env.DEEPSEEK_API_KEY?.trim();
        if (!apiKey) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'DEEPSEEK_API_KEY',
            error: '当前网页预览未配置 DEEPSEEK_API_KEY（请在 Settings > Secrets 配置，或导出 Chrome 插件后在本机设置页填入密钥测试）。',
          });
        }
        const model = sanitizeModelId('deepseek', req.body?.model, 'deepseek-flash');
        const thinkingMode = sanitizeDeepSeekThinking(req.body?.deepseekThinking);
        const upstream = await fetchWithTimeout(endpointCheck.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(
            buildDeepSeekPayload({
              model,
              thinkingMode,
              systemContent: testSystem,
              userContent: testPrompt,
              isProbe: true,
            }),
          ),
        });
        if (!upstream.ok) {
          const detail = await upstream.text().catch(() => '');
          return res.status(upstream.status).json({
            ok: false,
            error: `DeepSeek 连通测试失败 (${upstream.status})：${detail.slice(0, 140)}`,
          });
        }
        const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const sampleOutput = data?.choices?.[0]?.message?.content?.trim() ?? '';
        return res.json({
          ok: true,
          provider,
          model,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput: sampleOutput || '你好',
        });
      }

      if (provider === 'qwen') {
        const apiKey = process.env.QWEN_API_KEY?.trim();
        if (!apiKey) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'QWEN_API_KEY',
            error: '当前网页预览未配置 QWEN_API_KEY（请在 Settings > Secrets 配置，或导出 Chrome 插件后在本机设置页填入密钥测试）。',
          });
        }
        const model = sanitizeModelId('qwen', req.body?.model, 'qwen3.8-flash');
        const qwenThinking = sanitizeQwenThinking(req.body?.qwenThinking);
        const isMt = /^qwen-mt/i.test(model);
        const upstream = await fetchWithTimeout(endpointCheck.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(
            buildQwenPayload({
              model,
              thinkingMode: qwenThinking,
              systemContent: testSystem,
              userContent: isMt ? 'Hello' : testPrompt,
              targetLang: 'zh-CN',
              isProbe: true,
            }),
          ),
        });
        if (!upstream.ok) {
          const detail = await upstream.text().catch(() => '');
          return res.status(upstream.status).json({
            ok: false,
            error: `Qwen 连通测试失败 (${upstream.status})：${detail.slice(0, 140)}`,
          });
        }
        const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const sampleOutput = data?.choices?.[0]?.message?.content?.trim() ?? '';
        return res.json({
          ok: true,
          provider,
          model,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput: sampleOutput || '你好',
        });
      }

      if (provider === 'youdao') {
        const appKey = process.env.YOUDAO_APP_KEY?.trim();
        const appSecret = process.env.YOUDAO_APP_SECRET?.trim();
        if (!appKey || !appSecret) {
          return res.status(424).json({
            ok: false,
            missingEnv: 'YOUDAO_APP_KEY',
            error: '当前网页预览未配置 YOUDAO_APP_KEY / YOUDAO_APP_SECRET（请在 Settings > Secrets 配置，或导出 Chrome 插件后在设置页填入有道「应用 ID」与「应用密钥」测试）。',
          });
        }
        const domain = sanitizeModelId('youdao', req.body?.model, 'general');
        const sampleOutput = await callYoudaoTranslate({
          text: 'Hello',
          sourceLang: 'en-US',
          targetLang: 'zh-CN',
          domain,
          endpoint: endpointCheck.url,
          appKey,
          appSecret,
        });
        return res.json({
          ok: true,
          provider,
          model: domain,
          endpoint: endpointCheck.url,
          latencyMs: Date.now() - startedAt,
          sampleOutput,
        });
      }

      if (provider === 'bing') {
        const sampleOutput = await callBingTranslate('Hello', 'zh-CN');
        return res.json({
          ok: true,
          provider: 'bing',
          model: 'bing-web-free',
          endpoint: DEFAULT_PROVIDER_ENDPOINTS.bing,
          latencyMs: Date.now() - startedAt,
          sampleOutput,
        });
      }

      if (provider === 'google') {
        try {
          const sampleOutput = await callGoogleFreeTranslate('Hello', 'zh-CN');
          return res.json({
            ok: true,
            provider: 'google',
            model: 'google-gtx-free',
            endpoint: DEFAULT_PROVIDER_ENDPOINTS.google,
            latencyMs: Date.now() - startedAt,
            sampleOutput,
          });
        } catch {
          const sampleOutput = await callBingTranslate('Hello', 'zh-CN');
          return res.json({
            ok: true,
            provider: 'bing',
            fallbackFrom: 'google',
            fallbackNotice: 'Google 暂不可达，已自动切换必应',
            model: 'bing-web-free',
            endpoint: DEFAULT_PROVIDER_ENDPOINTS.bing,
            latencyMs: Date.now() - startedAt,
            sampleOutput,
          });
        }
      }

      return res.status(400).json({ ok: false, error: '不支持的模型引擎' });
    } catch (error) {
      const rawMsg = error instanceof Error ? error.message : '连通性测试失败';
      const friendly = /503|UNAVAILABLE|high demand/i.test(rawMsg)
        ? '模型服务当前短时高负载（503），请稍后重试或切换其他型号。'
        : /404|NOT_FOUND/i.test(rawMsg)
          ? '模型型号未找到或当前密钥无权限调用该型号，请检查模型名称。'
          : rawMsg;
      return res.status(500).json({ ok: false, error: friendly });
    }
  });

  app.post('/api/translate', async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!rawText) {
        return res.status(400).json({ error: '请先划选需要翻译的文字' });
      }
      const text = rawText.slice(0, 4000);
      const provider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const requestedTarget = ALLOWED_TARGET_LANGS.has(req.body?.targetLang) ? req.body.targetLang : 'zh-CN';
      const style = ALLOWED_STYLES.has(req.body?.style) ? req.body.style : 'natural';

      const sourceLang = detectLanguageCode(text);
      const resolvedTarget =
        sourceLang.startsWith('zh') && requestedTarget.startsWith('zh')
          ? 'en-US'
          : sourceLang.startsWith('en') && requestedTarget.startsWith('en')
            ? 'zh-CN'
            : requestedTarget;
      const systemInstruction = buildSystemInstruction(resolvedTarget, style);
      const startedAt = Date.now();

      const sanitizedModel =
        provider === 'gemini'
          ? sanitizeModelId('gemini', req.body?.model, 'gemini-3.1-flash-lite')
          : provider === 'deepseek'
            ? sanitizeModelId('deepseek', req.body?.model, 'deepseek-flash')
            : provider === 'qwen'
              ? sanitizeModelId('qwen', req.body?.model, 'qwen3.8-flash')
              : provider === 'bing'
                ? 'bing-web-free'
                : provider === 'google'
                  ? 'google-gtx-free'
                  : sanitizeModelId('youdao', req.body?.model, 'general');
      const thinkingTag =
        provider === 'deepseek'
          ? sanitizeDeepSeekThinking(req.body?.deepseekThinking)
          : provider === 'qwen'
            ? sanitizeQwenThinking(req.body?.qwenThinking)
            : '';

      const translateCacheKey = `${provider}|${sanitizedModel}|${thinkingTag}|${resolvedTarget}|${style}|${text}`;
      const cachedTranslation = translateCache.get(translateCacheKey);
      if (cachedTranslation) {
        return res.json({ ...cachedTranslation, elapsedMs: 0, cached: true });
      }

      if (provider === 'gemini' && !process.env.GEMINI_API_KEY) {
        return res.status(424).json({
          missingEnv: 'GEMINI_API_KEY',
          error: 'Gemini 服务密钥未就绪，请检查 Settings > Secrets 配置，或切换免 Key 的「必应 / Google」立即体验。',
        });
      }
      if (provider === 'deepseek' && !process.env.DEEPSEEK_API_KEY?.trim()) {
        return res.status(424).json({
          missingEnv: 'DEEPSEEK_API_KEY',
          error: '当前网页预览未配置 DEEPSEEK_API_KEY。你可以一键切换免 Key 的「必应 / Google」或 Gemini 立即体验，或导出插件后填入个人密钥。',
        });
      }
      if (provider === 'qwen' && !process.env.QWEN_API_KEY?.trim()) {
        return res.status(424).json({
          missingEnv: 'QWEN_API_KEY',
          error: '当前网页预览未配置 QWEN_API_KEY。你可以一键切换免 Key 的「必应 / Google」或 Gemini 立即体验，或导出插件后填入个人密钥。',
        });
      }
      if (provider === 'youdao' && (!process.env.YOUDAO_APP_KEY?.trim() || !process.env.YOUDAO_APP_SECRET?.trim())) {
        return res.status(424).json({
          missingEnv: 'YOUDAO_APP_KEY',
          error: '当前网页预览未配置 YOUDAO_APP_KEY / YOUDAO_APP_SECRET。你可以一键切换免 Key 的「必应 / Google」或 Gemini 立即体验。',
        });
      }

      const endpointCheck =
        provider === 'gemini' || provider === 'bing' || provider === 'google'
          ? null
          : resolveSafeServerEndpoint(provider, req.body?.endpoint);
      if (endpointCheck && !endpointCheck.ok) {
        return res.status(400).json({ error: endpointCheck.error });
      }

      const existingInFlight = inFlightTranslate.get(translateCacheKey);
      if (existingInFlight) {
        const result = await existingInFlight;
        return res.json({ ...result, elapsedMs: Date.now() - startedAt, cached: true });
      }

      const task = (async (): Promise<CachedTranslationPayload> => {
        if (provider === 'gemini') {
          const wantsMediumThinking = sanitizedModel.endsWith(':medium');
          const requestedModel = wantsMediumThinking ? sanitizedModel.replace(/:medium$/, '') : sanitizedModel;
          const fallbackPool = ['gemini-3.1-flash-lite', 'gemini-4-hydrogen'];
          const candidateModels = [requestedModel, ...fallbackPool.filter((m) => m !== requestedModel)];

          const callGeminiModel = async (targetModel: string) => {
            const config: { systemInstruction: string; thinkingConfig?: { thinkingLevel: ThinkingLevel } } = {
              systemInstruction,
            };
            if (targetModel === 'gemini-4-hydrogen') {
              config.thinkingConfig = {
                thinkingLevel: wantsMediumThinking ? ThinkingLevel.MEDIUM : ThinkingLevel.LOW,
              };
            } else if (targetModel === 'gemini-3.1-flash-lite') {
              config.thinkingConfig = { thinkingLevel: ThinkingLevel.MINIMAL };
            }
            return ai.models.generateContent({
              model: targetModel,
              contents: text,
              config,
            });
          };

          const isRetryableError = (err: unknown): boolean => {
            const msg = err instanceof Error ? err.message : String(err);
            return /503|429|404|UNAVAILABLE|NOT_FOUND|RESOURCE_EXHAUSTED|high demand|overloaded/i.test(msg);
          };

          let lastError: unknown = null;
          let usedModel = requestedModel;
          let translatedText = '';

          for (let i = 0; i < candidateModels.length; i++) {
            const candidate = candidateModels[i];
            for (let attempt = 0; attempt < 2; attempt++) {
              try {
                const response = await callGeminiModel(candidate);
                translatedText = (response.text ?? '').trim();
                if (translatedText) {
                  usedModel = candidate;
                  break;
                }
              } catch (err) {
                lastError = err;
                if (!isRetryableError(err)) throw err;
                if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
              }
            }
            if (translatedText) break;
          }

          if (!translatedText) {
            const rawMsg = lastError instanceof Error ? lastError.message : 'Gemini 服务当前负载较高，请稍后重试。';
            const friendly = /503|UNAVAILABLE|high demand/i.test(rawMsg)
              ? 'Gemini 当前短时高负载（503），已自动重试与备用切换，请几秒后再试一次。'
              : rawMsg;
            throw Object.assign(new Error(friendly), { statusCode: 503 });
          }

          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'gemini',
            model: usedModel,
            fallbackFrom: usedModel !== requestedModel ? requestedModel : undefined,
          };
          translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'deepseek') {
          const apiKey = process.env.DEEPSEEK_API_KEY!.trim();
          const upstream = await fetchWithTimeout(endpointCheck!.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(
              buildDeepSeekPayload({
                model: sanitizedModel,
                thinkingMode: thinkingTag as 'disabled' | 'low' | 'high' | 'max',
                systemContent: systemInstruction,
                userContent: text,
              }),
            ),
          });
          if (!upstream.ok) {
            throw Object.assign(new Error(`DeepSeek 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
          }
          const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const translatedText = data?.choices?.[0]?.message?.content?.trim() ?? '';
          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'deepseek',
            model: sanitizedModel,
          };
          if (translatedText) translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'qwen') {
          const apiKey = process.env.QWEN_API_KEY!.trim();
          const upstream = await fetchWithTimeout(endpointCheck!.url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(
              buildQwenPayload({
                model: sanitizedModel,
                thinkingMode: thinkingTag as 'disabled' | 'enabled',
                systemContent: systemInstruction,
                userContent: text,
                targetLang: resolvedTarget,
              }),
            ),
          });
          if (!upstream.ok) {
            throw Object.assign(new Error(`Qwen 接口返回状态 ${upstream.status}`), { statusCode: upstream.status });
          }
          const data = (await upstream.json()) as { choices?: Array<{ message?: { content?: string } }> };
          const translatedText = data?.choices?.[0]?.message?.content?.trim() ?? '';
          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'qwen',
            model: sanitizedModel,
          };
          if (translatedText) translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'bing') {
          const translatedText = await callBingTranslate(text, resolvedTarget);
          const payload: CachedTranslationPayload = {
            translatedText,
            sourceLang,
            targetLang: resolvedTarget,
            provider: 'bing',
            model: 'bing-web-free',
          };
          translateCache.set(translateCacheKey, payload);
          return payload;
        }

        if (provider === 'google') {
          try {
            const translatedText = await callGoogleFreeTranslate(text, resolvedTarget);
            const payload: CachedTranslationPayload = {
              translatedText,
              sourceLang,
              targetLang: resolvedTarget,
              provider: 'google',
              model: 'google-gtx-free',
            };
            translateCache.set(translateCacheKey, payload);
            return payload;
          } catch {
            // Silent auto-fallback to Bing Translate when Google is unreachable/blocked
            const translatedText = await callBingTranslate(text, resolvedTarget);
            return {
              translatedText,
              sourceLang,
              targetLang: resolvedTarget,
              provider: 'bing',
              model: 'bing-web-free',
              fallbackFrom: 'google',
              fallbackNotice: 'Google 暂不可达，已自动切换必应',
            };
          }
        }

        const translatedText = await callYoudaoTranslate({
          text,
          sourceLang,
          targetLang: resolvedTarget,
          domain: sanitizedModel,
          endpoint: endpointCheck!.url,
          appKey: process.env.YOUDAO_APP_KEY!.trim(),
          appSecret: process.env.YOUDAO_APP_SECRET!.trim(),
        });
        const payload: CachedTranslationPayload = {
          translatedText,
          sourceLang,
          targetLang: resolvedTarget,
          provider: 'youdao',
          model: sanitizedModel,
        };
        translateCache.set(translateCacheKey, payload);
        return payload;
      })();

      inFlightTranslate.set(translateCacheKey, task);
      try {
        const result = await task;
        return res.json({
          ...result,
          elapsedMs: Date.now() - startedAt,
          cached: false,
        });
      } finally {
        inFlightTranslate.delete(translateCacheKey);
      }
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error ? error.message : '翻译请求失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  // Sentence-aligned batch translation for Bilingual Document Reader
  app.post('/api/translate-batch', async (req, res) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      const items: Array<{ id: string; text: string }> = rawItems
        .slice(0, 40)
        .map((it: unknown) => {
          const obj = it && typeof it === 'object' ? (it as { id?: unknown; text?: unknown }) : {};
          return {
            id: typeof obj.id === 'string' ? obj.id.trim().slice(0, 64) : '',
            text: typeof obj.text === 'string' ? obj.text.trim().slice(0, 1500) : '',
          };
        })
        .filter((it: { id: string; text: string }) => it.id && it.text);

      if (items.length === 0) {
        return res.status(400).json({ error: '缺少待翻译句子列表' });
      }

      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const requestedTarget = ALLOWED_TARGET_LANGS.has(req.body?.targetLang) ? req.body.targetLang : 'zh-CN';
      const style = ALLOWED_STYLES.has(req.body?.style) ? req.body.style : 'natural';
      const startedAt = Date.now();

      // Auto-fallback strictly in deepseek -> gemini -> qwen order if chosen provider key is missing in env
      let provider: ServerProvider = requestedProvider;
      const requestedMissingKey =
        (provider === 'deepseek' && !process.env.DEEPSEEK_API_KEY?.trim()) ||
        (provider === 'gemini' && !process.env.GEMINI_API_KEY?.trim()) ||
        (provider === 'qwen' && !process.env.QWEN_API_KEY?.trim()) ||
        (provider === 'youdao' && (!process.env.YOUDAO_APP_KEY?.trim() || !process.env.YOUDAO_APP_SECRET?.trim()));
      if (requestedMissingKey) {
        const fallbackLlm = pickAvailableServerLlm(requestedProvider);
        if (fallbackLlm) provider = fallbackLlm;
      }

      const sanitizedModel =
        provider === 'gemini'
          ? sanitizeModelId('gemini', provider === requestedProvider ? req.body?.model : undefined, 'gemini-3.1-flash-lite')
          : provider === 'deepseek'
            ? sanitizeModelId('deepseek', provider === requestedProvider ? req.body?.model : undefined, 'deepseek-flash')
            : provider === 'qwen'
              ? sanitizeModelId('qwen', provider === requestedProvider ? req.body?.model : undefined, 'qwen3.8-flash')
              : provider === 'bing'
                ? 'bing-web-free'
                : provider === 'google'
                  ? 'google-gtx-free'
                  : sanitizeModelId('youdao', req.body?.model, 'general');
      const deepseekThinking = sanitizeDeepSeekThinking(req.body?.deepseekThinking);
      const qwenThinking = sanitizeQwenThinking(req.body?.qwenThinking);
      const thinkingTag = provider === 'deepseek' ? deepseekThinking : provider === 'qwen' ? qwenThinking : '';

      const results: Record<string, string> = {};
      const uncached: Array<{ id: string; text: string }> = [];
      for (const item of items) {
        const key = `${provider}|${sanitizedModel}|${thinkingTag}|${requestedTarget}|${style}|${item.text}`;
        const hit = translateCache.get(key);
        if (hit?.translatedText) {
          results[item.id] = hit.translatedText;
        } else {
          uncached.push(item);
        }
      }

      if (uncached.length === 0) {
        return res.json({
          results,
          provider,
          model: sanitizedModel,
          elapsedMs: 0,
          cachedCount: items.length,
        });
      }

      const endpointCheck =
        provider === 'gemini' || provider === 'bing' || provider === 'google'
          ? null
          : resolveSafeServerEndpoint(
              provider,
              provider === requestedProvider ? req.body?.endpoint : undefined,
            );
      if (endpointCheck && !endpointCheck.ok) {
        return res.status(400).json({ error: endpointCheck.error });
      }

      const targetLabel = requestedTarget === 'zh-CN' ? '简体中文' : 'English';
      const styleHint =
        style === 'academic'
          ? '学术严谨风格'
          : style === 'business'
            ? '商务正式风格'
            : style === 'concise'
              ? '精炼直白风格'
              : '自然流畅、地道易读的风格';

      let usedModel = sanitizedModel;
      let batchFallbackNotice: string | undefined;

      if (provider === 'bing') {
        const translatedList = await callBingTranslateBatch(
          uncached.map((it) => it.text),
          requestedTarget,
        );
        uncached.forEach((item, idx) => {
          const t = translatedList[idx] || item.text;
          results[item.id] = t;
          const key = `bing|bing-web-free||${requestedTarget}|${style}|${item.text}`;
          translateCache.set(key, {
            translatedText: t,
            sourceLang: detectLanguageCode(item.text),
            targetLang: requestedTarget,
            provider: 'bing',
            model: 'bing-web-free',
          });
        });
      } else if (provider === 'google') {
        try {
          const translatedList = await callGoogleFreeTranslateBatch(
            uncached.map((it) => it.text),
            requestedTarget,
          );
          uncached.forEach((item, idx) => {
            const t = translatedList[idx] || item.text;
            results[item.id] = t;
            const key = `google|google-gtx-free||${requestedTarget}|${style}|${item.text}`;
            translateCache.set(key, {
              translatedText: t,
              sourceLang: detectLanguageCode(item.text),
              targetLang: requestedTarget,
              provider: 'google',
              model: 'google-gtx-free',
            });
          });
        } catch {
          const translatedList = await callBingTranslateBatch(
            uncached.map((it) => it.text),
            requestedTarget,
          );
          provider = 'bing';
          usedModel = 'bing-web-free';
          batchFallbackNotice = 'Google 暂不可达，已自动切换必应';
          uncached.forEach((item, idx) => {
            results[item.id] = translatedList[idx] || item.text;
          });
        }
      } else if (provider === 'youdao') {
        const appKey = process.env.YOUDAO_APP_KEY?.trim();
        const appSecret = process.env.YOUDAO_APP_SECRET?.trim();
        if (!appKey || !appSecret) {
          return res.status(424).json({ missingEnv: 'YOUDAO_APP_KEY', error: '当前网页预览未配置有道翻译密钥。' });
        }
        const batchOut: Array<{ id: string; text: string; t: string }> = new Array(uncached.length);
        const concurrency = Math.min(4, uncached.length);
        let ydCursor = 0;
        const ydWorker = async () => {
          while (ydCursor < uncached.length) {
            const idx = ydCursor++;
            const item = uncached[idx];
            const srcLang = detectLanguageCode(item.text);
            const t = await callYoudaoTranslate({
              text: item.text,
              sourceLang: srcLang,
              targetLang: requestedTarget,
              domain: sanitizedModel,
              endpoint: endpointCheck!.url,
              appKey,
              appSecret,
            });
            batchOut[idx] = { id: item.id, text: item.text, t };
          }
        };
        await Promise.all(Array.from({ length: concurrency }, () => ydWorker()));
        for (const row of batchOut) {
          results[row.id] = row.t;
          const key = `${provider}|${sanitizedModel}|${thinkingTag}|${requestedTarget}|${style}|${row.text}`;
          translateCache.set(key, {
            translatedText: row.t,
            sourceLang: detectLanguageCode(row.text),
            targetLang: requestedTarget,
            provider,
            model: sanitizedModel,
          });
        }
      } else {
        const systemContent = [
          `你是一位专业双语文档译者。请将用户提供的句子 JSON 数组翻译为${targetLabel}（${styleHint}）。`,
          '严格要求：',
          '1. 结合上下文保持同一段落内术语统一、行文连贯自然。',
          '2. 必须严格输出合法 JSON 数组，格式为 [{"id":"原id","t":"译文"}, ...]，条目数量与 id 必须与输入 100% 一一对应，禁止合并或遗漏任何句子。',
          '3. 不要输出任何 Markdown 标记、前缀、后缀或解释文字。',
        ].join('\n');

        const userContent = JSON.stringify(uncached.map((it) => ({ id: it.id, text: it.text })));
        const completion = await runLlmRawCompletion({
          provider,
          model: sanitizedModel,
          endpointUrl: endpointCheck?.url || '',
          systemContent,
          userContent,
          deepseekThinking,
          qwenThinking,
          targetLang: requestedTarget,
        });
        usedModel = completion.usedModel;

        const parsed = extractJsonArrayFromLlm(completion.text);
        const mapped = new Map<string, string>();
        if (parsed) {
          parsed.forEach((entry, idx) => {
            const id = typeof entry?.id === 'string' ? entry.id : uncached[idx]?.id;
            const tr = typeof entry?.t === 'string' ? entry.t.trim() : typeof entry?.translation === 'string' ? entry.translation.trim() : '';
            if (id && tr) mapped.set(id, tr);
          });
        }

        // Fill matched items immediately and recover any missing items with bounded concurrency (3) + caching
        const omittedItems: Array<{ id: string; text: string }> = [];
        for (const item of uncached) {
          const t = mapped.get(item.id);
          if (t) {
            results[item.id] = t;
            const key = `${provider}|${sanitizedModel}|${thinkingTag}|${requestedTarget}|${style}|${item.text}`;
            translateCache.set(key, {
              translatedText: t,
              sourceLang: detectLanguageCode(item.text),
              targetLang: requestedTarget,
              provider,
              model: usedModel,
            });
          } else {
            omittedItems.push(item);
          }
        }
        if (omittedItems.length > 0) {
          const llmProvider = provider;
          let missCursor = 0;
          const missConcurrency = Math.min(3, omittedItems.length);
          const missWorker = async () => {
            while (missCursor < omittedItems.length) {
              const item = omittedItems[missCursor++];
              const singleComp = await runLlmRawCompletion({
                provider: llmProvider,
                model: sanitizedModel,
                endpointUrl: endpointCheck?.url || '',
                systemContent: buildSystemInstruction(requestedTarget, style),
                userContent: item.text,
                deepseekThinking,
                qwenThinking,
                targetLang: requestedTarget,
              });
              const tr = singleComp.text || item.text;
              results[item.id] = tr;
              if (singleComp.text) {
                const key = `${provider}|${sanitizedModel}|${thinkingTag}|${requestedTarget}|${style}|${item.text}`;
                translateCache.set(key, {
                  translatedText: tr,
                  sourceLang: detectLanguageCode(item.text),
                  targetLang: requestedTarget,
                  provider,
                  model: singleComp.usedModel || usedModel,
                });
              }
            }
          };
          await Promise.all(Array.from({ length: missConcurrency }, () => missWorker()));
        }
      }

      return res.json({
        results,
        provider,
        model: usedModel,
        elapsedMs: Date.now() - startedAt,
        cachedCount: items.length - uncached.length,
        autoFallback: provider !== requestedProvider ? requestedProvider : undefined,
        fallbackTo: provider !== requestedProvider ? provider : undefined,
        fallbackNotice: batchFallbackNotice,
      });
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error ? error.message : '批量文档翻译失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  function buildDictBadgeInfo(rawWord: string, fromLocalSqliteOverride?: boolean) {
    const resolved = ecdictDb.resolveWordOrLemma(rawWord);
    const canonicalWord = resolved.canonicalWord;
    if (!canonicalWord) return null;
    const rec = resolved.record;
    const inBooks = ecdictDb.getWordBookMembershipDetails(canonicalWord);
    if (!rec && inBooks.length === 0) return null;
    return {
      canonicalWord,
      matchedViaLemma: resolved.matchedViaLemma,
      inflectedFrom: resolved.inflectedFrom,
      pos: rec?.pos || '',
      tag: rec?.tag || '',
      bnc: rec?.bnc || 0,
      frq: rec?.frq || 0,
      collins: rec?.collins || 0,
      oxford: rec?.oxford || 0,
      exchange: rec?.exchange || '',
      definition: rec?.definition || '',
      translation: rec?.translation || '',
      inBooks,
      fromLocalSqlite: fromLocalSqliteOverride ?? Boolean(rec),
    };
  }

  function buildEtymologyFromSqlite(
    word: string,
    summary?: string,
    mnemonic?: string,
    cognates?: Array<{ word: string; gloss: string }>,
  ): WordEtymologyPayload | null {
    const cleanSummary = String(summary || '').trim();
    const cleanMnemonic = String(mnemonic || '').trim();
    const cleanCognates = Array.isArray(cognates) ? cognates.slice(0, 4) : [];
    if (!cleanSummary && !cleanMnemonic) return null;
    // Try offline morpheme breakdown so the visual part chips render nicely when possible
    const offline = analyzeOfflineEtymology(word);
    return {
      hasEtymology: true,
      summary: cleanSummary || offline?.summary || '',
      parts: offline?.parts || [],
      mnemonic: cleanMnemonic || offline?.mnemonic || '',
      cognates: cleanCognates.length > 0 ? cleanCognates : offline?.cognates || [],
      source: 'local',
    };
  }

  // Contextual deep explanation + opposite-pane aligned span extraction for bilingual document reading
  app.post('/api/word-insights', async (req, res) => {
    try {
      const rawWord = typeof req.body?.word === 'string' ? req.body.word : '';
      const lookupWord = extractLookupEnglishWordServer(rawWord);
      if (!lookupWord) {
        return res.json({
          word: rawWord.trim(),
          phoneticUk: '',
          phoneticUs: '',
          etymology: null,
          etymologyEligible: false,
          cached: false,
          dictInfo: null,
        });
      }

      const includeEtymology = req.body?.includeEtymology === true;
      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      const etymologyEligible = isWordEtymologyEligibleServer(lookupWord);

      // 1. Local SQLite ECDICT hit FIRST (0ms offline, supports lemmatization via exchange + morphology)
      const resolved = ecdictDb.resolveWordOrLemma(lookupWord);
      const localRec = resolved.record;
      const canonicalWord = resolved.canonicalWord || lookupWord.toLowerCase();
      const key = canonicalWord.toLowerCase();

      const hasLocalPhonetics = Boolean(localRec && (localRec.phoneticUs || localRec.phoneticUk));
      const localEtymology =
        localRec && etymologyEligible
          ? buildEtymologyFromSqlite(
              canonicalWord,
              localRec.etymologySummary,
              localRec.etymologyMnemonic,
              localRec.cognates,
            )
          : null;

      const wasPhoneticCached = hasLocalPhonetics || Boolean(wordPhoneticCache.get(key));

      const buildFallbackExample = (
        word: string,
        posStr?: string,
        transStr?: string,
      ): { en: string; zh: string } => {
        const cleanGloss = (transStr || '')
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
              : `在做决定之前，他们尝试认真处理「${word}」相关的问题。`,
          };
        }
        if (/\b(adj|a)\b|\badj\.|\ba\./.test(posLower)) {
          return {
            en: `This approach proved to be remarkably ${word} in practice.`,
            zh: cleanGloss
              ? `这种方法在实践中证明非常「${cleanGloss}」。`
              : `这种方法在实践中表现出明显的「${word}」特征。`,
          };
        }
        if (/\badv\b|\badv\./.test(posLower)) {
          return {
            en: `She explained the concept ${word} during the seminar.`,
            zh: cleanGloss
              ? `她在研讨会上「${cleanGloss}」地阐释了这个概念。`
              : `她在研讨会上以「${word}」的方式阐释了这个概念。`,
          };
        }
        return {
          en: `Understanding the role of ${word} is essential in this context.`,
          zh: cleanGloss
            ? `在这个语境下，理解「${cleanGloss}」的作用非常关键。`
            : `在这个语境下，理解「${word}」的作用非常关键。`,
        };
      };

      const hasLocalExample = Boolean(localRec?.examples?.[0]?.en);

      // Always prefer local SQLite phonetics/etymology (0 network + 0 AI tokens); fetch remotely only for gaps.
      const [phonetics, etymology] = await Promise.all([
        hasLocalPhonetics && hasLocalExample
          ? Promise.resolve({
              phoneticUk: localRec!.phoneticUk || localRec!.phonetic || '',
              phoneticUs: localRec!.phoneticUs || localRec!.phonetic || '',
              quickTranslation: localRec!.translation.replace(/\n+/g, '；'),
              exampleSentence: localRec!.examples![0].en,
              exampleSentenceZh: localRec!.examples![0].zh || '',
            })
          : fetchDualPhonetics(canonicalWord).then((remote) => ({
              phoneticUk: remote.phoneticUk || localRec?.phoneticUk || localRec?.phonetic || '',
              phoneticUs: remote.phoneticUs || localRec?.phoneticUs || localRec?.phonetic || '',
              quickTranslation: localRec?.translation?.replace(/\n+/g, '；') || remote.quickTranslation || '',
              exampleSentence: localRec?.examples?.[0]?.en || remote.exampleSentence || '',
              exampleSentenceZh: localRec?.examples?.[0]?.zh || remote.exampleSentenceZh || '',
            })),
        etymologyEligible
          ? localEtymology
            ? Promise.resolve(localEtymology)
            : includeEtymology
              ? fetchWordEtymology({
                  word: canonicalWord,
                  requestedProvider,
                  model: req.body?.model,
                  endpoint: req.body?.endpoint,
                })
              : Promise.resolve(wordEtymologyCache.get(key) || analyzeOfflineEtymology(canonicalWord))
          : Promise.resolve(null),
      ]);

      const resolvedEtymology =
        etymology && etymology.hasEtymology
          ? etymology
          : etymologyEligible
            ? analyzeOfflineEtymology(canonicalWord)
            : null;

      let finalExampleEn = phonetics.exampleSentence || localRec?.examples?.[0]?.en || '';
      let finalExampleZh = phonetics.exampleSentenceZh || localRec?.examples?.[0]?.zh || '';
      if (finalExampleEn && !finalExampleZh) {
        try {
          finalExampleZh = (await callBingTranslate(finalExampleEn, 'zh-CN')).trim();
        } catch {
          try {
            finalExampleZh = (await callGoogleFreeTranslate(finalExampleEn, 'zh-CN')).trim();
          } catch {
            finalExampleZh = '';
          }
        }
      }
      if (!finalExampleEn) {
        const fb = buildFallbackExample(canonicalWord, localRec?.pos, localRec?.translation || phonetics.quickTranslation);
        finalExampleEn = fb.en;
        finalExampleZh = fb.zh;
      }

      // 2. Automatic write-back to local SQLite base dictionary whenever remote lookup fills new fields
      if (
        !hasLocalPhonetics ||
        (!hasLocalExample && Boolean(phonetics.exampleSentence)) ||
        (resolvedEtymology && resolvedEtymology.hasEtymology && !localRec?.etymologySummary && !localRec?.etymologyMnemonic)
      ) {
        if (
          phonetics.phoneticUs ||
          phonetics.phoneticUk ||
          phonetics.quickTranslation ||
          (resolvedEtymology && resolvedEtymology.hasEtymology)
        ) {
          try {
            ecdictDb.upsertBaseWord({
              word: canonicalWord,
              phoneticUk: phonetics.phoneticUk || undefined,
              phoneticUs: phonetics.phoneticUs || undefined,
              translation: localRec?.translation || phonetics.quickTranslation || undefined,
              etymologySummary: resolvedEtymology?.summary || undefined,
              etymologyMnemonic: resolvedEtymology?.mnemonic || undefined,
              cognates: resolvedEtymology?.cognates?.length ? resolvedEtymology.cognates : undefined,
              examples: phonetics.exampleSentence
                ? [{ en: phonetics.exampleSentence, zh: phonetics.exampleSentenceZh || '' }]
                : undefined,
              source: localRec ? localRec.source : 'popover-lookup',
            });
          } catch {
            // non-fatal cache write-back
          }
        }
      }

      const builtDictInfo = buildDictBadgeInfo(lookupWord, Boolean(localRec));
      const dictInfo =
        builtDictInfo ||
        (phonetics.quickTranslation
          ? {
              canonicalWord,
              matchedViaLemma: false,
              pos: '',
              tag: '',
              bnc: 0,
              frq: 0,
              collins: 0,
              oxford: 0,
              exchange: '',
              definition: '',
              translation: phonetics.quickTranslation.replace(/；/g, '\n'),
              inBooks: [],
              fromLocalSqlite: false,
            }
          : null);

      return res.json({
        word: canonicalWord,
        phoneticUk: phonetics.phoneticUk,
        phoneticUs: phonetics.phoneticUs,
        quickTranslation: phonetics.quickTranslation || localRec?.translation?.replace(/\n+/g, '；') || '',
        exampleSentence: finalExampleEn,
        exampleSentenceZh: finalExampleZh,
        etymology: resolvedEtymology,
        etymologyEligible,
        cached: wasPhoneticCached,
        dictInfo,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '词源与音标获取失败';
      return res.status(500).json({ error: message });
    }
  });

  app.post('/api/vocab-enrich', async (req, res) => {
    try {
      const cjkRe = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;
      let rawWord = typeof req.body?.word === 'string' ? req.body.word.trim().slice(0, 80) : '';
      let existingTrans =
        typeof req.body?.translation === 'string'
          ? req.body.translation.trim()
          : typeof req.body?.existingTranslation === 'string'
            ? req.body.existingTranslation.trim()
            : '';
      if (!rawWord) {
        return res.status(400).json({ error: '缺少词条文本' });
      }
      // English Vocabulary Book rule: if word is Chinese and translation is English, normalize/swap
      if (cjkRe.test(rawWord) && existingTrans && !cjkRe.test(existingTrans) && /[a-zA-Z]/.test(existingTrans)) {
        const tmp = rawWord;
        rawWord = existingTrans.replace(/^[\s"'`“”‘’.,!?;:()[\]{}<>]+|[\s"'`“”‘’.,!?;:()[\]{}<>]+$/g, '').trim();
        existingTrans = tmp;
      }

      const existingUs = typeof req.body?.phoneticUs === 'string' ? req.body.phoneticUs.trim() : '';
      const existingUk = typeof req.body?.phoneticUk === 'string' ? req.body.phoneticUk.trim() : '';
      const existingEtym = typeof req.body?.etymologySummary === 'string' ? req.body.etymologySummary.trim() : '';
      const existingMnemonic = typeof req.body?.etymologyMnemonic === 'string' ? req.body.etymologyMnemonic.trim() : '';
      let existingContext =
        typeof req.body?.contextSentence === 'string'
          ? req.body.contextSentence.trim()
          : typeof req.body?.existingContext === 'string'
            ? req.body.existingContext.trim()
            : '';
      let existingContextZh =
        typeof req.body?.contextSentenceZh === 'string'
          ? req.body.contextSentenceZh.trim()
          : typeof req.body?.existingContextZh === 'string'
            ? req.body.existingContextZh.trim()
            : '';

      if (existingContext && cjkRe.test(existingContext)) {
        if (!existingContextZh) existingContextZh = existingContext;
        existingContext = '';
      }

      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'bing') as ServerProvider;
      const isEnglishTerm = !cjkRe.test(rawWord) && /[a-zA-Z]/.test(rawWord);
      const lookupWord = extractLookupEnglishWordServer(rawWord);
      const needsDict =
        isEnglishTerm &&
        (!existingUs ||
          !existingUk ||
          !existingTrans ||
          existingTrans.toLowerCase() === rawWord.toLowerCase() ||
          !existingContext ||
          !existingContextZh);
      const needsEtym = Boolean(lookupWord) && isWordEtymologyEligibleServer(lookupWord) && (!existingEtym || !existingMnemonic);

      const [dictMeta, etymology] = await Promise.all([
        needsDict
          ? fetchDualPhonetics(rawWord)
          : Promise.resolve({
              phoneticUk: '',
              phoneticUs: '',
              quickTranslation: '',
              exampleSentence: '',
              exampleSentenceZh: '',
            }),
        needsEtym && lookupWord
          ? fetchWordEtymology({ word: lookupWord, requestedProvider })
          : Promise.resolve(null),
      ]);

      const translateFreeSafe = async (txt: string, target: 'zh-CN' | 'en-US'): Promise<string> => {
        if (!txt.trim()) return '';
        try {
          return (await callBingTranslate(txt, target)).trim();
        } catch {
          try {
            return (await callGoogleFreeTranslate(txt, target)).trim();
          } catch {
            return '';
          }
        }
      };

      let translation = existingTrans && existingTrans.toLowerCase() !== rawWord.toLowerCase() ? existingTrans : '';
      if (!translation && dictMeta.quickTranslation) {
        translation = dictMeta.quickTranslation;
      }
      if (!translation && isEnglishTerm) {
        translation = await translateFreeSafe(rawWord, 'zh-CN');
      }

      // Paired English-first + Chinese-second example sentences
      let contextSentence = existingContext;
      let contextSentenceZh = existingContextZh;
      if (!contextSentence && dictMeta.exampleSentence) {
        contextSentence = dictMeta.exampleSentence;
        if (dictMeta.exampleSentenceZh) {
          contextSentenceZh = dictMeta.exampleSentenceZh;
        }
      }
      if (contextSentence && !contextSentenceZh) {
        contextSentenceZh = await translateFreeSafe(contextSentence, 'zh-CN');
      } else if (!contextSentence && contextSentenceZh) {
        contextSentence = await translateFreeSafe(contextSentenceZh, 'en-US');
      }

      let etymologySummary = existingEtym;
      let etymologyMnemonic = existingMnemonic;
      if (etymology) {
        if (!etymologySummary && Array.isArray(etymology.parts) && etymology.parts.length > 0) {
          etymologySummary = etymology.parts
            .map((p) => (p.meaning ? `${p.part}(${p.meaning})` : p.part))
            .join(' + ')
            .slice(0, 220);
        }
        if (!etymologySummary && etymology.summary) {
          etymologySummary = etymology.summary.slice(0, 220);
        }
        if (!etymologyMnemonic && etymology.mnemonic) {
          etymologyMnemonic = etymology.mnemonic.slice(0, 220);
        }
      }

      // Also sync enriched fields back into local SQLite ECDICT base table so offline lookups benefit
      try {
        const normWord = normalizeDictWord(rawWord);
        if (normWord && /^[a-z][a-z'\s-]{1,60}$/i.test(normWord)) {
          ecdictDb.upsertBaseWord({
            word: normWord,
            translation: translation || existingTrans,
            phoneticUs: existingUs || dictMeta.phoneticUs || '',
            phoneticUk: existingUk || dictMeta.phoneticUk || '',
            etymologySummary,
            etymologyMnemonic,
            examples: contextSentence ? [{ en: contextSentence, zh: contextSentenceZh || '' }] : [],
            source: 'enriched-cache',
          });
        }
      } catch {
        // non-fatal cache sync
      }

      return res.json({
        word: rawWord,
        translation: translation || existingTrans,
        phoneticUs: existingUs || dictMeta.phoneticUs || '',
        phoneticUk: existingUk || dictMeta.phoneticUk || '',
        etymologySummary,
        etymologyMnemonic,
        contextSentence,
        contextSentenceZh,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '词条补全失败';
      return res.status(500).json({ error: message });
    }
  });

  // ==================== Local SQLite ECDICT Dictionary & Multi-Wordbook API ====================

  async function lookupAndCacheRemoteDictWord(rawWord: string) {
    const norm = normalizeDictWord(rawWord);
    if (!norm || !/^[a-z][a-z'\s-]{0,58}$/i.test(norm)) return null;
    const existing = ecdictDb.getBaseWord(norm);
    if (existing && (existing.translation || existing.definition)) return existing;

    const [dictMeta, freeDictDef] = await Promise.all([
      fetchDualPhonetics(norm),
      (async () => {
        if (/\s/.test(norm)) return { definition: '', pos: '' };
        try {
          const resp = await fetchWithTimeout(
            `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(norm)}`,
            { method: 'GET', headers: { Accept: 'application/json' } },
            2800,
          );
          if (!resp.ok) return { definition: '', pos: '' };
          const entries = (await resp.json()) as Array<{
            meanings?: Array<{
              partOfSpeech?: string;
              definitions?: Array<{ definition?: string }>;
            }>;
          }>;
          const posSet = new Set<string>();
          const defLines: string[] = [];
          for (const m of entries?.[0]?.meanings || []) {
            const posShort = m?.partOfSpeech
              ? m.partOfSpeech
                  .replace(/^noun$/i, 'n.')
                  .replace(/^verb$/i, 'v.')
                  .replace(/^adjective$/i, 'adj.')
                  .replace(/^adverb$/i, 'adv.')
                  .replace(/^preposition$/i, 'prep.')
                  .replace(/^conjunction$/i, 'conj.')
              : '';
            if (posShort) posSet.add(posShort);
            const firstDef = m?.definitions?.[0]?.definition?.trim();
            if (firstDef) {
              defLines.push(posShort ? `${posShort} ${firstDef}` : firstDef);
            }
          }
          return {
            definition: defLines.slice(0, 3).join('\n'),
            pos: Array.from(posSet).slice(0, 3).join(' / '),
          };
        } catch {
          return { definition: '', pos: '' };
        }
      })(),
    ]);

    let translation = dictMeta.quickTranslation || '';
    if (!translation) {
      try {
        translation = (await callBingTranslate(norm, 'zh-CN')).trim();
      } catch {
        try {
          translation = (await callGoogleFreeTranslate(norm, 'zh-CN')).trim();
        } catch {
          translation = '';
        }
      }
    }

    const offlineEtym = !/\s/.test(norm) ? analyzeOfflineEtymology(norm) : null;
    const etymSummary = offlineEtym?.hasEtymology
      ? offlineEtym.parts.map((p) => (p.meaning ? `${p.part}(${p.meaning})` : p.part)).join(' + ')
      : '';
    const examples =
      dictMeta.exampleSentence
        ? [{ en: dictMeta.exampleSentence, zh: dictMeta.exampleSentenceZh || '' }]
        : [];

    if (!translation && !freeDictDef.definition && !dictMeta.phoneticUs) {
      return null;
    }

    return ecdictDb.upsertBaseWord({
      word: norm,
      phoneticUk: dictMeta.phoneticUk || '',
      phoneticUs: dictMeta.phoneticUs || '',
      pos: freeDictDef.pos || '',
      translation,
      definition: freeDictDef.definition || '',
      etymologySummary: etymSummary,
      etymologyMnemonic: offlineEtym?.hasEtymology ? offlineEtym.mnemonic : '',
      cognates: offlineEtym?.hasEtymology ? offlineEtym.cognates : [],
      examples,
      source: 'remote-cached',
    });
  }

  app.get('/api/vocab/overview', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      return res.json(ecdictDb.getOverview());
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '读取词本概览失败' });
    }
  });

  app.get('/api/vocab/prefs', (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      return res.json({ prefs: ecdictDb.getUserPrefs() });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '读取折叠习惯失败' });
    }
  });

  app.put('/api/vocab/prefs', (req, res) => {
    try {
      const next = ecdictDb.saveUserPrefs((req.body ?? {}) as Record<string, unknown>);
      return res.json({ prefs: next });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '保存折叠习惯失败' });
    }
  });

  app.get('/api/vocab/books/:bookId/words', (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const isAllExport = req.query.all === '1' || req.query.all === 'true';
      const page = Number(req.query.page) || 1;
      const pageSize = isAllExport ? 5000 : Number(req.query.pageSize) || 40;
      const rawFilter = String(req.query.filter || 'all');
      const filter =
        rawFilter === 'due' || rawFilter === 'new' || rawFilter === 'hot' || rawFilter === 'mastered'
          ? rawFilter
          : 'all';
      const chapter = String(req.query.chapter || 'all').slice(0, 80);
      const search = String(req.query.search || '').slice(0, 80);
      const rawSort = String(req.query.sortBy || 'order');
      const sortBy =
        rawSort === 'alpha' || rawSort === 'freq' || rawSort === 'due' || rawSort === 'recent'
          ? rawSort
          : 'order';

      const data = ecdictDb.getBookWordsPage(bookId, {
        page,
        pageSize,
        filter,
        chapter,
        search,
        sortBy,
      });
      if (!data.book) {
        return res.status(404).json({ error: '未找到指定单词本' });
      }
      return res.json(data);
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '读取词本词条失败' });
    }
  });

  app.get('/api/vocab/books/:bookId/review-queue', (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const limit = Number(req.query.limit) || 20;
      const chapter = String(req.query.chapter || 'all').slice(0, 80);
      const rawScope = String(req.query.scope || 'due');
      const scope =
        rawScope === 'new' || rawScope === 'learning' || rawScope === 'random' ? rawScope : 'due';
      const countOnly = req.query.countOnly === '1' || req.query.countOnly === 'true';
      const session = ecdictDb.getBookStudySession(bookId, {
        limit,
        chapter,
        scope,
        countOnly,
      });
      return res.json(session);
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '获取复习队列失败' });
    }
  });

  app.post('/api/vocab/books', (req, res) => {
    try {
      const book = ecdictDb.createWordbook({
        name: req.body?.name,
        category: req.body?.category,
        description: req.body?.description,
        stageLabel: req.body?.stageLabel,
      });
      return res.status(201).json({ book, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '创建单词本失败' });
    }
  });

  app.patch('/api/vocab/books/:bookId', (req, res) => {
    try {
      const book = ecdictDb.updateWordbook(String(req.params.bookId || ''), {
        name: req.body?.name,
        category: req.body?.category,
        description: req.body?.description,
        stageLabel: req.body?.stageLabel,
      });
      return res.json({ book, books: ecdictDb.listWordbooks() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '更新单词本失败' });
    }
  });

  app.delete('/api/vocab/books/:bookId', (req, res) => {
    try {
      const deleted = ecdictDb.deleteWordbook(String(req.params.bookId || ''));
      if (!deleted) return res.status(404).json({ error: '单词本不存在' });
      return res.json({ ok: true, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '删除单词本失败' });
    }
  });

  app.post('/api/vocab/books/:bookId/reset', (req, res) => {
    try {
      const changed = ecdictDb.resetWordbookProgress(String(req.params.bookId || ''));
      return res.json({ changed, books: ecdictDb.listWordbooks() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '重置进度失败' });
    }
  });

  app.post('/api/vocab/books/:bookId/words', async (req, res) => {
    try {
      const bookId = String(req.params.bookId || '');
      const rawWord = String(req.body?.word || '').trim();
      if (!rawWord) return res.status(400).json({ error: '缺少单词参数' });

      // Ensure base dictionary metadata is populated if not yet present in SQLite
      const norm = normalizeDictWord(rawWord);
      if (norm && !ecdictDb.getBaseWord(norm) && !req.body?.translation) {
        await lookupAndCacheRemoteDictWord(norm);
      }

      const entry = ecdictDb.addWordToBook(bookId, {
        word: rawWord,
        translation: req.body?.translation,
        definition: req.body?.definition,
        phoneticUk: req.body?.phoneticUk,
        phoneticUs: req.body?.phoneticUs,
        pos: req.body?.pos,
        exchange: req.body?.exchange,
        tag: req.body?.tag,
        etymologySummary: req.body?.etymologySummary,
        etymologyMnemonic: req.body?.etymologyMnemonic,
        chapter: req.body?.chapter,
        tags: req.body?.tags,
        userNote: req.body?.userNote,
        sourceTitle: req.body?.sourceTitle,
        sourceUrl: req.body?.sourceUrl,
        sourceDomain: req.body?.sourceDomain,
        customContextEn: req.body?.customContextEn || req.body?.contextSentence,
        customContextZh: req.body?.customContextZh || req.body?.contextSentenceZh,
        status: req.body?.status,
        lookupCount: req.body?.lookupCount,
        reviewCount: req.body?.reviewCount,
        nextReviewAt: req.body?.nextReviewAt,
      });
      return res.status(201).json({ entry, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '添加单词失败' });
    }
  });

  app.patch('/api/vocab/books/:bookId/words/:word', (req, res) => {
    try {
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const word = String(req.params.word || '').slice(0, 80);
      const entry = ecdictDb.updateBookWord(bookId, word, {
        grade: req.body?.grade,
        status: req.body?.status,
        tags: req.body?.tags,
        userNote: req.body?.userNote,
        chapter: req.body?.chapter,
        incrementLookup: req.body?.incrementLookup === true,
      });
      if (!entry) return res.status(404).json({ error: '词本中未找到该词条' });
      return res.json({ entry, books: ecdictDb.listWordbooks() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '更新词条失败' });
    }
  });

  app.delete('/api/vocab/books/:bookId/words/:word', (req, res) => {
    try {
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const word = String(req.params.word || '').slice(0, 80);
      const removed = ecdictDb.removeWordFromBook(bookId, word);
      return res.json({ removed, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '移除词条失败' });
    }
  });

  app.post('/api/vocab/books/:bookId/copy-word', (req, res) => {
    try {
      const fromBookId = String(req.params.bookId || '').slice(0, 80);
      const toBookId = String(req.body?.toBookId || '').slice(0, 80);
      const word = String(req.body?.word || '').slice(0, 80);
      const move = req.body?.move === true;
      const ok = ecdictDb.copyOrMoveWord(fromBookId, toBookId, word, move);
      if (!ok) return res.status(404).json({ error: '未找到要复制/移动的词条' });
      return res.json({ ok: true, books: ecdictDb.listWordbooks(), sqlite: ecdictDb.getSqliteMeta() });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '操作失败' });
    }
  });

  app.post('/api/vocab/books/:bookId/import', (req, res) => {
    try {
      const bookId = String(req.params.bookId || '').slice(0, 80);
      const content = typeof req.body?.content === 'string' ? req.body.content : '';
      if (content.length > 2 * 1024 * 1024) {
        return res.status(413).json({ error: '单次导入内容不能超过 2 MB' });
      }
      const format =
        req.body?.format === 'json' || req.body?.format === 'csv' || req.body?.format === 'txt'
          ? req.body.format
          : undefined;
      const result = ecdictDb.importIntoBook(bookId, content, format);
      return res.json({
        ...result,
        books: ecdictDb.listWordbooks(),
        sqlite: ecdictDb.getSqliteMeta(),
      });
    } catch (error) {
      return res.status(400).json({ error: error instanceof Error ? error.message : '导入词表失败' });
    }
  });

  app.get('/api/dict/lookup', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const q = String(req.query.q || '').trim().slice(0, 80);
      const allowRemote = req.query.remote === '1' || req.query.remote === 'true';
      const matches = ecdictDb.searchDictionary(q, 16);
      const norm = normalizeDictWord(q);
      let exact = matches.find((m) => m.word.toLowerCase() === norm) || null;
      let fetchedRemote = false;

      if (!exact && norm) {
        const lemmaHit = ecdictDb.resolveWordOrLemma(norm);
        if (lemmaHit.record) {
          exact = lemmaHit.record;
          if (!matches.some((m) => m.word.toLowerCase() === lemmaHit.record!.word.toLowerCase())) {
            matches.unshift(lemmaHit.record);
          }
        }
      }

      if (!exact && allowRemote && norm && /^[a-z][a-z'\s-]{1,48}$/i.test(norm)) {
        const fetched = await lookupAndCacheRemoteDictWord(norm);
        if (fetched) {
          exact = fetched;
          fetchedRemote = true;
          if (!matches.some((m) => m.word.toLowerCase() === fetched.word.toLowerCase())) {
            matches.unshift(fetched);
          }
        }
      }

      return res.json({
        query: q,
        exact,
        matches,
        fetchedRemote,
        sqlite: ecdictDb.getSqliteMeta(),
      });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '词典查询失败' });
    }
  });

  // Reading lookup feedback loop: increment lookup_count across all wordbooks & demote mastered words if forgotten
  app.post('/api/vocab/lookup-hit', (req, res) => {
    try {
      const rawWord = typeof req.body?.word === 'string' ? req.body.word.trim().slice(0, 80) : '';
      if (!rawWord) {
        return res.json({
          canonicalWord: '',
          matchedViaLemma: false,
          demotedFromMastered: false,
          inBooks: [],
          books: ecdictDb.listWordbooks(),
        });
      }
      const result = ecdictDb.recordWordLookupAcrossBooks(rawWord);
      return res.json({
        ...result,
        books: ecdictDb.listWordbooks(),
      });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '记录查词行为失败' });
    }
  });

  app.get('/api/vocab/sqlite/download', (req, res) => {
    try {
      const fileName = 'lumina-ecdict-offline.sqlite';
      const snap = ecdictDb.exportSqliteSnapshotFile();
      if (req.query.encoding === 'base64') {
        try {
          if (snap.byteLength > 25 * 1024 * 1024) {
            return res.status(413).json({
              error: '全量 SQLite 词库体积较大，请直接通过二进制流下载',
              byteLength: snap.byteLength,
            });
          }
          const buf = fs.readFileSync(snap.tmpPath);
          res.setHeader('Cache-Control', 'no-store');
          return res.json({
            fileName,
            byteLength: buf.length,
            base64: buf.toString('base64'),
          });
        } finally {
          snap.cleanup();
        }
      }
      res.setHeader('Content-Type', 'application/x-sqlite3');
      res.setHeader('Content-Encoding', 'identity');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Content-Length', String(snap.byteLength));
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      const stream = fs.createReadStream(snap.tmpPath);
      stream.on('error', () => {
        snap.cleanup();
        if (!res.headersSent) res.status(500).end();
      });
      res.on('close', snap.cleanup);
      res.on('finish', snap.cleanup);
      stream.pipe(res);
      return;
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : '导出 SQLite 离线包失败' });
    }
  });

  app.post('/api/explain', async (req, res) => {
    try {
      const selectedText = typeof req.body?.selectedText === 'string' ? req.body.selectedText.trim().slice(0, 400) : '';
      if (!selectedText) {
        return res.status(400).json({ error: '请先划选需要深度解析的词句' });
      }
      const side = req.body?.side === 'source' ? 'source' : 'target';
      const sentenceText = typeof req.body?.sentenceText === 'string' ? req.body.sentenceText.trim().slice(0, 1200) : '';
      const pairedSentenceText =
        typeof req.body?.pairedSentenceText === 'string' ? req.body.pairedSentenceText.trim().slice(0, 1200) : '';
      const includeEtymology = req.body?.includeEtymology === true;
      const standaloneWord = req.body?.standaloneWord === true;

      const requestedProvider = (ALLOWED_PROVIDERS.has(req.body?.provider) ? req.body.provider : 'deepseek') as ServerProvider;
      // Contextual deep explanation prefers an LLM strictly in deepseek -> gemini -> qwen priority order
      const provider = pickAvailableServerLlm(requestedProvider);

      if (!provider) {
        const freeResult = await callFreeDictionaryExplain({ selectedText, side, pairedSentenceText });
        const lookupWord =
          extractLookupEnglishWordServer(selectedText) ||
          extractLookupEnglishWordServer(freeResult.alignedSpan) ||
          extractLookupEnglishWordServer(freeResult.speakText);
        const etymologyEligible = isWordEtymologyEligibleServer(lookupWord);
        const phonetics = lookupWord ? await fetchDualPhonetics(lookupWord) : { phoneticUk: '', phoneticUs: '' };
        const etymology =
          lookupWord && etymologyEligible
            ? includeEtymology
              ? analyzeOfflineEtymology(lookupWord)
              : wordEtymologyCache.get(lookupWord.toLowerCase()) || null
            : null;
        const dictInfo = lookupWord ? buildDictBadgeInfo(lookupWord) : null;
        return res.json({
          ...freeResult,
          phoneticUk: phonetics.phoneticUk,
          phoneticUs: phonetics.phoneticUs,
          lookupWord: dictInfo?.canonicalWord || lookupWord || '',
          etymologyEligible,
          etymology,
          dictInfo,
          cached: false,
        });
      }

      const sanitizedModel =
        provider === 'gemini'
          ? sanitizeModelId('gemini', provider === requestedProvider ? req.body?.model : undefined, 'gemini-3.1-flash-lite')
          : provider === 'deepseek'
            ? sanitizeModelId('deepseek', provider === requestedProvider ? req.body?.model : undefined, 'deepseek-flash')
            : sanitizeModelId('qwen', provider === requestedProvider ? req.body?.model : undefined, 'qwen3.8-flash');
      const deepseekThinking = sanitizeDeepSeekThinking(req.body?.deepseekThinking);
      const qwenThinking = sanitizeQwenThinking(req.body?.qwenThinking);

      const baseKey = `${provider}|${sanitizedModel}|${side}|${standaloneWord ? '1' : '0'}|${selectedText}|${sentenceText}|${pairedSentenceText}`;
      const cacheKey = `${baseKey}|etym:${includeEtymology ? '1' : '0'}`;
      const cached = explainCache.get(cacheKey) || (!includeEtymology ? explainCache.get(`${baseKey}|etym:1`) : undefined);
      if (cached) {
        const liveDictInfo = cached.lookupWord ? buildDictBadgeInfo(cached.lookupWord) : null;
        return res.json({ ...cached, dictInfo: liveDictInfo, cached: true });
      }
      const existing = inFlightExplain.get(cacheKey);
      if (existing) {
        const result = await existing;
        return res.json({ ...result, cached: true });
      }

      const endpointCheck =
        provider === 'gemini'
          ? null
          : resolveSafeServerEndpoint(
              provider,
              provider === requestedProvider ? req.body?.endpoint : undefined,
            );
      if (endpointCheck && !endpointCheck.ok) {
        return res.status(400).json({ error: endpointCheck.error });
      }

      const task = (async (): Promise<DeepExplainPayload> => {
        const preLookupWord = extractLookupEnglishWordServer(selectedText);
        // Kick off free dual phonetics in parallel if user directly selected a single English word (0 tokens)
        const prePhoneticPromise = preLookupWord ? fetchDualPhonetics(preLookupWord) : null;

        // STRICT ZERO-TOKEN GUARD: Only include etymology schema instructions when includeEtymology === true
        const etymologyFieldLine = includeEtymology
          ? '  "etymology": {"hasEtymology": true, "summary": "如 sub- + stant + -ial", "parts": [{"part":"sub-","kind":"prefix","meaning":"在下面"},{"part":"stant","kind":"root","meaning":"站立"},{"part":"-ial","kind":"suffix","meaning":"形容词后缀"}], "mnemonic": "1句凝练词根记忆法(<=45字)", "cognates": [{"word":"substance","gloss":"实质"},{"word":"constant","gloss":"恒定的"}]},（仅当目标英文为单个有构词规律的词时填写；短语/极简基础词请将 hasEtymology 设为 false 并留空数组，cognates 最多3个且不含原词）'
          : '';

        const systemContent = standaloneWord
          ? [
              '你是一位资深双语词汇与语言学精讲专家。用户点击了一个英文同根词，希望快速查看该词的核心释义、用法辨析与例句。',
              '请严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
              '{',
              '  "word": "该英文单词",',
              '  "alignedSpan": "最贴切的1-3字中文核心义",',
              '  "phonetic": "该词的 IPA 音标，例如 /ˈsʌb.stəns/",',
              '  "partOfSpeech": "词性标签，例如 n. 名词 / adj. 形容词",',
              '  "contextualMeaning": "该词最核心与高频的中文释义（1-2句，清晰凝练）",',
              '  "nuance": "高频搭配、语域或与同根词之间的语义区别（1-2句）",',
              '  "examples": [{"en": "简洁地道的英文例句", "zh": "对应中文译文"}],',
              ...(etymologyFieldLine ? [etymologyFieldLine] : []),
              '  "speakText": "该英文单词"',
              '}',
            ].join('\n')
          : [
              '你是一位资深双语语言学与翻译精讲专家。用户正在左右双语对照阅读文档，并在其中一栏划选了一个词或短语。',
              '请结合当前句子与对面栏对应的句子，给出精准、深刻、实用的语境精讲，并严格只输出一个合法 JSON 对象（禁止任何 Markdown 围栏或多余文字）：',
              '{',
              '  "word": "划选的词或短语",',
              '  "alignedSpan": "必须是从对面栏对应句子(pairedSentence)中原样截取的最精确对应词或短语子串（保持大小写与原文完全一致，用于精确高亮；若实在找不到可留空）",',
              '  "phonetic": "音标或拼音（优先给出英文对应词的 IPA 音标，例如 /ɪˈfem.ər.əl/）",',
              '  "partOfSpeech": "词性及领域标签，例如 n. 名词 · 计算机架构 / adj. 形容词",',
              '  "contextualMeaning": "结合当前上下文的详细中文释义，点明为什么此处这样翻译或表达（2-3句，清晰凝练）",',
              '  "nuance": "细微语义辨析、地道搭配或词源/语域提示（1-2句）",',
              '  "examples": [{"en": "简洁地道的英文例句", "zh": "对应中文译文"}],',
              ...(etymologyFieldLine ? [etymologyFieldLine] : []),
              '  "speakText": "最适合朗读学习的短语（若划选为中文且有对应英文 alignedSpan，给出英文；否则给出划选内容）"',
              '}',
            ].join('\n');

        const userContent = standaloneWord
          ? JSON.stringify({ word: selectedText, contextHint: sentenceText ? sentenceText.slice(0, 240) : '' })
          : JSON.stringify({
              selectedText,
              selectedSide: side === 'target' ? '译文栏（右侧）' : '原文栏（左侧）',
              currentSentence: sentenceText,
              pairedSentence: pairedSentenceText,
            });

        let completion: { text: string; usedModel: string };
        try {
          completion = await runLlmRawCompletion({
            provider,
            model: sanitizedModel,
            endpointUrl: endpointCheck?.url || '',
            systemContent,
            userContent,
            deepseekThinking,
            qwenThinking,
            targetLang: 'zh-CN',
          });
        } catch {
          const freeResult = await callFreeDictionaryExplain({ selectedText, side, pairedSentenceText });
          const fallbackWord =
            preLookupWord ||
            extractLookupEnglishWordServer(freeResult.alignedSpan) ||
            extractLookupEnglishWordServer(freeResult.speakText);
          const fallbackEligible = isWordEtymologyEligibleServer(fallbackWord);
          const fallbackPhonetics = fallbackWord
            ? prePhoneticPromise && preLookupWord === fallbackWord
              ? await prePhoneticPromise
              : await fetchDualPhonetics(fallbackWord)
            : { phoneticUk: '', phoneticUs: '' };
          const fallbackEtym =
            fallbackWord && fallbackEligible
              ? includeEtymology
                ? analyzeOfflineEtymology(fallbackWord)
                : wordEtymologyCache.get(fallbackWord.toLowerCase()) || null
              : null;
          return {
            ...freeResult,
            phoneticUk: fallbackPhonetics.phoneticUk,
            phoneticUs: fallbackPhonetics.phoneticUs,
            lookupWord: fallbackWord || '',
            etymologyEligible: fallbackEligible,
            etymology: fallbackEtym,
          };
        }

        const parsed = extractJsonObjectFromLlm(completion.text) || {};
        const alignedSpan = typeof parsed.alignedSpan === 'string' ? parsed.alignedSpan.trim() : '';
        const speakText =
          typeof parsed.speakText === 'string' && parsed.speakText.trim()
            ? parsed.speakText.trim()
            : alignedSpan || selectedText;
        const rawExamples = Array.isArray(parsed.examples) ? parsed.examples : [];
        const examples = rawExamples
          .slice(0, 2)
          .map((ex: unknown) => {
            const o = ex && typeof ex === 'object' ? (ex as { en?: unknown; zh?: unknown }) : {};
            return {
              en: typeof o.en === 'string' ? o.en.trim() : '',
              zh: typeof o.zh === 'string' ? o.zh.trim() : '',
            };
          })
          .filter((ex) => ex.en || ex.zh);

        const lookupWord =
          preLookupWord ||
          extractLookupEnglishWordServer(alignedSpan) ||
          extractLookupEnglishWordServer(speakText);
        const etymologyEligible = isWordEtymologyEligibleServer(lookupWord);
        const phonetics = lookupWord
          ? prePhoneticPromise && preLookupWord === lookupWord
            ? await prePhoneticPromise
            : await fetchDualPhonetics(lookupWord)
          : { phoneticUk: '', phoneticUs: '' };

        let etymology: WordEtymologyPayload | null = null;
        if (lookupWord && etymologyEligible) {
          if (includeEtymology && parsed.etymology && typeof parsed.etymology === 'object') {
            etymology = sanitizeEtymologyPayload(parsed.etymology, lookupWord, 'ai');
            wordEtymologyCache.set(lookupWord.toLowerCase(), etymology);
          } else {
            // Return cached etymology if already computed earlier (0 extra tokens), otherwise null
            etymology = wordEtymologyCache.get(lookupWord.toLowerCase()) || null;
          }
        }

        const payload: DeepExplainPayload = {
          word: typeof parsed.word === 'string' && parsed.word.trim() ? parsed.word.trim() : selectedText,
          alignedSpan,
          phonetic: typeof parsed.phonetic === 'string' ? parsed.phonetic.trim() : '',
          phoneticUk: phonetics.phoneticUk,
          phoneticUs: phonetics.phoneticUs,
          lookupWord: lookupWord || '',
          etymologyEligible,
          etymology,
          partOfSpeech: typeof parsed.partOfSpeech === 'string' ? parsed.partOfSpeech.trim() : '',
          contextualMeaning:
            typeof parsed.contextualMeaning === 'string' && parsed.contextualMeaning.trim()
              ? parsed.contextualMeaning.trim()
              : completion.text.slice(0, 360),
          nuance: typeof parsed.nuance === 'string' ? parsed.nuance.trim() : '',
          examples,
          speakText,
          speakLang: detectLanguageCode(speakText),
          provider,
          model: completion.usedModel,
        };
        // Automatically cache newly explained English word metadata back into local SQLite base dictionary
        if (lookupWord) {
          try {
            const resolved = ecdictDb.resolveWordOrLemma(lookupWord);
            const canonical = resolved.canonicalWord || lookupWord.toLowerCase();
            ecdictDb.upsertBaseWord({
              word: canonical,
              phoneticUk: phonetics.phoneticUk || undefined,
              phoneticUs: phonetics.phoneticUs || undefined,
              pos: payload.partOfSpeech ? payload.partOfSpeech.split(/\s+/)[0] : undefined,
              translation: payload.alignedSpan && /[\u4e00-\u9fff]/.test(payload.alignedSpan) ? payload.alignedSpan : undefined,
              etymologySummary: etymology?.summary || undefined,
              etymologyMnemonic: etymology?.mnemonic || undefined,
              cognates: etymology?.cognates?.length ? etymology.cognates : undefined,
              examples: examples.length > 0 ? examples.slice(0, 2) : undefined,
              source: resolved.record ? resolved.record.source : 'reader-explain',
            });
          } catch {
            // non-fatal cache write-back
          }
        }
        explainCache.set(cacheKey, payload);
        return payload;
      })();

      inFlightExplain.set(cacheKey, task);
      try {
        const result = await task;
        const liveDictInfo = result.lookupWord ? buildDictBadgeInfo(result.lookupWord) : null;
        return res.json({ ...result, dictInfo: liveDictInfo, cached: false });
      } finally {
        inFlightExplain.delete(cacheKey);
      }
    } catch (error) {
      const statusCode =
        typeof error === 'object' && error !== null && 'statusCode' in error && typeof (error as { statusCode?: unknown }).statusCode === 'number'
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error ? error.message : '深度解析失败';
      return res.status(statusCode).json({ error: message });
    }
  });

  app.post('/api/tts', async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!rawText) {
        return res.status(400).json({ error: '朗读文本不能为空' });
      }
      const text = rawText.slice(0, 1200);
      const normalizedText = normalizeTextForSpeech(text);
      const mixedText = isMixedZhEnText(normalizedText);
      const dominantLang = detectDominantLanguage(normalizedText);
      const defaultEnglishAccent: 'en-US' | 'en-GB' = req.body?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
      const requestedAccent: 'en-US' | 'en-GB' | '' =
        req.body?.lang === 'en-GB' ? 'en-GB' : req.body?.lang === 'en-US' ? 'en-US' : '';
      const effectiveEnglishAccent: 'en-US' | 'en-GB' = requestedAccent || defaultEnglishAccent;
      const ttsEngine = ALLOWED_TTS_ENGINES.has(String(req.body?.ttsEngine))
        ? (String(req.body.ttsEngine) as 'edge-tts' | 'google-cloud-tts' | 'gemini-tts')
        : 'edge-tts';
      const edgeVoice = normalizeEdgeVoice(req.body?.edgeVoice);
      const geminiTtsModel = sanitizeModelId('gemini', req.body?.geminiTtsModel, 'gemini-3.8-flash-lite-tts').replace(
        /:medium$/,
        '',
      );
      const ttsStylePrompt =
        typeof req.body?.ttsStylePrompt === 'string' ? req.body.ttsStylePrompt.trim().slice(0, 200) : '';
      const voicePair = resolveUnifiedVoicePair(
        req.body?.voicePersona || req.body?.voiceName || req.body?.voiceZh || req.body?.voiceEn || 'Kore',
      );
      const speakingRate = Math.min(1.5, Math.max(0.7, Number(req.body?.speakingRate) || 1.0));

      const cacheKey =
        ttsEngine === 'edge-tts'
          ? `edge-tts|${edgeVoice}|${requestedAccent}|${defaultEnglishAccent}|${speakingRate}|${normalizedText}`
          : `${ttsEngine}|${ttsEngine === 'gemini-tts' ? geminiTtsModel : 'chirp3'}|${voicePair.persona}|${effectiveEnglishAccent}|${speakingRate}|${ttsStylePrompt}|${normalizedText}`;
      const cached = ttsCache.get(cacheKey);
      if (cached) {
        return res.json({ ...cached, cached: true });
      }

      const existingTts = inFlightTts.get(cacheKey);
      if (existingTts) {
        const payload = await existingTts;
        return res.json({ ...payload, cached: true });
      }

      const saJsonEnv = process.env.GOOGLE_CLOUD_TTS_SERVICE_ACCOUNT_JSON?.trim();
      const cloudKey = process.env.GOOGLE_CLOUD_TTS_API_KEY?.trim();

      if (ttsEngine === 'google-cloud-tts' && !saJsonEnv && !cloudKey) {
        return res.json({
          fallbackToBrowserSpeech: true,
          engine: 'system-tts',
          voiceName: '系统自带语音',
          englishAccent: effectiveEnglishAccent,
          reason: '未配置 Google Cloud TTS 凭据，已自动降级为系统自带语音',
        });
      }

      if (ttsEngine === 'gemini-tts' && !process.env.GEMINI_API_KEY) {
        return res.json({
          fallbackToBrowserSpeech: true,
          engine: 'system-tts',
          voiceName: '系统自带语音',
          englishAccent: effectiveEnglishAccent,
          reason: '未配置 Gemini API Key，已自动降级为系统自带语音',
        });
      }

      const task = (async (): Promise<CachedTtsPayload> => {
        if (ttsEngine === 'edge-tts') {
          const synthesized = await synthesizeWithEdgeTtsNode({
            text: normalizedText,
            edgeVoice,
            explicitAccent: requestedAccent,
            defaultEnglishAccent,
            speakingRate,
          });
          const payload: CachedTtsPayload = {
            audioContent: synthesized.audioBase64,
            mimeType: synthesized.mimeType,
            engine: 'edge-tts',
            model: synthesized.voiceId,
            voiceName: `微软神经语音 · ${synthesized.voiceLabel}`,
          };
          ttsCache.set(cacheKey, payload);
          return payload;
        }

        if (ttsEngine === 'google-cloud-tts' && (saJsonEnv || cloudKey)) {
          let gcpEndpoint = 'https://texttospeech.googleapis.com/v1/text:synthesize';
          const gcpHeaders: Record<string, string> = { 'Content-Type': 'application/json' };
          let ready = false;

          if (saJsonEnv) {
            const bearer = await getServerGcpAccessToken(saJsonEnv);
            if (bearer) {
              gcpHeaders.Authorization = `Bearer ${bearer}`;
              ready = true;
            }
          }
          if (!ready && cloudKey) {
            gcpEndpoint = `${gcpEndpoint}?key=${encodeURIComponent(cloudKey)}`;
            ready = true;
          }

          if (ready) {
            const synthesizeOneGcp = async (segText: string, segLang: 'zh-CN' | 'en-US', encoding: 'MP3' | 'LINEAR16') => {
              const useBritish = segLang !== 'zh-CN' && effectiveEnglishAccent === 'en-GB';
              const segVoice =
                segLang === 'zh-CN'
                  ? voicePair.zhVoice
                  : useBritish
                    ? voicePair.enGbVoice
                    : voicePair.enUsVoice;
              const languageCode = segLang === 'zh-CN' ? 'cmn-CN' : useBritish ? 'en-GB' : 'en-US';
              const audioConfig =
                encoding === 'LINEAR16'
                  ? { audioEncoding: 'LINEAR16', sampleRateHertz: 24000, speakingRate }
                  : { audioEncoding: 'MP3', speakingRate };
              const upstream = await fetchWithTimeout(gcpEndpoint, {
                method: 'POST',
                headers: gcpHeaders,
                body: JSON.stringify({
                  input: { text: segText },
                  voice: { languageCode, name: segVoice },
                  audioConfig,
                }),
              });
              if (!upstream.ok) return null;
              const data = (await upstream.json()) as { audioContent?: string };
              return data.audioContent || null;
            };

            const segments = segmentMixedBilingualText(normalizedText, {
              zhVoiceIsChirp3: effectiveEnglishAccent !== 'en-GB',
              bilingualMix: true,
            });

            if (mixedText && segments.length > 1) {
              const audioParts = await Promise.all(
                segments.map(async (seg) => {
                  const b64 = await synthesizeOneGcp(seg.text, seg.lang, 'LINEAR16');
                  return b64 ? { wavBytes: new Uint8Array(Buffer.from(b64, 'base64')), pauseAfterMs: seg.pauseAfterMs } : null;
                }),
              );
              if (audioParts.every((p) => p !== null)) {
                const stitched = stitchLinear16WavSegments(
                  audioParts as Array<{ wavBytes: Uint8Array; pauseAfterMs: number }>,
                );
                const payload: CachedTtsPayload = {
                  audioContent: Buffer.from(stitched).toString('base64'),
                  mimeType: 'audio/wav',
                  engine: 'google-cloud-tts',
                  voiceName: `Chirp 3: HD · ${voicePair.persona} (中/${effectiveEnglishAccent === 'en-GB' ? '英' : '美'})`,
                  bilingualStitched: true,
                  segmentCount: segments.length,
                };
                ttsCache.set(cacheKey, payload);
                return payload;
              }
            }

            const singleAudio = await synthesizeOneGcp(normalizedText, dominantLang, 'MP3');
            if (singleAudio) {
              const payload: CachedTtsPayload = {
                audioContent: singleAudio,
                mimeType: 'audio/mp3',
                engine: 'google-cloud-tts',
                voiceName: `Chirp 3: HD · ${voicePair.persona}${dominantLang !== 'zh-CN' ? (effectiveEnglishAccent === 'en-GB' ? ' (英音)' : ' (美音)') : ''}`,
              };
              ttsCache.set(cacheKey, payload);
              return payload;
            }
          }
        }

        if (!process.env.GEMINI_API_KEY) {
          throw Object.assign(new Error('未配置云端语音凭据，已降级为系统语音。'), { statusCode: 503 });
        }

        const targetModel = ttsEngine === 'gemini-tts' ? geminiTtsModel : 'gemini-3.8-flash-lite-tts';
        const isGemini38 = /^gemini-3\.8-/i.test(targetModel);
        const geminiVoice = voicePair.persona || mapCloudVoiceToGeminiVoice(voicePair.persona, dominantLang);
        const basePaceCue =
          speakingRate >= 1.15
            ? 'Crisp, brisk, clear studio pronunciation'
            : speakingRate <= 0.9
              ? 'Calm, measured, crystal-clear studio pronunciation'
              : 'Natural, refined, articulate studio voice';
        const accentCue =
          dominantLang !== 'zh-CN' || mixedText
            ? effectiveEnglishAccent === 'en-GB'
              ? 'Authentic Received Pronunciation British English accent (en-GB)'
              : 'Authentic General American English accent (en-US)'
            : '';
        const paceCue = [
          ttsStylePrompt || basePaceCue,
          accentCue,
          mixedText
            ? `Fluent bilingual Mandarin Chinese and native ${effectiveEnglishAccent === 'en-GB' ? 'British' : 'American'} English speaker: pronounce Chinese smoothly in standard Mandarin and English words with authentic native ${effectiveEnglishAccent === 'en-GB' ? 'British' : 'American'} English accent, transitioning seamlessly between languages without awkward pauses.`
            : '',
        ]
          .filter(Boolean)
          .join('. ');

        const partPayload = isGemini38
          ? {
              text: normalizedText,
              speechMetadata: {
                style: paceCue,
              },
            }
          : {
              text:
                effectiveEnglishAccent === 'en-GB' && (dominantLang !== 'zh-CN' || mixedText)
                  ? `Pronounce English words clearly with a British English accent: ${normalizedText}`
                  : requestedAccent === 'en-US'
                    ? `Pronounce clearly with an American English accent: ${normalizedText}`
                    : ttsStylePrompt
                      ? `Say in a ${ttsStylePrompt} tone: ${normalizedText}`
                      : normalizedText,
            };

        const response = await ttsAi.models.generateContent({
          model: targetModel,
          contents: [
            {
              role: 'user',
              parts: [partPayload],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: geminiVoice },
              },
            },
          },
        });

        const inlineData = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        const base64Audio = inlineData?.data;
        if (!base64Audio) {
          throw Object.assign(new Error('Gemini-TTS 未返回音频流，请重试。'), { statusCode: 502 });
        }

        const wavBase64 = ensureWavBase64(base64Audio, inlineData?.mimeType);
        const payload: CachedTtsPayload = {
          audioContent: wavBase64,
          mimeType: 'audio/wav',
          engine: 'gemini-tts',
          model: targetModel,
          voiceName: `${targetModel} · ${geminiVoice}${requestedAccent === 'en-GB' ? ' (UK)' : requestedAccent === 'en-US' ? ' (US)' : ''}`,
        };
        ttsCache.set(cacheKey, payload);
        return payload;
      })();

      inFlightTts.set(cacheKey, task);
      try {
        const payload = await task;
        return res.json({ ...payload, cached: false });
      } finally {
        inFlightTts.delete(cacheKey);
      }
    } catch (error) {
      const rawMessage = error instanceof Error ? error.message : '语音合成失败';
      const isQuotaExceeded = /429|RESOURCE_EXHAUSTED|quota/i.test(rawMessage);
      if (isQuotaExceeded) {
        return res.status(429).json({
          fallbackToBrowserSpeech: true,
          quotaExceeded: true,
          error:
            '网页预览免费语音额度（10次/日）已用完，已自动切换为浏览器本地语音。导出 Chrome 插件后填入自己的 Gemini 或 Google Cloud TTS 密钥即可无限制朗读。',
        });
      }
      if (String(req.body?.ttsEngine || 'edge-tts') === 'edge-tts') {
        return res.json({
          fallbackToBrowserSpeech: true,
          engine: 'system-tts',
          voiceName: '系统自带语音',
          reason: '微软免费语音暂时不可用，已自动降级为系统自带语音',
        });
      }
      return res.status(500).json({
        fallbackToBrowserSpeech: true,
        error: '云端语音合成暂时不可用，已切换为浏览器本地语音。',
      });
    }
  });

  // Pre-serialized + pre-gzipped /api/extension/files cache (keyed by mtime signature -> <0.5ms responses)
  let cachedFilesResponse: { sig: string; etag: string; raw: Buffer; gz: Buffer } | null = null;

  app.get('/api/extension/files', async (req, res) => {
    try {
      const files = await Promise.all(
        ALLOWED_EXTENSION_FILES.map(async (name) => {
          const f = await readExtensionFileCached(name);
          const entryMeta = extensionFileCache.get(name);
          return { name: f.name, content: f.content, size: f.size, mtimeMs: entryMeta?.mtimeMs || 0 };
        }),
      );
      const sig = files.map((f) => `${f.name}:${f.mtimeMs}`).join('|');
      if (!cachedFilesResponse || cachedFilesResponse.sig !== sig) {
        const payload = { files: files.map(({ name, content, size }) => ({ name, content, size })) };
        const raw = Buffer.from(JSON.stringify(payload), 'utf-8');
        const gz = await new Promise<Buffer>((resolve, reject) => {
          zlib.gzip(raw, { level: 4 }, (err, buf) => (err ? reject(err) : resolve(buf)));
        });
        const etag = `"lumina-files-${crypto.createHash('sha1').update(sig).digest('hex').slice(0, 12)}"`;
        cachedFilesResponse = { sig, etag, raw, gz };
      }

      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('ETag', cachedFilesResponse.etag);
      res.setHeader('Vary', 'Accept-Encoding');
      if (req.headers['if-none-match'] === cachedFilesResponse.etag) {
        return res.status(304).end();
      }
      const wantsGzip = /\bgzip\b/i.test(String(req.headers['accept-encoding'] || ''));
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (wantsGzip) {
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(cachedFilesResponse.gz.length));
        return res.status(200).send(cachedFilesResponse.gz);
      }
      res.setHeader('Content-Length', String(cachedFilesResponse.raw.length));
      return res.status(200).send(cachedFilesResponse.raw);
    } catch (error) {
      const message = error instanceof Error ? error.message : '读取扩展源码失败';
      res.status(500).json({ error: message });
    }
  });

  const buildExtensionZip = async (body: Record<string, unknown> = {}) => {
    const provider = ALLOWED_PROVIDERS.has(body.provider as ServerProvider) ? (body.provider as ServerProvider) : 'deepseek';
    const targetLang = ALLOWED_TARGET_LANGS.has(String(body.targetLang)) ? String(body.targetLang) : 'zh-CN';
    const style = ALLOWED_STYLES.has(String(body.style)) ? String(body.style) : 'natural';
    const triggerMode = ALLOWED_TRIGGERS.has(String(body.triggerMode)) ? String(body.triggerMode) : 'icon';
    const theme = ALLOWED_THEMES.has(String(body.theme)) ? String(body.theme) : 'adaptive';
    const popoverFontSize = Math.min(20, Math.max(12, Math.round(Number(body.popoverFontSize) || 14)));
    const deepseekThinking = sanitizeDeepSeekThinking(body.deepseekThinking);
    const qwenThinking = sanitizeQwenThinking(body.qwenThinking);
    const speakingRate = Math.min(1.4, Math.max(0.75, Number(body.speakingRate) || 1.0));
    const voicePersona = normalizeVoicePersona(body.voicePersona || body.voiceZh || body.voiceEn, 'Kore');
    const edgeVoice = normalizeEdgeVoice(body.edgeVoice || DEFAULT_EDGE_VOICE);
    const englishAccent: 'en-US' | 'en-GB' = body.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
    const ttsEngine = ALLOWED_TTS_ENGINES.has(String(body.ttsEngine)) ? String(body.ttsEngine) : 'edge-tts';
    const geminiTtsModel = sanitizeModelId('gemini', body.geminiTtsModel, 'gemini-3.8-flash-lite-tts').replace(
      /:medium$/,
      '',
    );
    const ttsStylePrompt = typeof body.ttsStylePrompt === 'string' ? body.ttsStylePrompt.trim().slice(0, 200) : '';

    // Pack manifest.json and all extension files directly at the ZIP root using our PKWARE APPNOTE 6.3.x
    // bit-exact pre-compressed ZIP builder (<1ms assembly, 100% compatible with macOS Archive Utility & Windows Explorer).
    const [extensionFiles, vendorEntries] = await Promise.all([
      Promise.all(ALLOWED_EXTENSION_FILES.map((name) => readExtensionFileCached(name))),
      getVendorPreparedZipEntries(),
    ]);

    const entries: PreparedZipEntry[] = [];

    for (const file of extensionFiles) {
      if (file.name === 'config-defaults.js') {
        const customDefaults = {
          provider,
          targetLang,
          style,
          triggerMode,
          theme,
          popoverFontSize,
          deepseekThinking,
          qwenThinking,
          models: {
            gemini: sanitizeModelId('gemini', body.geminiModel, 'gemini-3.1-flash-lite').replace(/:medium$/, ''),
            deepseek: sanitizeModelId('deepseek', body.deepseekModel, 'deepseek-flash'),
            qwen: sanitizeModelId('qwen', body.qwenModel, 'qwen3.8-flash'),
            youdao: sanitizeModelId('youdao', body.youdaoDomain, 'general'),
            bing: 'bing-web-free',
            google: 'gtx-free',
          },
          endpoints: {
            gemini: sanitizeExportHttpsUrl(body.geminiEndpoint, DEFAULT_PROVIDER_ENDPOINTS.gemini),
            deepseek: sanitizeExportHttpsUrl(body.deepseekEndpoint, DEFAULT_PROVIDER_ENDPOINTS.deepseek),
            qwen: sanitizeExportHttpsUrl(body.qwenEndpoint, DEFAULT_PROVIDER_ENDPOINTS.qwen),
            youdao: sanitizeExportHttpsUrl(body.youdaoEndpoint, DEFAULT_PROVIDER_ENDPOINTS.youdao),
            bing: 'https://www.bing.com/translator',
            google: 'https://translate.googleapis.com/translate_a/single',
            geminiTts: sanitizeExportHttpsUrl(body.geminiTtsEndpoint, DEFAULT_PROVIDER_ENDPOINTS.gemini),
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
          tts: {
            enabled: true,
            engine: ttsEngine,
            defaultMigratedToEdge: true,
            edgeVoice,
            authMode: 'service_account',
            geminiTtsModel,
            ttsStylePrompt,
            voicePersona,
            englishAccent,
            speakingRate,
            pitch: 0,
          },
        };

        const modelsBlockStart = file.content.indexOf('const LUMINA_PROVIDER_MODELS =');
        const modelsTail =
          modelsBlockStart !== -1
            ? file.content.slice(modelsBlockStart)
            : `if (typeof globalThis !== 'undefined') {\n  globalThis.LUMINA_DEFAULTS = LUMINA_DEFAULTS;\n}\n`;

        const configCode = `// Lumina Translate — Default Configuration (Exported from Studio)\nconst LUMINA_DEFAULTS = ${JSON.stringify(customDefaults, null, 2)};\n\n${modelsTail}`;
        entries.push(prepareZipEntry({ name: file.name, data: Buffer.from(configCode, 'utf-8') }));
      } else {
        entries.push(file.zipEntry);
      }
    }

    // Append pre-compressed offline vendor parsers (pdf.js + jszip), bundled offline ECDICT + 10 exam wordbooks, and stored PNG icons
    for (const vf of vendorEntries) {
      entries.push(vf);
    }
    const vocabBundle = getOfflineVocabPreparedZipEntries();
    for (const vocabEntry of vocabBundle.entries) {
      entries.push(vocabEntry);
    }
    for (const iconEntry of CRYSTAL_ICON_ZIP_ENTRIES) {
      entries.push(iconEntry);
    }

    return { ...assembleStandardZip(entries), vocabStats: vocabBundle.stats };
  };

  // Pre-warm ZIP caches asynchronously at startup so even the very first export completes quickly
  void Promise.all([
    Promise.all(ALLOWED_EXTENSION_FILES.map((name) => readExtensionFileCached(name))),
    getVendorPreparedZipEntries(),
    Promise.resolve().then(() => getOfflineVocabPreparedZipEntries()),
  ]).catch(() => {});

  const getExtensionVersion = async () => {
    try {
      const manifestFile = await readExtensionFileCached('manifest.json');
      const m = JSON.parse(manifestFile.content) as { version?: string };
      return m.version || '1.7.13';
    } catch {
      return '1.7.13';
    }
  };

  const sendExtensionZipResponse = async (
    req: express.Request,
    res: express.Response,
    body: Record<string, unknown>,
  ) => {
    const version = await getExtensionVersion();
    const built = await buildExtensionZip(body);
    const fileName = `Lumina-Translate-Extension-v${version}.zip`;

    // Proxy-immune JSON Base64 transport (automatic fallback if binary stream is ever altered)
    if (req.query.encoding === 'base64') {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      return res.status(200).json({
        version,
        fileName,
        byteLength: built.buffer.length,
        crc32: built.crc32Hex,
        entryCount: built.entryCount,
        vocabStats: built.vocabStats,
        base64: built.buffer.toString('base64'),
      });
    }

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Encoding', 'identity');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Lumina-Version', version);
    res.setHeader('X-Lumina-Zip-Size', String(built.buffer.length));
    res.setHeader('X-Lumina-Zip-Crc32', built.crc32Hex);
    res.setHeader('X-Lumina-Vocab-Books', String(built.vocabStats.bookCount));
    res.setHeader('X-Lumina-Vocab-Words', String(built.vocabStats.dictWordCount));
    res.setHeader('X-Lumina-Vocab-Mappings', String(built.vocabStats.mappingCount));
    res.setHeader('Content-Length', String(built.buffer.length));
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    return res.status(200).send(built.buffer);
  };

  app.get('/api/extension/download', async (req, res) => {
    try {
      await sendExtensionZipResponse(req, res, {});
    } catch (error) {
      const message = error instanceof Error ? error.message : '打包扩展失败';
      res.status(500).json({ error: message });
    }
  });

  app.post('/api/extension/download', async (req, res) => {
    try {
      await sendExtensionZipResponse(req, res, (req.body ?? {}) as Record<string, unknown>);
    } catch (error) {
      const message = error instanceof Error ? error.message : '打包扩展失败';
      res.status(500).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '1y',
        immutable: true,
      }),
    );
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Lumina Translate server listening on http://localhost:${PORT}`);
  });
}

startServer();
