export interface BilingualSegment {
  lang: 'zh-CN' | 'en-US';
  text: string;
  pauseAfterMs: number;
}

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

export function extractChirp3Persona(voiceName: string): string | null {
  const trimmed = voiceName.trim();
  if (SHARED_CHIRP3_PERSONAS.has(trimmed)) return trimmed;
  const m = /Chirp3-HD-([A-Za-z]+)$/.exec(trimmed);
  return m && SHARED_CHIRP3_PERSONAS.has(m[1]) ? m[1] : null;
}

export function normalizeVoicePersona(raw: unknown, fallback = 'Kore'): string {
  if (typeof raw === 'string') {
    const persona = extractChirp3Persona(raw);
    if (persona) return persona;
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
  const letters = (cleaned.match(/[A-Za-z]/g) || []).length;
  return letters > 0 && cleaned.length <= 12;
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

  // Split into typed runs: Chinese script, English/Latin script, or neutral punctuation/numbers/spaces
  const rawTokens =
    text.match(
      /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]+|[A-Za-z][A-Za-z0-9'’._:+/-]*|\d+(?:[.,:/-]\d+)*|[^\u4e00-\u9fff\u3000-\u303f\uff00-\uffefA-Za-z0-9]+/g,
    ) || [text];

  type Run = { lang: 'zh-CN' | 'en-US' | 'neutral'; text: string };
  const runs: Run[] = rawTokens.map((tok) => {
    if (/[\u4e00-\u9fff]/.test(tok)) return { lang: 'zh-CN', text: tok };
    if (/[A-Za-z]/.test(tok)) return { lang: 'en-US', text: tok };
    if (/[\u3001-\u303f\uff01-\uff1f]/.test(tok)) return { lang: 'zh-CN', text: tok };
    return { lang: 'neutral', text: tok };
  });

  // Resolve neutral tokens to neighboring language runs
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
      const candidate = runs[j].lang;
      if (candidate !== 'neutral') {
        nextLang = candidate;
        break;
      }
    }
    // Punctuation or trailing space attaches to previous run; leading digits/quotes attach to next run
    if (prev && (/^[\s.,!?;:)\]}"'”’—–-]+$/.test(cur.text) || !nextLang)) {
      prev.text += cur.text;
    } else if (nextLang) {
      resolved.push({ lang: nextLang, text: cur.text });
    } else {
      resolved.push({ lang: dominant, text: cur.text });
    }
  }

  // Merge adjacent runs with the same language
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

  // Low-latency Chirp 3: HD folding: single inline English words inside Chinese (e.g. API, Chrome, DeepSeek)
  // stay in ONE fast cmn-CN-Chirp3-HD call; multi-word English phrases or Chinese inside English split & run in parallel.
  if (options.zhVoiceIsChirp3 && merged.length >= 2) {
    const folded: Array<{ lang: 'zh-CN' | 'en-US'; text: string }> = [];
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

  // Filter empty chunks and cap parallel requests at 8 to keep latency strictly bounded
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
    pauseAfterMs: idx === finalChunks.length - 1 ? 0 : computePauseAfterMs(c.text),
  }));
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([0x00ff]).buffer)[0] === 0xff;

interface ParsedWavPcm {
  sampleRate: number;
  samples: Int16Array;
}

function parseWavPcm(wavBytes: Uint8Array): ParsedWavPcm {
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  let sampleRate = 24000;
  let dataOffset = 44;
  let dataLength = Math.max(0, wavBytes.byteLength - 44);

  if (
    wavBytes.byteLength >= 44 &&
    wavBytes[0] === 0x52 && // R
    wavBytes[1] === 0x49 && // I
    wavBytes[2] === 0x46 && // F
    wavBytes[3] === 0x46 // F
  ) {
    let offset = 12;
    while (offset + 8 <= wavBytes.byteLength) {
      const id =
        String.fromCharCode(wavBytes[offset], wavBytes[offset + 1], wavBytes[offset + 2], wavBytes[offset + 3]);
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

function trimAndFadePcm(samples: Int16Array, sampleRate: number): { pcm: Int16Array; rms: number } {
  const threshold = 180; // ~ -45 dBFS
  const len = samples.length;
  let start = 0;
  while (start < len && Math.abs(samples[start]) < threshold) start++;
  let end = len - 1;
  while (end > start && Math.abs(samples[end]) < threshold) end--;

  if (start >= end) {
    return { pcm: samples.slice(0, Math.min(len, Math.floor(sampleRate * 0.05))), rms: 0 };
  }

  const leadPad = Math.floor(sampleRate * 0.01); // 10ms soft lead
  const tailPad = Math.floor(sampleRate * 0.014); // 14ms soft tail
  const trimStart = Math.max(0, start - leadPad);
  const trimEnd = Math.min(len, end + 1 + tailPad);
  const sliced = samples.slice(trimStart, trimEnd);

  // Measure RMS loudness of active speech
  let sumSq = 0;
  for (let i = 0; i < sliced.length; i++) {
    sumSq += sliced[i] * sliced[i];
  }
  const rms = sliced.length > 0 ? Math.sqrt(sumSq / sliced.length) : 0;

  // Apply gentle 6ms linear fade-in / fade-out to eliminate zero-crossing clicks
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.006), Math.floor(sliced.length / 4));
  for (let i = 0; i < fadeSamples; i++) {
    const gain = i / fadeSamples;
    sliced[i] = Math.round(sliced[i] * gain);
    sliced[sliced.length - 1 - i] = Math.round(sliced[sliced.length - 1 - i] * gain);
  }

  return { pcm: sliced, rms };
}

export function stitchLinear16WavSegments(
  segments: Array<{ wavBytes: Uint8Array; pauseAfterMs: number }>,
): Uint8Array {
  if (segments.length === 0) return new Uint8Array(0);
  if (segments.length === 1) return segments[0].wavBytes;

  const parsed = segments.map((seg) => {
    const { sampleRate, samples } = parseWavPcm(seg.wavBytes);
    const { pcm, rms } = trimAndFadePcm(samples, sampleRate);
    return { sampleRate, pcm, rms, pauseAfterMs: seg.pauseAfterMs };
  });

  const sampleRate = parsed[0].sampleRate || 24000;

  // Match RMS loudness gently across Chinese & English segments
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
    idx === parsed.length - 1 ? 0 : Math.floor((sampleRate * p.pauseAfterMs) / 1000),
  );
  for (let i = 0; i < parsed.length; i++) {
    totalSamples += parsed[i].pcm.length + pauseCounts[i];
  }

  const dataByteLength = totalSamples * 2;
  const out = new Uint8Array(44 + dataByteLength);
  const view = new DataView(out.buffer);

  // RIFF/WAVE header (16-bit mono PCM)
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[offset + i] = s.charCodeAt(i);
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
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
    writeIdx += pauseCounts[sIdx] * 2; // silence already zero-initialized
  }

  return out;
}
