import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  ECDICT_SEED_WORDS,
  PRESET_WORDBOOKS,
  type SeedWordRecord,
  type WordbookCategory,
} from '../data/ecdictSeed';

const DAY_MS = 24 * 60 * 60 * 1000;
const ALLOWED_CATEGORIES = new Set<WordbookCategory>(['custom', 'k12', 'university', 'abroad', 'career']);
const ALLOWED_STATUSES = new Set(['new', 'learning', 'mastered']);

export interface DictExample {
  en: string;
  zh: string;
}

export interface DictCognate {
  word: string;
  gloss: string;
}

export interface DictionaryWord {
  word: string;
  sw: string;
  phonetic: string;
  phoneticUk: string;
  phoneticUs: string;
  definition: string;
  translation: string;
  pos: string;
  collins: number;
  oxford: 0 | 1;
  tag: string;
  bnc: number;
  frq: number;
  exchange: string;
  etymologySummary: string;
  etymologyMnemonic: string;
  cognates: DictCognate[];
  examples: DictExample[];
  source: string;
  updatedAt: number;
  inBookIds?: string[];
}

export interface WordbookSummary {
  id: string;
  name: string;
  category: WordbookCategory;
  stageLabel: string;
  description: string;
  sourceRef: string;
  isPreset: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  totalCount: number;
  dueCount: number;
  newCount: number;
  learningCount: number;
  masteredCount: number;
  hotCount: number;
}

export interface BookWordEntry {
  id: string;
  bookId: string;
  word: string;
  orderIndex: number;
  chapter: string;
  status: 'new' | 'learning' | 'mastered';
  lookupCount: number;
  reviewCount: number;
  nextReviewAt: number;
  userNote: string;
  tags: string[];
  sourceTitle: string;
  sourceUrl: string;
  sourceDomain: string;
  customContextEn: string;
  customContextZh: string;
  addedAt: number;
  updatedAt: number;
  // Joined from ECDICT base `words` table
  phonetic: string;
  phoneticUk: string;
  phoneticUs: string;
  definition: string;
  translation: string;
  pos: string;
  collins: number;
  oxford: 0 | 1;
  tag: string;
  bnc: number;
  frq: number;
  exchange: string;
  etymologySummary: string;
  etymologyMnemonic: string;
  cognates: DictCognate[];
  examples: DictExample[];
  dictSource: string;
  inBookIds: string[];
}

export interface DictionarySectionFoldPrefs {
  zhDefinition: boolean;
  enDefinition: boolean;
  exchange: boolean;
  frequency: boolean;
  etymology: boolean;
  examples: boolean;
  notes: boolean;
}

export interface VocabUserPrefs {
  activeBookId: string;
  activeCategory: 'all' | WordbookCategory;
  bookShelfCollapsed: boolean;
  dictLookupCollapsed: boolean;
  sortBy: 'order' | 'alpha' | 'freq' | 'due' | 'recent';
  sections: DictionarySectionFoldPrefs;
}

export const DEFAULT_SECTION_FOLD_PREFS: DictionarySectionFoldPrefs = {
  zhDefinition: true,
  enDefinition: false,
  exchange: true,
  frequency: true,
  etymology: true,
  examples: true,
  notes: false,
};

export const DEFAULT_USER_PREFS: VocabUserPrefs = {
  activeBookId: 'my-favorites',
  activeCategory: 'all',
  bookShelfCollapsed: false,
  dictLookupCollapsed: false,
  sortBy: 'order',
  sections: { ...DEFAULT_SECTION_FOLD_PREFS },
};

export interface SqlitePackageMeta {
  fileName: string;
  fileSizeBytes: number;
  totalBaseWords: number;
  totalMappings: number;
  totalBooks: number;
  schemaVersion: string;
}

function stripWordKey(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function normalizeDictWord(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/^[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .slice(0, 80);
}

function safeParseJson<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function sanitizeTagsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = String(item || '')
      .trim()
      .replace(/^#+/, '')
      .replace(/\s+/g, ' ')
      .slice(0, 24);
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 8) break;
  }
  return out;
}

function sanitizeUserPrefs(raw: unknown): VocabUserPrefs {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawSections =
    obj.sections && typeof obj.sections === 'object'
      ? (obj.sections as Record<string, unknown>)
      : {};
  const sections: DictionarySectionFoldPrefs = {
    zhDefinition:
      typeof rawSections.zhDefinition === 'boolean'
        ? rawSections.zhDefinition
        : DEFAULT_SECTION_FOLD_PREFS.zhDefinition,
    enDefinition:
      typeof rawSections.enDefinition === 'boolean'
        ? rawSections.enDefinition
        : DEFAULT_SECTION_FOLD_PREFS.enDefinition,
    exchange:
      typeof rawSections.exchange === 'boolean'
        ? rawSections.exchange
        : DEFAULT_SECTION_FOLD_PREFS.exchange,
    frequency:
      typeof rawSections.frequency === 'boolean'
        ? rawSections.frequency
        : DEFAULT_SECTION_FOLD_PREFS.frequency,
    etymology:
      typeof rawSections.etymology === 'boolean'
        ? rawSections.etymology
        : DEFAULT_SECTION_FOLD_PREFS.etymology,
    examples:
      typeof rawSections.examples === 'boolean'
        ? rawSections.examples
        : DEFAULT_SECTION_FOLD_PREFS.examples,
    notes:
      typeof rawSections.notes === 'boolean'
        ? rawSections.notes
        : DEFAULT_SECTION_FOLD_PREFS.notes,
  };

  const activeCategory =
    obj.activeCategory === 'all' || ALLOWED_CATEGORIES.has(obj.activeCategory as WordbookCategory)
      ? (obj.activeCategory as 'all' | WordbookCategory)
      : DEFAULT_USER_PREFS.activeCategory;

  const sortBy =
    obj.sortBy === 'order' ||
    obj.sortBy === 'alpha' ||
    obj.sortBy === 'freq' ||
    obj.sortBy === 'due' ||
    obj.sortBy === 'recent'
      ? obj.sortBy
      : DEFAULT_USER_PREFS.sortBy;

  return {
    activeBookId:
      typeof obj.activeBookId === 'string' && obj.activeBookId.trim()
        ? obj.activeBookId.trim().slice(0, 80)
        : DEFAULT_USER_PREFS.activeBookId,
    activeCategory,
    bookShelfCollapsed:
      typeof obj.bookShelfCollapsed === 'boolean'
        ? obj.bookShelfCollapsed
        : DEFAULT_USER_PREFS.bookShelfCollapsed,
    dictLookupCollapsed:
      typeof obj.dictLookupCollapsed === 'boolean'
        ? obj.dictLookupCollapsed
        : DEFAULT_USER_PREFS.dictLookupCollapsed,
    sortBy,
    sections,
  };
}

function sanitizeHttpUrl(raw?: string): string {
  const s = String(raw || '').trim().slice(0, 500);
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href.slice(0, 500);
    }
    return '';
  } catch {
    return '';
  }
}

function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      result.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur);
  return result;
}

class LocalEcdictSqlite {
  private readonly dbPath: string;
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = this.openHealthyDatabase(dbPath);
    try {
      this.initSchema();
      this.seedDefaults();
      this.hydrateFromBundledOfflineFilesIfNeeded();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/malformed|corrupt|not a database/i.test(msg)) {
        console.warn('[ecdictDb] Detected corrupted SQLite during startup, rebuilding from bundled offline dictionary...');
        this.recreateCorruptedDatabase();
        this.initSchema();
        this.seedDefaults();
        this.hydrateFromBundledOfflineFilesIfNeeded();
      } else {
        throw err;
      }
    }
  }

  private openHealthyDatabase(dbPath: string): DatabaseSync {
    const db = new DatabaseSync(dbPath);
    try {
      const checkRow = db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined;
      const status = checkRow ? String(Object.values(checkRow)[0] || '').toLowerCase() : 'ok';
      if (status !== 'ok') {
        throw new Error(`SQLite quick_check failed: ${status}`);
      }
      return db;
    } catch (err) {
      console.warn('[ecdictDb] SQLite integrity check failed, recreating database cleanly:', err);
      try {
        db.close();
      } catch {
        // ignore close errors
      }
      for (const suffix of ['', '-wal', '-shm']) {
        try {
          fs.unlinkSync(`${dbPath}${suffix}`);
        } catch {
          // ignore missing files
        }
      }
      return new DatabaseSync(dbPath);
    }
  }

  private recreateCorruptedDatabase(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors
    }
    for (const suffix of ['', '-wal', '-shm']) {
      try {
        fs.unlinkSync(`${this.dbPath}${suffix}`);
      } catch {
        // ignore missing files
      }
    }
    this.db = new DatabaseSync(this.dbPath);
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS words (
        word TEXT PRIMARY KEY COLLATE NOCASE,
        sw TEXT NOT NULL,
        phonetic TEXT DEFAULT '',
        phonetic_uk TEXT DEFAULT '',
        phonetic_us TEXT DEFAULT '',
        definition TEXT DEFAULT '',
        translation TEXT DEFAULT '',
        pos TEXT DEFAULT '',
        collins INTEGER DEFAULT 0,
        oxford INTEGER DEFAULT 0,
        tag TEXT DEFAULT '',
        bnc INTEGER DEFAULT 0,
        frq INTEGER DEFAULT 0,
        exchange TEXT DEFAULT '',
        etymology_summary TEXT DEFAULT '',
        etymology_mnemonic TEXT DEFAULT '',
        cognates_json TEXT DEFAULT '[]',
        examples_json TEXT DEFAULT '[]',
        source TEXT DEFAULT 'ecdict-seed',
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_words_sw ON words(sw);
      CREATE INDEX IF NOT EXISTS idx_words_bnc ON words(bnc);
      CREATE INDEX IF NOT EXISTS idx_words_frq ON words(frq);
      CREATE INDEX IF NOT EXISTS idx_words_tag ON words(tag);

      CREATE TABLE IF NOT EXISTS word_forms (
        form TEXT PRIMARY KEY COLLATE NOCASE,
        lemma TEXT NOT NULL COLLATE NOCASE
      );
      CREATE INDEX IF NOT EXISTS idx_word_forms_lemma ON word_forms(lemma);

      CREATE TABLE IF NOT EXISTS wordbooks (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'custom',
        stage_label TEXT NOT NULL DEFAULT '自定义',
        description TEXT DEFAULT '',
        source_ref TEXT DEFAULT '',
        is_preset INTEGER NOT NULL DEFAULT 0,
        sort_order INTEGER NOT NULL DEFAULT 100,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS wordbook_words (
        book_id TEXT NOT NULL,
        word TEXT NOT NULL COLLATE NOCASE,
        order_index INTEGER NOT NULL DEFAULT 0,
        chapter TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'new',
        lookup_count INTEGER NOT NULL DEFAULT 1,
        review_count INTEGER NOT NULL DEFAULT 0,
        next_review_at INTEGER NOT NULL DEFAULT 0,
        user_note TEXT DEFAULT '',
        tags_json TEXT DEFAULT '[]',
        source_title TEXT DEFAULT '',
        source_url TEXT DEFAULT '',
        source_domain TEXT DEFAULT '',
        custom_context_en TEXT DEFAULT '',
        custom_context_zh TEXT DEFAULT '',
        added_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (book_id, word),
        FOREIGN KEY (book_id) REFERENCES wordbooks(id) ON DELETE CASCADE,
        FOREIGN KEY (word) REFERENCES words(word) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_wbw_book ON wordbook_words(book_id, order_index);
      CREATE INDEX IF NOT EXISTS idx_wbw_word ON wordbook_words(word);
      CREATE INDEX IF NOT EXISTS idx_wbw_status ON wordbook_words(book_id, status, next_review_at);
      CREATE INDEX IF NOT EXISTS idx_wbw_chapter ON wordbook_words(book_id, chapter);

      CREATE TABLE IF NOT EXISTS user_prefs (
        pref_key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  private seedDefaults(): void {
    const now = Date.now();
    const insertWord = this.db.prepare(`
      INSERT OR IGNORE INTO words (
        word, sw, phonetic, phonetic_uk, phonetic_us, definition, translation, pos,
        collins, oxford, tag, bnc, frq, exchange, etymology_summary, etymology_mnemonic,
        cognates_json, examples_json, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ecdict-seed', ?)
    `);

    const insertBook = this.db.prepare(`
      INSERT OR IGNORE INTO wordbooks (
        id, name, category, stage_label, description, source_ref, is_preset, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const countBookWords = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM wordbook_words WHERE book_id = ?`,
    );

    const insertBookWord = this.db.prepare(`
      INSERT OR IGNORE INTO wordbook_words (
        book_id, word, order_index, chapter, status, lookup_count, review_count, next_review_at,
        user_note, tags_json, source_title, source_url, source_domain, custom_context_en, custom_context_zh,
        added_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?, '', ?, '', '', ?, ?)
    `);

    this.db.exec('BEGIN');
    try {
      for (const w of ECDICT_SEED_WORDS) {
        const norm = normalizeDictWord(w.word);
        if (!norm) continue;
        insertWord.run(
          norm,
          stripWordKey(norm),
          w.phoneticUs || w.phoneticUk || '',
          w.phoneticUk || '',
          w.phoneticUs || '',
          w.definition || '',
          w.translation || '',
          w.pos || '',
          w.collins || 0,
          w.oxford || 0,
          w.tag || '',
          w.bnc || 0,
          w.frq || 0,
          w.exchange || '',
          w.etymologySummary || '',
          w.etymologyMnemonic || '',
          JSON.stringify(w.cognates || []),
          JSON.stringify(w.examples || []),
          now,
        );
      }

      for (const book of PRESET_WORDBOOKS) {
        insertBook.run(
          book.id,
          book.name,
          book.category,
          book.stageLabel,
          book.description,
          book.sourceRef,
          book.isPreset ? 1 : 0,
          book.sortOrder,
          now,
          now,
        );

        const existingRow = countBookWords.get(book.id) as { cnt?: number } | undefined;
        const existingCount = Number(existingRow?.cnt || 0);
        // Seed preset entries only if the book is currently empty (respects user deletions/progress later)
        if (existingCount === 0) {
          book.entries.forEach((entry, idx) => {
            const normWord = normalizeDictWord(entry.word);
            if (!normWord) return;
            const status = book.id === 'my-favorites' && idx === 0 ? 'learning' : 'new';
            const lookupCount = book.id === 'my-favorites' ? Math.max(1, 3 - idx) : 1;
            const reviewCount = book.id === 'my-favorites' && idx === 0 ? 1 : 0;
            const nextReviewAt = now - 60_000 * (idx + 1);
            insertBookWord.run(
              book.id,
              normWord,
              idx + 1,
              entry.chapter || '',
              status,
              lookupCount,
              reviewCount,
              nextReviewAt,
              JSON.stringify(entry.tags || []),
              entry.sourceTitle || '',
              entry.sourceDomain || '',
              now - (book.entries.length - idx) * 60_000,
              now - (book.entries.length - idx) * 60_000,
            );
          });
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * When the local 193 MB full SQLite file isn't present (e.g. after a fresh GitHub clone
   * or container restart where `data/*.sqlite` is gitignored), automatically hydrate SQLite
   * from the committed `chrome-extension/data/ecdict-core.json` (38,626 words + 58,153 lemmas)
   * and `chrome-extension/data/wordbooks.json` (11 preset exam wordbooks, 54,839 mappings)
   * in ~1.5 seconds so both Web Studio and Extension ZIP have full wordbooks immediately.
   */
  private hydrateFromBundledOfflineFilesIfNeeded(): void {
    const countRow = this.db.prepare(`SELECT COUNT(*) AS cnt FROM words`).get() as { cnt?: number } | undefined;
    const wordCount = Number(countRow?.cnt || 0);
    if (wordCount >= 5000) return;

    const extDataDir = path.resolve(process.cwd(), 'chrome-extension', 'data');
    const corePath = path.join(extDataDir, 'ecdict-core.json');
    const booksPath = path.join(extDataDir, 'wordbooks.json');
    if (!fs.existsSync(corePath) || !fs.existsSync(booksPath)) return;

    let coreParsed: {
      dict?: Record<string, unknown[]>;
      lemmas?: Record<string, string>;
    };
    let booksParsed: {
      books?: Array<{
        id: string;
        name: string;
        category?: string;
        description?: string;
        words?: Array<string | [string, string]>;
      }>;
    };

    try {
      coreParsed = JSON.parse(fs.readFileSync(corePath, 'utf-8')) as typeof coreParsed;
      booksParsed = JSON.parse(fs.readFileSync(booksPath, 'utf-8')) as typeof booksParsed;
    } catch (err) {
      console.warn('[ecdictDb] Failed to parse bundled offline JSONs for hydration:', err);
      return;
    }

    const dictObj = coreParsed.dict || {};
    const lemmasObj = coreParsed.lemmas || {};
    const booksList = Array.isArray(booksParsed.books) ? booksParsed.books : [];
    const dictKeys = Object.keys(dictObj);
    if (dictKeys.length < 1000 || booksList.length === 0) return;

    const stageLabelMap: Record<string, string> = {
      'preset-primary': 'K12 · 小学',
      'preset-junior': 'K12 · 初中',
      'preset-senior': 'K12 · 高中',
      'preset-cet4': '大学 · 四级',
      'preset-cet6': '大学 · 六级',
      'preset-kaoyan': '大学 · 考研',
      'preset-toefl': '留学 · 托福',
      'preset-toefl-xdf': '留学 · 托福分类',
      'preset-ielts': '留学 · 雅思',
      'preset-gre': '留学 · GRE',
      'preset-toeic': '职场 · 托业',
    };
    const sortOrderMap: Record<string, number> = {
      'preset-primary': 10,
      'preset-junior': 20,
      'preset-senior': 30,
      'preset-cet4': 40,
      'preset-cet6': 50,
      'preset-kaoyan': 60,
      'preset-toefl': 70,
      'preset-toefl-xdf': 72,
      'preset-ielts': 75,
      'preset-gre': 80,
      'preset-toeic': 90,
    };

    const now = Date.now();
    const upsertWord = this.db.prepare(`
      INSERT INTO words (
        word, sw, phonetic, phonetic_uk, phonetic_us, definition, translation, pos,
        collins, oxford, tag, bnc, frq, exchange, etymology_summary, etymology_mnemonic,
        cognates_json, examples_json, source, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ecdict-core-bundle', ?)
      ON CONFLICT(word) DO UPDATE SET
        phonetic = CASE WHEN excluded.phonetic != '' THEN excluded.phonetic ELSE words.phonetic END,
        phonetic_us = CASE WHEN words.phonetic_us != '' THEN words.phonetic_us ELSE excluded.phonetic_us END,
        phonetic_uk = CASE WHEN words.phonetic_uk != '' THEN words.phonetic_uk ELSE excluded.phonetic_uk END,
        definition = CASE WHEN excluded.definition != '' THEN excluded.definition ELSE words.definition END,
        translation = CASE WHEN excluded.translation != '' THEN excluded.translation ELSE words.translation END,
        pos = CASE WHEN excluded.pos != '' THEN excluded.pos ELSE words.pos END,
        collins = CASE WHEN excluded.collins > 0 THEN excluded.collins ELSE words.collins END,
        oxford = CASE WHEN excluded.oxford = 1 THEN 1 ELSE words.oxford END,
        tag = CASE WHEN excluded.tag != '' THEN excluded.tag ELSE words.tag END,
        bnc = CASE WHEN excluded.bnc > 0 THEN excluded.bnc ELSE words.bnc END,
        frq = CASE WHEN excluded.frq > 0 THEN excluded.frq ELSE words.frq END,
        exchange = CASE WHEN excluded.exchange != '' THEN excluded.exchange ELSE words.exchange END,
        etymology_summary = CASE WHEN excluded.etymology_summary != '' THEN excluded.etymology_summary ELSE words.etymology_summary END,
        etymology_mnemonic = CASE WHEN excluded.etymology_mnemonic != '' THEN excluded.etymology_mnemonic ELSE words.etymology_mnemonic END,
        cognates_json = CASE WHEN excluded.cognates_json != '[]' THEN excluded.cognates_json ELSE words.cognates_json END,
        examples_json = CASE WHEN excluded.examples_json != '[]' THEN excluded.examples_json ELSE words.examples_json END,
        updated_at = excluded.updated_at
    `);

    const insertLemma = this.db.prepare(
      `INSERT OR IGNORE INTO word_forms (form, lemma) VALUES (?, ?)`,
    );

    const upsertBook = this.db.prepare(`
      INSERT INTO wordbooks (
        id, name, category, stage_label, description, source_ref, is_preset, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'chrome-extension/data', 1, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        category = excluded.category,
        stage_label = excluded.stage_label,
        description = excluded.description,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at
    `);

    const countBookWords = this.db.prepare(
      `SELECT COUNT(*) AS cnt FROM wordbook_words WHERE book_id = ?`,
    );
    const deleteUnstudiedSeedWords = this.db.prepare(
      `DELETE FROM wordbook_words WHERE book_id = ? AND status = 'new' AND review_count = 0 AND user_note = ''`,
    );
    const upsertBookWord = this.db.prepare(`
      INSERT INTO wordbook_words (
        book_id, word, order_index, chapter, status, lookup_count, review_count, next_review_at,
        user_note, tags_json, source_title, source_url, source_domain, custom_context_en, custom_context_zh,
        added_at, updated_at
      ) VALUES (?, ?, ?, ?, 'new', 1, 0, 0, '', '[]', '', '', 'ecdict-core-bundle', '', '', ?, ?)
      ON CONFLICT(book_id, word) DO UPDATE SET
        order_index = excluded.order_index,
        chapter = excluded.chapter,
        updated_at = excluded.updated_at
    `);

    const t0 = Date.now();
    this.db.exec('BEGIN');
    try {
      for (const rawWord of dictKeys) {
        const norm = normalizeDictWord(rawWord);
        if (!norm) continue;
        const row = dictObj[rawWord];
        if (!Array.isArray(row)) continue;
        const ph = String(row[0] || '');
        const translation = String(row[1] || '');
        const definition = String(row[2] || '');
        const pos = String(row[3] || '');
        const tag = String(row[4] || '');
        const collins = Number(row[5] || 0);
        const oxford = Number(row[6] || 0) === 1 ? 1 : 0;
        const bnc = Number(row[7] || 0);
        const frq = Number(row[8] || 0);
        const exchange = String(row[9] || '');
        const etymSummary = String(row[10] || '');
        const etymMnemonic = String(row[11] || '');
        const cognatesJson = Array.isArray(row[12]) ? JSON.stringify(row[12]) : '[]';
        const examplesJson = Array.isArray(row[13]) ? JSON.stringify(row[13]) : '[]';

        upsertWord.run(
          norm,
          stripWordKey(norm),
          ph,
          ph,
          ph,
          definition,
          translation,
          pos,
          collins,
          oxford,
          tag,
          bnc,
          frq,
          exchange,
          etymSummary,
          etymMnemonic,
          cognatesJson,
          examplesJson,
          now,
        );
      }

      for (const [form, lemma] of Object.entries(lemmasObj)) {
        if (form && lemma) insertLemma.run(form, lemma);
      }

      booksList.forEach((book, bIdx) => {
        if (!book?.id || !book?.name) return;
        const stageLabel = stageLabelMap[book.id] || book.category || '考试词书';
        const sortOrder = sortOrderMap[book.id] ?? 100 + bIdx;
        upsertBook.run(
          book.id,
          book.name,
          book.category || 'exam',
          stageLabel,
          book.description || '',
          sortOrder,
          now,
          now,
        );

        const words = Array.isArray(book.words) ? book.words : [];
        if (words.length === 0) return;

        const existingCnt = Number((countBookWords.get(book.id) as { cnt?: number } | undefined)?.cnt || 0);
        if (existingCnt < Math.floor(words.length * 0.5)) {
          deleteUnstudiedSeedWords.run(book.id);
          for (let i = 0; i < words.length; i++) {
            const item = words[i];
            const rawW = Array.isArray(item) ? item[0] : item;
            const chapter = Array.isArray(item) ? String(item[1] || '') : '';
            const norm = normalizeDictWord(String(rawW || ''));
            if (!norm) continue;
            // Ensure word exists in words table to satisfy FK even if edge case
            if (!dictObj[norm] && !dictObj[String(rawW || '')]) {
              upsertWord.run(norm, stripWordKey(norm), '', '', '', '', '', '', 0, 0, '', 0, 0, '', '', '', '[]', '[]', now);
            }
            upsertBookWord.run(book.id, norm, i + 1, chapter, now, now);
          }
        }
      });

      this.db.exec('COMMIT');
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        // non-fatal checkpoint
      }
      console.log(
        `[ecdictDb] Hydrated SQLite from chrome-extension/data/ in ${Date.now() - t0}ms (${dictKeys.length} words, ${booksList.length} preset books).`,
      );
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      console.warn('[ecdictDb] Hydration failed, keeping seed defaults:', err);
    }
  }

  private mapWordRow(row: Record<string, unknown>, inBookIds?: string[]): DictionaryWord {
    return {
      word: String(row.word || ''),
      sw: String(row.sw || ''),
      phonetic: String(row.phonetic || ''),
      phoneticUk: String(row.phonetic_uk || ''),
      phoneticUs: String(row.phonetic_us || ''),
      definition: String(row.definition || ''),
      translation: String(row.translation || ''),
      pos: String(row.pos || ''),
      collins: Number(row.collins || 0),
      oxford: Number(row.oxford || 0) === 1 ? 1 : 0,
      tag: String(row.tag || ''),
      bnc: Number(row.bnc || 0),
      frq: Number(row.frq || 0),
      exchange: String(row.exchange || ''),
      etymologySummary: String(row.etymology_summary || ''),
      etymologyMnemonic: String(row.etymology_mnemonic || ''),
      cognates: safeParseJson<DictCognate[]>(row.cognates_json, []),
      examples: safeParseJson<DictExample[]>(row.examples_json, []),
      source: String(row.source || 'ecdict-seed'),
      updatedAt: Number(row.updated_at || Date.now()),
      ...(inBookIds ? { inBookIds } : {}),
    };
  }

  getSqliteMeta(): SqlitePackageMeta {
    let fileSizeBytes = 0;
    try {
      const pageCount = Number((this.db.prepare('PRAGMA page_count').get() as { page_count?: number })?.page_count || 0);
      const pageSize = Number((this.db.prepare('PRAGMA page_size').get() as { page_size?: number })?.page_size || 0);
      fileSizeBytes = pageCount * pageSize;
    } catch {
      fileSizeBytes = 0;
    }
    if (fileSizeBytes <= 0) {
      try {
        fileSizeBytes = fs.statSync(this.dbPath).size;
      } catch {
        fileSizeBytes = 0;
      }
    }
    const wordsCnt = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM words').get() as { cnt?: number })?.cnt || 0,
    );
    const mapCnt = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM wordbook_words').get() as { cnt?: number })?.cnt || 0,
    );
    const bookCnt = Number(
      (this.db.prepare('SELECT COUNT(*) AS cnt FROM wordbooks').get() as { cnt?: number })?.cnt || 0,
    );
    return {
      fileName: 'lumina-ecdict-offline.sqlite',
      fileSizeBytes,
      totalBaseWords: wordsCnt,
      totalMappings: mapCnt,
      totalBooks: bookCnt,
      schemaVersion: 'ecdict-sqlite-v1',
    };
  }

  getUserPrefs(): VocabUserPrefs {
    const row = this.db
      .prepare('SELECT value_json FROM user_prefs WHERE pref_key = ?')
      .get('vocab_ui_prefs') as { value_json?: string } | undefined;
    if (!row?.value_json) return { ...DEFAULT_USER_PREFS, sections: { ...DEFAULT_SECTION_FOLD_PREFS } };
    return sanitizeUserPrefs(safeParseJson(row.value_json, DEFAULT_USER_PREFS));
  }

  saveUserPrefs(patch: Partial<VocabUserPrefs>): VocabUserPrefs {
    const current = this.getUserPrefs();
    const merged = sanitizeUserPrefs({
      ...current,
      ...patch,
      sections: {
        ...current.sections,
        ...(patch.sections && typeof patch.sections === 'object' ? patch.sections : {}),
      },
    });
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO user_prefs (pref_key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(pref_key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run('vocab_ui_prefs', JSON.stringify(merged), now);
    return merged;
  }

  listWordbooks(): WordbookSummary[] {
    const now = Date.now();
    const rows = this.db
      .prepare(
        `SELECT
           wb.id,
           wb.name,
           wb.category,
           wb.stage_label,
           wb.description,
           wb.source_ref,
           wb.is_preset,
           wb.sort_order,
           wb.created_at,
           wb.updated_at,
           COUNT(wbw.word) AS total_count,
           SUM(CASE WHEN wbw.word IS NOT NULL AND wbw.status != 'mastered' AND wbw.next_review_at <= ? THEN 1 ELSE 0 END) AS due_count,
           SUM(CASE WHEN wbw.status = 'new' THEN 1 ELSE 0 END) AS new_count,
           SUM(CASE WHEN wbw.status = 'learning' THEN 1 ELSE 0 END) AS learning_count,
           SUM(CASE WHEN wbw.status = 'mastered' THEN 1 ELSE 0 END) AS mastered_count,
           SUM(CASE WHEN wbw.lookup_count >= 2 THEN 1 ELSE 0 END) AS hot_count
         FROM wordbooks wb
         LEFT JOIN wordbook_words wbw ON wb.id = wbw.book_id
         GROUP BY wb.id
         ORDER BY wb.sort_order ASC, wb.created_at ASC`,
      )
      .all(now) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      category: ALLOWED_CATEGORIES.has(r.category as WordbookCategory)
        ? (r.category as WordbookCategory)
        : 'custom',
      stageLabel: String(r.stage_label || '自定义'),
      description: String(r.description || ''),
      sourceRef: String(r.source_ref || ''),
      isPreset: Number(r.is_preset || 0) === 1,
      sortOrder: Number(r.sort_order || 100),
      createdAt: Number(r.created_at || now),
      updatedAt: Number(r.updated_at || now),
      totalCount: Number(r.total_count || 0),
      dueCount: Number(r.due_count || 0),
      newCount: Number(r.new_count || 0),
      learningCount: Number(r.learning_count || 0),
      masteredCount: Number(r.mastered_count || 0),
      hotCount: Number(r.hot_count || 0),
    }));
  }

  getOverview() {
    return {
      books: this.listWordbooks(),
      sqlite: this.getSqliteMeta(),
      prefs: this.getUserPrefs(),
    };
  }

  getWordMembershipMap(words: string[]): Map<string, string[]> {
    const map = new Map<string, string[]>();
    if (words.length === 0) return map;
    const unique = Array.from(new Set(words.map((w) => w.toLowerCase()).filter(Boolean)));
    // Query only the requested batch in chunks of 400 (uses idx_wbw_word -> <0.3ms)
    const CHUNK = 400;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const slice = unique.slice(i, i + CHUNK);
      const placeholders = slice.map(() => '?').join(',');
      const rows = this.db
        .prepare(`SELECT book_id, word FROM wordbook_words WHERE word IN (${placeholders})`)
        .all(...slice) as Array<{ book_id: string; word: string }>;
      for (const r of rows) {
        const key = String(r.word).toLowerCase();
        const list = map.get(key) || [];
        list.push(String(r.book_id));
        map.set(key, list);
      }
    }
    return map;
  }

  private mapJoinedBookWordRow(
    r: Record<string, unknown>,
    inBookIds: string[],
  ): BookWordEntry {
    const word = String(r.word);
    const chapter = String(r.chapter || '');
    const baseExamples = safeParseJson<DictExample[]>(r.examples_json, []);
    const customEn = String(r.custom_context_en || '');
    const customZh = String(r.custom_context_zh || '');
    const mergedExamples: DictExample[] = [];
    if (customEn) {
      mergedExamples.push({ en: customEn, zh: customZh });
    }
    for (const ex of baseExamples) {
      if (ex?.en && !mergedExamples.some((m) => m.en === ex.en)) {
        mergedExamples.push({ en: ex.en, zh: ex.zh || '' });
      }
    }
    return {
      id: word.toLowerCase(),
      bookId: String(r.book_id),
      word,
      orderIndex: Number(r.order_index || 0),
      chapter,
      status: ALLOWED_STATUSES.has(String(r.status))
        ? (String(r.status) as 'new' | 'learning' | 'mastered')
        : 'new',
      lookupCount: Math.max(1, Number(r.lookup_count || 1)),
      reviewCount: Math.max(0, Number(r.review_count || 0)),
      nextReviewAt: Number(r.next_review_at || 0),
      userNote: String(r.user_note || ''),
      tags: safeParseJson<string[]>(r.tags_json, []),
      sourceTitle: String(r.source_title || ''),
      sourceUrl: String(r.source_url || ''),
      sourceDomain: String(r.source_domain || ''),
      customContextEn: customEn,
      customContextZh: customZh,
      addedAt: Number(r.added_at || Date.now()),
      updatedAt: Number(r.updated_at || Date.now()),
      phonetic: String(r.phonetic || ''),
      phoneticUk: String(r.phonetic_uk || ''),
      phoneticUs: String(r.phonetic_us || ''),
      definition: String(r.definition || ''),
      translation: String(r.translation || ''),
      pos: String(r.pos || ''),
      collins: Number(r.collins || 0),
      oxford: Number(r.oxford || 0) === 1 ? 1 : 0,
      tag: String(r.tag || ''),
      bnc: Number(r.bnc || 0),
      frq: Number(r.frq || 0),
      exchange: String(r.exchange || ''),
      etymologySummary: String(r.etymology_summary || ''),
      etymologyMnemonic: String(r.etymology_mnemonic || ''),
      cognates: safeParseJson<DictCognate[]>(r.cognates_json, []),
      examples: mergedExamples,
      dictSource: String(r.dict_source || 'ecdict-seed'),
      inBookIds,
    };
  }

  getBookWords(bookId: string, limit = 5000): { book: WordbookSummary | null; chapters: string[]; entries: BookWordEntry[] } {
    const pageRes = this.getBookWordsPage(bookId, { page: 1, pageSize: Math.max(1, Math.min(5000, limit)) });
    return {
      book: pageRes.book,
      chapters: pageRes.chapters,
      entries: pageRes.entries,
    };
  }

  /**
   * Server-side filtered, sorted, paginated wordbook query for 10,000+ word books.
   */
  getBookWordsPage(
    bookId: string,
    opts?: {
      page?: number;
      pageSize?: number;
      filter?: 'all' | 'due' | 'new' | 'hot' | 'mastered';
      chapter?: string;
      search?: string;
      sortBy?: 'order' | 'alpha' | 'freq' | 'due' | 'recent';
    },
  ): {
    book: WordbookSummary | null;
    chapters: string[];
    entries: BookWordEntry[];
    page: number;
    pageSize: number;
    totalFiltered: number;
    totalPages: number;
  } {
    const books = this.listWordbooks();
    const book = books.find((b) => b.id === bookId) || null;
    if (!book) {
      return { book: null, chapters: [], entries: [], page: 1, pageSize: 40, totalFiltered: 0, totalPages: 1 };
    }

    const pageSize = Math.max(1, Math.min(5000, Math.floor(Number(opts?.pageSize) || 40)));
    const requestedPage = Math.max(1, Math.floor(Number(opts?.page) || 1));
    const filter = opts?.filter || 'all';
    const chapter = String(opts?.chapter || 'all').trim();
    const search = String(opts?.search || '').trim().slice(0, 80);
    const sortBy = opts?.sortBy || 'order';
    const now = Date.now();

    const chapterRows = this.db
      .prepare(
        `SELECT chapter FROM wordbook_words
         WHERE book_id = ? AND chapter != ''
         GROUP BY chapter
         ORDER BY MIN(order_index) ASC, chapter ASC`,
      )
      .all(bookId) as Array<{ chapter: string }>;
    const chapters = chapterRows.map((c) => c.chapter);

    const whereParts: string[] = ['wbw.book_id = ?'];
    const params: (string | number)[] = [bookId];

    if (chapter && chapter !== 'all') {
      whereParts.push('wbw.chapter = ?');
      params.push(chapter);
    }
    if (filter === 'due') {
      whereParts.push(`wbw.status != 'mastered' AND wbw.next_review_at <= ?`);
      params.push(now);
    } else if (filter === 'new') {
      whereParts.push(`wbw.status = 'new'`);
    } else if (filter === 'hot') {
      whereParts.push(`wbw.lookup_count >= 2 AND wbw.status != 'mastered'`);
    } else if (filter === 'mastered') {
      whereParts.push(`wbw.status = 'mastered'`);
    }

    if (search) {
      const likePat = `%${search.toLowerCase()}%`;
      whereParts.push(
        `(wbw.word LIKE ? OR w.translation LIKE ? OR w.definition LIKE ? OR wbw.user_note LIKE ? OR wbw.chapter LIKE ? OR wbw.tags_json LIKE ?)`,
      );
      params.push(likePat, likePat, likePat, likePat, likePat, likePat);
    }

    const whereSql = whereParts.join(' AND ');

    const countRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM wordbook_words wbw
         INNER JOIN words w ON w.word = wbw.word
         WHERE ${whereSql}`,
      )
      .get(...params) as { cnt?: number } | undefined;
    const totalFiltered = Number(countRow?.cnt || 0);
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const offset = (page - 1) * pageSize;

    let orderSql = 'wbw.order_index ASC, wbw.added_at DESC';
    if (sortBy === 'alpha') {
      orderSql = 'wbw.word ASC';
    } else if (sortBy === 'freq') {
      orderSql = 'CASE WHEN w.bnc > 0 THEN w.bnc ELSE 999999 END ASC, wbw.word ASC';
    } else if (sortBy === 'due') {
      orderSql = `CASE WHEN wbw.status = 'mastered' THEN 2 WHEN wbw.next_review_at <= ${now} THEN 0 ELSE 1 END ASC, wbw.next_review_at ASC`;
    } else if (sortBy === 'recent') {
      orderSql = 'wbw.updated_at DESC, wbw.order_index ASC';
    }

    const rows = this.db
      .prepare(
        `SELECT
           wbw.book_id, wbw.word, wbw.order_index, wbw.chapter, wbw.status,
           wbw.lookup_count, wbw.review_count, wbw.next_review_at, wbw.user_note,
           wbw.tags_json, wbw.source_title, wbw.source_url, wbw.source_domain,
           wbw.custom_context_en, wbw.custom_context_zh, wbw.added_at, wbw.updated_at,
           w.phonetic, w.phonetic_uk, w.phonetic_us, w.definition, w.translation,
           w.pos, w.collins, w.oxford, w.tag, w.bnc, w.frq, w.exchange,
           w.etymology_summary, w.etymology_mnemonic, w.cognates_json, w.examples_json,
           w.source AS dict_source
         FROM wordbook_words wbw
         INNER JOIN words w ON w.word = wbw.word
         WHERE ${whereSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`,
      )
      .all(...params, pageSize, offset) as Array<Record<string, unknown>>;

    const membership = this.getWordMembershipMap(rows.map((r) => String(r.word)));
    const entries = rows.map((r) =>
      this.mapJoinedBookWordRow(r, membership.get(String(r.word).toLowerCase()) || [bookId]),
    );

    return {
      book,
      chapters,
      entries,
      page,
      pageSize,
      totalFiltered,
      totalPages,
    };
  }

  /**
   * Returns a focused study session queue filtered by book, chapter, scope (`due | new | learning | random`),
   * and customizable batch size (`1..200`), along with exact available count, chapter list, and distractor pool
   * for 4-choice quick quizzes.
   */
  getBookStudySession(
    bookId: string,
    opts?: {
      limit?: number;
      chapter?: string;
      scope?: 'due' | 'new' | 'learning' | 'random';
      countOnly?: boolean;
    },
  ): {
    entries: BookWordEntry[];
    availableCount: number;
    chapters: string[];
    distractors: Array<{ word: string; pos: string; translation: string }>;
  } {
    const cap = Math.max(1, Math.min(200, Math.floor(opts?.limit ?? 20) || 20));
    const scope =
      opts?.scope === 'new' || opts?.scope === 'learning' || opts?.scope === 'random' ? opts.scope : 'due';
    const chapter = String(opts?.chapter || 'all').trim();
    const hasChapter = Boolean(chapter && chapter !== 'all');
    const now = Date.now();

    const chapterRows = this.db
      .prepare(
        `SELECT chapter
         FROM wordbook_words
         WHERE book_id = ? AND chapter != ''
         GROUP BY chapter
         ORDER BY MIN(order_index) ASC, chapter ASC`,
      )
      .all(bookId) as Array<{ chapter: string }>;
    const chapters = chapterRows.map((r) => String(r.chapter || '').trim()).filter(Boolean);

    const whereParts: string[] = ['wbw.book_id = ?'];
    const whereParams: (string | number)[] = [bookId];
    if (hasChapter) {
      whereParts.push('wbw.chapter = ?');
      whereParams.push(chapter);
    }
    if (scope === 'new') {
      whereParts.push("wbw.status = 'new'");
    } else if (scope === 'learning') {
      whereParts.push("wbw.status = 'learning'");
    }
    const whereClause = whereParts.join(' AND ');

    const countRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt
         FROM wordbook_words wbw
         INNER JOIN words w ON w.word = wbw.word
         WHERE ${whereClause}`,
      )
      .get(...whereParams) as { cnt?: number };
    const availableCount = Number(countRow?.cnt || 0);

    if (opts?.countOnly) {
      return { entries: [], availableCount, chapters, distractors: [] };
    }

    let orderBySql = `
      CASE
        WHEN wbw.status != 'mastered' AND wbw.next_review_at <= ? THEN 0
        WHEN wbw.status != 'mastered' THEN 1
        ELSE 2
      END ASC,
      wbw.lookup_count DESC,
      wbw.order_index ASC
    `;
    const queryParams: (string | number)[] = [...whereParams];
    if (scope === 'due') {
      queryParams.push(now);
    } else if (scope === 'new') {
      orderBySql = 'wbw.order_index ASC, wbw.word ASC';
    } else if (scope === 'learning') {
      orderBySql = 'wbw.next_review_at ASC, wbw.lookup_count DESC, wbw.order_index ASC';
    } else if (scope === 'random') {
      orderBySql = 'RANDOM()';
    }
    queryParams.push(cap);

    const rows = this.db
      .prepare(
        `SELECT
           wbw.book_id, wbw.word, wbw.order_index, wbw.chapter, wbw.status,
           wbw.lookup_count, wbw.review_count, wbw.next_review_at, wbw.user_note,
           wbw.tags_json, wbw.source_title, wbw.source_url, wbw.source_domain,
           wbw.custom_context_en, wbw.custom_context_zh, wbw.added_at, wbw.updated_at,
           w.phonetic, w.phonetic_uk, w.phonetic_us, w.definition, w.translation,
           w.pos, w.collins, w.oxford, w.tag, w.bnc, w.frq, w.exchange,
           w.etymology_summary, w.etymology_mnemonic, w.cognates_json, w.examples_json,
           w.source AS dict_source
         FROM wordbook_words wbw
         INNER JOIN words w ON w.word = wbw.word
         WHERE ${whereClause}
         ORDER BY ${orderBySql}
         LIMIT ?`,
      )
      .all(...queryParams) as Array<Record<string, unknown>>;

    const membership = this.getWordMembershipMap(rows.map((r) => String(r.word)));
    const entries = rows.map((r) =>
      this.mapJoinedBookWordRow(r, membership.get(String(r.word).toLowerCase()) || [bookId]),
    );

    // Build a realistic distractor pool from the same book (fallback to general high-frequency words if small book)
    const distractorRows = this.db
      .prepare(
        `SELECT w.word, w.pos, w.translation
         FROM wordbook_words wbw
         INNER JOIN words w ON w.word = wbw.word
         WHERE wbw.book_id = ? AND w.translation != ''
         ORDER BY RANDOM()
         LIMIT 60`,
      )
      .all(bookId) as Array<{ word: string; pos: string; translation: string }>;

    let distractors = distractorRows.map((d) => ({
      word: String(d.word || ''),
      pos: String(d.pos || ''),
      translation: String(d.translation || ''),
    }));

    if (distractors.length < 16) {
      const extraRows = this.db
        .prepare(
          `SELECT word, pos, translation
           FROM words
           WHERE translation != '' AND bnc > 0 AND bnc <= 6000
           ORDER BY RANDOM()
           LIMIT 36`,
        )
        .all() as Array<{ word: string; pos: string; translation: string }>;
      const seen = new Set(distractors.map((d) => d.word.toLowerCase()));
      for (const e of extraRows) {
        const key = String(e.word || '').toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        distractors.push({
          word: String(e.word || ''),
          pos: String(e.pos || ''),
          translation: String(e.translation || ''),
        });
      }
    }

    return { entries, availableCount, chapters, distractors };
  }

  /**
   * Backwards-compatible wrapper returning review entries directly.
   */
  getBookReviewQueue(bookId: string, limit = 30, chapter = 'all'): BookWordEntry[] {
    return this.getBookStudySession(bookId, { limit, chapter, scope: 'due' }).entries;
  }

  createWordbook(params: {
    name: string;
    category?: WordbookCategory;
    description?: string;
    stageLabel?: string;
  }): WordbookSummary {
    const cleanName = String(params.name || '').trim().slice(0, 48);
    if (!cleanName) throw new Error('单词本名称不能为空');
    const category: WordbookCategory =
      params.category && ALLOWED_CATEGORIES.has(params.category) ? params.category : 'custom';
    const defaultStageMap: Record<WordbookCategory, string> = {
      custom: '个人词本',
      k12: '中小学',
      university: '大学与考研',
      abroad: '出国留学',
      career: '职场商务',
    };
    const stageLabel = String(params.stageLabel || defaultStageMap[category]).trim().slice(0, 20);
    const description = String(params.description || '').trim().slice(0, 200);
    const id = `custom-${crypto.randomBytes(4).toString('hex')}`;
    const now = Date.now();
    const maxSortRow = this.db.prepare('SELECT MAX(sort_order) AS mx FROM wordbooks').get() as {
      mx?: number;
    };
    const nextSort = Number(maxSortRow?.mx ?? 10) + 1;

    this.db
      .prepare(
        `INSERT INTO wordbooks (
           id, name, category, stage_label, description, source_ref, is_preset, sort_order, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, '用户自建词本 · ECDICT 底座映射', 0, ?, ?, ?)`,
      )
      .run(id, cleanName, category, stageLabel, description, nextSort, now, now);

    return this.listWordbooks().find((b) => b.id === id)!;
  }

  updateWordbook(
    bookId: string,
    patch: { name?: string; category?: WordbookCategory; description?: string; stageLabel?: string },
  ): WordbookSummary {
    const existing = this.db.prepare('SELECT * FROM wordbooks WHERE id = ?').get(bookId) as
      | Record<string, unknown>
      | undefined;
    if (!existing) throw new Error('未找到指定的单词本');

    const name =
      typeof patch.name === 'string' && patch.name.trim()
        ? patch.name.trim().slice(0, 48)
        : String(existing.name);
    const category: WordbookCategory =
      patch.category && ALLOWED_CATEGORIES.has(patch.category)
        ? patch.category
        : (existing.category as WordbookCategory);
    const description =
      typeof patch.description === 'string'
        ? patch.description.trim().slice(0, 200)
        : String(existing.description || '');
    const stageLabel =
      typeof patch.stageLabel === 'string' && patch.stageLabel.trim()
        ? patch.stageLabel.trim().slice(0, 20)
        : String(existing.stage_label || '自定义');
    const now = Date.now();

    this.db
      .prepare(
        `UPDATE wordbooks SET name = ?, category = ?, stage_label = ?, description = ?, updated_at = ? WHERE id = ?`,
      )
      .run(name, category, stageLabel, description, now, bookId);

    return this.listWordbooks().find((b) => b.id === bookId)!;
  }

  deleteWordbook(bookId: string): boolean {
    const row = this.db
      .prepare('SELECT is_preset FROM wordbooks WHERE id = ?')
      .get(bookId) as { is_preset?: number } | undefined;
    if (!row) return false;
    if (Number(row.is_preset) === 1 || bookId === 'my-favorites') {
      throw new Error('预置词本与默认生词本不可删除，你可以重置学习进度或管理其中词条');
    }
    this.db.prepare('DELETE FROM wordbooks WHERE id = ?').run(bookId);
    return true;
  }

  resetWordbookProgress(bookId: string): number {
    const now = Date.now();
    const res = this.db
      .prepare(
        `UPDATE wordbook_words
         SET status = 'new', review_count = 0, next_review_at = ?, updated_at = ?
         WHERE book_id = ?`,
      )
      .run(now, now, bookId);
    return Number(res.changes || 0);
  }

  upsertBaseWord(input: Partial<SeedWordRecord> & { word: string; source?: string }): DictionaryWord {
    const norm = normalizeDictWord(input.word);
    if (!norm) throw new Error('无效的英文词条');
    const now = Date.now();
    const existing = this.db
      .prepare('SELECT * FROM words WHERE word = ?')
      .get(norm) as Record<string, unknown> | undefined;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO words (
             word, sw, phonetic, phonetic_uk, phonetic_us, definition, translation, pos,
             collins, oxford, tag, bnc, frq, exchange, etymology_summary, etymology_mnemonic,
             cognates_json, examples_json, source, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          norm,
          stripWordKey(norm),
          input.phoneticUs || input.phoneticUk || '',
          input.phoneticUk || '',
          input.phoneticUs || '',
          input.definition || '',
          input.translation || '',
          input.pos || '',
          input.collins || 0,
          input.oxford || 0,
          input.tag || '',
          input.bnc || 0,
          input.frq || 0,
          input.exchange || '',
          input.etymologySummary || '',
          input.etymologyMnemonic || '',
          JSON.stringify(input.cognates || []),
          JSON.stringify(input.examples || []),
          input.source || 'user-enriched',
          now,
        );
    } else {
      const curExamples = safeParseJson<DictExample[]>(existing.examples_json, []);
      const mergedExamples = [...curExamples];
      for (const ex of input.examples || []) {
        if (ex?.en && !mergedExamples.some((m) => m.en === ex.en)) {
          mergedExamples.push({ en: ex.en, zh: ex.zh || '' });
        }
      }
      const curCognates = safeParseJson<DictCognate[]>(existing.cognates_json, []);
      const nextCognates =
        input.cognates && input.cognates.length > 0 && curCognates.length === 0
          ? input.cognates
          : curCognates;

      this.db
        .prepare(
          `UPDATE words SET
             phonetic = COALESCE(NULLIF(phonetic, ''), ?),
             phonetic_uk = COALESCE(NULLIF(phonetic_uk, ''), ?),
             phonetic_us = COALESCE(NULLIF(phonetic_us, ''), ?),
             definition = COALESCE(NULLIF(definition, ''), ?),
             translation = COALESCE(NULLIF(translation, ''), ?),
             pos = COALESCE(NULLIF(pos, ''), ?),
             collins = CASE WHEN collins > 0 THEN collins ELSE ? END,
             oxford = CASE WHEN oxford > 0 THEN oxford ELSE ? END,
             tag = COALESCE(NULLIF(tag, ''), ?),
             bnc = CASE WHEN bnc > 0 THEN bnc ELSE ? END,
             frq = CASE WHEN frq > 0 THEN frq ELSE ? END,
             exchange = COALESCE(NULLIF(exchange, ''), ?),
             etymology_summary = COALESCE(NULLIF(etymology_summary, ''), ?),
             etymology_mnemonic = COALESCE(NULLIF(etymology_mnemonic, ''), ?),
             cognates_json = ?,
             examples_json = ?,
             updated_at = ?
           WHERE word = ?`,
        )
        .run(
          input.phoneticUs || input.phoneticUk || '',
          input.phoneticUk || '',
          input.phoneticUs || '',
          input.definition || '',
          input.translation || '',
          input.pos || '',
          input.collins || 0,
          input.oxford || 0,
          input.tag || '',
          input.bnc || 0,
          input.frq || 0,
          input.exchange || '',
          input.etymologySummary || '',
          input.etymologyMnemonic || '',
          JSON.stringify(nextCognates),
          JSON.stringify(mergedExamples.slice(0, 4)),
          now,
          norm,
        );
    }

    const row = this.db.prepare('SELECT * FROM words WHERE word = ?').get(norm) as Record<
      string,
      unknown
    >;
    const inBookIds = (
      this.db
        .prepare('SELECT book_id FROM wordbook_words WHERE word = ?')
        .all(norm) as Array<{ book_id: string }>
    ).map((x) => x.book_id);
    return this.mapWordRow(row, inBookIds);
  }

  getBaseWord(rawWord: string): DictionaryWord | null {
    const norm = normalizeDictWord(rawWord);
    if (!norm) return null;
    const row = this.db.prepare('SELECT * FROM words WHERE word = ?').get(norm) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const inBookIds = (
      this.db
        .prepare('SELECT book_id FROM wordbook_words WHERE word = ?')
        .all(norm) as Array<{ book_id: string }>
    ).map((x) => x.book_id);
    return this.mapWordRow(row, inBookIds);
  }

  getWordBookMembershipDetails(
    rawWord: string,
  ): Array<{ id: string; name: string; status: 'new' | 'learning' | 'mastered'; lookupCount: number }> {
    const norm = normalizeDictWord(rawWord);
    if (!norm) return [];
    const rows = this.db
      .prepare(
        `SELECT wb.id, wb.name, wbw.status, wbw.lookup_count
         FROM wordbook_words wbw
         INNER JOIN wordbooks wb ON wb.id = wbw.book_id
         WHERE wbw.word = ?
         ORDER BY wb.sort_order ASC, wb.created_at ASC`,
      )
      .all(norm) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      status: ALLOWED_STATUSES.has(String(r.status))
        ? (String(r.status) as 'new' | 'learning' | 'mastered')
        : 'new',
      lookupCount: Math.max(1, Number(r.lookup_count || 1)),
    }));
  }

  /**
   * Resolves either an exact headword or an inflected form (via ECDICT `exchange`
   * reverse index + English morphological rules) to its canonical base dictionary record.
   */
  resolveWordOrLemma(rawWord: string): {
    record: DictionaryWord | null;
    canonicalWord: string;
    matchedViaLemma: boolean;
    inflectedFrom?: string;
  } {
    const norm = normalizeDictWord(rawWord);
    if (!norm) {
      return { record: null, canonicalWord: '', matchedViaLemma: false };
    }

    const direct = this.getBaseWord(norm);
    if (direct) {
      // In full 770k ECDICT, inflected forms (e.g. "allocated", "mitigating", "went") have their own rows
      // with `exchange` containing `0:<lemma>` and empty exam tags. Resolve bare inflected stubs to their lemma
      // while preserving standalone headwords (e.g. "building", "criteria") that have their own exam tags or books.
      if (!direct.tag && (!direct.inBookIds || direct.inBookIds.length === 0)) {
        const lemmaMatch = /(?:^|\/)0:([^/]+)/.exec(direct.exchange || '');
        const lemmaCandidate = lemmaMatch ? normalizeDictWord(lemmaMatch[1]) : '';
        const targetLemma =
          lemmaCandidate && lemmaCandidate !== norm
            ? lemmaCandidate
            : (
                this.db
                  .prepare('SELECT lemma FROM word_forms WHERE form = ?')
                  .get(norm) as { lemma?: string } | undefined
              )?.lemma || '';
        if (targetLemma && targetLemma !== norm) {
          const lemmaRecord = this.getBaseWord(targetLemma);
          if (lemmaRecord) {
            return {
              record: lemmaRecord,
              canonicalWord: lemmaRecord.word,
              matchedViaLemma: true,
              inflectedFrom: norm,
            };
          }
        }
      }
      return { record: direct, canonicalWord: direct.word, matchedViaLemma: false };
    }

    // Only attempt morphological lemmatization for single alphabetic English words
    if (!/^[a-z]{3,40}$/.test(norm)) {
      return { record: null, canonicalWord: norm, matchedViaLemma: false };
    }

    // 1. Instant O(1) indexed lookup in `word_forms` table (<0.1ms across 770k ECDICT)
    const formRow = this.db
      .prepare('SELECT lemma FROM word_forms WHERE form = ?')
      .get(norm) as { lemma?: string } | undefined;
    if (formRow?.lemma) {
      const lemmaRecord = this.getBaseWord(formRow.lemma);
      if (lemmaRecord) {
        return {
          record: lemmaRecord,
          canonicalWord: lemmaRecord.word,
          matchedViaLemma: lemmaRecord.word !== norm,
          inflectedFrom: norm,
        };
      }
    }

    // 2. Clean English morphological suffix heuristics checked strictly against base `words` table
    const stemCandidates = new Set<string>();
    const add = (w: string) => {
      if (w.length >= 2 && w !== norm) stemCandidates.add(w);
    };

    if (norm.endsWith('ies') && norm.length > 4) add(`${norm.slice(0, -3)}y`);
    if (norm.endsWith('ves') && norm.length > 4) {
      add(`${norm.slice(0, -3)}f`);
      add(`${norm.slice(0, -3)}fe`);
    }
    if (norm.endsWith('es') && norm.length > 3) add(norm.slice(0, -2));
    if (norm.endsWith('s') && !norm.endsWith('ss') && norm.length > 3) add(norm.slice(0, -1));

    if (norm.endsWith('ied') && norm.length > 4) add(`${norm.slice(0, -3)}y`);
    if (norm.endsWith('ed') && norm.length > 4) {
      const base = norm.slice(0, -2);
      add(base);
      add(`${base}e`);
      if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
        add(base.slice(0, -1));
      }
    }

    if (norm.endsWith('ing') && norm.length > 5) {
      const base = norm.slice(0, -3);
      add(base);
      add(`${base}e`);
      if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
        add(base.slice(0, -1));
      }
      if (norm.endsWith('ying')) add(`${norm.slice(0, -4)}ie`);
    }

    if (norm.endsWith('ier') && norm.length > 4) add(`${norm.slice(0, -3)}y`);
    if (norm.endsWith('er') && norm.length > 4) {
      const base = norm.slice(0, -2);
      add(base);
      add(`${base}e`);
      if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
        add(base.slice(0, -1));
      }
    }

    if (norm.endsWith('iest') && norm.length > 5) add(`${norm.slice(0, -4)}y`);
    if (norm.endsWith('est') && norm.length > 5) {
      const base = norm.slice(0, -3);
      add(base);
      add(`${base}e`);
      if (base.length >= 3 && base[base.length - 1] === base[base.length - 2]) {
        add(base.slice(0, -1));
      }
    }

    for (const stem of stemCandidates) {
      const found = this.getBaseWord(stem);
      if (found) {
        return {
          record: found,
          canonicalWord: found.word,
          matchedViaLemma: true,
          inflectedFrom: norm,
        };
      }
    }

    return { record: null, canonicalWord: norm, matchedViaLemma: false };
  }

  /**
   * Reading-lookup feedback loop:
   * Whenever a reader looks up a word in SelectionStage or DocumentReader,
   * increment lookup_count across every wordbook containing that word (or its lemma).
   * If a word was previously marked `mastered` yet looked up again, automatically
   * demote it back to `learning` (due immediately) so SRS brings it back for review.
   */
  recordWordLookupAcrossBooks(rawWord: string): {
    canonicalWord: string;
    matchedViaLemma: boolean;
    demotedFromMastered: boolean;
    inBooks: Array<{ id: string; name: string; status: 'new' | 'learning' | 'mastered'; lookupCount: number }>;
  } {
    const resolved = this.resolveWordOrLemma(rawWord);
    const targetWord = resolved.canonicalWord;
    if (!targetWord) {
      return {
        canonicalWord: '',
        matchedViaLemma: false,
        demotedFromMastered: false,
        inBooks: [],
      };
    }

    const existingRows = this.db
      .prepare('SELECT book_id, status, lookup_count FROM wordbook_words WHERE word = ?')
      .all(targetWord) as Array<{ book_id: string; status: string; lookup_count: number }>;

    if (existingRows.length === 0) {
      return {
        canonicalWord: targetWord,
        matchedViaLemma: resolved.matchedViaLemma,
        demotedFromMastered: false,
        inBooks: [],
      };
    }

    const now = Date.now();
    let demotedFromMastered = false;
    const updateStmt = this.db.prepare(
      `UPDATE wordbook_words
       SET lookup_count = lookup_count + 1,
           status = ?,
           next_review_at = CASE WHEN ? = 1 THEN ? ELSE next_review_at END,
           updated_at = ?
       WHERE book_id = ? AND word = ?`,
    );

    this.db.exec('BEGIN');
    try {
      for (const row of existingRows) {
        const wasMastered = row.status === 'mastered';
        if (wasMastered) demotedFromMastered = true;
        const nextStatus = wasMastered ? 'learning' : row.status;
        updateStmt.run(nextStatus, wasMastered ? 1 : 0, now, now, row.book_id, targetWord);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      canonicalWord: targetWord,
      matchedViaLemma: resolved.matchedViaLemma,
      demotedFromMastered,
      inBooks: this.getWordBookMembershipDetails(targetWord),
    };
  }

  searchDictionary(rawQuery: string, limit = 15): DictionaryWord[] {
    const q = String(rawQuery || '').trim();
    const cap = Math.max(1, Math.min(30, limit));
    if (!q) {
      const topRows = this.db
        .prepare('SELECT * FROM words WHERE bnc > 0 ORDER BY bnc ASC LIMIT ?')
        .all(Math.min(20, cap)) as Array<Record<string, unknown>>;
      const membership = this.getWordMembershipMap(topRows.map((r) => String(r.word)));
      return topRows.map((r) =>
        this.mapWordRow(r, membership.get(String(r.word).toLowerCase()) || []),
      );
    }

    const lower = q.toLowerCase();
    const sw = stripWordKey(lower);
    const hasCjk = /[\u4e00-\u9fff]/.test(q);

    let rows: Array<Record<string, unknown>> = [];
    if (hasCjk) {
      // Search high-frequency corpus words first via idx_words_bnc so CJK queries stay instant on 770k rows
      const freqHits = this.db
        .prepare(
          `SELECT * FROM words
           WHERE bnc > 0 AND translation LIKE ?
           ORDER BY bnc ASC
           LIMIT ?`,
        )
        .all(`%${q}%`, cap) as Array<Record<string, unknown>>;
      rows = freqHits;
      if (rows.length < Math.min(6, cap)) {
        const seen = new Set(rows.map((r) => String(r.word).toLowerCase()));
        const extra = this.db
          .prepare(`SELECT * FROM words WHERE bnc = 0 AND translation LIKE ? LIMIT ?`)
          .all(`%${q}%`, cap - rows.length) as Array<Record<string, unknown>>;
        for (const r of extra) {
          const w = String(r.word).toLowerCase();
          if (!seen.has(w)) {
            seen.add(w);
            rows.push(r);
          }
        }
      }
    } else {
      // Fast B-tree exact + prefix range scan on `idx_words_sw` (<2ms across 770k rows!)
      const collected: Array<Record<string, unknown>> = [];
      const seen = new Set<string>();
      const pushUnique = (r: Record<string, unknown> | undefined) => {
        if (!r) return;
        const k = String(r.word || '').toLowerCase();
        if (!k || seen.has(k)) return;
        seen.add(k);
        collected.push(r);
      };

      const exactRow = this.db
        .prepare('SELECT * FROM words WHERE word = ?')
        .get(lower) as Record<string, unknown> | undefined;
      pushUnique(exactRow);

      // If exact word is an inflected form (or absent), include its canonical lemma right at top
      const formRow = this.db
        .prepare('SELECT lemma FROM word_forms WHERE form = ?')
        .get(lower) as { lemma?: string } | undefined;
      if (formRow?.lemma && formRow.lemma.toLowerCase() !== lower) {
        const lemmaRow = this.db
          .prepare('SELECT * FROM words WHERE word = ?')
          .get(formRow.lemma) as Record<string, unknown> | undefined;
        pushUnique(lemmaRow);
      }

      if (sw && collected.length < cap) {
        // Compute tight upper bound for B-tree prefix range query (`sw >= ? AND sw < ?`)
        const swEnd = `${sw.slice(0, -1)}${String.fromCharCode(sw.charCodeAt(sw.length - 1) + 1)}`;
        const prefixRows = this.db
          .prepare(
            `SELECT * FROM words
             WHERE sw >= ? AND sw < ?
             ORDER BY CASE WHEN bnc > 0 THEN bnc ELSE 999999 END ASC, length(word) ASC
             LIMIT ?`,
          )
          .all(sw, swEnd, cap + 6) as Array<Record<string, unknown>>;
        for (const r of prefixRows) {
          pushUnique(r);
          if (collected.length >= cap) break;
        }
      }

      rows = collected.slice(0, cap);
    }

    const membership = this.getWordMembershipMap(rows.map((r) => String(r.word)));
    return rows.map((r) => this.mapWordRow(r, membership.get(String(r.word).toLowerCase()) || []));
  }

  addWordToBook(
    bookId: string,
    payload: {
      word: string;
      translation?: string;
      definition?: string;
      phoneticUk?: string;
      phoneticUs?: string;
      pos?: string;
      exchange?: string;
      tag?: string;
      etymologySummary?: string;
      etymologyMnemonic?: string;
      cognates?: DictCognate[];
      examples?: DictExample[];
      chapter?: string;
      tags?: string[];
      userNote?: string;
      sourceTitle?: string;
      sourceUrl?: string;
      sourceDomain?: string;
      customContextEn?: string;
      customContextZh?: string;
      status?: 'new' | 'learning' | 'mastered';
      lookupCount?: number;
      reviewCount?: number;
      nextReviewAt?: number;
    },
  ): BookWordEntry {
    const bookRow = this.db.prepare('SELECT id FROM wordbooks WHERE id = ?').get(bookId);
    if (!bookRow) throw new Error('目标单词本不存在');

    const norm = normalizeDictWord(payload.word);
    if (!norm) throw new Error('无效的英文单词');

    const baseExamples: DictExample[] = [...(payload.examples || [])];
    if (payload.customContextEn) {
      baseExamples.unshift({
        en: payload.customContextEn,
        zh: payload.customContextZh || '',
      });
    }

    this.upsertBaseWord({
      word: norm,
      translation: payload.translation,
      definition: payload.definition,
      phoneticUk: payload.phoneticUk,
      phoneticUs: payload.phoneticUs,
      pos: payload.pos,
      exchange: payload.exchange,
      tag: payload.tag,
      etymologySummary: payload.etymologySummary,
      etymologyMnemonic: payload.etymologyMnemonic,
      cognates: payload.cognates,
      examples: baseExamples,
    });

    const now = Date.now();
    const existing = this.db
      .prepare('SELECT * FROM wordbook_words WHERE book_id = ? AND word = ?')
      .get(bookId, norm) as Record<string, unknown> | undefined;

    if (!existing) {
      const maxOrder = Number(
        (
          this.db
            .prepare('SELECT MAX(order_index) AS mx FROM wordbook_words WHERE book_id = ?')
            .get(bookId) as { mx?: number }
        )?.mx || 0,
      );
      const status =
        payload.status && ALLOWED_STATUSES.has(payload.status) ? payload.status : 'new';
      this.db
        .prepare(
          `INSERT INTO wordbook_words (
             book_id, word, order_index, chapter, status, lookup_count, review_count, next_review_at,
             user_note, tags_json, source_title, source_url, source_domain,
             custom_context_en, custom_context_zh, added_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          bookId,
          norm,
          maxOrder + 1,
          String(payload.chapter || '').trim().slice(0, 48),
          status,
          Math.max(1, Number(payload.lookupCount || 1)),
          Math.max(0, Number(payload.reviewCount || 0)),
          Number(payload.nextReviewAt || now),
          String(payload.userNote || '').trim().slice(0, 500),
          JSON.stringify(sanitizeTagsList(payload.tags)),
          String(payload.sourceTitle || '').trim().slice(0, 120),
          sanitizeHttpUrl(payload.sourceUrl),
          String(payload.sourceDomain || '').trim().slice(0, 80),
          String(payload.customContextEn || '').trim().slice(0, 260),
          String(payload.customContextZh || '').trim().slice(0, 260),
          now,
          now,
        );
    } else {
      const prevTags = safeParseJson<string[]>(existing.tags_json, []);
      const mergedTags = sanitizeTagsList([...prevTags, ...(payload.tags || [])]);
      this.db
        .prepare(
          `UPDATE wordbook_words SET
             lookup_count = lookup_count + 1,
             tags_json = ?,
             custom_context_en = COALESCE(NULLIF(custom_context_en, ''), ?),
             custom_context_zh = COALESCE(NULLIF(custom_context_zh, ''), ?),
             source_title = COALESCE(NULLIF(source_title, ''), ?),
             source_url = COALESCE(NULLIF(source_url, ''), ?),
             source_domain = COALESCE(NULLIF(source_domain, ''), ?),
             updated_at = ?
           WHERE book_id = ? AND word = ?`,
        )
        .run(
          JSON.stringify(mergedTags),
          String(payload.customContextEn || '').trim().slice(0, 260),
          String(payload.customContextZh || '').trim().slice(0, 260),
          String(payload.sourceTitle || '').trim().slice(0, 120),
          sanitizeHttpUrl(payload.sourceUrl),
          String(payload.sourceDomain || '').trim().slice(0, 80),
          now,
          bookId,
          norm,
        );
    }

    return this.getSingleBookWord(bookId, norm)!;
  }

  private getSingleBookWord(bookId: string, normWord: string): BookWordEntry | null {
    const r = this.db
      .prepare(
        `SELECT
           wbw.book_id, wbw.word, wbw.order_index, wbw.chapter, wbw.status,
           wbw.lookup_count, wbw.review_count, wbw.next_review_at, wbw.user_note,
           wbw.tags_json, wbw.source_title, wbw.source_url, wbw.source_domain,
           wbw.custom_context_en, wbw.custom_context_zh, wbw.added_at, wbw.updated_at,
           w.phonetic, w.phonetic_uk, w.phonetic_us, w.definition, w.translation,
           w.pos, w.collins, w.oxford, w.tag, w.bnc, w.frq, w.exchange,
           w.etymology_summary, w.etymology_mnemonic, w.cognates_json, w.examples_json,
           w.source AS dict_source
         FROM wordbook_words wbw
         INNER JOIN words w ON w.word = wbw.word
         WHERE wbw.book_id = ? AND wbw.word = ?`,
      )
      .get(bookId, normWord) as Record<string, unknown> | undefined;
    if (!r) return null;
    const word = String(r.word);
    const inBookIds = (
      this.db
        .prepare('SELECT book_id FROM wordbook_words WHERE word = ?')
        .all(word) as Array<{ book_id: string }>
    ).map((x) => x.book_id);
    const baseExamples = safeParseJson<DictExample[]>(r.examples_json, []);
    const customEn = String(r.custom_context_en || '');
    const customZh = String(r.custom_context_zh || '');
    const mergedExamples: DictExample[] = [];
    if (customEn) mergedExamples.push({ en: customEn, zh: customZh });
    for (const ex of baseExamples) {
      if (ex?.en && !mergedExamples.some((m) => m.en === ex.en)) {
        mergedExamples.push({ en: ex.en, zh: ex.zh || '' });
      }
    }
    return {
      id: word.toLowerCase(),
      bookId: String(r.book_id),
      word,
      orderIndex: Number(r.order_index || 0),
      chapter: String(r.chapter || ''),
      status: ALLOWED_STATUSES.has(String(r.status))
        ? (String(r.status) as 'new' | 'learning' | 'mastered')
        : 'new',
      lookupCount: Math.max(1, Number(r.lookup_count || 1)),
      reviewCount: Math.max(0, Number(r.review_count || 0)),
      nextReviewAt: Number(r.next_review_at || 0),
      userNote: String(r.user_note || ''),
      tags: safeParseJson<string[]>(r.tags_json, []),
      sourceTitle: String(r.source_title || ''),
      sourceUrl: String(r.source_url || ''),
      sourceDomain: String(r.source_domain || ''),
      customContextEn: customEn,
      customContextZh: customZh,
      addedAt: Number(r.added_at || Date.now()),
      updatedAt: Number(r.updated_at || Date.now()),
      phonetic: String(r.phonetic || ''),
      phoneticUk: String(r.phonetic_uk || ''),
      phoneticUs: String(r.phonetic_us || ''),
      definition: String(r.definition || ''),
      translation: String(r.translation || ''),
      pos: String(r.pos || ''),
      collins: Number(r.collins || 0),
      oxford: Number(r.oxford || 0) === 1 ? 1 : 0,
      tag: String(r.tag || ''),
      bnc: Number(r.bnc || 0),
      frq: Number(r.frq || 0),
      exchange: String(r.exchange || ''),
      etymologySummary: String(r.etymology_summary || ''),
      etymologyMnemonic: String(r.etymology_mnemonic || ''),
      cognates: safeParseJson<DictCognate[]>(r.cognates_json, []),
      examples: mergedExamples,
      dictSource: String(r.dict_source || 'ecdict'),
      inBookIds,
    };
  }

  updateBookWord(
    bookId: string,
    rawWord: string,
    patch: {
      grade?: 'again' | 'hard' | 'good' | 'easy';
      status?: 'new' | 'learning' | 'mastered';
      tags?: string[];
      userNote?: string;
      chapter?: string;
      incrementLookup?: boolean;
    },
  ): BookWordEntry | null {
    const norm = normalizeDictWord(rawWord);
    const cur = this.db
      .prepare('SELECT * FROM wordbook_words WHERE book_id = ? AND word = ?')
      .get(bookId, norm) as Record<string, unknown> | undefined;
    if (!cur) return null;

    const now = Date.now();
    let status = String(cur.status || 'new');
    let reviewCount = Number(cur.review_count || 0);
    let nextReviewAt = Number(cur.next_review_at || now);
    let lookupCount = Number(cur.lookup_count || 1);
    let tags = safeParseJson<string[]>(cur.tags_json, []);
    let userNote = String(cur.user_note || '');
    let chapter = String(cur.chapter || '');

    if (patch.grade) {
      reviewCount += 1;
      if (patch.grade === 'again') {
        status = 'learning';
        nextReviewAt = now + 10 * 60 * 1000;
      } else if (patch.grade === 'hard') {
        status = 'learning';
        nextReviewAt = now + DAY_MS;
      } else if (patch.grade === 'good') {
        status = 'learning';
        const days = reviewCount <= 1 ? 4 : reviewCount === 2 ? 7 : 14;
        nextReviewAt = now + days * DAY_MS;
      } else if (patch.grade === 'easy') {
        status = 'mastered';
        nextReviewAt = now + 15 * DAY_MS;
      }
    }

    if (patch.status && ALLOWED_STATUSES.has(patch.status)) {
      status = patch.status;
      nextReviewAt = patch.status === 'mastered' ? now + 30 * DAY_MS : now;
    }

    if (Array.isArray(patch.tags)) {
      tags = sanitizeTagsList(patch.tags);
    }

    if (typeof patch.userNote === 'string') {
      userNote = patch.userNote.trim().slice(0, 500);
    }

    if (typeof patch.chapter === 'string') {
      chapter = patch.chapter.trim().slice(0, 48);
    }

    if (patch.incrementLookup) {
      lookupCount += 1;
    }

    this.db
      .prepare(
        `UPDATE wordbook_words SET
           status = ?, review_count = ?, next_review_at = ?, lookup_count = ?,
           tags_json = ?, user_note = ?, chapter = ?, updated_at = ?
         WHERE book_id = ? AND word = ?`,
      )
      .run(status, reviewCount, nextReviewAt, lookupCount, JSON.stringify(tags), userNote, chapter, now, bookId, norm);

    return this.getSingleBookWord(bookId, norm);
  }

  removeWordFromBook(bookId: string, rawWord: string): boolean {
    const norm = normalizeDictWord(rawWord);
    const res = this.db
      .prepare('DELETE FROM wordbook_words WHERE book_id = ? AND word = ?')
      .run(bookId, norm);
    return Number(res.changes || 0) > 0;
  }

  copyOrMoveWord(
    fromBookId: string,
    toBookId: string,
    rawWord: string,
    move = false,
  ): boolean {
    const norm = normalizeDictWord(rawWord);
    if (!norm || fromBookId === toBookId) return false;
    const targetExists = this.db.prepare('SELECT id FROM wordbooks WHERE id = ?').get(toBookId);
    if (!targetExists) throw new Error('目标单词本不存在');
    const src = this.db
      .prepare('SELECT * FROM wordbook_words WHERE book_id = ? AND word = ?')
      .get(fromBookId, norm) as Record<string, unknown> | undefined;
    if (!src) return false;

    const now = Date.now();
    const maxOrder = Number(
      (
        this.db
          .prepare('SELECT MAX(order_index) AS mx FROM wordbook_words WHERE book_id = ?')
          .get(toBookId) as { mx?: number }
      )?.mx || 0,
    );

    this.db
      .prepare(
        `INSERT OR IGNORE INTO wordbook_words (
           book_id, word, order_index, chapter, status, lookup_count, review_count, next_review_at,
           user_note, tags_json, source_title, source_url, source_domain,
           custom_context_en, custom_context_zh, added_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        toBookId,
        norm,
        maxOrder + 1,
        String(src.chapter || ''),
        String(src.status || 'new'),
        Number(src.lookup_count || 1),
        Number(src.review_count || 0),
        Number(src.next_review_at || now),
        String(src.user_note || ''),
        String(src.tags_json || '[]'),
        String(src.source_title || ''),
        String(src.source_url || ''),
        String(src.source_domain || ''),
        String(src.custom_context_en || ''),
        String(src.custom_context_zh || ''),
        now,
        now,
      );

    if (move) {
      this.db
        .prepare('DELETE FROM wordbook_words WHERE book_id = ? AND word = ?')
        .run(fromBookId, norm);
    }
    return true;
  }

  importIntoBook(
    bookId: string,
    rawContent: string,
    formatHint?: 'json' | 'csv' | 'txt',
  ): { importedCount: number; matchedBaseCount: number } {
    const bookRow = this.db.prepare('SELECT id FROM wordbooks WHERE id = ?').get(bookId);
    if (!bookRow) throw new Error('目标单词本不存在');
    const trimmed = String(rawContent || '').replace(/^\uFEFF/, '').trim();
    if (!trimmed) throw new Error('导入内容为空');

    let importedCount = 0;
    let matchedBaseCount = 0;

    const isJson = formatHint === 'json' || trimmed.startsWith('{') || trimmed.startsWith('[');
    if (isJson) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        throw new Error('JSON 格式解析失败，请检查导入文件内容');
      }
      const list = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown[] }).entries)
          ? (parsed as { entries: unknown[] }).entries
          : [];
      this.db.exec('BEGIN');
      try {
        for (const rawItem of list.slice(0, 2000)) {
          if (!rawItem || typeof rawItem !== 'object') continue;
          const r = rawItem as Record<string, unknown>;
          const rawWord = String(r.word || r.headWord || '').trim();
          const norm = normalizeDictWord(rawWord);
          if (!norm || !/[a-z]/i.test(norm)) continue;
          const alreadyInBase = Boolean(this.getBaseWord(norm));
          if (alreadyInBase) matchedBaseCount += 1;
          this.addWordToBook(bookId, {
            word: norm,
            translation: typeof r.translation === 'string' ? r.translation : undefined,
            definition: typeof r.definition === 'string' ? r.definition : undefined,
            phoneticUk: typeof r.phoneticUk === 'string' ? r.phoneticUk : undefined,
            phoneticUs: typeof r.phoneticUs === 'string' ? r.phoneticUs : undefined,
            pos: typeof r.pos === 'string' ? r.pos : undefined,
            exchange: typeof r.exchange === 'string' ? r.exchange : undefined,
            tag: typeof r.tag === 'string' ? r.tag : undefined,
            etymologySummary: typeof r.etymologySummary === 'string' ? r.etymologySummary : undefined,
            etymologyMnemonic: typeof r.etymologyMnemonic === 'string' ? r.etymologyMnemonic : undefined,
            chapter: typeof r.chapter === 'string' ? r.chapter : '批量导入',
            tags: Array.isArray(r.tags) ? sanitizeTagsList(r.tags) : undefined,
            userNote: typeof r.userNote === 'string' ? r.userNote : undefined,
            sourceTitle: typeof r.sourceTitle === 'string' ? r.sourceTitle : undefined,
            sourceUrl: typeof r.sourceUrl === 'string' ? r.sourceUrl : undefined,
            sourceDomain: typeof r.sourceDomain === 'string' ? r.sourceDomain : undefined,
            customContextEn:
              typeof r.contextSentence === 'string'
                ? r.contextSentence
                : typeof r.customContextEn === 'string'
                  ? r.customContextEn
                  : undefined,
            customContextZh:
              typeof r.contextSentenceZh === 'string'
                ? r.contextSentenceZh
                : typeof r.customContextZh === 'string'
                  ? r.customContextZh
                  : undefined,
            status:
              r.status === 'mastered' || r.status === 'learning' || r.status === 'new'
                ? r.status
                : 'new',
            lookupCount: Number(r.lookupCount || 1),
            reviewCount: Number(r.reviewCount || 0),
            nextReviewAt: Number(r.nextReviewAt || Date.now()),
          });
          importedCount += 1;
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
      return { importedCount, matchedBaseCount };
    }

    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) return { importedCount: 0, matchedBaseCount: 0 };

    // Detect ECDICT CSV header (word,phonetic,definition,translation,...)
    const firstCols = parseCsvLine(lines[0]).map((c) => c.trim().toLowerCase());
    const isEcdictCsv =
      formatHint === 'csv' || (firstCols[0] === 'word' && firstCols.length >= 2);
    const startIdx = firstCols[0] === 'word' ? 1 : 0;
    const colIdx = (name: string) => firstCols.indexOf(name);

    this.db.exec('BEGIN');
    try {
      for (const line of lines.slice(startIdx, startIdx + 2000)) {
        if (isEcdictCsv) {
          const cols = parseCsvLine(line);
          const norm = normalizeDictWord(cols[0] || '');
          if (!norm || !/[a-z]/i.test(norm)) continue;
          const alreadyInBase = Boolean(this.getBaseWord(norm));
          if (alreadyInBase) matchedBaseCount += 1;

          const phoneticCol = colIdx('phonetic') >= 0 ? cols[colIdx('phonetic')] : '';
          const defCol = colIdx('definition') >= 0 ? cols[colIdx('definition')] : '';
          const transCol =
            colIdx('translation') >= 0
              ? cols[colIdx('translation')]
              : cols[1] && colIdx('phonetic') < 0
                ? cols[1]
                : '';
          const posCol = colIdx('pos') >= 0 ? cols[colIdx('pos')] : '';
          const tagCol = colIdx('tag') >= 0 ? cols[colIdx('tag')] : '';
          const exchCol = colIdx('exchange') >= 0 ? cols[colIdx('exchange')] : '';
          const cleanPhonetic = phoneticCol ? `/${phoneticCol.replace(/^\/+|\/+$/g, '')}/` : '';

          this.addWordToBook(bookId, {
            word: norm,
            phoneticUs: cleanPhonetic || undefined,
            phoneticUk: cleanPhonetic || undefined,
            definition: defCol ? defCol.replace(/\\n/g, '\n') : undefined,
            translation: transCol ? transCol.replace(/\\n/g, '\n') : undefined,
            pos: posCol || undefined,
            tag: tagCol || undefined,
            exchange: exchCol || undefined,
            chapter: 'CSV 导入',
          });
          importedCount += 1;
        } else {
          // Plain text wordlist: "word" or "word\tmeaning"
          const parts = line.split(/\t+/);
          const norm = normalizeDictWord(parts[0] || '');
          if (!norm || !/[a-z]/i.test(norm)) continue;
          const alreadyInBase = Boolean(this.getBaseWord(norm));
          if (alreadyInBase) matchedBaseCount += 1;
          this.addWordToBook(bookId, {
            word: norm,
            translation: parts[1]?.trim() || undefined,
            chapter: '词表导入',
          });
          importedCount += 1;
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return { importedCount, matchedBaseCount };
  }

  /**
   * Produces a clean, self-contained single-file SQLite 3 offline database snapshot
   * via `VACUUM INTO` in a temp file so callers can stream large 170MB+ databases
   * with <1MB heap usage and guaranteed cleanup.
   */
  exportSqliteSnapshotFile(): { tmpPath: string; byteLength: number; cleanup: () => void } {
    const tmpPath = path.join(
      os.tmpdir(),
      `lumina-ecdict-snapshot-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.sqlite`,
    );
    const safePath = tmpPath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${safePath}'`);
    const byteLength = fs.statSync(tmpPath).size;
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup errors
      }
    };
    return { tmpPath, byteLength, cleanup };
  }

  getDbFileMtimeMs(): number {
    try {
      return fs.statSync(this.dbPath).mtimeMs;
    } catch {
      return 0;
    }
  }

  /**
   * Exports a compact, Chrome-Extension-ready offline bundle containing:
   *  - `wordbooksJson`: All preset exam wordbooks (Primary / Junior / Senior / CET-4 / CET-6 / Kaoyan / TOEFL / IELTS / GRE / TOEIC) with chapters
   *  - `ecdictCoreJson`: ~38,354 core ECDICT entries (100% of exam words + Oxford 3000 + Collins + BNC/COCA top 30k) + all 58,153 lemma mappings
   */
  exportChromeExtensionOfflineBundle(): {
    wordbooksJson: string;
    ecdictCoreJson: string;
    stats: {
      bookCount: number;
      mappingCount: number;
      dictWordCount: number;
      lemmaCount: number;
    };
  } {
    const presetBooks = this.db
      .prepare(
        `SELECT id, name, category, description, sort_order
         FROM wordbooks
         WHERE is_preset = 1 AND id != 'my-favorites'
         ORDER BY sort_order ASC, id ASC`,
      )
      .all() as Array<{
      id: string;
      name: string;
      category: string;
      description: string;
      sort_order: number;
    }>;

    const mappings = this.db
      .prepare(
        `SELECT bw.book_id, bw.word, bw.chapter
         FROM wordbook_words bw
         INNER JOIN wordbooks b ON b.id = bw.book_id
         WHERE b.is_preset = 1 AND b.id != 'my-favorites'
         ORDER BY bw.book_id ASC, bw.order_index ASC, bw.word ASC`,
      )
      .all() as Array<{ book_id: string; word: string; chapter: string }>;

    const wordsByBook = new Map<string, Array<string | [string, string]>>();
    for (const m of mappings) {
      let arr = wordsByBook.get(m.book_id);
      if (!arr) {
        arr = [];
        wordsByBook.set(m.book_id, arr);
      }
      arr.push(m.chapter ? [m.word, m.chapter] : m.word);
    }

    const booksPayload = presetBooks.map((b) => ({
      id: b.id,
      name: b.name,
      category: b.category,
      description: b.description || '',
      words: wordsByBook.get(b.id) || [],
    }));

    const coreRows = this.db
      .prepare(
        `SELECT word, phonetic, definition, translation, pos, collins, oxford, tag, bnc, frq, exchange,
                etymology_summary, etymology_mnemonic, cognates_json, examples_json
         FROM words
         WHERE (bnc > 0 AND bnc <= 30000)
            OR (frq > 0 AND frq <= 30000)
            OR tag != ''
            OR oxford = 1
            OR collins > 0
            OR word IN (
              SELECT DISTINCT bw.word
              FROM wordbook_words bw
              INNER JOIN wordbooks b ON b.id = bw.book_id
              WHERE b.is_preset = 1
            )`,
      )
      .all() as Array<Record<string, unknown>>;

    // Compact tuple format:
    // [0:phonetic, 1:translation, 2:definition, 3:pos, 4:tag, 5:collins, 6:oxford, 7:bnc, 8:frq, 9:exchange,
    //  10?:etymologySummary, 11?:etymologyMnemonic, 12?:cognates, 13?:examples]
    const dictObj: Record<string, unknown[]> = {};
    for (const r of coreRows) {
      const w = String(r.word || '');
      if (!w) continue;
      const arr: unknown[] = [
        String(r.phonetic || ''),
        String(r.translation || ''),
        String(r.definition || ''),
        String(r.pos || ''),
        String(r.tag || ''),
        Number(r.collins || 0),
        Number(r.oxford || 0),
        Number(r.bnc || 0),
        Number(r.frq || 0),
        String(r.exchange || ''),
      ];
      const etymSummary = String(r.etymology_summary || '');
      const etymMnemonic = String(r.etymology_mnemonic || '');
      const cognatesRaw = String(r.cognates_json || '');
      const examplesRaw = String(r.examples_json || '');
      const hasExtra =
        Boolean(etymSummary) ||
        Boolean(etymMnemonic) ||
        (cognatesRaw !== '' && cognatesRaw !== '[]') ||
        (examplesRaw !== '' && examplesRaw !== '[]');
      if (hasExtra) {
        arr.push(etymSummary);
        arr.push(etymMnemonic);
        arr.push(safeParseJson<DictCognate[]>(cognatesRaw, []).slice(0, 4));
        arr.push(safeParseJson<DictExample[]>(examplesRaw, []).slice(0, 2));
      }
      dictObj[w] = arr;
    }

    const lemmaRows = this.db
      .prepare('SELECT form, lemma FROM word_forms')
      .all() as Array<{ form: string; lemma: string }>;
    const lemmasObj: Record<string, string> = {};
    for (const lr of lemmaRows) {
      if (lr.form && lr.lemma) lemmasObj[lr.form] = lr.lemma;
    }

    const wordbooksJson = JSON.stringify({
      schemaVersion: 'lumina-ext-wordbooks-v1',
      bookCount: booksPayload.length,
      mappingCount: mappings.length,
      books: booksPayload,
    });

    const ecdictCoreJson = JSON.stringify({
      schemaVersion: 'lumina-ext-ecdict-v1',
      source: 'ECDICT (MIT) + Exam Wordlists',
      wordCount: Object.keys(dictObj).length,
      lemmaCount: Object.keys(lemmasObj).length,
      dict: dictObj,
      lemmas: lemmasObj,
    });

    return {
      wordbooksJson,
      ecdictCoreJson,
      stats: {
        bookCount: booksPayload.length,
        mappingCount: mappings.length,
        dictWordCount: Object.keys(dictObj).length,
        lemmaCount: Object.keys(lemmasObj).length,
      },
    };
  }

  exportSqliteSnapshotBuffer(): Buffer {
    const snap = this.exportSqliteSnapshotFile();
    try {
      return fs.readFileSync(snap.tmpPath);
    } finally {
      snap.cleanup();
    }
  }
}

let singletonDb: LocalEcdictSqlite | null = null;

export function getEcdictDb(): LocalEcdictSqlite {
  if (!singletonDb) {
    const dbPath = path.resolve(process.cwd(), 'data', 'lumina-ecdict.sqlite');
    singletonDb = new LocalEcdictSqlite(dbPath);
  }
  return singletonDb;
}
