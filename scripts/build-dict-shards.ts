import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

interface RawEcdictBundle {
  schemaVersion: string;
  source: string;
  wordCount: number;
  lemmaCount: number;
  dict: Record<string, unknown[]>;
  lemmas: Record<string, string>;
}

interface RawWordbooksBundle {
  schemaVersion: string;
  bookCount: number;
  mappingCount: number;
  books: Array<{
    id: string;
    name: string;
    category: string;
    description: string;
    words: Array<[string, string]>;
  }>;
}

const rootDir = path.resolve(import.meta.dirname, '..');
const dataDir = path.join(rootDir, 'public', 'data');
const shardsDir = path.join(dataDir, 'shards');
const ecdictPath = path.join(dataDir, 'ecdict-core.json');
const wordbooksPath = path.join(dataDir, 'wordbooks.json');

export function resolveShardKey(word: string): string {
  const first = word.trim().toLowerCase().charAt(0);
  return first >= 'a' && first <= 'z' ? first : '_';
}

function sha256File(filePath: string): string {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex').slice(0, 16);
}

function main() {
  if (!fs.existsSync(ecdictPath)) {
    throw new Error(`Missing source dictionary: ${ecdictPath}`);
  }
  if (!fs.existsSync(wordbooksPath)) {
    throw new Error(`Missing source wordbooks: ${wordbooksPath}`);
  }

  fs.mkdirSync(shardsDir, { recursive: true });

  const ecdictRaw = JSON.parse(fs.readFileSync(ecdictPath, 'utf8')) as RawEcdictBundle;
  const wordbooksRaw = JSON.parse(fs.readFileSync(wordbooksPath, 'utf8')) as RawWordbooksBundle;

  const shardDicts: Record<string, Record<string, unknown[]>> = {};
  const shardLemmas: Record<string, Record<string, string>> = {};

  for (const ch of 'abcdefghijklmnopqrstuvwxyz_'.split('')) {
    shardDicts[ch] = {};
    shardLemmas[ch] = {};
  }

  for (const [word, tuple] of Object.entries(ecdictRaw.dict)) {
    const key = resolveShardKey(word);
    shardDicts[key][word] = tuple;
  }

  for (const [inflected, canonical] of Object.entries(ecdictRaw.lemmas)) {
    const key = resolveShardKey(inflected);
    shardLemmas[key][inflected] = canonical;
  }

  const shardStats: Record<string, { words: number; lemmas: number; bytes: number }> = {};

  for (const key of Object.keys(shardDicts)) {
    const payload = {
      shard: key,
      dict: shardDicts[key],
      lemmas: shardLemmas[key],
    };
    const json = JSON.stringify(payload);
    const outFile = path.join(shardsDir, `${key}.json`);
    fs.writeFileSync(outFile, json, 'utf8');
    shardStats[key] = {
      words: Object.keys(shardDicts[key]).length,
      lemmas: Object.keys(shardLemmas[key]).length,
      bytes: Buffer.byteLength(json, 'utf8'),
    };
  }

  const dictHash = sha256File(ecdictPath);
  const wordbooksHash = sha256File(wordbooksPath);
  const manifest = {
    schemaVersion: 'lumina-shards-v2',
    dictVersion: `${ecdictRaw.schemaVersion}-${dictHash}`,
    wordbooksVersion: `${wordbooksRaw.schemaVersion}-${wordbooksHash}`,
    wordCount: Object.keys(ecdictRaw.dict).length,
    lemmaCount: Object.keys(ecdictRaw.lemmas).length,
    bookCount: wordbooksRaw.books.length,
    mappingCount: wordbooksRaw.mappingCount,
    shards: shardStats,
    generatedAt: new Date().toISOString(),
  };

  fs.writeFileSync(path.join(shardsDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  console.log(
    `[Lumina Shards] Built 27 alphabetical shards (${manifest.wordCount} words, ${manifest.lemmaCount} lemmas, version=${manifest.dictVersion})`,
  );
}

main();
