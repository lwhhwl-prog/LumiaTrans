import { LUMINA_PROVIDERS } from '../../shared/config/index.ts';
import { openTranslateStream, sendLuminaMessage } from '../../shared/messaging/index.ts';
import type {
  LuminaSettings,
  ProviderId,
  TtsResponse,
  WordInsightsResult,
} from '../../shared/types/index.ts';

function playSystemSpeech(text: string, lang: string, rate = 1.0): void {
  if (typeof speechSynthesis === 'undefined') return;
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang;
    u.rate = rate;
    speechSynthesis.speak(u);
  } catch {
    // ignore
  }
}

export async function speakViaBackground(text: string, lang = 'en-US'): Promise<void> {
  const clean = text.trim();
  if (!clean) return;
  const res = await sendLuminaMessage<TtsResponse>({
    type: 'LUMINA_TTS',
    payload: {
      text: clean,
      lang,
      englishAccent: lang === 'en-GB' ? 'en-GB' : 'en-US',
      playViaOffscreen: true,
    },
  });
  if (!res.ok || !res.data) {
    playSystemSpeech(clean, lang);
    return;
  }
  if (res.data.playedOffscreen) return;
  if (res.data.audioContent && !res.data.fallbackToSystemTts) {
    const mime = res.data.mimeType === 'audio/mp3' ? 'audio/mpeg' : res.data.mimeType || 'audio/mpeg';
    const audio = new Audio(`data:${mime};base64,${res.data.audioContent}`);
    void audio.play().catch(() => playSystemSpeech(clean, lang));
    return;
  }
  playSystemSpeech(clean, lang, res.data.speakingRate || 1.0);
}

const POPOVER_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483647;
  top: 0;
  left: 0;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", sans-serif;
}
.lumina-trigger {
  position: fixed;
  pointer-events: auto;
  width: 30px;
  height: 30px;
  border-radius: 10px;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(12px);
  box-shadow: 0 6px 20px rgba(14, 116, 144, 0.18);
  color: #0284c7;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-weight: 700;
  font-size: 13px;
  transition: transform 140ms cubic-bezier(0.16, 1, 0.3, 1), background 140ms ease;
}
.lumina-trigger:hover {
  transform: scale(1.06);
  background: #f0f9ff;
}
.lumina-card {
  position: fixed;
  pointer-events: auto;
  width: 360px;
  min-width: 280px;
  max-width: 540px;
  border-radius: 16px;
  border: 1px solid rgba(125, 211, 252, 0.45);
  background: rgba(250, 253, 255, 0.92);
  backdrop-filter: blur(22px) saturate(160%);
  box-shadow: 0 18px 48px rgba(15, 23, 42, 0.16), 0 2px 8px rgba(14, 165, 233, 0.08);
  color: #0f172a;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  resize: horizontal;
}
.lumina-card.dark {
  background: rgba(15, 23, 42, 0.93);
  border-color: rgba(56, 189, 248, 0.28);
  color: #f1f5f9;
  box-shadow: 0 20px 52px rgba(0, 0, 0, 0.48);
}
.lumina-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  cursor: grab;
  user-select: none;
  border-bottom: 1px solid rgba(148, 163, 184, 0.18);
}
.lumina-header:active { cursor: grabbing; }
.lumina-brand {
  font-size: 12px;
  font-weight: 600;
  color: #0284c7;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.dark .lumina-brand { color: #38bdf8; }
.lumina-engines {
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}
.lumina-engine-btn {
  border: none;
  background: transparent;
  color: #64748b;
  font-size: 11px;
  font-weight: 500;
  padding: 3px 6px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.lumina-engine-btn:hover { background: rgba(14, 165, 233, 0.1); color: #0284c7; }
.lumina-engine-btn.active { background: rgba(14, 165, 233, 0.16); color: #0369a1; font-weight: 600; }
.dark .lumina-engine-btn { color: #94a3b8; }
.dark .lumina-engine-btn.active { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; }
.lumina-close {
  border: none;
  background: transparent;
  color: #64748b;
  cursor: pointer;
  font-size: 15px;
  line-height: 1;
  padding: 2px 5px;
  border-radius: 6px;
}
.lumina-close:hover { background: rgba(148, 163, 184, 0.18); color: #0f172a; }
.dark .lumina-close:hover { color: #f8fafc; }
.lumina-body {
  padding: 12px 14px;
  max-height: 360px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.lumina-source {
  font-size: 12px;
  color: #64748b;
  line-height: 1.45;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.dark .lumina-source { color: #94a3b8; }
.lumina-translation {
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  color: inherit;
}
.lumina-cursor {
  display: inline-block;
  width: 2px;
  height: 1em;
  background: #0284c7;
  margin-left: 2px;
  vertical-align: -2px;
  animation: lumina-blink 900ms steps(2) infinite;
}
@keyframes lumina-blink { 0%, 100% { opacity: 1; } 50% { opacity: 0; } }
.lumina-phonetics {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  color: #475569;
}
.dark .lumina-phonetics { color: #cbd5e1; }
.lumina-speak-btn {
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: transparent;
  color: inherit;
  font-size: 11px;
  padding: 2px 7px;
  border-radius: 6px;
  cursor: pointer;
}
.lumina-speak-btn:hover { border-color: #0284c7; color: #0284c7; }
.lumina-etymology {
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  padding-top: 8px;
  font-size: 12px;
  line-height: 1.55;
}
.lumina-etym-toggle {
  border: none;
  background: transparent;
  color: #0284c7;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  padding: 0;
}
.dark .lumina-etym-toggle { color: #38bdf8; }
.lumina-etym-content {
  margin-top: 6px;
  color: #475569;
}
.dark .lumina-etym-content { color: #cbd5e1; }
.lumina-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-top: 1px solid rgba(148, 163, 184, 0.16);
  font-size: 11px;
  color: #64748b;
}
.lumina-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
.lumina-action-btn {
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: transparent;
  color: inherit;
  font-size: 11px;
  padding: 3px 8px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.lumina-action-btn:hover { border-color: #0284c7; color: #0284c7; }
.lumina-action-btn.saved { border-color: #059669; color: #059669; }
.lumina-error {
  color: #dc2626;
  font-size: 12px;
}
.dark .lumina-error { color: #f87171; }
`;

export class CrystalPopoverController {
  private host: HTMLDivElement;
  private shadow: ShadowRoot;
  private triggerEl: HTMLButtonElement | null = null;
  private cardEl: HTMLDivElement | null = null;
  private settings: LuminaSettings;
  private cancelStream: (() => void) | null = null;
  private pendingText = '';
  private currentProvider: ProviderId;
  private currentTranslation = '';
  private currentInsights: WordInsightsResult | null = null;
  private isSaved = false;
  private isOpen = false;
  private rafId = 0;
  private latestStreamText = '';
  private cardX = 0;
  private cardY = 0;
  private onSavedCallback?: () => void;

  constructor(settings: LuminaSettings, onSavedCallback?: () => void) {
    this.settings = settings;
    this.currentProvider = settings.provider;
    this.onSavedCallback = onSavedCallback;

    this.host = document.createElement('div');
    this.host.id = 'lumina-crystal-popover-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = POPOVER_CSS;
    this.shadow.appendChild(style);
    document.documentElement.appendChild(this.host);

    window.addEventListener('keydown', this.handleKeyDown, true);
  }

  updateSettings(settings: LuminaSettings): void {
    this.settings = settings;
    this.currentProvider = settings.provider;
  }

  isEventInside(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false;
    return target === this.host || this.shadow.contains(target);
  }

  showTrigger(x: number, y: number, selectedText: string): void {
    this.hideTrigger();
    this.pendingText = selectedText;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lumina-trigger';
    btn.textContent = '译';
    btn.title = '用 Lumina 翻译 (Alt+T)';
    const left = Math.min(window.innerWidth - 40, Math.max(8, x + 6));
    const top = Math.min(window.innerHeight - 40, Math.max(8, y + 10));
    btn.style.transform = `translate3d(${left}px, ${top}px, 0)`;
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.hideTrigger();
      this.openPopover(left, top, selectedText);
    });
    this.triggerEl = btn;
    this.shadow.appendChild(btn);
  }

  hideTrigger(): void {
    if (this.triggerEl) {
      this.triggerEl.remove();
      this.triggerEl = null;
    }
  }

  openPopover(x: number, y: number, text: string, providerOverride?: ProviderId): void {
    const clean = text.trim();
    if (!clean) return;
    this.hideTrigger();
    this.closePopover();

    this.pendingText = clean;
    this.currentProvider = providerOverride || this.settings.provider;
    this.currentTranslation = '';
    this.currentInsights = null;
    this.isSaved = false;
    this.isOpen = true;

    const isDark =
      this.settings.theme === 'dark' ||
      (this.settings.theme === 'adaptive' &&
        window.matchMedia?.('(prefers-color-scheme: dark)').matches);

    const card = document.createElement('div');
    card.className = `lumina-card${isDark ? ' dark' : ''}`;
    this.cardX = Math.min(window.innerWidth - 376, Math.max(12, x));
    this.cardY = Math.min(window.innerHeight - 260, Math.max(12, y + 12));
    card.style.transform = `translate3d(${this.cardX}px, ${this.cardY}px, 0)`;

    // Header
    const header = document.createElement('div');
    header.className = 'lumina-header';

    const brand = document.createElement('span');
    brand.className = 'lumina-brand';
    brand.textContent = 'Lumina';
    header.appendChild(brand);

    const engines = document.createElement('div');
    engines.className = 'lumina-engines';
    for (const p of LUMINA_PROVIDERS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `lumina-engine-btn${p.id === this.currentProvider ? ' active' : ''}`;
      btn.dataset.provider = p.id;
      btn.textContent = p.shortName;
      btn.title = `${p.name} (快捷键 ${p.hotkey})`;
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        this.switchProvider(p.id);
      });
      engines.appendChild(btn);
    }
    header.appendChild(engines);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lumina-close';
    closeBtn.textContent = '×';
    closeBtn.title = '关闭 (Esc)';
    closeBtn.addEventListener('click', () => this.closePopover());
    header.appendChild(closeBtn);

    this.bindDrag(header, card);
    card.appendChild(header);

    // Body
    const body = document.createElement('div');
    body.className = 'lumina-body';

    const sourceRow = document.createElement('div');
    sourceRow.className = 'lumina-source';
    const sourceSpan = document.createElement('span');
    sourceSpan.textContent = clean.length > 140 ? `${clean.slice(0, 140)}…` : clean;
    const speakSrcBtn = document.createElement('button');
    speakSrcBtn.type = 'button';
    speakSrcBtn.className = 'lumina-speak-btn';
    speakSrcBtn.textContent = '朗读';
    speakSrcBtn.addEventListener('click', () => void speakViaBackground(clean));
    sourceRow.appendChild(sourceSpan);
    sourceRow.appendChild(speakSrcBtn);
    body.appendChild(sourceRow);

    const phoneticsBox = document.createElement('div');
    phoneticsBox.className = 'lumina-phonetics';
    phoneticsBox.style.display = 'none';
    body.appendChild(phoneticsBox);

    const transEl = document.createElement('div');
    transEl.className = 'lumina-translation';
    transEl.style.fontSize = `${this.settings.popoverFontSize}px`;
    transEl.innerHTML = '<span class="lumina-cursor"></span>';
    body.appendChild(transEl);

    const etymBox = document.createElement('div');
    etymBox.className = 'lumina-etymology';
    etymBox.style.display = 'none';
    body.appendChild(etymBox);

    card.appendChild(body);

    // Footer
    const footer = document.createElement('div');
    footer.className = 'lumina-footer';
    const metaSpan = document.createElement('span');
    metaSpan.textContent = '连接中…';
    footer.appendChild(metaSpan);

    const actions = document.createElement('div');
    actions.className = 'lumina-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'lumina-action-btn';
    copyBtn.textContent = '复制';
    copyBtn.addEventListener('click', () => {
      if (!this.currentTranslation) return;
      void navigator.clipboard?.writeText(this.currentTranslation).then(() => {
        copyBtn.textContent = '已复制';
        setTimeout(() => {
          copyBtn.textContent = '复制';
        }, 1200);
      });
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'lumina-action-btn';
    saveBtn.dataset.role = 'save-vocab';
    saveBtn.textContent = '收藏 (S)';
    saveBtn.addEventListener('click', () => void this.saveCurrentWord(saveBtn));

    const vocabBtn = document.createElement('button');
    vocabBtn.type = 'button';
    vocabBtn.className = 'lumina-action-btn';
    vocabBtn.textContent = '词本';
    vocabBtn.addEventListener('click', () => {
      void sendLuminaMessage({ type: 'LUMINA_OPEN_PAGE', payload: { page: 'vocab' } });
    });

    actions.appendChild(copyBtn);
    actions.appendChild(saveBtn);
    actions.appendChild(vocabBtn);
    footer.appendChild(actions);
    card.appendChild(footer);

    this.cardEl = card;
    this.shadow.appendChild(card);

    this.startTranslation(clean, this.currentProvider, transEl, metaSpan);
    this.loadWordInsights(clean, phoneticsBox, etymBox);
  }

  private switchProvider(provider: ProviderId): void {
    if (!this.cardEl || !this.pendingText) return;
    this.currentProvider = provider;
    const buttons = this.cardEl.querySelectorAll<HTMLButtonElement>('.lumina-engine-btn');
    buttons.forEach((b) => {
      b.classList.toggle('active', b.dataset.provider === provider);
    });
    const transEl = this.cardEl.querySelector<HTMLDivElement>('.lumina-translation');
    const metaSpan = this.cardEl.querySelector<HTMLSpanElement>('.lumina-footer > span');
    if (transEl && metaSpan) {
      this.startTranslation(this.pendingText, provider, transEl, metaSpan);
    }
  }

  private startTranslation(
    text: string,
    provider: ProviderId,
    transEl: HTMLDivElement,
    metaSpan: HTMLSpanElement,
  ): void {
    this.cancelActiveStream();
    this.currentTranslation = '';
    this.latestStreamText = '';
    transEl.className = 'lumina-translation';
    transEl.innerHTML = '<span class="lumina-cursor"></span>';
    metaSpan.textContent = `${provider} 翻译中…`;

    const flushFrame = () => {
      this.rafId = 0;
      transEl.textContent = this.latestStreamText;
      const cur = document.createElement('span');
      cur.className = 'lumina-cursor';
      transEl.appendChild(cur);
    };

    this.cancelStream = openTranslateStream(
      { text, provider, targetLang: this.settings.targetLang, style: this.settings.style },
      {
        onStart: ({ model, streaming }) => {
          metaSpan.textContent = streaming ? `${model} · 流式输出` : `${model}`;
        },
        onChunk: (_delta, accumulated) => {
          this.latestStreamText = accumulated;
          this.currentTranslation = accumulated;
          if (!this.rafId) {
            this.rafId = requestAnimationFrame(flushFrame);
          }
        },
        onDone: (result) => {
          if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = 0;
          }
          this.currentTranslation = result.translated;
          transEl.textContent = result.translated;
          metaSpan.textContent = result.notice
            ? `${result.model} · ${result.notice}`
            : `${result.model} · ${result.elapsedMs}ms`;
        },
        onError: (errMsg) => {
          if (this.rafId) {
            cancelAnimationFrame(this.rafId);
            this.rafId = 0;
          }
          transEl.className = 'lumina-error';
          transEl.textContent = errMsg;
          metaSpan.textContent = '翻译出错';
        },
      },
    );
  }

  private loadWordInsights(
    text: string,
    phoneticsBox: HTMLDivElement,
    etymBox: HTMLDivElement,
  ): void {
    if (!/^[A-Za-z][A-Za-z'-]{1,34}$/.test(text)) return;
    void sendLuminaMessage<WordInsightsResult>({
      type: 'LUMINA_WORD_INSIGHTS',
      payload: { word: text, enrichWithAi: false },
    }).then((res) => {
      if (!this.isOpen || !res.ok || !res.data) return;
      const ins = res.data;
      this.currentInsights = ins;

      if (ins.phoneticUs || ins.phoneticUk) {
        phoneticsBox.style.display = 'flex';
        phoneticsBox.innerHTML = '';
        if (ins.phoneticUs) {
          const usBtn = document.createElement('button');
          usBtn.type = 'button';
          usBtn.className = 'lumina-speak-btn';
          usBtn.textContent = `美 ${ins.phoneticUs}`;
          usBtn.addEventListener('click', () => void speakViaBackground(ins.canonical, 'en-US'));
          phoneticsBox.appendChild(usBtn);
        }
        if (ins.phoneticUk) {
          const ukBtn = document.createElement('button');
          ukBtn.type = 'button';
          ukBtn.className = 'lumina-speak-btn';
          ukBtn.textContent = `英 ${ins.phoneticUk}`;
          ukBtn.addEventListener('click', () => void speakViaBackground(ins.canonical, 'en-GB'));
          phoneticsBox.appendChild(ukBtn);
        }
      }

      if (ins.etymology || ins.mnemonic) {
        etymBox.style.display = 'block';
        etymBox.innerHTML = '';
        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = 'lumina-etym-toggle';
        toggleBtn.textContent = '展开词根与助记 ▾';
        const content = document.createElement('div');
        content.className = 'lumina-etym-content';
        content.style.display = 'none';
        content.textContent = [ins.etymology, ins.mnemonic].filter(Boolean).join('\n');
        let expanded = false;
        toggleBtn.addEventListener('click', () => {
          expanded = !expanded;
          content.style.display = expanded ? 'block' : 'none';
          toggleBtn.textContent = expanded ? '收起词根与助记 ▴' : '展开词根与助记 ▾';
        });
        etymBox.appendChild(toggleBtn);
        etymBox.appendChild(content);
      }
    });
  }

  private async saveCurrentWord(btn?: HTMLButtonElement | null): Promise<void> {
    if (!this.pendingText) return;
    const targetWord = this.currentInsights?.canonical || this.pendingText.trim().split(/\s+/)[0] || this.pendingText;
    const res = await sendLuminaMessage({
      type: 'LUMINA_SAVE_FAVORITE',
      payload: {
        word: targetWord,
        translation: this.currentInsights?.translation || this.currentTranslation,
        phoneticUs: this.currentInsights?.phoneticUs,
        phoneticUk: this.currentInsights?.phoneticUk,
        contextSentence: this.pendingText,
        sourceUrl: window.location.href,
        sourceTitle: document.title,
      },
    });
    if (res.ok) {
      this.isSaved = true;
      if (btn) {
        btn.classList.add('saved');
        btn.textContent = '已收藏';
      }
      this.onSavedCallback?.();
    }
  }

  private bindDrag(handle: HTMLElement, card: HTMLElement): void {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originX = 0;
    let originY = 0;
    let dragRaf = 0;
    let nextX = 0;
    let nextY = 0;

    const onMove = (e: PointerEvent) => {
      if (!dragging) return;
      nextX = Math.min(window.innerWidth - 100, Math.max(8, originX + (e.clientX - startX)));
      nextY = Math.min(window.innerHeight - 60, Math.max(8, originY + (e.clientY - startY)));
      if (!dragRaf) {
        dragRaf = requestAnimationFrame(() => {
          dragRaf = 0;
          this.cardX = nextX;
          this.cardY = nextY;
          card.style.transform = `translate3d(${nextX}px, ${nextY}px, 0)`;
        });
      }
    };

    const onUp = () => {
      dragging = false;
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
    };

    handle.addEventListener('pointerdown', (e) => {
      if ((e.target as HTMLElement)?.closest('button')) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      originX = this.cardX;
      originY = this.cardY;
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
    });
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.isOpen) return;
    if (e.key === 'Escape') {
      this.closePopover();
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }
    if (e.key >= '1' && e.key <= '7' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const match = LUMINA_PROVIDERS.find((p) => p.hotkey === e.key);
      if (match) {
        e.preventDefault();
        this.switchProvider(match.id);
      }
    } else if ((e.key === 's' || e.key === 'S') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      const saveBtn = this.cardEl?.querySelector<HTMLButtonElement>('[data-role="save-vocab"]');
      if (!this.isSaved) void this.saveCurrentWord(saveBtn);
    }
  };

  private cancelActiveStream(): void {
    if (this.cancelStream) {
      this.cancelStream();
      this.cancelStream = null;
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  closePopover(): void {
    this.cancelActiveStream();
    this.isOpen = false;
    if (this.cardEl) {
      this.cardEl.remove();
      this.cardEl = null;
    }
  }

  destroy(): void {
    this.closePopover();
    this.hideTrigger();
    window.removeEventListener('keydown', this.handleKeyDown, true);
    this.host.remove();
  }
}
