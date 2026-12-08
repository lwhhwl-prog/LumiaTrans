let currentAudio = null;
let currentBlobUrl = null;
let activePlaybackId = null;
let activeTabId = null;

function base64ToUint8Array(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function cleanupAudio(notifyEnded = false) {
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
        tabId: prevTab
      })
      .catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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
      const safeMime = mimeType === 'audio/mp3' ? 'audio/mpeg' : (mimeType || 'audio/mpeg');
      const bytes = base64ToUint8Array(audioContent);
      const blob = new Blob([bytes], { type: safeMime });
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
          sendResponse({ ok: false, error: err?.message || 'Offscreen 音频播放失败' });
        });
      return true;
    } catch (err) {
      cleanupAudio(false);
      sendResponse({ ok: false, error: err?.message || 'Offscreen 音频解码失败' });
      return false;
    }
  }

  return false;
});
