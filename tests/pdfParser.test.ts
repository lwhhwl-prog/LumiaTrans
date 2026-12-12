import { describe, expect, it } from 'vitest';
import {
  reflowTwoColumnPdfPageItems,
  splitIntoSentences,
  type PdfRawItem,
} from '../src/entries/reader/parser.ts';

describe('Two-column PDF layout reflow & abbreviation-safe sentence splitting', () => {
  it('detects central column gutter and reads Full Title -> Left Column -> Right Column while stripping margins', () => {
    const pageW = 600;
    const pageH = 800;

    const items: PdfRawItem[] = [
      // Top & bottom 6% margin header/footer noise
      { str: 'IEEE Transactions on AI', x: 50, y: 775, w: 180, h: 9 },
      { str: '12', x: 295, y: 20, w: 12, h: 9 },
      // Full-width spanning title
      { str: 'Attention Is All You Need', x: 140, y: 710, w: 320, h: 18 },
      // Left column (x: 50..270) at y = 640, 560, 480, 400, 320
      { str: 'Left paragraph line 1.', x: 50, y: 640, w: 210, h: 11 },
      { str: 'Left paragraph line 2.', x: 50, y: 560, w: 210, h: 11 },
      { str: 'Left paragraph line 3.', x: 50, y: 480, w: 210, h: 11 },
      { str: 'Left paragraph line 4.', x: 50, y: 400, w: 210, h: 11 },
      { str: 'Left paragraph line 5.', x: 50, y: 240, w: 210, h: 11 },
      // Right column (x: 330..550) at identical Y coordinates!
      { str: 'Right paragraph line 1.', x: 330, y: 640, w: 210, h: 11 },
      { str: 'Right paragraph line 2.', x: 330, y: 560, w: 210, h: 11 },
      { str: 'Right paragraph line 3.', x: 330, y: 480, w: 210, h: 11 },
      { str: 'Right paragraph line 4.', x: 330, y: 400, w: 210, h: 11 },
      { str: 'Right paragraph line 5.', x: 330, y: 240, w: 210, h: 11 },
    ];

    const repeatedMargins = new Set(['ieee transactions on ai']);
    const result = reflowTwoColumnPdfPageItems(items, pageW, pageH, repeatedMargins);

    expect(result.isTwoColumn).toBe(true);
    expect(result.gutterX).toBeGreaterThan(260);
    expect(result.gutterX).toBeLessThan(340);

    const texts = result.lines.map((l) => l.text);
    expect(texts).toEqual([
      'Attention Is All You Need',
      'Left paragraph line 1.',
      'Left paragraph line 2.',
      'Left paragraph line 3.',
      'Left paragraph line 4.',
      'Left paragraph line 5.',
      'Right paragraph line 1.',
      'Right paragraph line 2.',
      'Right paragraph line 3.',
      'Right paragraph line 4.',
      'Right paragraph line 5.',
    ]);
  });

  it('preserves academic abbreviations, decimals, and version numbers when splitting sentences', () => {
    const para =
      'Dr. Smith et al. evaluated v2.0 in Fig. 3 (e.g. 3.14 ms latency). The U.S. team confirmed the results!';
    const sentences = splitIntoSentences(para);
    expect(sentences).toEqual([
      'Dr. Smith et al. evaluated v2.0 in Fig. 3 (e.g. 3.14 ms latency).',
      'The U.S. team confirmed the results!',
    ]);
  });
});
