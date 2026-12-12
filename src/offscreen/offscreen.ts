let currentAudio: HTMLAudioElement | null = null;
let currentBlobUrl: string | null = null;
let activePlaybackId: string | null = null;
let activeTabId: number | null = null;

function base64ToUint8Array(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function cleanupAudio(notifyEnded = false): void {
  const prevId = activePlaybackId;
  const prevTab = activeTabId;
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
  activePlaybackId = null;
  activeTabId = null;

  if (notifyEnded && prevId) {
    chrome.runtime
      .sendMessage({
        type: 'LUMINA_OFFSCREEN_ENDED',
        playbackId: prevId,
        tabId: prevTab,
      })
      .catch(() => {});
  }
}

interface OffscreenMessage {
  target?: string;
  type?: string;
  payload?: {
    audioContent?: string;
    mimeType?: string;
    playbackId?: string;
    tabId?: number;
  };
}

chrome.runtime.onMessage.addListener((message: OffscreenMessage, _sender, sendResponse) => {
  if (message?.target !== 'offscreen') return false;

  if (message.type === 'LUMINA_OFFSCREEN_STOP') {
    cleanupAudio(false);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'LUMINA_OFFSCREEN_PLAY') {
    cleanupAudio(false);
    try {
      const { audioContent, mimeType, playbackId, tabId } = message.payload || {};
      if (!audioContent) {
        sendResponse({ ok: false, error: '音频数据为空' });
        return false;
      }
      const safeMime = mimeType === 'audio/mp3' ? 'audio/mpeg' : mimeType || 'audio/mpeg';
      const bytes = base64ToUint8Array(audioContent);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: safeMime });
      const blobUrl = URL.createObjectURL(blob);

      const audio = new Audio(blobUrl);
      currentAudio = audio;
      currentBlobUrl = blobUrl;
      activePlaybackId = playbackId || null;
      activeTabId = typeof tabId === 'number' ? tabId : null;

      audio.onended = () => cleanupAudio(true);
      audio.onerror = () => cleanupAudio(true);

      audio
        .play()
        .then(() => sendResponse({ ok: true }))
        .catch((err) => {
          cleanupAudio(false);
          sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Offscreen 音频播放失败' });
        });
      return true;
    } catch (err) {
      cleanupAudio(false);
      sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Offscreen 音频解码失败' });
      return false;
    }
  }

  return false;
});
