import type { DocParagraph, DocSentence, DocumentFormat, DocumentRecord } from '../../shared/types/index.ts';

// Lazy dynamic loaders keep ~600 KB of PDF/DOCX parsers out of the initial entry bundle (Lesson 02).
let pdfjsLoaderPromise: Promise<typeof import('pdfjs-dist')> | null = null;
async function loadPdfJs() {
  if (!pdfjsLoaderPromise) {
    pdfjsLoaderPromise = Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]).then(([pdfjsLib, workerMod]) => {
      pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
      return pdfjsLib;
    });
  }
  return pdfjsLoaderPromise;
}

type JSZipStatic = typeof import('jszip');
let jszipLoaderPromise: Promise<JSZipStatic> | null = null;
async function loadJsZip(): Promise<JSZipStatic> {
  if (!jszipLoaderPromise) {
    jszipLoaderPromise = import('jszip').then((m) => {
      const mod = m as unknown as { default?: JSZipStatic };
      return mod.default ?? (m as unknown as JSZipStatic);
    });
  }
  return jszipLoaderPromise;
}

export interface PdfRawItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfLine {
  y: number;
  x: number;
  endX: number;
  height: number;
  text: string;
  column: 'full' | 'left' | 'right';
}

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc',
  'fig', 'eq', 'al', 'no', 'vol', 'ch', 'sec', 'inc', 'ltd', 'co',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'e.g', 'i.e', 'u.s', 'u.k', 'a.m', 'p.m', 'ph.d', 'cf', 'approx', 'ref',
]);

export function computeDocumentHash(fileName: string, textSample: string, totalChars: number): string {
  let h1 = 0xdeadbeef ^ totalChars;
  let h2 = 0x41c6ce57 ^ fileName.length;
  const src = `${fileName}|${totalChars}|${textSample.slice(0, 8000)}|${textSample.slice(-4000)}`;
  for (let i = 0; i < src.length; i++) {
    const ch = src.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function detectDocumentLanguage(text: string): 'zh-CN' | 'en-US' {
  const sample = text.slice(0, 4000);
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (sample.match(/[A-Za-z]/g) || []).length;
  return cjk * 2.2 >= latin ? 'zh-CN' : 'en-US';
}

export function splitIntoSentences(paragraphText: string): string[] {
  const clean = paragraphText.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= 24) return [clean];

  const results: string[] = [];
  let start = 0;
  const len = clean.length;

  for (let i = 0; i < len; i++) {
    const ch = clean[i];
    const isCjkEnd = ch === '。' || ch === '！' || ch === '？' || ch === '；';
    const isAsciiEnd = ch === '.' || ch === '!' || ch === '?';
    if (!isCjkEnd && !isAsciiEnd) continue;

    let end = i + 1;
    while (end < len && /[.!?。！？"'”’）)\]】》]/.test(clean[end])) {
      end++;
    }

    if (isAsciiEnd) {
      if (ch === '.' && i > 0 && i + 1 < len && /\d/.test(clean[i - 1]) && /\d/.test(clean[i + 1])) {
        continue;
      }
      if (end < len && !/\s/.test(clean[end])) {
        continue;
      }
      if (ch === '.') {
        const before = clean.slice(start, i);
        const tokenMatch = before.match(/([A-Za-z]+(?:\.[A-Za-z]+)*)$/);
        if (tokenMatch) {
          const token = tokenMatch[1].toLowerCase();
          if (ABBREVIATIONS.has(token) || (token.length === 1 && /^[a-z]$/.test(token))) {
            continue;
          }
        }
      }
    }

    const piece = clean.slice(start, end).trim();
    if (piece) {
      if (piece.length < 4 && results.length > 0) {
        results[results.length - 1] = `${results[results.length - 1]} ${piece}`;
      } else {
        results.push(piece);
      }
    }
    start = end;
    while (start < len && /\s/.test(clean[start])) start++;
    i = start - 1;
  }

  if (start < len) {
    const tail = clean.slice(start).trim();
    if (tail) {
      if (tail.length < 4 && results.length > 0) {
        results[results.length - 1] = `${results[results.length - 1]} ${tail}`;
      } else {
        results.push(tail);
      }
    }
  }

  return results.length > 0 ? results : [clean];
}

function buildParagraphs(
  rawBlocks: Array<{ text: string; kind: 'heading' | 'paragraph'; pageNumber?: number }>,
): DocParagraph[] {
  const paragraphs: DocParagraph[] = [];
  for (const block of rawBlocks) {
    const trimmed = block.text.replace(/\s+/g, ' ').trim();
    if (!trimmed) continue;
    const pIdx = paragraphs.length;
    const pId = `p${pIdx}`;
    const sentenceTexts = block.kind === 'heading' ? [trimmed] : splitIntoSentences(trimmed);
    const sentences: DocSentence[] = sentenceTexts.map((sText, sIdx) => ({
      id: `${pId}-s${sIdx}`,
      paragraphId: pId,
      index: sIdx,
      text: sText,
    }));
    paragraphs.push({
      id: pId,
      index: pIdx,
      kind: block.kind,
      pageNumber: block.pageNumber,
      text: trimmed,
      sentences,
    });
  }
  return paragraphs;
}

/**
 * Horizontal projection histogram column-gutter detector & academic two-column reflow.
 * 1. Strips top/bottom 6% header/footer margin noise (standalone page numbers or cross-page repeated strings).
 * 2. Detects a central column gutter (>45% body height coverage with balanced left & right column items).
 * 3. Emits lines strictly in reading order: Full-Width Titles -> Left Column (top-down) -> Right Column (top-down).
 */
export function reflowTwoColumnPdfPageItems(
  rawItems: PdfRawItem[],
  pageWidth: number,
  pageHeight: number,
  repeatedEdgeStrings: ReadonlySet<string> = new Set(),
): { lines: PdfLine[]; isTwoColumn: boolean; gutterX: number | null } {
  const safeTopY = pageHeight * 0.94;
  const safeBottomY = pageHeight * 0.06;

  // Step 1: Filter header/footer safe zone noise
  const items = rawItems.filter((it) => {
    const trimmed = it.str.trim();
    if (!trimmed) return false;
    const inMargin = it.y > safeTopY || it.y < safeBottomY;
    if (inMargin) {
      if (/^(?:page\s*)?\d{1,4}(?:\s*\/\s*\d{1,4})?$/i.test(trimmed)) return false;
      if (repeatedEdgeStrings.has(trimmed.toLowerCase())) return false;
    }
    return true;
  });

  if (items.length === 0) {
    return { lines: [], isTwoColumn: false, gutterX: null };
  }

  // Step 2: Horizontal projection histogram over central [32%, 68%] X range
  const bins = 100;
  const binWidth = Math.max(1, pageWidth) / bins;
  const xCoverage = new Array<number>(bins).fill(0);
  let minY = Infinity;
  let maxY = -Infinity;

  for (const it of items) {
    if (it.y < minY) minY = it.y;
    if (it.y > maxY) maxY = it.y;
    const startBin = Math.max(0, Math.min(bins - 1, Math.floor(it.x / binWidth)));
    const endBin = Math.max(startBin, Math.min(bins - 1, Math.floor((it.x + Math.max(it.w, 4)) / binWidth)));
    // Only non-spanning body items contribute to column separation detection
    if (endBin - startBin < bins * 0.55) {
      for (let b = startBin; b <= endBin; b++) {
        xCoverage[b] += it.h;
      }
    }
  }

  const bodyHeight = Math.max(1, maxY - minY);
  let bestGutterBin = -1;
  let lowestScore = Infinity;

  for (let b = 36; b <= 64; b++) {
    // 3-bin smoothed density around candidate gutter
    const density = (xCoverage[b - 1] + xCoverage[b] + xCoverage[b + 1]) / 3;
    if (density < lowestScore) {
      lowestScore = density;
      bestGutterBin = b;
    }
  }

  let isTwoColumn = false;
  let gutterX: number | null = null;

  if (bestGutterBin >= 36) {
    const candidateX = (bestGutterBin + 0.5) * binWidth;
    let leftSpanYMin = Infinity;
    let leftSpanYMax = -Infinity;
    let rightSpanYMin = Infinity;
    let rightSpanYMax = -Infinity;
    let leftCount = 0;
    let rightCount = 0;
    let crossingCount = 0;

    for (const it of items) {
      const endX = it.x + Math.max(it.w, 1);
      if (endX <= candidateX + binWidth * 0.6) {
        leftCount++;
        leftSpanYMin = Math.min(leftSpanYMin, it.y);
        leftSpanYMax = Math.max(leftSpanYMax, it.y);
      } else if (it.x >= candidateX - binWidth * 0.6) {
        rightCount++;
        rightSpanYMin = Math.min(rightSpanYMin, it.y);
        rightSpanYMax = Math.max(rightSpanYMax, it.y);
      } else {
        crossingCount++;
      }
    }

    const leftHeightRatio = leftCount > 0 ? (leftSpanYMax - leftSpanYMin + 12) / bodyHeight : 0;
    const rightHeightRatio = rightCount > 0 ? (rightSpanYMax - rightSpanYMin + 12) / bodyHeight : 0;
    const gutterClearRatio = Math.min(leftHeightRatio, rightHeightRatio);

    if (
      leftCount >= 3 &&
      rightCount >= 3 &&
      gutterClearRatio > 0.45 &&
      crossingCount < (leftCount + rightCount) * 0.35
    ) {
      isTwoColumn = true;
      gutterX = candidateX;
    }
  }

  const mergeColumnItemsToLines = (
    colItems: PdfRawItem[],
    column: 'full' | 'left' | 'right',
  ): PdfLine[] => {
    if (colItems.length === 0) return [];
    const sorted = [...colItems].sort((a, b) => {
      if (Math.abs(b.y - a.y) > Math.min(a.h, b.h) * 0.45) return b.y - a.y;
      return a.x - b.x;
    });
    const out: PdfLine[] = [];
    for (const item of sorted) {
      const last = out[out.length - 1];
      if (last && Math.abs(last.y - item.y) <= Math.max(last.height, item.h) * 0.48) {
        const needsSpace =
          !/[\u4e00-\u9fff]$/.test(last.text) &&
          !/^[\u4e00-\u9fff.,;:!?)\]]/.test(item.str) &&
          !last.text.endsWith(' ') &&
          !item.str.startsWith(' ');
        last.text += (needsSpace ? ' ' : '') + item.str;
        last.height = Math.max(last.height, item.h);
        last.endX = Math.max(last.endX, item.x + item.w);
      } else {
        out.push({
          y: item.y,
          x: item.x,
          endX: item.x + item.w,
          height: item.h,
          text: item.str.trim(),
          column,
        });
      }
    }
    return out;
  };

  if (!isTwoColumn || gutterX === null) {
    return { lines: mergeColumnItemsToLines(items, 'full'), isTwoColumn: false, gutterX: null };
  }

  // Partition into spanning full-width titles/headers, left column, and right column
  const fullItems: PdfRawItem[] = [];
  const leftItems: PdfRawItem[] = [];
  const rightItems: PdfRawItem[] = [];

  for (const it of items) {
    const endX = it.x + Math.max(it.w, 1);
    if (it.x < gutterX - binWidth && endX > gutterX + binWidth) {
      fullItems.push(it);
    } else if (it.x + it.w * 0.5 < gutterX) {
      leftItems.push(it);
    } else {
      rightItems.push(it);
    }
  }

  const fullLines = mergeColumnItemsToLines(fullItems, 'full');
  const leftLines = mergeColumnItemsToLines(leftItems, 'left');
  const rightLines = mergeColumnItemsToLines(rightItems, 'right');

  // Split full-width lines into top headers (above columns) vs bottom full-width captions
  const colTopY = Math.max(leftLines[0]?.y ?? 0, rightLines[0]?.y ?? 0);
  const topFull = fullLines.filter((l) => l.y >= colTopY - 4);
  const bottomFull = fullLines.filter((l) => l.y < colTopY - 4);

  return {
    lines: [...topFull, ...leftLines, ...rightLines, ...bottomFull],
    isTwoColumn: true,
    gutterX,
  };
}

export async function parsePdfBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  onProgress?: (page: number, total: number) => void,
): Promise<DocumentRecord> {
  const pdfjsLib = await loadPdfJs();
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buffer) }).promise;
  const totalPages = pdf.numPages;

  // Pass 1: Extract raw positioned items per page & collect cross-page repeated margin text
  const rawPages: Array<{ pageNumber: number; width: number; height: number; items: PdfRawItem[] }> = [];
  const edgeFreq = new Map<string, number>();
  const allHeights: number[] = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    onProgress?.(pageNum, totalPages);
    const page = await pdf.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items: PdfRawItem[] = [];

    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const str = raw.str;
      if (!str || !str.trim()) continue;
      const tr = raw.transform || [1, 0, 0, 1, 0, 0];
      const h = Math.max(Math.abs(tr[3]) || Math.abs(raw.height) || 11, 6);
      const item: PdfRawItem = {
        str,
        x: tr[4] || 0,
        y: tr[5] || 0,
        w: raw.width || 0,
        h,
      };
      items.push(item);
      allHeights.push(h);

      if (item.y > viewport.height * 0.94 || item.y < viewport.height * 0.06) {
        const key = str.trim().toLowerCase();
        edgeFreq.set(key, (edgeFreq.get(key) || 0) + 1);
      }
    }
    rawPages.push({ pageNumber: pageNum, width: viewport.width, height: viewport.height, items });
  }

  const repeatedEdgeStrings = new Set<string>();
  if (totalPages >= 3) {
    for (const [str, count] of edgeFreq.entries()) {
      if (count >= Math.max(2, Math.floor(totalPages * 0.4))) {
        repeatedEdgeStrings.add(str);
      }
    }
  }

  allHeights.sort((a, b) => a - b);
  const medianH = allHeights.length > 0 ? allHeights[Math.floor(allHeights.length * 0.5)] : 11;

  // Pass 2: Two-column reflow and paragraph assembly
  const blocks: Array<{ text: string; kind: 'heading' | 'paragraph'; pageNumber: number }> = [];

  for (const page of rawPages) {
    const { lines } = reflowTwoColumnPdfPageItems(
      page.items,
      page.width,
      page.height,
      repeatedEdgeStrings,
    );

    let curText = '';
    let curIsHeading = false;
    let prevLine: PdfLine | null = null;

    const flush = () => {
      const cleaned = curText.replace(/\s+/g, ' ').trim();
      if (cleaned && !/^\d{1,4}$/.test(cleaned)) {
        blocks.push({
          text: cleaned,
          kind: curIsHeading && cleaned.length <= 140 ? 'heading' : 'paragraph',
          pageNumber: page.pageNumber,
        });
      }
      curText = '';
      curIsHeading = false;
    };

    for (const line of lines) {
      const text = line.text.trim();
      if (!text) continue;
      const lineIsHeading = line.height >= medianH * 1.24 && text.length <= 120;

      if (!prevLine) {
        curText = text;
        curIsHeading = lineIsHeading;
        prevLine = line;
        continue;
      }

      const columnChanged = line.column !== prevLine.column;
      const verticalGap = Math.abs(prevLine.y - line.y);
      const lineStep = Math.max(prevLine.height, line.height, medianH);
      const largeGap = verticalGap > lineStep * 1.55;
      const styleChanged = lineIsHeading !== curIsHeading;
      const startsList = /^([-*•▪◦]|\d+[.)、])\s+/.test(text);
      const prevEndedCleanly = /[.!?。！？:：]$/.test(prevLine.text.trim());
      const indentShift = line.x - prevLine.x > medianH * 1.6 && prevEndedCleanly;

      if (columnChanged || largeGap || styleChanged || startsList || indentShift) {
        flush();
        curText = text;
        curIsHeading = lineIsHeading;
      } else if (curText.endsWith('-') && /^[a-z]/.test(text)) {
        curText = curText.slice(0, -1) + text;
      } else if (/[\u4e00-\u9fff]$/.test(curText) && /^[\u4e00-\u9fff]/.test(text)) {
        curText += text;
      } else {
        curText += ` ${text}`;
      }
      prevLine = line;
    }
    flush();
  }

  if (blocks.length === 0) {
    throw new Error('未在该 PDF 中检测到可提取文本（可能是纯图片扫描件 PDF）。');
  }

  const paragraphs = buildParagraphs(blocks);
  const fullText = paragraphs.map((p) => p.text).join('\n');
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);
  const now = Date.now();

  return {
    docId: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'pdf',
    fileSize: buffer.byteLength,
    pageCount: totalPages,
    charCount: fullText.length,
    sentenceCount,
    detectedLang: detectDocumentLanguage(fullText),
    paragraphs,
    translations: {},
    scrollPosition: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export async function parseDocxBuffer(buffer: ArrayBuffer, fileName: string): Promise<DocumentRecord> {
  const JSZip = await loadJsZip();
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('无效的 Word (.docx) 文件：未找到 word/document.xml。');
  const xmlText = await docFile.async('string');
  const xmlDoc = new DOMParser().parseFromString(xmlText, 'application/xml');
  if (xmlDoc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('Word XML 解析失败');
  }

  const blocks: Array<{ text: string; kind: 'heading' | 'paragraph' }> = [];
  const pNodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'p'));
  for (const pNode of pNodes) {
    const pStyle = pNode.getElementsByTagNameNS('*', 'pStyle')[0];
    const styleVal = pStyle?.getAttribute('w:val') || pStyle?.getAttribute('val') || '';
    const isHeading = /^(Heading|Title|Subtitle|标题)/i.test(styleVal);
    const text = Array.from(pNode.getElementsByTagNameNS('*', 't'))
      .map((t) => t.textContent || '')
      .join('')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;
    blocks.push({ text, kind: isHeading && text.length <= 160 ? 'heading' : 'paragraph' });
  }

  const paragraphs = buildParagraphs(blocks);
  const fullText = paragraphs.map((p) => p.text).join('\n');
  const now = Date.now();
  return {
    docId: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'docx',
    fileSize: buffer.byteLength,
    pageCount: Math.max(1, Math.ceil(fullText.length / 1800)),
    charCount: fullText.length,
    sentenceCount: paragraphs.reduce((sum, p) => sum + p.sentences.length, 0),
    detectedLang: detectDocumentLanguage(fullText),
    paragraphs,
    translations: {},
    scrollPosition: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export function parsePlainTextDocument(
  text: string,
  fileName: string,
  fileSize = text.length,
): DocumentRecord {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const rawChunks = normalized.split(/\n{2,}/).map((c) => c.trim()).filter(Boolean);
  const blocks: Array<{ text: string; kind: 'heading' | 'paragraph' }> = [];

  for (const chunk of rawChunks) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 1 && /^#{1,6}\s+/.test(lines[0])) {
      blocks.push({ text: lines[0].replace(/^#{1,6}\s+/, ''), kind: 'heading' });
    } else {
      blocks.push({ text: lines.join(' '), kind: 'paragraph' });
    }
  }

  const paragraphs = buildParagraphs(blocks);
  const fullText = paragraphs.map((p) => p.text).join('\n');
  const now = Date.now();
  return {
    docId: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'txt',
    fileSize,
    pageCount: 1,
    charCount: fullText.length,
    sentenceCount: paragraphs.reduce((sum, p) => sum + p.sentences.length, 0),
    detectedLang: detectDocumentLanguage(fullText),
    paragraphs,
    translations: {},
    scrollPosition: 0,
    createdAt: now,
    updatedAt: now,
  };
}

export async function parseUploadedDocument(
  file: File,
  onProgress?: (page: number, total: number) => void,
): Promise<DocumentRecord> {
  const lower = file.name.toLowerCase();
  const buffer = await file.arrayBuffer();
  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    return parsePdfBuffer(buffer, file.name, onProgress);
  }
  if (lower.endsWith('.docx')) {
    return parseDocxBuffer(buffer, file.name);
  }
  const text = new TextDecoder('utf-8').decode(new Uint8Array(buffer));
  return parsePlainTextDocument(text, file.name, file.size);
}

export function exportBilingualMarkdown(doc: DocumentRecord): string {
  const lines: string[] = [
    `# ${doc.fileName}`,
    '',
    `> 共 ${doc.pageCount} 页 · ${doc.paragraphs.length} 段 · 由 Lumina Translate v2.0 导出`,
    '',
  ];

  for (const p of doc.paragraphs) {
    if (p.kind === 'heading') {
      lines.push(`## ${p.text}`);
      const tr = p.sentences.map((s) => doc.translations[s.id] || '').filter(Boolean).join(' ');
      if (tr) lines.push(`### ${tr}`);
      lines.push('');
    } else {
      lines.push(p.text);
      const tr = p.sentences.map((s) => doc.translations[s.id] || '').filter(Boolean).join(' ');
      if (tr) {
        lines.push('');
        lines.push(tr);
      }
      lines.push('');
      lines.push('---');
      lines.push('');
    }
  }
  return lines.join('\n');
}

export type { DocumentFormat };
