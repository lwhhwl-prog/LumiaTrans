import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { getLemmaCandidates, normalizeLookupWord, stripWordSymbols } from '../lemma/index.ts';
import { createEmptyMemory, scheduleFsrs } from '../fsrs/index.ts';
import type {
  DictCognate,
  DictExample,
  DictLemmaRecord,
  DictWordRecord,
  DocumentRecord,
  FsrsRating,
  MetaRecord,
  StudyLogRecord,
  TtsAudioCacheRecord,
  WordMemoryRecord,
  WordbookCategory,
  WordbookItemRecord,
  WordbookMetaRecord,
} from '../types/index.ts';

export const LUMINA_DB_NAME = 'lumina_db_v2';
export const LUMINA_DB_VERSION = 1;

const TTS_CACHE_MAX_ITEMS = 400;
const TTS_CACHE_MAX_BYTES = 35 * 1024 * 1024; // 35 MB
const SEED_BATCH_SIZE = 3000;

export interface LuminaDbSchema extends DBSchema {
  meta: {
    key: string;
    value: MetaRecord;
  };
  dict_words: {
    key: string;
    value: DictWordRecord;
    indexes: {
      by_sw: string;
    };
  };
  dict_lemmas: {
    key: string;
    value: DictLemmaRecord;
    indexes: {
      by_canonical: string;
    };
  };
  wordbook_items: {
    key: [string, number];
    value: WordbookItemRecord;
    indexes: {
      by_book: string;
      by_word: string;
      by_book_chapter: [string, string];
    };
  };
  wordbooks_meta: {
    key: string;
    value: WordbookMetaRecord;
    indexes: {
      by_category: WordbookCategory;
      by_sort: number;
    };
  };
  word_memory: {
    key: string;
    value: WordMemoryRecord;
    indexes: {
      by_status: string;
      by_due: [string, number];
      by_saved: [number, number];
    };
  };
  study_logs: {
    key: number;
    value: StudyLogRecord;
    indexes: {
      by_date: string;
      by_word: string;
    };
  };
  documents: {
    key: string;
    value: DocumentRecord;
    indexes: {
      by_updated: number;
    };
  };
  tts_audio_cache: {
    key: string;
    value: TtsAudioCacheRecord;
    indexes: {
      by_accessed: number;
    };
  };
}

let dbPromise: Promise<IDBPDatabase<LuminaDbSchema>> | null = null;

export function getLuminaDb(): Promise<IDBPDatabase<LuminaDbSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<LuminaDbSchema>(LUMINA_DB_NAME, LUMINA_DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('dict_words')) {
          const store = db.createObjectStore('dict_words', { keyPath: 'word' });
          store.createIndex('by_sw', 'sw');
        }
        if (!db.objectStoreNames.contains('dict_lemmas')) {
          const store = db.createObjectStore('dict_lemmas', { keyPath: 'inflected' });
          store.createIndex('by_canonical', 'canonical');
        }
        if (!db.objectStoreNames.contains('wordbook_items')) {
          const store = db.createObjectStore('wordbook_items', { keyPath: ['bookId', 'seq'] });
          store.createIndex('by_book', 'bookId');
          store.createIndex('by_word', 'word');
          store.createIndex('by_book_chapter', ['bookId', 'chapter']);
        }
        if (!db.objectStoreNames.contains('wordbooks_meta')) {
          const store = db.createObjectStore('wordbooks_meta', { keyPath: 'id' });
          store.createIndex('by_category', 'category');
          store.createIndex('by_sort', 'sortOrder');
        }
        if (!db.objectStoreNames.contains('word_memory')) {
          const store = db.createObjectStore('word_memory', { keyPath: 'word' });
          store.createIndex('by_status', 'status');
          store.createIndex('by_due', ['status', 'nextReviewAt']);
          store.createIndex('by_saved', ['isFavorited', 'updatedAt']);
        }
        if (!db.objectStoreNames.contains('study_logs')) {
          const store = db.createObjectStore('study_logs', { keyPath: 'id', autoIncrement: true });
          store.createIndex('by_date', 'dateKey');
          store.createIndex('by_word', 'word');
        }
        if (!db.objectStoreNames.contains('documents')) {
          const store = db.createObjectStore('documents', { keyPath: 'docId' });
          store.createIndex('by_updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('tts_audio_cache')) {
          const store = db.createObjectStore('tts_audio_cache', { keyPath: 'cacheKey' });
          store.createIndex('by_accessed', 'lastAccessedAt');
        }
      },
    });
  }
  return dbPromise;
}

export async function resetDbConnectionForTests(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
  shardCache.clear();
}

export function resolveRuntimeAssetUrl(relPath: string): string {
  const cleaned = relPath.replace(/^\/+/, '');
  if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
    try {
      return chrome.runtime.getURL(cleaned);
    } catch {
      // Fallback to relative web path
    }
  }
  return `./${cleaned}`;
}

export function parseEcdictTuple(word: string, rawTuple: unknown[]): DictWordRecord {
  const rawPhonetic = String(rawTuple[0] || '').trim();
  let phoneticUs = '';
  let phoneticUk = '';
  if (rawPhonetic) {
    const cleaned = rawPhonetic.replace(/^\/|\/$/g, '');
    phoneticUs = cleaned ? `/${cleaned}/` : '';
    phoneticUk = phoneticUs;
  }
  const examplesRaw = Array.isArray(rawTuple[12]) ? rawTuple[12] : [];
  const examples: DictExample[] = [];
  for (const ex of examplesRaw) {
    if (Array.isArray(ex) && ex.length >= 2) {
      examples.push({ en: String(ex[0] || ''), zh: String(ex[1] || '') });
    } else if (ex && typeof ex === 'object') {
      const obj = ex as { en?: string; zh?: string };
      if (obj.en) examples.push({ en: String(obj.en), zh: String(obj.zh || '') });
    }
  }
  const cognatesRaw = Array.isArray(rawTuple[13]) ? rawTuple[13] : [];
  const cognates: DictCognate[] = [];
  for (const cg of cognatesRaw) {
    if (Array.isArray(cg) && cg.length >= 2) {
      cognates.push({ word: String(cg[0] || ''), meaning: String(cg[1] || '') });
    } else if (cg && typeof cg === 'object') {
      const obj = cg as { word?: string; meaning?: string };
      if (obj.word) cognates.push({ word: String(obj.word), meaning: String(obj.meaning || '') });
    }
  }

  return {
    word: word.toLowerCase(),
    sw: stripWordSymbols(word),
    phonetic: rawPhonetic,
    phoneticUs,
    phoneticUk,
    translation: String(rawTuple[1] || ''),
    definition: String(rawTuple[2] || ''),
    pos: String(rawTuple[3] || ''),
    tag: String(rawTuple[4] || ''),
    collins: Number(rawTuple[5] || 0),
    oxford: Number(rawTuple[6] || 0),
    bnc: Number(rawTuple[7] || 0),
    frq: Number(rawTuple[8] || 0),
    exchange: String(rawTuple[9] || ''),
    etymology: String(rawTuple[10] || ''),
    mnemonic: String(rawTuple[11] || ''),
    examples,
    cognates,
  };
}

// ---------------------------------------------------------------------------
// Meta Store Helpers
// ---------------------------------------------------------------------------
export async function getMeta<T = unknown>(key: string): Promise<T | undefined> {
  const db = await getLuminaDb();
  const row = await db.get('meta', key);
  return row ? (row.value as T) : undefined;
}

export async function setMeta(key: string, value: unknown): Promise<void> {
  const db = await getLuminaDb();
  await db.put('meta', { key, value, updatedAt: Date.now() });
}

// ---------------------------------------------------------------------------
// Alphabetical Shard Fallback (Zero-blocking lookup during cold-start seeding)
// ---------------------------------------------------------------------------
interface ShardPayload {
  shard: string;
  dict: Record<string, unknown[]>;
  lemmas: Record<string, string>;
}

const shardCache = new Map<string, ShardPayload>();

function shardKeyForWord(word: string): string {
  const ch = word.trim().toLowerCase().charAt(0);
  return ch >= 'a' && ch <= 'z' ? ch : '_';
}

export async function loadDictShard(
  key: string,
  fetcher: (url: string) => Promise<Response> = fetch,
): Promise<ShardPayload | null> {
  const cached = shardCache.get(key);
  if (cached) return cached;
  try {
    const url = resolveRuntimeAssetUrl(`data/shards/${key}.json`);
    const res = await fetcher(url);
    if (!res.ok) return null;
    const payload = (await res.json()) as ShardPayload;
    // Keep at most 8 shards in RAM to keep memory footprint tiny
    if (shardCache.size >= 8) {
      const oldestKey = shardCache.keys().next().value;
      if (oldestKey) shardCache.delete(oldestKey);
    }
    shardCache.set(key, payload);
    return payload;
  } catch {
    return null;
  }
}

export async function lookupWordOffline(
  rawWord: string,
  fetcher: (url: string) => Promise<Response> = fetch,
): Promise<{ record: DictWordRecord; canonical: string; fromShard: boolean } | null> {
  const normalized = normalizeLookupWord(rawWord);
  if (!normalized) return null;

  const db = await getLuminaDb();
  const candidates = getLemmaCandidates(normalized);

  // 1. Direct or lemma hit in IndexedDB
  for (const cand of candidates) {
    const direct = await db.get('dict_words', cand);
    if (direct) {
      return { record: direct, canonical: direct.word, fromShard: false };
    }
    const lemma = await db.get('dict_lemmas', cand);
    if (lemma) {
      const target = await db.get('dict_words', lemma.canonical);
      if (target) {
        return { record: target, canonical: target.word, fromShard: false };
      }
    }
  }

  // 2. Strip-symbol lookup via secondary index
  const sw = stripWordSymbols(normalized);
  if (sw) {
    const swHit = await db.getFromIndex('dict_words', 'by_sw', sw);
    if (swHit) {
      return { record: swHit, canonical: swHit.word, fromShard: false };
    }
  }

  // 3. Transparent fallback to alphabetical shard if IndexedDB hasn't finished seeding
  const seedDone = await getMeta<boolean>('dict_seed_complete');
  if (seedDone) return null;

  const shard = await loadDictShard(shardKeyForWord(normalized), fetcher);
  if (!shard) return null;

  for (const cand of candidates) {
    const tuple = shard.dict[cand];
    if (tuple) {
      return { record: parseEcdictTuple(cand, tuple), canonical: cand, fromShard: true };
    }
    const lemmaCanonical = shard.lemmas[cand];
    if (lemmaCanonical) {
      const targetShard =
        shardKeyForWord(lemmaCanonical) === shard.shard
          ? shard
          : await loadDictShard(shardKeyForWord(lemmaCanonical), fetcher);
      const targetTuple = targetShard?.dict[lemmaCanonical];
      if (targetTuple) {
        return {
          record: parseEcdictTuple(lemmaCanonical, targetTuple),
          canonical: lemmaCanonical,
          fromShard: true,
        };
      }
    }
  }

  return null;
}

export async function searchDictPrefix(prefix: string, limit = 25): Promise<DictWordRecord[]> {
  const clean = normalizeLookupWord(prefix);
  if (!clean) return [];
  const db = await getLuminaDb();
  const range = IDBKeyRange.bound(clean, `${clean}\uffff`);
  const results: DictWordRecord[] = [];
  let cursor = await db.transaction('dict_words', 'readonly').store.openCursor(range);
  while (cursor && results.length < limit) {
    results.push(cursor.value);
    cursor = await cursor.continue();
  }
  return results;
}

// ---------------------------------------------------------------------------
// Background Batched Seeding (3,000 rows per transaction, yields between batches)
// ---------------------------------------------------------------------------
interface RawEcdictFile {
  schemaVersion: string;
  dict: Record<string, unknown[]>;
  lemmas: Record<string, string>;
}

interface RawWordbooksFile {
  schemaVersion: string;
  books: Array<{
    id: string;
    name: string;
    category: string;
    description: string;
    words: Array<[string, string]>;
  }>;
}

let activeSeedingPromise: Promise<void> | null = null;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export function ensureOfflineDatabaseSeeded(
  onProgress?: (stage: string, done: number, total: number) => void,
  fetcher: (url: string) => Promise<Response> = fetch,
): Promise<void> {
  if (activeSeedingPromise) return activeSeedingPromise;
  activeSeedingPromise = runOfflineDatabaseSeed(onProgress, fetcher).finally(() => {
    activeSeedingPromise = null;
  });
  return activeSeedingPromise;
}

async function runOfflineDatabaseSeed(
  onProgress?: (stage: string, done: number, total: number) => void,
  fetcher: (url: string) => Promise<Response> = fetch,
): Promise<void> {
  const db = await getLuminaDb();
  let targetVersion = 'lumina-v2-default';
  try {
    const manifestRes = await fetcher(resolveRuntimeAssetUrl('data/shards/manifest.json'));
    if (manifestRes.ok) {
      const m = (await manifestRes.json()) as { dictVersion?: string; wordbooksVersion?: string };
      targetVersion = `${m.dictVersion || ''}|${m.wordbooksVersion || ''}`;
    }
  } catch {
    // Proceed with default version
  }

  const currentVersion = await getMeta<string>('bundle_version');
  const seedComplete = await getMeta<boolean>('dict_seed_complete');
  if (seedComplete && currentVersion === targetVersion) {
    return;
  }

  await setMeta('dict_seed_status', { state: 'seeding', startedAt: Date.now() });

  // 1. Seed wordbooks first (small 1.4MB file -> instant Vocab shelf availability)
  const wbRes = await fetcher(resolveRuntimeAssetUrl('data/wordbooks.json'));
  if (wbRes.ok) {
    const wbData = (await wbRes.json()) as RawWordbooksFile;
    let totalItems = 0;
    for (const b of wbData.books) totalItems += b.words.length;
    let processedItems = 0;

    for (let bIdx = 0; bIdx < wbData.books.length; bIdx++) {
      const book = wbData.books[bIdx];
      const chapterSet = new Set<string>();
      for (const [, ch] of book.words) {
        if (ch) chapterSet.add(ch);
      }
      const cat: WordbookCategory =
        book.category === 'k12' || book.category === 'academic' || book.category === 'career'
          ? book.category
          : 'academic';

      await db.put('wordbooks_meta', {
        id: book.id,
        name: book.name,
        category: cat,
        description: book.description,
        wordCount: book.words.length,
        isBuiltin: true,
        sortOrder: bIdx + 1,
        chapters: Array.from(chapterSet),
        createdAt: Date.now(),
      });

      for (let i = 0; i < book.words.length; i += SEED_BATCH_SIZE) {
        const tx = db.transaction('wordbook_items', 'readwrite');
        const end = Math.min(book.words.length, i + SEED_BATCH_SIZE);
        for (let j = i; j < end; j++) {
          const [w, ch] = book.words[j];
          void tx.store.put({
            bookId: book.id,
            seq: j,
            word: String(w).toLowerCase(),
            chapter: String(ch || '未分组'),
          });
        }
        await tx.done;
        processedItems += end - i;
        onProgress?.('wordbooks', processedItems, totalItems);
        await yieldEventLoop();
      }
    }
  }

  // 2. Seed core ECDICT words & lemmas in 3,000-row chunks
  const dictRes = await fetcher(resolveRuntimeAssetUrl('data/ecdict-core.json'));
  if (dictRes.ok) {
    const ecdict = (await dictRes.json()) as RawEcdictFile;
    const wordEntries = Object.entries(ecdict.dict);
    for (let i = 0; i < wordEntries.length; i += SEED_BATCH_SIZE) {
      const tx = db.transaction('dict_words', 'readwrite');
      const end = Math.min(wordEntries.length, i + SEED_BATCH_SIZE);
      for (let j = i; j < end; j++) {
        const [word, tuple] = wordEntries[j];
        void tx.store.put(parseEcdictTuple(word, tuple));
      }
      await tx.done;
      onProgress?.('dict_words', end, wordEntries.length);
      await yieldEventLoop();
    }

    const lemmaEntries = Object.entries(ecdict.lemmas);
    for (let i = 0; i < lemmaEntries.length; i += SEED_BATCH_SIZE) {
      const tx = db.transaction('dict_lemmas', 'readwrite');
      const end = Math.min(lemmaEntries.length, i + SEED_BATCH_SIZE);
      for (let j = i; j < end; j++) {
        const [inflected, canonical] = lemmaEntries[j];
        void tx.store.put({
          inflected: inflected.toLowerCase(),
          canonical: canonical.toLowerCase(),
        });
      }
      await tx.done;
      onProgress?.('dict_lemmas', end, lemmaEntries.length);
      await yieldEventLoop();
    }
  }

  await setMeta('bundle_version', targetVersion);
  await setMeta('dict_seed_complete', true);
  await setMeta('dict_seed_status', { state: 'ready', completedAt: Date.now() });
}

// ---------------------------------------------------------------------------
// Unified Word Memory & Cross-Wordbook FSRS DAO
// ---------------------------------------------------------------------------
export async function getWordMemory(word: string): Promise<WordMemoryRecord | undefined> {
  const db = await getLuminaDb();
  return db.get('word_memory', word.trim().toLowerCase());
}

export async function getAllWordMemories(): Promise<WordMemoryRecord[]> {
  const db = await getLuminaDb();
  return db.getAll('word_memory');
}

export async function getFavoritedWordMemories(): Promise<WordMemoryRecord[]> {
  const db = await getLuminaDb();
  const range = IDBKeyRange.bound([1, 0], [1, Number.MAX_SAFE_INTEGER]);
  const rows = await db.getAllFromIndex('word_memory', 'by_saved', range);
  return rows.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function upsertWordMemory(record: WordMemoryRecord): Promise<WordMemoryRecord> {
  const db = await getLuminaDb();
  const normalized: WordMemoryRecord = {
    ...record,
    word: record.word.trim().toLowerCase(),
    updatedAt: Date.now(),
  };
  await db.put('word_memory', normalized);
  return normalized;
}

export async function saveFavoriteWord(input: {
  word: string;
  translation?: string;
  phonetic?: string;
  phoneticUs?: string;
  phoneticUk?: string;
  contextSentence?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  customNote?: string;
}): Promise<WordMemoryRecord> {
  const clean = input.word.trim().toLowerCase();
  const existing = await getWordMemory(clean);
  const now = Date.now();
  const merged: WordMemoryRecord = existing
    ? {
        ...existing,
        isFavorited: 1,
        translation: input.translation || existing.translation,
        phonetic: input.phonetic || existing.phonetic,
        phoneticUs: input.phoneticUs || existing.phoneticUs,
        phoneticUk: input.phoneticUk || existing.phoneticUk,
        contextSentence: input.contextSentence || existing.contextSentence,
        sourceUrl: input.sourceUrl || existing.sourceUrl,
        sourceTitle: input.sourceTitle || existing.sourceTitle,
        customNote: input.customNote !== undefined ? input.customNote : existing.customNote,
        lookupCount: existing.lookupCount + 1,
        updatedAt: now,
      }
    : createEmptyMemory(
        clean,
        {
          isFavorited: 1,
          translation: input.translation || '',
          phonetic: input.phonetic || '',
          phoneticUs: input.phoneticUs || '',
          phoneticUk: input.phoneticUk || '',
          contextSentence: input.contextSentence || '',
          sourceUrl: input.sourceUrl || '',
          sourceTitle: input.sourceTitle || '',
          customNote: input.customNote || '',
          lookupCount: 1,
        },
        now,
      );
  return upsertWordMemory(merged);
}

export async function removeFavoriteWord(word: string): Promise<void> {
  const existing = await getWordMemory(word);
  if (!existing) return;
  if (existing.reps === 0 && existing.status === 'new') {
    const db = await getLuminaDb();
    await db.delete('word_memory', existing.word);
  } else {
    await upsertWordMemory({ ...existing, isFavorited: 0 });
  }
}

export function todayDateKey(now = Date.now()): string {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function reviewWordWithFsrs(
  word: string,
  rating: FsrsRating,
  mode: StudyLogRecord['mode'] = 'flashcard',
  now = Date.now(),
): Promise<WordMemoryRecord> {
  const clean = word.trim().toLowerCase();
  const existing = (await getWordMemory(clean)) || createEmptyMemory(clean, {}, now);
  const next = scheduleFsrs(existing, rating, now);
  const updated: WordMemoryRecord = {
    ...existing,
    stability: next.stability,
    difficulty: next.difficulty,
    reps: next.reps,
    lapses: next.lapses,
    state: next.state,
    status: next.status,
    lastReviewAt: next.lastReviewAt,
    nextReviewAt: next.nextReviewAt,
    updatedAt: now,
  };
  const db = await getLuminaDb();
  const tx = db.transaction(['word_memory', 'study_logs'], 'readwrite');
  await tx.objectStore('word_memory').put(updated);
  await tx.objectStore('study_logs').add({
    dateKey: todayDateKey(now),
    word: clean,
    mode,
    rating,
    timestamp: now,
  });
  await tx.done;
  return updated;
}

export async function markWordMastered(word: string, now = Date.now()): Promise<WordMemoryRecord> {
  const clean = word.trim().toLowerCase();
  const existing = (await getWordMemory(clean)) || createEmptyMemory(clean, {}, now);
  const updated: WordMemoryRecord = {
    ...existing,
    status: 'mastered',
    state: 'review',
    stability: Math.max(existing.stability, 30),
    reps: Math.max(existing.reps, 2),
    lastReviewAt: now,
    nextReviewAt: now + 30 * 86_400_000,
    updatedAt: now,
  };
  return upsertWordMemory(updated);
}

export async function getUnmasteredHighlightWords(): Promise<string[]> {
  const all = await getAllWordMemories();
  const out: string[] = [];
  for (const m of all) {
    if (m.status !== 'mastered' && (m.isFavorited === 1 || m.reps > 0 || m.lookupCount > 0)) {
      if (/^[a-z][a-z-]{1,35}$/.test(m.word)) {
        out.push(m.word);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Wordbooks DAO
// ---------------------------------------------------------------------------
export async function getAllWordbooksMeta(): Promise<WordbookMetaRecord[]> {
  const db = await getLuminaDb();
  const rows = await db.getAllFromIndex('wordbooks_meta', 'by_sort');
  return rows;
}

export async function getWordbookItems(
  bookId: string,
  chapter?: string,
): Promise<WordbookItemRecord[]> {
  const db = await getLuminaDb();
  if (chapter && chapter !== 'all') {
    return db.getAllFromIndex('wordbook_items', 'by_book_chapter', [bookId, chapter]);
  }
  return db.getAllFromIndex('wordbook_items', 'by_book', bookId);
}

export async function createCustomWordbook(
  name: string,
  description: string,
  words: Array<{ word: string; chapter?: string }>,
): Promise<WordbookMetaRecord> {
  const db = await getLuminaDb();
  const id = `custom-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const uniqueWords: Array<{ word: string; chapter: string }> = [];
  const seen = new Set<string>();
  const chapters = new Set<string>();
  for (const item of words) {
    const w = item.word.trim().toLowerCase();
    if (!w || seen.has(w)) continue;
    seen.add(w);
    const ch = (item.chapter || '自定义').trim() || '自定义';
    chapters.add(ch);
    uniqueWords.push({ word: w, chapter: ch });
  }

  const existing = await db.getAll('wordbooks_meta');
  const meta: WordbookMetaRecord = {
    id,
    name: name.trim() || '新建词书',
    category: 'custom',
    description: description.trim() || '用户自定义词书',
    wordCount: uniqueWords.length,
    isBuiltin: false,
    sortOrder: existing.length + 100,
    chapters: Array.from(chapters),
    createdAt: Date.now(),
  };

  const tx = db.transaction(['wordbooks_meta', 'wordbook_items'], 'readwrite');
  await tx.objectStore('wordbooks_meta').put(meta);
  const itemStore = tx.objectStore('wordbook_items');
  for (let i = 0; i < uniqueWords.length; i++) {
    void itemStore.put({
      bookId: id,
      seq: i,
      word: uniqueWords[i].word,
      chapter: uniqueWords[i].chapter,
    });
  }
  await tx.done;
  return meta;
}

export async function deleteCustomWordbook(bookId: string): Promise<void> {
  const db = await getLuminaDb();
  const meta = await db.get('wordbooks_meta', bookId);
  if (!meta || meta.isBuiltin) return;

  const tx = db.transaction(['wordbooks_meta', 'wordbook_items'], 'readwrite');
  await tx.objectStore('wordbooks_meta').delete(bookId);
  const items = await tx.objectStore('wordbook_items').index('by_book').getAllKeys(bookId);
  for (const key of items) {
    void tx.objectStore('wordbook_items').delete(key);
  }
  await tx.done;
}

// ---------------------------------------------------------------------------
// Study Logs & Streak Stats
// ---------------------------------------------------------------------------
export async function getStudyStatsSummary(now = Date.now()): Promise<{
  completedToday: number;
  streakDays: number;
  totalReviews: number;
}> {
  const db = await getLuminaDb();
  const today = todayDateKey(now);
  const todayLogs = await db.getAllFromIndex('study_logs', 'by_date', today);
  const allLogs = await db.getAll('study_logs');
  const dates = new Set(allLogs.map((l) => l.dateKey));

  let streakDays = 0;
  const cursor = new Date(now);
  while (true) {
    const key = todayDateKey(cursor.getTime());
    if (dates.has(key)) {
      streakDays++;
      cursor.setDate(cursor.getDate() - 1);
    } else if (streakDays === 0) {
      // Allow streak to continue if user hasn't studied today yet but studied yesterday
      cursor.setDate(cursor.getDate() - 1);
      const yKey = todayDateKey(cursor.getTime());
      if (dates.has(yKey)) {
        streakDays++;
        cursor.setDate(cursor.getDate() - 1);
      } else {
        break;
      }
    } else {
      break;
    }
  }

  return {
    completedToday: todayLogs.length,
    streakDays,
    totalReviews: allLogs.length,
  };
}

// ---------------------------------------------------------------------------
// Documents Shelf DAO (Bilingual Reader)
// ---------------------------------------------------------------------------
export async function listDocuments(): Promise<DocumentRecord[]> {
  const db = await getLuminaDb();
  const docs = await db.getAllFromIndex('documents', 'by_updated');
  return docs.reverse();
}

export async function getDocument(docId: string): Promise<DocumentRecord | undefined> {
  const db = await getLuminaDb();
  return db.get('documents', docId);
}

export async function saveDocument(doc: DocumentRecord): Promise<void> {
  const db = await getLuminaDb();
  await db.put('documents', { ...doc, updatedAt: Date.now() });
}

export async function deleteDocument(docId: string): Promise<void> {
  const db = await getLuminaDb();
  await db.delete('documents', docId);
}

// ---------------------------------------------------------------------------
// Persistent TTS Audio Blob LRU Cache (max 400 items OR 35 MB)
// ---------------------------------------------------------------------------
export async function getCachedTtsAudio(cacheKey: string): Promise<TtsAudioCacheRecord | null> {
  try {
    const db = await getLuminaDb();
    const row = await db.get('tts_audio_cache', cacheKey);
    if (!row) return null;
    // Touch LRU timestamp asynchronously
    void db.put('tts_audio_cache', { ...row, lastAccessedAt: Date.now() }).catch(() => {});
    return row;
  } catch {
    return null;
  }
}

export async function putCachedTtsAudio(entry: Omit<TtsAudioCacheRecord, 'createdAt' | 'lastAccessedAt' | 'byteSize'>): Promise<void> {
  try {
    const db = await getLuminaDb();
    const now = Date.now();
    const record: TtsAudioCacheRecord = {
      ...entry,
      byteSize: entry.blob.size,
      createdAt: now,
      lastAccessedAt: now,
    };
    await db.put('tts_audio_cache', record);
    await evictTtsCacheIfNeeded();
  } catch {
    // Gracefully ignore storage errors
  }
}

export async function evictTtsCacheIfNeeded(): Promise<number> {
  const db = await getLuminaDb();
  const all = await db.getAllFromIndex('tts_audio_cache', 'by_accessed');
  let totalBytes = 0;
  for (const item of all) totalBytes += item.byteSize || 0;

  if (all.length <= TTS_CACHE_MAX_ITEMS && totalBytes <= TTS_CACHE_MAX_BYTES) {
    return 0;
  }

  let evicted = 0;
  const tx = db.transaction('tts_audio_cache', 'readwrite');
  for (const item of all) {
    if (all.length - evicted <= TTS_CACHE_MAX_ITEMS && totalBytes <= TTS_CACHE_MAX_BYTES) {
      break;
    }
    void tx.store.delete(item.cacheKey);
    totalBytes -= item.byteSize || 0;
    evicted++;
  }
  await tx.done;
  return evicted;
}

export async function clearTtsAudioCache(): Promise<void> {
  const db = await getLuminaDb();
  await db.clear('tts_audio_cache');
}

export async function getStorageOverview(): Promise<{
  dictWordCount: number;
  wordbookCount: number;
  memoryCount: number;
  documentCount: number;
  ttsCacheCount: number;
  ttsCacheBytes: number;
}> {
  const db = await getLuminaDb();
  const [dictWordCount, wordbookCount, memoryCount, documentCount, ttsAll] = await Promise.all([
    db.count('dict_words'),
    db.count('wordbooks_meta'),
    db.count('word_memory'),
    db.count('documents'),
    db.getAll('tts_audio_cache'),
  ]);
  const ttsCacheBytes = ttsAll.reduce((sum, item) => sum + (item.byteSize || 0), 0);
  return {
    dictWordCount,
    wordbookCount,
    memoryCount,
    documentCount,
    ttsCacheCount: ttsAll.length,
    ttsCacheBytes,
  };
}
