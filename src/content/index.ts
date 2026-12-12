import {
  HIGHLIGHT_SET_STORAGE_KEY,
  LUMINA_DEFAULTS,
  SETTINGS_STORAGE_KEY,
  sanitizeSettings,
} from '../shared/config/index.ts';
import type { LuminaSettings } from '../shared/types/index.ts';
import { CssVocabHighlighter } from './highlighter/index.ts';
import { CrystalPopoverController } from './popover/index.ts';

declare global {
  interface Window {
    __LUMINA_CONTENT_V2_CLEANUP__?: () => void;
  }
}

function getSelectedTextWithRect(): { text: string; x: number; y: number } | null {
  // 1. Support <input> and <textarea> selections natively
  const active = document.activeElement;
  if (
    active &&
    (active instanceof HTMLTextAreaElement ||
      (active instanceof HTMLInputElement &&
        /^(text|search|url|tel|email)$/i.test(active.type)))
  ) {
    const start = active.selectionStart ?? 0;
    const end = active.selectionEnd ?? 0;
    if (end > start) {
      const text = active.value.slice(start, end).trim();
      if (text) {
        const rect = active.getBoundingClientRect();
        return { text, x: rect.left + Math.min(rect.width * 0.5, 180), y: rect.bottom };
      }
    }
  }

  // 2. Standard DOM Selection
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
  const text = sel.toString().trim();
  if (!text) return null;
  const rect = sel.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return { text, x: rect.right, y: rect.bottom };
}

async function bootstrapContentScript(): Promise<void> {
  // Ensure clean re-injection without duplicate listeners or Shadow hosts
  window.__LUMINA_CONTENT_V2_CLEANUP__?.();

  let settings: LuminaSettings = sanitizeSettings(LUMINA_DEFAULTS);
  let highlightWords: string[] = [];

  try {
    const stored = await chrome.storage.local.get([SETTINGS_STORAGE_KEY, HIGHLIGHT_SET_STORAGE_KEY]);
    if (stored[SETTINGS_STORAGE_KEY]) {
      settings = sanitizeSettings(stored[SETTINGS_STORAGE_KEY]);
    }
    if (Array.isArray(stored[HIGHLIGHT_SET_STORAGE_KEY])) {
      highlightWords = stored[HIGHLIGHT_SET_STORAGE_KEY] as string[];
    }
  } catch {
    // Use defaults
  }

  const highlighter = new CssVocabHighlighter(settings.highlight, highlightWords);
  const popover = new CrystalPopoverController(settings, () => {
    void chrome.storage.local.get(HIGHLIGHT_SET_STORAGE_KEY).then((res) => {
      if (Array.isArray(res[HIGHLIGHT_SET_STORAGE_KEY])) {
        highlighter.setVocabWords(res[HIGHLIGHT_SET_STORAGE_KEY] as string[]);
      }
    });
  });

  const handleMouseUp = (e: MouseEvent) => {
    if (popover.isEventInside(e.target)) return;
    window.setTimeout(() => {
      const sel = getSelectedTextWithRect();
      if (!sel || sel.text.length > 4000) {
        popover.hideTrigger();
        return;
      }
      if (settings.triggerMode === 'instant') {
        popover.openPopover(e.clientX, e.clientY, sel.text);
      } else if (settings.triggerMode === 'alt') {
        if (e.altKey) {
          popover.openPopover(e.clientX, e.clientY, sel.text);
        }
      } else {
        popover.showTrigger(e.clientX, e.clientY, sel.text);
      }
    }, 10);
  };

  const handleMouseDown = (e: MouseEvent) => {
    if (popover.isEventInside(e.target)) return;
    popover.hideTrigger();
    popover.closePopover();
  };

  const handleStorageChange = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName !== 'local') return;
    if (changes[SETTINGS_STORAGE_KEY]?.newValue) {
      settings = sanitizeSettings(changes[SETTINGS_STORAGE_KEY].newValue);
      popover.updateSettings(settings);
      highlighter.updateConfig(settings.highlight);
    }
    if (Array.isArray(changes[HIGHLIGHT_SET_STORAGE_KEY]?.newValue)) {
      highlighter.setVocabWords(changes[HIGHLIGHT_SET_STORAGE_KEY].newValue as string[]);
    }
  };

  const handleRuntimeMessage = (msg: { type?: string; text?: string }) => {
    if (msg?.type === 'LUMINA_TRIGGER_TRANSLATE') {
      const sel = getSelectedTextWithRect();
      const text = msg.text?.trim() || sel?.text || '';
      if (text) {
        popover.openPopover(sel?.x ?? window.innerWidth * 0.35, sel?.y ?? 120, text);
      }
    }
  };

  document.addEventListener('mouseup', handleMouseUp, true);
  document.addEventListener('mousedown', handleMouseDown, true);
  chrome.storage?.onChanged?.addListener(handleStorageChange);
  chrome.runtime?.onMessage?.addListener(handleRuntimeMessage);

  window.__LUMINA_CONTENT_V2_CLEANUP__ = () => {
    document.removeEventListener('mouseup', handleMouseUp, true);
    document.removeEventListener('mousedown', handleMouseDown, true);
    chrome.storage?.onChanged?.removeListener(handleStorageChange);
    chrome.runtime?.onMessage?.removeListener(handleRuntimeMessage);
    popover.destroy();
    highlighter.destroy();
  };
}

void bootstrapContentScript();
