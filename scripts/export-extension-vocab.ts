/**
 * Export the Chrome extension's offline dictionary & preset wordbook JSON files
 * from the full local SQLite database (`data/lumina-ecdict.sqlite`) into
 * `chrome-extension/data/` so they can be version-controlled and synced to GitHub.
 *
 * Usage: npx tsx scripts/export-extension-vocab.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { getEcdictDb } from '../src/lib/ecdictDb.ts';

function main() {
  const outDir = path.resolve(process.cwd(), 'chrome-extension', 'data');
  fs.mkdirSync(outDir, { recursive: true });

  const db = getEcdictDb();
  const exported = db.exportChromeExtensionOfflineBundle();

  if (exported.stats.dictWordCount === 0 || exported.stats.bookCount === 0) {
    console.error(
      '[export-extension-vocab] Local SQLite database has no dictionary entries. Run `npx tsx scripts/import-ecdict-full.ts` first.',
    );
    process.exit(1);
  }

  const wordbooksPath = path.join(outDir, 'wordbooks.json');
  const coreDictPath = path.join(outDir, 'ecdict-core.json');

  fs.writeFileSync(wordbooksPath, exported.wordbooksJson, 'utf-8');
  fs.writeFileSync(coreDictPath, exported.ecdictCoreJson, 'utf-8');

  const wbSizeMb = (fs.statSync(wordbooksPath).size / 1024 / 1024).toFixed(2);
  const dictSizeMb = (fs.statSync(coreDictPath).size / 1024 / 1024).toFixed(2);

  console.log('[export-extension-vocab] Exported extension offline vocab files:');
  console.log(`  - chrome-extension/data/wordbooks.json (${wbSizeMb} MB, ${exported.stats.bookCount} books, ${exported.stats.mappingCount} mappings)`);
  console.log(`  - chrome-extension/data/ecdict-core.json (${dictSizeMb} MB, ${exported.stats.dictWordCount} words, ${exported.stats.lemmaCount} lemmas)`);
}

main();
