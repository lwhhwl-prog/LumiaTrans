(() => {
  let entries = [];
  let vocabSettings = { highlightEnabled: true, disabledHosts: [] };
  let activeFilter = 'all';
  let searchQuery = '';
  let visibleLimit = 60;

  // Audio playback state
  let audioPlayer = null;
  let audioBlobUrl = null;
  let audioSeq = 0;
  let loopRunning = false;
  let loopSeq = 0;
  let loopWaitCancel = null;
  let playingEntryId = null;

  // Review state
  let reviewQueue = [];
  let reviewIndex = 0;
  let reviewRevealed = false;
  let clozeMode = false;

  const statsLine = document.getElementById('statsLine');
  const vocabList = document.getElementById('vocabList');
  const filterTabs = document.getElementById('filterTabs');
  const searchInput = document.getElementById('searchInput');
  const highlightToggle = document.getElementById('highlightToggle');
  const clearDisabledSitesBtn = document.getElementById('clearDisabledSitesBtn');
  const statusToast = document.getElementById('statusToast');
  const startReviewBtn = document.getElementById('startReviewBtn');
  const loopAudioBtn = document.getElementById('loopAudioBtn');
  const exportAnkiBtn = document.getElementById('exportAnkiBtn');
  const exportJsonBtn = document.getElementById('exportJsonBtn');
  const importJsonBtn = document.getElementById('importJsonBtn');
  const importFileInput = document.getElementById('importFileInput');
  const openReaderBtn = document.getElementById('openReaderBtn');
  const openOptionsBtn = document.getElementById('openOptionsBtn');

  const reviewModal = document.getElementById('reviewModal');
  const flashProgress = document.getElementById('flashProgress');
  const flashProgressFill = document.getElementById('flashProgressFill');
  const flashWord = document.getElementById('flashWord');
  const flashPhonetics = document.getElementById('flashPhonetics');
  const flashContext = document.getElementById('flashContext');
  const flashAnswer = document.getElementById('flashAnswer');
  const flashTrans = document.getElementById('flashTrans');
  const flashEtym = document.getElementById('flashEtym');
  const flashRevealWrap = document.getElementById('flashRevealWrap');
  const flashGradeWrap = document.getElementById('flashGradeWrap');
  const flashRevealBtn = document.getElementById('flashRevealBtn');
  const flashReplayBtn = document.getElementById('flashReplayBtn');
  const clozeToggle = document.getElementById('clozeToggle');
  const closeReviewBtn = document.getElementById('closeReviewBtn');

  let toastTimer = null;
  function showToast(msg) {
    if (!statusToast) return;
    statusToast.textContent = msg;
    if (toastTimer) clearTimeout(toastTimer);
    if (msg) {
      toastTimer = setTimeout(() => {
        statusToast.textContent = '';
      }, 3200);
    }
  }

  function isDue(entry) {
    return entry.status !== 'mastered' && Number(entry.nextReviewAt || 0) <= Date.now();
  }

  function isSafeHttpUrl(url) {
    try {
      const parsed = new URL(String(url || ''));
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function escapeRegExp(str) {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function getFilteredEntries() {
    const q = searchQuery.trim().toLowerCase();
    return entries.filter((item) => {
      if (activeFilter === 'due' && !isDue(item)) return false;
      if (activeFilter === 'new' && item.status !== 'new') return false;
      if (activeFilter === 'frequent' && (item.lookupCount || 1) < 2) return false;
      if (activeFilter === 'mastered' && item.status !== 'mastered') return false;
      if (!q) return true;
      return (
        item.word.toLowerCase().includes(q) ||
        (item.translation || '').toLowerCase().includes(q) ||
        (item.contextSentence || '').toLowerCase().includes(q) ||
        (item.etymologySummary || '').toLowerCase().includes(q)
      );
    });
  }

  function updateStatsAndTabs() {
    const total = entries.length;
    const due = entries.filter(isDue).length;
    const mastered = entries.filter((e) => e.status === 'mastered').length;
    const newCount = entries.filter((e) => e.status === 'new').length;
    const freqCount = entries.filter((e) => (e.lookupCount || 1) >= 2).length;

    statsLine.textContent = `已收录 ${total} 词 · 待复习 ${due} · 已掌握 ${mastered}`;
    startReviewBtn.textContent = due > 0 ? `开始闪卡复习 (${due})` : '开始闪卡复习';
    startReviewBtn.disabled = total === 0;
    loopAudioBtn.disabled = total === 0;

    const counts = { all: total, due, new: newCount, frequent: freqCount, mastered };
    const labels = { all: '全部', due: '待复习', new: '新收藏', frequent: '高频忘词', mastered: '已掌握' };
    filterTabs.querySelectorAll('.tab-btn').forEach((btn) => {
      const key = btn.dataset.filter;
      btn.classList.toggle('active', key === activeFilter);
      btn.textContent = `${labels[key]} ${counts[key]}`;
    });

    highlightToggle.checked = vocabSettings.highlightEnabled !== false;
    const disabledCount = (vocabSettings.disabledHosts || []).length;
    if (disabledCount > 0) {
      clearDisabledSitesBtn.style.display = 'inline';
      clearDisabledSitesBtn.textContent = `已屏蔽 ${disabledCount} 个网站 · 恢复全部`;
    } else {
      clearDisabledSitesBtn.style.display = 'none';
    }
  }

  function createSpeakerSvg(size = 13) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const poly = document.createElementNS(ns, 'polygon');
    poly.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
    const p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07');
    svg.append(poly, p1);
    return svg;
  }

  function appendHighlightedSentence(container, sentence, word, masked = false) {
    container.textContent = '';
    if (!sentence) return;
    if (!word) {
      container.textContent = sentence;
      return;
    }
    try {
      const re = new RegExp(`(${escapeRegExp(word)})`, 'gi');
      const parts = sentence.split(re);
      parts.forEach((part) => {
        if (part.toLowerCase() === word.toLowerCase()) {
          const mark = document.createElement('mark');
          mark.textContent = masked ? '______' : part;
          container.appendChild(mark);
        } else if (part) {
          container.appendChild(document.createTextNode(part));
        }
      });
    } catch {
      container.textContent = sentence;
    }
  }

  function renderList() {
    updateStatsAndTabs();
    const list = getFilteredEntries();
    vocabList.textContent = '';

    if (list.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      const title = document.createElement('div');
      title.className = 'empty-title';
      title.textContent = entries.length === 0 ? '单词本还没有词条' : '当前筛选下暂无词条';
      const desc = document.createElement('div');
      desc.className = 'empty-desc';
      desc.textContent =
        entries.length === 0
          ? '在任意网页划词翻译时，点击弹窗顶部的冰蓝棱晶图标（或按快捷键 S），即可将生词连同所在语境例句一键收录到这里。'
          : '试试切换其他筛选标签，或清空搜索关键词。';
      empty.append(title, desc);
      vocabList.appendChild(empty);
      return;
    }

    const frag = document.createDocumentFragment();
    const visibleList = list.slice(0, visibleLimit);
    visibleList.forEach((entry) => {
      const row = document.createElement('div');
      row.className = `entry-row${playingEntryId === entry.id ? ' is-playing' : ''}`;
      row.dataset.id = entry.id;

      const main = document.createElement('div');
      main.className = 'entry-main';

      const head = document.createElement('div');
      head.className = 'entry-head';

      const wordBtn = document.createElement('button');
      wordBtn.type = 'button';
      wordBtn.className = 'entry-word-btn';
      wordBtn.title = '点击微软神经语音朗读';
      wordBtn.append(document.createTextNode(entry.word), createSpeakerSvg(14));
      wordBtn.addEventListener('click', () => {
        stopLoopAudio();
        void speakText(entry.word, 'en-US', entry.id);
      });
      head.appendChild(wordBtn);

      if (entry.phoneticUs) {
        const usBtn = document.createElement('button');
        usBtn.type = 'button';
        usBtn.className = 'phonetic-btn';
        usBtn.textContent = `美 ${entry.phoneticUs}`;
        usBtn.title = '朗读美音';
        usBtn.addEventListener('click', () => {
          stopLoopAudio();
          void speakText(entry.word, 'en-US', entry.id);
        });
        head.appendChild(usBtn);
      }
      if (entry.phoneticUk) {
        const ukBtn = document.createElement('button');
        ukBtn.type = 'button';
        ukBtn.className = 'phonetic-btn';
        ukBtn.textContent = `英 ${entry.phoneticUk}`;
        ukBtn.title = '朗读英音';
        ukBtn.addEventListener('click', () => {
          stopLoopAudio();
          void speakText(entry.word, 'en-GB', entry.id);
        });
        head.appendChild(ukBtn);
      }

      const meta = document.createElement('span');
      meta.className = 'entry-meta';
      const statusSpan = document.createElement('span');
      if (entry.status === 'mastered') {
        statusSpan.className = 'mastered';
        statusSpan.textContent = '已掌握';
      } else if (isDue(entry)) {
        statusSpan.className = 'due';
        statusSpan.textContent = '待复习';
      } else {
        statusSpan.textContent = entry.intervalDays > 0 ? `${entry.intervalDays} 天后复习` : '新收藏';
      }
      meta.appendChild(statusSpan);
      if ((entry.lookupCount || 1) > 1) {
        meta.appendChild(document.createTextNode(` · 已查 ${entry.lookupCount} 次`));
      }
      head.appendChild(meta);
      main.appendChild(head);

      if (entry.translation) {
        const trans = document.createElement('div');
        trans.className = 'entry-trans';
        trans.textContent = entry.translation;
        main.appendChild(trans);
      }

      if (entry.etymologySummary) {
        const etym = document.createElement('div');
        etym.className = 'entry-etym';
        etym.textContent = `词根拆解 · ${entry.etymologySummary}`;
        main.appendChild(etym);
      }

      if (entry.contextSentence) {
        const ctxRow = document.createElement('div');
        ctxRow.className = 'entry-context';
        const ctxSpeak = document.createElement('button');
        ctxSpeak.type = 'button';
        ctxSpeak.className = 'mini-icon-btn';
        ctxSpeak.title = '朗读原句';
        ctxSpeak.appendChild(createSpeakerSvg(13));
        ctxSpeak.addEventListener('click', () => {
          stopLoopAudio();
          void speakText(entry.contextSentence, 'en-US', entry.id);
        });
        const ctxText = document.createElement('span');
        appendHighlightedSentence(ctxText, entry.contextSentence, entry.word, false);
        ctxRow.append(ctxSpeak, ctxText);
        main.appendChild(ctxRow);
      }

      if (entry.sourceTitle || isSafeHttpUrl(entry.sourceUrl)) {
        const src = document.createElement('div');
        src.className = 'entry-source';
        src.appendChild(document.createTextNode('摘自 '));
        if (isSafeHttpUrl(entry.sourceUrl)) {
          const link = document.createElement('a');
          link.href = entry.sourceUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = entry.sourceTitle || entry.sourceUrl;
          src.appendChild(link);
        } else {
          src.appendChild(document.createTextNode(entry.sourceTitle));
        }
        main.appendChild(src);
      }

      const actions = document.createElement('div');
      actions.className = 'entry-actions';

      const masterBtn = document.createElement('button');
      masterBtn.type = 'button';
      masterBtn.className = entry.status === 'mastered' ? 'btn' : 'btn btn-sky';
      masterBtn.textContent = entry.status === 'mastered' ? '重新学习' : '✓ 已掌握';
      masterBtn.addEventListener('click', () => {
        const nextStatus = entry.status === 'mastered' ? 'learning' : 'mastered';
        chrome.runtime.sendMessage(
          { type: 'LUMINA_VOCAB_UPDATE', payload: { id: entry.id, status: nextStatus } },
          (res) => {
            if (res?.ok && Array.isArray(res.data?.entries)) {
              entries = res.data.entries;
              renderList();
            }
          }
        );
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-danger';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage(
          { type: 'LUMINA_VOCAB_UPDATE', payload: { id: entry.id, action: 'delete' } },
          (res) => {
            if (res?.ok && Array.isArray(res.data?.entries)) {
              entries = res.data.entries;
              renderList();
            }
          }
        );
      });

      actions.append(masterBtn, delBtn);
      row.append(main, actions);
      frag.appendChild(row);
    });

    const remaining = list.length - visibleList.length;
    if (remaining > 0) {
      const moreWrap = document.createElement('div');
      moreWrap.style.cssText = 'padding:14px 20px;text-align:center;';
      const moreBtn = document.createElement('button');
      moreBtn.type = 'button';
      moreBtn.className = 'btn';
      moreBtn.textContent = `展开更多词条（剩余 ${remaining} 条）`;
      moreBtn.addEventListener('click', () => {
        visibleLimit += 60;
        renderList();
      });
      moreWrap.appendChild(moreBtn);
      frag.appendChild(moreWrap);
    }

    vocabList.appendChild(frag);
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Audio Playback (Microsoft Neural TTS via background LUMINA_TTS + fallback)
  // ───────────────────────────────────────────────────────────────────────────
  function stopAudio() {
    audioSeq += 1;
    playingEntryId = null;
    if (audioPlayer) {
      audioPlayer.onended = null;
      audioPlayer.onerror = null;
      try {
        audioPlayer.pause();
      } catch {
        // ignore
      }
      audioPlayer = null;
    }
    if (audioBlobUrl) {
      try {
        URL.revokeObjectURL(audioBlobUrl);
      } catch {
        // ignore
      }
      audioBlobUrl = null;
    }
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    highlightPlayingRow();
  }

  function highlightPlayingRow() {
    vocabList.querySelectorAll('.entry-row.is-playing').forEach((el) => el.classList.remove('is-playing'));
    if (playingEntryId) {
      const el = vocabList.querySelector(`.entry-row[data-id="${CSS.escape(playingEntryId)}"]`);
      if (el) el.classList.add('is-playing');
    }
  }

  function speakSystemFallback(text, lang, seq) {
    return new Promise((resolve) => {
      if (!('speechSynthesis' in window) || seq !== audioSeq) {
        resolve();
        return;
      }
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        utter.lang = lang || (/[\u4e00-\u9fff]/.test(text) ? 'zh-CN' : 'en-US');
        utter.onend = () => resolve();
        utter.onerror = () => resolve();
        window.speechSynthesis.speak(utter);
      } catch {
        resolve();
      }
    });
  }

  function speakText(text, lang = 'en-US', entryId = null) {
    if (!text) return Promise.resolve();
    stopAudio();
    const seq = audioSeq;
    playingEntryId = entryId;
    highlightPlayingRow();

    return new Promise((resolve) => {
      const finish = () => {
        if (seq === audioSeq) {
          playingEntryId = null;
          highlightPlayingRow();
        }
        resolve();
      };

      chrome.runtime.sendMessage(
        { type: 'LUMINA_TTS', payload: { text, lang, englishAccent: lang === 'en-GB' ? 'en-GB' : 'en-US' } },
        (res) => {
          if (seq !== audioSeq) return resolve();
          if (chrome.runtime.lastError || !res?.ok || res.data?.fallbackToSystemTts || !res.data?.audioContent) {
            speakSystemFallback(text, lang, seq).then(finish);
            return;
          }
          try {
            const safeMime = res.data.mimeType === 'audio/mp3' ? 'audio/mpeg' : res.data.mimeType || 'audio/mpeg';
            const bin = atob(res.data.audioContent);
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            const blob = new Blob([bytes], { type: safeMime });
            audioBlobUrl = URL.createObjectURL(blob);
            audioPlayer = new Audio(audioBlobUrl);
            audioPlayer.onended = finish;
            audioPlayer.onerror = () => speakSystemFallback(text, lang, seq).then(finish);
            audioPlayer.play().catch(() => speakSystemFallback(text, lang, seq).then(finish));
          } catch {
            speakSystemFallback(text, lang, seq).then(finish);
          }
        }
      );
    });
  }

  function stopLoopAudio() {
    loopSeq += 1;
    if (loopWaitCancel) {
      loopWaitCancel();
      loopWaitCancel = null;
    }
    if (!loopRunning) return;
    loopRunning = false;
    loopAudioBtn.textContent = '磨耳朵连播';
    stopAudio();
  }

  function waitAbortable(ms) {
    return new Promise((resolve) => {
      const id = setTimeout(() => {
        loopWaitCancel = null;
        resolve();
      }, ms);
      loopWaitCancel = () => {
        clearTimeout(id);
        loopWaitCancel = null;
        resolve();
      };
    });
  }

  async function startLoopAudio() {
    if (loopRunning) {
      stopLoopAudio();
      return;
    }
    const queue = getFilteredEntries();
    if (queue.length === 0) return;
    const mySeq = ++loopSeq;
    loopRunning = true;
    loopAudioBtn.textContent = '停止连播';
    showToast(`正在连播 ${queue.length} 个词条（单词 + 语境例句）`);
    for (const item of queue) {
      if (!loopRunning || loopSeq !== mySeq) break;
      await speakText(item.word, 'en-US', item.id);
      if (!loopRunning || loopSeq !== mySeq) break;
      await waitAbortable(420);
      if (!loopRunning || loopSeq !== mySeq) break;
      if (item.contextSentence) {
        await speakText(item.contextSentence, 'en-US', item.id);
        if (!loopRunning || loopSeq !== mySeq) break;
        await waitAbortable(520);
      } else {
        await waitAbortable(380);
      }
    }
    if (loopRunning && loopSeq === mySeq) {
      stopLoopAudio();
      showToast('磨耳朵连播已完成');
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // 3-Key SRS Flashcard Review Modal
  // ───────────────────────────────────────────────────────────────────────────
  function renderFlashcard() {
    const card = reviewQueue[reviewIndex];
    if (!card) {
      closeReviewModal();
      showToast('本轮复习已完成！');
      return;
    }
    flashProgress.textContent = `${reviewIndex + 1} / ${reviewQueue.length}`;
    if (flashProgressFill) {
      const pct = Math.round(((reviewIndex + 1) / Math.max(1, reviewQueue.length)) * 100);
      flashProgressFill.style.width = `${pct}%`;
    }
    flashWord.textContent = clozeMode && !reviewRevealed && card.contextSentence ? '••••••' : card.word;
    const ph = [card.phoneticUs ? `美 ${card.phoneticUs}` : '', card.phoneticUk ? `英 ${card.phoneticUk}` : '']
      .filter(Boolean)
      .join('  ·  ');
    flashPhonetics.textContent = ph;
    flashPhonetics.style.display = ph ? 'block' : 'none';
    if (card.contextSentence) {
      appendHighlightedSentence(flashContext, card.contextSentence, card.word, clozeMode && !reviewRevealed);
      flashContext.style.display = 'block';
    } else {
      flashContext.textContent = '';
      flashContext.style.display = 'none';
    }
    flashTrans.textContent = card.translation || '暂无释义';
    flashEtym.textContent = card.etymologySummary ? `词根 · ${card.etymologySummary}` : '';
    flashEtym.style.display = card.etymologySummary ? 'block' : 'none';

    flashAnswer.style.display = reviewRevealed ? 'block' : 'none';
    flashRevealWrap.style.display = reviewRevealed ? 'none' : 'flex';
    flashGradeWrap.style.display = reviewRevealed ? 'grid' : 'none';
  }

  function openReviewModal() {
    stopLoopAudio();
    const dueList = entries.filter(isDue);
    const pool = dueList.length > 0 ? dueList : entries.filter((e) => e.status !== 'mastered');
    reviewQueue = (pool.length > 0 ? pool : entries).slice(0, 30);
    if (reviewQueue.length === 0) return;
    reviewIndex = 0;
    reviewRevealed = false;
    reviewModal.classList.add('open');
    renderFlashcard();
    void speakText(reviewQueue[0].word, 'en-US');
  }

  function closeReviewModal() {
    reviewModal.classList.remove('open');
    stopAudio();
  }

  function revealFlashcard() {
    if (reviewRevealed) return;
    reviewRevealed = true;
    renderFlashcard();
  }

  function gradeFlashcard(grade) {
    const card = reviewQueue[reviewIndex];
    if (!card) return;
    chrome.runtime.sendMessage({ type: 'LUMINA_VOCAB_UPDATE', payload: { id: card.id, grade } }, (res) => {
      if (res?.ok && Array.isArray(res.data?.entries)) {
        entries = res.data.entries;
        renderList();
      }
    });
    reviewIndex += 1;
    reviewRevealed = false;
    renderFlashcard();
    const nextCard = reviewQueue[reviewIndex];
    if (nextCard) {
      void speakText(nextCard.word, 'en-US');
    }
  }

  // ───────────────────────────────────────────────────────────────────────────
  // Export (Anki CSV & JSON) / Import (JSON)
  // ───────────────────────────────────────────────────────────────────────────
  function csvCell(v) {
    const raw = String(v ?? '').replace(/\r?\n/g, ' ');
    const safe = /^[=+\-@\t]/.test(raw) ? `'${raw}` : raw;
    return `"${safe.replace(/"/g, '""')}"`;
  }

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  exportAnkiBtn.addEventListener('click', () => {
    if (entries.length === 0) return showToast('单词本为空');
    const header = ['Word', 'Phonetic', 'Translation', 'ContextSentence', 'Etymology', 'Source'].map(csvCell).join(',');
    const rows = entries.map((e) => {
      const ph = [e.phoneticUs ? `US ${e.phoneticUs}` : '', e.phoneticUk ? `UK ${e.phoneticUk}` : ''].filter(Boolean).join(' / ');
      return [e.word, ph, e.translation, e.contextSentence, e.etymologySummary, e.sourceTitle || e.sourceUrl]
        .map(csvCell)
        .join(',');
    });
    triggerDownload(`lumina-vocab-anki-${new Date().toISOString().slice(0, 10)}.csv`, `\uFEFF${[header, ...rows].join('\n')}`, 'text/csv;charset=utf-8');
    showToast(`已导出 ${entries.length} 条 Anki CSV`);
  });

  exportJsonBtn.addEventListener('click', () => {
    if (entries.length === 0) return showToast('单词本为空');
    const payload = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), entries }, null, 2);
    triggerDownload(`lumina-vocab-backup-${new Date().toISOString().slice(0, 10)}.json`, payload, 'application/json;charset=utf-8');
    showToast(`已备份 ${entries.length} 条 JSON 词库`);
  });

  importJsonBtn.addEventListener('click', () => importFileInput.click());
  importFileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast('备份文件超过 5 MB 限制，请拆分后再导入');
      return;
    }
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
      if (list.length === 0) {
        showToast('未在 JSON 中找到有效词条');
        return;
      }
      chrome.runtime.sendMessage({ type: 'LUMINA_VOCAB_IMPORT', payload: { entries: list.slice(0, 2000) } }, (res) => {
        if (!res?.ok) {
          showToast(res?.error || '导入失败');
          return;
        }
        entries = res.data.entries || [];
        renderList();
        showToast(`成功导入并合并 ${res.data.imported} 个词条`);
      });
    } catch {
      showToast('JSON 文件格式无法解析');
    }
  });

  // ───────────────────────────────────────────────────────────────────────────
  // Event Bindings & Live Storage Sync
  // ───────────────────────────────────────────────────────────────────────────
  filterTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    activeFilter = btn.dataset.filter || 'all';
    visibleLimit = 60;
    renderList();
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    visibleLimit = 60;
    renderList();
  });

  highlightToggle.addEventListener('change', () => {
    const enabled = highlightToggle.checked;
    vocabSettings.highlightEnabled = enabled;
    chrome.runtime.sendMessage({ type: 'LUMINA_VOCAB_SET_HIGHLIGHT', payload: { highlightEnabled: enabled } });
    showToast(enabled ? '已开启网页阅读生词微高亮' : '已暂停网页阅读生词微高亮');
  });

  clearDisabledSitesBtn.addEventListener('click', () => {
    vocabSettings.disabledHosts = [];
    chrome.runtime.sendMessage({ type: 'LUMINA_VOCAB_SET_HIGHLIGHT', payload: { clearDisabledHosts: true } });
    updateStatsAndTabs();
    showToast('已恢复所有网站的阅读微高亮');
  });

  startReviewBtn.addEventListener('click', openReviewModal);
  loopAudioBtn.addEventListener('click', () => void startLoopAudio());
  openReaderBtn.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'LUMINA_OPEN_READER', payload: {} }));
  openOptionsBtn.addEventListener('click', () => chrome.runtime.openOptionsPage());

  flashRevealBtn.addEventListener('click', revealFlashcard);
  flashReplayBtn.addEventListener('click', () => {
    const card = reviewQueue[reviewIndex];
    if (card) void speakText(card.word, 'en-US');
  });
  flashWord.addEventListener('click', () => {
    const card = reviewQueue[reviewIndex];
    if (card) void speakText(card.word, 'en-US');
  });
  clozeToggle.addEventListener('change', () => {
    clozeMode = clozeToggle.checked;
    renderFlashcard();
  });
  closeReviewBtn.addEventListener('click', closeReviewModal);
  reviewModal.addEventListener('click', (e) => {
    if (e.target === reviewModal) closeReviewModal();
  });
  flashGradeWrap.addEventListener('click', (e) => {
    const btn = e.target.closest('.grade-btn');
    if (!btn) return;
    gradeFlashcard(btn.dataset.grade);
  });

  document.addEventListener('keydown', (e) => {
    if (!reviewModal.classList.contains('open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeReviewModal();
      return;
    }
    if (e.key === ' ' || e.code === 'Space' || e.key === 'Enter') {
      e.preventDefault();
      if (!reviewRevealed) revealFlashcard();
      return;
    }
    if (e.key === 'r' || e.key === 'R') {
      e.preventDefault();
      const card = reviewQueue[reviewIndex];
      if (card) void speakText(card.word, 'en-US');
      return;
    }
    if (reviewRevealed && (e.key === '1' || e.key === '2' || e.key === '3')) {
      e.preventDefault();
      gradeFlashcard(e.key === '1' ? 'again' : e.key === '2' ? 'good' : 'easy');
    }
  });

  function loadInitial() {
    chrome.runtime.sendMessage({ type: 'LUMINA_VOCAB_LIST' }, (res) => {
      if (res?.ok && res.data) {
        entries = Array.isArray(res.data.entries) ? res.data.entries : [];
        if (res.data.settings) vocabSettings = res.data.settings;
      }
      renderList();
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.luminaVocab) {
      entries = Array.isArray(changes.luminaVocab.newValue) ? changes.luminaVocab.newValue : [];
      renderList();
    }
    if (changes.luminaVocabSettings?.newValue) {
      vocabSettings = changes.luminaVocabSettings.newValue;
      updateStatsAndTabs();
    }
  });

  loadInitial();
})();
