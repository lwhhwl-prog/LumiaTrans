import { describe, expect, it } from 'vitest';
import { assembleStandardZip, computeCrc32, prepareZipEntry } from '../src/lib/standardZip.ts';

describe('standardZip PKWARE APPNOTE 6.3.x compliance', () => {
  it('emits DOS 2.0 versionMadeBy, versionNeeded=20 on DEFLATE, 10 on STORE, and valid CRC-32', () => {
    const compressible = Buffer.from('Lumina Translate v2.0 '.repeat(120), 'utf8');
    const binaryPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

    const e1 = prepareZipEntry({ name: 'manifest.json', data: compressible });
    const e2 = prepareZipEntry({ name: 'icons/icon16.png', data: binaryPng, storeOnly: true });

    expect(e1.method).toBe(8);
    expect(e1.versionNeeded).toBe(20);
    expect(e2.method).toBe(0);
    expect(e2.versionNeeded).toBe(10);

    const built = assembleStandardZip([e1, e2]);
    expect(built.buffer.readUInt32LE(0)).toBe(0x04034b50); // PK\x03\x04
    const eocdOffset = built.buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    expect(eocdOffset).toBeGreaterThan(0);

    // Check CRC-32 consistency
    const recomputedHex = computeCrc32(built.buffer).toString(16).padStart(8, '0');
    expect(built.crc32Hex).toBe(recomputedHex);

    // Inspect Central Directory headers
    const totalEntries = built.buffer.readUInt16LE(eocdOffset + 10);
    expect(totalEntries).toBe(3); // manifest.json + icons/ dir + icons/icon16.png
    let pos = built.buffer.readUInt32LE(eocdOffset + 16);
    for (let i = 0; i < totalEntries; i++) {
      expect(built.buffer.readUInt32LE(pos)).toBe(0x02014b50);
      const versionMadeBy = built.buffer.readUInt16LE(pos + 4);
      const versionNeeded = built.buffer.readUInt16LE(pos + 6);
      const flags = built.buffer.readUInt16LE(pos + 8);
      const method = built.buffer.readUInt16LE(pos + 10);
      expect(versionMadeBy).toBe(0x0014);
      expect(flags & 0x0008).toBe(0); // No bit-3 data descriptor
      expect(versionNeeded).toBe(method === 8 ? 20 : 10);
      const nameLen = built.buffer.readUInt16LE(pos + 28);
      const extraLen = built.buffer.readUInt16LE(pos + 30);
      const commentLen = built.buffer.readUInt16LE(pos + 32);
      pos += 46 + nameLen + extraLen + commentLen;
    }
  });
});
