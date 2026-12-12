import { HIGHLIGHT_SET_STORAGE_KEY } from '../config/index.ts';
import { createEmptyMemory } from '../fsrs/index.ts';
import type { MemoryStatus, WordMemoryRecord } from '../types/index.ts';
import {
  createCustomWordbook,
  getLuminaDb,
  getMeta,
  getUnmasteredHighlightWords,
  setMeta,
} from './index.ts';

export interface LegacyVocabEntry {
  word?: string;
  text?: string;
  translation?: string;
  phonetic?: string;
  phoneticUs?: string;
  phoneticUk?: string;
  context?: string;
  contextSentence?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  status?: string;
  reviewCount?: number;
  reps?: number;
  nextReviewAt?: number;
  lastReviewedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  note?: string;
}

export interface LegacyBookProgressEntry {
  status?: string;
  reviewCount?: number;
  nextReviewAt?: number;
  lastReviewedAt?: number;
}

export interface LegacyCustomBook {
  id?: string;
  name?: string;
  description?: string;
  words?: Array<string | [string, string]>;
}

export interface StorageAdapter {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

const STATUS_RANK: Record<MemoryStatus, number> = {
  new: 0,
  learning: 1,
  mastered: 2,
};

function normalizeLegacyStatus(raw?: string): MemoryStatus {
  if (raw === 'mastered') return 'mastered';
  if (raw === 'learning' || raw === 'reviewing') return 'learning';
  return 'new';
}

function defaultChromeStorageAdapter(): StorageAdapter | null {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    return {
      get: (keys) => chrome.storage.local.get(keys),
      set: (items) => chrome.storage.local.set(items),
    };
  }
  return null;
}

export interface MigrationReport {
  skipped: boolean;
  migratedWords: number;
  migratedCustomBooks: number;
  highlightCount: number;
}

/**
 * Lossless one-time migrator from v1.7.x chrome.storage.local blobs into lumina_db_v2.
 * Never deletes original v1 keys so users can safely roll back without data loss.
 */
export async function migrateV1StorageToIdb(
  storageAdapter: StorageAdapter | null = defaultChromeStorageAdapter(),
): Promise<MigrationReport> {
  const alreadyMigrated = await getMeta<boolean>('v1_migrated');
  if (alreadyMigrated) {
    const words = await getUnmasteredHighlightWords();
    return { skipped: true, migratedWords: 0, migratedCustomBooks: 0, highlightCount: words.length };
  }

  if (!storageAdapter) {
    await setMeta('v1_migrated', true);
    return { skipped: false, migratedWords: 0, migratedCustomBooks: 0, highlightCount: 0 };
  }

  const legacyData = await storageAdapter.get([
    'luminaVocab',
    'luminaExtBookProgress',
    'luminaExtCustomBooks',
    'luminaExtVocabPrefs',
    'luminaExtStudyStats',
  ]);

  const now = Date.now();
  const mergedMap = new Map<string, WordMemoryRecord>();

  const mergeIntoMap = (wordRaw: string, incoming: Partial<WordMemoryRecord>) => {
    const word = wordRaw.trim().toLowerCase();
    if (!word) return;
    const prev = mergedMap.get(word);
    if (!prev) {
      mergedMap.set(word, createEmptyMemory(word, incoming, now));
      return;
    }

    const nextStatus =
      incoming.status && STATUS_RANK[incoming.status] > STATUS_RANK[prev.status]
        ? incoming.status
        : prev.status;

    // Pick earliest valid future/due review timestamp if both have one, otherwise whichever is non-zero
    let nextReviewAt = prev.nextReviewAt;
    if (incoming.nextReviewAt && incoming.nextReviewAt > 0) {
      if (!nextReviewAt || incoming.nextReviewAt < nextReviewAt) {
        nextReviewAt = incoming.nextReviewAt;
      }
    }

    const reps = Math.max(prev.reps, incoming.reps || 0);
    const stability = Math.max(
      prev.stability,
      incoming.stability || (nextStatus === 'mastered' ? 21 : reps > 0 ? 3 : 0),
    );

    mergedMap.set(word, {
      ...prev,
      status: nextStatus,
      state: nextStatus === 'new' && reps === 0 ? 'new' : 'review',
      isFavorited: prev.isFavorited === 1 || incoming.isFavorited === 1 ? 1 : 0,
      reps,
      stability,
      lastReviewAt: Math.max(prev.lastReviewAt, incoming.lastReviewAt || 0),
      nextReviewAt,
      translation: prev.translation || incoming.translation || '',
      phonetic: prev.phonetic || incoming.phonetic || '',
      phoneticUs: prev.phoneticUs || incoming.phoneticUs || '',
      phoneticUk: prev.phoneticUk || incoming.phoneticUk || '',
      contextSentence: prev.contextSentence || incoming.contextSentence || '',
      sourceUrl: prev.sourceUrl || incoming.sourceUrl || '',
      sourceTitle: prev.sourceTitle || incoming.sourceTitle || '',
      customNote: prev.customNote || incoming.customNote || '',
      lookupCount: Math.max(prev.lookupCount, incoming.lookupCount || 1),
      updatedAt: Math.max(prev.updatedAt, incoming.updatedAt || now),
    });
  };

  // 1. Migrate personal vocabulary list (luminaVocab)
  const legacyVocab = Array.isArray(legacyData.luminaVocab)
    ? (legacyData.luminaVocab as LegacyVocabEntry[])
    : [];
  for (const item of legacyVocab) {
    const word = String(item.word || item.text || '').trim().toLowerCase();
    if (!word) continue;
    const status = normalizeLegacyStatus(item.status);
    const reps = Number(item.reps ?? item.reviewCount ?? (status === 'mastered' ? 3 : status === 'learning' ? 1 : 0));
    mergeIntoMap(word, {
      status,
      state: status === 'new' && reps === 0 ? 'new' : 'review',
      isFavorited: 1,
      reps,
      stability: status === 'mastered' ? 21 : reps > 0 ? 3 : 0,
      lastReviewAt: Number(item.lastReviewedAt || 0),
      nextReviewAt: Number(item.nextReviewAt || 0),
      translation: String(item.translation || ''),
      phonetic: String(item.phonetic || ''),
      phoneticUs: String(item.phoneticUs || item.phonetic || ''),
      phoneticUk: String(item.phoneticUk || ''),
      contextSentence: String(item.contextSentence || item.context || ''),
      sourceUrl: String(item.sourceUrl || ''),
      sourceTitle: String(item.sourceTitle || ''),
      customNote: String(item.note || ''),
      lookupCount: 1,
      createdAt: Number(item.createdAt || now),
      updatedAt: Number(item.updatedAt || now),
    });
  }

  // 2. Migrate cross-book progress (luminaExtBookProgress: { "bookId:word": { status, reviewCount, nextReviewAt } })
  const bookProgress =
    legacyData.luminaExtBookProgress && typeof legacyData.luminaExtBookProgress === 'object'
      ? (legacyData.luminaExtBookProgress as Record<string, LegacyBookProgressEntry>)
      : {};
  for (const [compositeKey, entry] of Object.entries(bookProgress)) {
    const colonIdx = compositeKey.indexOf(':');
    const word = (colonIdx >= 0 ? compositeKey.slice(colonIdx + 1) : compositeKey).trim().toLowerCase();
    if (!word || !entry) continue;
    const status = normalizeLegacyStatus(entry.status);
    const reps = Number(entry.reviewCount || (status === 'mastered' ? 3 : status === 'learning' ? 1 : 0));
    mergeIntoMap(word, {
      status,
      state: status === 'new' && reps === 0 ? 'new' : 'review',
      reps,
      stability: status === 'mastered' ? 21 : reps > 0 ? 3 : 0,
      lastReviewAt: Number(entry.lastReviewedAt || 0),
      nextReviewAt: Number(entry.nextReviewAt || 0),
    });
  }

  // Write merged memory records into IndexedDB
  const db = await getLuminaDb();
  if (mergedMap.size > 0) {
    const tx = db.transaction('word_memory', 'readwrite');
    for (const record of mergedMap.values()) {
      void tx.store.put(record);
    }
    await tx.done;
  }

  // 3. Migrate custom wordbooks
  let migratedCustomBooks = 0;
  const legacyCustomBooks = Array.isArray(legacyData.luminaExtCustomBooks)
    ? (legacyData.luminaExtCustomBooks as LegacyCustomBook[])
    : [];
  for (const book of legacyCustomBooks) {
    if (!book?.name || !Array.isArray(book.words) || book.words.length === 0) continue;
    const normalizedWords = book.words.map((entry) =>
      Array.isArray(entry)
        ? { word: String(entry[0] || ''), chapter: String(entry[1] || '自定义') }
        : { word: String(entry || ''), chapter: '自定义' },
    );
    await createCustomWordbook(book.name, book.description || '从 v1.7.x 迁移的自定义词书', normalizedWords);
    migratedCustomBooks++;
  }

  // Preserve prefs / study stats metadata if present
  if (legacyData.luminaExtVocabPrefs) {
    await setMeta('v1_vocab_prefs_backup', legacyData.luminaExtVocabPrefs);
  }
  if (legacyData.luminaExtStudyStats) {
    await setMeta('v1_study_stats_backup', legacyData.luminaExtStudyStats);
  }

  // Sync compact highlight word set to chrome.storage.local (leaving original v1 keys intact)
  const highlightWords = await getUnmasteredHighlightWords();
  await storageAdapter.set({
    [HIGHLIGHT_SET_STORAGE_KEY]: highlightWords,
    luminaV1MigrationBackupFlag: {
      migratedAt: now,
      migratedWords: mergedMap.size,
      migratedCustomBooks,
    },
  });

  await setMeta('v1_migrated', true);
  return {
    skipped: false,
    migratedWords: mergedMap.size,
    migratedCustomBooks,
    highlightCount: highlightWords.length,
  };
}

export async function syncHighlightSetToStorage(
  storageAdapter: StorageAdapter | null = defaultChromeStorageAdapter(),
): Promise<string[]> {
  const words = await getUnmasteredHighlightWords();
  if (storageAdapter) {
    await storageAdapter.set({ [HIGHLIGHT_SET_STORAGE_KEY]: words });
  }
  return words;
}
