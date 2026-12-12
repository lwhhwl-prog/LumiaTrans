import { matchTextTokensAgainstVocab } from '../../shared/lemma/index.ts';
import { sendLuminaMessage } from '../../shared/messaging/index.ts';
import type { HighlightConfig, WordInsightsResult } from '../../shared/types/index.ts';
import { speakViaBackground } from '../popover/index.ts';

interface IndexedTokenRange {
  start: number;
  end: number;
  surface: string;
  canonical: string;
  range: Range;
}

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'CODE',
  'PRE',
  'SVG',
  'CANVAS',
  'IFRAME',
  'VIDEO',
  'AUDIO',
]);

const HIGHLIGHT_NAME = 'lumina-vocab';

const MICRO_CARD_CSS = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483646;
  top: 0;
  left: 0;
  pointer-events: none;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", sans-serif;
}
.micro-card {
  position: fixed;
  pointer-events: auto;
  width: 268px;
  border-radius: 12px;
  border: 1px solid rgba(125, 211, 252, 0.5);
  background: rgba(252, 254, 255, 0.96);
  backdrop-filter: blur(18px);
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.14);
  padding: 10px 12px;
  color: #0f172a;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.micro-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.micro-word {
  font-size: 14px;
  font-weight: 700;
  color: #0369a1;
}
.micro-phonetic {
  font-size: 11px;
  color: #64748b;
}
.micro-meaning {
  font-size: 12px;
  line-height: 1.5;
  color: #334155;
}
.micro-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
}
.micro-btn {
  border: 1px solid rgba(148, 163, 184, 0.3);
  background: transparent;
  color: #334155;
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 6px;
  cursor: pointer;
}
.micro-btn:hover { border-color: #0284c7; color: #0284c7; }
.micro-btn.master { border-color: rgba(5, 150, 105, 0.45); color: #047857; }
.micro-btn.master:hover { background: rgba(5, 150, 105, 0.08); }
`;

export function isDomainAllowedForHighlight(hostname: string, config: HighlightConfig): boolean {
  if (!config.enabled) return false;
  const host = hostname.toLowerCase();
  const matches = config.domains.some((d) => host === d || host.endsWith(`.${d}`));
  if (config.mode === 'whitelist') return matches;
  if (config.mode === 'blacklist') return !matches;
  return true;
}

/**
 * Zero-DOM-mutation vocabulary highlighter built on CSS Custom Highlight API (`CSS.highlights`).
 * Never splits or replaces TextNodes, guaranteeing 100% compatibility with React/Vue/Next.js SPAs.
 */
export class CssVocabHighlighter {
  private vocabSet = new Set<string>();
  private lemmaCache = new Map<string, string | null>();
  private config: HighlightConfig;
  private styleEl: HTMLStyleElement | null = null;
  private textNodeIndex = new WeakMap<Text, IndexedTokenRange[]>();
  private activeRanges = new Map<Text, IndexedTokenRange[]>();
  private observer: IntersectionObserver | null = null;
  private observedElements = new WeakSet<Element>();
  private microHost: HTMLDivElement;
  private microShadow: ShadowRoot;
  private microCard: HTMLDivElement | null = null;
  private hoveredCanonical = '';
  private hideTimer = 0;
  private moveThrottle = 0;
  private lastPointerX = 0;
  private lastPointerY = 0;

  constructor(config: HighlightConfig, initialWords: string[] = []) {
    this.config = config;
    this.setVocabWords(initialWords);

    this.microHost = document.createElement('div');
    this.microHost.id = 'lumina-vocab-microcard-host';
    this.microShadow = this.microHost.attachShadow({ mode: 'open' });
    const s = document.createElement('style');
    s.textContent = MICRO_CARD_CSS;
    this.microShadow.appendChild(s);
    document.documentElement.appendChild(this.microHost);

    this.ensureHighlightStyle();
    this.initIntersectionObserver();
    document.addEventListener('pointermove', this.handlePointerMove, { passive: true });
  }

  private supportsCssHighlights(): boolean {
    return typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined';
  }

  private ensureHighlightStyle(): void {
    if (this.styleEl) return;
    const style = document.createElement('style');
    style.dataset.luminaHighlightStyle = 'true';
    style.textContent = `
      ::highlight(${HIGHLIGHT_NAME}) {
        text-decoration: underline dashed rgba(14, 165, 233, 0.78);
        text-underline-offset: 3px;
        text-decoration-thickness: 1.5px;
        background-color: rgba(224, 242, 254, 0.24);
      }
    `;
    (document.head || document.documentElement).appendChild(style);
    this.styleEl = style;
  }

  updateConfig(config: HighlightConfig): void {
    this.config = config;
    this.rescanAll();
  }

  setVocabWords(words: string[]): void {
    this.vocabSet = new Set(words.map((w) => w.trim().toLowerCase()).filter(Boolean));
    this.lemmaCache.clear();
    this.rescanAll();
  }

  private initIntersectionObserver(): void {
    if (typeof IntersectionObserver === 'undefined') return;
    this.observer = new IntersectionObserver(
      (entries) => {
        if (!this.isActive()) return;
        let changed = false;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            if (this.scanElement(entry.target)) changed = true;
          }
        }
        if (changed) this.flushHighlightRegistry();
      },
      { rootMargin: '250px 0px' },
    );
    this.observePageBlocks();
  }

  private isActive(): boolean {
    return (
      this.supportsCssHighlights() &&
      this.vocabSet.size > 0 &&
      isDomainAllowedForHighlight(window.location.hostname, this.config)
    );
  }

  private observePageBlocks(): void {
    if (!this.observer || !document.body) return;
    const blocks = document.body.querySelectorAll('p, li, article, section, blockquote, td, h1, h2, h3, h4, div');
    let count = 0;
    for (const el of blocks) {
      if (count > 800) break;
      if (this.observedElements.has(el)) continue;
      if (el.id === 'lumina-crystal-popover-host' || el.id === 'lumina-vocab-microcard-host') continue;
      if (el.childElementCount > 24) continue;
      this.observedElements.add(el);
      this.observer.observe(el);
      count++;
    }
  }

  rescanAll(): void {
    this.activeRanges.clear();
    this.textNodeIndex = new WeakMap();
    if (!this.supportsCssHighlights()) return;

    if (!this.isActive()) {
      CSS.highlights.delete(HIGHLIGHT_NAME);
      this.hideMicroCard();
      return;
    }

    if (document.body) {
      this.scanElement(document.body);
      this.observePageBlocks();
    }
    this.flushHighlightRegistry();
  }

  private scanElement(root: Element): boolean {
    if (!root || SKIP_TAGS.has(root.tagName)) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const parent = node.parentElement;
        if (!parent || SKIP_TAGS.has(parent.tagName) || parent.isContentEditable) {
          return NodeFilter.FILTER_REJECT;
        }
        const val = node.nodeValue;
        if (!val || val.length < 2 || !/[A-Za-z]/.test(val)) {
          return NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let updated = false;
    let current = walker.nextNode();
    let scannedNodes = 0;

    while (current && scannedNodes < 2500) {
      scannedNodes++;
      const textNode = current as Text;
      const text = textNode.nodeValue || '';
      const matches = matchTextTokensAgainstVocab(text, this.vocabSet, this.lemmaCache);

      if (matches.length > 0) {
        const indexed: IndexedTokenRange[] = [];
        for (const m of matches) {
          try {
            const range = new Range();
            range.setStart(textNode, m.start);
            range.setEnd(textNode, m.end);
            indexed.push({ ...m, range });
          } catch {
            // Skip transient invalid offsets
          }
        }
        if (indexed.length > 0) {
          this.textNodeIndex.set(textNode, indexed);
          this.activeRanges.set(textNode, indexed);
          updated = true;
        }
      } else if (this.activeRanges.has(textNode)) {
        this.activeRanges.delete(textNode);
        this.textNodeIndex.delete(textNode);
        updated = true;
      }
      current = walker.nextNode();
    }

    return updated;
  }

  private flushHighlightRegistry(): void {
    if (!this.supportsCssHighlights()) return;
    const ranges: Range[] = [];
    for (const [textNode, items] of this.activeRanges.entries()) {
      if (!textNode.isConnected) {
        this.activeRanges.delete(textNode);
        continue;
      }
      for (const item of items) {
        ranges.push(item.range);
      }
    }
    if (ranges.length === 0) {
      CSS.highlights.delete(HIGHLIGHT_NAME);
    } else {
      CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(...ranges));
    }
  }

  /**
   * O(1) hit detection via document.caretRangeFromPoint against indexed TextNode ranges.
   */
  private hitTestAtPoint(x: number, y: number): IndexedTokenRange | null {
    if (!this.isActive()) return null;
    let node: Node | null = null;
    let offset = -1;

    if (typeof document.caretRangeFromPoint === 'function') {
      const r = document.caretRangeFromPoint(x, y);
      if (r) {
        node = r.startContainer;
        offset = r.startOffset;
      }
    } else if ('caretPositionFromPoint' in document) {
      const pos = (
        document as Document & {
          caretPositionFromPoint?: (px: number, py: number) => { offsetNode: Node; offset: number } | null;
        }
      ).caretPositionFromPoint?.(x, y);
      if (pos) {
        node = pos.offsetNode;
        offset = pos.offset;
      }
    }

    if (!node || node.nodeType !== Node.TEXT_NODE) return null;
    const entries = this.textNodeIndex.get(node as Text);
    if (!entries) return null;

    for (const entry of entries) {
      if (offset >= entry.start && offset <= entry.end) {
        const rect = entry.range.getBoundingClientRect();
        if (x >= rect.left - 4 && x <= rect.right + 4 && y >= rect.top - 4 && y <= rect.bottom + 4) {
          return entry;
        }
      }
    }
    return null;
  }

  private handlePointerMove = (e: PointerEvent): void => {
    if (!this.isActive()) return;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    if (this.moveThrottle) return;

    this.moveThrottle = window.setTimeout(() => {
      this.moveThrottle = 0;
      const target = document.elementFromPoint(this.lastPointerX, this.lastPointerY);
      if (target === this.microHost) return;

      const hit = this.hitTestAtPoint(this.lastPointerX, this.lastPointerY);
      if (hit) {
        window.clearTimeout(this.hideTimer);
        if (hit.canonical !== this.hoveredCanonical || !this.microCard) {
          this.showMicroCard(hit);
        }
      } else if (this.microCard) {
        this.scheduleHideMicroCard();
      }
    }, 90);
  };

  private scheduleHideMicroCard(): void {
    window.clearTimeout(this.hideTimer);
    this.hideTimer = window.setTimeout(() => {
      this.hideMicroCard();
    }, 260);
  }

  private showMicroCard(hit: IndexedTokenRange): void {
    this.hoveredCanonical = hit.canonical;
    this.hideMicroCard(false);

    const rect = hit.range.getBoundingClientRect();
    const card = document.createElement('div');
    card.className = 'micro-card';
    const left = Math.min(window.innerWidth - 280, Math.max(10, rect.left));
    const top =
      rect.bottom + 120 > window.innerHeight ? Math.max(10, rect.top - 110) : rect.bottom + 6;
    card.style.transform = `translate3d(${left}px, ${top}px, 0)`;

    card.addEventListener('pointerenter', () => window.clearTimeout(this.hideTimer));
    card.addEventListener('pointerleave', () => this.scheduleHideMicroCard());

    const topRow = document.createElement('div');
    topRow.className = 'micro-top';
    const wordEl = document.createElement('span');
    wordEl.className = 'micro-word';
    wordEl.textContent = hit.canonical === hit.surface.toLowerCase() ? hit.surface : `${hit.surface} → ${hit.canonical}`;
    const phoneticEl = document.createElement('span');
    phoneticEl.className = 'micro-phonetic';
    phoneticEl.textContent = '加载中…';
    topRow.appendChild(wordEl);
    topRow.appendChild(phoneticEl);
    card.appendChild(topRow);

    const meaningEl = document.createElement('div');
    meaningEl.className = 'micro-meaning';
    meaningEl.textContent = '正在读取离线词典释义…';
    card.appendChild(meaningEl);

    const actions = document.createElement('div');
    actions.className = 'micro-actions';
    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'micro-btn';
    speakBtn.textContent = '朗读';
    speakBtn.addEventListener('click', () => void speakViaBackground(hit.canonical, 'en-US'));

    const masterBtn = document.createElement('button');
    masterBtn.type = 'button';
    masterBtn.className = 'micro-btn master';
    masterBtn.textContent = '标为已掌握';
    masterBtn.addEventListener('click', () => {
      void sendLuminaMessage({
        type: 'LUMINA_MARK_MASTERED',
        payload: { word: hit.canonical },
      }).then(() => {
        this.vocabSet.delete(hit.canonical);
        this.lemmaCache.clear();
        this.hideMicroCard();
        this.rescanAll();
      });
    });

    actions.appendChild(speakBtn);
    actions.appendChild(masterBtn);
    card.appendChild(actions);

    this.microCard = card;
    this.microShadow.appendChild(card);

    void sendLuminaMessage<WordInsightsResult>({
      type: 'LUMINA_WORD_INSIGHTS',
      payload: { word: hit.canonical, enrichWithAi: false },
    }).then((res) => {
      if (this.hoveredCanonical !== hit.canonical || !this.microCard) return;
      if (res.ok && res.data) {
        phoneticEl.textContent = res.data.phoneticUs || res.data.phoneticUk || '';
        meaningEl.textContent = res.data.translation || res.data.definition || '已加入生词本';
      } else {
        phoneticEl.textContent = '';
        meaningEl.textContent = '生词本已收藏词汇';
      }
    });
  }

  private hideMicroCard(clearHovered = true): void {
    if (clearHovered) this.hoveredCanonical = '';
    if (this.microCard) {
      this.microCard.remove();
      this.microCard = null;
    }
  }

  destroy(): void {
    document.removeEventListener('pointermove', this.handlePointerMove);
    this.observer?.disconnect();
    this.hideMicroCard();
    if (this.supportsCssHighlights()) {
      CSS.highlights.delete(HIGHLIGHT_NAME);
    }
    this.styleEl?.remove();
    this.microHost.remove();
  }
}
