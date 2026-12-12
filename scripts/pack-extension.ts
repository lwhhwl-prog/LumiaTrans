import fs from 'node:fs';
import path from 'node:path';
import { assembleStandardZip, computeCrc32, prepareZipEntry, type PreparedZipEntry } from '../src/lib/standardZip.ts';

const rootDir = path.resolve(import.meta.dirname, '..');
const distDir = path.join(rootDir, 'dist');
const releaseDir = path.join(rootDir, 'release');

const EXCLUDED_TOP_FILES = new Set(['index.html']);
const STORE_ONLY_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.woff2', '.mp3', '.zip']);

function collectDistFiles(dir: string, relBase = ''): string[] {
  const results: string[] = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const relPath = relBase ? `${relBase}/${entry.name}` : entry.name;
    const absPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectDistFiles(absPath, relPath));
    } else if (entry.isFile()) {
      if (EXCLUDED_TOP_FILES.has(relPath) || relPath.endsWith('.map')) continue;
      results.push(relPath);
    }
  }
  return results;
}

export function auditZipBuffer(buf: Buffer): { entryCount: number; deflateCount: number; storeCount: number } {
  if (buf.length < 22) throw new Error('ZIP buffer too short');
  if (buf.readUInt32LE(0) !== 0x04034b50) {
    throw new Error('Missing PK\\x03\\x04 local header magic');
  }
  const eocdOffset = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocdOffset < 0) throw new Error('Missing PK\\x05\\x06 EOCD signature');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);

  let pos = cdOffset;
  let deflateCount = 0;
  let storeCount = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error(`Invalid Central Directory header at index ${i}`);
    }
    const versionMadeBy = buf.readUInt16LE(pos + 4);
    const versionNeeded = buf.readUInt16LE(pos + 6);
    const flags = buf.readUInt16LE(pos + 8);
    const method = buf.readUInt16LE(pos + 10);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);

    if (versionMadeBy !== 0x0014) {
      throw new Error(`Non-standard versionMadeBy=0x${versionMadeBy.toString(16)} at entry ${i}`);
    }
    if (method === 8) {
      deflateCount++;
      if (versionNeeded !== 20) {
        throw new Error(`PKWARE violation: DEFLATE entry ${i} has versionNeeded=${versionNeeded} (expected 20)`);
      }
    } else if (method === 0) {
      storeCount++;
      if (versionNeeded !== 10) {
        throw new Error(`PKWARE violation: STORE entry ${i} has versionNeeded=${versionNeeded} (expected 10)`);
      }
    }
    if ((flags & 0x0008) !== 0) {
      throw new Error(`Disallowed bit-3 data descriptor flag at entry ${i}`);
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }

  return { entryCount: totalEntries, deflateCount, storeCount };
}

function main() {
  if (!fs.existsSync(distDir) || !fs.existsSync(path.join(distDir, 'manifest.json'))) {
    throw new Error('dist/manifest.json not found. Run `npm run build` before `npm run pack`.');
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf8')) as {
    version?: string;
  };
  const version = manifest.version || '2.0.0';

  const relFiles = collectDistFiles(distDir);
  const prepared: PreparedZipEntry[] = relFiles.map((relPath) => {
    const absPath = path.join(distDir, relPath);
    const data = fs.readFileSync(absPath);
    const ext = path.extname(relPath).toLowerCase();
    return prepareZipEntry({
      name: relPath,
      data,
      storeOnly: STORE_ONLY_EXTS.has(ext),
    });
  });

  const built = assembleStandardZip(prepared);
  const audit = auditZipBuffer(built.buffer);
  const verifyCrc = computeCrc32(built.buffer).toString(16).padStart(8, '0');
  if (verifyCrc !== built.crc32Hex) {
    throw new Error(`CRC-32 mismatch: expected ${built.crc32Hex}, got ${verifyCrc}`);
  }

  fs.mkdirSync(releaseDir, { recursive: true });
  const outName = `lumina-translate-v${version}.zip`;
  const outPath = path.join(releaseDir, outName);
  fs.writeFileSync(outPath, built.buffer);

  console.log(
    `[Lumina Pack] Built ${outName} (${(built.buffer.length / 1024 / 1024).toFixed(2)} MB, ${audit.entryCount} entries: ${audit.deflateCount} deflate / ${audit.storeCount} store, CRC32=${built.crc32Hex})`,
  );
}

main();
