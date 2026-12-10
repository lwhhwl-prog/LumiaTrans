/**
 * Bulk Open-Source ECDICT + Multi-Exam Wordlist Importer for Lumina Translate
 *
 * Architecture: "Single MIT Base Dictionary (skywind3000/ECDICT) + Exam Wordbook Mappings"
 * - Base Dictionary (`words` table): skywind3000/ECDICT (MIT License, ~770,000 entries)
 * - Fast O(1) Lemmatization (`word_forms` table): Built from ECDICT `exchange` column
 * - Preset Wordbooks (`wordbook_words` table):
 *     * Primary (K12): mahavivo/english-wordlists/小学英语大纲词汇.txt
 *     * Junior High (中考): ECDICT `zk` tag + mahavivo/中考英语词汇表.txt
 *     * Senior High (高考): ECDICT `gk` tag + mahavivo/Highschool_edited.txt
 *     * CET-4 (四级): ECDICT `cet4` tag + mahavivo/CET4_edited.txt
 *     * CET-6 (六级): ECDICT `cet6` tag + mahavivo/CET6_edited.txt
 *     * Kaoyan (考研): ECDICT `ky` tag + mahavivo/NPEE_Wordlist.txt
 *     * TOEFL (托福): ECDICT `toefl` tag + mahavivo/TOEFL.txt
 *     * XDF TOEFL (新东方托福核心 · 词以类记): 张红岩《托福词以类记》(35学科场景) + 新东方绿宝书 TOEFL_3.json + 全库回填词根助记/双语例句/同根词
 *     * IELTS (雅思): ECDICT `ielts` tag
 *     * GRE (红宝书): ECDICT `gre` tag + mahavivo/红宝书 GRE词汇精选.csv
 *     * TOEIC (托业全量 · 方案B): TOEIC 600 Core + TSL 1.2 (TOEIC Service List) + QWERTY TOEIC + BSL 1.2 (Business Service List) + BEC 2/3 + NGSL 1.2 (~6,000+ words, 99% exam coverage)
 *
 * Usage: npx tsx scripts/import-ecdict-full.ts
 */

import fs from 'fs';
import path from 'path';
import readline from 'readline';
import {
  classifyToeicScenario,
  TOEIC_SCENARIOS,
  TOEIC_SCENARIO_ORDER,
  type ToeicScenario,
} from './toeic-scenarios.ts';
import { DatabaseSync } from 'node:sqlite';

const DB_PATH = path.resolve(process.cwd(), 'data', 'lumina-ecdict.sqlite');
const CACHE_DIR = '/tmp/lumina-vocab-sources';

const ECDICT_CSV_URL = 'https://raw.githubusercontent.com/skywind3000/ECDICT/master/ecdict.csv';
const TOEIC_CSV_URL =
  'https://raw.githubusercontent.com/tranngocminhhieu/toeic-600-words-dataset/main/data/toeic_600_words.csv';
const TSL_CSV_URL =
  'https://raw.githubusercontent.com/sholvoir/vocabulary/main/origin/TSL1.2LemmatizedForTeaching.csv';
const BSL_CSV_URL =
  'https://raw.githubusercontent.com/sholvoir/vocabulary/main/origin/BSL1.2LemmatizedForTeaching.csv';
const NGSL_CSV_URL =
  'https://raw.githubusercontent.com/sholvoir/vocabulary/main/origin/NGSL1.2LemmatizedForTeaching.csv';
const QWERTY_TOEIC_JSON_URL =
  'https://raw.githubusercontent.com/RealKai42/qwerty-learner/master/public/dicts/TOEIC.json';
const BEC2_JSON_URL =
  'https://raw.githubusercontent.com/RealKai42/qwerty-learner/master/public/dicts/BEC_2_T.json';
const BEC3_JSON_URL =
  'https://raw.githubusercontent.com/RealKai42/qwerty-learner/master/public/dicts/BEC_3_T.json';
const XDF_TOEFL3_NDJSON_URL =
  'https://raw.githubusercontent.com/sholvoir/vocabulary/main/origin/TOEFL_3.json';
const ZHY_TOEFL_JSON_URL =
  'https://raw.githubusercontent.com/RealKai42/qwerty-learner/master/public/dicts/Categorized_TOEFL_Vocabulary_by_Zhanghongyan.json';
const MAHAVIVO_BASE = 'https://raw.githubusercontent.com/mahavivo/english-wordlists/master/';

function normalizeWord(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .slice(0, 80);
}

function stripWordKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]/g, '');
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

function formatPhonetic(raw: string): string {
  const clean = String(raw || '').trim().replace(/^\/+|\/+$/g, '').trim();
  return clean ? `/${clean}/` : '';
}

function unescapeEcdictText(raw: string): string {
  return String(raw || '')
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '')
    .trim();
}

async function ensureCachedFile(url: string, localName: string, fallbackPath?: string): Promise<string> {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const targetPath = path.join(CACHE_DIR, localName);
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 100) {
    return targetPath;
  }
  if (fallbackPath && fs.existsSync(fallbackPath) && fs.statSync(fallbackPath).size > 100) {
    return fallbackPath;
  }
  console.log(`[download] ${localName} ...`);
  const res = await fetch(url, { headers: { 'User-Agent': 'lumina-translate-importer/1.7.1' } });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(targetPath, buf);
  console.log(`[download] ${localName}: ${(buf.length / 1024 / 1024).toFixed(2)} MB`);
  return targetPath;
}

function extractEnglishHeadwordsFromText(content: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    // Skip single-letter alphabet headers or Chinese-only header lines
    if (/^[A-Z]$/.test(line) || /^[\u4e00-\u9fff(（]/.test(line)) continue;
    // Match leading English word/phrase before tab, bracket, comma, or Chinese explanation
    const m = /^([A-Za-z][A-Za-z'\-]{1,36}(?:\s+[A-Za-z][A-Za-z'\-]{1,20}){0,2})/.exec(line);
    if (!m) continue;
    const candidate = normalizeWord(m[1]);
    // Skip 1-char or non-word noise
    if (candidate.length < 2 || !/[a-z]/.test(candidate)) continue;
    if (!seen.has(candidate)) {
      seen.add(candidate);
      words.push(candidate);
    }
  }
  return words;
}

function extractWordsFromCsv(content: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    const w = normalizeWord(cols[0] || '');
    if (!w || w === 'word' || w.length < 2 || !/^[a-z][a-z'\s-]{1,42}$/.test(w)) continue;
    if (!seen.has(w)) {
      seen.add(w);
      words.push(w);
    }
  }
  return words;
}

interface ToeicRow {
  word: string;
  topic: string;
  exampleEn: string;
  definitionEn: string;
  phonetic: string;
  pos: string;
}

function parseToeic600Csv(content: string): ToeicRow[] {
  const rows: ToeicRow[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    const cols = parseCsvLine(line);
    // english,type,vietnamese,pronounce,explain,example,example_vietnamese,image_url,audio_url,topic,topic_url
    const word = normalizeWord(cols[0] || '');
    if (!word || !/^[a-z][a-z'\s-]{1,42}$/.test(word) || seen.has(word)) continue;
    seen.add(word);
    rows.push({
      word,
      pos: (cols[1] || '').trim().slice(0, 24),
      phonetic: formatPhonetic(cols[3] || ''),
      definitionEn: (cols[4] || '').trim().slice(0, 300),
      exampleEn: (cols[5] || '').trim().slice(0, 260),
      topic: (cols[9] || 'TOEIC Core').trim().slice(0, 48),
    });
  }
  return rows;
}

function parseLemmatizedServiceCsv(content: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const head = normalizeWord(line.split(',')[0] || '');
    if (!head || head.length < 2 || !/^[a-z][a-z'\s-]{1,42}$/.test(head)) continue;
    if (!seen.has(head)) {
      seen.add(head);
      words.push(head);
    }
  }
  return words;
}

interface QwertyDictItem {
  word: string;
  usphone: string;
  ukphone: string;
  trans: string;
}

function parseQwertyDictJson(content: string): QwertyDictItem[] {
  const out: QwertyDictItem[] = [];
  const seen = new Set<string>();
  const parsed = JSON.parse(content) as Array<{
    name?: string;
    usphone?: string;
    ukphone?: string;
    trans?: string[];
  }>;
  if (!Array.isArray(parsed)) return out;
  for (const item of parsed) {
    const word = normalizeWord(item?.name || '');
    if (!word || word.length < 2 || !/^[a-z][a-z'\s-]{1,42}$/.test(word) || seen.has(word)) {
      continue;
    }
    seen.add(word);
    out.push({
      word,
      usphone: formatPhonetic(item?.usphone || ''),
      ukphone: formatPhonetic(item?.ukphone || ''),
      trans: Array.isArray(item?.trans) ? item.trans.filter(Boolean).join('\n').slice(0, 400) : '',
    });
  }
  return out;
}

const ZHY_CHAPTER_TITLES: Record<number, string> = {
  1: '生态与生物',
  2: '艺术与绘画',
  3: '动物世界',
  4: '地理与海洋',
  5: '天文与宇宙',
  6: '社会与习俗',
  7: '考古与历史',
  8: '地质与矿物',
  9: '经济与财富',
  10: '环境与污染',
  11: '物理化学变化',
  12: '植物学',
  13: '人类学与族群',
  14: '自然景观',
  15: '农业与丰收',
  16: '语言与文学',
  17: '教育与启发',
  18: '空间与物理属性',
  19: '政治与外交',
  20: '音乐与听觉',
  21: '人物与职业',
  22: '气象与气候',
  23: '法律与规则',
  24: '军事与保密',
  25: '医学与健康',
  26: '宗教与信仰',
  27: '数学与逻辑',
  28: '性格与态度',
  29: '品德与正向情感',
  30: '贬义与负面特征',
  31: '多样与丰沛',
  32: '欺骗与冲突',
  33: '情绪与静谧',
  34: '伤害与贬损',
  35: '饮食与日常',
};

interface XdfToeflEntry {
  word: string;
  usphone: string;
  ukphone: string;
  remMethod: string;
  examples: Array<{ en: string; zh: string }>;
  cognates: Array<{ word: string; gloss: string }>;
  trans: string;
}

function parseXdfToefl3Ndjson(content: string): XdfToeflEntry[] {
  const out: XdfToeflEntry[] = [];
  const seen = new Set<string>();
  const lines = content.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj: Record<string, any>;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }
    const word = normalizeWord(obj?.headWord || obj?.content?.word?.wordHead || '');
    if (!word || word.length < 2 || !/^[a-z][a-z'\s-]{1,42}$/.test(word) || seen.has(word)) {
      continue;
    }
    seen.add(word);
    const c = obj?.content?.word?.content || {};
    const usphone = formatPhonetic(c.usphone || '');
    const ukphone = formatPhonetic(c.ukphone || '');
    const remMethod = String(c.remMethod?.val || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 260);

    const examples: Array<{ en: string; zh: string }> = [];
    const rawSentences = Array.isArray(c.sentence?.sentences) ? c.sentence.sentences : [];
    for (const s of rawSentences) {
      const en = String(s?.sContent || '').replace(/\s+/g, ' ').trim().slice(0, 240);
      const zh = String(s?.sCn || '').replace(/\s+/g, ' ').trim().slice(0, 200);
      if (en && !examples.some((e) => e.en === en)) {
        examples.push({ en, zh });
      }
      if (examples.length >= 3) break;
    }

    const cognates: Array<{ word: string; gloss: string }> = [];
    const rawRels = Array.isArray(c.relWord?.rels) ? c.relWord.rels : [];
    for (const rel of rawRels) {
      const pos = String(rel?.pos || '').trim();
      const ws = Array.isArray(rel?.words) ? rel.words : [];
      for (const w of ws) {
        const cw = normalizeWord(w?.hwd || '');
        if (!cw || cw === word || cognates.some((x) => x.word === cw)) continue;
        const rawTran = String(w?.tran || '').replace(/\s+/g, ' ').trim();
        const gloss = (pos ? `${pos}. ${rawTran}` : rawTran).slice(0, 64);
        cognates.push({ word: cw, gloss });
        if (cognates.length >= 4) break;
      }
      if (cognates.length >= 4) break;
    }

    const transParts: string[] = [];
    const rawTrans = Array.isArray(c.trans) ? c.trans : [];
    for (const tr of rawTrans) {
      const pos = String(tr?.pos || '').trim();
      const cn = String(tr?.tranCn || '').trim();
      if (cn) transParts.push(pos ? `${pos}. ${cn}` : cn);
    }

    out.push({
      word,
      usphone,
      ukphone,
      remMethod,
      examples,
      cognates,
      trans: transParts.join('\n').slice(0, 400),
    });
  }
  return out;
}

interface ZhyToeflEntry {
  word: string;
  chapterNum: number;
  chapterName: string;
  usphone: string;
  ukphone: string;
  mnemonic: string;
  summary: string;
  trans: string;
}

function parseZhyToeflJson(content: string): ZhyToeflEntry[] {
  const out: ZhyToeflEntry[] = [];
  const seen = new Set<string>();
  const arr = JSON.parse(content) as Array<{
    name?: string;
    trans?: string[];
    usphone?: string;
    ukphone?: string;
  }>;
  if (!Array.isArray(arr)) return out;
  for (const item of arr) {
    const word = normalizeWord(item?.name || '');
    if (!word || word.length < 2 || !/^[a-z][a-z'\s-]{1,42}$/.test(word) || seen.has(word)) {
      continue;
    }
    seen.add(word);
    const lines = Array.isArray(item?.trans) ? item.trans.map((s) => String(s || '').trim()).filter(Boolean) : [];
    let chapterNum = 0;
    let mnemonic = '';
    let summary = '';
    const meanings: string[] = [];
    for (const ln of lines) {
      if (!chapterNum && /^\d+\.\d+/.test(ln)) {
        chapterNum = Number.parseInt(ln.split('.')[0], 10) || 0;
        continue;
      }
      if (ln.includes('【记】') || ln.includes('【参】') || ln.includes('【根】')) {
        const cleaned = ln.replace(/^【[记参根]】\s*/, '').trim();
        if (!mnemonic && cleaned) {
          mnemonic = cleaned.slice(0, 240);
          // If it starts with a morpheme formula like "para（旁边）+site（坐）→...", extract compact summary
          const arrowIdx = cleaned.indexOf('→');
          const formulaPart = arrowIdx > 0 ? cleaned.slice(0, arrowIdx).trim() : cleaned;
          if (formulaPart.includes('+') && /[a-zA-Z]/.test(formulaPart)) {
            summary = formulaPart.slice(0, 120);
          }
        }
        continue;
      }
      meanings.push(ln);
    }
    const chLabel =
      chapterNum > 0
        ? `词以类记 ${String(chapterNum).padStart(2, '0')} · ${ZHY_CHAPTER_TITLES[chapterNum] || `专题 ${chapterNum}`}`
        : '词以类记 · 综合词汇';
    out.push({
      word,
      chapterNum,
      chapterName: chLabel,
      usphone: formatPhonetic((item?.usphone || '').replace(/ˋ/g, 'ˈ')),
      ukphone: formatPhonetic((item?.ukphone || '').replace(/ˋ/g, 'ˈ')),
      mnemonic,
      summary,
      trans: meanings.join('\n').slice(0, 400),
    });
  }
  return out;
}

function letterChapter(word: string): string {
  const ch = (word[0] || 'a').toUpperCase();
  if (ch >= 'A' && ch <= 'Z') return `Unit ${ch}`;
  return 'Unit #';
}

async function main() {
  const t0 = Date.now();
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

  // 1. Download open-source datasets in parallel
  const [
    ecdictPath,
    toeicPath,
    tslPath,
    bslPath,
    ngslPath,
    qwertyToeicPath,
    bec2Path,
    bec3Path,
    xdfToefl3Path,
    zhyToeflPath,
    primaryPath,
    juniorPath,
    seniorPath,
    cet4Path,
    cet6Path,
    kaoyanPath,
    toeflPath,
    grePath,
  ] = await Promise.all([
    ensureCachedFile(ECDICT_CSV_URL, 'ecdict.csv', '/tmp/ecdict.csv'),
    ensureCachedFile(TOEIC_CSV_URL, 'toeic_600_words.csv', '/tmp/toeic_600_words.csv'),
    ensureCachedFile(TSL_CSV_URL, 'tsl_1_2.csv'),
    ensureCachedFile(BSL_CSV_URL, 'bsl_1_2.csv'),
    ensureCachedFile(NGSL_CSV_URL, 'ngsl_1_2.csv'),
    ensureCachedFile(QWERTY_TOEIC_JSON_URL, 'qwerty_toeic.json'),
    ensureCachedFile(BEC2_JSON_URL, 'bec_2.json'),
    ensureCachedFile(BEC3_JSON_URL, 'bec_3.json'),
    ensureCachedFile(XDF_TOEFL3_NDJSON_URL, 'xdf_toefl_3.ndjson'),
    ensureCachedFile(ZHY_TOEFL_JSON_URL, 'zhy_toefl_categorized.json'),
    ensureCachedFile(`${MAHAVIVO_BASE}${encodeURIComponent('小学英语大纲词汇.txt')}`, 'primary.txt'),
    ensureCachedFile(`${MAHAVIVO_BASE}${encodeURIComponent('中考英语词汇表.txt')}`, 'junior.txt'),
    ensureCachedFile(`${MAHAVIVO_BASE}Highschool_edited.txt`, 'senior.txt'),
    ensureCachedFile(`${MAHAVIVO_BASE}CET4_edited.txt`, 'cet4.txt'),
    ensureCachedFile(`${MAHAVIVO_BASE}CET6_edited.txt`, 'cet6.txt'),
    ensureCachedFile(`${MAHAVIVO_BASE}NPEE_Wordlist.txt`, 'kaoyan.txt'),
    ensureCachedFile(`${MAHAVIVO_BASE}TOEFL.txt`, 'toefl.txt'),
    ensureCachedFile(`${MAHAVIVO_BASE}${encodeURIComponent('红宝书 GRE词汇精选.csv')}`, 'gre.csv'),
  ]);

  const db = new DatabaseSync(DB_PATH);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;
    PRAGMA cache_size = -64000;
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

    CREATE TABLE IF NOT EXISTS word_forms (
      form TEXT PRIMARY KEY COLLATE NOCASE,
      lemma TEXT NOT NULL COLLATE NOCASE
    );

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

    CREATE TABLE IF NOT EXISTS user_prefs (
      pref_key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);

  const now = Date.now();

  // Ensure preset-ielts and all preset wordbooks exist with accurate metadata
  const presetBooksMeta: Array<{
    id: string;
    name: string;
    category: string;
    stageLabel: string;
    description: string;
    sourceRef: string;
    sortOrder: number;
  }> = [
    {
      id: 'my-favorites',
      name: '我的生词本',
      category: 'custom',
      stageLabel: '划词收藏',
      description: '你在划词翻译与双语阅读中随手收藏的生词，自动关联本地 ECDICT 完整词典信息。',
      sourceRef: 'user-collection',
      sortOrder: 0,
    },
    {
      id: 'preset-primary',
      name: '小学核心词汇',
      category: 'k12',
      stageLabel: '小学 K12',
      description: '覆盖小学英语教学大纲核心词表，统一关联 ECDICT 标准音标、词性与中英释义。',
      sourceRef: 'mahavivo/english-wordlists + ECDICT',
      sortOrder: 10,
    },
    {
      id: 'preset-junior',
      name: '初中中考核心词',
      category: 'k12',
      stageLabel: '初中 · 中考',
      description: '融合 ECDICT 中考考纲（zk）与中考词汇大纲，覆盖全部高频动词、名词与搭配。',
      sourceRef: 'ECDICT tag:zk + mahavivo',
      sortOrder: 20,
    },
    {
      id: 'preset-senior',
      name: '高中高考核心词',
      category: 'k12',
      stageLabel: '高中 · 高考',
      description: '融合 ECDICT 高考考纲（gk）与高考核心词表，强化阅读理解与书面表达词汇。',
      sourceRef: 'ECDICT tag:gk + mahavivo',
      sortOrder: 30,
    },
    {
      id: 'preset-cet4',
      name: '大学英语四级 (CET-4)',
      category: 'university',
      stageLabel: '大学四级',
      description: '完整大学英语四级考纲词汇，结合 BNC/COCA 词频与柯林斯星级科学排序。',
      sourceRef: 'ECDICT tag:cet4 + mahavivo',
      sortOrder: 40,
    },
    {
      id: 'preset-cet6',
      name: '大学英语六级 (CET-6)',
      category: 'university',
      stageLabel: '大学六级',
      description: '完整大学英语六级核心与进阶词汇，助力学术文献阅读与高分写作。',
      sourceRef: 'ECDICT tag:cet6 + mahavivo',
      sortOrder: 50,
    },
    {
      id: 'preset-kaoyan',
      name: '考研英语核心词',
      category: 'university',
      stageLabel: '研究生考试',
      description: '完整全国硕士研究生入学英语大纲词汇（ky + NPEE），覆盖一词多义与熟词僻义。',
      sourceRef: 'ECDICT tag:ky + mahavivo',
      sortOrder: 60,
    },
    {
      id: 'preset-toefl',
      name: '托福核心词汇 (TOEFL)',
      category: 'abroad',
      stageLabel: '出国 · 托福',
      description: '完整 TOEFL 学术听读写词汇，涵盖科学、生态、历史与社会学高频学科词。',
      sourceRef: 'ECDICT tag:toefl + mahavivo',
      sortOrder: 70,
    },
    {
      id: 'preset-toefl-xdf',
      name: '新东方托福核心 · 词以类记',
      category: 'abroad',
      stageLabel: '出国 · 新东方',
      description:
        '融合张红岩《托福词以类记》35 大学科场景与新东方托福核心绿宝书，内置 3,200+ 中文词根词缀助记、4,100+ 双语例句与 3,400+ 同根词族。',
      sourceRef: '新东方 TOEFL_3 + 张红岩《托福词以类记》 + ECDICT',
      sortOrder: 72,
    },
    {
      id: 'preset-ielts',
      name: '雅思核心词汇 (IELTS)',
      category: 'abroad',
      stageLabel: '出国 · 雅思',
      description: '完整 ECDICT 雅思核心词汇（ielts），覆盖学术阅读、听力场景与写作替换词。',
      sourceRef: 'ECDICT tag:ielts',
      sortOrder: 75,
    },
    {
      id: 'preset-gre',
      name: 'GRE 红宝书精选',
      category: 'abroad',
      stageLabel: '出国 · GRE',
      description: '融合 GRE 红宝书精选词表与 ECDICT GRE 考纲词汇，适合出国读研填空与阅读冲刺。',
      sourceRef: 'ECDICT tag:gre + 红宝书',
      sortOrder: 80,
    },
    {
      id: 'preset-toeic',
      name: '托业商务全量词 (TOEIC)',
      category: 'career',
      stageLabel: '职场 · 托业',
      description:
        '一站式托业商务全量词库（6,421 词），按 13 大真实职场中文场景统一归类（日常办公与沟通、人事招聘与薪酬、财务会计与税务、市场营销与销售、合同谈判与法务、企业战略与项目、采购物流与供应链、生产制造与品控、信息技术与科技、商务差旅与交通、餐饮招待与会展、健康医疗与生活、职场通用高频词）。',
      sourceRef: 'TOEIC 600 + TSL 1.2 + BSL 1.2 + BEC 2/3 + NGSL 1.2 + ECDICT',
      sortOrder: 90,
    },
  ];

  const upsertBookStmt = db.prepare(`
    INSERT INTO wordbooks (
      id, name, category, stage_label, description, source_ref, is_preset, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      description = excluded.description,
      source_ref = excluded.source_ref,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at
  `);

  for (const b of presetBooksMeta) {
    upsertBookStmt.run(
      b.id,
      b.name,
      b.category,
      b.stageLabel,
      b.description,
      b.sourceRef,
      b.sortOrder,
      now,
      now,
    );
  }

  // 2. Stream-import ALL ~770,000 rows from ECDICT CSV
  console.log('[import] Streaming ECDICT 770k CSV into SQLite...');
  const upsertWordStmt = db.prepare(`
    INSERT INTO words (
      word, sw, phonetic, phonetic_uk, phonetic_us, definition, translation, pos,
      collins, oxford, tag, bnc, frq, exchange, etymology_summary, etymology_mnemonic,
      cognates_json, examples_json, source, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '', '[]', '[]', 'ecdict-full', ?)
    ON CONFLICT(word) DO UPDATE SET
      phonetic = COALESCE(NULLIF(words.phonetic, ''), excluded.phonetic),
      phonetic_uk = COALESCE(NULLIF(words.phonetic_uk, ''), excluded.phonetic_uk),
      phonetic_us = COALESCE(NULLIF(words.phonetic_us, ''), excluded.phonetic_us),
      definition = COALESCE(NULLIF(words.definition, ''), excluded.definition),
      translation = COALESCE(NULLIF(words.translation, ''), excluded.translation),
      pos = COALESCE(NULLIF(words.pos, ''), excluded.pos),
      collins = CASE WHEN words.collins > 0 THEN words.collins ELSE excluded.collins END,
      oxford = CASE WHEN words.oxford = 1 THEN 1 ELSE excluded.oxford END,
      tag = CASE WHEN length(excluded.tag) > length(words.tag) THEN excluded.tag ELSE words.tag END,
      bnc = CASE WHEN excluded.bnc > 0 THEN excluded.bnc ELSE words.bnc END,
      frq = CASE WHEN excluded.frq > 0 THEN excluded.frq ELSE words.frq END,
      exchange = COALESCE(NULLIF(words.exchange, ''), excluded.exchange),
      updated_at = excluded.updated_at
  `);

  const insertFormStmt = db.prepare(`
    INSERT OR IGNORE INTO word_forms (form, lemma) VALUES (?, ?)
  `);

  // Track ECDICT tag buckets directly while streaming (zero extra DB pass!)
  const tagBuckets: Record<string, Set<string>> = {
    zk: new Set(),
    gk: new Set(),
    cet4: new Set(),
    cet6: new Set(),
    ky: new Set(),
    toefl: new Set(),
    ielts: new Set(),
    gre: new Set(),
  };

  let ecdictImported = 0;
  let formLinks = 0;
  let lineNum = 0;

  db.exec('BEGIN');
  try {
    const rl = readline.createInterface({
      input: fs.createReadStream(ecdictPath, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });

    for await (const rawLine of rl) {
      lineNum += 1;
      if (lineNum === 1) continue; // skip header
      if (!rawLine) continue;

      const cols = parseCsvLine(rawLine);
      if (cols.length < 4) continue;

      const rawWord = (cols[0] || '').trim();
      const norm = normalizeWord(rawWord);
      if (!norm) continue;
      const sw = stripWordKey(norm);
      if (!sw) continue;

      const phonetic = formatPhonetic(cols[1] || '');
      const definition = unescapeEcdictText(cols[2] || '');
      const translation = unescapeEcdictText(cols[3] || '');
      const pos = (cols[4] || '').trim().slice(0, 64);
      const collins = Math.max(0, Math.min(5, Number.parseInt(cols[5] || '0', 10) || 0));
      const oxford = cols[6] === '1' ? 1 : 0;
      const tag = (cols[7] || '').trim();
      const bnc = Math.max(0, Number.parseInt(cols[8] || '0', 10) || 0);
      const frq = Math.max(0, Number.parseInt(cols[9] || '0', 10) || 0);
      const exchange = (cols[10] || '').trim();

      upsertWordStmt.run(
        norm,
        sw,
        phonetic,
        phonetic,
        phonetic,
        definition,
        translation,
        pos,
        collins,
        oxford,
        tag,
        bnc,
        frq,
        exchange,
        now,
      );
      ecdictImported += 1;

      // Populate O(1) word_forms index from ECDICT exchange column
      if (exchange) {
        const parts = exchange.split('/');
        for (const p of parts) {
          const idx = p.indexOf(':');
          if (idx <= 0) continue;
          const code = p.slice(0, idx);
          const val = normalizeWord(p.slice(idx + 1));
          if (!val || val === norm) continue;
          if (code === '0') {
            // norm is inflected form, val is lemma
            insertFormStmt.run(norm, val);
            formLinks += 1;
          } else if (code !== '1') {
            // norm is lemma, val is inflected form (d, p, i, 3, s, r, t)
            insertFormStmt.run(val, norm);
            formLinks += 1;
          }
        }
      }

      // Collect exam syllabus tags
      if (tag) {
        for (const t of tag.toLowerCase().split(/\s+/)) {
          if (t in tagBuckets) {
            tagBuckets[t].add(norm);
          }
        }
      }

      if (ecdictImported % 100000 === 0) {
        console.log(`[import] ${ecdictImported.toLocaleString()} ECDICT words processed...`);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  console.log(
    `[import] ECDICT base complete: ${ecdictImported.toLocaleString()} words, ${formLinks.toLocaleString()} word_forms indexed in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
  );

  // 3. Populate preset exam wordbooks cleanly (keeping only words backed by our SQLite `words` table)
  const wordExistsStmt = db.prepare('SELECT word, bnc, frq FROM words WHERE word = ?');
  const formLookupStmt = db.prepare('SELECT lemma FROM word_forms WHERE form = ?');

  const resolveExistingBaseWord = (raw: string): { word: string; bnc: number; frq: number } | null => {
    const norm = normalizeWord(raw);
    if (!norm) return null;
    const direct = wordExistsStmt.get(norm) as { word: string; bnc: number; frq: number } | undefined;
    if (direct) return direct;
    const f = formLookupStmt.get(norm) as { lemma: string } | undefined;
    if (f?.lemma) {
      const viaLemma = wordExistsStmt.get(f.lemma) as { word: string; bnc: number; frq: number } | undefined;
      if (viaLemma) return viaLemma;
    }
    return null;
  };

  const primaryWords = extractEnglishHeadwordsFromText(fs.readFileSync(primaryPath, 'utf8'));
  const juniorExtra = extractEnglishHeadwordsFromText(fs.readFileSync(juniorPath, 'utf8'));
  const seniorExtra = extractEnglishHeadwordsFromText(fs.readFileSync(seniorPath, 'utf8'));
  const cet4Extra = extractEnglishHeadwordsFromText(fs.readFileSync(cet4Path, 'utf8'));
  const cet6Extra = extractEnglishHeadwordsFromText(fs.readFileSync(cet6Path, 'utf8'));
  const kaoyanExtra = extractEnglishHeadwordsFromText(fs.readFileSync(kaoyanPath, 'utf8'));
  const toeflExtra = extractEnglishHeadwordsFromText(fs.readFileSync(toeflPath, 'utf8'));
  const greExtra = extractWordsFromCsv(fs.readFileSync(grePath, 'utf8'));
  const toeicRows = parseToeic600Csv(fs.readFileSync(toeicPath, 'utf8'));
  const tslWords = parseLemmatizedServiceCsv(fs.readFileSync(tslPath, 'utf8'));
  const bslWords = parseLemmatizedServiceCsv(fs.readFileSync(bslPath, 'utf8'));
  const ngslWords = parseLemmatizedServiceCsv(fs.readFileSync(ngslPath, 'utf8'));
  const qwertyToeicItems = parseQwertyDictJson(fs.readFileSync(qwertyToeicPath, 'utf8'));
  const bec2Items = parseQwertyDictJson(fs.readFileSync(bec2Path, 'utf8'));
  const bec3Items = parseQwertyDictJson(fs.readFileSync(bec3Path, 'utf8'));
  const xdfToefl3Items = parseXdfToefl3Ndjson(fs.readFileSync(xdfToefl3Path, 'utf8'));
  const zhyToeflItems = parseZhyToeflJson(fs.readFileSync(zhyToeflPath, 'utf8'));

  // Build quick dual-phonetic lookup from QWERTY TOEIC & BEC datasets
  const dualPhoneticMap = new Map<string, QwertyDictItem>();
  for (const item of [...qwertyToeicItems, ...bec2Items, ...bec3Items]) {
    if (!dualPhoneticMap.has(item.word)) {
      dualPhoneticMap.set(item.word, item);
    }
  }

  // Enrich words with authentic example sentences, dual phonetics, Chinese etymology mnemonics, cognates, and exam tags
  const getWordMetaStmt = db.prepare(
    'SELECT examples_json, cognates_json, etymology_summary, etymology_mnemonic, definition, phonetic, phonetic_uk, phonetic_us, tag FROM words WHERE word = ?',
  );
  const patchWordExampleStmt = db.prepare(
    `UPDATE words SET
       examples_json = ?,
       definition = COALESCE(NULLIF(definition, ''), ?),
       phonetic = COALESCE(NULLIF(phonetic, ''), ?),
       phonetic_us = COALESCE(NULLIF(phonetic_us, ''), ?),
       phonetic_uk = COALESCE(NULLIF(phonetic_uk, ''), ?)
     WHERE word = ?`,
  );
  const patchWordTagAndPhoneticStmt = db.prepare(
    `UPDATE words SET
       tag = ?,
       phonetic_us = ?,
       phonetic_uk = ?,
       translation = COALESCE(NULLIF(translation, ''), ?)
     WHERE word = ?`,
  );
  const patchWordRichEnrichStmt = db.prepare(
    `UPDATE words SET
       etymology_summary = ?,
       etymology_mnemonic = ?,
       cognates_json = ?,
       examples_json = ?,
       phonetic_us = ?,
       phonetic_uk = ?,
       tag = ?,
       translation = COALESCE(NULLIF(translation, ''), ?)
     WHERE word = ?`,
  );

  const insertBookWordStmt = db.prepare(`
    INSERT OR IGNORE INTO wordbook_words (
      book_id, word, order_index, chapter, status, lookup_count, review_count, next_review_at,
      user_note, tags_json, source_title, source_url, source_domain, custom_context_en, custom_context_zh,
      added_at, updated_at
    ) VALUES (?, ?, ?, ?, 'new', 1, 0, ?, '', '[]', ?, '', ?, ?, '', ?, ?)
  `);

  const populateBook = (
    bookId: string,
    sourceTitle: string,
    sourceDomain: string,
    rawWords: Iterable<string>,
  ) => {
    const resolvedMap = new Map<string, { word: string; rank: number }>();
    for (const rw of rawWords) {
      const hit = resolveExistingBaseWord(rw);
      if (!hit) continue;
      if (!resolvedMap.has(hit.word)) {
        const rank = hit.bnc > 0 ? hit.bnc : hit.frq > 0 ? hit.frq : 999999;
        resolvedMap.set(hit.word, { word: hit.word, rank });
      }
    }
    const sorted = Array.from(resolvedMap.values()).sort(
      (a, b) => a.rank - b.rank || a.word.localeCompare(b.word),
    );
    let idx = 100; // leave 1..99 for curated top seed words
    for (const item of sorted) {
      idx += 1;
      insertBookWordStmt.run(
        bookId,
        item.word,
        idx,
        letterChapter(item.word),
        now,
        sourceTitle,
        sourceDomain,
        '',
        now,
        now,
      );
    }
    return sorted.length;
  };

  db.exec('BEGIN');
  try {
    const counts: Record<string, number> = {};
    counts['preset-primary'] = populateBook(
      'preset-primary',
      '小学英语大纲词表',
      'ecdict-k12',
      primaryWords,
    );
    counts['preset-junior'] = populateBook(
      'preset-junior',
      'ECDICT 中考词表 (zk)',
      'ecdict-zk',
      [...tagBuckets.zk, ...juniorExtra],
    );
    counts['preset-senior'] = populateBook(
      'preset-senior',
      'ECDICT 高考词表 (gk)',
      'ecdict-gk',
      [...tagBuckets.gk, ...seniorExtra],
    );
    counts['preset-cet4'] = populateBook(
      'preset-cet4',
      'ECDICT 四级词表 (cet4)',
      'ecdict-cet4',
      [...tagBuckets.cet4, ...cet4Extra],
    );
    counts['preset-cet6'] = populateBook(
      'preset-cet6',
      'ECDICT 六级词表 (cet6)',
      'ecdict-cet6',
      [...tagBuckets.cet6, ...cet6Extra],
    );
    counts['preset-kaoyan'] = populateBook(
      'preset-kaoyan',
      'ECDICT 考研词表 (ky)',
      'ecdict-ky',
      [...tagBuckets.ky, ...kaoyanExtra],
    );
    counts['preset-toefl'] = populateBook(
      'preset-toefl',
      'ECDICT 托福词表 (toefl)',
      'ecdict-toefl',
      [...tagBuckets.toefl, ...toeflExtra],
    );
    counts['preset-ielts'] = populateBook(
      'preset-ielts',
      'ECDICT 雅思词表 (ielts)',
      'ecdict-ielts',
      tagBuckets.ielts,
    );
    counts['preset-gre'] = populateBook(
      'preset-gre',
      'ECDICT GRE + 红宝书词表',
      'ecdict-gre',
      [...tagBuckets.gre, ...greExtra],
    );

    // Populate TOEIC Plan B (Full All-in-One ~6,000+ words, layered by priority & exam utility)
    // Layer 1: TOEIC 600 Core Business Words (authentic workplace topics + business example sentences)
    // Layer 2: TSL 1.2 (TOEIC Service List) + QWERTY TOEIC High-Frequency
    // Layer 3: BSL 1.2 (Business Service List)
    // Layer 4: BEC 2/3 Business English Advanced
    // Layer 5: NGSL 1.2 (New General Service List — completes 99% TOEIC text coverage)
    const toeicSeen = new Set<string>();
    const existingSeedToeic = db
      .prepare("SELECT word FROM wordbook_words WHERE book_id = 'preset-toeic' AND order_index <= 99")
      .all() as Array<{ word: string }>;
    for (const r of existingSeedToeic) {
      toeicSeen.add(normalizeWord(r.word));
    }

    const appendToeicTagAndPhonetics = (targetWord: string, addTag: boolean) => {
      const cur = getWordMetaStmt.get(targetWord) as
        | {
            tag?: string;
            phonetic?: string;
            phonetic_uk?: string;
            phonetic_us?: string;
          }
        | undefined;
      if (!cur) return;
      const curTags = String(cur.tag || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const hasToeicTag = curTags.some((t) => t.toLowerCase() === 'toeic');
      const nextTag = addTag && !hasToeicTag ? [...curTags, 'toeic'].join(' ') : String(cur.tag || '').trim();

      const extra = dualPhoneticMap.get(targetWord);
      let nextUs = String(cur.phonetic_us || '');
      let nextUk = String(cur.phonetic_uk || '');
      if (extra) {
        if (extra.usphone && (!nextUs || nextUs === nextUk)) nextUs = extra.usphone;
        if (extra.ukphone && (!nextUk || nextUk === nextUs)) nextUk = extra.ukphone;
      }

      if (
        nextTag !== String(cur.tag || '').trim() ||
        nextUs !== String(cur.phonetic_us || '') ||
        nextUk !== String(cur.phonetic_uk || '')
      ) {
        patchWordTagAndPhoneticStmt.run(nextTag, nextUs, nextUk, extra?.trans || '', targetWord);
      }
    };

    let toeicCount = toeicSeen.size;
    let toeicOrder = 100;

    // Layer 1: TOEIC 600 Core with topic chapters & example sentences
    for (const row of toeicRows) {
      const hit = resolveExistingBaseWord(row.word);
      const targetWord = hit?.word || row.word;
      if (!hit) {
        upsertWordStmt.run(
          targetWord,
          stripWordKey(targetWord),
          row.phonetic,
          row.phonetic,
          row.phonetic,
          row.definitionEn,
          '',
          row.pos,
          0,
          0,
          'toeic',
          0,
          0,
          '',
          now,
        );
      }
      if (row.exampleEn) {
        const cur = getWordMetaStmt.get(targetWord) as { examples_json?: string } | undefined;
        let exArr: Array<{ en: string; zh: string }> = [];
        try {
          const parsed = JSON.parse(cur?.examples_json || '[]');
          if (Array.isArray(parsed)) exArr = parsed;
        } catch {
          exArr = [];
        }
        if (!exArr.some((e) => e.en === row.exampleEn)) {
          exArr.push({ en: row.exampleEn, zh: '' });
          patchWordExampleStmt.run(
            JSON.stringify(exArr.slice(0, 6)),
            row.definitionEn,
            row.phonetic,
            row.phonetic,
            row.phonetic,
            targetWord,
          );
        }
      }
      appendToeicTagAndPhonetics(targetWord, true);
      if (toeicSeen.has(targetWord)) continue;
      toeicSeen.add(targetWord);
      toeicOrder += 1;
      insertBookWordStmt.run(
        'preset-toeic',
        targetWord,
        toeicOrder,
        row.topic || 'TOEIC Core',
        now,
        'TOEIC 600 Core Business Words',
        'toeic-600-dataset',
        row.exampleEn,
        now,
        now,
      );
      toeicCount += 1;
    }

    const populateToeicLayer = (opts: {
      rawWords: Iterable<string>;
      chapterPrefix: string;
      sourceTitle: string;
      sourceDomain: string;
      startOrder: number;
      unitSize: number;
      tagAsToeic: boolean;
      preserveInputOrder?: boolean;
    }) => {
      const candidates: Array<{ word: string; rank: number; seq: number }> = [];
      let seq = 0;
      for (const rw of opts.rawWords) {
        const hit = resolveExistingBaseWord(rw);
        if (!hit) continue;
        if (toeicSeen.has(hit.word)) {
          if (opts.tagAsToeic) appendToeicTagAndPhonetics(hit.word, true);
          continue;
        }
        toeicSeen.add(hit.word);
        seq += 1;
        const rank = hit.bnc > 0 ? hit.bnc : hit.frq > 0 ? hit.frq : 999999;
        candidates.push({ word: hit.word, rank, seq });
      }
      if (!opts.preserveInputOrder) {
        candidates.sort((a, b) => a.rank - b.rank || a.word.localeCompare(b.word));
      }
      let order = opts.startOrder;
      for (let i = 0; i < candidates.length; i++) {
        const item = candidates[i];
        const unitNum = Math.floor(i / opts.unitSize) + 1;
        const chapter = `${opts.chapterPrefix} · Unit ${unitNum}`;
        order += 1;
        appendToeicTagAndPhonetics(item.word, opts.tagAsToeic);
        insertBookWordStmt.run(
          'preset-toeic',
          item.word,
          order,
          chapter,
          now,
          opts.sourceTitle,
          opts.sourceDomain,
          '',
          now,
          now,
        );
      }
      return candidates.length;
    };

    const tslAdded = populateToeicLayer({
      rawWords: tslWords,
      chapterPrefix: 'TSL 托业高频',
      sourceTitle: 'TOEIC Service List 1.2 (TSL)',
      sourceDomain: 'tsl-1.2',
      startOrder: 1000,
      unitSize: 200,
      tagAsToeic: true,
    });
    const qwToeicAdded = populateToeicLayer({
      rawWords: qwertyToeicItems.map((x) => x.word),
      chapterPrefix: 'TOEIC 专项高频',
      sourceTitle: 'TOEIC Exam High-Frequency Wordlist',
      sourceDomain: 'qwerty-toeic',
      startOrder: 2500,
      unitSize: 200,
      tagAsToeic: true,
    });
    const bslAdded = populateToeicLayer({
      rawWords: bslWords,
      chapterPrefix: 'BSL 商务语料',
      sourceTitle: 'Business Service List 1.2 (BSL)',
      sourceDomain: 'bsl-1.2',
      startOrder: 4000,
      unitSize: 250,
      tagAsToeic: true,
    });
    const becAdded = populateToeicLayer({
      rawWords: [...bec2Items.map((x) => x.word), ...bec3Items.map((x) => x.word)],
      chapterPrefix: 'BEC 职场进阶',
      sourceTitle: 'BEC Intermediate & Higher Business English',
      sourceDomain: 'bec-2-3',
      startOrder: 6000,
      unitSize: 250,
      tagAsToeic: true,
    });
    const ngslAdded = populateToeicLayer({
      rawWords: ngslWords,
      chapterPrefix: 'NGSL 通用核心',
      sourceTitle: 'New General Service List 1.2 (NGSL)',
      sourceDomain: 'ngsl-1.2',
      startOrder: 9000,
      unitSize: 300,
      tagAsToeic: false,
    });

    toeicCount += tslAdded + qwToeicAdded + bslAdded + becAdded + ngslAdded;
    counts['preset-toeic'] = toeicCount;
    console.log('[import] TOEIC Plan B layer breakdown:', {
      core600AndSeed: toeicCount - (tslAdded + qwToeicAdded + bslAdded + becAdded + ngslAdded),
      tslAdded,
      qwToeicAdded,
      bslAdded,
      becAdded,
      ngslAdded,
      total: toeicCount,
    });

    // Unify all preset-toeic chapters into 13 clean Chinese workplace scenarios
    const toeicAllRows = db
      .prepare(
        `SELECT wbw.word, wbw.chapter, e.translation, e.definition
         FROM wordbook_words wbw
         LEFT JOIN words e ON e.word = wbw.word
         WHERE wbw.book_id = 'preset-toeic'
         ORDER BY wbw.order_index ASC, wbw.word ASC`,
      )
      .all() as Array<{
      word: string;
      chapter: string | null;
      translation: string | null;
      definition: string | null;
    }>;
    const toeicBuckets = new Map<ToeicScenario, string[]>();
    for (const s of TOEIC_SCENARIOS) toeicBuckets.set(s, []);
    for (const r of toeicAllRows) {
      const scenario = classifyToeicScenario({
        word: r.word,
        legacyChapter: r.chapter,
        translation: r.translation,
        definition: r.definition,
      });
      toeicBuckets.get(scenario)!.push(r.word);
    }
    const updateToeicScenarioStmt = db.prepare(
      `UPDATE wordbook_words SET chapter = ?, order_index = ? WHERE book_id = 'preset-toeic' AND word = ?`,
    );
    for (const s of TOEIC_SCENARIOS) {
      const list = toeicBuckets.get(s)!;
      const baseOrder = TOEIC_SCENARIO_ORDER[s] * 10000;
      list.forEach((w, idx) => {
        updateToeicScenarioStmt.run(s, baseOrder + idx + 1, w);
      });
    }

    // Global SQLite Dictionary Backfill from XDF TOEFL_3 + 张红岩《托福词以类记》
    // + Standalone Preset Wordbook: `preset-toefl-xdf` (新东方托福核心 · 词以类记)
    let enrichedMnemonics = 0;
    let enrichedSummaries = 0;
    let enrichedExamples = 0;
    let enrichedCognates = 0;

    const enrichBaseDictionaryWord = (opts: {
      rawWord: string;
      usphone?: string;
      ukphone?: string;
      summary?: string;
      mnemonic?: string;
      cognates?: Array<{ word: string; gloss: string }>;
      examples?: Array<{ en: string; zh: string }>;
      trans?: string;
      addToeflTag?: boolean;
    }): string | null => {
      const hit = resolveExistingBaseWord(opts.rawWord);
      const targetWord = hit?.word || normalizeWord(opts.rawWord);
      if (!targetWord) return null;
      if (!hit) {
        if (!opts.trans && !opts.examples?.length) return null;
        const ph = opts.usphone || opts.ukphone || '';
        upsertWordStmt.run(
          targetWord,
          stripWordKey(targetWord),
          ph,
          opts.ukphone || ph,
          opts.usphone || ph,
          '',
          opts.trans || '',
          '',
          0,
          0,
          opts.addToeflTag ? 'toefl' : '',
          0,
          0,
          '',
          now,
        );
      }
      const cur = getWordMetaStmt.get(targetWord) as
        | {
            examples_json?: string;
            cognates_json?: string;
            etymology_summary?: string;
            etymology_mnemonic?: string;
            phonetic_uk?: string;
            phonetic_us?: string;
            tag?: string;
          }
        | undefined;
      if (!cur) return targetWord;

      let nextSummary = String(cur.etymology_summary || '').trim();
      if (!nextSummary && opts.summary) {
        nextSummary = opts.summary;
        enrichedSummaries += 1;
      }

      let nextMnemonic = String(cur.etymology_mnemonic || '').trim();
      if (!nextMnemonic && opts.mnemonic) {
        nextMnemonic = opts.mnemonic;
        enrichedMnemonics += 1;
      }

      let curCognates: Array<{ word: string; gloss: string }> = [];
      try {
        const p = JSON.parse(cur.cognates_json || '[]');
        if (Array.isArray(p)) curCognates = p;
      } catch {
        curCognates = [];
      }
      let cognatesChanged = false;
      if (opts.cognates?.length && curCognates.length < 4) {
        for (const cg of opts.cognates) {
          if (cg.word === targetWord) continue;
          if (!curCognates.some((x) => x.word.toLowerCase() === cg.word.toLowerCase())) {
            curCognates.push(cg);
            cognatesChanged = true;
            if (curCognates.length >= 4) break;
          }
        }
        if (cognatesChanged) enrichedCognates += 1;
      }

      let curExamples: Array<{ en: string; zh: string }> = [];
      try {
        const p = JSON.parse(cur.examples_json || '[]');
        if (Array.isArray(p)) curExamples = p;
      } catch {
        curExamples = [];
      }
      let examplesChanged = false;
      if (opts.examples?.length) {
        for (const ex of opts.examples) {
          if (!ex.en) continue;
          const existingIdx = curExamples.findIndex((e) => e.en === ex.en);
          if (existingIdx >= 0) {
            if (!curExamples[existingIdx].zh && ex.zh) {
              curExamples[existingIdx].zh = ex.zh;
              examplesChanged = true;
            }
          } else {
            // Put bilingual (en + zh) examples ahead of English-only examples
            if (ex.zh && curExamples.length > 0 && !curExamples[0].zh) {
              curExamples.unshift(ex);
            } else {
              curExamples.push(ex);
            }
            examplesChanged = true;
          }
        }
        curExamples = curExamples.slice(0, 4);
        if (examplesChanged) enrichedExamples += 1;
      }

      let nextUs = String(cur.phonetic_us || '');
      let nextUk = String(cur.phonetic_uk || '');
      if (opts.usphone && (!nextUs || nextUs === nextUk)) nextUs = opts.usphone;
      if (opts.ukphone && (!nextUk || nextUk === nextUs)) nextUk = opts.ukphone;

      const curTags = String(cur.tag || '')
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      const hasToefl = curTags.some((t) => t.toLowerCase() === 'toefl');
      const nextTag = opts.addToeflTag && !hasToefl ? [...curTags, 'toefl'].join(' ') : String(cur.tag || '').trim();

      if (
        nextSummary !== String(cur.etymology_summary || '').trim() ||
        nextMnemonic !== String(cur.etymology_mnemonic || '').trim() ||
        cognatesChanged ||
        examplesChanged ||
        nextUs !== String(cur.phonetic_us || '') ||
        nextUk !== String(cur.phonetic_uk || '') ||
        nextTag !== String(cur.tag || '').trim()
      ) {
        patchWordRichEnrichStmt.run(
          nextSummary,
          nextMnemonic,
          JSON.stringify(curCognates),
          JSON.stringify(curExamples),
          nextUs,
          nextUk,
          nextTag,
          opts.trans || '',
          targetWord,
        );
      }
      return targetWord;
    };

    // Pass A: Backfill ALL 4,264 XDF TOEFL_3 words into global SQLite dictionary first (richest remMethod + bilingual examples + relWord cognates)
    const xdfResolvedWords: Array<{ word: string; rank: number; exampleEn: string; exampleZh: string }> = [];
    const xdfResolvedSet = new Set<string>();
    for (let i = 0; i < xdfToefl3Items.length; i++) {
      const item = xdfToefl3Items[i];
      const targetWord = enrichBaseDictionaryWord({
        rawWord: item.word,
        usphone: item.usphone,
        ukphone: item.ukphone,
        mnemonic: item.remMethod,
        cognates: item.cognates,
        examples: item.examples,
        trans: item.trans,
        addToeflTag: true,
      });
      if (targetWord && !xdfResolvedSet.has(targetWord)) {
        xdfResolvedSet.add(targetWord);
        xdfResolvedWords.push({
          word: targetWord,
          rank: i + 1,
          exampleEn: item.examples[0]?.en || '',
          exampleZh: item.examples[0]?.zh || '',
        });
      }
    }

    // Pass B: Backfill ALL 4,123 Zhang Hongyan 词以类记 entries & populate Part 1 of `preset-toefl-xdf`
    const xdfBookSeen = new Set<string>();
    let xdfBookOrder = 0;
    let zhyAdded = 0;
    for (const item of zhyToeflItems) {
      const targetWord = enrichBaseDictionaryWord({
        rawWord: item.word,
        usphone: item.usphone,
        ukphone: item.ukphone,
        summary: item.summary,
        mnemonic: item.mnemonic,
        trans: item.trans,
        addToeflTag: true,
      });
      if (!targetWord || xdfBookSeen.has(targetWord)) continue;
      xdfBookSeen.add(targetWord);
      xdfBookOrder += 1;
      insertBookWordStmt.run(
        'preset-toefl-xdf',
        targetWord,
        xdfBookOrder,
        item.chapterName,
        now,
        '张红岩《托福词以类记》',
        'xdf-toefl-zhy',
        '',
        now,
        now,
      );
      zhyAdded += 1;
    }

    // Pass C: Append remaining unique XDF Green Book (TOEFL_3) words as Part 2 of `preset-toefl-xdf`
    const xdfRemaining = xdfResolvedWords.filter((w) => !xdfBookSeen.has(w.word));
    let xdfCoreAdded = 0;
    let xdfCoreOrder = 5000;
    for (let i = 0; i < xdfRemaining.length; i++) {
      const item = xdfRemaining[i];
      xdfBookSeen.add(item.word);
      xdfCoreOrder += 1;
      const unitNum = Math.floor(i / 200) + 1;
      insertBookWordStmt.run(
        'preset-toefl-xdf',
        item.word,
        xdfCoreOrder,
        `绿宝书核心 · Unit ${unitNum}`,
        now,
        '新东方托福核心词汇 (TOEFL_3)',
        'xdf-toefl-3',
        item.exampleEn,
        now,
        now,
      );
      xdfCoreAdded += 1;
    }
    counts['preset-toefl-xdf'] = zhyAdded + xdfCoreAdded;
    console.log('[import] XDF TOEFL enrichment & wordbook:', {
      zhyCategorizedAdded: zhyAdded,
      xdfGreenBookExtraAdded: xdfCoreAdded,
      totalXdfBookWords: zhyAdded + xdfCoreAdded,
      globalEnrichedMnemonics: enrichedMnemonics,
      globalEnrichedSummaries: enrichedSummaries,
      globalEnrichedExamples: enrichedExamples,
      globalEnrichedCognates: enrichedCognates,
    });

    db.exec('COMMIT');
    console.log('[import] Wordbook mapping counts:', counts);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  // 4. Create all high-performance indexes & run ANALYZE + WAL checkpoint
  console.log('[import] Building indexes & optimizing SQLite...');
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_words_sw ON words(sw);
    CREATE INDEX IF NOT EXISTS idx_words_bnc ON words(bnc);
    CREATE INDEX IF NOT EXISTS idx_words_frq ON words(frq);
    CREATE INDEX IF NOT EXISTS idx_words_tag ON words(tag);
    CREATE INDEX IF NOT EXISTS idx_word_forms_lemma ON word_forms(lemma);
    CREATE INDEX IF NOT EXISTS idx_wbw_book ON wordbook_words(book_id, order_index);
    CREATE INDEX IF NOT EXISTS idx_wbw_word ON wordbook_words(word);
    CREATE INDEX IF NOT EXISTS idx_wbw_status ON wordbook_words(book_id, status, next_review_at);
    CREATE INDEX IF NOT EXISTS idx_wbw_chapter ON wordbook_words(book_id, chapter);
    PRAGMA synchronous = NORMAL;
    ANALYZE;
    PRAGMA wal_checkpoint(TRUNCATE);
  `);

  const totals = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM words) AS words_cnt,
         (SELECT COUNT(*) FROM word_forms) AS forms_cnt,
         (SELECT COUNT(*) FROM wordbooks) AS books_cnt,
         (SELECT COUNT(*) FROM wordbook_words) AS map_cnt`,
    )
    .get() as Record<string, number>;

  const bookRows = db
    .prepare(
      `SELECT wb.id, wb.name, COUNT(wbw.word) AS cnt
       FROM wordbooks wb
       LEFT JOIN wordbook_words wbw ON wbw.book_id = wb.id
       GROUP BY wb.id
       ORDER BY wb.sort_order ASC`,
    )
    .all() as Array<{ id: string; name: string; cnt: number }>;

  db.close();
  const stat = fs.statSync(DB_PATH);
  console.log(`\n=== FULL ECDICT SQLITE IMPORT COMPLETE (${((Date.now() - t0) / 1000).toFixed(1)}s) ===`);
  console.log(`DB File: ${DB_PATH} (${(stat.size / 1024 / 1024).toFixed(2)} MB)`);
  console.log(`Totals:`, totals);
  console.log('Wordbooks:');
  for (const r of bookRows) {
    console.log(`  - ${r.id.padEnd(16)} ${r.name.padEnd(22)} : ${r.cnt.toLocaleString()} words`);
  }
}

main().catch((err) => {
  console.error('[import] FATAL:', err);
  process.exit(1);
});
