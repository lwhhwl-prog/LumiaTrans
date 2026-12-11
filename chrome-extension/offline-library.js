'use strict';

/**
 * Lumina Translate v1.7.13 — Offline Multi-Wordbook, Built-in ECDICT Dictionary & 4-Mode Study Workbench
 * Loads bundled `data/wordbooks.json` (11 preset exam wordbooks, 54,840+ mappings incl. XDF TOEFL 词以类记 & TOEIC full)
 * and `data/ecdict-core.json` (38,600+ core ECDICT entries with 3,690+ mnemonics, 4,140+ bilingual examples & 58,153 lemmas)
 * directly from the extension package — 100% offline, instant pagination, 4-mode study & habit persistence.
 */
(function initLuminaOfflineLibrary() {
  const PREFS_KEY = 'luminaExtVocabPrefs';
  const CUSTOM_BOOKS_KEY = 'luminaExtCustomBooks';
  const BOOK_PROGRESS_KEY = 'luminaExtBookProgress';
  const STUDY_STATS_KEY = 'luminaExtStudyStats';
  const PAGE_SIZE = 40;

  const CATEGORY_META = [
    { id: 'all', label: '全部词书' },
    { id: 'personal', label: '我的' },
    { id: 'k12', label: '中小学' },
    { id: 'academic', label: '大学·考研·出国' },
    { id: 'career', label: '职场托业' },
    { id: 'custom', label: '自定义' },
  ];

  const EXAM_TAG_LABELS = {
    zk: '中考',
    gk: '高考',
    cet4: 'CET-4',
    cet6: 'CET-6',
    ky: '考研',
    toefl: 'TOEFL',
    ielts: 'IELTS',
    gre: 'GRE',
    toeic: 'TOEIC',
  };

  const EXCHANGE_LABELS = {
    p: '过去式',
    d: '过去分词',
    i: '现在分词',
    '3': '三单',
    r: '比较级',
    t: '最高级',
    s: '复数',
    '0': '原形',
  };

  const DEFAULT_PREFS = {
    activeBookId: 'my-favorites',
    activeCategory: 'all',
    folded: {
      shelf: false,
      dict: false,
      list: false,
    },
  };

  // State
  let offlineDict = {};
  let offlineLemmas = {};
  let dictKeys = [];
  let presetBooks = [];
  let customBooks = [];
  let wordToBooks = new Map();
  let bookProgress = {}; // { `${bookId}:${word}`: { status, reviewCount, nextReviewAt } }
  let prefs = structuredClone(DEFAULT_PREFS);
  let loaded = false;

  // Daily study stats
  function todayKey() {
    const d = new Date();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
  }

  let studyStats = {
    date: todayKey(),
    completedToday: 0,
    dailyGoal: 20,
    streakDays: 0,
    lastActiveDate: '',
  };

  // Exam book view filters
  let bookFilter = 'all';
  let bookChapter = 'all';
  let bookSearch = '';
  let bookPage = 1;

  // DOM refs
  const shelfSection = document.getElementById('offlineShelfSection');
  const shelfToggleBtn = document.getElementById('shelfToggleBtn');
  const shelfBody = document.getElementById('shelfBody');
  const shelfMetaEl = document.getElementById('offlineBundleBadge');
  const categoryTabsEl = document.getElementById('bookCategoryTabs');
  const bookGridEl = document.getElementById('bookShelfGrid');
  const newBookBtn = document.getElementById('newCustomBookBtn');

  const dictSection = document.getElementById('offlineDictSection');
  const dictToggleBtn = document.getElementById('dictToggleBtn');
  const dictBody = document.getElementById('dictBody');
  const dictSearchInput = document.getElementById('offlineDictInput');
  const dictResultsEl = document.getElementById('offlineDictResults');
  const dictDetailEl = document.getElementById('offlineDictDetail');

  const personalSheet = document.getElementById('personalVocabSheet');
  const examBookSheet = document.getElementById('examBookSheet');
  const examBookTitleEl = document.getElementById('examBookTitle');
  const examBookDescEl = document.getElementById('examBookDesc');
  const examBookStatsEl = document.getElementById('examBookStats');
  const examBookToggleBtn = document.getElementById('examBookToggleBtn');
  const examBookBody = document.getElementById('examBookBody');
  const examFilterTabs = document.getElementById('examFilterTabs');
  const examChapterSelect = document.getElementById('examChapterSelect');
  const examSearchInput = document.getElementById('examSearchInput');
  const examWordListEl = document.getElementById('examWordList');
  const examPaginationEl = document.getElementById('examPaginationBar');
  const examReviewBtn = document.getElementById('examReviewBtn');
  const examExportCsvBtn = document.getElementById('examExportCsvBtn');
  const examDeleteBookBtn = document.getElementById('examDeleteBookBtn');
  const statDailyHeaderEl = document.getElementById('statDailyHeader');

  // Study Workbench DOM refs
  const studyOverlay = document.getElementById('studyWorkbench');
  const studyBookLabel = document.getElementById('studyBookLabel');
  const studyModeDeck = document.getElementById('studyModeDeck');
  const studyDailyBadge = document.getElementById('studyDailyBadge');
  const studyConfigBtn = document.getElementById('studyConfigBtn');
  const studyCloseBtn = document.getElementById('studyCloseBtn');
  const studyProgressFill = document.getElementById('studyProgressFill');
  const studyStage = document.getElementById('studyStage');

  if (!shelfSection || !dictSection || !examBookSheet) return;

  function sendBg(payload) {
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

  let localAudio = null;
  let localSpeakSeq = 0;

  function stopLocalWordAudio() {
    localSpeakSeq += 1;
    if (typeof window.__luminaStopSpeech === 'function') {
      window.__luminaStopSpeech();
    }
    if (localAudio) {
      try {
        localAudio.pause();
        localAudio.src = '';
      } catch {
        // ignore
      }
      localAudio = null;
    }
    if (typeof speechSynthesis !== 'undefined') {
      try {
        speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
  }

  function speakWord(text, lang = 'en-US') {
    const clean = String(text || '').trim();
    if (!clean) return Promise.resolve();
    if (typeof window.__luminaSpeakText === 'function') {
      return Promise.resolve(window.__luminaSpeakText(clean, lang));
    }
    stopLocalWordAudio();
    const seq = localSpeakSeq;
    const isEnAccent = lang === 'en-GB' || lang === 'en-US';
    return new Promise((resolve) => {
      void sendBg({
        type: 'LUMINA_TTS',
        payload: { text: clean, lang, ...(isEnAccent ? { englishAccent: lang } : {}) },
      }).then((res) => {
        if (seq !== localSpeakSeq) {
          resolve();
          return;
        }
        const audioContent = res?.data?.audioContent;
        if (res && res.ok && audioContent && !res.data?.fallbackToSystemTts) {
          const rawMime = res.data.mimeType || 'audio/mpeg';
          const mime = rawMime === 'audio/mp3' ? 'audio/mpeg' : rawMime;
          const a = new Audio(`data:${mime};base64,${audioContent}`);
          localAudio = a;
          const done = () => {
            if (localAudio === a) localAudio = null;
            resolve();
          };
          a.onended = done;
          a.onerror = done;
          void a.play().catch(done);
        } else if (typeof speechSynthesis !== 'undefined') {
          try {
            speechSynthesis.cancel();
            const u = new SpeechSynthesisUtterance(clean);
            u.lang = lang;
            u.onend = () => resolve();
            u.onerror = () => resolve();
            speechSynthesis.speak(u);
          } catch {
            resolve();
          }
        } else {
          resolve();
        }
      });
    });
  }

  let activeExampleSpeakBtn = null;
  function createTtsSpeakerButton(text, lang, label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'exam-ex-btn';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const poly = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
    poly.setAttribute('points', '11 5 6 9 2 9 2 15 6 15 11 19 11 5');
    const p1 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p1.setAttribute('d', 'M15.54 8.46a5 5 0 0 1 0 7.07');
    const p2 = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p2.setAttribute('d', 'M19.07 4.93a10 10 0 0 1 0 14.14');
    svg.append(poly, p1, p2);
    btn.appendChild(svg);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (activeExampleSpeakBtn && activeExampleSpeakBtn !== btn) {
        activeExampleSpeakBtn.classList.remove('is-speaking');
      }
      activeExampleSpeakBtn = btn;
      btn.classList.add('is-speaking');
      void speakWord(text, lang).finally(() => {
        btn.classList.remove('is-speaking');
        if (activeExampleSpeakBtn === btn) activeExampleSpeakBtn = null;
      });
    });
    return btn;
  }

  function appendExampleSentenceItem(container, ex, itemClass = 'exam-ex-item', zhClass = 'exam-word-ex-zh') {
    if (!ex || (!ex.en && !ex.zh)) return;
    const item = document.createElement('div');
    item.className = itemClass;
    if (ex.en) {
      const enRow = document.createElement('div');
      enRow.className = 'exam-ex-row';
      const enText = document.createElement('div');
      enText.className = 'exam-ex-text';
      enText.textContent = ex.en;
      enRow.append(enText, createTtsSpeakerButton(ex.en, 'en-US', '朗读英文例句'));
      item.appendChild(enRow);
    }
    if (ex.zh) {
      const zhRow = document.createElement('div');
      zhRow.className = 'exam-ex-row';
      const zhText = document.createElement('div');
      zhText.className = `exam-ex-text ${zhClass}`;
      zhText.textContent = ex.zh;
      zhRow.append(zhText, createTtsSpeakerButton(ex.zh, 'zh-CN', '朗读中文例句'));
      item.appendChild(zhRow);
    }
    container.appendChild(item);
  }

  function decodeRow(word) {
    const row = offlineDict[word] || offlineDict[String(word || '').toLowerCase()];
    if (!Array.isArray(row)) {
      return {
        word,
        phonetic: '',
        translation: '',
        definition: '',
        pos: '',
        tag: '',
        collins: 0,
        oxford: 0,
        bnc: 0,
        frq: 0,
        exchange: '',
        etymologySummary: '',
        etymologyMnemonic: '',
        cognates: [],
        examples: [],
      };
    }
    const rawPh = String(row[0] || '').trim();
    return {
      word,
      phonetic: rawPh ? `/${rawPh.replace(/^\/+|\/+$/g, '')}/` : '',
      translation: String(row[1] || ''),
      definition: String(row[2] || ''),
      pos: String(row[3] || ''),
      tag: String(row[4] || ''),
      collins: Number(row[5] || 0),
      oxford: Number(row[6] || 0),
      bnc: Number(row[7] || 0),
      frq: Number(row[8] || 0),
      exchange: String(row[9] || ''),
      etymologySummary: String(row[10] || ''),
      etymologyMnemonic: String(row[11] || ''),
      cognates: Array.isArray(row[12]) ? row[12] : [],
      examples: Array.isArray(row[13]) ? row[13] : [],
    };
  }

  function parseTags(tagStr) {
    return String(tagStr || '')
      .split(/\s+/)
      .filter(Boolean)
      .map((t) => EXAM_TAG_LABELS[t.toLowerCase()] || t.toUpperCase());
  }

  function parseExchange(exStr) {
    const out = [];
    for (const part of String(exStr || '').split('/')) {
      const idx = part.indexOf(':');
      if (idx <= 0) continue;
      const code = part.slice(0, idx);
      const val = part.slice(idx + 1).trim();
      if (val && EXCHANGE_LABELS[code]) {
        out.push(`${EXCHANGE_LABELS[code]}: ${val}`);
      }
    }
    return out;
  }

  function savePrefs() {
    try {
      void chrome.storage.local.set({ [PREFS_KEY]: prefs });
    } catch {
      // ignore
    }
  }

  function saveCustomBooks() {
    try {
      void chrome.storage.local.set({ [CUSTOM_BOOKS_KEY]: customBooks });
    } catch {
      // ignore
    }
  }

  function saveBookProgress() {
    try {
      void chrome.storage.local.set({ [BOOK_PROGRESS_KEY]: bookProgress });
    } catch {
      // ignore
    }
  }

  function syncDailyStatsHeader() {
    if (statDailyHeaderEl) {
      statDailyHeaderEl.textContent = `今日背词 ${studyStats.completedToday}/${studyStats.dailyGoal}`;
    }
    if (studyDailyBadge) {
      const streakTxt = studyStats.streakDays > 0 ? ` · 连续 ${studyStats.streakDays} 天` : '';
      studyDailyBadge.textContent = `今日 ${studyStats.completedToday} / ${studyStats.dailyGoal}${streakTxt}`;
    }
  }

  function saveStudyStats() {
    syncDailyStatsHeader();
    try {
      void chrome.storage.local.set({ [STUDY_STATS_KEY]: studyStats });
    } catch {
      // ignore
    }
  }

  function recordCompletedStudyWord() {
    const today = todayKey();
    if (studyStats.date !== today) {
      const yest = new Date(Date.now() - 86400_000);
      const yKey = `${yest.getFullYear()}-${String(yest.getMonth() + 1).padStart(2, '0')}-${String(yest.getDate()).padStart(2, '0')}`;
      studyStats.streakDays = studyStats.lastActiveDate === yKey ? studyStats.streakDays : 0;
      studyStats.date = today;
      studyStats.completedToday = 0;
    }
    studyStats.completedToday += 1;
    if (studyStats.lastActiveDate !== today) {
      studyStats.streakDays = Math.max(1, studyStats.streakDays + 1);
      studyStats.lastActiveDate = today;
    }
    saveStudyStats();
  }

  function getProgress(bookId, word) {
    return bookProgress[`${bookId}:${word}`] || { status: 'new', reviewCount: 0, nextReviewAt: 0 };
  }

  function setWordStatus(bookId, word, status, grade) {
    const key = `${bookId}:${word}`;
    const prev = getProgress(bookId, word);
    const now = Date.now();
    let nextStatus = status || prev.status;
    let nextReviewAt = prev.nextReviewAt || 0;
    let reviewCount = prev.reviewCount || 0;
    if (grade) {
      reviewCount += 1;
      if (grade === 'again') {
        nextStatus = 'learning';
        nextReviewAt = now + 10 * 60 * 1000;
      } else if (grade === 'hard') {
        nextStatus = 'learning';
        nextReviewAt = now + 1 * 86400_000;
      } else if (grade === 'good') {
        const days = reviewCount <= 1 ? 4 : reviewCount === 2 ? 7 : 14;
        nextStatus = reviewCount >= 3 ? 'mastered' : 'learning';
        nextReviewAt = now + days * 86400_000;
      } else if (grade === 'easy') {
        nextStatus = 'mastered';
        nextReviewAt = now + 15 * 86400_000;
      }
    } else if (status === 'mastered') {
      nextReviewAt = now + 30 * 86400_000;
    } else if (status === 'new') {
      nextReviewAt = 0;
    }
    bookProgress[key] = { status: nextStatus, reviewCount, nextReviewAt };
    saveBookProgress();
  }

  function getAllBooks() {
    const personal = {
      id: 'my-favorites',
      name: '我的生词本',
      category: 'personal',
      description: '网页划词与双语阅读中收藏的个人生词本（支持自动补全、标签与 Anki 导出）',
      isPersonal: true,
      words: [],
    };
    return [personal, ...presetBooks, ...customBooks];
  }

  function findBook(bookId) {
    return getAllBooks().find((b) => b.id === bookId) || getAllBooks()[0];
  }

  function getBookMasteredCount(book) {
    let mastered = 0;
    let learning = 0;
    for (const item of book.words) {
      const w = Array.isArray(item) ? item[0] : item;
      const p = bookProgress[`${book.id}:${w}`];
      if (p?.status === 'mastered') mastered += 1;
      else if (p?.status === 'learning') learning += 1;
    }
    return { mastered, learning };
  }

  function applyFoldUI() {
    const f = prefs.folded || DEFAULT_PREFS.folded;
    shelfBody.hidden = Boolean(f.shelf);
    shelfToggleBtn.textContent = f.shelf ? '展开词书架' : '折叠';
    shelfToggleBtn.setAttribute('aria-expanded', String(!f.shelf));

    dictBody.hidden = Boolean(f.dict);
    dictToggleBtn.textContent = f.dict ? '展开查词' : '折叠';
    dictToggleBtn.setAttribute('aria-expanded', String(!f.dict));

    examBookBody.hidden = Boolean(f.list);
    examBookToggleBtn.textContent = f.list ? '展开词表' : '折叠';
    examBookToggleBtn.setAttribute('aria-expanded', String(!f.list));
  }

  function renderCategoryTabs() {
    categoryTabsEl.textContent = '';
    for (const cat of CATEGORY_META) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `seg-btn${prefs.activeCategory === cat.id ? ' active' : ''}`;
      btn.textContent = cat.label;
      btn.addEventListener('click', () => {
        prefs.activeCategory = cat.id;
        savePrefs();
        renderCategoryTabs();
        renderBookShelf();
      });
      categoryTabsEl.appendChild(btn);
    }
  }

  function renderBookShelf() {
    bookGridEl.textContent = '';
    const all = getAllBooks();
    const visible =
      prefs.activeCategory === 'all' ? all : all.filter((b) => b.category === prefs.activeCategory);

    for (const book of visible) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `book-card${prefs.activeBookId === book.id ? ' active' : ''}`;

      const top = document.createElement('div');
      top.className = 'book-card-top';
      const title = document.createElement('span');
      title.className = 'book-card-name';
      title.textContent = book.name;
      const badge = document.createElement('span');
      badge.className = 'book-card-count';
      if (book.isPersonal) {
        const personalTotal = document.getElementById('statTotal')?.textContent || '0';
        badge.textContent = `${personalTotal} 词`;
      } else {
        badge.textContent = `${book.words.length.toLocaleString()} 词`;
      }
      top.append(title, badge);

      const desc = document.createElement('p');
      desc.className = 'book-card-desc';
      desc.textContent = book.description || '离线词书';

      card.append(top, desc);

      if (!book.isPersonal && book.words.length > 0) {
        const { mastered } = getBookMasteredCount(book);
        const pct = Math.min(100, Math.round((mastered / book.words.length) * 100));
        const progWrap = document.createElement('div');
        progWrap.className = 'book-prog-row';
        const barTrack = document.createElement('div');
        barTrack.className = 'book-prog-track';
        const barFill = document.createElement('div');
        barFill.className = 'book-prog-fill';
        barFill.style.width = `${pct}%`;
        barTrack.appendChild(barFill);
        const progLabel = document.createElement('span');
        progLabel.className = 'book-prog-label';
        progLabel.textContent = `已掌握 ${mastered}`;
        progWrap.append(barTrack, progLabel);
        card.appendChild(progWrap);
      }

      card.addEventListener('click', () => {
        prefs.activeBookId = book.id;
        bookFilter = 'all';
        bookChapter = 'all';
        bookSearch = '';
        bookPage = 1;
        if (examSearchInput) examSearchInput.value = '';
        savePrefs();
        renderBookShelf();
        renderActiveBookView();
      });

      bookGridEl.appendChild(card);
    }
  }

  function addWordToFavorites(word) {
    const rec = decodeRow(word);
    const firstZh = rec.translation.split('\n')[0] || rec.definition.split('\n')[0] || '';
    const firstEx = rec.examples?.[0];
    void sendBg({
      type: 'LUMINA_VOCAB_TOGGLE',
      payload: {
        word: rec.word,
        translation: firstZh,
        phoneticUs: rec.phonetic,
        phoneticUk: rec.phonetic,
        contextSentence: firstEx?.en || '',
        contextSentenceZh: firstEx?.zh || '',
        etymologySummary: rec.etymologySummary || '',
        etymologyMnemonic: rec.etymologyMnemonic || '',
        sourceTitle: '离线 ECDICT 词库',
      },
    }).then((res) => {
      const whisper = document.getElementById('statusWhisper');
      if (whisper) {
        whisper.textContent = res?.ok ? `· 已加入我的生词本：${rec.word}` : `· 操作完成`;
        whisper.hidden = false;
      }
      renderBookShelf();
    });
  }

  function renderDictDetail(word, matchedViaLemma, inflectedFrom) {
    dictDetailEl.textContent = '';
    if (!word) {
      dictDetailEl.hidden = true;
      return;
    }
    const rec = decodeRow(word);
    dictDetailEl.hidden = false;

    const head = document.createElement('div');
    head.className = 'dict-detail-head';

    const left = document.createElement('div');
    const wEl = document.createElement('strong');
    wEl.className = 'dict-detail-word';
    wEl.textContent = rec.word;
    left.appendChild(wEl);

    if (rec.phonetic) {
      const ph = document.createElement('span');
      ph.className = 'dict-detail-ipa';
      ph.textContent = rec.phonetic;
      left.appendChild(ph);
    }
    if (matchedViaLemma && inflectedFrom) {
      const lm = document.createElement('span');
      lm.className = 'dict-lemma-chip';
      lm.textContent = `由 ${inflectedFrom} 还原`;
      left.appendChild(lm);
    }

    const actions = document.createElement('div');
    actions.className = 'dict-detail-actions';

    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'lg-btn-glass compact-btn';
    speakBtn.textContent = '发音';
    speakBtn.addEventListener('click', () => speakWord(rec.word));

    const favBtn = document.createElement('button');
    favBtn.type = 'button';
    favBtn.className = 'lg-btn-primary compact-btn';
    favBtn.textContent = '+ 收藏生词本';
    favBtn.addEventListener('click', () => addWordToFavorites(rec.word));

    actions.append(speakBtn, favBtn);

    const activeCustom = customBooks.find((b) => b.id === prefs.activeBookId);
    if (activeCustom) {
      const addCustomBtn = document.createElement('button');
      addCustomBtn.type = 'button';
      addCustomBtn.className = 'lg-btn-glass compact-btn';
      addCustomBtn.textContent = `+ 加入「${activeCustom.name}」`;
      addCustomBtn.addEventListener('click', () => {
        const exists = activeCustom.words.some((x) => (Array.isArray(x) ? x[0] : x) === rec.word);
        if (!exists) {
          activeCustom.words.unshift([rec.word, '词典收藏']);
          saveCustomBooks();
          renderBookShelf();
          renderActiveBookView();
        }
      });
      actions.appendChild(addCustomBtn);
    }

    head.append(left, actions);
    dictDetailEl.appendChild(head);

    const metaRow = document.createElement('div');
    metaRow.className = 'dict-meta-row';
    const metaParts = [];
    const tags = parseTags(rec.tag);
    if (tags.length > 0) metaParts.push({ cls: 'dict-tag', txt: tags.join(' / ') });
    if (rec.oxford) metaParts.push({ cls: 'dict-tag oxford', txt: 'Oxford 3000' });
    if (rec.collins > 0) metaParts.push({ cls: 'dict-tag collins', txt: `Collins ${'★'.repeat(Math.min(5, rec.collins))}` });
    if (rec.bnc > 0) metaParts.push({ cls: 'dict-tag subtle', txt: `BNC #${rec.bnc}` });
    if (rec.frq > 0) metaParts.push({ cls: 'dict-tag subtle', txt: `COCA #${rec.frq}` });
    metaParts.forEach((p, idx) => {
      if (idx > 0) {
        const dot = document.createElement('span');
        dot.textContent = '·';
        metaRow.appendChild(dot);
      }
      const sp = document.createElement('span');
      sp.className = p.cls;
      sp.textContent = p.txt;
      metaRow.appendChild(sp);
    });
    if (metaRow.childNodes.length > 0) dictDetailEl.appendChild(metaRow);

    if (rec.translation) {
      const zh = document.createElement('div');
      zh.className = 'dict-trans';
      zh.textContent = rec.translation;
      dictDetailEl.appendChild(zh);
    }

    if (rec.definition) {
      const en = document.createElement('div');
      en.className = 'dict-def';
      en.textContent = rec.definition;
      dictDetailEl.appendChild(en);
    }

    const forms = parseExchange(rec.exchange);
    if (forms.length > 0) {
      const exch = document.createElement('div');
      exch.className = 'dict-exchange';
      exch.textContent = `词形变化：${forms.join(' · ')}`;
      dictDetailEl.appendChild(exch);
    }

    if (rec.etymologySummary || rec.etymologyMnemonic) {
      const etym = document.createElement('div');
      etym.className = 'dict-etym';
      etym.textContent = [rec.etymologySummary, rec.etymologyMnemonic].filter(Boolean).join(' · ');
      dictDetailEl.appendChild(etym);
    }

    if (rec.examples && rec.examples.length > 0) {
      const exWrap = document.createElement('div');
      exWrap.className = 'dict-examples';
      for (const ex of rec.examples.slice(0, 2)) {
        appendExampleSentenceItem(exWrap, ex, 'dict-example-item', 'dict-example-zh');
      }
      if (exWrap.childNodes.length > 0) dictDetailEl.appendChild(exWrap);
    }

    const belongs = wordToBooks.get(rec.word) || [];
    if (belongs.length > 0) {
      const bRow = document.createElement('div');
      bRow.className = 'dict-books-row';
      bRow.textContent = `收录词书：${belongs.map((b) => b.name).join(' · ')}`;
      dictDetailEl.appendChild(bRow);
    }
  }

  function runOfflineDictSearch(rawQuery) {
    dictResultsEl.textContent = '';
    const q = String(rawQuery || '').trim().toLowerCase();
    if (!q || !loaded) {
      dictDetailEl.hidden = true;
      return;
    }

    const results = [];
    const seen = new Set();
    const isAscii = /^[a-z0-9\s'-]+$/i.test(q);

    if (isAscii) {
      if (offlineDict[q]) {
        results.push({ word: q, matchedViaLemma: false });
        seen.add(q);
      }
      const lemma = offlineLemmas[q];
      if (lemma && offlineDict[lemma] && !seen.has(lemma)) {
        results.unshift({ word: lemma, matchedViaLemma: true, inflectedFrom: q });
        seen.add(lemma);
      }
      let lo = 0;
      let hi = dictKeys.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (dictKeys[mid] < q) lo = mid + 1;
        else hi = mid;
      }
      for (let i = lo; i < dictKeys.length && results.length < 12; i++) {
        const k = dictKeys[i];
        if (!k.startsWith(q)) break;
        if (!seen.has(k)) {
          seen.add(k);
          results.push({ word: k, matchedViaLemma: false });
        }
      }
    } else {
      for (let i = 0; i < dictKeys.length && results.length < 12; i++) {
        const k = dictKeys[i];
        const row = offlineDict[k];
        if (row && String(row[1] || '').includes(q)) {
          results.push({ word: k, matchedViaLemma: false });
        }
      }
    }

    if (results.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dict-empty';
      empty.textContent = `离线核心词库中未找到「${rawQuery.trim()}」`;
      dictResultsEl.appendChild(empty);
      dictDetailEl.hidden = true;
      return;
    }

    for (const item of results) {
      const rec = decodeRow(item.word);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dict-result-pill';
      const wSpan = document.createElement('strong');
      wSpan.textContent = rec.word;
      const mSpan = document.createElement('span');
      mSpan.className = 'dict-result-zh';
      mSpan.textContent = (rec.translation.split('\n')[0] || '').slice(0, 26);
      btn.append(wSpan, mSpan);
      btn.addEventListener('click', () => {
        renderDictDetail(item.word, item.matchedViaLemma, item.inflectedFrom);
      });
      dictResultsEl.appendChild(btn);
    }

    const first = results[0];
    renderDictDetail(first.word, first.matchedViaLemma, first.inflectedFrom);
  }

  function getFilteredExamWords(book) {
    const now = Date.now();
    const q = bookSearch.trim().toLowerCase();
    const out = [];
    for (const item of book.words) {
      const word = Array.isArray(item) ? item[0] : item;
      const chapter = Array.isArray(item) ? item[1] || '' : '';
      if (bookChapter !== 'all' && chapter !== bookChapter) continue;
      const prog = getProgress(book.id, word);
      if (bookFilter === 'new' && prog.status !== 'new') continue;
      if (bookFilter === 'mastered' && prog.status !== 'mastered') continue;
      if (bookFilter === 'due' && !(prog.status !== 'mastered' && (prog.nextReviewAt || 0) <= now)) continue;
      if (q) {
        const rec = decodeRow(word);
        if (
          !word.toLowerCase().includes(q) &&
          !rec.translation.toLowerCase().includes(q) &&
          !chapter.toLowerCase().includes(q)
        ) {
          continue;
        }
      }
      out.push({ word, chapter, prog });
    }
    return out;
  }

  function renderActiveBookView() {
    const book = findBook(prefs.activeBookId);
    if (!book || book.isPersonal) {
      if (personalSheet) personalSheet.hidden = false;
      examBookSheet.hidden = true;
      return;
    }

    if (personalSheet) personalSheet.hidden = true;
    examBookSheet.hidden = false;

    examBookTitleEl.textContent = book.name;
    examBookDescEl.textContent = book.description || '离线词书';

    const { mastered, learning } = getBookMasteredCount(book);
    examBookStatsEl.textContent = `共 ${book.words.length.toLocaleString()} 词 · 已掌握 ${mastered} · 学习中 ${learning}`;
    examDeleteBookBtn.hidden = !book.isCustom;

    // Build chapter options
    const chapters = [];
    const chapSet = new Set();
    for (const item of book.words) {
      const ch = Array.isArray(item) ? item[1] : '';
      if (ch && !chapSet.has(ch)) {
        chapSet.add(ch);
        chapters.push(ch);
      }
    }
    examChapterSelect.textContent = '';
    const allChOpt = document.createElement('option');
    allChOpt.value = 'all';
    allChOpt.textContent = chapters.length > 0 ? `全部章节 (${chapters.length})` : '全部词汇';
    examChapterSelect.appendChild(allChOpt);
    for (const ch of chapters) {
      const opt = document.createElement('option');
      opt.value = ch;
      opt.textContent = ch;
      examChapterSelect.appendChild(opt);
    }
    if (!chapSet.has(bookChapter)) bookChapter = 'all';
    examChapterSelect.value = bookChapter;
    examChapterSelect.hidden = chapters.length === 0;

    for (const btn of examFilterTabs.querySelectorAll('.seg-btn')) {
      const active = btn.dataset.bfilter === bookFilter;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    }

    const filtered = getFilteredExamWords(book);
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (bookPage > totalPages) bookPage = totalPages;
    const start = (bookPage - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    examWordListEl.textContent = '';
    if (pageItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'dict-empty';
      empty.textContent = '当前筛选条件下暂无词汇';
      examWordListEl.appendChild(empty);
    } else {
      for (const item of pageItems) {
        const rec = decodeRow(item.word);
        const card = document.createElement('article');
        card.className = `exam-word-row${item.prog.status === 'mastered' ? ' mastered' : ''}`;

        const header = document.createElement('div');
        header.className = 'exam-word-header';

        const topLine = document.createElement('div');
        topLine.className = 'exam-word-top';

        const wordStrong = document.createElement('strong');
        wordStrong.className = 'exam-word-text';
        wordStrong.textContent = rec.word;
        topLine.appendChild(wordStrong);

        const audioBtn = document.createElement('button');
        audioBtn.type = 'button';
        audioBtn.className = 'ipa-btn';
        audioBtn.textContent = rec.phonetic ? `美 ${rec.phonetic}` : '朗读';
        audioBtn.title = '点击朗读美式发音';
        audioBtn.addEventListener('click', () => speakWord(rec.word));
        topLine.appendChild(audioBtn);

        const right = document.createElement('div');
        right.className = 'exam-word-actions';

        const hasExtra = Boolean(rec.etymologySummary || rec.etymologyMnemonic || (rec.examples && rec.examples.length > 0));
        const extraBox = document.createElement('div');
        extraBox.className = 'exam-word-extra';
        extraBox.hidden = true;

        if (hasExtra) {
          const toggleExtraBtn = document.createElement('button');
          toggleExtraBtn.type = 'button';
          toggleExtraBtn.className = 'quiet-action';
          toggleExtraBtn.textContent = '展开词根例句';
          toggleExtraBtn.addEventListener('click', () => {
            extraBox.hidden = !extraBox.hidden;
            toggleExtraBtn.textContent = extraBox.hidden ? '展开词根例句' : '收起详情';
          });
          right.appendChild(toggleExtraBtn);
        }

        const masterBtn = document.createElement('button');
        masterBtn.type = 'button';
        masterBtn.className = `quiet-action${item.prog.status === 'mastered' ? ' is-mastered' : ''}`;
        masterBtn.textContent = item.prog.status === 'mastered' ? '已掌握' : '标为掌握';
        masterBtn.addEventListener('click', () => {
          setWordStatus(book.id, rec.word, item.prog.status === 'mastered' ? 'new' : 'mastered');
          renderBookShelf();
          renderActiveBookView();
        });

        const favBtn = document.createElement('button');
        favBtn.type = 'button';
        favBtn.className = 'quiet-action';
        favBtn.textContent = '+ 生词本';
        favBtn.addEventListener('click', () => addWordToFavorites(rec.word));

        right.append(masterBtn, favBtn);
        header.append(topLine, right);
        card.appendChild(header);

        // Quiet single-line metadata (no pills)
        const metaPieces = [];
        if (item.prog.status === 'mastered') metaPieces.push('已掌握');
        else if (item.prog.status === 'learning') metaPieces.push('复习中');
        else metaPieces.push('新词');
        if (item.chapter) metaPieces.push(item.chapter);
        if (rec.collins > 0) metaPieces.push(`柯林斯 ${'★'.repeat(Math.min(5, rec.collins))}`);
        if (rec.bnc > 0) metaPieces.push(`BNC #${rec.bnc}`);
        if (metaPieces.length > 0) {
          const metaEl = document.createElement('div');
          metaEl.className = 'exam-word-meta';
          metaEl.textContent = metaPieces.join(' · ');
          card.appendChild(metaEl);
        }

        const meaning = document.createElement('div');
        meaning.className = 'exam-word-meaning';
        meaning.textContent =
          rec.translation.replace(/\n+/g, '；') || rec.definition.replace(/\n+/g, '; ') || '（点击查词查看完整释义）';
        card.appendChild(meaning);

        if (hasExtra) {
          if (rec.etymologySummary || rec.etymologyMnemonic) {
            const etymEl = document.createElement('div');
            etymEl.className = 'exam-word-etym';
            etymEl.textContent = [
              rec.etymologySummary ? `构词：${rec.etymologySummary}` : '',
              rec.etymologyMnemonic ? `助记：${rec.etymologyMnemonic}` : '',
            ]
              .filter(Boolean)
              .join(' ｜ ');
            extraBox.appendChild(etymEl);
          }
          if (rec.examples && rec.examples.length > 0) {
            const validExamples = rec.examples.filter((ex) => ex && (ex.en || ex.zh)).slice(0, 2);
            if (validExamples.length > 0) {
              const exEl = document.createElement('div');
              exEl.className = 'exam-word-ex';
              for (const ex of validExamples) {
                appendExampleSentenceItem(exEl, ex, 'exam-ex-item', 'exam-word-ex-zh');
              }
              extraBox.appendChild(exEl);
            }
          }
          card.appendChild(extraBox);
        }

        examWordListEl.appendChild(card);
      }
    }

    // Pagination bar
    examPaginationEl.textContent = '';
    const info = document.createElement('span');
    info.className = 'pag-info';
    info.textContent = `第 ${bookPage} / ${totalPages} 页 · 共 ${filtered.length.toLocaleString()} 词`;

    const nav = document.createElement('div');
    nav.className = 'pag-btns';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'lg-btn-glass compact-btn';
    prevBtn.textContent = '上一页';
    prevBtn.disabled = bookPage <= 1;
    prevBtn.addEventListener('click', () => {
      bookPage = Math.max(1, bookPage - 1);
      renderActiveBookView();
    });

    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'lg-btn-glass compact-btn';
    nextBtn.textContent = '下一页';
    nextBtn.disabled = bookPage >= totalPages;
    nextBtn.addEventListener('click', () => {
      bookPage = Math.min(totalPages, bookPage + 1);
      renderActiveBookView();
    });

    nav.append(prevBtn, nextBtn);
    examPaginationEl.append(info, nav);
  }

  // =========================================================================
  // Full-Screen 4-Mode Warm Ivory Study Workbench (Personal + All Offline Books)
  // =========================================================================
  const studyState = {
    open: false,
    phase: 'setup', // 'setup' | 'studying' | 'summary'
    bookId: 'my-favorites',
    chapter: 'all',
    scope: 'due', // 'due' | 'new' | 'learning' | 'random'
    batchCount: 20,
    mode: 'flashcard', // 'flashcard' | 'quiz' | 'spelling' | 'cloze'
    queue: [], // [{ word, id, chapter, rec, isRetry, attemptedWrong }]
    index: 0,
    completedUnique: 0,
    firstTryCorrect: 0,
    mistakes: [],
    // per-card state
    flipped: false,
    quizOptions: [],
    quizPickedIdx: -1,
    spellInput: '',
    spellHintLen: 0,
    spellChecked: false,
    spellOk: false,
    clozeShowZh: false,
  };

  function getBookChapters(bookId) {
    const book = findBook(bookId);
    if (!book || book.isPersonal) return [];
    const list = [];
    const seen = new Set();
    for (const item of book.words || []) {
      const ch = Array.isArray(item) ? item[1] : '';
      if (ch && !seen.has(ch)) {
        seen.add(ch);
        list.push(ch);
      }
    }
    return list;
  }

  function buildUnifiedPool(bookId, chapter, scope) {
    const now = Date.now();
    const book = findBook(bookId);
    if (!book) return [];

    let rawItems = [];
    if (book.isPersonal) {
      const personalEntries =
        (window.__luminaPersonalVocab && typeof window.__luminaPersonalVocab.getEntries === 'function'
          ? window.__luminaPersonalVocab.getEntries()
          : []) || [];
      rawItems = personalEntries.map((e) => {
        const base = decodeRow(e.word);
        return {
          id: e.id || e.word,
          word: e.word,
          chapter: '',
          status: e.status || 'new',
          nextReviewAt: e.nextReviewAt || 0,
          rec: {
            ...base,
            word: e.word,
            phonetic: e.phoneticUs || e.phoneticUk || base.phonetic,
            translation: e.translation || base.translation,
            etymologySummary: e.etymologySummary || base.etymologySummary,
            etymologyMnemonic: e.etymologyMnemonic || base.etymologyMnemonic,
            examples:
              e.contextSentence
                ? [{ en: e.contextSentence, zh: e.contextSentenceZh || '' }, ...(base.examples || [])]
                : base.examples || [],
          },
        };
      });
    } else {
      for (const item of book.words || []) {
        const w = Array.isArray(item) ? item[0] : item;
        const ch = Array.isArray(item) ? item[1] || '' : '';
        if (chapter !== 'all' && ch !== chapter) continue;
        const prog = getProgress(book.id, w);
        rawItems.push({
          id: w,
          word: w,
          chapter: ch,
          status: prog.status || 'new',
          nextReviewAt: prog.nextReviewAt || 0,
          rec: null,
        });
      }
    }

    let filtered = rawItems;
    if (scope === 'due') {
      filtered = rawItems.filter((x) => x.status !== 'mastered' && (x.nextReviewAt || 0) <= now);
      if (filtered.length === 0) {
        filtered = rawItems.filter((x) => x.status !== 'mastered');
      }
    } else if (scope === 'new') {
      filtered = rawItems.filter((x) => x.status === 'new');
    } else if (scope === 'learning') {
      filtered = rawItems.filter((x) => x.status === 'learning');
    } else if (scope === 'random') {
      filtered = rawItems.slice();
      for (let i = filtered.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = filtered[i];
        filtered[i] = filtered[j];
        filtered[j] = tmp;
      }
    }
    return filtered;
  }

  function briefMeaning(rec) {
    const raw = (rec.translation || rec.definition || '').trim();
    if (!raw) return '暂无中文释义';
    const first = raw.split(/\n+/)[0] || raw;
    return first.length > 54 ? `${first.slice(0, 54)}…` : first;
  }

  function buildQuizOptionsForItem(currentItem, allPool) {
    const correctMeaning = briefMeaning(currentItem.rec);
    const distractors = [];
    const usedWords = new Set([currentItem.word.toLowerCase()]);
    const usedTexts = new Set([correctMeaning]);

    const candidates = allPool.slice();
    for (let i = candidates.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = candidates[i];
      candidates[i] = candidates[j];
      candidates[j] = tmp;
    }

    for (const c of candidates) {
      if (distractors.length >= 3) break;
      const wLower = c.word.toLowerCase();
      if (usedWords.has(wLower)) continue;
      const rec = c.rec || decodeRow(c.word);
      const m = briefMeaning(rec);
      if (!m || m === '暂无中文释义' || usedTexts.has(m)) continue;
      usedWords.add(wLower);
      usedTexts.add(m);
      distractors.push({ word: c.word, meaning: m, correct: false });
    }

    // Fallback from offline core dict if book is small
    if (distractors.length < 3 && dictKeys.length > 10) {
      let guard = 0;
      while (distractors.length < 3 && guard < 60) {
        guard += 1;
        const rk = dictKeys[Math.floor(Math.random() * dictKeys.length)];
        if (usedWords.has(rk)) continue;
        const rec = decodeRow(rk);
        const m = briefMeaning(rec);
        if (!m || m === '暂无中文释义' || usedTexts.has(m)) continue;
        usedWords.add(rk);
        usedTexts.add(m);
        distractors.push({ word: rk, meaning: m, correct: false });
      }
    }

    const opts = [{ word: currentItem.word, meaning: correctMeaning, correct: true }, ...distractors];
    for (let i = opts.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = opts[i];
      opts[i] = opts[j];
      opts[j] = tmp;
    }
    return opts;
  }

  function getClozeSentence(rec) {
    const stored = rec.examples?.[0];
    if (stored && stored.en) {
      return { en: stored.en, zh: stored.zh || briefMeaning(rec) };
    }
    const w = rec.word;
    const pos = (rec.pos || '').toLowerCase();
    if (pos.includes('v')) {
      return {
        en: `The team decided to ${w} the plan before the quarterly review.`,
        zh: briefMeaning(rec),
      };
    }
    if (pos.includes('adj') || pos.includes('a.')) {
      return {
        en: `Her explanation was remarkably ${w} throughout the discussion.`,
        zh: briefMeaning(rec),
      };
    }
    return {
      en: `Understanding the concept of ${w} is essential for this topic.`,
      zh: briefMeaning(rec),
    };
  }

  function maskWordInCloze(sentence, word) {
    const esc = String(word || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${esc}\\b`, 'gi');
    const blank = '_'.repeat(Math.max(5, Math.min(14, String(word || '').length)));
    if (re.test(sentence)) return sentence.replace(re, blank);
    return `${sentence} (${blank})`;
  }

  function prepareCardState() {
    const item = studyState.queue[studyState.index];
    if (!item) return;
    if (!item.rec) item.rec = decodeRow(item.word);
    studyState.flipped = false;
    studyState.quizPickedIdx = -1;
    studyState.spellInput = '';
    studyState.spellHintLen = 0;
    studyState.spellChecked = false;
    studyState.spellOk = false;
    studyState.clozeShowZh = false;
    if (studyState.mode === 'quiz') {
      studyState.quizOptions = buildQuizOptionsForItem(item, studyState.queue);
    }
    speakWord(item.word);
  }

  async function persistStudyGrade(item, grade) {
    const book = findBook(studyState.bookId);
    if (!book) return;
    if (book.isPersonal && window.__luminaPersonalVocab?.gradeWord) {
      await window.__luminaPersonalVocab.gradeWord(item.id || item.word, grade);
    } else {
      setWordStatus(book.id, item.word, null, grade);
    }
  }

  async function completeCurrentStudyCard(grade, wasWrong) {
    const item = studyState.queue[studyState.index];
    if (!item) return;

    await persistStudyGrade(item, grade);

    if (wasWrong || grade === 'again') {
      item.attemptedWrong = true;
      if (!studyState.mistakes.some((m) => m.word.toLowerCase() === item.word.toLowerCase())) {
        studyState.mistakes.push(item);
      }
      // Re-queue 2-3 positions ahead for mistake reinforcement loop
      const insertAt = Math.min(studyState.queue.length, studyState.index + 3);
      studyState.queue.splice(insertAt, 0, {
        ...item,
        isRetry: true,
      });
    } else {
      if (!item.isRetry) {
        studyState.completedUnique += 1;
        if (!item.attemptedWrong) studyState.firstTryCorrect += 1;
        recordCompletedStudyWord();
      }
    }

    if (studyState.index + 1 >= studyState.queue.length) {
      studyState.phase = 'summary';
      renderBookShelf();
      renderActiveBookView();
      renderStudyWorkbench();
      return;
    }

    studyState.index += 1;
    prepareCardState();
    renderStudyWorkbench();
  }

  function startStudySession() {
    const pool = buildUnifiedPool(studyState.bookId, studyState.chapter, studyState.scope);
    const limit = Math.max(5, Math.min(200, Number(studyState.batchCount) || 20));
    const slice = pool.slice(0, limit).map((x) => ({
      ...x,
      rec: x.rec || decodeRow(x.word),
      isRetry: false,
      attemptedWrong: false,
    }));
    if (slice.length === 0) return;

    studyState.queue = slice;
    studyState.index = 0;
    studyState.completedUnique = 0;
    studyState.firstTryCorrect = 0;
    studyState.mistakes = [];
    studyState.phase = 'studying';
    prepareCardState();
    renderStudyWorkbench();
  }

  function renderStudySetup(card) {
    const title = document.createElement('h2');
    title.className = 'study-setup-title';
    title.textContent = '配置本次背词任务';
    const sub = document.createElement('p');
    sub.className = 'study-setup-sub';
    sub.textContent = '自选词书、章节、词汇范围与本组背词数量，随时切换 4 种专业背词模式';
    card.append(title, sub);

    // 1. Wordbook selector
    const bookField = document.createElement('div');
    bookField.className = 'study-field';
    const bookLabel = document.createElement('div');
    bookLabel.className = 'study-field-label';
    bookLabel.textContent = '目标词书';
    const bookSelect = document.createElement('select');
    bookSelect.className = 'study-select';
    for (const b of getAllBooks()) {
      const opt = document.createElement('option');
      opt.value = b.id;
      const cnt = b.isPersonal
        ? (window.__luminaPersonalVocab?.getEntries?.()?.length || 0)
        : (b.words?.length || 0);
      opt.textContent = `${b.name} (${cnt.toLocaleString()} 词)`;
      bookSelect.appendChild(opt);
    }
    bookSelect.value = studyState.bookId;
    bookSelect.addEventListener('change', () => {
      studyState.bookId = bookSelect.value;
      studyState.chapter = 'all';
      renderStudyWorkbench();
    });
    bookField.append(bookLabel, bookSelect);
    card.appendChild(bookField);

    // 2. Chapter selector (if applicable)
    const chapters = getBookChapters(studyState.bookId);
    if (chapters.length > 0) {
      const chField = document.createElement('div');
      chField.className = 'study-field';
      const chLabel = document.createElement('div');
      chLabel.className = 'study-field-label';
      chLabel.textContent = '章节 / 主题范围';
      const chSelect = document.createElement('select');
      chSelect.className = 'study-select';
      const allOpt = document.createElement('option');
      allOpt.value = 'all';
      allOpt.textContent = `全部章节 (${chapters.length} 章)`;
      chSelect.appendChild(allOpt);
      for (const ch of chapters) {
        const opt = document.createElement('option');
        opt.value = ch;
        opt.textContent = ch;
        chSelect.appendChild(opt);
      }
      chSelect.value = studyState.chapter;
      chSelect.addEventListener('change', () => {
        studyState.chapter = chSelect.value;
        renderStudyWorkbench();
      });
      chField.append(chLabel, chSelect);
      card.appendChild(chField);
    }

    // 3. Scope selector with live available count
    const pool = buildUnifiedPool(studyState.bookId, studyState.chapter, studyState.scope);
    const scopeField = document.createElement('div');
    scopeField.className = 'study-field';
    const scopeLabel = document.createElement('div');
    scopeLabel.className = 'study-field-label';
    const scopeTitleSpan = document.createElement('span');
    scopeTitleSpan.textContent = '词汇范围';
    const availSpan = document.createElement('span');
    availSpan.style.color = 'var(--accent)';
    availSpan.textContent = `当前范围内可用 ${pool.length.toLocaleString()} 词`;
    scopeLabel.append(scopeTitleSpan, availSpan);

    const scopeGrid = document.createElement('div');
    scopeGrid.className = 'study-choice-grid cols-4';
    const scopeOptions = [
      { id: 'due', label: '待背优先', sub: '到期复习+新词' },
      { id: 'new', label: '仅背新词', sub: '未学词条' },
      { id: 'learning', label: '复习巩固', sub: '学习中词条' },
      { id: 'random', label: '随机抽测', sub: '打乱顺序' },
    ];
    for (const s of scopeOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `study-choice-btn${studyState.scope === s.id ? ' active' : ''}`;
      btn.appendChild(document.createTextNode(s.label));
      const subEl = document.createElement('span');
      subEl.className = 'study-choice-sub';
      subEl.textContent = s.sub;
      btn.appendChild(subEl);
      btn.addEventListener('click', () => {
        studyState.scope = s.id;
        renderStudyWorkbench();
      });
      scopeGrid.appendChild(btn);
    }
    scopeField.append(scopeLabel, scopeGrid);
    card.appendChild(scopeField);

    // 4. Batch Word Count (presets 10/20/30/50/100 + custom 5-200)
    const countField = document.createElement('div');
    countField.className = 'study-field';
    const countLabel = document.createElement('div');
    countLabel.className = 'study-field-label';
    countLabel.textContent = '本组背词数量（5–200）';
    const countRow = document.createElement('div');
    countRow.className = 'study-count-row';
    for (const n of [10, 20, 30, 50, 100]) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `study-count-chip${studyState.batchCount === n ? ' active' : ''}`;
      chip.textContent = `${n} 词`;
      chip.addEventListener('click', () => {
        studyState.batchCount = n;
        renderStudyWorkbench();
      });
      countRow.appendChild(chip);
    }
    const customInput = document.createElement('input');
    customInput.type = 'number';
    customInput.min = '5';
    customInput.max = '200';
    customInput.value = String(studyState.batchCount);
    customInput.className = 'study-count-input';
    customInput.setAttribute('aria-label', '自定义本组背词数量');
    customInput.addEventListener('change', () => {
      const v = Math.max(5, Math.min(200, Number(customInput.value) || 20));
      studyState.batchCount = v;
      renderStudyWorkbench();
    });
    countRow.appendChild(customInput);
    countField.append(countLabel, countRow);
    card.appendChild(countField);

    // 5. Initial Study Mode + Daily Goal
    const modeField = document.createElement('div');
    modeField.className = 'study-field';
    const modeLabel = document.createElement('div');
    modeLabel.className = 'study-field-label';
    modeLabel.textContent = '初始背词模式（背词中途也可随时一键切换）';
    const modeGrid = document.createElement('div');
    modeGrid.className = 'study-choice-grid';
    const modeOptions = [
      { id: 'flashcard', label: '看词回忆闪卡', sub: '自动朗读 · 翻面看词根例句' },
      { id: 'quiz', label: '四选一词义速测', sub: '快速点选 · 错词自动回炉' },
      { id: 'spelling', label: '听音拼写默写', sub: '逐字母纠错 · Tab 字母提示' },
      { id: 'cloze', label: '语境例句完形填空', sub: '真实句中回想并拼写' },
    ];
    for (const m of modeOptions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `study-choice-btn${studyState.mode === m.id ? ' active' : ''}`;
      btn.appendChild(document.createTextNode(m.label));
      const subEl = document.createElement('span');
      subEl.className = 'study-choice-sub';
      subEl.textContent = m.sub;
      btn.appendChild(subEl);
      btn.addEventListener('click', () => {
        studyState.mode = m.id;
        renderStudyWorkbench();
      });
      modeGrid.appendChild(btn);
    }
    modeField.append(modeLabel, modeGrid);
    card.appendChild(modeField);

    // Daily goal strip
    const goalField = document.createElement('div');
    goalField.className = 'study-field';
    const goalLabel = document.createElement('div');
    goalLabel.className = 'study-field-label';
    goalLabel.textContent = '每日学习目标';
    const goalRow = document.createElement('div');
    goalRow.className = 'study-count-row';
    for (const g of [10, 20, 30, 50]) {
      const gBtn = document.createElement('button');
      gBtn.type = 'button';
      gBtn.className = `study-count-chip${studyStats.dailyGoal === g ? ' active' : ''}`;
      gBtn.textContent = `${g} 词/天`;
      gBtn.addEventListener('click', () => {
        studyStats.dailyGoal = g;
        saveStudyStats();
        renderStudyWorkbench();
      });
      goalRow.appendChild(gBtn);
    }
    goalField.append(goalLabel, goalRow);
    card.appendChild(goalField);

    // Start button
    const actRow = document.createElement('div');
    actRow.className = 'study-action-row';
    const startBtn = document.createElement('button');
    startBtn.type = 'button';
    startBtn.className = 'lg-btn-primary';
    startBtn.style.height = '44px';
    startBtn.style.padding = '0 28px';
    startBtn.style.fontSize = '14.5px';
    const actualCount = Math.min(pool.length, Math.max(5, Math.min(200, studyState.batchCount)));
    startBtn.disabled = pool.length === 0;
    startBtn.textContent = pool.length > 0 ? `开始专注背词（本组 ${actualCount} 词）` : '当前范围暂无可背单词';
    startBtn.addEventListener('click', startStudySession);
    actRow.appendChild(startBtn);
    card.appendChild(actRow);
  }

  function appendDetailsBack(card, item) {
    const rec = item.rec;
    const meanBox = document.createElement('div');
    meanBox.className = 'study-meaning-box';
    meanBox.textContent = rec.translation || rec.definition || '暂无中文释义';
    card.appendChild(meanBox);

    if (rec.etymologySummary || rec.etymologyMnemonic) {
      const etymBox = document.createElement('div');
      etymBox.className = 'study-etym-box';
      etymBox.textContent = [
        rec.etymologySummary ? `构词：${rec.etymologySummary}` : '',
        rec.etymologyMnemonic ? `助记：${rec.etymologyMnemonic}` : '',
      ]
        .filter(Boolean)
        .join(' ｜ ');
      card.appendChild(etymBox);
    }

    if (rec.examples && rec.examples[0]?.en) {
      const exBox = document.createElement('div');
      exBox.className = 'study-example-box';
      appendExampleSentenceItem(exBox, rec.examples[0], 'exam-ex-item', 'study-example-zh');
      card.appendChild(exBox);
    }
  }

  function appendSrsDeck(card) {
    const grid = document.createElement('div');
    grid.className = 'study-srs-grid';
    const buttons = [
      { grade: 'again', cls: 'again', label: '1 忘记', sub: '10分钟后 · 重练' },
      { grade: 'hard', cls: 'hard', label: '2 模糊', sub: '1天后复习' },
      { grade: 'good', cls: 'good', label: '3 认识', sub: '4天后复习' },
      { grade: 'easy', cls: 'easy', label: '4 太简单', sub: '已掌握 · 15天后' },
    ];
    for (const b of buttons) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `study-srs-btn ${b.cls}`;
      const m = document.createElement('span');
      m.className = 'srs-main';
      m.textContent = b.label;
      const s = document.createElement('span');
      s.className = 'srs-sub';
      s.textContent = b.sub;
      btn.append(m, s);
      btn.addEventListener('click', () => {
        void completeCurrentStudyCard(b.grade, b.grade === 'again');
      });
      grid.appendChild(btn);
    }
    card.appendChild(grid);
  }

  function renderStudyCard(card) {
    const item = studyState.queue[studyState.index];
    if (!item) return;
    const rec = item.rec;

    // Meta line
    const meta = document.createElement('div');
    meta.className = 'study-card-meta';
    const leftMeta = document.createElement('span');
    leftMeta.textContent = `第 ${studyState.index + 1} / ${studyState.queue.length} 词${item.chapter ? ` · ${item.chapter}` : ''}`;
    meta.appendChild(leftMeta);
    if (item.isRetry) {
      const retrySpan = document.createElement('span');
      retrySpan.className = 'study-retry-tag';
      retrySpan.textContent = '错词回炉巩固';
      meta.appendChild(retrySpan);
    }
    card.appendChild(meta);

    // MODE 1: Flashcard
    if (studyState.mode === 'flashcard') {
      const hw = document.createElement('h2');
      hw.className = 'study-headword';
      hw.textContent = rec.word;
      card.appendChild(hw);

      const ipaRow = document.createElement('div');
      ipaRow.className = 'study-ipa-row';
      const audioBtn = document.createElement('button');
      audioBtn.type = 'button';
      audioBtn.className = 'study-audio-btn';
      audioBtn.textContent = rec.phonetic ? `🔊 ${rec.phonetic} (R)` : '🔊 朗读发音 (R)';
      audioBtn.addEventListener('click', () => speakWord(rec.word));
      ipaRow.appendChild(audioBtn);
      card.appendChild(ipaRow);

      if (!studyState.flipped) {
        const flipWrap = document.createElement('div');
        flipWrap.className = 'study-action-row';
        flipWrap.style.marginTop = '32px';
        const flipBtn = document.createElement('button');
        flipBtn.type = 'button';
        flipBtn.className = 'lg-btn-primary';
        flipBtn.style.height = '44px';
        flipBtn.style.padding = '0 28px';
        flipBtn.textContent = '翻面查看释义、词根与例句（Space）';
        flipBtn.addEventListener('click', () => {
          studyState.flipped = true;
          renderStudyWorkbench();
        });
        flipWrap.appendChild(flipBtn);
        card.appendChild(flipWrap);
      } else {
        appendDetailsBack(card, item);
        appendSrsDeck(card);
      }
      return;
    }

    // MODE 2: 4-Choice Quick Quiz
    if (studyState.mode === 'quiz') {
      if (!studyState.quizOptions || studyState.quizOptions.length === 0) {
        studyState.quizOptions = buildQuizOptionsForItem(item, studyState.queue);
      }
      const hw = document.createElement('h2');
      hw.className = 'study-headword';
      hw.textContent = rec.word;
      card.appendChild(hw);

      const ipaRow = document.createElement('div');
      ipaRow.className = 'study-ipa-row';
      const audioBtn = document.createElement('button');
      audioBtn.type = 'button';
      audioBtn.className = 'study-audio-btn';
      audioBtn.textContent = rec.phonetic ? `🔊 ${rec.phonetic} (R)` : '🔊 重播发音 (R)';
      audioBtn.addEventListener('click', () => speakWord(rec.word));
      ipaRow.appendChild(audioBtn);
      card.appendChild(ipaRow);

      const list = document.createElement('div');
      list.className = 'study-quiz-list';
      const answered = studyState.quizPickedIdx >= 0;
      studyState.quizOptions.forEach((opt, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'study-quiz-opt';
        btn.disabled = answered;
        if (answered) {
          if (opt.correct) btn.classList.add('is-correct');
          else if (idx === studyState.quizPickedIdx) btn.classList.add('is-wrong');
        }
        const keyBadge = document.createElement('span');
        keyBadge.className = 'study-quiz-key';
        keyBadge.textContent = String(idx + 1);
        const textSpan = document.createElement('span');
        textSpan.textContent = opt.meaning;
        btn.append(keyBadge, textSpan);
        btn.addEventListener('click', () => {
          if (studyState.quizPickedIdx >= 0) return;
          studyState.quizPickedIdx = idx;
          renderStudyWorkbench();
        });
        list.appendChild(btn);
      });
      card.appendChild(list);

      if (answered) {
        const picked = studyState.quizOptions[studyState.quizPickedIdx];
        const isCorrect = Boolean(picked?.correct);
        const fb = document.createElement('div');
        fb.className = `study-feedback ${isCorrect ? 'ok' : 'bad'}`;
        fb.textContent = isCorrect ? '回答正确！按 Enter 进入下一词' : '回答有误，已加入本轮错词回炉巩固';
        card.appendChild(fb);

        if (rec.etymologyMnemonic || rec.etymologySummary) {
          const etymBox = document.createElement('div');
          etymBox.className = 'study-etym-box';
          etymBox.textContent = [rec.etymologySummary, rec.etymologyMnemonic].filter(Boolean).join(' ｜ ');
          card.appendChild(etymBox);
        }

        const actRow = document.createElement('div');
        actRow.className = 'study-action-row';
        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'lg-btn-primary';
        nextBtn.textContent = isCorrect ? '下一词 (Enter)' : '记住了，继续 (Enter)';
        nextBtn.addEventListener('click', () => {
          void completeCurrentStudyCard(isCorrect ? 'good' : 'again', !isCorrect);
        });
        actRow.appendChild(nextBtn);
        card.appendChild(actRow);
      }
      return;
    }

    // MODE 3: Audio Spelling Dictation
    if (studyState.mode === 'spelling') {
      const ipaRow = document.createElement('div');
      ipaRow.className = 'study-ipa-row';
      const audioBtn = document.createElement('button');
      audioBtn.type = 'button';
      audioBtn.className = 'study-audio-btn';
      audioBtn.textContent = rec.phonetic ? `🔊 听发音拼写 ${rec.phonetic} (R)` : '🔊 重播发音 (R)';
      audioBtn.addEventListener('click', () => speakWord(rec.word));
      ipaRow.appendChild(audioBtn);
      card.appendChild(ipaRow);

      const meanBox = document.createElement('div');
      meanBox.className = 'study-meaning-box';
      meanBox.style.textAlign = 'center';
      meanBox.textContent = briefMeaning(rec);
      card.appendChild(meanBox);

      const target = rec.word;
      const typed = studyState.spellInput;
      const slots = document.createElement('div');
      slots.className = 'study-slots';
      for (let i = 0; i < target.length; i++) {
        const ch = target[i];
        const slot = document.createElement('span');
        slot.className = 'study-slot';
        if (ch === ' ' || ch === '-') {
          slot.textContent = ch;
        } else if (i < typed.length) {
          slot.textContent = typed[i];
          if (typed[i].toLowerCase() === ch.toLowerCase()) slot.classList.add('ok');
          else slot.classList.add('bad');
        } else if (i < studyState.spellHintLen) {
          slot.textContent = ch;
          slot.classList.add('hint');
        } else {
          slot.textContent = '';
        }
        slots.appendChild(slot);
      }
      card.appendChild(slots);

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'study-spell-input';
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = '输入英文单词拼写，按 Tab 获取字母提示，Enter 提交…';
      input.value = studyState.spellInput;
      input.disabled = studyState.spellChecked;
      input.addEventListener('input', () => {
        studyState.spellInput = input.value;
        // Update slots live without losing input focus
        const slotNodes = slots.querySelectorAll('.study-slot');
        for (let i = 0; i < target.length; i++) {
          const s = slotNodes[i];
          if (!s) continue;
          const ch = target[i];
          s.className = 'study-slot';
          if (ch === ' ' || ch === '-') {
            s.textContent = ch;
          } else if (i < studyState.spellInput.length) {
            s.textContent = studyState.spellInput[i];
            s.classList.add(studyState.spellInput[i].toLowerCase() === ch.toLowerCase() ? 'ok' : 'bad');
          } else if (i < studyState.spellHintLen) {
            s.textContent = ch;
            s.classList.add('hint');
          } else {
            s.textContent = '';
          }
        }
      });
      input.addEventListener('keydown', (ev) => {
        if (ev.key === 'Tab') {
          ev.preventDefault();
          studyState.spellHintLen = Math.min(target.length, Math.max(studyState.spellHintLen, studyState.spellInput.length) + 1);
          renderStudyWorkbench();
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          if (!studyState.spellChecked) {
            studyState.spellChecked = true;
            studyState.spellOk = studyState.spellInput.trim().toLowerCase() === target.trim().toLowerCase();
            renderStudyWorkbench();
          }
        }
      });
      card.appendChild(input);
      if (!studyState.spellChecked) {
        setTimeout(() => input.focus(), 10);
      }

      const actRow = document.createElement('div');
      actRow.className = 'study-action-row';
      if (!studyState.spellChecked) {
        const hintBtn = document.createElement('button');
        hintBtn.type = 'button';
        hintBtn.className = 'lg-btn-glass';
        hintBtn.textContent = '提示下个字母 (Tab)';
        hintBtn.addEventListener('click', () => {
          studyState.spellHintLen = Math.min(target.length, Math.max(studyState.spellHintLen, studyState.spellInput.length) + 1);
          renderStudyWorkbench();
        });
        const checkBtn = document.createElement('button');
        checkBtn.type = 'button';
        checkBtn.className = 'lg-btn-primary';
        checkBtn.textContent = '提交检查 (Enter)';
        checkBtn.addEventListener('click', () => {
          studyState.spellChecked = true;
          studyState.spellOk = studyState.spellInput.trim().toLowerCase() === target.trim().toLowerCase();
          renderStudyWorkbench();
        });
        actRow.append(hintBtn, checkBtn);
      } else {
        const fb = document.createElement('div');
        fb.className = `study-feedback ${studyState.spellOk ? 'ok' : 'bad'}`;
        fb.style.width = '100%';
        fb.textContent = studyState.spellOk
          ? `拼写完全正确：${target}`
          : `正确拼写为：${target}（已加入本轮错词回炉巩固）`;
        card.appendChild(fb);
        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'lg-btn-primary';
        nextBtn.textContent = '下一词 (Enter)';
        nextBtn.addEventListener('click', () => {
          void completeCurrentStudyCard(studyState.spellOk ? 'good' : 'again', !studyState.spellOk);
        });
        actRow.appendChild(nextBtn);
      }
      card.appendChild(actRow);
      return;
    }

    // MODE 4: Cloze Context Recall
    const cloze = getClozeSentence(rec);
    const exBox = document.createElement('div');
    exBox.className = 'study-example-box';
    exBox.style.fontSize = '16px';
    const clozeEnRow = document.createElement('div');
    clozeEnRow.className = 'exam-ex-row';
    const enDiv = document.createElement('div');
    enDiv.className = 'exam-ex-text';
    enDiv.textContent = studyState.spellChecked ? cloze.en : maskWordInCloze(cloze.en, rec.word);
    clozeEnRow.appendChild(enDiv);
    if (studyState.spellChecked && cloze.en) {
      clozeEnRow.appendChild(createTtsSpeakerButton(cloze.en, 'en-US', '朗读完整英文例句'));
    }
    exBox.appendChild(clozeEnRow);
    if ((studyState.clozeShowZh || studyState.spellChecked) && cloze.zh) {
      const clozeZhRow = document.createElement('div');
      clozeZhRow.className = 'exam-ex-row';
      const zhDiv = document.createElement('div');
      zhDiv.className = 'exam-ex-text study-example-zh';
      zhDiv.textContent = cloze.zh;
      clozeZhRow.append(zhDiv, createTtsSpeakerButton(cloze.zh, 'zh-CN', '朗读中文例句'));
      exBox.appendChild(clozeZhRow);
    }
    card.appendChild(exBox);

    const hintRow = document.createElement('div');
    hintRow.className = 'study-action-row';
    const zhToggle = document.createElement('button');
    zhToggle.type = 'button';
    zhToggle.className = 'lg-btn-glass compact-btn';
    zhToggle.textContent = studyState.clozeShowZh ? '隐藏中文提示' : '显示中文提示';
    zhToggle.addEventListener('click', () => {
      studyState.clozeShowZh = !studyState.clozeShowZh;
      renderStudyWorkbench();
    });
    const letterHintBtn = document.createElement('button');
    letterHintBtn.type = 'button';
    letterHintBtn.className = 'lg-btn-glass compact-btn';
    letterHintBtn.textContent = `首字母提示：${rec.word.slice(0, Math.max(1, studyState.spellHintLen || 1))}…`;
    letterHintBtn.addEventListener('click', () => {
      studyState.spellHintLen = Math.min(rec.word.length, (studyState.spellHintLen || 1) + 1);
      renderStudyWorkbench();
    });
    const speakBtn = document.createElement('button');
    speakBtn.type = 'button';
    speakBtn.className = 'lg-btn-glass compact-btn';
    speakBtn.textContent = '🔊 听目标词 (R)';
    speakBtn.addEventListener('click', () => speakWord(rec.word));
    hintRow.append(zhToggle, letterHintBtn, speakBtn);
    card.appendChild(hintRow);

    const clozeInput = document.createElement('input');
    clozeInput.type = 'text';
    clozeInput.className = 'study-spell-input';
    clozeInput.style.marginTop = '16px';
    clozeInput.autocomplete = 'off';
    clozeInput.spellcheck = false;
    clozeInput.placeholder = '填入语境中缺失的目标单词…';
    clozeInput.value = studyState.spellInput;
    clozeInput.disabled = studyState.spellChecked;
    clozeInput.addEventListener('input', () => {
      studyState.spellInput = clozeInput.value;
    });
    clozeInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !studyState.spellChecked) {
        ev.preventDefault();
        studyState.spellChecked = true;
        studyState.spellOk = studyState.spellInput.trim().toLowerCase() === rec.word.trim().toLowerCase();
        renderStudyWorkbench();
      }
    });
    card.appendChild(clozeInput);
    if (!studyState.spellChecked) {
      setTimeout(() => clozeInput.focus(), 10);
    }

    const actRow = document.createElement('div');
    actRow.className = 'study-action-row';
    if (!studyState.spellChecked) {
      const checkBtn = document.createElement('button');
      checkBtn.type = 'button';
      checkBtn.className = 'lg-btn-primary';
      checkBtn.textContent = '核对答案 (Enter)';
      checkBtn.addEventListener('click', () => {
        studyState.spellChecked = true;
        studyState.spellOk = studyState.spellInput.trim().toLowerCase() === rec.word.trim().toLowerCase();
        renderStudyWorkbench();
      });
      actRow.appendChild(checkBtn);
    } else {
      const fb = document.createElement('div');
      fb.className = `study-feedback ${studyState.spellOk ? 'ok' : 'bad'}`;
      fb.style.width = '100%';
      fb.textContent = studyState.spellOk
        ? `填写正确：${rec.word}`
        : `目标词为：${rec.word}（已加入本轮错词回炉巩固）`;
      card.appendChild(fb);
      appendDetailsBack(card, item);
      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'lg-btn-primary';
      nextBtn.textContent = '继续下一词 (Enter)';
      nextBtn.addEventListener('click', () => {
        void completeCurrentStudyCard(studyState.spellOk ? 'good' : 'again', !studyState.spellOk);
      });
      actRow.appendChild(nextBtn);
    }
    card.appendChild(actRow);
  }

  function renderStudySummary(card) {
    const title = document.createElement('h2');
    title.className = 'study-setup-title';
    title.style.textAlign = 'center';
    title.textContent = '本组专注背词已完成';
    const sub = document.createElement('p');
    sub.className = 'study-setup-sub';
    sub.style.textAlign = 'center';
    sub.textContent = `${findBook(studyState.bookId)?.name || '词书'} · 记忆曲线复习计划已同步更新`;
    card.append(title, sub);

    const acc =
      studyState.completedUnique > 0
        ? Math.round((studyState.firstTryCorrect / studyState.completedUnique) * 100)
        : 100;

    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'study-kpi-grid';
    const kpis = [
      { val: String(studyState.completedUnique), label: '本组完成词数' },
      { val: `${acc}%`, label: '首次正确率' },
      { val: `${studyStats.completedToday}/${studyStats.dailyGoal}`, label: '今日目标进度' },
      { val: `${studyStats.streakDays} 天`, label: '连续学习天数' },
    ];
    for (const k of kpis) {
      const box = document.createElement('div');
      box.className = 'study-kpi';
      const v = document.createElement('div');
      v.className = 'study-kpi-val';
      v.textContent = k.val;
      const l = document.createElement('div');
      l.className = 'study-kpi-label';
      l.textContent = k.label;
      box.append(v, l);
      kpiGrid.appendChild(box);
    }
    card.appendChild(kpiGrid);

    if (studyState.mistakes.length > 0) {
      const mLabel = document.createElement('div');
      mLabel.className = 'study-field-label';
      mLabel.textContent = `本组重点错词回顾（${studyState.mistakes.length} 词）`;
      card.appendChild(mLabel);

      const mList = document.createElement('div');
      mList.className = 'study-mistake-list';
      for (const m of studyState.mistakes) {
        const row = document.createElement('div');
        row.className = 'study-mistake-item';
        const left = document.createElement('div');
        const strong = document.createElement('strong');
        strong.textContent = m.word;
        const gloss = document.createElement('span');
        gloss.style.marginLeft = '10px';
        gloss.style.color = 'var(--text-soft)';
        gloss.textContent = briefMeaning(m.rec);
        left.append(strong, gloss);

        const spk = document.createElement('button');
        spk.type = 'button';
        spk.className = 'quiet-action';
        spk.textContent = '发音';
        spk.addEventListener('click', () => speakWord(m.word));
        row.append(left, spk);
        mList.appendChild(row);
      }
      card.appendChild(mList);
    }

    const actRow = document.createElement('div');
    actRow.className = 'study-action-row';
    actRow.style.marginTop = '22px';

    const nextBatchBtn = document.createElement('button');
    nextBatchBtn.type = 'button';
    nextBatchBtn.className = 'lg-btn-primary';
    nextBatchBtn.textContent = '继续背下一组';
    nextBatchBtn.addEventListener('click', startStudySession);

    const reconfigBtn = document.createElement('button');
    reconfigBtn.type = 'button';
    reconfigBtn.className = 'lg-btn-glass';
    reconfigBtn.textContent = '调整范围与词量';
    reconfigBtn.addEventListener('click', () => {
      studyState.phase = 'setup';
      renderStudyWorkbench();
    });

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'lg-btn-glass';
    closeBtn.textContent = '返回单词本';
    closeBtn.addEventListener('click', closeStudyWorkbench);

    actRow.append(nextBatchBtn, reconfigBtn, closeBtn);
    card.appendChild(actRow);
  }

  function renderStudyWorkbench() {
    if (!studyOverlay || !studyStage) return;
    studyOverlay.classList.toggle('open', studyState.open);
    if (!studyState.open) return;

    const book = findBook(studyState.bookId);
    if (studyBookLabel) {
      studyBookLabel.textContent = book ? book.name : '专注背词工作台';
    }
    syncDailyStatsHeader();

    const isStudying = studyState.phase === 'studying';
    if (studyModeDeck) studyModeDeck.hidden = !isStudying;
    if (studyConfigBtn) studyConfigBtn.hidden = !isStudying;

    if (studyModeDeck) {
      for (const tab of studyModeDeck.querySelectorAll('.study-mode-tab')) {
        tab.classList.toggle('active', tab.dataset.smode === studyState.mode);
      }
    }

    if (studyProgressFill) {
      const pct =
        studyState.phase === 'summary'
          ? 100
          : isStudying && studyState.queue.length > 0
            ? Math.round(((studyState.index + 1) / studyState.queue.length) * 100)
            : 0;
      studyProgressFill.style.width = `${pct}%`;
    }

    studyStage.textContent = '';
    const card = document.createElement('div');
    card.className = 'study-card';

    if (studyState.phase === 'setup') {
      renderStudySetup(card);
    } else if (studyState.phase === 'studying') {
      renderStudyCard(card);
    } else {
      renderStudySummary(card);
    }

    studyStage.appendChild(card);
  }

  function openStudyWorkbench(bookIdOverride) {
    studyState.bookId = bookIdOverride || prefs.activeBookId || 'my-favorites';
    studyState.chapter = studyState.bookId === prefs.activeBookId ? bookChapter : 'all';
    studyState.phase = 'setup';
    studyState.open = true;
    renderStudyWorkbench();
  }

  function closeStudyWorkbench() {
    stopLocalWordAudio();
    studyState.open = false;
    renderStudyWorkbench();
  }

  window.__luminaOpenStudyWorkbench = openStudyWorkbench;

  // Mode switcher inside top bar
  if (studyModeDeck) {
    studyModeDeck.addEventListener('click', (e) => {
      const btn = e.target.closest('.study-mode-tab');
      if (!btn || !btn.dataset.smode) return;
      studyState.mode = btn.dataset.smode;
      prepareCardState();
      renderStudyWorkbench();
    });
  }

  studyConfigBtn?.addEventListener('click', () => {
    studyState.phase = 'setup';
    renderStudyWorkbench();
  });

  studyCloseBtn?.addEventListener('click', closeStudyWorkbench);

  // Global keyboard shortcuts for Study Workbench
  document.addEventListener('keydown', (e) => {
    if (!studyState.open) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    const isTyping = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

    if (e.key === 'Escape') {
      e.preventDefault();
      closeStudyWorkbench();
      return;
    }

    if (studyState.phase !== 'studying') return;
    const item = studyState.queue[studyState.index];
    if (!item) return;

    if (!isTyping && (e.key === 'r' || e.key === 'R')) {
      e.preventDefault();
      speakWord(item.word);
      return;
    }

    if (studyState.mode === 'flashcard' && !isTyping) {
      if (!studyState.flipped && (e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        studyState.flipped = true;
        renderStudyWorkbench();
      } else if (studyState.flipped && ['1', '2', '3', '4'].includes(e.key)) {
        e.preventDefault();
        const map = { '1': 'again', '2': 'hard', '3': 'good', '4': 'easy' };
        const g = map[e.key];
        void completeCurrentStudyCard(g, g === 'again');
      }
      return;
    }

    if (studyState.mode === 'quiz' && !isTyping) {
      if (studyState.quizPickedIdx < 0 && ['1', '2', '3', '4'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx >= 0 && idx < studyState.quizOptions.length) {
          e.preventDefault();
          studyState.quizPickedIdx = idx;
          renderStudyWorkbench();
        }
      } else if (studyState.quizPickedIdx >= 0 && (e.key === 'Enter' || e.key === ' ')) {
        e.preventDefault();
        const ok = Boolean(studyState.quizOptions[studyState.quizPickedIdx]?.correct);
        void completeCurrentStudyCard(ok ? 'good' : 'again', !ok);
      }
      return;
    }

    if ((studyState.mode === 'spelling' || studyState.mode === 'cloze') && studyState.spellChecked && e.key === 'Enter') {
      e.preventDefault();
      void completeCurrentStudyCard(studyState.spellOk ? 'good' : 'again', !studyState.spellOk);
    }
  });

  function exportExamBookCsv() {
    const book = findBook(prefs.activeBookId);
    if (!book || book.isPersonal) return;
    const esc = (v) => `"${String(v || '').replace(/"/g, '""')}"`;
    const lines = ['Word,Phonetic,Translation,Chapter,Tags'];
    for (const item of book.words) {
      const w = Array.isArray(item) ? item[0] : item;
      const ch = Array.isArray(item) ? item[1] || '' : '';
      const rec = decodeRow(w);
      lines.push([esc(rec.word), esc(rec.phonetic), esc(rec.translation), esc(ch), esc(rec.tag)].join(','));
    }
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lumina-${book.id}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  // Wire UI listeners
  shelfToggleBtn.addEventListener('click', () => {
    prefs.folded.shelf = !prefs.folded.shelf;
    savePrefs();
    applyFoldUI();
  });

  dictToggleBtn.addEventListener('click', () => {
    prefs.folded.dict = !prefs.folded.dict;
    savePrefs();
    applyFoldUI();
  });

  examBookToggleBtn.addEventListener('click', () => {
    prefs.folded.list = !prefs.folded.list;
    savePrefs();
    applyFoldUI();
  });

  let dictTimer = null;
  dictSearchInput.addEventListener('input', () => {
    if (dictTimer) clearTimeout(dictTimer);
    dictTimer = setTimeout(() => runOfflineDictSearch(dictSearchInput.value), 120);
  });

  examFilterTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn || !btn.dataset.bfilter) return;
    bookFilter = btn.dataset.bfilter;
    bookPage = 1;
    renderActiveBookView();
  });

  examChapterSelect.addEventListener('change', () => {
    bookChapter = examChapterSelect.value || 'all';
    bookPage = 1;
    renderActiveBookView();
  });

  let searchTimer = null;
  examSearchInput.addEventListener('input', () => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      bookSearch = examSearchInput.value;
      bookPage = 1;
      renderActiveBookView();
    }, 150);
  });

  const newBookRow = document.getElementById('newCustomBookRow');
  const newBookInput = document.getElementById('newCustomBookInput');
  const confirmNewBookBtn = document.getElementById('confirmCustomBookBtn');
  const cancelNewBookBtn = document.getElementById('cancelCustomBookBtn');

  function commitNewCustomBook() {
    const name = String(newBookInput?.value || '').trim().slice(0, 40);
    if (!name) return;
    const id = `custom-${Date.now()}`;
    customBooks.push({
      id,
      name,
      category: 'custom',
      description: '自定义离线词书（可通过上方离线词典一键添加词条）',
      isCustom: true,
      words: [],
    });
    saveCustomBooks();
    if (newBookInput) newBookInput.value = '';
    if (newBookRow) newBookRow.hidden = true;
    prefs.activeBookId = id;
    prefs.activeCategory = 'all';
    savePrefs();
    renderCategoryTabs();
    renderBookShelf();
    renderActiveBookView();
  }

  newBookBtn.addEventListener('click', () => {
    if (prefs.folded.shelf) {
      prefs.folded.shelf = false;
      savePrefs();
      applyFoldUI();
    }
    if (newBookRow) {
      newBookRow.hidden = !newBookRow.hidden;
      if (!newBookRow.hidden && newBookInput) newBookInput.focus();
    }
  });
  confirmNewBookBtn?.addEventListener('click', commitNewCustomBook);
  cancelNewBookBtn?.addEventListener('click', () => {
    if (newBookRow) newBookRow.hidden = true;
    if (newBookInput) newBookInput.value = '';
  });
  newBookInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitNewCustomBook();
    } else if (e.key === 'Escape' && newBookRow) {
      newBookRow.hidden = true;
    }
  });

  examDeleteBookBtn.addEventListener('click', () => {
    const book = findBook(prefs.activeBookId);
    if (!book || !book.isCustom) return;
    customBooks = customBooks.filter((b) => b.id !== book.id);
    saveCustomBooks();
    prefs.activeBookId = 'my-favorites';
    savePrefs();
    renderBookShelf();
    renderActiveBookView();
  });

  examReviewBtn.addEventListener('click', () => openStudyWorkbench(prefs.activeBookId));
  examExportCsvBtn.addEventListener('click', exportExamBookCsv);

  // Boot offline library
  async function bootOfflineLibrary() {
    try {
      const stored = await chrome.storage.local.get([
        PREFS_KEY,
        CUSTOM_BOOKS_KEY,
        BOOK_PROGRESS_KEY,
        STUDY_STATS_KEY,
      ]);
      if (stored?.[PREFS_KEY] && typeof stored[PREFS_KEY] === 'object') {
        prefs = {
          ...DEFAULT_PREFS,
          ...stored[PREFS_KEY],
          folded: { ...DEFAULT_PREFS.folded, ...(stored[PREFS_KEY].folded || {}) },
        };
      }
      if (Array.isArray(stored?.[CUSTOM_BOOKS_KEY])) customBooks = stored[CUSTOM_BOOKS_KEY];
      if (stored?.[BOOK_PROGRESS_KEY] && typeof stored[BOOK_PROGRESS_KEY] === 'object') {
        bookProgress = stored[BOOK_PROGRESS_KEY];
      }
      if (stored?.[STUDY_STATS_KEY] && typeof stored[STUDY_STATS_KEY] === 'object') {
        const s = stored[STUDY_STATS_KEY];
        const today = todayKey();
        studyStats = {
          date: today,
          completedToday: s.date === today ? Number(s.completedToday || 0) : 0,
          dailyGoal: Number(s.dailyGoal || 20),
          streakDays: Number(s.streakDays || 0),
          lastActiveDate: String(s.lastActiveDate || ''),
        };
      }
    } catch {
      // ignore
    }

    syncDailyStatsHeader();
    applyFoldUI();

    try {
      const [booksRes, dictRes] = await Promise.all([
        fetch(chrome.runtime.getURL('data/wordbooks.json')),
        fetch(chrome.runtime.getURL('data/ecdict-core.json')),
      ]);
      if (booksRes.ok && dictRes.ok) {
        const [booksData, dictData] = await Promise.all([booksRes.json(), dictRes.json()]);
        presetBooks = Array.isArray(booksData?.books) ? booksData.books : [];
        offlineDict = dictData?.dict || {};
        offlineLemmas = dictData?.lemmas || {};
        dictKeys = Object.keys(offlineDict).sort();
        wordToBooks = new Map();
        for (const b of presetBooks) {
          for (const item of b.words || []) {
            const w = Array.isArray(item) ? item[0] : item;
            let arr = wordToBooks.get(w);
            if (!arr) {
              arr = [];
              wordToBooks.set(w, arr);
            }
            arr.push({ id: b.id, name: b.name });
          }
        }
        loaded = true;
        if (shelfMetaEl) {
          shelfMetaEl.textContent = `离线词库已就绪 · ${presetBooks.length} 本预置词书 · ${dictKeys.length.toLocaleString()} 词 ECDICT 词典`;
        }
      }
    } catch {
      if (shelfMetaEl) shelfMetaEl.textContent = '仅使用个人生词本（未检测到离线词库包）';
    }

    renderCategoryTabs();
    renderBookShelf();
    renderActiveBookView();

    const params = new URLSearchParams(window.location.search);
    const initialWord = params.get('word');
    if (initialWord) {
      jumpToWordInWordbook(initialWord);
    }
  }

  function jumpToWordInWordbook(rawWord) {
    const clean = String(rawWord || '').trim();
    if (!clean) return;
    if (prefs.folded.dict) {
      prefs.folded.dict = false;
      savePrefs();
      applyFoldUI();
    }
    if (dictSearchInput) {
      dictSearchInput.value = clean;
    }
    runOfflineDictSearch(clean);
    if (dictSection && typeof dictSection.scrollIntoView === 'function') {
      dictSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  window.addEventListener('lumina:jump-wordbook', (ev) => {
    const word = ev?.detail?.word;
    if (word) jumpToWordInWordbook(word);
  });

  void bootOfflineLibrary();
})();
