import {
  escapeSsmlXml,
  formatEdgeRate,
  resolveEdgeTtsVoice,
  uint8ArrayToBase64,
} from '../../shared/tts-utils/index.ts';
import { fetchWithTimeout, getBingWebSession } from '../providers/index.ts';

export const EDGE_TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_CHROMIUM_FULL_VERSION = '143.0.3650.75';
const EDGE_CHROMIUM_MAJOR = '143';
const EDGE_SEC_MS_GEC_VERSION = `2-${EDGE_CHROMIUM_FULL_VERSION}`;
const EDGE_TTS_ORIGIN = 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold';
const EDGE_TTS_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_CHROMIUM_MAJOR}.0.0.0 Safari/537.36 Edg/${EDGE_CHROMIUM_MAJOR}.0.0.0`;
const EDGE_DNR_RULE_ID = 94812;

const WIN_EPOCH = 11644473600;
const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];
const SHA256_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a,
  0x6c006f49, 0x04bd35ab, 0xfeb0a7e4, 0x03effbd2,
];
const SHA256_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491, 0xc0dd25a0,
  0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33, 0xd258b060, 0x72766564,
];
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const SHA256_ADJUSTMENT = 0xc9dc06a7;
const SHA256_BLOCK_K = [...SHA256_K.slice(0, 14), SHA256_ADJUSTMENT, ...SHA256_K.slice(15)];
const CS64_COEFFICIENTS: Array<[number, number]> = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];

let clockSkewSeconds = 0;
let cachedGecBucket = -1;
let cachedGecToken = '';
let dnrInitialized = false;

function rotr32(v: number, n: number): number {
  return ((v >>> n) | (v << (32 - n))) >>> 0;
}
function rol16(v: number): number {
  return ((v << 16) | (v >>> 16)) >>> 0;
}
function sigma0(v: number): number {
  return (rotr32(v, 7) ^ rotr32(v, 18) ^ (v >>> 3)) >>> 0;
}
function sigma1(v: number): number {
  return (rotr32(v, 17) ^ rotr32(v, 19) ^ (v >>> 10)) >>> 0;
}

function expandSchedule(words: number[], firstWord = 16): void {
  for (let i = firstWord; i < 64; i++) {
    words[i] = (sigma1(words[i - 2]) + words[i - 7] + sigma0(words[i - 15]) + words[i - 16]) >>> 0;
  }
}

function sha256Rounds(state: number[], words: number[], firstRound = 0): number[] {
  let [a, b, c, d, e, f, g, h] = state;
  const k = firstRound === 14 ? SHA256_BLOCK_K : SHA256_K;
  for (let i = firstRound; i < 64; i++) {
    const S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
    const ch = (g ^ (e & (f ^ g))) >>> 0;
    const t1 = (h + S1 + ch + k[i] + words[i]) >>> 0;
    const S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
    const maj = ((a & b) | (c & (a | b))) >>> 0;
    const t2 = (S0 + maj) >>> 0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }
  return [a, b, c, d, e, f, g, h];
}

function sha256DigestV2(data: Uint8Array): Uint8Array {
  const totalLen = 57 + data.length;
  const rem = data.subarray(7);
  const zeroPad = (55 - (totalLen % 64) + 64) % 64;
  const padded = new Uint8Array(rem.length + 1 + zeroPad + 8);
  padded.set(rem, 0);
  padded[rem.length] = 0x80;
  const dv = new DataView(padded.buffer, padded.byteOffset, padded.byteLength);
  dv.setBigUint64(padded.length - 8, BigInt(totalLen) * 8n, false);

  const salt7 = data.subarray(0, 7);
  const initWords = new Array<number>(64).fill(0);
  initWords[14] = ((salt7[0] << 16) | (salt7[1] << 8) | salt7[2]) >>> 0;
  initWords[15] = ((salt7[3] << 24) | (salt7[4] << 16) | (salt7[5] << 8) | salt7[6]) >>> 0;
  for (let i = 16; i < 30; i++) {
    let val = SHA256_SCHEDULE[i - 16];
    if (i - 2 >= 14) {
      const s1 = sigma1(initWords[i - 2]);
      val = (val + (i === 16 ? (s1 ^ 0x000b92c0) >>> 0 : s1)) >>> 0;
    }
    if (i - 7 >= 14) val = (val + initWords[i - 7]) >>> 0;
    if (i - 15 >= 14) {
      const s0 = sigma0(initWords[i - 15]);
      val = (val + (i === 29 ? (s0 ^ 0x059c0b80) >>> 0 : s0)) >>> 0;
    }
    initWords[i] = val >>> 0;
  }
  initWords[30] =
    (sigma1(initWords[28]) + initWords[23] + sigma0(initWords[15]) + initWords[14] + SHA256_ADJUSTMENT - SHA256_K[14]) >>> 0;
  expandSchedule(initWords, 31);
  const initWorking = sha256Rounds(SHA256_STATE, initWords, 14);
  let state = SHA256_INITIAL.map((x, idx) => (x + initWorking[idx]) >>> 0);

  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Array<number>(64).fill(0);
    for (let i = 0; i < 16; i++) words[i] = dv.getUint32(offset + i * 4, false);
    expandSchedule(words, 16);
    const working = sha256Rounds(state, words, 0);
    state = state.map((x, idx) => (x + working[idx]) >>> 0);
  }
  const out = new Uint8Array(32);
  const outDv = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) outDv.setUint32(i * 4, state[i], false);
  return out;
}

function cs64Digest(data: Uint8Array, digest: Uint8Array): [number, number] {
  const dv = new DataView(digest.buffer, digest.byteOffset, digest.byteLength);
  const keyA = (dv.getUint32(0, true) | 1) >>> 0;
  const keyB = (dv.getUint32(4, true) | 1) >>> 0;
  const factorA = Math.imul(keyA, 0x82893933) >>> 0;
  const factorB = Math.imul(keyB, 0x82893933) >>> 0;
  const terms: number[] = [];
  const offsets: number[] = [];

  for (let i = 0; i < CS64_COEFFICIENTS.length; i++) {
    const [coeff, off] = CS64_COEFFICIENTS[i];
    terms.push(Math.imul(coeff, i % 2 === 0 ? factorA : factorB) >>> 0);
    offsets.push(off >>> 0);
  }

  const prefixed = new Uint8Array(1 + data.length);
  prefixed[0] = 0;
  prefixed.set(data, 1);
  const padBytes = (4 - (prefixed.length % 4)) % 4;
  const wordCountRaw = (prefixed.length + padBytes) / 4;
  const wordCount = wordCountRaw % 2 === 1 ? wordCountRaw + 1 : wordCountRaw;
  const wordBuf = new Uint8Array(wordCount * 4);
  wordBuf.set(prefixed, 0);
  const wDv = new DataView(wordBuf.buffer);

  for (let i = 0; i < wordCount; i++) {
    const word = wDv.getUint32(i * 4, true);
    let term = Math.imul(word, i % 2 === 0 ? keyA : keyB) >>> 0;
    let offset = Math.imul(rol16(word), i % 2 === 0 ? 0xef0569fb : 0xc31713db) >>> 0;
    if (i === 0) {
      term = (term + Math.imul(0xf2f90b1a, factorA)) >>> 0;
      offset = (offset + 0x0b1a0000) >>> 0;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  }

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let i = 0; i < terms.length; i += 2) {
    const x = terms[i];
    const y = terms[i + 1];
    let t = rol16((offsets[i] + x) >>> 0);
    let q = Math.imul(t, 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + ((Math.imul(rol16(q), 0xc3efea97) + q) >>> 0)) >>> 0;

    t = rol16((offsets[i + 1] + y) >>> 0);
    q = Math.imul(t, 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;

    t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    state = Math.imul(rol16(Math.imul(rol16(t), 0x7c932b89) >>> 0), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }
  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function bytesToUpperHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0').toUpperCase();
  return out;
}

export function generateSecMsGecV2(unixSeconds?: number): string {
  const isCustom = typeof unixSeconds === 'number';
  const baseSec = isCustom ? unixSeconds : Date.now() / 1000 + clockSkewSeconds;
  let ticks = Math.floor(baseSec) + WIN_EPOCH;
  ticks -= ticks % 300;
  if (!isCustom && ticks === cachedGecBucket && cachedGecToken) return cachedGecToken;
  const strToHash = `${(BigInt(ticks) * 10000000n).toString()}${EDGE_TRUSTED_CLIENT_TOKEN}`;
  const data = new TextEncoder().encode(strToHash);
  const digest = sha256DigestV2(data);
  const [w0, w1] = cs64Digest(data, digest);
  const csBuf = new Uint8Array(8);
  const csDv = new DataView(csBuf.buffer);
  csDv.setUint32(0, w0, true);
  csDv.setUint32(4, w1, true);
  const token = `${bytesToUpperHex(csBuf)}-${bytesToUpperHex(digest)}`;
  if (!isCustom) {
    cachedGecBucket = ticks;
    cachedGecToken = token;
  }
  return token;
}

function randomHex16(upper = false): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return upper ? hex.toUpperCase() : hex;
}

async function ensureEdgeTtsDnrRule(): Promise<boolean> {
  if (dnrInitialized) return true;
  if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest?.updateDynamicRules) {
    return false;
  }
  try {
    const muid = randomHex16(true);
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [EDGE_DNR_RULE_ID],
      addRules: [
        {
          id: EDGE_DNR_RULE_ID,
          priority: 1,
          action: {
            type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
            requestHeaders: [
              {
                header: 'Origin',
                operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                value: EDGE_TTS_ORIGIN,
              },
              {
                header: 'User-Agent',
                operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                value: EDGE_TTS_UA,
              },
              {
                header: 'Cookie',
                operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                value: `muid=${muid};`,
              },
            ],
          },
          condition: {
            urlFilter: '||speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1',
            resourceTypes: [chrome.declarativeNetRequest.ResourceType.WEBSOCKET],
          },
        },
      ],
    });
    dnrInitialized = true;
    return true;
  } catch {
    return false;
  }
}

async function calibrateEdgeClockSkew(): Promise<boolean> {
  try {
    const res = await fetchWithTimeout('https://speech.platform.bing.com/', { method: 'HEAD' }, 3500);
    const dateHdr = res.headers.get('date');
    if (dateHdr) {
      const serverMs = Date.parse(dateHdr);
      if (!Number.isNaN(serverMs)) {
        const skew = serverMs / 1000 - Date.now() / 1000;
        if (Math.abs(skew) > 30) {
          clockSkewSeconds = skew;
          cachedGecBucket = -1;
          cachedGecToken = '';
          return true;
        }
      }
    }
  } catch {
    // ignore
  }
  return false;
}

function synthesizeEdgeWsBytes(ssml: string, timeoutMs = 9000): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const connId = randomHex16(false);
    const token = generateSecMsGecV2();
    const url =
      `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1` +
      `?TrustedClientToken=${EDGE_TRUSTED_CLIENT_TOKEN}&ConnectionId=${connId}` +
      `&Sec-MS-GEC=${token}&Sec-MS-GEC-Version=${EDGE_SEC_MS_GEC_VERSION}`;

    let settled = false;
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    const decoder = new TextDecoder('utf-8');
    let ws: WebSocket;

    const cleanup = () => {
      clearTimeout(timer);
      try {
        if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
          ws.close();
        }
      } catch {
        // ignore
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
      let off = 0;
      for (const c of chunks) {
        merged.set(c, off);
        off += c.length;
      }
      resolve(merged);
    };

    const doneErr = (msg: string) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const timer = setTimeout(() => doneErr('微软神经语音连接超时'), timeoutMs);
    ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      const ts = new Date().toISOString();
      ws.send(
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
          JSON.stringify({
            context: {
              synthesis: {
                audio: {
                  metadataoptions: { sentenceBoundaryEnabled: 'false', wordBoundaryEnabled: 'false' },
                  outputFormat: 'audio-24khz-48kbitrate-mono-mp3',
                },
              },
            },
          }),
      );
      ws.send(
        `X-RequestId:${randomHex16(false)}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}\r\nPath:ssml\r\n\r\n${ssml}`,
      );
    };

    ws.onmessage = (event) => {
      if (typeof event.data === 'string') {
        if (event.data.includes('Path:turn.end')) doneOk();
        return;
      }
      if (event.data instanceof ArrayBuffer) {
        const view = new Uint8Array(event.data);
        if (view.length >= 2) {
          const headerLen = (view[0] << 8) | view[1];
          if (2 + headerLen <= view.length) {
            const hdr = decoder.decode(view.subarray(2, 2 + headerLen));
            if (hdr.includes('Path:audio')) {
              const slice = view.subarray(2 + headerLen);
              if (slice.length > 0) {
                chunks.push(slice);
                totalBytes += slice.length;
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

function splitForBingTts(text: string, maxChars = 175): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];
  const chunks: string[] = [];
  let rem = clean;
  while (rem.length > maxChars) {
    const win = rem.slice(0, maxChars);
    let cut = win.lastIndexOf(' ');
    if (cut < Math.floor(maxChars * 0.4)) cut = maxChars;
    chunks.push(rem.slice(0, cut).trim());
    rem = rem.slice(cut).trim();
  }
  if (rem) chunks.push(rem);
  return chunks;
}

async function synthesizeBingHttpsBytes(
  text: string,
  resolved: { voiceId: string; xmlLang: string },
  rateStr: string,
): Promise<Uint8Array> {
  const chunks = splitForBingTts(text, 175);
  await getBingWebSession(false);
  const parts: Uint8Array[] = [];

  for (const chunkText of chunks) {
    const ssml = `<speak version="1.0" xml:lang="${resolved.xmlLang}"><voice xml:lang="${resolved.xmlLang}" name="${resolved.voiceId}"><prosody rate="${rateStr}">${escapeSsmlXml(chunkText)}</prosody></voice></speak>`;
    const run = async (forceRefresh: boolean) => {
      const session = await getBingWebSession(forceRefresh);
      session.count += 1;
      const url = `${session.baseOrigin}/tfettts?isVertical=1&IG=${encodeURIComponent(session.ig)}&IID=${encodeURIComponent(`${session.iid}.${session.count}`)}`;
      const res = await fetchWithTimeout(
        url,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ ssml, token: session.token, key: session.key }).toString(),
        },
        9000,
      );
      if (!res.ok) throw new Error(`Bing TTS HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (bytes.length < 64) throw new Error('Bing TTS 返回空音频');
      return bytes;
    };
    try {
      parts.push(await run(false));
    } catch {
      parts.push(await run(true));
    }
  }

  let total = 0;
  for (const p of parts) total += p.length;
  const merged = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    merged.set(p, off);
    off += p.length;
  }
  return merged;
}

export async function synthesizeEdgeNeuralAudio(params: {
  text: string;
  edgeVoice?: string;
  explicitAccent?: 'en-US' | 'en-GB' | '';
  defaultEnglishAccent: 'en-US' | 'en-GB';
  speakingRate: number;
}): Promise<{ bytes: Uint8Array; base64: string; mimeType: string; voiceId: string; voiceLabel: string }> {
  const resolved = resolveEdgeTtsVoice(params);
  const rateStr = formatEdgeRate(params.speakingRate);

  let bytes: Uint8Array | null = null;
  let primaryErr: unknown = null;

  try {
    bytes = await synthesizeBingHttpsBytes(params.text, resolved, rateStr);
  } catch (err) {
    primaryErr = err;
  }

  if (!bytes) {
    const dnrOk = await ensureEdgeTtsDnrRule();
    if (!dnrOk) {
      throw primaryErr instanceof Error ? primaryErr : new Error('Edge TTS 网络头规则不可用');
    }
    const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${resolved.xmlLang}'><voice name='${resolved.voiceId}'><prosody pitch='+0Hz' rate='${rateStr}' volume='+0%'>${escapeSsmlXml(params.text)}</prosody></voice></speak>`;
    try {
      bytes = await synthesizeEdgeWsBytes(ssml, 9000);
    } catch (wsErr) {
      const recalibrated = await calibrateEdgeClockSkew();
      if (!recalibrated) throw wsErr;
      bytes = await synthesizeEdgeWsBytes(ssml, 9000);
    }
  }

  return {
    bytes,
    base64: uint8ArrayToBase64(bytes),
    mimeType: 'audio/mpeg',
    voiceId: resolved.voiceId,
    voiceLabel: resolved.label,
  };
}
