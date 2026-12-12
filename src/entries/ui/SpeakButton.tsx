import React, { useState } from 'react';
import { Volume2, Loader2 } from 'lucide-react';
import { sendLuminaMessage } from '../../shared/messaging/index.ts';
import type { TtsResponse } from '../../shared/types/index.ts';

let activeAudioEl: HTMLAudioElement | null = null;

export function stopPageSpeech(): void {
  if (activeAudioEl) {
    try {
      activeAudioEl.pause();
      activeAudioEl.src = '';
    } catch {
      // ignore
    }
    activeAudioEl = null;
  }
  if (typeof speechSynthesis !== 'undefined') {
    try {
      speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

export async function speakTextInPage(text: string, lang = 'en-US'): Promise<void> {
  const clean = text.trim();
  if (!clean) return;
  stopPageSpeech();

  const res = await sendLuminaMessage<TtsResponse>({
    type: 'LUMINA_TTS',
    payload: {
      text: clean,
      lang,
      englishAccent: lang === 'en-GB' ? 'en-GB' : 'en-US',
      playViaOffscreen: false,
    },
  });

  if (res.ok && res.data?.audioContent && !res.data.fallbackToSystemTts) {
    const mime = res.data.mimeType === 'audio/mp3' ? 'audio/mpeg' : res.data.mimeType || 'audio/mpeg';
    const audio = new Audio(`data:${mime};base64,${res.data.audioContent}`);
    activeAudioEl = audio;
    await new Promise<void>((resolve) => {
      const done = () => {
        if (activeAudioEl === audio) activeAudioEl = null;
        resolve();
      };
      audio.onended = done;
      audio.onerror = done;
      void audio.play().catch(done);
    });
    return;
  }

  if (typeof speechSynthesis !== 'undefined') {
    await new Promise<void>((resolve) => {
      try {
        const u = new SpeechSynthesisUtterance(clean);
        u.lang = lang;
        u.rate = res.data?.speakingRate || 1.0;
        u.onend = () => resolve();
        u.onerror = () => resolve();
        speechSynthesis.speak(u);
      } catch {
        resolve();
      }
    });
  }
}

interface SpeakButtonProps {
  text: string;
  lang?: string;
  label?: string;
  className?: string;
  title?: string;
}

export const SpeakButton: React.FC<SpeakButtonProps> = ({
  text,
  lang = 'en-US',
  label,
  className = '',
  title = '朗读发音',
}) => {
  const [loading, setLoading] = useState(false);

  const handleClick = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!text.trim() || loading) return;
    setLoading(true);
    try {
      await speakTextInPage(text, lang);
    } finally {
      setLoading(false);
    }
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      title={title}
      className={`inline-flex items-center gap-1.5 rounded-md border border-stone-300/80 dark:border-slate-700 px-2.5 py-1 text-xs font-medium text-stone-700 dark:text-slate-200 hover:border-sky-600 hover:text-sky-700 dark:hover:border-sky-400 dark:hover:text-sky-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${className}`}
    >
      {loading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Volume2 className="w-3.5 h-3.5" />}
      {label ? <span>{label}</span> : null}
    </button>
  );
};
