import {
  LUMINA_DEFAULTS,
  SETTINGS_STORAGE_KEY,
  sanitizeSettings,
} from '../shared/config/index.ts';
import {
  ensureOfflineDatabaseSeeded,
  markWordMastered,
  saveFavoriteWord,
} from '../shared/db/index.ts';
import { migrateV1StorageToIdb, syncHighlightSetToStorage } from '../shared/db/migrator.ts';
import {
  STREAM_PORT_NAME,
  type LuminaRpcMessage,
  type LuminaRpcResult,
} from '../shared/messaging/index.ts';
import type {
  LuminaSettings,
  StreamPortEvent,
  StreamPortRequest,
} from '../shared/types/index.ts';
import { fetchWordInsights } from './insights/index.ts';
import { executeBatchTranslation, executeTranslation } from './providers/index.ts';
import { handleTtsSynthesis, stopOffscreenAudio } from './tts/index.ts';

async function getSettings(): Promise<LuminaSettings> {
  try {
    const raw = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
    return sanitizeSettings(raw[SETTINGS_STORAGE_KEY] || LUMINA_DEFAULTS);
  } catch {
    return sanitizeSettings(LUMINA_DEFAULTS);
  }
}

async function saveSettings(patch: Partial<LuminaSettings>): Promise<LuminaSettings> {
  const cur = await getSettings();
  const next = sanitizeSettings({
    ...cur,
    ...patch,
    models: { ...cur.models, ...(patch.models || {}) },
    endpoints: { ...cur.endpoints, ...(patch.endpoints || {}) },
    apiKeys: { ...cur.apiKeys, ...(patch.apiKeys || {}) },
    customOpenAi: { ...cur.customOpenAi, ...(patch.customOpenAi || {}) },
    highlight: { ...cur.highlight, ...(patch.highlight || {}) },
    tts: { ...cur.tts, ...(patch.tts || {}) },
  });
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}

function registerContextMenus(): void {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'lumina-translate-selection',
      title: '用 Lumina 翻译选中文本',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: 'lumina-open-vocab',
      title: '打开 Lumina 生词本与背词工作台',
      contexts: ['action', 'page'],
    });
    chrome.contextMenus.create({
      id: 'lumina-open-reader',
      title: '打开 Lumina 双语文档精读器',
      contexts: ['action', 'page'],
    });
  });
}

async function bootstrapOnLifecycle(): Promise<void> {
  registerContextMenus();
  try {
    await migrateV1StorageToIdb();
  } catch (err) {
    console.warn('[Lumina SW] v1 migration error:', err);
  }
  // Start batched IndexedDB seeding asynchronously without blocking SW startup
  void ensureOfflineDatabaseSeeded().catch((err) => {
    console.warn('[Lumina SW] Offline dict seeding warning:', err);
  });
}

chrome.runtime.onInstalled.addListener(() => {
  void bootstrapOnLifecycle();
});

chrome.runtime.onStartup.addListener(() => {
  void bootstrapOnLifecycle();
});

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'lumina-translate-selection' && tab?.id && info.selectionText) {
    chrome.tabs
      .sendMessage(tab.id, {
        type: 'LUMINA_TRIGGER_TRANSLATE',
        text: info.selectionText,
      })
      .catch(() => {});
  } else if (info.menuItemId === 'lumina-open-vocab') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('vocab.html') });
  } else if (info.menuItemId === 'lumina-open-reader') {
    void chrome.tabs.create({ url: chrome.runtime.getURL('reader.html') });
  }
});

chrome.commands?.onCommand.addListener((command) => {
  if (command === 'translate-selection') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (tabId) {
        chrome.tabs.sendMessage(tabId, { type: 'LUMINA_TRIGGER_TRANSLATE' }).catch(() => {});
      }
    });
  }
});

// ---------------------------------------------------------------------------
// Long-lived Port for Real-Time SSE Streaming Translation
// ---------------------------------------------------------------------------
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== STREAM_PORT_NAME) return;
  let disconnected = false;
  port.onDisconnect.addListener(() => {
    disconnected = true;
  });

  const safePost = (ev: StreamPortEvent) => {
    if (disconnected) return;
    try {
      port.postMessage(ev);
    } catch {
      disconnected = true;
    }
  };

  port.onMessage.addListener((msg: StreamPortRequest) => {
    if (!msg || msg.type !== 'TRANSLATE_STREAM') return;
    const { requestId, payload } = msg;

    void (async () => {
      try {
        const settings = await getSettings();
        const result = await executeTranslation(settings, payload, {
          onStart: ({ provider, model, streaming }) => {
            safePost({ type: 'STREAM_START', requestId, provider, model, streaming });
          },
          onDelta: (delta, accumulated) => {
            safePost({ type: 'STREAM_CHUNK', requestId, delta, accumulated });
          },
        });
        safePost({ type: 'STREAM_DONE', requestId, result });
      } catch (err) {
        safePost({
          type: 'STREAM_ERROR',
          requestId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  });
});

// ---------------------------------------------------------------------------
// Standard Type-Safe RPC Listener
// ---------------------------------------------------------------------------
async function handleRpcMessage(
  message: LuminaRpcMessage,
  sender: chrome.runtime.MessageSender,
): Promise<LuminaRpcResult> {
  switch (message.type) {
    case 'LUMINA_GET_SETTINGS':
      return { ok: true, data: await getSettings() };

    case 'LUMINA_SAVE_SETTINGS':
      return { ok: true, data: await saveSettings(message.payload) };

    case 'LUMINA_TRANSLATE': {
      const settings = await getSettings();
      const data = await executeTranslation(settings, message.payload);
      return { ok: true, data };
    }

    case 'LUMINA_TRANSLATE_BATCH': {
      const settings = await getSettings();
      const data = await executeBatchTranslation(
        settings,
        message.payload.texts,
        message.payload.provider,
        message.payload.targetLang,
      );
      return { ok: true, data };
    }

    case 'LUMINA_TEST_PROVIDER': {
      const base = await getSettings();
      const merged = message.payload.settingsOverride
        ? sanitizeSettings({
            ...base,
            ...message.payload.settingsOverride,
            models: { ...base.models, ...(message.payload.settingsOverride.models || {}) },
            endpoints: { ...base.endpoints, ...(message.payload.settingsOverride.endpoints || {}) },
            apiKeys: { ...base.apiKeys, ...(message.payload.settingsOverride.apiKeys || {}) },
            customOpenAi: { ...base.customOpenAi, ...(message.payload.settingsOverride.customOpenAi || {}) },
          })
        : base;
      const data = await executeTranslation(merged, {
        text: 'Hello Lumina',
        provider: message.payload.provider,
        targetLang: 'zh-CN',
        isProbe: true,
      });
      return { ok: true, data };
    }

    case 'LUMINA_WORD_INSIGHTS': {
      const settings = await getSettings();
      const data = await fetchWordInsights(
        message.payload.word,
        settings,
        Boolean(message.payload.enrichWithAi),
      );
      return data ? { ok: true, data } : { ok: false, error: '未查到该词离线词典释义' };
    }

    case 'LUMINA_TTS': {
      const settings = await getSettings();
      const data = await handleTtsSynthesis(settings, message.payload, sender.tab?.id);
      return { ok: true, data };
    }

    case 'LUMINA_TTS_STOP': {
      await stopOffscreenAudio();
      return { ok: true };
    }

    case 'LUMINA_SAVE_FAVORITE': {
      const saved = await saveFavoriteWord(message.payload);
      await syncHighlightSetToStorage();
      return { ok: true, data: saved };
    }

    case 'LUMINA_MARK_MASTERED': {
      const updated = await markWordMastered(message.payload.word);
      await syncHighlightSetToStorage();
      return { ok: true, data: updated };
    }

    case 'LUMINA_SYNC_HIGHLIGHTS': {
      const words = await syncHighlightSetToStorage();
      return { ok: true, data: { count: words.length } };
    }

    case 'LUMINA_OPEN_PAGE': {
      const pageFile = `${message.payload.page}.html`;
      const query = message.payload.query ? `?${message.payload.query}` : '';
      await chrome.tabs.create({ url: chrome.runtime.getURL(`${pageFile}${query}`) });
      return { ok: true };
    }

    default:
      return { ok: false, error: '未知消息类型' };
  }
}

chrome.runtime.onMessage.addListener((message: LuminaRpcMessage & { target?: string }, sender, sendResponse) => {
  if (!message || message.target === 'offscreen') return false;
  if (typeof message.type !== 'string' || !message.type.startsWith('LUMINA_')) return false;

  void handleRpcMessage(message, sender)
    .then((res) => sendResponse(res))
    .catch((err) => {
      sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
  return true;
});
