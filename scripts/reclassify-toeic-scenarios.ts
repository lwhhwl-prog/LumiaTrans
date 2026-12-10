/**
 * Reclassify all words in `preset-toeic` (托业商务全量词) into unified,
 * pure-Chinese workplace/business scenarios while preserving all user progress
 * (status, SRS review history, lookup counts, notes) and core-first ordering.
 *
 * Usage:
 *   npx tsx scripts/reclassify-toeic-scenarios.ts --dry-run
 *   npx tsx scripts/reclassify-toeic-scenarios.ts
 */
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  classifyToeicScenario,
  TOEIC_SCENARIOS,
  TOEIC_SCENARIO_ORDER,
  type ToeicScenario,
} from './toeic-scenarios.ts';

function main() {
  const dryRun = process.argv.includes('--dry-run');
  const dbPath = path.resolve(process.cwd(), 'data', 'lumina-ecdict.sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 8000;');

  const rows = db
    .prepare(
      `SELECT wbw.word, wbw.order_index, wbw.chapter, e.translation, e.definition
       FROM wordbook_words wbw
       LEFT JOIN words e ON e.word = wbw.word
       WHERE wbw.book_id = 'preset-toeic'
       ORDER BY wbw.order_index ASC, wbw.word ASC`,
    )
    .all() as Array<{
    word: string;
    order_index: number;
    chapter: string | null;
    translation: string | null;
    definition: string | null;
  }>;

  const buckets = new Map<ToeicScenario, Array<{ word: string; zh: string; oldChapter: string }>>();
  for (const s of TOEIC_SCENARIOS) buckets.set(s, []);

  for (const row of rows) {
    const scenario = classifyToeicScenario({
      word: row.word,
      legacyChapter: row.chapter,
      translation: row.translation,
      definition: row.definition,
    });
    buckets.get(scenario)!.push({
      word: row.word,
      zh: String(row.translation || '').replace(/\s+/g, ' ').slice(0, 36),
      oldChapter: String(row.chapter || ''),
    });
  }

  console.log(`[reclassify-toeic] Total TOEIC words: ${rows.length} across ${TOEIC_SCENARIOS.length} Chinese scenarios:`);
  for (const s of TOEIC_SCENARIOS) {
    const list = buckets.get(s)!;
    const samples = list
      .slice(0, 6)
      .map((x) => x.word)
      .join(', ');
    console.log(`  ${String(TOEIC_SCENARIO_ORDER[s]).padStart(2, '0')}. ${s.padEnd(10, '　')} | ${String(list.length).padStart(4)} 词 | 例: ${samples}`);
  }

  if (dryRun) {
    console.log('[reclassify-toeic] Dry run complete — no changes written.');
    db.close();
    return;
  }

  const updateWordStmt = db.prepare(
    `UPDATE wordbook_words
     SET chapter = ?, order_index = ?
     WHERE book_id = 'preset-toeic' AND word = ?`,
  );
  const updateBookStmt = db.prepare(
    `UPDATE wordbooks
     SET description = ?, updated_at = ?
     WHERE id = 'preset-toeic'`,
  );

  db.exec('BEGIN');
  try {
    for (const s of TOEIC_SCENARIOS) {
      const list = buckets.get(s)!;
      const baseOrder = TOEIC_SCENARIO_ORDER[s] * 10000;
      list.forEach((item, idx) => {
        updateWordStmt.run(s, baseOrder + idx + 1, item.word);
      });
    }
    updateBookStmt.run(
      '一站式托业商务全量词库（6,421 词），按 13 大真实职场中文场景统一归类（日常办公与沟通、人事招聘与薪酬、财务会计与税务、市场营销与销售、合同谈判与法务、企业战略与项目、采购物流与供应链、生产制造与品控、信息技术与科技、商务差旅与交通、餐饮招待与会展、健康医疗与生活、职场通用高频词）。',
      Date.now(),
    );
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  db.close();
  console.log('[reclassify-toeic] Successfully updated preset-toeic scenarios in data/lumina-ecdict.sqlite!');
}

main();
