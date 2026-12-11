'use strict';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ENTRIES = 2000;

let entries = [];
let activeFilter = 'all';
let searchQuery = '';
let groupFilter = 'all';
let enrichingAll = false;
let autoEnrichAttempted = false;
let editingTagEntryId = null;

// Audio playback & English x2 audio loop state
let currentAudio = null;
let audioLoopActive = false;
let audioLoopSeq = 0;
let audioLoopWordId = null;
let loopTimerId = null;

// Flashcard SRS modal state
let reviewQueue = [];
let reviewIndex = 0;
let reviewFlipped = false;
let reviewOpen = false;

// DOM refs
const statTotalEl = document.getElementById('statTotal');
const statDueEl = document.getElementById('statDue');
const statMasteredEl = document.getElementById('statMastered');
const reviewBtn = document.getElementById('reviewBtn');
const enrichAllBtn = document.getElementById('enrichAllBtn');
const loopBtn = document.getElementById('loopBtn');
const openReaderBtn = document.getElementById('openReaderBtn');
const openOptionsBtn = document.getElementById('openOptionsBtn');
const filterTabs = document.getElementById('filterTabs');
const searchInput = document.getElementById('searchInput');
const groupFilterSelect = document.getElementById('groupFilterSelect');
const visibleCountLabel = document.getElementById('visibleCountLabel');
const statusWhisper = document.getElementById('statusWhisper');
const exportCsvBtn = document.getElementById('exportCsvBtn');
const exportTsvBtn = document.getElementById('exportTsvBtn');
const exportMdBtn = document.getElementById('exportMdBtn');
const exportJsonBtn = document.getElementById('exportJsonBtn');
const importJsonBtn = document.getElementById('importJsonBtn');
const importFileInput = document.getElementById('importFileInput');
const entryListEl = document.getElementById('entryList');

// Review modal DOM refs
const reviewModal = document.getElementById('reviewModal');
const reviewProgressBar = document.getElementById('reviewProgressBar');
const reviewCounter = document.getElementById('reviewCounter');
const closeReviewBtn = document.getElementById('closeReviewBtn');
const cardWordEl = document.getElementById('cardWord');
const cardIpaRow = document.getElementById('cardIpaRow');
const cardContextWrap = document.getElementById('cardContextWrap');
const cardContextEnRow = document.getElementById('cardContextEnRow');
const cardContextEl = document.getElementById('cardContext');
const cardSpeakCtxEnBtn = document.getElementById('cardSpeakCtxEnBtn');
const cardContextZhRow = document.getElementById('cardContextZhRow');
const cardContextZhEl = document.getElementById('cardContextZh');
const cardSpeakCtxZhBtn = document.getElementById('cardSpeakCtxZhBtn');
const cardFlipWrap = document.getElementById('cardFlipWrap');
const flipCardBtn = document.getElementById('flipCardBtn');
const cardBackEl = document.getElementById('cardBack');
const cardTranslationEl = document.getElementById('cardTranslation');
const cardEtymBlock = document.getElementById('cardEtymBlock');
const cardSourceEl = document.getElementById('cardSource');

const CJK_RE = /[\u3400-\u9FFF\uF900-\uFAFF]/;

function createSpeakerSvg(size = 14) {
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
  svg.setAttribute('aria-hidden', 'true');
  const p1 = document.createElementNS(ns, 'polygon');
  p1.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
  const p2 = document.createElementNS(ns, 'path');
  p2.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07');
  const p3 = document.createElementNS(ns, 'path');
  p3.setAttribute('d', 'M19.07 4.93a10 10 0 0 1 0 14.14');
  svg.append(p1, p2, p3);
  return svg;
}

if (cardSpeakCtxEnBtn) cardSpeakCtxEnBtn.replaceChildren(createSpeakerSvg(14));
if (cardSpeakCtxZhBtn) cardSpeakCtxZhBtn.replaceChildren(createSpeakerSvg(14));

let statusTimer = null;
function showWhisper(msg) {
  if (statusTimer) clearTimeout(statusTimer);
  if (!msg) {
    statusWhisper.hidden = true;
    statusWhisper.textContent = '';
    return;
  }
  statusWhisper.textContent = `· ${msg}`;
  statusWhisper.hidden = false;
  statusTimer = setTimeout(() => {
    statusWhisper.hidden = true;
    statusWhisper.textContent = '';
  }, 3600);
}

function sendMsg(payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(payload, (resp) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(resp || { ok: false });
      });
    } catch (err) {
      resolve({ ok: false, error: String(err) });
    }
  });
}

function deriveSourceDomain(sourceUrl, sourceTitle) {
  if (sourceUrl) {
    try {
      const u = new URL(sourceUrl);
      if (u.protocol === 'http:' || u.protocol === 'https:') {
        return u.hostname.replace(/^www\./, '');
      }
    } catch {
      // ignore
    }
  }
  const title = (sourceTitle || '').trim();
  return title ? title.slice(0, 42) : '';
}

function safeExternalUrl(url) {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

function isEntryIncomplete(entry) {
  if (!entry || !entry.word) return false;
  const word = String(entry.word).trim();
  if (CJK_RE.test(word)) return true;
  const trans = String(entry.translation || '').trim();
  const hasRealTrans = Boolean(trans) && trans.toLowerCase() !== word.toLowerCase();
  const isSingleEnglish = /^[a-zA-Z]{3,32}$/.test(word);
  if (!hasRealTrans) return true;
  if (!entry.contextSentence || CJK_RE.test(entry.contextSentence)) return true;
  if (!entry.contextSentenceZh) return true;
  if (isSingleEnglish && (!entry.etymologySummary || !entry.etymologyMnemonic)) return true;
  return false;
}

function sanitizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const raw of tags) {
    const t = String(raw || '').trim().replace(/^#+/, '').slice(0, 24);
    if (!t) continue;
    const low = t.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    out.push(t);
    if (out.length >= 8) break;
  }
  return out;
}

// Formula-safe CSV / TSV neutralization
function escapeFormula(val) {
  const s = String(val ?? '').replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

function csvCell(val) {
  const safe = escapeFormula(val);
  return `"${safe.replace(/"/g, '""')}"`;
}

function tsvCell(val) {
  return escapeFormula(val).replace(/\t/g, ' ');
}

function exportToAnkiCsv(list) {
  const header = ['Word', 'Phonetic', 'Translation', 'ContextEN', 'ContextZH', 'Etymology', 'Mnemonic', 'Source', 'Tags'];
  const rows = [header.map(csvCell).join(',')];
  for (const e of list) {
    const phonetic = [e.phoneticUs ? `US ${e.phoneticUs}` : '', e.phoneticUk ? `UK ${e.phoneticUk}` : '']
      .filter(Boolean)
      .join(' / ');
    const tags = ['lumina', e.status || 'new', ...(Array.isArray(e.tags) ? e.tags : [])].join(' ');
    rows.push(
      [
        e.word,
        phonetic,
        e.translation || '',
        e.contextSentence || '',
        e.contextSentenceZh || '',
        e.etymologySummary || '',
        e.etymologyMnemonic || '',
        e.sourceTitle || e.sourceUrl || '',
        tags,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return `\uFEFF${rows.join('\n')}`;
}

function exportToAnkiTsv(list) {
  const rows = [];
  for (const e of list) {
    const phonetic = [e.phoneticUs ? `US ${e.phoneticUs}` : '', e.phoneticUk ? `UK ${e.phoneticUk}` : '']
      .filter(Boolean)
      .join(' / ');
    const etymFull = [e.etymologySummary, e.etymologyMnemonic].filter(Boolean).join(' · ');
    const ctxFull = [e.contextSentence, e.contextSentenceZh].filter(Boolean).join(' | ');
    const tags = ['lumina', e.status || 'new', ...(Array.isArray(e.tags) ? e.tags : [])].join(' ');
    rows.push(
      [
        e.word,
        phonetic,
        e.translation || '',
        ctxFull,
        etymFull,
        e.sourceTitle || e.sourceUrl || '',
        tags,
      ]
        .map(tsvCell)
        .join('\t'),
    );
  }
  return `\uFEFF${rows.join('\n')}`;
}

function exportToMarkdown(list) {
  const dateStr = new Date().toISOString().slice(0, 10);
  const lines = [
    `# Lumina 水晶单词本笔记 (${dateStr})`,
    '',
    `共收录 **${list.length}** 个英文词条`,
    '',
    '---',
    '',
  ];
  for (const e of list) {
    const ipa = [e.phoneticUs ? `美 ${e.phoneticUs}` : '', e.phoneticUk ? `英 ${e.phoneticUk}` : '']
      .filter(Boolean)
      .join(' · ');
    lines.push(`## ${e.word}${ipa ? `  \`${ipa}\`` : ''}`);
    if (e.translation) lines.push(`- **释义**：${e.translation}`);
    if (e.etymologySummary) lines.push(`- **词根拆解**：${e.etymologySummary}`);
    if (e.etymologyMnemonic) lines.push(`- **记忆提示**：${e.etymologyMnemonic}`);
    if (e.contextSentence) lines.push(`- **英文例句**：${e.contextSentence}`);
    if (e.contextSentenceZh) lines.push(`- **中文例句**：${e.contextSentenceZh}`);
    const meta = [];
    meta.push(e.status === 'mastered' ? '已掌握' : e.status === 'learning' ? '复习中' : '新收藏');
    meta.push(`查过 ${e.lookupCount || 1} 次`);
    if (e.sourceTitle) meta.push(`来源：${e.sourceTitle}`);
    if (Array.isArray(e.tags) && e.tags.length > 0) meta.push(e.tags.map((t) => `#${t}`).join(' '));
    lines.push(`- **记录**：${meta.join(' · ')}`);
    lines.push('');
  }
  return lines.join('\n');
}

function downloadFile(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// Highlight target word in sentence without innerHTML
function appendHighlightedSentence(container, sentence, word, cloze = false) {
  container.textContent = '';
  if (!sentence) return;
  if (!word) {
    container.textContent = sentence;
    return;
  }
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(${escaped})`, 'gi');
  const parts = sentence.split(re);
  const lower = word.toLowerCase();
  for (const part of parts) {
    if (!part) continue;
    if (part.toLowerCase() === lower) {
      const span = document.createElement('span');
      span.className = cloze ? 'cloze-blank' : 'ctx-highlight';
      span.textContent = part;
      container.appendChild(span);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

// Unified Neural TTS (Edge TTS / Google Cloud TTS / Gemini-TTS via background) + quality speechSynthesis fallback
let vocabSpeechSeq = 0;
const vocabAudioCache = new Map();
const MAX_VOCAB_AUDIO_CACHE = 80;

function stopSpeech() {
  vocabSpeechSeq += 1;
  if (currentAudio) {
    try {
      currentAudio.onended = null;
      currentAudio.onerror = null;
      currentAudio.pause();
      currentAudio.src = '';
    } catch {
      // ignore
    }
    currentAudio = null;
  }
  try {
    window.speechSynthesis?.cancel();
  } catch {
    // ignore
  }
}

function pickQualitySystemVoice(targetLocale) {
  try {
    const voices = window.speechSynthesis?.getVoices?.() || [];
    const lower = String(targetLocale || 'en-US').toLowerCase();
    const prefix = lower.startsWith('zh') ? 'zh' : 'en';
    const qualityRe = /natural|enhanced|google|samantha|daniel|serena|kate|alex|ting-ting|tingting|mei-jia|xiaoxiao|yunxi/i;
    if (lower === 'en-gb' || lower === 'en-us') {
      const exactQ = voices.find((v) => v.lang.toLowerCase() === lower && qualityRe.test(v.name));
      if (exactQ) return exactQ;
      const exact = voices.find((v) => v.lang.toLowerCase() === lower);
      if (exact) return exact;
    }
    return (
      voices.find((v) => v.lang.toLowerCase().startsWith(prefix) && qualityRe.test(v.name)) ||
      voices.find((v) => v.lang.toLowerCase().startsWith(prefix)) ||
      null
    );
  } catch {
    return null;
  }
}

function speakText(text, lang = 'en-US') {
  return new Promise((resolve) => {
    const clean = String(text || '').trim();
    if (!clean) {
      resolve();
      return;
    }
    stopSpeech();
    const reqSeq = vocabSpeechSeq;
    const isGb = lang === 'en-GB';
    const isUs = lang === 'en-US';
    const payload = {
      text: clean,
      lang,
      ...(isGb || isUs ? { englishAccent: lang } : {}),
    };
    const cacheKey = `${lang}|${clean}`;

    const playDataUrl = (dataUrl) => {
      if (reqSeq !== vocabSpeechSeq) {
        resolve();
        return;
      }
      const audio = new Audio(dataUrl);
      currentAudio = audio;
      const done = () => {
        if (currentAudio === audio) currentAudio = null;
        resolve();
      };
      audio.onended = done;
      audio.onerror = done;
      audio.play().catch(() => {
        if (currentAudio === audio) currentAudio = null;
        fallbackSystemSpeech();
      });
    };

    const fallbackSystemSpeech = (rate) => {
      if (reqSeq !== vocabSpeechSeq) {
        resolve();
        return;
      }
      try {
        if (!window.speechSynthesis) {
          resolve();
          return;
        }
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(clean);
        u.lang = lang;
        if (typeof rate === 'number' && Number.isFinite(rate)) {
          u.rate = Math.min(1.5, Math.max(0.7, rate));
        }
        const preferred = pickQualitySystemVoice(lang);
        if (preferred) u.voice = preferred;
        u.onend = () => resolve();
        u.onerror = () => resolve();
        window.speechSynthesis.speak(u);
      } catch {
        resolve();
      }
    };

    const cachedUrl = vocabAudioCache.get(cacheKey);
    if (cachedUrl) {
      vocabAudioCache.delete(cacheKey);
      vocabAudioCache.set(cacheKey, cachedUrl);
      playDataUrl(cachedUrl);
      return;
    }

    sendMsg({ type: 'LUMINA_TTS', payload }).then((resp) => {
      if (reqSeq !== vocabSpeechSeq) {
        resolve();
        return;
      }
      const audioContent = resp?.data?.audioContent;
      if (resp && resp.ok && audioContent && !resp.data?.fallbackToSystemTts) {
        const rawMime = resp.data.mimeType || 'audio/mpeg';
        const mime = rawMime === 'audio/mp3' ? 'audio/mpeg' : rawMime;
        const dataUrl = `data:${mime};base64,${audioContent}`;
        vocabAudioCache.set(cacheKey, dataUrl);
        if (vocabAudioCache.size > MAX_VOCAB_AUDIO_CACHE) {
          const oldest = vocabAudioCache.keys().next().value;
          if (oldest) vocabAudioCache.delete(oldest);
        }
        playDataUrl(dataUrl);
        return;
      }
      fallbackSystemSpeech(resp?.data?.speakingRate);
    });
  });
}

window.__luminaSpeakText = speakText;
window.__luminaStopSpeech = stopSpeech;

function stopAudioLoop() {
  audioLoopSeq += 1;
  audioLoopActive = false;
  audioLoopWordId = null;
  if (loopTimerId) {
    clearTimeout(loopTimerId);
    loopTimerId = null;
  }
  stopSpeech();
  updateLoopButton();
  renderList();
}

function waitAbortable(ms, seq) {
  return new Promise((resolve) => {
    loopTimerId = setTimeout(() => {
      loopTimerId = null;
      resolve(audioLoopActive && audioLoopSeq === seq);
    }, ms);
  });
}

function updateLoopButton() {
  if (audioLoopActive) {
    loopBtn.classList.add('is-active');
    loopBtn.textContent = '';
    const dot = document.createElement('span');
    dot.className = 'dot-indicator';
    loopBtn.appendChild(dot);
    loopBtn.appendChild(document.createTextNode('停止连播'));
  } else {
    loopBtn.classList.remove('is-active');
    loopBtn.textContent = '磨耳朵连播';
  }
}

async function toggleAudioLoop() {
  if (audioLoopActive) {
    stopAudioLoop();
    showWhisper('已停止连播');
    return;
  }
  const list = getFilteredEntries();
  const pool = list.length > 0 ? list : entries;
  if (pool.length === 0) {
    showWhisper('当前没有可连播的词条');
    return;
  }
  const seq = ++audioLoopSeq;
  audioLoopActive = true;
  updateLoopButton();

  try {
    for (const item of pool) {
      if (!audioLoopActive || audioLoopSeq !== seq) break;
      audioLoopWordId = item.id;
      renderList();
      showWhisper(`正在连播：${item.word}（英文×2 → 中文 → 英文例句 → 中文例句）`);
      await speakText(item.word, 'en-US');
      if (!(await waitAbortable(300, seq))) break;
      await speakText(item.word, 'en-US');
      if (!(await waitAbortable(420, seq))) break;
      if (item.translation && item.translation.toLowerCase() !== item.word.toLowerCase()) {
        await speakText(item.translation, 'zh-CN');
        if (!(await waitAbortable(360, seq))) break;
      }
      if (item.contextSentence) {
        await speakText(item.contextSentence, 'en-US');
        if (!(await waitAbortable(340, seq))) break;
      }
      if (item.contextSentenceZh) {
        await speakText(item.contextSentenceZh, 'zh-CN');
        if (!(await waitAbortable(680, seq))) break;
      } else {
        if (!(await waitAbortable(item.contextSentence ? 640 : 520, seq))) break;
      }
    }
  } finally {
    if (audioLoopSeq === seq) {
      audioLoopActive = false;
      audioLoopWordId = null;
      updateLoopButton();
      renderList();
    }
  }
}

function getStats() {
  const now = Date.now();
  let due = 0;
  let newCount = 0;
  let hot = 0;
  let mastered = 0;
  let incomplete = 0;
  for (const e of entries) {
    if (e.status === 'mastered') mastered++;
    if (e.status === 'new') newCount++;
    if ((e.lookupCount || 1) >= 2) hot++;
    if (e.status !== 'mastered' && (e.nextReviewAt || 0) <= now) due++;
    if (isEntryIncomplete(e)) incomplete++;
  }
  return { total: entries.length, due, newCount, hot, mastered, incomplete };
}

function getFilteredEntries() {
  const now = Date.now();
  const q = searchQuery.trim().toLowerCase();
  return entries.filter((e) => {
    if (activeFilter === 'due' && !(e.status !== 'mastered' && (e.nextReviewAt || 0) <= now)) return false;
    if (activeFilter === 'new' && e.status !== 'new') return false;
    if (activeFilter === 'hot' && (e.lookupCount || 1) < 2) return false;
    if (activeFilter === 'mastered' && e.status !== 'mastered') return false;

    if (groupFilter.startsWith('tag:')) {
      const targetTag = groupFilter.slice(4);
      if (!Array.isArray(e.tags) || !e.tags.includes(targetTag)) return false;
    } else if (groupFilter.startsWith('src:')) {
      const targetSrc = groupFilter.slice(4);
      const domain = e.sourceDomain || deriveSourceDomain(e.sourceUrl, e.sourceTitle);
      if (domain !== targetSrc) return false;
    }

    if (!q) return true;
    return (
      String(e.word || '').toLowerCase().includes(q) ||
      String(e.translation || '').toLowerCase().includes(q) ||
      String(e.etymologySummary || '').toLowerCase().includes(q) ||
      String(e.etymologyMnemonic || '').toLowerCase().includes(q) ||
      String(e.contextSentence || '').toLowerCase().includes(q) ||
      String(e.contextSentenceZh || '').toLowerCase().includes(q) ||
      String(e.sourceTitle || '').toLowerCase().includes(q) ||
      (Array.isArray(e.tags) && e.tags.some((t) => String(t).toLowerCase().includes(q)))
    );
  });
}

function rebuildGroupFilterOptions() {
  const domains = new Set();
  const tags = new Set();
  for (const e of entries) {
    const domain = e.sourceDomain || deriveSourceDomain(e.sourceUrl, e.sourceTitle);
    if (domain) domains.add(domain);
    if (Array.isArray(e.tags)) {
      for (const t of e.tags) {
        if (t) tags.add(t);
      }
    }
  }
  const hasAny = domains.size > 0 || tags.size > 0;
  groupFilterSelect.hidden = !hasAny;
  if (!hasAny) {
    groupFilter = 'all';
    return;
  }

  const prevVal = groupFilter;
  groupFilterSelect.textContent = '';
  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = '全部来源与标签';
  groupFilterSelect.appendChild(allOpt);

  if (tags.size > 0) {
    const grp = document.createElement('optgroup');
    grp.label = '自定义标签';
    for (const t of Array.from(tags).sort()) {
      const opt = document.createElement('option');
      opt.value = `tag:${t}`;
      opt.textContent = `#${t}`;
      grp.appendChild(opt);
    }
    groupFilterSelect.appendChild(grp);
  }

  if (domains.size > 0) {
    const grp = document.createElement('optgroup');
    grp.label = '来源网站 / 文档';
    for (const d of Array.from(domains).sort()) {
      const opt = document.createElement('option');
      opt.value = `src:${d}`;
      opt.textContent = d;
      grp.appendChild(opt);
    }
    groupFilterSelect.appendChild(grp);
  }

  const validValues = new Set(Array.from(groupFilterSelect.options).map((o) => o.value));
  groupFilter = validValues.has(prevVal) ? prevVal : 'all';
  groupFilterSelect.value = groupFilter;
}

function updateHeaderAndTabs() {
  const st = getStats();
  statTotalEl.textContent = String(st.total);
  statDueEl.textContent = String(st.due);
  statMasteredEl.textContent = String(st.mastered);

  reviewBtn.disabled = st.total === 0;
  reviewBtn.textContent = st.due > 0 ? `今日复习 (${st.due})` : '开始闪卡复习';

  loopBtn.disabled = st.total === 0;
  exportCsvBtn.disabled = st.total === 0;
  exportTsvBtn.disabled = st.total === 0;
  exportMdBtn.disabled = st.total === 0;
  exportJsonBtn.disabled = st.total === 0;

  if (st.incomplete > 0 || enrichingAll) {
    enrichAllBtn.hidden = false;
    enrichAllBtn.disabled = enrichingAll;
    enrichAllBtn.textContent = enrichingAll ? '正在补全…' : `补全缺失 (${st.incomplete})`;
  } else {
    enrichAllBtn.hidden = true;
  }

  const labelMap = {
    all: `全部 (${st.total})`,
    due: `待复习 (${st.due})`,
    new: `新收藏 (${st.newCount})`,
    hot: `高频忘词 (${st.hot})`,
    mastered: `已掌握 (${st.mastered})`,
  };
  for (const btn of filterTabs.querySelectorAll('.seg-btn')) {
    const f = btn.dataset.filter;
    if (f && labelMap[f]) {
      btn.textContent = labelMap[f];
    }
    const isAct = f === activeFilter;
    btn.classList.toggle('active', isAct);
    btn.setAttribute('aria-selected', String(isAct));
  }
}

async function patchEntry(id, patch) {
  const resp = await sendMsg({ type: 'LUMINA_VOCAB_UPDATE', payload: { id, patch } });
  const nextEntries = resp?.data?.entries;
  if (resp && resp.ok && Array.isArray(nextEntries)) {
    entries = nextEntries;
    renderAll();
  }
}

async function deleteEntry(id) {
  const resp = await sendMsg({ type: 'LUMINA_VOCAB_UPDATE', payload: { id, action: 'delete' } });
  const nextEntries = resp?.data?.entries;
  if (resp && resp.ok && Array.isArray(nextEntries)) {
    entries = nextEntries;
    renderAll();
  }
}

async function runEnrichAll(silent = false) {
  if (enrichingAll) return;
  const st = getStats();
  if (st.incomplete === 0) {
    if (!silent) showWhisper('所有词条均已完整');
    return;
  }
  enrichingAll = true;
  updateHeaderAndTabs();
  if (!silent) showWhisper(`正在为 ${st.incomplete} 个词条补全释义、词根记忆与例句…`);
  try {
    const resp = await sendMsg({ type: 'LUMINA_VOCAB_ENRICH_ALL' });
    const nextEntries = resp?.data?.entries;
    const enrichedCount = resp?.data?.enrichedCount || 0;
    if (resp && resp.ok && Array.isArray(nextEntries)) {
      entries = nextEntries;
      if (enrichedCount > 0) {
        showWhisper(`已自动补全 ${enrichedCount} 条词条的释义、词根记忆与例句`);
      } else if (!silent) {
        showWhisper('已检查全部词条');
      }
    }
  } finally {
    enrichingAll = false;
    renderAll();
  }
}

function renderList() {
  const filtered = getFilteredEntries();
  visibleCountLabel.textContent = `显示 ${filtered.length} / ${entries.length} 词`;
  entryListEl.textContent = '';

  if (filtered.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const title = document.createElement('p');
    title.className = 'empty-title';
    title.textContent = entries.length === 0 ? '单词本还没有词条' : '没有符合当前筛选条件的词条';
    const desc = document.createElement('p');
    desc.className = 'empty-desc';
    desc.textContent =
      entries.length === 0
        ? '在任意网页或双语文档阅读器中划词翻译，点击浮窗顶栏的水晶图标（或按 S 键），即可自动保存完整释义、词根记忆与原句。'
        : '可以清空搜索框或切换到「全部」查看所有收藏词条。';
    empty.appendChild(title);
    empty.appendChild(desc);
    entryListEl.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  for (const entry of filtered) {
    const row = document.createElement('article');
    row.className = `entry-row${audioLoopWordId === entry.id ? ' is-looping' : ''}`;

    // Line 1: Word + US/UK IPA + Minimal Right Controls
    const top = document.createElement('div');
    top.className = 'entry-top';

    const headLeft = document.createElement('div');
    headLeft.className = 'entry-head-left';

    const wordEl = document.createElement('h2');
    wordEl.className = 'entry-word';
    wordEl.textContent = entry.word;
    headLeft.appendChild(wordEl);

    if (entry.phoneticUs) {
      const usBtn = document.createElement('button');
      usBtn.type = 'button';
      usBtn.className = 'ipa-btn';
      usBtn.title = '朗读美式发音';
      usBtn.append(createSpeakerSvg(13), document.createTextNode(`美 ${entry.phoneticUs}`));
      usBtn.addEventListener('click', () => void speakText(entry.word, 'en-US'));
      headLeft.appendChild(usBtn);
    }

    if (entry.phoneticUk) {
      const ukBtn = document.createElement('button');
      ukBtn.type = 'button';
      ukBtn.className = 'ipa-btn';
      ukBtn.title = '朗读英式发音';
      ukBtn.append(createSpeakerSvg(13), document.createTextNode(`英 ${entry.phoneticUk}`));
      ukBtn.addEventListener('click', () => void speakText(entry.word, 'en-GB'));
      headLeft.appendChild(ukBtn);
    }

    if (!entry.phoneticUs && !entry.phoneticUk) {
      const speakBtn = document.createElement('button');
      speakBtn.type = 'button';
      speakBtn.className = 'ipa-btn';
      speakBtn.title = '朗读英文发音';
      speakBtn.append(createSpeakerSvg(13), document.createTextNode('朗读'));
      speakBtn.addEventListener('click', () => void speakText(entry.word, 'en-US'));
      headLeft.appendChild(speakBtn);
    }

    const headActions = document.createElement('div');
    headActions.className = 'entry-head-actions';

    const statusBtn = document.createElement('button');
    statusBtn.type = 'button';
    statusBtn.className = `quiet-action${entry.status === 'mastered' ? ' is-mastered' : ''}`;
    statusBtn.textContent = entry.status === 'mastered' ? '↺ 重新复习' : '✓ 已掌握';
    statusBtn.addEventListener('click', () => {
      const nextStatus = entry.status === 'mastered' ? 'learning' : 'mastered';
      const now = Date.now();
      void patchEntry(entry.id, {
        status: nextStatus,
        nextReviewAt: nextStatus === 'mastered' ? now + 30 * 24 * 60 * 60 * 1000 : now,
      });
    });
    headActions.appendChild(statusBtn);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'quiet-action is-danger';
    delBtn.textContent = '移除';
    delBtn.addEventListener('click', () => void deleteEntry(entry.id));
    headActions.appendChild(delBtn);

    top.appendChild(headLeft);
    top.appendChild(headActions);
    row.appendChild(top);

    // Line 2: Translation
    const hasRealTrans =
      Boolean(entry.translation && entry.translation.trim()) &&
      entry.translation.trim().toLowerCase() !== String(entry.word || '').trim().toLowerCase();
    const transEl = document.createElement('p');
    transEl.className = `entry-translation${hasRealTrans ? '' : ' is-pending'}`;
    transEl.textContent = hasRealTrans ? entry.translation : '正在自动补全中文释义…';
    row.appendChild(transEl);

    // Line 3 & 4: Etymology Summary + Mnemonic Cue + Bilingual Examples (English FIRST, Chinese SECOND, both with TTS speakers)
    if (entry.etymologySummary || entry.etymologyMnemonic || entry.contextSentence || entry.contextSentenceZh) {
      const details = document.createElement('div');
      details.className = 'entry-detail-lines';

      if (entry.etymologySummary) {
        const line = document.createElement('div');
        line.className = 'detail-line';
        const lbl = document.createElement('span');
        lbl.className = 'detail-label etym';
        lbl.textContent = '词根';
        const txt = document.createElement('span');
        txt.textContent = entry.etymologySummary;
        line.appendChild(lbl);
        line.appendChild(txt);
        details.appendChild(line);
      }

      if (entry.etymologyMnemonic) {
        const line = document.createElement('div');
        line.className = 'detail-line';
        const lbl = document.createElement('span');
        lbl.className = 'detail-label mnemonic';
        lbl.textContent = '记忆';
        const txt = document.createElement('span');
        txt.textContent = entry.etymologyMnemonic;
        line.appendChild(lbl);
        line.appendChild(txt);
        details.appendChild(line);
      }

      if (entry.contextSentence || entry.contextSentenceZh) {
        const line = document.createElement('div');
        line.className = 'detail-line';
        const lbl = document.createElement('span');
        lbl.className = 'detail-label ctx';
        lbl.textContent = '例句';

        const stack = document.createElement('div');
        stack.className = 'ctx-stack';

        if (entry.contextSentence) {
          const enRow = document.createElement('div');
          enRow.className = 'ctx-line ctx-line-en';
          const sentEn = document.createElement('span');
          sentEn.className = 'ctx-sentence';
          appendHighlightedSentence(sentEn, entry.contextSentence, entry.word, false);
          const speakEnBtn = document.createElement('button');
          speakEnBtn.type = 'button';
          speakEnBtn.className = 'ctx-speak-btn';
          speakEnBtn.title = '朗读英文例句';
          speakEnBtn.setAttribute('aria-label', '朗读英文例句');
          speakEnBtn.appendChild(createSpeakerSvg(14));
          speakEnBtn.addEventListener('click', () => void speakText(entry.contextSentence, 'en-US'));
          enRow.append(sentEn, speakEnBtn);
          stack.appendChild(enRow);
        }

        if (entry.contextSentenceZh) {
          const zhRow = document.createElement('div');
          zhRow.className = 'ctx-line ctx-line-zh';
          const sentZh = document.createElement('span');
          sentZh.className = 'ctx-sentence';
          sentZh.textContent = entry.contextSentenceZh;
          const speakZhBtn = document.createElement('button');
          speakZhBtn.type = 'button';
          speakZhBtn.className = 'ctx-speak-btn';
          speakZhBtn.title = '朗读中文例句';
          speakZhBtn.setAttribute('aria-label', '朗读中文例句');
          speakZhBtn.appendChild(createSpeakerSvg(14));
          speakZhBtn.addEventListener('click', () => void speakText(entry.contextSentenceZh, 'zh-CN'));
          zhRow.append(sentZh, speakZhBtn);
          stack.appendChild(zhRow);
        } else if (entry.contextSentence) {
          const pending = document.createElement('span');
          pending.className = 'ctx-pending';
          pending.textContent = '正在自动补全中文例句…';
          stack.appendChild(pending);
        }

        line.append(lbl, stack);
        details.appendChild(line);
      }

      row.appendChild(details);
    }

    // Line 5: Quiet Unboxed Metadata & Inline Tag Editor
    const meta = document.createElement('div');
    meta.className = 'entry-meta';

    const statusSpan = document.createElement('span');
    if (entry.status === 'mastered') {
      statusSpan.className = 'meta-status-mastered';
      statusSpan.textContent = '已掌握';
    } else if (entry.status === 'learning') {
      statusSpan.className = 'meta-status-learning';
      statusSpan.textContent = '复习中';
    } else {
      statusSpan.textContent = '新收藏';
    }
    meta.appendChild(statusSpan);

    meta.appendChild(document.createTextNode(`· 查过 ${entry.lookupCount || 1} 次`));

    const sourceLabel = entry.sourceTitle || entry.sourceDomain || deriveSourceDomain(entry.sourceUrl, '');
    if (sourceLabel) {
      meta.appendChild(document.createTextNode('·'));
      const href = safeExternalUrl(entry.sourceUrl);
      if (href) {
        const link = document.createElement('a');
        link.className = 'meta-link';
        link.href = href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = sourceLabel;
        meta.appendChild(link);
      } else {
        const srcSpan = document.createElement('span');
        srcSpan.className = 'meta-link';
        srcSpan.textContent = sourceLabel;
        meta.appendChild(srcSpan);
      }
    }

    if (Array.isArray(entry.tags)) {
      for (const tag of entry.tags) {
        const tagSpan = document.createElement('span');
        tagSpan.className = 'meta-tag';
        tagSpan.appendChild(document.createTextNode(`#${tag}`));
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'meta-tag-remove';
        rmBtn.setAttribute('aria-label', `删除标签 ${tag}`);
        rmBtn.textContent = '×';
        rmBtn.addEventListener('click', () => {
          const nextTags = (entry.tags || []).filter((t) => t !== tag);
          void patchEntry(entry.id, { tags: sanitizeTags(nextTags) });
        });
        tagSpan.appendChild(rmBtn);
        meta.appendChild(tagSpan);
      }
    }

    if (editingTagEntryId === entry.id) {
      const form = document.createElement('form');
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'tag-inline-input';
      input.placeholder = '输入标签…';
      input.maxLength = 24;
      const commit = () => {
        const val = input.value.trim();
        editingTagEntryId = null;
        if (val) {
          const nextTags = sanitizeTags([...(entry.tags || []), val]);
          void patchEntry(entry.id, { tags: nextTags });
        } else {
          renderList();
        }
      };
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        commit();
      });
      input.addEventListener('blur', commit);
      form.appendChild(input);
      meta.appendChild(form);
      setTimeout(() => input.focus(), 0);
    } else {
      const addTagBtn = document.createElement('button');
      addTagBtn.type = 'button';
      addTagBtn.className = 'add-tag-btn';
      addTagBtn.textContent = '+ 标签';
      addTagBtn.addEventListener('click', () => {
        editingTagEntryId = entry.id;
        renderList();
      });
      meta.appendChild(addTagBtn);
    }

    row.appendChild(meta);
    frag.appendChild(row);
  }
  entryListEl.appendChild(frag);
}

function renderAll() {
  updateHeaderAndTabs();
  rebuildGroupFilterOptions();
  renderList();
}

// Flashcard SRS Review Modal
function renderReviewCard() {
  const card = reviewQueue[reviewIndex];
  if (!card) {
    closeReviewModal();
    return;
  }
  const pct = Math.round(((reviewIndex + 1) / reviewQueue.length) * 100);
  reviewProgressBar.style.width = `${pct}%`;
  reviewCounter.textContent = `闪卡复习 · ${reviewIndex + 1} / ${reviewQueue.length}`;
  cardWordEl.textContent = card.word;

  cardIpaRow.textContent = '';
  if (card.phoneticUs) {
    const us = document.createElement('span');
    us.textContent = `美 ${card.phoneticUs}`;
    cardIpaRow.appendChild(us);
  }
  if (card.phoneticUk) {
    const uk = document.createElement('span');
    uk.textContent = `英 ${card.phoneticUk}`;
    cardIpaRow.appendChild(uk);
  }
  const replayBtn = document.createElement('button');
  replayBtn.type = 'button';
  replayBtn.className = 'ipa-btn';
  replayBtn.style.color = 'var(--accent)';
  replayBtn.append(createSpeakerSvg(13), document.createTextNode('重听 (R)'));
  replayBtn.addEventListener('click', () => void speakText(card.word, 'en-US'));
  cardIpaRow.appendChild(replayBtn);

  const hasEnCtx = Boolean(card.contextSentence);
  const hasZhCtx = Boolean(reviewFlipped && card.contextSentenceZh);
  if (cardContextWrap) cardContextWrap.hidden = !hasEnCtx && !hasZhCtx;

  if (hasEnCtx) {
    if (cardContextEnRow) cardContextEnRow.hidden = false;
    appendHighlightedSentence(cardContextEl, card.contextSentence, card.word, !reviewFlipped);
    if (cardSpeakCtxEnBtn) {
      cardSpeakCtxEnBtn.onclick = () => void speakText(card.contextSentence, 'en-US');
    }
  } else if (cardContextEnRow) {
    cardContextEnRow.hidden = true;
  }

  if (hasZhCtx && cardContextZhRow && cardContextZhEl) {
    cardContextZhRow.hidden = false;
    cardContextZhEl.textContent = card.contextSentenceZh;
    if (cardSpeakCtxZhBtn) {
      cardSpeakCtxZhBtn.onclick = () => void speakText(card.contextSentenceZh, 'zh-CN');
    }
  } else if (cardContextZhRow) {
    cardContextZhRow.hidden = true;
  }

  cardFlipWrap.hidden = reviewFlipped;
  cardBackEl.hidden = !reviewFlipped;

  if (reviewFlipped) {
    cardTranslationEl.textContent = card.translation || '暂无中文释义';
    cardEtymBlock.textContent = '';
    if (card.etymologySummary) {
      const p = document.createElement('div');
      p.textContent = `词根：${card.etymologySummary}`;
      cardEtymBlock.appendChild(p);
    }
    if (card.etymologyMnemonic) {
      const p = document.createElement('div');
      p.textContent = `记忆：${card.etymologyMnemonic}`;
      cardEtymBlock.appendChild(p);
    }
    cardSourceEl.textContent = card.sourceTitle ? `来源：${card.sourceTitle}` : '';
  }
}

function openReviewModal() {
  stopAudioLoop();
  const now = Date.now();
  const due = entries.filter((e) => e.status !== 'mastered' && (e.nextReviewAt || 0) <= now);
  const pool = due.length > 0 ? due : entries.filter((e) => e.status !== 'mastered');
  reviewQueue = pool.length > 0 ? pool : entries;
  if (reviewQueue.length === 0) {
    showWhisper('单词本为空，收藏词条后即可开始复习');
    return;
  }
  reviewIndex = 0;
  reviewFlipped = false;
  reviewOpen = true;
  reviewModal.classList.add('open');
  renderReviewCard();
  void speakText(reviewQueue[0].word, 'en-US');
}

function closeReviewModal() {
  reviewOpen = false;
  reviewModal.classList.remove('open');
  stopSpeech();
}

async function gradeActiveCard(grade) {
  const card = reviewQueue[reviewIndex];
  if (!card) return;
  const resp = await sendMsg({ type: 'LUMINA_VOCAB_UPDATE', payload: { id: card.id, grade } });
  const nextEntries = resp?.data?.entries;
  if (resp && resp.ok && Array.isArray(nextEntries)) {
    entries = nextEntries;
    renderAll();
  }
  const nextIdx = reviewIndex + 1;
  if (nextIdx >= reviewQueue.length) {
    closeReviewModal();
    showWhisper(`本轮 ${reviewQueue.length} 个词复习完成`);
    return;
  }
  reviewIndex = nextIdx;
  reviewFlipped = false;
  renderReviewCard();
  void speakText(reviewQueue[nextIdx].word, 'en-US');
}

// Bridge personal wordbook to the unified 4-mode Warm Ivory Study Workbench
window.__luminaPersonalVocab = {
  getEntries: () => entries,
  gradeWord: async (id, grade) => {
    const resp = await sendMsg({ type: 'LUMINA_VOCAB_UPDATE', payload: { id, grade } });
    const nextEntries = resp?.data?.entries;
    if (resp && resp.ok && Array.isArray(nextEntries)) {
      entries = nextEntries;
      renderAll();
    }
    return resp;
  },
};

// Wire Events
reviewBtn.addEventListener('click', () => {
  stopAudioLoop();
  if (typeof window.__luminaOpenStudyWorkbench === 'function') {
    window.__luminaOpenStudyWorkbench();
    return;
  }
  openReviewModal();
});
enrichAllBtn.addEventListener('click', () => void runEnrichAll(false));
loopBtn.addEventListener('click', () => void toggleAudioLoop());

openReaderBtn.addEventListener('click', () => {
  window.open(chrome.runtime.getURL('reader.html'), '_blank');
});

openOptionsBtn.addEventListener('click', () => {
  if (chrome.runtime.openOptionsPage) {
    chrome.runtime.openOptionsPage();
  } else {
    window.open(chrome.runtime.getURL('options.html'), '_blank');
  }
});

filterTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.seg-btn');
  if (!btn || !btn.dataset.filter) return;
  activeFilter = btn.dataset.filter;
  renderAll();
});

searchInput.addEventListener('input', () => {
  searchQuery = searchInput.value;
  renderList();
});

groupFilterSelect.addEventListener('change', () => {
  groupFilter = groupFilterSelect.value || 'all';
  renderList();
});

exportCsvBtn.addEventListener('click', () => {
  if (entries.length === 0) return;
  const stamp = new Date().toISOString().slice(0, 10);
  downloadFile(`lumina-anki-${stamp}.csv`, exportToAnkiCsv(entries), 'text/csv;charset=utf-8');
  showWhisper(`已导出 ${entries.length} 词 Anki CSV`);
});

exportTsvBtn.addEventListener('click', () => {
  if (entries.length === 0) return;
  const stamp = new Date().toISOString().slice(0, 10);
  downloadFile(
    `lumina-anki-${stamp}.tsv`,
    exportToAnkiTsv(entries),
    'text/tab-separated-values;charset=utf-8',
  );
  showWhisper(`已导出 ${entries.length} 词 Anki TSV`);
});

exportMdBtn.addEventListener('click', () => {
  if (entries.length === 0) return;
  const stamp = new Date().toISOString().slice(0, 10);
  downloadFile(`lumina-vocab-notes-${stamp}.md`, exportToMarkdown(entries), 'text/markdown;charset=utf-8');
  showWhisper(`已导出 ${entries.length} 词 Markdown 笔记`);
});

exportJsonBtn.addEventListener('click', () => {
  if (entries.length === 0) return;
  const stamp = new Date().toISOString().slice(0, 10);
  const payload = JSON.stringify({ version: '1.7.13', exportedAt: new Date().toISOString(), entries }, null, 2);
  downloadFile(`lumina-vocab-backup-${stamp}.json`, payload, 'application/json;charset=utf-8');
  showWhisper(`已备份 ${entries.length} 词 JSON`);
});

importJsonBtn.addEventListener('click', () => importFileInput.click());

importFileInput.addEventListener('change', async () => {
  const file = importFileInput.files && importFileInput.files[0];
  importFileInput.value = '';
  if (!file) return;
  if (file.size > MAX_IMPORT_BYTES) {
    showWhisper('导入文件超过 5 MB 限制');
    return;
  }
  try {
    const text = await file.text();
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : [];
    const bounded = list.slice(0, MAX_IMPORT_ENTRIES);
    if (bounded.length === 0) {
      showWhisper('未识别到有效词条');
      return;
    }
    const resp = await sendMsg({ type: 'LUMINA_VOCAB_IMPORT', payload: { entries: bounded } });
    const nextEntries = resp?.data?.entries;
    if (resp && resp.ok && Array.isArray(nextEntries)) {
      entries = nextEntries;
      renderAll();
      showWhisper(`已导入 ${resp.data?.imported || bounded.length} 条词汇`);
    }
  } catch {
    showWhisper('解析 JSON 文件失败');
  }
});

closeReviewBtn.addEventListener('click', closeReviewModal);
reviewModal.addEventListener('click', (e) => {
  if (e.target === reviewModal) closeReviewModal();
});

flipCardBtn.addEventListener('click', () => {
  reviewFlipped = true;
  renderReviewCard();
});

for (const btn of reviewModal.querySelectorAll('[data-grade]')) {
  btn.addEventListener('click', () => {
    const grade = btn.dataset.grade;
    if (grade) void gradeActiveCard(grade);
  });
}

document.addEventListener('keydown', (e) => {
  if (!reviewOpen) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    closeReviewModal();
  } else if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault();
    reviewFlipped = !reviewFlipped;
    renderReviewCard();
  } else if (e.key === 'r' || e.key === 'R') {
    e.preventDefault();
    const card = reviewQueue[reviewIndex];
    if (card) void speakText(card.word, 'en-US');
  } else if (reviewFlipped && (e.key === '1' || e.key === '2' || e.key === '3')) {
    e.preventDefault();
    const map = { '1': 'again', '2': 'good', '3': 'easy' };
    void gradeActiveCard(map[e.key]);
  }
});

// Listen for real-time storage updates from content.js / background.js / reader.js
try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && Array.isArray(changes.luminaVocab?.newValue)) {
      entries = changes.luminaVocab.newValue;
      renderAll();
    }
  });
} catch {
  // ignore
}

window.addEventListener('beforeunload', () => {
  stopAudioLoop();
});

// Boot
async function boot() {
  const resp = await sendMsg({ type: 'LUMINA_VOCAB_LIST' });
  const listFromBg = resp?.data?.entries;
  if (resp && resp.ok && Array.isArray(listFromBg)) {
    entries = listFromBg;
  } else {
    const stored = await chrome.storage.local.get(['luminaVocab']);
    entries = Array.isArray(stored?.luminaVocab) ? stored.luminaVocab : [];
  }
  renderAll();

  // Auto-repair any existing entries that only had phonetics (missing translation / etymology / context)
  if (!autoEnrichAttempted && getStats().incomplete > 0) {
    autoEnrichAttempted = true;
    void runEnrichAll(true);
  }
}

void boot();
