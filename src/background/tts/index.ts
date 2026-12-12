import { assertSafeEndpointUrl } from '../../shared/config/index.ts';
import { getCachedTtsAudio, putCachedTtsAudio } from '../../shared/db/index.ts';
import {
  base64ToUint8Array,
  detectDominantLanguage,
  ensureWavUint8Array,
  isMixedZhEnText,
  normalizeEdgeVoice,
  normalizeTextForSpeech,
  resolveUnifiedVoicePair,
  segmentMixedBilingualText,
  stitchLinear16WavSegments,
  uint8ArrayToBase64,
} from '../../shared/tts-utils/index.ts';
import type { LuminaSettings, TtsEngine, TtsRequest, TtsResponse } from '../../shared/types/index.ts';
import { fetchWithTimeout } from '../providers/index.ts';
import { synthesizeEdgeNeuralAudio } from './edgeSecMsGec.ts';

const inFlightRequests = new Map<string, Promise<TtsResponse>>();

let cachedOAuth: { accessToken: string; expiresAt: number; clientEmail: string } = {
  accessToken: '',
  expiresAt: 0,
  clientEmail: '',
};

async function computeTtsCacheKey(parts: Array<string | number>): Promise<string> {
  const raw = parts.join('|');
  const bytes = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  return uint8ArrayToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlEncodeJson(obj: Record<string, unknown>): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(JSON.stringify(obj)));
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, '')
    .replace(/-----END [A-Z ]+-----/g, '')
    .replace(/\s+/g, '');
  const bytes = base64ToUint8Array(cleaned);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function getGoogleCloudAccessToken(serviceAccountJsonStr: string): Promise<string> {
  let sa: { client_email?: string; private_key?: string };
  try {
    sa = JSON.parse(serviceAccountJsonStr) as { client_email?: string; private_key?: string };
  } catch {
    throw new Error('Google Cloud Service Account JSON 格式无效');
  }
  if (!sa.client_email || !sa.private_key) {
    throw new Error('Service Account JSON 缺少 client_email 或 private_key 字段');
  }
  if (
    cachedOAuth.accessToken &&
    cachedOAuth.clientEmail === sa.client_email &&
    Date.now() < cachedOAuth.expiresAt - 60_000
  ) {
    return cachedOAuth.accessToken;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const unsignedJwt = `${base64UrlEncodeJson({ alg: 'RS256', typ: 'JWT' })}.${base64UrlEncodeJson({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token',
    iat: nowSec,
    exp: nowSec + 3600,
  })}`;

  const cryptoKey = await crypto.subtle.importKey(
    'pkcs8',
    pemToArrayBuffer(sa.private_key),
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sigBuf = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    cryptoKey,
    new TextEncoder().encode(unsignedJwt),
  );
  const assertion = `${unsignedJwt}.${base64UrlEncodeBytes(new Uint8Array(sigBuf))}`;

  const tokenRes = await fetchWithTimeout('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });
  if (!tokenRes.ok) {
    throw new Error(`Google OAuth2 鉴权失败 (${tokenRes.status})`);
  }
  const tokenData = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
  if (!tokenData.access_token) throw new Error('Google OAuth2 未返回 access_token');
  cachedOAuth = {
    accessToken: tokenData.access_token,
    expiresAt: Date.now() + (Number(tokenData.expires_in) || 3600) * 1000,
    clientEmail: sa.client_email,
  };
  return cachedOAuth.accessToken;
}

function buildSystemTtsFallback(
  normalizedText: string,
  settings: LuminaSettings,
  englishAccent: 'en-US' | 'en-GB',
  reason: string,
): TtsResponse {
  const speakingRate = Math.min(2.0, Math.max(0.5, settings.tts.speakingRate || 1.0));
  const rawSegments = segmentMixedBilingualText(normalizedText, {
    zhVoiceIsChirp3: false,
    bilingualMix: true,
  });
  const segments = (
    rawSegments.length > 0 ? rawSegments : [{ lang: 'en-US' as const, text: normalizedText, pauseAfterMs: 0 }]
  ).map((seg) => ({
    ...seg,
    lang: seg.lang === 'zh-CN' ? 'zh-CN' : englishAccent,
  }));
  return {
    fallbackToSystemTts: true,
    engine: 'system-tts',
    voiceName: '系统自带语音',
    speakingRate,
    englishAccent,
    segments,
    reason,
  };
}

// ---------------------------------------------------------------------------
// Offscreen Document Audio Controller
// ---------------------------------------------------------------------------
async function ensureOffscreenDocument(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.offscreen?.createDocument) return false;
  try {
    const existing = await chrome.runtime.getContexts?.({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    });
    if (existing && existing.length > 0) return true;
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.AUDIO_PLAYBACK],
      justification: 'Play Lumina Translate neural TTS audio reliably across tabs',
    });
    return true;
  } catch {
    return false;
  }
}

export async function stopOffscreenAudio(): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'LUMINA_OFFSCREEN_STOP' });
  } catch {
    // Offscreen may not be open
  }
}

async function playAudioInOffscreen(
  audioContent: string,
  mimeType: string,
  playbackId?: string,
  tabId?: number,
): Promise<boolean> {
  const ready = await ensureOffscreenDocument();
  if (!ready) return false;
  try {
    const res = (await chrome.runtime.sendMessage({
      target: 'offscreen',
      type: 'LUMINA_OFFSCREEN_PLAY',
      payload: { audioContent, mimeType, playbackId, tabId },
    })) as { ok?: boolean } | undefined;
    return Boolean(res?.ok);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Main 3-Engine TTS Router with Persistent IndexedDB Blob LRU Cache
// ---------------------------------------------------------------------------
export async function handleTtsSynthesis(
  settings: LuminaSettings,
  req: TtsRequest,
  senderTabId?: number,
): Promise<TtsResponse> {
  const rawText = req.text.trim().slice(0, 1400);
  if (!rawText) throw new Error('朗读文本不能为空');

  const normalizedText = normalizeTextForSpeech(rawText);
  const engine: TtsEngine = req.ttsEngine || settings.tts.engine || 'edge-tts';
  const defaultAccent = settings.tts.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
  const explicitAccent: 'en-US' | 'en-GB' | '' =
    req.lang === 'en-GB' || req.englishAccent === 'en-GB'
      ? 'en-GB'
      : req.lang === 'en-US' || req.englishAccent === 'en-US'
        ? 'en-US'
        : '';
  const effectiveAccent = explicitAccent || defaultAccent;
  const speakingRate = Math.min(2.0, Math.max(0.5, settings.tts.speakingRate || 1.0));
  const pitch = settings.tts.pitch || 0;

  const voiceKey =
    engine === 'edge-tts'
      ? normalizeEdgeVoice(req.edgeVoice || settings.tts.edgeVoice)
      : engine === 'gemini-tts'
        ? `${req.geminiTtsModel || settings.tts.geminiTtsModel}:${req.voicePersona || settings.tts.voicePersona}`
        : `chirp3:${req.voicePersona || settings.tts.voicePersona}`;

  const cacheKey = await computeTtsCacheKey([
    engine,
    voiceKey,
    effectiveAccent,
    speakingRate.toFixed(2),
    pitch.toFixed(1),
    normalizedText,
  ]);

  // 1. Check persistent IndexedDB audio Blob cache (survives MV3 SW sleep!)
  const cached = await getCachedTtsAudio(cacheKey);
  if (cached) {
    const bytes = new Uint8Array(await cached.blob.arrayBuffer());
    const base64 = uint8ArrayToBase64(bytes);
    let playedOffscreen = false;
    if (req.playViaOffscreen) {
      playedOffscreen = await playAudioInOffscreen(base64, cached.mimeType, req.playbackId, senderTabId);
    }
    return {
      audioContent: playedOffscreen ? undefined : base64,
      mimeType: cached.mimeType,
      engine: cached.engine,
      voiceName: cached.voiceName,
      cached: true,
      playedOffscreen,
    };
  }

  const pending = inFlightRequests.get(cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<TtsResponse> => {
    try {
      let bytes: Uint8Array;
      let mimeType: string;
      let voiceName: string;
      let model = '';

      if (engine === 'edge-tts') {
        const res = await synthesizeEdgeNeuralAudio({
          text: normalizedText,
          edgeVoice: req.edgeVoice || settings.tts.edgeVoice,
          explicitAccent,
          defaultEnglishAccent: defaultAccent,
          speakingRate,
        });
        bytes = res.bytes;
        mimeType = res.mimeType;
        voiceName = `微软神经语音 · ${res.voiceLabel}`;
        model = res.voiceId;
      } else if (engine === 'gemini-tts') {
        const apiKey = (settings.apiKeys.geminiTts || settings.apiKeys.gemini).trim();
        if (!apiKey) {
          return buildSystemTtsFallback(normalizedText, settings, effectiveAccent, '未配置 Gemini API Key，已降级系统语音');
        }
        const geminiModel = (req.geminiTtsModel || settings.tts.geminiTtsModel || 'gemini-3.8-flash-lite-tts').trim();
        const voicePair = resolveUnifiedVoicePair(req.voicePersona || settings.tts.voicePersona);
        const baseUrl = assertSafeEndpointUrl(
          settings.endpoints.geminiTts || settings.endpoints.gemini || 'https://generativelanguage.googleapis.com/v1beta',
        )
          .toString()
          .replace(/\/+$/, '');
        const url = `${baseUrl}/models/${encodeURIComponent(geminiModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const stylePrompt = (req.ttsStylePrompt ?? settings.tts.ttsStylePrompt ?? '').trim();
        const part = /^gemini-3\.8-/i.test(geminiModel)
          ? { text: normalizedText, speechMetadata: { style: stylePrompt || 'Natural, clear studio pronunciation' } }
          : { text: stylePrompt ? `Say in a ${stylePrompt} tone: ${normalizedText}` : normalizedText };

        const res = await fetchWithTimeout(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [part] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: voicePair.persona } },
              },
            },
          }),
        });
        if (!res.ok) throw new Error(`Gemini TTS 请求失败 (${res.status})`);
        const data = (await res.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> } }>;
        };
        const inlineData = data.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        if (!inlineData?.data) throw new Error('Gemini TTS 未返回音频数据');
        bytes = ensureWavUint8Array(base64ToUint8Array(inlineData.data), inlineData.mimeType || '');
        mimeType = 'audio/wav';
        voiceName = `${geminiModel} · ${voicePair.persona}`;
        model = geminiModel;
      } else {
        // Google Cloud TTS (Chirp 3: HD)
        const saJson = settings.apiKeys.googleTtsServiceAccount.trim();
        const apiKey = settings.apiKeys.googleTts.trim();
        const useSa = settings.tts.authMode === 'service_account' ? Boolean(saJson) : !apiKey && Boolean(saJson);
        if (!useSa && !apiKey) {
          return buildSystemTtsFallback(normalizedText, settings, effectiveAccent, '未配置 Google Cloud TTS 凭据，已降级系统语音');
        }
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        let endpoint = 'https://texttospeech.googleapis.com/v1/text:synthesize';
        if (useSa) {
          headers.Authorization = `Bearer ${await getGoogleCloudAccessToken(saJson)}`;
        } else {
          endpoint = `${endpoint}?key=${encodeURIComponent(apiKey)}`;
        }

        const voicePair = resolveUnifiedVoicePair(req.voicePersona || settings.tts.voicePersona);
        const segments = segmentMixedBilingualText(normalizedText, {
          zhVoiceIsChirp3: true,
          bilingualMix: isMixedZhEnText(normalizedText),
        });
        const wavParts: Array<{ wavBytes: Uint8Array; pauseAfterMs: number }> = [];
        for (const seg of segments) {
          const isZh = seg.lang === 'zh-CN' || detectDominantLanguage(seg.text) === 'zh-CN';
          const voiceId = isZh
            ? voicePair.zhVoice
            : effectiveAccent === 'en-GB'
              ? voicePair.enGbVoice
              : voicePair.enUsVoice;
          const languageCode = isZh ? 'cmn-CN' : effectiveAccent;
          const res = await fetchWithTimeout(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              input: { text: seg.text },
              voice: { languageCode, name: voiceId },
              audioConfig: { audioEncoding: 'LINEAR16', speakingRate },
            }),
          });
          if (!res.ok) throw new Error(`Google Cloud TTS 请求失败 (${res.status})`);
          const data = (await res.json()) as { audioContent?: string };
          if (!data.audioContent) throw new Error('Google Cloud TTS 未返回音频');
          wavParts.push({
            wavBytes: ensureWavUint8Array(base64ToUint8Array(data.audioContent)),
            pauseAfterMs: seg.pauseAfterMs,
          });
        }
        bytes = stitchLinear16WavSegments(wavParts);
        mimeType = 'audio/wav';
        voiceName = `Chirp 3: HD · ${voicePair.persona}`;
        model = voicePair.persona;
      }

      // Persist binary audio Blob into IndexedDB LRU cache
      const copyBuf = new Uint8Array(bytes.byteLength);
      copyBuf.set(bytes);
      const blob = new Blob([copyBuf.buffer], { type: mimeType });
      await putCachedTtsAudio({ cacheKey, blob, mimeType, engine, voiceName });

      const base64 = uint8ArrayToBase64(bytes);
      let playedOffscreen = false;
      if (req.playViaOffscreen) {
        playedOffscreen = await playAudioInOffscreen(base64, mimeType, req.playbackId, senderTabId);
      }

      return {
        audioContent: playedOffscreen ? undefined : base64,
        mimeType,
        engine,
        voiceName,
        model,
        cached: false,
        playedOffscreen,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return buildSystemTtsFallback(
        normalizedText,
        settings,
        effectiveAccent,
        `神经语音暂时不可用（${msg.slice(0, 48)}），已降级为系统语音`,
      );
    }
  })();

  inFlightRequests.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightRequests.delete(cacheKey);
  }
}
