export interface BilingualSegment {
  lang: 'zh-CN' | 'en-US';
  text: string;
  pauseAfterMs: number;
}

export interface EdgeVoiceSpec {
  id: string;
  label: string;
  gender: 'female' | 'male';
  locale: 'en-US' | 'zh-CN' | 'en-GB';
  multilingual: boolean;
}

export const EDGE_VOICE_MAP: Record<string, EdgeVoiceSpec> = {
  'en-US-AvaMultilingualNeural': {
    id: 'en-US-AvaMultilingualNeural',
    label: 'Ava · 旗舰双语女声',
    gender: 'female',
    locale: 'en-US',
    multilingual: true,
  },
  'zh-CN-XiaoxiaoNeural': {
    id: 'zh-CN-XiaoxiaoNeural',
    label: '晓晓 (Xiaoxiao) · 中文女声',
    gender: 'female',
    locale: 'zh-CN',
    multilingual: false,
  },
  'en-GB-SoniaNeural': {
    id: 'en-GB-SoniaNeural',
    label: 'Sonia · 英式女声',
    gender: 'female',
    locale: 'en-GB',
    multilingual: false,
  },
  'en-US-AndrewMultilingualNeural': {
    id: 'en-US-AndrewMultilingualNeural',
    label: 'Andrew · 旗舰双语男声',
    gender: 'male',
    locale: 'en-US',
    multilingual: true,
  },
  'zh-CN-YunxiNeural': {
    id: 'zh-CN-YunxiNeural',
    label: '云希 (Yunxi) · 中文男声',
    gender: 'male',
    locale: 'zh-CN',
    multilingual: false,
  },
  'en-GB-RyanNeural': {
    id: 'en-GB-RyanNeural',
    label: 'Ryan · 英式男声',
    gender: 'male',
    locale: 'en-GB',
    multilingual: false,
  },
};

export const DEFAULT_EDGE_VOICE = 'en-US-AvaMultilingualNeural';

export const SHARED_CHIRP3_PERSONAS = new Set([
  'Kore',
  'Aoede',
  'Leda',
  'Zephyr',
  'Charon',
  'Fenrir',
  'Puck',
  'Orus',
]);

export function normalizeEdgeVoice(raw?: unknown): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s && EDGE_VOICE_MAP[s] ? s : DEFAULT_EDGE_VOICE;
}

export function resolveEdgeTtsVoice(params: {
  edgeVoice?: string;
  text: string;
  explicitAccent?: 'en-US' | 'en-GB' | '';
  defaultEnglishAccent: 'en-US' | 'en-GB';
}): { voiceId: string; xmlLang: string; label: string } {
  const base = EDGE_VOICE_MAP[normalizeEdgeVoice(params.edgeVoice)];
  const isFemale = base.gender === 'female';
  const hasZh = /[\u4e00-\u9fff]/.test(params.text);
  const hasEn = /[A-Za-z]/.test(params.text);

  if (params.explicitAccent === 'en-GB') {
    const id = isFemale ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural';
    return { voiceId: id, xmlLang: 'en-GB', label: EDGE_VOICE_MAP[id].label };
  }
  if (params.explicitAccent === 'en-US') {
    const id = isFemale ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural';
    return { voiceId: id, xmlLang: 'en-US', label: EDGE_VOICE_MAP[id].label };
  }
  if (hasZh && !hasEn && base.locale === 'en-GB') {
    const id = isFemale ? 'zh-CN-XiaoxiaoNeural' : 'zh-CN-YunxiNeural';
    return { voiceId: id, xmlLang: 'zh-CN', label: EDGE_VOICE_MAP[id].label };
  }
  if (hasZh && hasEn && base.locale === 'en-GB') {
    const id = isFemale ? 'en-US-AvaMultilingualNeural' : 'en-US-AndrewMultilingualNeural';
    return { voiceId: id, xmlLang: 'en-US', label: EDGE_VOICE_MAP[id].label };
  }
  if (hasEn && !hasZh && base.locale === 'zh-CN') {
    const id =
      params.defaultEnglishAccent === 'en-GB'
        ? isFemale
          ? 'en-GB-SoniaNeural'
          : 'en-GB-RyanNeural'
        : isFemale
          ? 'en-US-AvaMultilingualNeural'
          : 'en-US-AndrewMultilingualNeural';
    return { voiceId: id, xmlLang: EDGE_VOICE_MAP[id].locale, label: EDGE_VOICE_MAP[id].label };
  }
  if (hasEn && !hasZh && params.defaultEnglishAccent === 'en-GB' && base.locale === 'en-US') {
    const id = isFemale ? 'en-GB-SoniaNeural' : 'en-GB-RyanNeural';
    return { voiceId: id, xmlLang: 'en-GB', label: EDGE_VOICE_MAP[id].label };
  }
  return { voiceId: base.id, xmlLang: base.locale, label: base.label };
}

export function normalizeTextForSpeech(raw: string): string {
  return raw
    .replace(/[*_`~#]+/g, ' ')
    .replace(/[·•|｜]/g, '，')
    .replace(/\u3000/g, ' ')
    .replace(/([\u4e00-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u4e00-\u9fff])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectDominantLanguage(text: string): 'zh-CN' | 'en-US' {
  const sample = text.trim();
  const zhCount = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  const enWords = (sample.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || []).length;
  if (zhCount === 0) return 'en-US';
  if (enWords === 0) return 'zh-CN';
  return zhCount * 1.4 >= enWords ? 'zh-CN' : 'en-US';
}

export function isMixedZhEnText(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text) && /[A-Za-z]/.test(text);
}

export function normalizeVoicePersona(raw: unknown, fallback = 'Kore'): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (SHARED_CHIRP3_PERSONAS.has(trimmed)) return trimmed;
    const m = /Chirp3-HD-([A-Za-z]+)$/.exec(trimmed);
    if (m && SHARED_CHIRP3_PERSONAS.has(m[1])) return m[1];
  }
  return SHARED_CHIRP3_PERSONAS.has(fallback) ? fallback : 'Kore';
}

export function resolveUnifiedVoicePair(rawPersona: unknown): {
  persona: string;
  enVoice: string;
  enUsVoice: string;
  enGbVoice: string;
  zhVoice: string;
} {
  const persona = normalizeVoicePersona(rawPersona, 'Kore');
  return {
    persona,
    enVoice: `en-US-Chirp3-HD-${persona}`,
    enUsVoice: `en-US-Chirp3-HD-${persona}`,
    enGbVoice: `en-GB-Chirp3-HD-${persona}`,
    zhVoice: `cmn-CN-Chirp3-HD-${persona}`,
  };
}

export function formatEdgeRate(speakingRate: number): string {
  const safeRate = Number.isFinite(speakingRate) ? speakingRate : 1.0;
  const pct = Math.round((Math.min(1.5, Math.max(0.7, safeRate)) - 1.0) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

export function escapeSsmlXml(text: string): string {
  return text
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function computePauseAfterMs(text: string): number {
  const trimmed = text.trim();
  if (/[。！？.!?]\s*$/.test(trimmed)) return 160;
  if (/[，、；,;：:]\s*$/.test(trimmed)) return 80;
  return 28;
}

function isSingleWordInlineEnglish(text: string): boolean {
  const cleaned = text.replace(/^[.,!?;:()\s"'“”‘’]+|[.,!?;:()\s"'“”‘’]+$/g, '').trim();
  if (!cleaned) return true;
  if (/\s|-/.test(cleaned)) return false;
  return /[A-Za-z]/.test(cleaned) && cleaned.length <= 12;
}

export function segmentMixedBilingualText(
  rawText: string,
  options: { zhVoiceIsChirp3: boolean; bilingualMix: boolean },
): BilingualSegment[] {
  const text = normalizeTextForSpeech(rawText);
  if (!text) return [];
  const dominant = detectDominantLanguage(text);
  if (!options.bilingualMix || !isMixedZhEnText(text)) {
    return [{ lang: dominant, text, pauseAfterMs: 0 }];
  }

  const rawTokens =
    text.match(
      /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+|[A-Za-z][A-Za-z0-9'’._:+/-]*|\d+(?:[.,:/-]\d+)*|[^\u4e00-\u9fff\u3000-\u303f\uff00-\uffefA-Za-z0-9]+/g,
    ) || [text];

  type Run = { lang: 'zh-CN' | 'en-US' | 'neutral'; text: string };
  const runs: Run[] = rawTokens.map((tok) => {
    if (/[\u4e00-\u9fff\u3001-\u303f\uff01-\uff1f]/.test(tok)) return { lang: 'zh-CN', text: tok };
    if (/[A-Za-z]/.test(tok)) return { lang: 'en-US', text: tok };
    return { lang: 'neutral', text: tok };
  });

  const resolved: Array<{ lang: 'zh-CN' | 'en-US'; text: string }> = [];
  for (let i = 0; i < runs.length; i++) {
    const cur = runs[i];
    if (cur.lang !== 'neutral') {
      resolved.push({ lang: cur.lang, text: cur.text });
      continue;
    }
    const prev = resolved[resolved.length - 1];
    let nextLang: 'zh-CN' | 'en-US' | null = null;
    for (let j = i + 1; j < runs.length; j++) {
      const candidateLang = runs[j].lang;
      if (candidateLang !== 'neutral') {
        nextLang = candidateLang;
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

  const mergeAdjacent = (items: Array<{ lang: 'zh-CN' | 'en-US'; text: string }>) => {
    const out: Array<{ lang: 'zh-CN' | 'en-US'; text: string }> = [];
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

  if (options.zhVoiceIsChirp3 && merged.length >= 2) {
    const folded: Array<{ lang: 'zh-CN' | 'en-US'; text: string }> = [];
    for (let i = 0; i < merged.length; i++) {
      const cur = merged[i];
      const prev = folded[folded.length - 1];
      const next = merged[i + 1];
      const adjacentToZh = prev?.lang === 'zh-CN' || next?.lang === 'zh-CN';
      if (cur.lang === 'en-US' && adjacentToZh && dominant === 'zh-CN' && isSingleWordInlineEnglish(cur.text)) {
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
      if (finalChunks[i].text.length < finalChunks[minIdx].text.length) minIdx = i;
    }
    finalChunks[minIdx - 1].text = `${finalChunks[minIdx - 1].text} ${finalChunks[minIdx].text}`;
    finalChunks.splice(minIdx, 1);
    finalChunks = mergeAdjacent(finalChunks);
  }

  return finalChunks.map((c, idx) => ({
    lang: c.lang,
    text: c.text,
    pauseAfterMs: idx === finalChunks.length - 1 ? 0 : computePauseAfterMs(c.text),
  }));
}

export function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function ensureWavUint8Array(rawBytes: Uint8Array, mimeType = ''): Uint8Array {
  if (
    rawBytes.byteLength >= 44 &&
    rawBytes[0] === 0x52 &&
    rawBytes[1] === 0x49 &&
    rawBytes[2] === 0x46 &&
    rawBytes[3] === 0x46
  ) {
    return rawBytes;
  }
  const rateMatch = /rate=(\d+)/i.exec(mimeType);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const dataLen = rawBytes.byteLength;
  const out = new Uint8Array(44 + dataLen);
  const view = new DataView(out.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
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

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x00ff]).buffer)[0] === 0xff;

function parseWavPcm(wavBytes: Uint8Array): { sampleRate: number; samples: Int16Array } {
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
      const id = String.fromCharCode(
        wavBytes[offset],
        wavBytes[offset + 1],
        wavBytes[offset + 2],
        wavBytes[offset + 3],
      );
      const size = view.getUint32(offset + 4, true);
      if (id === 'fmt ' && offset + 24 <= wavBytes.byteLength) {
        sampleRate = view.getUint32(offset + 12, true) || 24000;
      } else if (id === 'data') {
        dataOffset = offset + 8;
        dataLength = Math.min(size, wavBytes.byteLength - dataOffset);
        break;
      }
      const step = 8 + size + (size % 2);
      if (step <= 8 && size > wavBytes.byteLength) break;
      offset += step;
    }
  }

  const sampleCount = Math.floor(dataLength / 2);
  const samples = new Int16Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = view.getInt16(dataOffset + i * 2, true);
  }
  return { sampleRate, samples };
}

export function stitchLinear16WavSegments(
  segments: Array<{ wavBytes: Uint8Array; pauseAfterMs: number }>,
): Uint8Array {
  if (segments.length === 0) return new Uint8Array(0);
  if (segments.length === 1) return segments[0].wavBytes;

  const parsed = segments.map((seg) => {
    const { sampleRate, samples } = parseWavPcm(seg.wavBytes);
    return { sampleRate, pcm: samples, pauseAfterMs: seg.pauseAfterMs };
  });
  const sampleRate = parsed[0].sampleRate || 24000;
  const pauseCounts = parsed.map((p, idx) =>
    idx === parsed.length - 1 ? 0 : Math.floor((sampleRate * p.pauseAfterMs) / 1000),
  );
  let totalSamples = 0;
  for (let i = 0; i < parsed.length; i++) {
    totalSamples += parsed[i].pcm.length + pauseCounts[i];
  }
  const dataByteLength = totalSamples * 2;
  const out = new Uint8Array(44 + dataByteLength);
  const view = new DataView(out.buffer);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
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
  for (let i = 0; i < parsed.length; i++) {
    const pcm = parsed[i].pcm;
    if (IS_LITTLE_ENDIAN) {
      out.set(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), writeIdx);
      writeIdx += pcm.byteLength;
    } else {
      for (let j = 0; j < pcm.length; j++) {
        view.setInt16(writeIdx, pcm[j], true);
        writeIdx += 2;
      }
    }
    writeIdx += pauseCounts[i] * 2;
  }
  return out;
}
