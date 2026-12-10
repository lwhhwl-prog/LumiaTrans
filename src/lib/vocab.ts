import type { VocabEntry, VocabSrsGrade, VocabStatus, WordEtymology } from '../types';

const STUDIO_VOCAB_STORAGE_KEY = 'lumina_studio_vocab_v1';
const STUDIO_VOCAB_HIGHLIGHT_KEY = 'lumina_studio_vocab_highlight_v1';
const STUDIO_LOOKUP_HISTORY_KEY = 'lumina_studio_lookup_history_v1';
const DAY_MS = 24 * 60 * 60 * 1000;
const LOOKUP_WINDOW_MS = 7 * DAY_MS;

export function normalizeVocabKey(word: string): string {
  return word
    .trim()
    .replace(/^[\s"'“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'“”‘’()[\]{}<>,.;:!?—–·]+$/g, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const CJK_RE = /[\u4e00-\u9fff\u3400-\u4dbf\u3040-\u30ff\uac00-\ud7af]/;

export function hasCjk(text: string): boolean {
  return CJK_RE.test(String(text || ''));
}

export function cleanEnglishVocabTerm(text: string): string {
  return String(text || '')
    .trim()
    .replace(/^[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+|[\s"'`“”‘’()[\]{}<>,.;:!?—–·]+$/g, '')
    .replace(/\s+/g, ' ')
    .slice(0, 64);
}

export function isEnglishVocabTerm(text: string): boolean {
  const cleaned = cleanEnglishVocabTerm(text);
  if (!cleaned || cleaned.length < 2 || cleaned.length > 64) return false;
  if (/[\r\n]/.test(cleaned) || CJK_RE.test(cleaned)) return false;
  if (!/[a-zA-Z]/.test(cleaned)) return false;
  if (/:\/\/|@/.test(cleaned)) return false;
  const words = cleaned.split(/\s+/).filter(Boolean);
  return words.length >= 1 && words.length <= 6;
}

export interface ResolvedEnglishVocabPair {
  word: string;
  translation: string;
  contextSentence?: string;
  contextSentenceZh?: string;
}

/**
 * This vocabulary book is strictly an English Vocabulary Book:
 * - If the user selected an English word/phrase, store it as `word` and its Chinese meaning as `translation`.
 * - If the user selected Chinese (e.g. "默契" -> "tacit agreement"), automatically store the English
 *   translation ("tacit agreement") as `word` and the Chinese selection ("默契") as `translation`.
 * - Never allow pure Chinese text as a headword.
 */
export function resolveEnglishVocabPair(
  sourceText: string,
  translatedText?: string,
  rawContext?: string,
  rawContextZh?: string,
): ResolvedEnglishVocabPair | null {
  const cleanSrc = String(sourceText || '').trim().replace(/\s+/g, ' ');
  const cleanTrans = String(translatedText || '').trim().replace(/\s+/g, ' ');
  const ctx = String(rawContext || '').trim().slice(0, 260);
  const ctxZh = String(rawContextZh || '').trim().slice(0, 260);

  if (isEnglishVocabTerm(cleanSrc)) {
    const word = cleanEnglishVocabTerm(cleanSrc);
    const translation =
      cleanTrans && cleanTrans.toLowerCase() !== word.toLowerCase() ? cleanTrans.slice(0, 320) : '';
    const enCtx = ctx && !hasCjk(ctx) ? ctx : undefined;
    const zhCtx = ctxZh && hasCjk(ctxZh) ? ctxZh : ctx && hasCjk(ctx) && !enCtx ? ctx : undefined;
    return { word, translation, contextSentence: enCtx, contextSentenceZh: zhCtx };
  }

  if (hasCjk(cleanSrc) && isEnglishVocabTerm(cleanTrans)) {
    const word = cleanEnglishVocabTerm(cleanTrans);
    const translation = cleanSrc.slice(0, 320);
    // Keep English context only if explicitly English; let enrichment supply a matched EN + ZH bilingual pair
    const enCtx = ctx && !hasCjk(ctx) ? ctx : undefined;
    const zhCtx = enCtx ? (ctxZh && hasCjk(ctxZh) ? ctxZh : undefined) : undefined;
    return { word, translation, contextSentence: enCtx, contextSentenceZh: zhCtx };
  }

  return null;
}

export function isVocabEligible(text: string, translatedText?: string): boolean {
  return Boolean(resolveEnglishVocabPair(text, translatedText));
}

export function deriveSourceDomain(sourceUrl?: string, sourceTitle?: string): string | undefined {
  if (sourceUrl) {
    try {
      const parsed = new URL(sourceUrl);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        return parsed.hostname.replace(/^www\./i, '').slice(0, 80);
      }
    } catch {
      // ignore invalid URL
    }
  }
  const cleanTitle = (sourceTitle || '').trim();
  if (cleanTitle) return cleanTitle.slice(0, 60);
  return undefined;
}

export function sanitizeVocabTags(raw: unknown): string[] {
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
    if (out.length >= 6) break;
  }
  return out;
}

export function formatEtymologyForVocab(etym: WordEtymology | null | undefined): {
  summary?: string;
  mnemonic?: string;
} {
  if (!etym) return {};
  let summary = '';
  if (Array.isArray(etym.parts) && etym.parts.length > 0) {
    summary = etym.parts
      .map((p) => {
        const token = p.part || '';
        const gloss = p.meaning || '';
        return gloss ? `${token}(${gloss})` : token;
      })
      .filter(Boolean)
      .join(' + ');
  }
  if (!summary && etym.summary) {
    summary = String(etym.summary).trim();
  }
  const mnemonic = String(etym.mnemonic || '').trim();
  return {
    summary: summary ? summary.slice(0, 220) : undefined,
    mnemonic: mnemonic ? mnemonic.slice(0, 220) : undefined,
  };
}

export function isVocabEntryIncomplete(entry: VocabEntry): boolean {
  const cleanWord = normalizeVocabKey(entry.word);
  const cleanTrans = (entry.translation || '').trim().toLowerCase();
  const missingTrans = !cleanTrans || cleanTrans === cleanWord;
  const isSingleEnglish = /^[a-z][a-z'-]{2,34}$/i.test(entry.word.trim());
  const missingEtym = isSingleEnglish && !entry.etymologySummary && !entry.etymologyMnemonic;
  const missingContextEn = !entry.contextSentence || hasCjk(entry.contextSentence);
  const missingContextZh = !entry.contextSentenceZh;
  return missingTrans || missingEtym || missingContextEn || missingContextZh;
}

export function extractContextSentence(fullText: string, selectedText: string): string {
  const cleanFull = fullText.replace(/\s+/g, ' ').trim();
  const cleanSel = selectedText.replace(/\s+/g, ' ').trim();
  if (!cleanFull || !cleanSel) return '';
  const idx = cleanFull.toLowerCase().indexOf(cleanSel.toLowerCase());
  if (idx === -1) return '';

  let start = idx;
  while (start > 0 && idx - start < 180) {
    const ch = cleanFull[start - 1];
    if (ch === '.' || ch === '!' || ch === '?' || ch === '。' || ch === '！' || ch === '？' || ch === '\n') {
      break;
    }
    start -= 1;
  }
  let end = idx + cleanSel.length;
  while (end < cleanFull.length && end - (idx + cleanSel.length) < 180) {
    const ch = cleanFull[end];
    end += 1;
    if (ch === '.' || ch === '!' || ch === '?' || ch === '。' || ch === '！' || ch === '？') {
      break;
    }
  }
  return cleanFull.slice(start, end).trim().slice(0, 260);
}

export function isVocabDueForReview(entry: VocabEntry, now = Date.now()): boolean {
  if (entry.status === 'mastered') return false;
  return entry.nextReviewAt <= now;
}

export function applyVocabSrsGrade(entry: VocabEntry, grade: VocabSrsGrade, now = Date.now()): VocabEntry {
  const nextCount = entry.reviewCount + 1;
  if (grade === 'again') {
    return {
      ...entry,
      status: 'learning',
      reviewCount: nextCount,
      nextReviewAt: now + 10 * 60 * 1000,
      updatedAt: now,
    };
  }
  if (grade === 'hard') {
    return {
      ...entry,
      status: 'learning',
      reviewCount: nextCount,
      nextReviewAt: now + DAY_MS,
      updatedAt: now,
    };
  }
  if (grade === 'good') {
    const days = nextCount <= 1 ? 4 : nextCount === 2 ? 7 : 14;
    return {
      ...entry,
      status: 'learning',
      reviewCount: nextCount,
      nextReviewAt: now + days * DAY_MS,
      updatedAt: now,
    };
  }
  return {
    ...entry,
    status: 'mastered',
    reviewCount: nextCount,
    nextReviewAt: now + 15 * DAY_MS,
    updatedAt: now,
  };
}

export function sanitizeVocabEntry(raw: unknown): VocabEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  let word = String(r.word || '').trim().replace(/\s+/g, ' ').slice(0, 80);
  let translation = String(r.translation || '').trim().slice(0, 400);
  let contextSentence =
    typeof r.contextSentence === 'string' && r.contextSentence.trim()
      ? r.contextSentence.trim().slice(0, 260)
      : undefined;
  let contextSentenceZh =
    typeof r.contextSentenceZh === 'string' && r.contextSentenceZh.trim()
      ? r.contextSentenceZh.trim().slice(0, 260)
      : undefined;

  // Enforce English-only headword & auto-migrate legacy Chinese-headed entries (e.g. 默契 / tacit agreement)
  if (!isEnglishVocabTerm(word)) {
    if (hasCjk(word) && isEnglishVocabTerm(translation)) {
      const origZh = word;
      word = cleanEnglishVocabTerm(translation);
      translation = origZh;
      if (contextSentence && hasCjk(contextSentence)) {
        // Clear mismatched Chinese-only context so enrichment fetches a paired EN + ZH bilingual sentence
        contextSentence = undefined;
      }
    } else {
      return null;
    }
  } else {
    word = cleanEnglishVocabTerm(word);
  }

  if (contextSentence && hasCjk(contextSentence)) {
    if (!contextSentenceZh) contextSentenceZh = contextSentence;
    contextSentence = undefined;
  }

  const id = normalizeVocabKey(word);
  if (!id) return null;
  const status: VocabStatus =
    r.status === 'mastered' || r.status === 'learning' || r.status === 'new' ? r.status : 'new';
  const now = Date.now();
  const sourceTitle = typeof r.sourceTitle === 'string' ? r.sourceTitle.trim().slice(0, 120) : undefined;
  const sourceUrl =
    typeof r.sourceUrl === 'string' && /^https?:\/\//i.test(r.sourceUrl.trim())
      ? r.sourceUrl.trim().slice(0, 500)
      : undefined;
  const sourceDomain =
    typeof r.sourceDomain === 'string' && r.sourceDomain.trim()
      ? r.sourceDomain.trim().slice(0, 80)
      : deriveSourceDomain(sourceUrl, sourceTitle);
  const tags = sanitizeVocabTags(r.tags);

  return {
    id,
    word,
    translation,
    phoneticUs: typeof r.phoneticUs === 'string' && r.phoneticUs.trim() ? r.phoneticUs.trim().slice(0, 60) : undefined,
    phoneticUk: typeof r.phoneticUk === 'string' && r.phoneticUk.trim() ? r.phoneticUk.trim().slice(0, 60) : undefined,
    contextSentence,
    contextSentenceZh,
    sourceTitle,
    sourceUrl,
    sourceDomain,
    etymologySummary:
      typeof r.etymologySummary === 'string' && r.etymologySummary.trim()
        ? r.etymologySummary.trim().slice(0, 220)
        : undefined,
    etymologyMnemonic:
      typeof r.etymologyMnemonic === 'string' && r.etymologyMnemonic.trim()
        ? r.etymologyMnemonic.trim().slice(0, 220)
        : undefined,
    tags: tags.length > 0 ? tags : undefined,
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
    phoneticUs: '/trænzˈluːsnt/',
    phoneticUk: '/trænzˈluːsnt/',
    contextSentence:
      'Rather than forcing your eyes to jump to another browser tab, a well-crafted translucent card meets your gaze right where you are reading.',
    contextSentenceZh:
      '与其迫使视线跳到另一个浏览器标签页，一张精雕细琢的半透明卡片会在你正在阅读的位置轻盈浮现。',
    sourceTitle: 'Designing Translucent Reading Interfaces',
    sourceDomain: '设计文章',
    etymologySummary: 'trans-(穿过) + luc(光) + -ent(形容词)',
    etymologyMnemonic: '光线可以穿过却柔和漫射——即「半透明的」。',
    tags: ['设计', '阅读体验'],
    status: 'learning',
    lookupCount: 3,
    reviewCount: 1,
    nextReviewAt: Date.now() - 3600_000,
    createdAt: Date.now() - 3 * DAY_MS,
    updatedAt: Date.now() - 3600_000,
  },
  {
    id: 'luminance',
    word: 'luminance',
    translation: '亮度；发光度',
    phoneticUs: '/ˈluːmɪnəns/',
    phoneticUk: '/ˈluːmɪnəns/',
    contextSentence:
      'Every surface balances ambient luminance, crisp typography, and subtle depth so complex technical prose becomes effortless to absorb.',
    contextSentenceZh:
      '每一层界面都在环境亮度、清晰排版与克制层次之间取得平衡，让复杂的技术文章变得轻松易读。',
    sourceTitle: 'Designing Translucent Reading Interfaces',
    sourceDomain: '设计文章',
    etymologySummary: 'lumin(光) + -ance(名词状态)',
    etymologyMnemonic: '词根 lumin 表示光（同 luminous、illuminate），引申为表面呈现的「亮度」。',
    tags: ['设计'],
    status: 'new',
    lookupCount: 2,
    reviewCount: 0,
    nextReviewAt: Date.now() - 1800_000,
    createdAt: Date.now() - 2 * DAY_MS,
    updatedAt: Date.now() - 1800_000,
  },
  {
    id: 'syntactic',
    word: 'syntactic',
    translation: '句法的；语法结构的',
    phoneticUs: '/sɪnˈtæktɪk/',
    phoneticUk: '/sɪnˈtæktɪk/',
    contextSentence:
      'They bridge syntactic structure, domain terminology, and cultural nuance without flattening the author’s original tone.',
    contextSentenceZh:
      '它们能够兼顾句法结构、专业术语与文化细微差别，而不会抹平作者原有的语气。',
    sourceTitle: 'Neural Machine Translation in Everyday Work',
    sourceDomain: '技术文档',
    etymologySummary: 'syn-(共同) + tact(排列) + -ic(形容词)',
    etymologyMnemonic: '把词语按规则「共同排列」成句子——即「句法的」。',
    tags: ['AI', '技术文档'],
    status: 'new',
    lookupCount: 1,
    reviewCount: 0,
    nextReviewAt: Date.now(),
    createdAt: Date.now() - DAY_MS,
    updatedAt: Date.now() - DAY_MS,
  },
];

export function loadStudioVocab(): VocabEntry[] {
  try {
    const raw = localStorage.getItem(STUDIO_VOCAB_STORAGE_KEY);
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
    localStorage.setItem(STUDIO_VOCAB_STORAGE_KEY, JSON.stringify(entries.slice(0, 2000)));
  } catch {
    // ignore quota errors
  }
}

export function loadVocabHighlightEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STUDIO_VOCAB_HIGHLIGHT_KEY);
    if (raw === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function saveVocabHighlightEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STUDIO_VOCAB_HIGHLIGHT_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

// 7-day rolling lookup history for implicit hot-word hints on unsaved words
function loadLookupHistoryMap(): Record<string, number[]> {
  try {
    const raw = localStorage.getItem(STUDIO_LOOKUP_HISTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, number[]>) : {};
  } catch {
    return {};
  }
}

export function recordStudioLookupHistory(word: string, now = Date.now()): number {
  const key = normalizeVocabKey(word);
  if (!key || !isVocabEligible(word)) return 0;
  const cutoff = now - LOOKUP_WINDOW_MS;
  const map = loadLookupHistoryMap();
  const pruned: Record<string, number[]> = {};
  const entries = Object.entries(map);
  for (const [k, stamps] of entries) {
    if (!Array.isArray(stamps)) continue;
    const recent = stamps.filter((t) => typeof t === 'number' && t >= cutoff).slice(-20);
    if (recent.length > 0) pruned[k] = recent;
  }
  const current = pruned[key] || [];
  // Avoid double-counting rapid retries within 15s
  if (current.length === 0 || now - current[current.length - 1] > 15_000) {
    current.push(now);
  }
  pruned[key] = current.slice(-20);
  // Keep bounded to 500 keys
  const keys = Object.keys(pruned);
  if (keys.length > 500) {
    keys.slice(0, keys.length - 500).forEach((k) => delete pruned[k]);
  }
  try {
    localStorage.setItem(STUDIO_LOOKUP_HISTORY_KEY, JSON.stringify(pruned));
  } catch {
    // ignore storage errors
  }
  return pruned[key].length;
}

export function getStudioRecentLookupCount(word: string, now = Date.now()): number {
  const key = normalizeVocabKey(word);
  if (!key) return 0;
  const cutoff = now - LOOKUP_WINDOW_MS;
  const map = loadLookupHistoryMap();
  const stamps = map[key];
  if (!Array.isArray(stamps)) return 0;
  return stamps.filter((t) => typeof t === 'number' && t >= cutoff).length;
}

function neutralizeFormulaCell(val: string | undefined): string {
  const raw = String(val || '').replace(/\r?\n/g, ' ').trim();
  return /^[=+\-@\t]/.test(raw) ? `'${raw}` : raw;
}

function escapeCsvCell(val: string | undefined): string {
  return `"${neutralizeFormulaCell(val).replace(/"/g, '""')}"`;
}

function escapeTsvCell(val: string | undefined): string {
  return neutralizeFormulaCell(val).replace(/\t/g, ' ');
}

export function exportVocabToAnkiCsv(entries: VocabEntry[]): string {
  const header = ['Word', 'Phonetics', 'Translation', 'ContextSentenceEN', 'ContextSentenceZH', 'Etymology', 'Source', 'Tags'].join(',');
  const rows = entries.map((e) => {
    const phonetics = [e.phoneticUs ? `US ${e.phoneticUs}` : '', e.phoneticUk ? `UK ${e.phoneticUk}` : '']
      .filter(Boolean)
      .join(' · ');
    const etymFull = [e.etymologySummary, e.etymologyMnemonic].filter(Boolean).join(' — ');
    const tagStr = ['lumina', e.status, ...(e.tags || [])].join(' ');
    return [
      escapeCsvCell(e.word),
      escapeCsvCell(phonetics),
      escapeCsvCell(e.translation),
      escapeCsvCell(e.contextSentence || ''),
      escapeCsvCell(e.contextSentenceZh || ''),
      escapeCsvCell(etymFull),
      escapeCsvCell(e.sourceTitle || e.sourceUrl || ''),
      escapeCsvCell(tagStr),
    ].join(',');
  });
  return `\uFEFF${header}\n${rows.join('\n')}`;
}

export function exportVocabToAnkiTsv(entries: VocabEntry[]): string {
  const header = ['Word', 'Phonetics', 'Translation', 'ContextSentenceEN', 'ContextSentenceZH', 'Etymology', 'Source', 'Tags'].join('\t');
  const rows = entries.map((e) => {
    const phonetics = [e.phoneticUs ? `US ${e.phoneticUs}` : '', e.phoneticUk ? `UK ${e.phoneticUk}` : '']
      .filter(Boolean)
      .join(' · ');
    const etymFull = [e.etymologySummary, e.etymologyMnemonic].filter(Boolean).join(' — ');
    const tagStr = ['lumina', e.status, ...(e.tags || [])].join(' ');
    return [
      escapeTsvCell(e.word),
      escapeTsvCell(phonetics),
      escapeTsvCell(e.translation),
      escapeTsvCell(e.contextSentence || ''),
      escapeTsvCell(e.contextSentenceZh || ''),
      escapeTsvCell(etymFull),
      escapeTsvCell(e.sourceTitle || e.sourceUrl || ''),
      escapeTsvCell(tagStr),
    ].join('\t');
  });
  return `\uFEFF${header}\n${rows.join('\n')}`;
}

export function exportVocabToMarkdown(entries: VocabEntry[]): string {
  const stamp = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `# Lumina 水晶英文单词本笔记 (${stamp})`,
    '',
    `共收录 **${entries.length}** 个词条。`,
    '',
  ];
  for (const e of entries) {
    const phonetics = [e.phoneticUs ? `美 \`${e.phoneticUs}\`` : '', e.phoneticUk && e.phoneticUk !== e.phoneticUs ? `英 \`${e.phoneticUk}\`` : '']
      .filter(Boolean)
      .join(' · ');
    lines.push(`## ${e.word}${phonetics ? ` — ${phonetics}` : ''}`);
    if (e.translation) lines.push(`- **释义**：${e.translation}`);
    if (e.etymologySummary || e.etymologyMnemonic) {
      const etymParts = [e.etymologySummary, e.etymologyMnemonic].filter(Boolean).join('；');
      lines.push(`- **词根记忆**：${etymParts}`);
    }
    if (e.contextSentence) lines.push(`- **英文例句**：${e.contextSentence}`);
    if (e.contextSentenceZh) lines.push(`- **例句中文**：${e.contextSentenceZh}`);
    const meta: string[] = [];
    if (e.sourceTitle && e.sourceUrl) meta.push(`[${e.sourceTitle}](${e.sourceUrl})`);
    else if (e.sourceTitle) meta.push(e.sourceTitle);
    if (e.tags && e.tags.length > 0) meta.push(e.tags.map((t) => `#${t}`).join(' '));
    meta.push(`查询 ${e.lookupCount} 次`);
    lines.push(`- **来源与备注**：${meta.join(' · ')}`);
    lines.push('');
  }
  return lines.join('\n');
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
  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { entries?: unknown[] }).entries)
      ? (parsed as { entries: unknown[] }).entries
      : [];
  if (rawList.length === 0) {
    throw new Error('文件中未找到可导入的词条列表');
  }
  const clean = rawList
    .slice(0, MAX_IMPORT_ENTRIES)
    .map(sanitizeVocabEntry)
    .filter((x): x is VocabEntry => x !== null);
  if (clean.length === 0) {
    throw new Error('词条格式无效，请使用 Lumina 导出的 JSON 备份文件');
  }
  return clean;
}
