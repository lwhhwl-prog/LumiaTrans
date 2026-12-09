(() => {
  // Cleanly tear down any older injected instance (e.g. after extension reload/update)
  if (typeof window.__LUMINA_CLEANUP__ === 'function') {
    try {
      window.__LUMINA_CLEANUP__();
    } catch {
      // ignore cleanup errors from invalidated context
    }
  }
  const staleHost = document.getElementById('lumina-translate-shadow-host');
  if (staleHost) staleHost.remove();

  let settings = {
    provider: 'deepseek',
    targetLang: 'zh-CN',
    style: 'natural',
    triggerMode: 'icon',
    theme: 'adaptive'
  };
  let settingsLoaded = false;

  let hostEl = null;
  let shadow = null;
  let triggerBtn = null;
  let cardEl = null;
  let currentAudio = null;
  let currentBlobUrl = null;
  let audioCtx = null;
  let currentSourceNode = null;
  let activeOffscreenPlaybackId = null;
  let speechRequestSeq = 0;
  let translateRequestSeq = 0;
  let activeAudioRole = null;
  let activeUtterances = [];
  let isPinned = false;
  let lastSelectionText = '';
  let lastRect = null;
  let mouseUpTimer = null;
  let activeDragCleanup = null;
  let savedCardSize = { width: 376, height: null };
  let etymologyExpanded = false;
  let wordInsightsSeq = 0;
  let wordTrail = [];
  let currentWordInsights = {
    word: '',
    phoneticUs: '',
    phoneticUk: '',
    etymology: null,
    loadingEtymology: false
  };
  try {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
    }
  } catch {
    // ignore
  }
  let currentState = {
    sourceText: '',
    translatedText: '',
    sourceLang: 'en-US',
    targetLang: 'zh-CN',
    provider: 'deepseek'
  };

  function extractLookupEnglishWord(raw) {
    const cleaned = String(raw || '').trim().replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
    if (!cleaned || cleaned.length < 2 || cleaned.length > 36) return '';
    return /^[A-Za-z]+(?:-[A-Za-z]+)?$/.test(cleaned) ? cleaned : '';
  }

  function isContextValid() {
    try {
      return Boolean(typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id);
    } catch {
      return false;
    }
  }

  function safeSendMessage(message, callback) {
    if (!isContextValid()) {
      callback?.({ ok: false, contextInvalidated: true, error: 'Lumina 插件已更新，请刷新当前网页（F5）后继续使用。' });
      return;
    }
    try {
      chrome.runtime.sendMessage(message, (res) => {
        try {
          if (chrome.runtime.lastError) {
            const msg = chrome.runtime.lastError.message || '';
            const invalidated = /invalidated|receiving end does not exist/i.test(msg);
            callback?.({
              ok: false,
              contextInvalidated: invalidated,
              error: invalidated
                ? 'Lumina 插件已更新，请刷新当前网页（F5）后继续使用。'
                : msg || '扩展通信失败'
            });
            return;
          }
          callback?.(res);
        } catch {
          callback?.({ ok: false, contextInvalidated: true, error: 'Lumina 插件已更新，请刷新当前网页（F5）后继续使用。' });
        }
      });
    } catch {
      callback?.({ ok: false, contextInvalidated: true, error: 'Lumina 插件已更新，请刷新当前网页（F5）后继续使用。' });
    }
  }

  function loadSettings() {
    if (!isContextValid()) return;
    try {
      chrome.storage.local.get(['luminaSettings', 'luminaCardSize', 'luminaEtymologyExpanded'], (res) => {
        if (chrome.runtime.lastError) return;
        settingsLoaded = true;
        if (res?.luminaSettings) {
          settings = { ...settings, ...res.luminaSettings };
          applyTheme();
        }
        if (typeof res?.luminaEtymologyExpanded === 'boolean') {
          etymologyExpanded = res.luminaEtymologyExpanded;
          renderWordEtymologySection();
        }
        if (res?.luminaCardSize && typeof res.luminaCardSize === 'object') {
          const w = Number(res.luminaCardSize.width);
          const h = res.luminaCardSize.height == null ? null : Number(res.luminaCardSize.height);
          savedCardSize = {
            width: Number.isFinite(w) ? Math.max(300, Math.min(760, Math.round(w))) : 376,
            height: h !== null && Number.isFinite(h) ? Math.max(185, Math.min(760, Math.round(h))) : null
          };
          applySavedCardSize();
        }
      });
    } catch {
      // ignore invalidated context
    }
  }

  function persistEtymologyExpanded(val) {
    etymologyExpanded = Boolean(val);
    if (!isContextValid()) return;
    try {
      chrome.storage.local.set({ luminaEtymologyExpanded: etymologyExpanded });
    } catch {
      // ignore
    }
  }

  function applySavedCardSize() {
    if (!cardEl) return;
    cardEl.style.width = `${savedCardSize.width}px`;
    if (savedCardSize.height) {
      cardEl.style.height = `${savedCardSize.height}px`;
      cardEl.classList.add('is-sized');
    } else {
      cardEl.style.height = '';
      cardEl.classList.remove('is-sized');
    }
  }

  function persistCardSize() {
    if (!isContextValid()) return;
    try {
      chrome.storage.local.set({ luminaCardSize: savedCardSize });
    } catch {
      // ignore
    }
  }

  const handleStorageChange = (changes, area) => {
    if (area !== 'local') return;
    if (changes.luminaSettings?.newValue) {
      settingsLoaded = true;
      settings = { ...settings, ...changes.luminaSettings.newValue };
      applyTheme();
    }
    if (typeof changes.luminaEtymologyExpanded?.newValue === 'boolean') {
      etymologyExpanded = changes.luminaEtymologyExpanded.newValue;
      renderWordEtymologySection();
    }
  };
  try {
    chrome.storage.onChanged.addListener(handleStorageChange);
  } catch {
    // ignore
  }

  function isDarkMode() {
    if (settings.theme === 'dark') return true;
    if (settings.theme === 'light') return false;
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  }

  const STYLES = `
    :host {
      all: initial;
      position: fixed;
      top: 0;
      left: 0;
      z-index: 2147483647;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Helvetica Neue", sans-serif;
      -webkit-font-smoothing: antialiased;
    }

    * { box-sizing: border-box; }

    .lumina-root {
      --glass-grad: linear-gradient(160deg, rgba(255, 255, 255, 0.88) 0%, rgba(246, 250, 255, 0.76) 54%, rgba(238, 246, 255, 0.84) 100%);
      --trigger-grad: linear-gradient(155deg, rgba(255, 255, 255, 0.94) 0%, rgba(240, 247, 255, 0.84) 100%);
      --glass-border: rgba(255, 255, 255, 0.92);
      --glass-stroke: rgba(15, 23, 42, 0.1);
      --glass-highlight: rgba(255, 255, 255, 0.99);
      --glass-sheen: linear-gradient(180deg, rgba(255, 255, 255, 0.54) 0%, rgba(255, 255, 255, 0.08) 18%, transparent 42%);
      --footer-tint: rgba(255, 255, 255, 0.34);
      --text-primary: #0f172a;
      --text-secondary: #475569;
      --text-muted: #5d6a7f;
      --accent: #0071e3;
      --accent-soft: rgba(0, 113, 227, 0.13);
      --divider: rgba(15, 23, 42, 0.08);
      --shadow: 0 28px 68px -18px rgba(15, 23, 42, 0.28), 0 8px 22px -6px rgba(15, 23, 42, 0.1);
      --btn-hover: rgba(15, 23, 42, 0.06);
    }

    .lumina-root.dark {
      --glass-grad: linear-gradient(160deg, rgba(32, 39, 54, 0.86) 0%, rgba(20, 25, 36, 0.8) 54%, rgba(15, 19, 29, 0.88) 100%);
      --trigger-grad: linear-gradient(155deg, rgba(40, 48, 66, 0.9) 0%, rgba(22, 27, 39, 0.86) 100%);
      --glass-border: rgba(255, 255, 255, 0.19);
      --glass-stroke: rgba(255, 255, 255, 0.08);
      --glass-highlight: rgba(255, 255, 255, 0.28);
      --glass-sheen: linear-gradient(180deg, rgba(255, 255, 255, 0.13) 0%, rgba(255, 255, 255, 0.02) 18%, transparent 40%);
      --footer-tint: rgba(255, 255, 255, 0.025);
      --text-primary: #f8fafc;
      --text-secondary: #cbd5e1;
      --text-muted: #94a3b8;
      --accent: #4ea5ff;
      --accent-soft: rgba(78, 165, 255, 0.22);
      --divider: rgba(255, 255, 255, 0.1);
      --shadow: 0 32px 76px -16px rgba(0, 0, 0, 0.78), 0 8px 24px -6px rgba(0, 0, 0, 0.52);
      --btn-hover: rgba(255, 255, 255, 0.1);
    }

    .lumina-trigger {
      position: fixed;
      pointer-events: auto;
      display: none;
      align-items: center;
      justify-content: center;
      width: 36px;
      height: 36px;
      border-radius: 13px;
      border: 1px solid var(--glass-border);
      outline: 0.5px solid var(--glass-stroke);
      background: var(--trigger-grad);
      backdrop-filter: blur(30px) saturate(215%);
      -webkit-backdrop-filter: blur(30px) saturate(215%);
      box-shadow: inset 0 1.5px 0 var(--glass-highlight), 0 14px 30px -8px rgba(15, 23, 42, 0.28);
      color: var(--text-primary);
      cursor: pointer;
      opacity: 0;
      transform: translate3d(0, 4px, 0) scale(0.9);
      transition: opacity 150ms cubic-bezier(0.16, 1, 0.3, 1), transform 180ms cubic-bezier(0.16, 1, 0.3, 1), color 140ms ease;
    }

    .lumina-trigger.visible {
      display: flex;
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }

    .lumina-trigger:hover {
      transform: translate3d(0, -1px, 0) scale(1.05);
      color: var(--accent);
    }

    .lumina-card {
      position: fixed;
      pointer-events: auto;
      display: none;
      flex-direction: column;
      width: 376px;
      min-width: 300px;
      max-width: calc(100vw - 24px);
      max-height: calc(100vh - 24px);
      border-radius: 23px;
      background: var(--glass-grad);
      backdrop-filter: blur(42px) saturate(225%);
      -webkit-backdrop-filter: blur(42px) saturate(225%);
      border: 1px solid var(--glass-border);
      outline: 0.5px solid var(--glass-stroke);
      box-shadow:
        inset 0 1.5px 0 var(--glass-highlight),
        inset 0 -1px 0 rgba(15, 23, 42, 0.05),
        var(--shadow);
      color: var(--text-primary);
      overflow: visible;
      opacity: 0;
      transform: translate3d(0, 6px, 0) scale(0.93);
      transition: opacity 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 250ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .lumina-card::before {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: inherit;
      pointer-events: none;
      background: var(--glass-sheen);
      z-index: 0;
    }

    .lumina-card > * {
      position: relative;
      z-index: 1;
    }

    .lumina-card.is-open {
      display: flex;
    }

    .lumina-card.visible {
      display: flex;
      opacity: 1;
      transform: translate3d(0, 0, 0) scale(1);
    }

    /* State-driven Orbiting Border Beam (active ONLY while translating/loading; paused at idle) */
    .lumina-beam-wrap {
      position: absolute !important;
      inset: 0;
      border-radius: inherit;
      pointer-events: none;
      z-index: 3 !important;
      opacity: 0;
      transition: opacity 280ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .lumina-card.is-loading .lumina-beam-wrap {
      opacity: 1;
    }

    .lumina-beam-ring {
      position: absolute;
      inset: -1px;
      border-radius: inherit;
      padding: 1.5px;
      background: conic-gradient(
        from var(--lumina-beam-angle, 0deg),
        transparent 0deg,
        transparent 252deg,
        rgba(56, 189, 248, 0.28) 288deg,
        rgba(0, 113, 227, 0.92) 326deg,
        rgba(129, 140, 248, 0.85) 346deg,
        transparent 360deg
      );
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      mask-composite: exclude;
      animation: luminaBeamOrbit 2.4s linear infinite;
      animation-play-state: paused;
    }

    .lumina-beam-halo {
      position: absolute;
      inset: -1px;
      border-radius: inherit;
      padding: 2px;
      background: conic-gradient(
        from var(--lumina-beam-angle, 0deg),
        transparent 0deg,
        transparent 268deg,
        rgba(56, 189, 248, 0.36) 320deg,
        rgba(129, 140, 248, 0.32) 346deg,
        transparent 360deg
      );
      -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
      mask-composite: exclude;
      filter: blur(5px);
      opacity: 0.72;
      animation: luminaBeamOrbit 2.4s linear infinite;
      animation-play-state: paused;
    }

    .lumina-card.is-loading .lumina-beam-ring,
    .lumina-card.is-loading .lumina-beam-halo {
      animation-play-state: running;
    }

    @keyframes luminaBeamOrbit {
      from { --lumina-beam-angle: 0deg; }
      to { --lumina-beam-angle: 360deg; }
    }

    .lumina-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 11px 14px;
      border-radius: 22px 22px 0 0;
      border-bottom: 1px solid var(--divider);
      cursor: grab;
      user-select: none;
    }

    .lumina-header:active { cursor: grabbing; }

    .lumina-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 500;
      color: var(--text-muted);
    }

    .lumina-brand {
      color: var(--text-primary);
      font-weight: 600;
      letter-spacing: -0.01em;
    }

    .lumina-lang-btn {
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-size: 12px;
      font-weight: 500;
      padding: 2px 7px;
      border-radius: 7px;
      cursor: pointer;
      transition: background 140ms ease, color 140ms ease;
    }

    .lumina-lang-btn:hover {
      background: var(--btn-hover);
      color: var(--accent);
    }

    .lumina-actions {
      display: flex;
      align-items: center;
      gap: 2px;
    }

    .lumina-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 28px;
      height: 28px;
      border: none;
      border-radius: 9px;
      background: transparent;
      color: var(--text-muted);
      cursor: pointer;
      transition: background 140ms ease, color 140ms ease, transform 120ms ease;
    }

    .lumina-icon-btn:hover {
      background: var(--btn-hover);
      color: var(--text-primary);
    }

    .lumina-icon-btn.active {
      background: var(--accent-soft);
      color: var(--accent);
    }

    .lumina-youdao-btn {
      display: inline-flex;
      background: rgba(225, 29, 72, 0.09);
      color: #e11d48;
      text-decoration: none;
    }

    .lumina-youdao-btn:hover {
      background: rgba(225, 29, 72, 0.18);
      color: #be123c;
    }

    .lumina-root.dark .lumina-youdao-btn {
      background: rgba(251, 113, 133, 0.14);
      color: #fb7185;
    }

    .lumina-root.dark .lumina-youdao-btn:hover {
      background: rgba(251, 113, 133, 0.24);
      color: #fda4af;
    }

    .lumina-reload-btn {
      margin-top: 8px;
      border: 1px solid var(--accent);
      background: var(--accent-soft);
      color: var(--accent);
      border-radius: 8px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 500;
      cursor: pointer;
    }

    .lumina-body {
      padding: 14px 16px 15px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      flex: 1 1 auto;
      min-height: 84px;
      max-height: 360px;
      overflow-y: auto;
    }

    .lumina-card.is-sized .lumina-body {
      max-height: none;
    }

    .lumina-block {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
    }

    .lumina-source-col {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }

    .lumina-source-text {
      font-size: 13px;
      line-height: 1.55;
      color: var(--text-secondary);
      word-break: break-word;
    }

    .lumina-back-btn {
      display: none;
      align-items: center;
      gap: 3px;
      border: none;
      background: transparent;
      color: var(--accent);
      font-size: 11.5px;
      font-weight: 500;
      padding: 2px 6px;
      border-radius: 7px;
      cursor: pointer;
      max-width: 112px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      transition: background 140ms ease;
    }

    .lumina-back-btn.visible {
      display: inline-flex;
    }

    .lumina-back-btn:hover {
      background: var(--btn-hover);
    }

    .lumina-phonetic-row {
      display: none;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
      margin-top: 1px;
    }

    .lumina-phonetic-row.visible {
      display: flex;
    }

    .lumina-phonetic-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-size: 11.5px;
      line-height: 1.3;
      padding: 1px 4px;
      margin-left: -4px;
      border-radius: 6px;
      cursor: pointer;
      transition: background 140ms ease, color 140ms ease;
    }

    .lumina-phonetic-btn:hover,
    .lumina-phonetic-btn.active {
      background: var(--btn-hover);
      color: var(--accent);
    }

    .lumina-phonetic-tag {
      font-weight: 600;
      font-size: 10.5px;
      opacity: 0.9;
    }

    .lumina-phonetic-ipa {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 11.5px;
    }

    .lumina-etym-box {
      display: none;
      flex-direction: column;
      gap: 6px;
      padding-top: 8px;
      border-top: 1px solid var(--divider);
    }

    .lumina-etym-box.visible {
      display: flex;
    }

    .lumina-etym-toggle {
      width: 100%;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-size: 11.5px;
      font-weight: 500;
      padding: 2px 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      cursor: pointer;
      text-align: left;
      transition: color 140ms ease;
    }

    .lumina-etym-toggle:hover {
      color: var(--text-primary);
    }

    .lumina-etym-toggle-left {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .lumina-etym-caret {
      font-size: 10px;
      opacity: 0.72;
      transition: transform 140ms ease;
      flex-shrink: 0;
    }

    .lumina-etym-toggle.expanded .lumina-etym-caret {
      transform: rotate(180deg);
    }

    .lumina-etym-collapse {
      display: grid;
      grid-template-rows: 0fr;
      opacity: 0;
      transition: grid-template-rows 240ms cubic-bezier(0.22, 1, 0.36, 1), opacity 200ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .lumina-etym-collapse.is-open {
      grid-template-rows: 1fr;
      opacity: 1;
    }

    .lumina-etym-collapse-inner {
      overflow: hidden;
      min-height: 0;
    }

    .lumina-etym-body {
      display: flex;
      flex-direction: column;
      gap: 5px;
      padding: 4px 0 0 2px;
    }

    .lumina-etym-formula {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 4px;
      font-size: 12px;
      line-height: 1.5;
      color: var(--text-secondary);
    }

    .lumina-etym-part-root {
      color: var(--text-primary);
      font-weight: 600;
      text-decoration: underline;
      text-decoration-color: var(--accent);
      text-underline-offset: 3px;
      text-decoration-thickness: 1.5px;
    }

    .lumina-etym-gloss {
      font-size: 11px;
      color: var(--text-muted);
    }

    .lumina-etym-plus {
      color: var(--text-muted);
      opacity: 0.6;
      padding: 0 2px;
    }

    .lumina-etym-mnemonic {
      font-size: 12px;
      line-height: 1.55;
      color: var(--text-secondary);
    }

    .lumina-cognate-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: var(--text-muted);
      padding-top: 2px;
    }

    .lumina-cognate-btn {
      border: none;
      background: transparent;
      color: var(--accent);
      font-size: 11.5px;
      font-weight: 500;
      padding: 1px 4px;
      border-radius: 5px;
      cursor: pointer;
      transition: background 140ms ease;
    }

    .lumina-cognate-btn:hover {
      background: var(--accent-soft);
      text-decoration: underline;
      text-underline-offset: 2px;
    }

    .lumina-cognate-gloss {
      color: var(--text-muted);
      font-weight: 400;
      margin-left: 2px;
    }

    .lumina-divider {
      height: 1px;
      background: var(--divider);
      width: 100%;
    }

    .lumina-target-text {
      flex: 1;
      font-size: 14.5px;
      line-height: 1.62;
      font-weight: 500;
      color: var(--text-primary);
      word-break: break-word;
      white-space: pre-wrap;
    }

    .lumina-error {
      font-size: 12.5px;
      line-height: 1.5;
      color: #dc2626;
    }

    .lumina-root.dark .lumina-error { color: #f87171; }

    .lumina-skeleton {
      height: 14px;
      border-radius: 6px;
      background: linear-gradient(90deg, var(--divider) 25%, var(--btn-hover) 50%, var(--divider) 75%);
      background-size: 200% 100%;
      animation: luminaShimmer 1.1s ease-in-out infinite;
    }

    .lumina-footer {
      position: relative;
      z-index: 8;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 9px 18px 9px 14px;
      border-radius: 0 0 22px 22px;
      border-top: 1px solid var(--divider);
      background: var(--footer-tint);
      font-size: 11.5px;
      color: var(--text-muted);
      flex-shrink: 0;
    }

    .lumina-resize-e {
      position: absolute;
      top: 16px;
      right: 0;
      bottom: 16px;
      width: 6px;
      cursor: ew-resize;
      z-index: 6;
    }

    .lumina-resize-w {
      position: absolute;
      top: 16px;
      left: 0;
      bottom: 16px;
      width: 6px;
      cursor: ew-resize;
      z-index: 6;
    }

    .lumina-resize-s {
      position: absolute;
      left: 16px;
      right: 16px;
      bottom: 0;
      height: 6px;
      cursor: ns-resize;
      z-index: 6;
    }

    .lumina-resize-sw {
      position: absolute;
      left: 0;
      bottom: 0;
      width: 14px;
      height: 14px;
      cursor: nesw-resize;
      z-index: 7;
    }

    .lumina-resize-se {
      position: absolute;
      right: 0;
      bottom: 0;
      width: 14px;
      height: 14px;
      cursor: nwse-resize;
      z-index: 7;
    }

    .lumina-body::-webkit-scrollbar {
      width: 5px;
      height: 5px;
    }

    .lumina-body::-webkit-scrollbar-button {
      display: none;
      width: 0;
      height: 0;
    }

    .lumina-body::-webkit-scrollbar-track,
    .lumina-body::-webkit-scrollbar-corner {
      background: transparent;
    }

    .lumina-body::-webkit-scrollbar-thumb {
      background: rgba(100, 116, 139, 0.28);
      border-radius: 999px;
    }

    .lumina-body::-webkit-scrollbar-thumb:hover {
      background: rgba(100, 116, 139, 0.45);
    }

    .lumina-provider-switch {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }

    .lumina-provider-pill {
      position: absolute;
      top: 0;
      left: 0;
      z-index: 0;
      box-sizing: border-box;
      border-radius: 7px;
      pointer-events: none;
      opacity: 0;
      background: var(--accent-soft);
      border: 1px solid rgba(0, 113, 227, 0.16);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.55);
      transform-origin: center center;
      will-change: transform, width;
      transition:
        transform 340ms cubic-bezier(0.34, 1.56, 0.64, 1),
        width 280ms cubic-bezier(0.22, 1, 0.36, 1),
        height 280ms cubic-bezier(0.22, 1, 0.36, 1),
        opacity 180ms ease;
    }

    .lumina-root.dark .lumina-provider-pill {
      border-color: rgba(125, 211, 252, 0.22);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.18);
    }

    .lumina-provider-btn {
      position: relative;
      z-index: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      height: 24px;
      border: none;
      background: transparent;
      color: var(--text-muted);
      font-size: 11.5px;
      line-height: 1;
      font-weight: 500;
      padding: 0 7px;
      border-radius: 7px;
      cursor: pointer;
      white-space: nowrap;
      transition: background 140ms ease, color 140ms ease;
    }

    .lumina-provider-btn:hover {
      background: var(--btn-hover);
      color: var(--text-primary);
    }

    .lumina-provider-btn.active {
      background: transparent;
      color: var(--accent);
    }

    .lumina-provider-btn.active:hover {
      background: transparent;
      color: var(--accent);
    }

    .lumina-more-trigger {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }

    .lumina-more-caret {
      font-size: 9.5px;
      line-height: 1;
      opacity: 0.78;
      transition: transform 140ms ease;
    }

    .lumina-more-trigger.open .lumina-more-caret {
      transform: rotate(180deg);
    }

    .lumina-more-menu {
      position: absolute;
      left: 0;
      bottom: calc(100% + 10px);
      width: 248px;
      padding: 8px;
      border-radius: 16px;
      background: var(--glass-grad);
      backdrop-filter: blur(42px) saturate(225%);
      -webkit-backdrop-filter: blur(42px) saturate(225%);
      border: 1px solid var(--glass-border);
      outline: 0.5px solid var(--glass-stroke);
      box-shadow: inset 0 1px 0 var(--glass-highlight), 0 18px 40px -12px rgba(15, 23, 42, 0.34);
      display: none;
      flex-direction: column;
      gap: 7px;
      z-index: 30;
    }

    .lumina-more-menu.open {
      display: flex;
    }

    .lumina-more-group-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 6px 3px;
      font-size: 10px;
      font-weight: 500;
      color: var(--text-muted);
      opacity: 0.85;
    }

    .lumina-more-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 4px;
    }

    .lumina-more-item {
      border: none;
      background: transparent;
      color: var(--text-primary);
      font-size: 11.5px;
      font-weight: 500;
      padding: 6px 8px;
      border-radius: 10px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
      white-space: nowrap;
      transition: background 140ms ease, color 140ms ease;
    }

    .lumina-more-item:hover {
      background: var(--btn-hover);
    }

    .lumina-more-item.active {
      background: var(--accent-soft);
      color: var(--accent);
    }

    .lumina-more-key {
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 10px;
      color: var(--text-muted);
      opacity: 0.78;
    }

    .lumina-more-sep {
      height: 1px;
      background: var(--divider);
      margin: 1px 2px;
    }

    .lumina-hint-label {
      font-size: 11px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      max-width: 148px;
    }

    .lumina-hint-label.is-fallback {
      color: #b45309;
      font-weight: 500;
    }

    .lumina-root.dark .lumina-hint-label.is-fallback {
      color: #fcd34d;
    }

    @keyframes luminaShimmer {
      0% { background-position: 200% 0; }
      100% { background-position: -200% 0; }
    }

    @media (prefers-reduced-motion: reduce) {
      .lumina-card,
      .lumina-trigger,
      .lumina-provider-pill,
      .lumina-etym-collapse {
        transition-duration: 0.01ms !important;
      }
      .lumina-beam-ring,
      .lumina-beam-halo {
        animation: none !important;
      }
    }
  `;

  function createSvg(pathD, size = 15) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    pathD.forEach((d) => {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      svg.appendChild(path);
    });
    return svg;
  }

  const ICONS = {
    translate: ['M5 8l6 6', 'M4 14l6-6 2-3', 'M2 5h12', 'M7 2h1', 'M22 22l-5-10-5 10', 'M14 18h6'],
    speaker: ['M11 5L6 9H2v6h4l5 4V5z', 'M15.54 8.46a5 5 0 0 1 0 7.07', 'M19.07 4.93a10 10 0 0 1 0 14.14'],
    stop: ['M6 6h12v12H6z'],
    copy: ['M9 9h11v11H9z', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
    check: ['M20 6L9 17l-5-5'],
    pin: ['M12 17v5', 'M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1h1V4H7v2h1a1 1 0 0 1 1 1v3.76z'],
    settings: ['M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'],
    book: ['M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z', 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z'],
    back: ['M19 12H5', 'M12 19l-7-7 7-7'],
    close: ['M18 6L6 18', 'M6 6l12 12']
  };

  let rootEl, backTrailBtn, langMetaEl, sourceTextEl, phoneticRowEl, etymBoxEl, targetContainerEl, sourceSpeakBtn, targetSpeakBtn, copyBtn, pinBtn, youdaoDictLink, ttsHintEl, moreTriggerBtn, moreTriggerLabelEl, moreMenuEl, providerSwitchEl, providerPillEl;
  let providerBtns = {};
  let moreMenuBtns = {};
  let moreMenuOpen = false;
  let lastPillX = null;
  let pillStretchTimer = null;
  let cardOpenRaf = null;

  const PINNED_PROVIDERS = [
    { id: 'deepseek', label: 'DeepSeek', shortLabel: 'DeepSeek', shortcut: 1 },
    { id: 'youdao', label: '有道翻译', shortLabel: '有道', shortcut: 2 },
    { id: 'bing', label: '必应翻译', shortLabel: '必应', shortcut: 3 }
  ];
  const OVERFLOW_PROVIDERS = {
    gemini: { id: 'gemini', label: 'Gemini', shortLabel: 'Gemini', shortcut: 4 },
    qwen: { id: 'qwen', label: 'Qwen', shortLabel: 'Qwen', shortcut: 5 },
    google: { id: 'google', label: 'Google 翻译', shortLabel: 'Google', shortcut: 6 }
  };
  const ALL_QUICK_ORDER = ['deepseek', 'youdao', 'bing', 'gemini', 'qwen', 'google'];

  function closeMoreMenu() {
    moreMenuOpen = false;
    if (moreMenuEl) moreMenuEl.classList.remove('open');
    if (moreTriggerBtn) {
      moreTriggerBtn.classList.remove('open');
      moreTriggerBtn.setAttribute('aria-expanded', 'false');
    }
  }

  function selectProviderFromUI(providerId) {
    closeMoreMenu();
    currentState.provider = providerId;
    settings.provider = providerId;
    settingsLoaded = true;
    updateProviderButtons();
    safeSendMessage({ type: 'LUMINA_UPDATE_PREF', payload: { provider: providerId } });
    if (currentState.sourceText) {
      runTranslation(currentState.sourceText, providerId);
    }
  }

  function ensureUI() {
    if (hostEl) return;
    try {
      if (typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function') {
        CSS.registerProperty({
          name: '--lumina-beam-angle',
          syntax: '<angle>',
          inherits: false,
          initialValue: '0deg'
        });
      }
    } catch {
      // Property may already be registered
    }

    hostEl = document.createElement('div');
    hostEl.id = 'lumina-translate-shadow-host';
    shadow = hostEl.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = STYLES;
    shadow.appendChild(styleEl);

    rootEl = document.createElement('div');
    rootEl.className = 'lumina-root';
    shadow.appendChild(rootEl);

    // Floating micro trigger
    triggerBtn = document.createElement('button');
    triggerBtn.className = 'lumina-trigger';
    triggerBtn.title = 'Lumina 翻译';
    triggerBtn.appendChild(createSvg(ICONS.translate, 16));
    triggerBtn.addEventListener('mousedown', (e) => e.stopPropagation());
    triggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const tr = triggerBtn.getBoundingClientRect();
      const origin = tr && tr.width > 0 ? { x: tr.left + tr.width / 2, y: tr.top + tr.height / 2 } : null;
      hideTrigger();
      openCardAtRect(lastRect, lastSelectionText, origin);
    });
    rootEl.appendChild(triggerBtn);

    // Main Translation Popover Card
    cardEl = document.createElement('div');
    cardEl.className = 'lumina-card';
    cardEl.addEventListener('mousedown', (e) => e.stopPropagation());

    // State-driven Orbiting Border Beam (active strictly while loading)
    const beamWrap = document.createElement('div');
    beamWrap.className = 'lumina-beam-wrap';
    beamWrap.setAttribute('aria-hidden', 'true');
    const beamHalo = document.createElement('div');
    beamHalo.className = 'lumina-beam-halo';
    const beamRing = document.createElement('div');
    beamRing.className = 'lumina-beam-ring';
    beamWrap.append(beamHalo, beamRing);
    cardEl.appendChild(beamWrap);

    // Header
    const header = document.createElement('div');
    header.className = 'lumina-header';

    const meta = document.createElement('div');
    meta.className = 'lumina-meta';
    const brand = document.createElement('span');
    brand.className = 'lumina-brand';
    brand.textContent = 'Lumina';
    const dot = document.createElement('span');
    dot.textContent = '·';
    backTrailBtn = document.createElement('button');
    backTrailBtn.type = 'button';
    backTrailBtn.className = 'lumina-back-btn';
    backTrailBtn.title = '返回上一个词（快捷键 Alt+←）';
    backTrailBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      stepBackWordTrail();
    });

    langMetaEl = document.createElement('button');
    langMetaEl.className = 'lumina-lang-btn';
    langMetaEl.title = '点击快速切换中英文翻译方向';
    langMetaEl.textContent = 'EN ⇄ 中文';
    langMetaEl.addEventListener('click', () => {
      const nextTarget = (currentState.targetLang || settings.targetLang || 'zh-CN').startsWith('zh') ? 'en-US' : 'zh-CN';
      settings.targetLang = nextTarget;
      safeSendMessage({ type: 'LUMINA_UPDATE_PREF', payload: { targetLang: nextTarget } });
      const nextText = currentState.translatedText || currentState.sourceText;
      if (nextText) runTranslation(nextText, currentState.provider, nextTarget);
    });
    meta.append(backTrailBtn, brand, dot, langMetaEl);

    const actions = document.createElement('div');
    actions.className = 'lumina-actions';

    youdaoDictLink = document.createElement('a');
    youdaoDictLink.className = 'lumina-icon-btn lumina-youdao-btn';
    youdaoDictLink.href = 'https://dict.youdao.com/';
    youdaoDictLink.title = '前往网页版有道词典查询';
    youdaoDictLink.setAttribute('aria-label', '前往网页版有道词典查询');
    youdaoDictLink.target = '_blank';
    youdaoDictLink.rel = 'noopener noreferrer';
    youdaoDictLink.appendChild(createSvg(ICONS.book, 14));

    pinBtn = document.createElement('button');
    pinBtn.className = 'lumina-icon-btn';
    pinBtn.title = '固定窗口';
    pinBtn.appendChild(createSvg(ICONS.pin, 14));
    pinBtn.addEventListener('click', () => {
      isPinned = !isPinned;
      pinBtn.classList.toggle('active', isPinned);
    });

    copyBtn = document.createElement('button');
    copyBtn.className = 'lumina-icon-btn';
    copyBtn.title = '复制译文';
    copyBtn.appendChild(createSvg(ICONS.copy, 14));
    copyBtn.addEventListener('click', async () => {
      if (!currentState.translatedText) return;
      await navigator.clipboard.writeText(currentState.translatedText).catch(() => {});
      copyBtn.replaceChildren(createSvg(ICONS.check, 14));
      copyBtn.classList.add('active');
      setTimeout(() => {
        copyBtn.replaceChildren(createSvg(ICONS.copy, 14));
        copyBtn.classList.remove('active');
      }, 1200);
    });

    const settingsBtn = document.createElement('button');
    settingsBtn.className = 'lumina-icon-btn';
    settingsBtn.title = '打开扩展设置';
    settingsBtn.appendChild(createSvg(ICONS.settings, 14));
    settingsBtn.addEventListener('click', () => {
      safeSendMessage({ type: 'LUMINA_OPEN_OPTIONS' });
    });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'lumina-icon-btn';
    closeBtn.title = '关闭';
    closeBtn.appendChild(createSvg(ICONS.close, 14));
    closeBtn.addEventListener('click', () => hideCard(true));

    actions.append(youdaoDictLink, pinBtn, copyBtn, settingsBtn, closeBtn);
    header.append(meta, actions);
    makeDraggable(header, cardEl);

    // Body
    const body = document.createElement('div');
    body.className = 'lumina-body';

    const sourceBlock = document.createElement('div');
    sourceBlock.className = 'lumina-block';
    const sourceCol = document.createElement('div');
    sourceCol.className = 'lumina-source-col';
    sourceTextEl = document.createElement('div');
    sourceTextEl.className = 'lumina-source-text';
    phoneticRowEl = document.createElement('div');
    phoneticRowEl.className = 'lumina-phonetic-row';
    sourceCol.append(sourceTextEl, phoneticRowEl);

    sourceSpeakBtn = document.createElement('button');
    sourceSpeakBtn.className = 'lumina-icon-btn';
    sourceSpeakBtn.title = 'Google Cloud TTS 朗读原文';
    sourceSpeakBtn.appendChild(createSvg(ICONS.speaker, 15));
    sourceSpeakBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      speakText('source');
    });
    sourceBlock.append(sourceCol, sourceSpeakBtn);

    const divider = document.createElement('div');
    divider.className = 'lumina-divider';

    const targetBlock = document.createElement('div');
    targetBlock.className = 'lumina-block';
    targetContainerEl = document.createElement('div');
    targetContainerEl.className = 'lumina-target-text';
    targetSpeakBtn = document.createElement('button');
    targetSpeakBtn.className = 'lumina-icon-btn';
    targetSpeakBtn.title = 'Google Cloud TTS 朗读译文';
    targetSpeakBtn.appendChild(createSvg(ICONS.speaker, 15));
    targetSpeakBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      speakText('target');
    });
    targetBlock.append(targetContainerEl, targetSpeakBtn);

    etymBoxEl = document.createElement('div');
    etymBoxEl.className = 'lumina-etym-box';

    body.append(sourceBlock, divider, targetBlock, etymBoxEl);

    // Footer (Plan A Quick Provider Switcher: 3 Pinned + Smart Overflow Menu)
    const footer = document.createElement('div');
    footer.className = 'lumina-footer';

    providerSwitchEl = document.createElement('div');
    providerSwitchEl.className = 'lumina-provider-switch';

    providerPillEl = document.createElement('div');
    providerPillEl.className = 'lumina-provider-pill';
    providerPillEl.setAttribute('aria-hidden', 'true');
    providerSwitchEl.appendChild(providerPillEl);

    PINNED_PROVIDERS.forEach((p) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lumina-provider-btn';
      btn.textContent = p.shortLabel;
      btn.title = `${p.label}（快捷键 ${p.shortcut}）`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        selectProviderFromUI(p.id);
      });
      providerBtns[p.id] = btn;
      providerSwitchEl.appendChild(btn);
    });

    // 4th Smart Overflow Trigger
    moreTriggerBtn = document.createElement('button');
    moreTriggerBtn.type = 'button';
    moreTriggerBtn.className = 'lumina-provider-btn lumina-more-trigger';
    moreTriggerBtn.title = '更多引擎：Gemini · Qwen · Google（快捷键 1–6）';
    moreTriggerBtn.setAttribute('aria-expanded', 'false');
    moreTriggerLabelEl = document.createElement('span');
    moreTriggerLabelEl.textContent = '更多';
    const caret = document.createElement('span');
    caret.className = 'lumina-more-caret';
    caret.textContent = '▾';
    moreTriggerBtn.append(moreTriggerLabelEl, caret);
    moreTriggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      moreMenuOpen = !moreMenuOpen;
      moreMenuEl.classList.toggle('open', moreMenuOpen);
      moreTriggerBtn.classList.toggle('open', moreMenuOpen);
      moreTriggerBtn.setAttribute('aria-expanded', String(moreMenuOpen));
    });
    providerSwitchEl.appendChild(moreTriggerBtn);

    // Upward 2-column engine menu (symmetric 2x2 free + 2x2 AI)
    moreMenuEl = document.createElement('div');
    moreMenuEl.className = 'lumina-more-menu';
    moreMenuEl.addEventListener('mousedown', (e) => e.stopPropagation());

    const buildMenuGroup = (titleLeft, titleRight, entries) => {
      const group = document.createElement('div');
      const head = document.createElement('div');
      head.className = 'lumina-more-group-head';
      const l = document.createElement('span');
      l.textContent = titleLeft;
      const r = document.createElement('span');
      r.textContent = titleRight;
      head.append(l, r);

      const grid = document.createElement('div');
      grid.className = 'lumina-more-grid';
      entries.forEach((item) => {
        const itemBtn = document.createElement('button');
        itemBtn.type = 'button';
        itemBtn.className = 'lumina-more-item';
        const lbl = document.createElement('span');
        lbl.textContent = item.label;
        const keyHint = document.createElement('span');
        keyHint.className = 'lumina-more-key';
        keyHint.textContent = String(item.shortcut);
        itemBtn.append(lbl, keyHint);
        itemBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          selectProviderFromUI(item.id);
        });
        moreMenuBtns[item.id] = itemBtn;
        grid.appendChild(itemBtn);
      });
      group.append(head, grid);
      return group;
    };

    const freeGroup = buildMenuGroup('免配置免费', '免 Key', [
      { id: 'bing', label: '必应', shortcut: 3 },
      { id: 'google', label: 'Google', shortcut: 6 }
    ]);
    const sep = document.createElement('div');
    sep.className = 'lumina-more-sep';
    const aiGroup = buildMenuGroup('AI 与词典引擎', '按 1–6 秒切', [
      { id: 'deepseek', label: 'DeepSeek', shortcut: 1 },
      { id: 'youdao', label: '有道', shortcut: 2 },
      { id: 'gemini', label: 'Gemini', shortcut: 4 },
      { id: 'qwen', label: 'Qwen', shortcut: 5 }
    ]);
    moreMenuEl.append(freeGroup, sep, aiGroup);
    providerSwitchEl.appendChild(moreMenuEl);

    ttsHintEl = document.createElement('span');
    ttsHintEl.className = 'lumina-hint-label';
    ttsHintEl.textContent = 'Google Cloud TTS';
    footer.append(providerSwitchEl, ttsHintEl);

    cardEl.append(header, body, footer);
    cardEl.addEventListener('mousedown', (e) => {
      if (moreMenuOpen && providerSwitchEl && !providerSwitchEl.contains(e.target)) {
        closeMoreMenu();
      }
    });
    attachCardResizeHandles(cardEl);
    applySavedCardSize();
    rootEl.appendChild(cardEl);
    document.documentElement.appendChild(hostEl);
    applyTheme();
  }

  function updateTtsHint(fallbackNotice) {
    const engine = settings.tts?.engine || 'edge-tts';
    const label =
      engine === 'edge-tts'
        ? '微软神经语音（免 Key）'
        : engine === 'gemini-tts'
          ? 'Gemini-TTS'
          : 'Google Cloud TTS';
    if (ttsHintEl) {
      if (fallbackNotice) {
        ttsHintEl.textContent = fallbackNotice;
        ttsHintEl.title = fallbackNotice;
        ttsHintEl.classList.add('is-fallback');
      } else {
        ttsHintEl.textContent = label;
        ttsHintEl.title = label;
        ttsHintEl.classList.remove('is-fallback');
      }
    }
    if (sourceSpeakBtn) sourceSpeakBtn.title = `${label} 朗读原文`;
    if (targetSpeakBtn) targetSpeakBtn.title = `${label} 朗读译文`;
  }

  function applyTheme() {
    if (!rootEl) return;
    rootEl.classList.toggle('dark', isDarkMode());
    updateTtsHint();
  }

  function measureOffsetInTrack(track, target) {
    let x = 0;
    let y = 0;
    let el = target;
    let reached = false;
    while (el && el !== track) {
      x += el.offsetLeft;
      y += el.offsetTop;
      const parent = el.offsetParent;
      if (parent === track) {
        reached = true;
        break;
      }
      if (parent) {
        x += parent.clientLeft - parent.scrollLeft;
        y += parent.clientTop - parent.scrollTop;
      }
      el = parent;
    }
    if (reached) {
      return {
        x: Math.round(x - track.scrollLeft),
        y: Math.round(y - track.scrollTop),
        w: Math.round(target.offsetWidth),
        h: Math.round(target.offsetHeight)
      };
    }
    const trackRect = track.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const sx = track.offsetWidth > 0 ? trackRect.width / track.offsetWidth : 1;
    const sy = track.offsetHeight > 0 ? trackRect.height / track.offsetHeight : 1;
    const safeSx = sx > 0.05 ? sx : 1;
    const safeSy = sy > 0.05 ? sy : 1;
    return {
      x: Math.round((targetRect.left - trackRect.left) / safeSx),
      y: Math.round((targetRect.top - trackRect.top) / safeSy),
      w: Math.round(targetRect.width / safeSx),
      h: Math.round(targetRect.height / safeSy)
    };
  }

  function syncProviderPill(animate = true) {
    if (!providerPillEl || !providerSwitchEl || !cardEl) return;
    const active = currentState.provider || settings.provider || 'deepseek';
    const target = providerBtns[active] || moreTriggerBtn;
    if (!target) return;
    const { x, y, w, h } = measureOffsetInTrack(providerSwitchEl, target);
    if (!w || !h) return;
    const prevX = lastPillX;
    lastPillX = x;

    providerPillEl.style.width = `${w}px`;
    providerPillEl.style.height = `${h}px`;
    providerPillEl.style.opacity = '1';

    if (pillStretchTimer !== null) {
      clearTimeout(pillStretchTimer);
      pillStretchTimer = null;
    }

    const prefersReduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!animate || prevX === null || Math.abs(x - prevX) < 2 || prefersReduced) {
      providerPillEl.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(1)`;
      return;
    }

    const stretch = Math.min(1.14, 1 + Math.abs(x - prevX) / 420);
    providerPillEl.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(${stretch.toFixed(3)})`;
    pillStretchTimer = setTimeout(() => {
      pillStretchTimer = null;
      if (providerPillEl) {
        providerPillEl.style.transform = `translate3d(${x}px, ${y}px, 0) scaleX(1)`;
      }
    }, 105);
  }

  function updateProviderButtons(animate = true) {
    const active = currentState.provider || settings.provider || 'deepseek';
    Object.entries(providerBtns).forEach(([id, btn]) => {
      btn.classList.toggle('active', id === active);
    });
    Object.entries(moreMenuBtns).forEach(([id, btn]) => {
      btn.classList.toggle('active', id === active);
    });
    const overflowMeta = OVERFLOW_PROVIDERS[active];
    if (moreTriggerBtn && moreTriggerLabelEl) {
      moreTriggerLabelEl.textContent = overflowMeta ? overflowMeta.shortLabel : '更多';
      moreTriggerBtn.classList.toggle('active', Boolean(overflowMeta));
    }
    if (youdaoDictLink) {
      const q = (currentState.sourceText || '').trim();
      youdaoDictLink.href = q
        ? `https://dict.youdao.com/w/${encodeURIComponent(q)}/`
        : 'https://dict.youdao.com/';
    }
    requestAnimationFrame(() => syncProviderPill(animate));
  }

  function makeDraggable(handle, target) {
    handle.style.touchAction = 'none';
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target.closest('button, a')) return;
      if (activeDragCleanup) activeDragCleanup();

      const startX = e.clientX;
      const startY = e.clientY;
      const rect = target.getBoundingClientRect();
      const origLeft = rect.left;
      const origTop = rect.top;
      const cardW = target.offsetWidth || 376;
      const cardH = target.offsetHeight || 220;
      let pendingLeft = origLeft;
      let pendingTop = origTop;
      let rafId = null;
      target.style.willChange = 'left, top';

      const flush = () => {
        rafId = null;
        target.style.left = `${pendingLeft}px`;
        target.style.top = `${pendingTop}px`;
      };

      const onMove = (ev) => {
        pendingLeft = Math.max(12, Math.min(window.innerWidth - cardW - 12, origLeft + (ev.clientX - startX)));
        pendingTop = Math.max(12, Math.min(window.innerHeight - cardH - 12, origTop + (ev.clientY - startY)));
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flush);
        }
      };

      const cleanup = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', cleanup);
        window.removeEventListener('pointercancel', cleanup);
        window.removeEventListener('blur', cleanup);
        target.style.willChange = '';
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
        activeDragCleanup = null;
      };

      activeDragCleanup = cleanup;
      window.addEventListener('pointermove', onMove, { passive: true });
      window.addEventListener('pointerup', cleanup, { passive: true });
      window.addEventListener('pointercancel', cleanup, { passive: true });
      window.addEventListener('blur', cleanup, { passive: true });
    });
  }

  function attachCardResizeHandles(target) {
    const dirs = [
      { dir: 'e', cls: 'lumina-resize-e', title: '拖动调整宽度' },
      { dir: 'w', cls: 'lumina-resize-w', title: '拖动调整宽度' },
      { dir: 's', cls: 'lumina-resize-s', title: '拖动调整高度' },
      { dir: 'sw', cls: 'lumina-resize-sw', title: '拖动调整窗口大小' },
      { dir: 'se', cls: 'lumina-resize-se', title: '拖动调整大小（双击还原默认尺寸）' }
    ];

    dirs.forEach(({ dir, cls, title }) => {
      const handle = document.createElement('div');
      handle.className = cls;
      handle.title = title;
      handle.style.touchAction = 'none';
      if (dir === 'se') {
        handle.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          savedCardSize = { width: 376, height: null };
          applySavedCardSize();
          persistCardSize();
        });
      }
      handle.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        if (activeDragCleanup) activeDragCleanup();

        const startX = e.clientX;
        const startY = e.clientY;
        const rect = target.getBoundingClientRect();
        const startW = rect.width || savedCardSize.width || 376;
        const startH = rect.height || savedCardSize.height || 240;
        const origLeft = rect.left;
        const maxW = Math.min(760, window.innerWidth - 24);
        const maxH = Math.min(760, window.innerHeight - 24);

        let nextW = Math.round(startW);
        let nextH = dir.includes('s') ? Math.round(startH) : savedCardSize.height;
        let nextLeft = origLeft;
        let rafId = null;

        const flush = () => {
          rafId = null;
          target.style.width = `${nextW}px`;
          if (nextH !== null) {
            target.style.height = `${nextH}px`;
            target.classList.add('is-sized');
          }
          if (dir.includes('w')) {
            target.style.left = `${nextLeft}px`;
          }
        };

        const onMove = (ev) => {
          const dx = ev.clientX - startX;
          const dy = ev.clientY - startY;
          if (dir.includes('e')) {
            const maxEastW = Math.min(maxW, Math.round(window.innerWidth - origLeft - 12));
            nextW = Math.max(300, Math.min(maxEastW, Math.round(startW + dx)));
          }
          if (dir.includes('w')) {
            const rightEdge = origLeft + startW;
            const maxWestW = Math.min(maxW, Math.round(rightEdge - 12));
            const clampedW = Math.max(300, Math.min(maxWestW, Math.round(startW - dx)));
            nextLeft = Math.round(rightEdge - clampedW);
            nextW = clampedW;
          }
          if (dir.includes('s')) {
            nextH = Math.max(185, Math.min(maxH, Math.round(startH + dy)));
          }
          if (rafId === null) {
            rafId = window.requestAnimationFrame(flush);
          }
        };

        const cleanup = () => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', cleanup);
          window.removeEventListener('pointercancel', cleanup);
          window.removeEventListener('blur', cleanup);
          if (rafId !== null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
          }
          activeDragCleanup = null;
          savedCardSize = { width: nextW, height: nextH };
          persistCardSize();
        };

        activeDragCleanup = cleanup;
        window.addEventListener('pointermove', onMove, { passive: true });
        window.addEventListener('pointerup', cleanup, { passive: true });
        window.addEventListener('pointercancel', cleanup, { passive: true });
        window.addEventListener('blur', cleanup, { passive: true });
      });
      target.appendChild(handle);
    });
  }

  function base64ToUint8Array(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  function unlockAudioContextSync() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!audioCtx || audioCtx.state === 'closed') {
        audioCtx = new AudioCtx();
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return audioCtx;
    } catch {
      return null;
    }
  }

  function showTtsStatusHint(message, isError = false) {
    if (!ttsHintEl) return;
    ttsHintEl.textContent = message;
    ttsHintEl.style.color = isError ? '#dc2626' : '';
    if (isError) {
      setTimeout(() => {
        if (ttsHintEl && ttsHintEl.textContent === message) {
          ttsHintEl.style.color = '';
          updateTtsHint();
        }
      }, 4500);
    }
  }

  function stopAudio() {
    speechRequestSeq += 1;
    if (currentSourceNode) {
      currentSourceNode.onended = null;
      try {
        currentSourceNode.stop();
        currentSourceNode.disconnect();
      } catch {
        // ignore
      }
      currentSourceNode = null;
    }
    if (currentAudio) {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      try {
        currentAudio.pause();
      } catch {
        // ignore
      }
      currentAudio = null;
    }
    if (currentBlobUrl) {
      try {
        URL.revokeObjectURL(currentBlobUrl);
      } catch {
        // ignore
      }
      currentBlobUrl = null;
    }
    if (activeOffscreenPlaybackId) {
      activeOffscreenPlaybackId = null;
      safeSendMessage({ type: 'LUMINA_STOP_OFFSCREEN_AUDIO' });
    }
    activeUtterances = [];
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    if (sourceSpeakBtn) {
      sourceSpeakBtn.classList.remove('active');
      sourceSpeakBtn.replaceChildren(createSvg(ICONS.speaker, 15));
    }
    if (targetSpeakBtn) {
      targetSpeakBtn.classList.remove('active');
      targetSpeakBtn.replaceChildren(createSvg(ICONS.speaker, 15));
    }
    if (phoneticRowEl) {
      phoneticRowEl.querySelectorAll('.lumina-phonetic-btn.active').forEach((b) => b.classList.remove('active'));
    }
    activeAudioRole = null;
  }

  async function playViaWebAudio(audioContent, reqId) {
    const ctx = unlockAudioContextSync();
    if (!ctx) throw new Error('Web Audio API 不可用');
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    if (ctx.state !== 'running') {
      throw new Error('页面音频上下文被暂停');
    }
    const bytes = base64ToUint8Array(audioContent);
    const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
    if (reqId !== speechRequestSeq) return;
    const source = ctx.createBufferSource();
    source.buffer = decoded;
    source.connect(ctx.destination);
    currentSourceNode = source;
    source.onended = () => {
      if (currentSourceNode === source) {
        stopAudio();
      }
    };
    source.start(0);
  }

  async function playViaOffscreen(audioContent, mimeType, reqId) {
    const playbackId = `lumina-${Date.now()}-${reqId}`;
    return new Promise((resolve, reject) => {
      safeSendMessage(
        {
          type: 'LUMINA_PLAY_OFFSCREEN_AUDIO',
          payload: { audioContent, mimeType, playbackId }
        },
        (res) => {
          if (reqId !== speechRequestSeq) {
            safeSendMessage({ type: 'LUMINA_STOP_OFFSCREEN_AUDIO' });
            resolve();
            return;
          }
          if (!res?.ok) {
            reject(new Error(res?.error || 'Offscreen 播放失败'));
            return;
          }
          activeOffscreenPlaybackId = playbackId;
          resolve();
        }
      );
    });
  }

  async function playViaBlobAudio(audioContent, mimeType, reqId) {
    const safeMime = mimeType === 'audio/mp3' ? 'audio/mpeg' : (mimeType || 'audio/mpeg');
    const bytes = base64ToUint8Array(audioContent);
    const blob = new Blob([bytes], { type: safeMime });
    const blobUrl = URL.createObjectURL(blob);
    if (reqId !== speechRequestSeq) {
      URL.revokeObjectURL(blobUrl);
      return;
    }
    const audio = new Audio(blobUrl);
    currentAudio = audio;
    currentBlobUrl = blobUrl;
    audio.onended = () => stopAudio();
    await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (err) {
          stopAudio();
          reject(err);
        } else {
          resolve();
        }
      };
      audio.onerror = () => done(new Error('Blob audio decode/playback failed'));
      const p = audio.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          audio.onerror = () => stopAudio();
          done();
        }).catch((err) => done(err));
      } else {
        audio.onerror = () => stopAudio();
        done();
      }
    });
  }

  async function playSynthesizedAudio(audioContent, mimeType, reqId) {
    // Layer 1: Chrome MV3 Offscreen Document (runs in extension origin — 100% immune to host webpage CSP & autoplay policies)
    try {
      await playViaOffscreen(audioContent, mimeType, reqId);
      return;
    } catch {
      if (reqId !== speechRequestSeq) return;
    }

    // Layer 2: Gesture-unlocked Web Audio API (decodes ArrayBuffer in memory — also immune to CSP media-src)
    try {
      await playViaWebAudio(audioContent, reqId);
      return;
    } catch {
      if (reqId !== speechRequestSeq) return;
    }

    // Layer 3: Standard Blob Audio fallback
    await playViaBlobAudio(audioContent, mimeType, reqId);
  }

  function speakWithSystemTts(text, lang, meta, reqId) {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      stopAudio();
      showTtsStatusHint('当前浏览器不支持系统自带语音朗读', true);
      return;
    }
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    const voices = window.speechSynthesis.getVoices();
    const pickVoice = (targetLang) => {
      const lower = String(targetLang || 'en-US').toLowerCase();
      const qualityRe = /natural|enhanced|google|daniel|serena|martha|samantha|alex|ting-ting|tingting|mei-jia|xiaoxiao|yunxi/i;
      if (!lower.startsWith('zh')) {
        const exactCode = lower === 'en-gb' ? 'en-gb' : 'en-us';
        return (
          voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith(exactCode) && qualityRe.test(v.name)) ||
          voices.find((v) => v.lang.toLowerCase().replace('_', '-').startsWith(exactCode)) ||
          voices.find((v) => v.lang.toLowerCase().startsWith('en') && qualityRe.test(v.name)) ||
          voices.find((v) => v.lang.toLowerCase().startsWith('en'))
        );
      }
      return (
        voices.find((v) => v.lang.toLowerCase().startsWith('zh') && qualityRe.test(v.name)) ||
        voices.find((v) => v.lang.toLowerCase().startsWith('zh'))
      );
    };

    const defaultEnAccent = settings.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
    const fallbackLang =
      meta?.lang ||
      lang ||
      (/[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : defaultEnAccent);
    const queue =
      Array.isArray(meta?.segments) && meta.segments.length > 0
        ? meta.segments
        : [{ lang: fallbackLang, text: meta?.normalizedText || text }];
    const rate = Math.min(1.6, Math.max(0.65, Number(meta?.speakingRate || 1.0)));

    activeUtterances = [];
    queue.forEach((seg, idx) => {
      const utter = new SpeechSynthesisUtterance(seg.text);
      const targetLang = seg.lang && seg.lang.startsWith('zh')
        ? 'zh-CN'
        : seg.lang === 'en-GB'
          ? 'en-GB'
          : seg.lang === 'en-US'
            ? 'en-US'
            : (fallbackLang === 'en-GB' ? 'en-GB' : defaultEnAccent);
      utter.lang = targetLang;
      utter.rate = rate;
      const preferred = pickVoice(targetLang);
      if (preferred) utter.voice = preferred;
      utter.onend = () => {
        activeUtterances = activeUtterances.filter((u) => u !== utter);
        if (idx === queue.length - 1 && reqId === speechRequestSeq) stopAudio();
      };
      utter.onerror = () => {
        activeUtterances = activeUtterances.filter((u) => u !== utter);
        if (reqId === speechRequestSeq) stopAudio();
      };
      activeUtterances.push(utter);
      window.speechSynthesis.speak(utter);
    });
  }

  async function speakText(role) {
    const text = role === 'source' ? currentState.sourceText : currentState.translatedText;
    const rawLang = role === 'source' ? currentState.sourceLang : currentState.targetLang;
    const defaultEnAccent = settings.tts?.englishAccent === 'en-GB' ? 'en-GB' : 'en-US';
    const lang = rawLang && rawLang.startsWith('zh') ? 'zh-CN' : defaultEnAccent;
    if (!text) return;

    if (activeAudioRole === role) {
      stopAudio();
      return;
    }

    stopAudio();
    // Unlock Web Audio synchronously inside user click gesture so fallback Layer 2 is always armed
    unlockAudioContextSync();
    const reqId = speechRequestSeq;
    const btn = role === 'source' ? sourceSpeakBtn : targetSpeakBtn;
    activeAudioRole = role;
    btn.classList.add('active');
    btn.replaceChildren(createSvg(ICONS.stop, 13));

    safeSendMessage(
      { type: 'LUMINA_TTS', payload: { text, lang, englishAccent: defaultEnAccent } },
      async (response) => {
        if (reqId !== speechRequestSeq) return;
        if (!response?.ok) {
          if (response?.contextInvalidated) {
            stopAudio();
            showInlineError(response.error || 'Lumina 插件已更新，请刷新当前网页（F5）后继续使用。', true);
            return;
          }
          speakWithSystemTts(text, lang, null, reqId);
          showTtsStatusHint('云端语音暂不可用，已降级为系统语音', false);
          return;
        }
        if (response.data?.fallbackToSystemTts || !response.data?.audioContent) {
          speakWithSystemTts(text, lang, response.data, reqId);
          return;
        }
        try {
          await playSynthesizedAudio(response.data.audioContent, response.data.mimeType, reqId);
        } catch {
          speakWithSystemTts(text, lang, null, reqId);
        }
      }
    );
  }

  async function speakAccentWord(word, accent, btnEl) {
    if (!word) return;
    const roleKey = `accent-${accent}`;
    if (activeAudioRole === roleKey) {
      stopAudio();
      return;
    }
    stopAudio();
    unlockAudioContextSync();
    const reqId = speechRequestSeq;
    activeAudioRole = roleKey;
    if (btnEl) btnEl.classList.add('active');

    safeSendMessage(
      { type: 'LUMINA_TTS', payload: { text: word, lang: accent, englishAccent: accent } },
      async (response) => {
        if (reqId !== speechRequestSeq) return;
        if (!response?.ok) {
          speakWithSystemTts(word, accent, null, reqId);
          return;
        }
        if (response.data?.fallbackToSystemTts || !response.data?.audioContent) {
          speakWithSystemTts(word, accent, response.data, reqId);
          return;
        }
        try {
          await playSynthesizedAudio(response.data.audioContent, response.data.mimeType, reqId);
        } catch {
          speakWithSystemTts(word, accent, null, reqId);
        }
      }
    );
  }

  function showInlineError(message, showReloadAction = false) {
    if (!targetContainerEl) return;
    const wrap = document.createElement('div');
    const err = document.createElement('div');
    err.className = 'lumina-error';
    err.textContent = message;
    wrap.appendChild(err);
    if (showReloadAction) {
      const reloadBtn = document.createElement('button');
      reloadBtn.className = 'lumina-reload-btn';
      reloadBtn.textContent = '刷新当前页面';
      reloadBtn.addEventListener('click', () => window.location.reload());
      wrap.appendChild(reloadBtn);
    } else if (/尚未配置|API Key|应用 ID/.test(String(message || ''))) {
      const switchFreeBtn = document.createElement('button');
      switchFreeBtn.className = 'lumina-reload-btn';
      switchFreeBtn.textContent = '切换免 Key 必应翻译';
      switchFreeBtn.addEventListener('click', () => selectProviderFromUI('bing'));
      wrap.appendChild(switchFreeBtn);
    }
    targetContainerEl.replaceChildren(wrap);
  }

  function showLoadingSkeleton() {
    const wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexDirection = 'column';
    wrap.style.gap = '8px';
    const line1 = document.createElement('div');
    line1.className = 'lumina-skeleton';
    line1.style.width = '92%';
    const line2 = document.createElement('div');
    line2.className = 'lumina-skeleton';
    line2.style.width = '68%';
    wrap.append(line1, line2);
    targetContainerEl.replaceChildren(wrap);
  }

  function updateBackTrailButton() {
    if (!backTrailBtn) return;
    if (wordTrail.length > 0) {
      const prevWord = wordTrail[wordTrail.length - 1];
      backTrailBtn.replaceChildren(createSvg(ICONS.back, 12), document.createTextNode(prevWord));
      backTrailBtn.classList.add('visible');
    } else {
      backTrailBtn.textContent = '';
      backTrailBtn.classList.remove('visible');
    }
  }

  function stepBackWordTrail() {
    if (wordTrail.length === 0) return;
    const prevWord = wordTrail.pop();
    updateBackTrailButton();
    if (prevWord) {
      runTranslation(prevWord, undefined, undefined, { keepTrail: true });
    }
  }

  function jumpToCognateWord(nextWord) {
    const clean = extractLookupEnglishWord(nextWord);
    if (!clean) return;
    if (currentState.sourceText && currentState.sourceText.toLowerCase() !== clean.toLowerCase()) {
      wordTrail.push(currentState.sourceText);
      if (wordTrail.length > 8) wordTrail.shift();
    }
    updateBackTrailButton();
    runTranslation(clean, undefined, 'zh-CN', { keepTrail: true });
  }

  function renderPhoneticStrip() {
    if (!phoneticRowEl) return;
    const { word, phoneticUs, phoneticUk } = currentWordInsights;
    if (!word || (!phoneticUs && !phoneticUk)) {
      phoneticRowEl.textContent = '';
      phoneticRowEl.classList.remove('visible');
      return;
    }
    phoneticRowEl.textContent = '';
    // US FIRST, UK SECOND (explicit user requirement)
    const items = [];
    if (phoneticUs) items.push({ label: '美', accent: 'en-US', ipa: phoneticUs });
    if (phoneticUk) items.push({ label: '英', accent: 'en-GB', ipa: phoneticUk });
    items.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'lumina-phonetic-btn';
      btn.title = `点击朗读${item.label}式发音 (${item.accent})`;
      const tag = document.createElement('span');
      tag.className = 'lumina-phonetic-tag';
      tag.textContent = item.label;
      const ipa = document.createElement('span');
      ipa.className = 'lumina-phonetic-ipa';
      ipa.textContent = item.ipa;
      btn.append(createSvg(ICONS.speaker, 12), tag, ipa);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        speakAccentWord(word, item.accent, btn);
      });
      phoneticRowEl.appendChild(btn);
    });
    phoneticRowEl.classList.add('visible');
  }

  function renderWordEtymologySection(animateOpen = false) {
    if (!etymBoxEl) return;
    const word = currentWordInsights.word;
    if (!word) {
      etymBoxEl.textContent = '';
      etymBoxEl.classList.remove('visible');
      return;
    }
    etymBoxEl.textContent = '';
    etymBoxEl.classList.add('visible');

    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = `lumina-etym-toggle${etymologyExpanded ? ' expanded' : ''}`;
    toggle.setAttribute('aria-expanded', etymologyExpanded ? 'true' : 'false');

    const left = document.createElement('span');
    left.className = 'lumina-etym-toggle-left';
    const previewFormula =
      currentWordInsights.etymology?.parts?.length > 0
        ? currentWordInsights.etymology.parts.map((p) => p.text).join(' + ')
        : '';
    left.textContent = etymologyExpanded
      ? '词根词缀记忆法'
      : previewFormula
        ? `词根词缀 · ${previewFormula}`
        : '词根词缀记忆法 · 点击展开';

    const caret = document.createElement('span');
    caret.className = 'lumina-etym-caret';
    caret.textContent = '▾';
    toggle.append(left, caret);
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      const nextExpanded = !etymologyExpanded;
      persistEtymologyExpanded(nextExpanded);
      if (nextExpanded) {
        if (!currentWordInsights.etymology && !currentWordInsights.loadingEtymology) {
          fetchWordInsightsForCard(word, true);
        } else {
          renderWordEtymologySection(true);
        }
      } else {
        const existingCollapse = etymBoxEl.querySelector('.lumina-etym-collapse');
        toggle.classList.remove('expanded');
        toggle.setAttribute('aria-expanded', 'false');
        left.textContent = previewFormula ? `词根词缀 · ${previewFormula}` : '词根词缀记忆法 · 点击展开';
        if (existingCollapse) {
          existingCollapse.classList.remove('is-open');
        } else {
          renderWordEtymologySection(false);
        }
      }
    });
    etymBoxEl.appendChild(toggle);

    const collapse = document.createElement('div');
    collapse.className = `lumina-etym-collapse${etymologyExpanded && !animateOpen ? ' is-open' : ''}`;
    const collapseInner = document.createElement('div');
    collapseInner.className = 'lumina-etym-collapse-inner';

    if (etymologyExpanded) {
      const body = document.createElement('div');
      body.className = 'lumina-etym-body';

      if (currentWordInsights.loadingEtymology && !currentWordInsights.etymology) {
        const sk = document.createElement('div');
        sk.className = 'lumina-skeleton';
        sk.style.width = '76%';
        body.appendChild(sk);
      } else if (currentWordInsights.etymology) {
        const etym = currentWordInsights.etymology;
        if (Array.isArray(etym.parts) && etym.parts.length > 0) {
          const formula = document.createElement('div');
          formula.className = 'lumina-etym-formula';
          etym.parts.forEach((part, idx) => {
            if (idx > 0) {
              const plus = document.createElement('span');
              plus.className = 'lumina-etym-plus';
              plus.textContent = '+';
              formula.appendChild(plus);
            }
            const span = document.createElement('span');
            if (part.kind === 'root') span.className = 'lumina-etym-part-root';
            span.textContent = part.text;
            formula.appendChild(span);
            if (part.gloss) {
              const g = document.createElement('span');
              g.className = 'lumina-etym-gloss';
              g.textContent = `(${part.gloss})`;
              formula.appendChild(g);
            }
          });
          body.appendChild(formula);
        }
        if (etym.mnemonic) {
          const mn = document.createElement('div');
          mn.className = 'lumina-etym-mnemonic';
          mn.textContent = etym.mnemonic;
          body.appendChild(mn);
        }
        if (Array.isArray(etym.cognates) && etym.cognates.length > 0) {
          const cogRow = document.createElement('div');
          cogRow.className = 'lumina-cognate-row';
          const lbl = document.createElement('span');
          lbl.textContent = '同根';
          cogRow.appendChild(lbl);
          etym.cognates.forEach((cog) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'lumina-cognate-btn';
            btn.title = `点击跳转到同根词 ${cog.word}`;
            btn.appendChild(document.createTextNode(cog.word));
            if (cog.gloss) {
              const g = document.createElement('span');
              g.className = 'lumina-cognate-gloss';
              g.textContent = cog.gloss;
              btn.appendChild(g);
            }
            btn.addEventListener('click', (ev) => {
              ev.stopPropagation();
              jumpToCognateWord(cog.word);
            });
            cogRow.appendChild(btn);
          });
          body.appendChild(cogRow);
        }
      } else {
        const empty = document.createElement('div');
        empty.className = 'lumina-etym-mnemonic';
        empty.textContent = '暂未获取到词根拆解，请稍后重试。';
        body.appendChild(empty);
      }

      collapseInner.appendChild(body);
    }

    collapse.appendChild(collapseInner);
    etymBoxEl.appendChild(collapse);
    if (etymologyExpanded && animateOpen) {
      requestAnimationFrame(() => collapse.classList.add('is-open'));
    }
  }

  function fetchWordInsightsForCard(word, forceEtymology = false) {
    const clean = extractLookupEnglishWord(word);
    if (!clean) {
      currentWordInsights = { word: '', phoneticUs: '', phoneticUk: '', etymology: null, loadingEtymology: false };
      renderPhoneticStrip();
      renderWordEtymologySection();
      return;
    }
    const wantEtymology = forceEtymology || etymologyExpanded;
    // Skip redundant requests if we already have this word's insights (e.g. on provider switch)
    if (
      currentWordInsights.word.toLowerCase() === clean.toLowerCase() &&
      (!wantEtymology || currentWordInsights.etymology)
    ) {
      renderPhoneticStrip();
      renderWordEtymologySection();
      return;
    }

    const reqId = ++wordInsightsSeq;
    const isSameWord = currentWordInsights.word.toLowerCase() === clean.toLowerCase();
    currentWordInsights = {
      word: clean,
      phoneticUs: isSameWord ? currentWordInsights.phoneticUs : '',
      phoneticUk: isSameWord ? currentWordInsights.phoneticUk : '',
      etymology: isSameWord ? currentWordInsights.etymology : null,
      loadingEtymology: wantEtymology && !(isSameWord && currentWordInsights.etymology)
    };
    renderPhoneticStrip();
    renderWordEtymologySection();

    safeSendMessage(
      {
        type: 'LUMINA_WORD_INSIGHTS',
        payload: {
          word: clean,
          includeEtymology: wantEtymology,
          provider: currentState.provider || settings.provider
        }
      },
      (res) => {
        if (reqId !== wordInsightsSeq) return;
        currentWordInsights.loadingEtymology = false;
        if (res?.ok && res.data) {
          currentWordInsights.phoneticUs = res.data.phoneticUs || currentWordInsights.phoneticUs;
          currentWordInsights.phoneticUk = res.data.phoneticUk || currentWordInsights.phoneticUk;
          if (res.data.etymology) {
            currentWordInsights.etymology = res.data.etymology;
          }
        }
        renderPhoneticStrip();
        renderWordEtymologySection();
      }
    );
  }

  function runTranslation(text, providerOverride, targetLangOverride, options = {}) {
    const reqSeq = ++translateRequestSeq;
    if (!options.keepTrail && !providerOverride && !targetLangOverride) {
      wordTrail = [];
      updateBackTrailButton();
    }
    currentState.sourceText = text;
    currentState.translatedText = '';
    if (providerOverride) {
      settings.provider = providerOverride;
      settingsLoaded = true;
    }
    const resolvedProvider = providerOverride || (settingsLoaded ? settings.provider : undefined);
    currentState.provider = resolvedProvider || settings.provider || 'deepseek';
    const desiredTarget = targetLangOverride || (settingsLoaded ? settings.targetLang : undefined);
    sourceTextEl.textContent = text;
    updateProviderButtons(Boolean(providerOverride));
    updateTtsHint('');
    if (cardEl) cardEl.classList.add('is-loading');
    showLoadingSkeleton();
    stopAudio();

    const lookupWord = extractLookupEnglishWord(text);
    if (lookupWord) {
      fetchWordInsightsForCard(lookupWord, false);
    } else {
      wordInsightsSeq += 1;
      currentWordInsights = { word: '', phoneticUs: '', phoneticUk: '', etymology: null, loadingEtymology: false };
      renderPhoneticStrip();
      renderWordEtymologySection();
    }

    const payload = {
      text,
      style: settings.style
    };
    if (resolvedProvider) payload.provider = resolvedProvider;
    if (desiredTarget) payload.targetLang = desiredTarget;

    const dispatchBackgroundTranslate = (overridePayload, overrideFallbackNotice) => {
      safeSendMessage(
        {
          type: 'LUMINA_TRANSLATE',
          payload: overridePayload
        },
        (response) => {
          if (reqSeq !== translateRequestSeq) return;
          if (cardEl) cardEl.classList.remove('is-loading');
          if (!response?.ok) {
            showInlineError(response?.error || '翻译请求失败', Boolean(response?.contextInvalidated));
            return;
          }
          const d = response.data;
          currentState.translatedText = d.translatedText;
          currentState.sourceLang = d.sourceLang;
          currentState.targetLang = d.targetLang;
          if (d.provider && !d.fallbackFrom && !overrideFallbackNotice) {
            currentState.provider = d.provider;
            settings.provider = d.provider;
            settingsLoaded = true;
            updateProviderButtons(true);
          }
          updateTtsHint(overrideFallbackNotice || d.fallbackNotice || '');
          langMetaEl.textContent = `${d.sourceLang.startsWith('zh') ? '中文' : d.sourceLang.split('-')[0].toUpperCase()} ⇄ ${d.targetLang.startsWith('zh') ? '中文' : d.targetLang.split('-')[0].toUpperCase()}`;
          targetContainerEl.textContent = d.translatedText;
        }
      );
    };

    dispatchBackgroundTranslate(payload, '');
  }

  function clampPosition(x, y, width, height) {
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, x));
    const preferBelow = y + height + 16 < window.innerHeight;
    const top = preferBelow ? Math.max(12, y + 10) : Math.max(12, y - height - 14);
    return { left, top };
  }

  function showTrigger(rect) {
    ensureUI();
    const { left, top } = clampPosition(rect.right + 6, rect.bottom, 36, 36);
    triggerBtn.style.left = `${left}px`;
    triggerBtn.style.top = `${top}px`;
    triggerBtn.classList.add('visible');
  }

  function hideTrigger() {
    if (triggerBtn) triggerBtn.classList.remove('visible');
  }

  function openCardAtRect(rect, text, origin = null) {
    ensureUI();
    applySavedCardSize();
    const cardW = Math.min(savedCardSize.width || 376, window.innerWidth - 24);
    const cardH = savedCardSize.height || 240;
    const anchorRect = rect || { left: window.innerWidth / 2 - cardW / 2, bottom: 120, top: 100 };
    const { left, top } = clampPosition(anchorRect.left, anchorRect.bottom, cardW, cardH);
    cardEl.style.left = `${left}px`;
    cardEl.style.top = `${top}px`;

    // Morph smoothly out of the micro-trigger or selection midpoint
    const ox = origin?.x ?? (anchorRect.left + (anchorRect.width || 0) / 2);
    const oy = origin?.y ?? anchorRect.bottom;
    const relX = Math.max(18, Math.min(cardW - 18, Math.round(ox - left)));
    const relY = Math.max(12, Math.min(cardH - 12, Math.round(oy - top)));
    cardEl.style.transformOrigin = `${relX}px ${relY}px`;

    if (cardOpenRaf !== null) {
      cancelAnimationFrame(cardOpenRaf);
      cardOpenRaf = null;
    }
    const wasVisible = cardEl.classList.contains('visible');
    if (!wasVisible) {
      cardEl.classList.add('is-open');
      cardEl.classList.remove('visible');
      cardOpenRaf = requestAnimationFrame(() => {
        cardOpenRaf = null;
        if (cardEl) {
          cardEl.classList.add('visible');
          syncProviderPill(false);
        }
      });
    } else {
      cardEl.classList.add('is-open', 'visible');
      requestAnimationFrame(() => syncProviderPill(false));
    }

    wordTrail = [];
    updateBackTrailButton();
    runTranslation(text);
  }

  function hideCard(force = false) {
    closeMoreMenu();
    if (isPinned && !force) return;
    if (cardOpenRaf !== null) {
      cancelAnimationFrame(cardOpenRaf);
      cardOpenRaf = null;
    }
    if (cardEl) {
      cardEl.classList.remove('visible', 'is-open', 'is-loading');
    }
    wordTrail = [];
    updateBackTrailButton();
    stopAudio();
  }

  const handleMouseUp = (e) => {
    if (hostEl && hostEl.contains(e.target)) return;
    const altKey = e.altKey;
    if (mouseUpTimer !== null) {
      clearTimeout(mouseUpTimer);
      mouseUpTimer = null;
    }
    mouseUpTimer = setTimeout(() => {
      mouseUpTimer = null;
      const sel = window.getSelection();
      const text = sel ? sel.toString().trim() : '';
      if (!text || text.length < 1) {
        hideTrigger();
        return;
      }
      if (settings.triggerMode === 'alt' && !altKey) {
        hideTrigger();
        return;
      }
      const range = sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
      if (!range) return;
      const rect = range.getBoundingClientRect();
      if (!rect || (rect.width === 0 && rect.height === 0)) return;

      lastSelectionText = text;
      lastRect = rect;
      if (settings.triggerMode === 'instant') {
        hideTrigger();
        openCardAtRect(rect, text);
      } else {
        showTrigger(rect);
      }
    }, 15);
  };

  const handleMouseDown = (e) => {
    if (hostEl && hostEl.contains(e.target)) return;
    closeMoreMenu();
    hideTrigger();
    hideCard(false);
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape') {
      if (moreMenuOpen) {
        closeMoreMenu();
        return;
      }
      hideTrigger();
      hideCard(true);
      return;
    }
    if (
      cardEl &&
      cardEl.classList.contains('visible') &&
      wordTrail.length > 0 &&
      e.altKey &&
      e.key === 'ArrowLeft'
    ) {
      e.preventDefault();
      stepBackWordTrail();
      return;
    }
    if (
      cardEl &&
      cardEl.classList.contains('visible') &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      e.key >= '1' &&
      e.key <= '6'
    ) {
      const target = e.target;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const nextProvider = ALL_QUICK_ORDER[Number(e.key) - 1];
      if (nextProvider) {
        e.preventDefault();
        selectProviderFromUI(nextProvider);
      }
    }
  };

  const handleRuntimeMessage = (message) => {
    if (message?.type === 'LUMINA_TRIGGER_SELECTION' && message.text) {
      openCardAtRect(lastRect, message.text.trim());
    }
    if (message?.type === 'LUMINA_COMMAND_TRANSLATE') {
      const text = window.getSelection()?.toString().trim();
      if (text) openCardAtRect(lastRect, text);
    }
    if (message?.type === 'LUMINA_OFFSCREEN_AUDIO_ENDED') {
      if (activeOffscreenPlaybackId && message.playbackId === activeOffscreenPlaybackId) {
        activeOffscreenPlaybackId = null;
        stopAudio();
      }
    }
  };

  document.addEventListener('mouseup', handleMouseUp);
  document.addEventListener('mousedown', handleMouseDown);
  document.addEventListener('keydown', handleKeyDown);
  try {
    chrome.runtime.onMessage.addListener(handleRuntimeMessage);
  } catch {
    // ignore
  }

  let docBannerHost = null;

  function maybeMountDocumentReaderBadge() {
    const contentType = String(document.contentType || '').toLowerCase();
    const pathname = String(window.location.pathname || '').toLowerCase();
    const isPdf = contentType === 'application/pdf' || pathname.endsWith('.pdf');
    const isTxt = contentType === 'text/plain' || pathname.endsWith('.txt') || pathname.endsWith('.md');
    if (!isPdf && !isTxt) return;

    docBannerHost = document.createElement('div');
    docBannerHost.id = 'lumina-doc-reader-badge';
    docBannerHost.style.cssText = 'position:fixed;right:20px;bottom:22px;z-index:2147483646;';
    const shadow = docBannerHost.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      .wrap {
        display: inline-flex; align-items: center; gap: 6px; padding: 6px 8px 6px 13px;
        border-radius: 16px;
        background: linear-gradient(155deg, rgba(255,255,255,0.88), rgba(242,248,255,0.78));
        backdrop-filter: blur(32px) saturate(215%);
        -webkit-backdrop-filter: blur(32px) saturate(215%);
        border: 1px solid rgba(255,255,255,0.92);
        box-shadow: inset 0 1px 0 rgba(255,255,255,0.95), 0 14px 34px -10px rgba(15,23,42,0.28);
        font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
        color: #0f172a; font-size: 12.5px; font-weight: 600;
      }
      @media (prefers-color-scheme: dark) {
        .wrap {
          background: linear-gradient(155deg, rgba(30,37,52,0.88), rgba(18,23,34,0.82));
          border-color: rgba(255,255,255,0.18); color: #f8fafc;
          box-shadow: inset 0 1px 0 rgba(255,255,255,0.22), 0 16px 36px -10px rgba(0,0,0,0.7);
        }
      }
      button {
        border: none; background: transparent; color: inherit; font: inherit;
        cursor: pointer; display: inline-flex; align-items: center; gap: 6px; padding: 2px 4px;
      }
      .launch:hover { color: #0071e3; }
      @media (prefers-color-scheme: dark) { .launch:hover { color: #4ea5ff; } }
      .close {
        width: 22px; height: 22px; border-radius: 8px; justify-content: center;
        opacity: 0.55; font-size: 13px;
      }
      .close:hover { opacity: 1; background: rgba(128,128,128,0.16); }
    `;
    const wrap = document.createElement('div');
    wrap.className = 'wrap';

    const launchBtn = document.createElement('button');
    launchBtn.className = 'launch';
    launchBtn.type = 'button';
    launchBtn.textContent = '用 Lumina 双语对照阅读';
    launchBtn.addEventListener('click', () => {
      safeSendMessage({
        type: 'LUMINA_OPEN_READER',
        payload: { sourceUrl: window.location.href }
      });
    });

    const closeBtn = document.createElement('button');
    closeBtn.className = 'close';
    closeBtn.type = 'button';
    closeBtn.textContent = '×';
    closeBtn.title = '隐藏提示';
    closeBtn.addEventListener('click', () => {
      docBannerHost?.remove();
      docBannerHost = null;
    });

    wrap.appendChild(launchBtn);
    wrap.appendChild(closeBtn);
    shadow.appendChild(style);
    shadow.appendChild(wrap);
    (document.body || document.documentElement).appendChild(docBannerHost);
  }

  window.__LUMINA_CLEANUP__ = () => {
    if (mouseUpTimer !== null) {
      clearTimeout(mouseUpTimer);
      mouseUpTimer = null;
    }
    if (pillStretchTimer !== null) {
      clearTimeout(pillStretchTimer);
      pillStretchTimer = null;
    }
    if (cardOpenRaf !== null) {
      cancelAnimationFrame(cardOpenRaf);
      cardOpenRaf = null;
    }
    if (activeDragCleanup) {
      activeDragCleanup();
    }
    translateRequestSeq += 1;
    wordInsightsSeq += 1;
    stopAudio();
    if (audioCtx && audioCtx.state !== 'closed') {
      audioCtx.close().catch(() => {});
      audioCtx = null;
    }
    document.removeEventListener('mouseup', handleMouseUp);
    document.removeEventListener('mousedown', handleMouseDown);
    document.removeEventListener('keydown', handleKeyDown);
    try {
      chrome.storage.onChanged.removeListener(handleStorageChange);
      chrome.runtime.onMessage.removeListener(handleRuntimeMessage);
    } catch {
      // ignore
    }
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
    }
    if (docBannerHost) {
      docBannerHost.remove();
      docBannerHost = null;
    }
  };

  loadSettings();
  maybeMountDocumentReaderBadge();
})();
