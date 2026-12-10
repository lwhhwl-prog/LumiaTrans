import type { VocabEntry, VocabSrsGrade, VocabStatus } from '../types';

const VOCAB_STORAGE_KEY = 'lumina_studio_vocab_v1';
const VOCAB_HIGHLIGHT_KEY = 'lumina_studio_vocab_highlight_v1';
const DAY_MS = 24 * 60 * 60 * 1000;

export function normalizeVocabKey(word: string): string {
  return String(word || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Words & concise phrases (1-4 words, <= 48 chars, no line breaks) are eligible
 * for one-click crystal bookmarking without cluttering long paragraph translations.
 */
export function isVocabEligible(text: string): boolean {
  const clean = String(text || '').trim();
  if (!clean || clean.length < 2 || clean.length > 48) return false;
  if (/[\r\n]/.test(clean)) return false;
  // Must contain at least 2 letters (English word/phrase) or 2 CJK chars
  const hasLatin = /[A-Za-z]{2,}/.test(clean);
  const hasCjk = /[\u4e00-\u9fff]{2,}/.test(clean);
  if (!hasLatin && !hasCjk) return false;
  const wordCount = clean.split(/\s+/).filter(Boolean).length;
  return wordCount <= 4;
}

export function extractContextSentence(fullText: string, selectedText: string): string {
  const full = String(fullText || '').replace(/\s+/g, ' ').trim();
  const target = String(selectedText || '').replace(/\s+/g, ' ').trim();
  if (!full || !target) return '';
  const lowerFull = full.toLowerCase();
  const lowerTarget = target.toLowerCase();
  const idx = lowerFull.indexOf(lowerTarget);
  if (idx === -1) return full.slice(0, 220);

  let start = idx;
  while (start > 0 && !/[.!?。！？\n]/.test(full[start - 1])) {
    start -= 1;
    if (idx - start > 140) break;
  }
  let end = idx + target.length;
  while (end < full.length && !/[.!?。！？\n]/.test(full[end])) {
    end += 1;
    if (end - idx > 180) break;
  }
  if (end < full.length && /[.!?。！？]/.test(full[end])) {
    end += 1;
  }
  return full.slice(start, end).trim().slice(0, 220);
}

export function isVocabDueForReview(entry: VocabEntry, now = Date.now()): boolean {
  if (entry.status === 'mastered') return false;
  return entry.nextReviewAt <= now;
}

export function applyVocabSrsGrade(entry: VocabEntry, grade: VocabSrsGrade, now = Date.now()): VocabEntry {
  const nextReviewCount = (entry.reviewCount || 0) + 1;
  if (grade === 'hard') {
    return {
      ...entry,
      status: 'learning',
      reviewCount: nextReviewCount,
      nextReviewAt: now + 1 * DAY_MS,
      updatedAt: now,
    };
  }
  if (grade === 'good') {
    return {
      ...entry,
      status: 'learning',
      reviewCount: nextReviewCount,
      nextReviewAt: now + 3 * DAY_MS,
      updatedAt: now,
    };
  }
  // 'easy' -> mastered immediately and scheduled far out
  return {
    ...entry,
    status: 'mastered',
    reviewCount: nextReviewCount,
    nextReviewAt: now + 30 * DAY_MS,
    updatedAt: now,
  };
}

export function sanitizeVocabEntry(raw: unknown): VocabEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const word = String(r.word || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  if (!word) return null;
  const id = normalizeVocabKey(word);
  const status: VocabStatus =
    r.status === 'mastered' || r.status === 'learning' || r.status === 'new' ? r.status : 'new';
  const now = Date.now();
  return {
    id,
    word,
    translation: String(r.translation || '').trim().slice(0, 400),
    phoneticUs: typeof r.phoneticUs === 'string' ? r.phoneticUs.trim().slice(0, 60) : undefined,
    phoneticUk: typeof r.phoneticUk === 'string' ? r.phoneticUk.trim().slice(0, 60) : undefined,
    contextSentence: typeof r.contextSentence === 'string' ? r.contextSentence.trim().slice(0, 260) : undefined,
    sourceTitle: typeof r.sourceTitle === 'string' ? r.sourceTitle.trim().slice(0, 120) : undefined,
    sourceUrl: typeof r.sourceUrl === 'string' && /^https?:\/\//i.test(r.sourceUrl.trim()) ? r.sourceUrl.trim().slice(0, 500) : undefined,
    etymologySummary: typeof r.etymologySummary === 'string' ? r.etymologySummary.trim().slice(0, 220) : undefined,
    status,
    lookupCount: Math.max(1, Number(r.lookupCount) || 1),
    reviewCount: Math.max(0, Number(r.reviewCount) || 0),
    nextReviewAt: Number(r.nextReviewAt) || now,
    createdAt: Number(r.createdAt) || now,
    updatedAt: Number(r.updatedAt) || now,
  };
}

export const STARTER_DEMO_VOCAB: VocabEntry[] = [
  {
    id: 'translucent',
    word: 'translucent',
    translation: '半透明的；透光的',
    phoneticUs: '/trænsˈluːsənt/',
    phoneticUk: '/trænzˈluːsənt/',
    contextSentence:
      'When translucent glass surfaces respond to ambient light rather than competing with the typography they carry, reading feels effortless.',
    sourceTitle: 'Optical Clarity and Restraint in Modern Interfaces',
    etymologySummary: 'trans-（穿过）+ lucere（发光）+ -ent → 允许光线穿过的',
    status: 'new',
    lookupCount: 2,
    reviewCount: 0,
    nextReviewAt: Date.now() - 1000,
    createdAt: Date.now() - 2 * DAY_MS,
    updatedAt: Date.now() - 2 * DAY_MS,
  },
  {
    id: 'luminance',
    word: 'luminance',
    translation: '亮度；发光度',
    phoneticUs: '/ˈluːmɪnəns/',
    phoneticUk: '/ˈluːmɪnəns/',
    contextSentence:
      'True minimalism is never the absence of craft; it is the deliberate removal of visual friction until only luminance, proportion, and immediate responsiveness remain.',
    sourceTitle: 'Optical Clarity and Restraint in Modern Interfaces',
    etymologySummary: 'lumen（光）+ -ance（状态）→ 发光的程度',
    status: 'learning',
    lookupCount: 3,
    reviewCount: 1,
    nextReviewAt: Date.now() - 1000,
    createdAt: Date.now() - 4 * DAY_MS,
    updatedAt: Date.now() - 1 * DAY_MS,
  },
  {
    id: 'syntactic',
    word: 'syntactic',
    translation: '句法的；语法结构的',
    phoneticUs: '/sɪnˈtæktɪk/',
    phoneticUk: '/sɪnˈtæktɪk/',
    contextSentence:
      'Cross-lingual comprehension during technical reading often breaks down because conventional dictionaries strip away domain context and syntactic nuance.',
    sourceTitle: 'Low-Latency Contextual Translation via Sparse Routing',
    etymologySummary: 'syn-（共同）+ tax（排列）+ -ic → 词语排列规则的',
    status: 'new',
    lookupCount: 2,
    reviewCount: 0,
    nextReviewAt: Date.now() - 1000,
    createdAt: Date.now() - 3 * DAY_MS,
    updatedAt: Date.now() - 3 * DAY_MS,
  },
];

export function loadStudioVocab(): VocabEntry[] {
  try {
    const raw = window.localStorage.getItem(VOCAB_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(sanitizeVocabEntry).filter((x): x is VocabEntry => x !== null);
  } catch {
    return [];
  }
}

export function saveStudioVocab(entries: VocabEntry[]): void {
  try {
    window.localStorage.setItem(VOCAB_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // ignore quota errors
  }
}

export function loadVocabHighlightEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(VOCAB_HIGHLIGHT_KEY);
    if (raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveVocabHighlightEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(VOCAB_HIGHLIGHT_KEY, enabled ? '1' : '0');
  } catch {
    // ignore
  }
}

function escapeCsvCell(val: string): string {
  const raw = String(val || '').replace(/\r?\n/g, ' ');
  // Neutralize spreadsheet formula prefixes (=, +, -, @, tab) when opened in Excel/Sheets
  const safe = /^[=+\-@\t]/.test(raw) ? `'${raw}` : raw;
  if (/[",\t]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function exportVocabToAnkiCsv(entries: VocabEntry[]): string {
  const header = ['Word', 'Phonetic', 'Translation', 'Context', 'Etymology', 'Source', 'Status'].join(',');
  const rows = entries.map((e) => {
    const phonetic = [e.phoneticUs ? `US ${e.phoneticUs}` : '', e.phoneticUk ? `UK ${e.phoneticUk}` : '']
      .filter(Boolean)
      .join(' / ');
    return [
      escapeCsvCell(e.word),
      escapeCsvCell(phonetic),
      escapeCsvCell(e.translation),
      escapeCsvCell(e.contextSentence || ''),
      escapeCsvCell(e.etymologySummary || ''),
      escapeCsvCell(e.sourceTitle || ''),
      escapeCsvCell(e.status),
    ].join(',');
  });
  return '\uFEFF' + [header, ...rows].join('\r\n');
}

export function exportVocabToJson(entries: VocabEntry[]): string {
  return JSON.stringify(
    {
      app: 'Lumina Translate',
      schema: 'lumina-vocab-v1',
      exportedAt: new Date().toISOString(),
      count: entries.length,
      entries,
    },
    null,
    2,
  );
}

const MAX_IMPORT_JSON_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ENTRIES = 2000;

export function parseImportedVocabJson(rawText: string): VocabEntry[] {
  if (rawText.length > MAX_IMPORT_JSON_BYTES) {
    throw new Error('备份文件超过 5 MB 限制，请拆分后再导入。');
  }
  const parsed = JSON.parse(rawText);
  const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : null;
  if (!list) {
    throw new Error('文件格式不匹配，请选择由 Lumina 导出的单词本 .json 文件。');
  }
  const rawItems: unknown[] = list.slice(0, MAX_IMPORT_ENTRIES);
  return rawItems.map((item) => sanitizeVocabEntry(item)).filter((x: VocabEntry | null): x is VocabEntry => x !== null);
}
