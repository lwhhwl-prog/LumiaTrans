// Lazy on-demand module loaders keep ~600 KB of PDF/DOCX parsers out of the initial JS bundle.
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

export type DocumentFormat = 'pdf' | 'docx' | 'txt';

export interface DocSentence {
  id: string;
  paragraphId: string;
  index: number;
  text: string;
}

export interface DocParagraph {
  id: string;
  index: number;
  kind: 'heading' | 'paragraph';
  pageNumber?: number;
  text: string;
  sentences: DocSentence[];
}

export interface ParsedDocument {
  id: string;
  fileName: string;
  format: DocumentFormat;
  fileSize: number;
  pageCount: number;
  charCount: number;
  sentenceCount: number;
  paragraphs: DocParagraph[];
  detectedLang: 'zh-CN' | 'en-US';
}

const ABBREVIATIONS = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc',
  'fig', 'eq', 'al', 'no', 'vol', 'ch', 'sec', 'inc', 'ltd', 'co',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'e.g', 'i.e', 'u.s', 'u.k', 'a.m', 'p.m', 'ph.d', 'cf', 'approx', 'ref',
]);

/**
 * Compute a fast deterministic content fingerprint (FNV-1a 64-bit hex) for IndexedDB caching.
 */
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

/**
 * Bilingual sentence splitter preserving abbreviations, decimals, version numbers, and quotes.
 */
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

    // Consume trailing punctuation & closing quotes/brackets
    let end = i + 1;
    while (end < len && /[.!?。！？"'”’）)\]】》]/.test(clean[end])) {
      end++;
    }

    if (isAsciiEnd) {
      // Skip decimals & version strings like 3.14 or v1.5
      if (ch === '.' && i > 0 && i + 1 < len && /\d/.test(clean[i - 1]) && /\d/.test(clean[i + 1])) {
        continue;
      }
      // Require whitespace or end-of-string after ASCII sentence terminator
      if (end < len && !/\s/.test(clean[end])) {
        continue;
      }
      // Avoid breaking common abbreviations (Dr., Fig., e.g., U.S.)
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
      // Merge tiny orphan fragments into previous sentence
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

function decodeTextBuffer(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(bytes.subarray(3));
  }
  // UTF-16LE / UTF-16BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }
}

export function parsePlainText(
  text: string,
  fileName: string,
  fileSize = text.length,
): ParsedDocument {
  const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const rawChunks = normalized.split(/\n{2,}/).map((c) => c.trim()).filter(Boolean);

  const blocks: Array<{ text: string; kind: 'heading' | 'paragraph' }> = [];
  for (const chunk of rawChunks) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length === 1 && (/^#{1,6}\s+/.test(lines[0]) || (lines[0].length <= 72 && !/[。.!?]$/.test(lines[0]) && blocks.length === 0))) {
      blocks.push({ text: lines[0].replace(/^#{1,6}\s+/, ''), kind: 'heading' });
      continue;
    }
    // Check if lines inside a single block start with markdown headings or list items
    let buffer: string[] = [];
    const flushBuffer = () => {
      if (buffer.length === 0) return;
      const joined = buffer.reduce((acc, line) => {
        if (!acc) return line;
        if (acc.endsWith('-') && /^[a-z]/.test(line)) return acc.slice(0, -1) + line;
        const cjkJoin = /[\u4e00-\u9fff]$/.test(acc) && /^[\u4e00-\u9fff]/.test(line);
        return cjkJoin ? `${acc}${line}` : `${acc} ${line}`;
      }, '');
      blocks.push({ text: joined, kind: 'paragraph' });
      buffer = [];
    };

    for (const line of lines) {
      if (/^#{1,6}\s+/.test(line)) {
        flushBuffer();
        blocks.push({ text: line.replace(/^#{1,6}\s+/, ''), kind: 'heading' });
      } else if (/^([-*•]|\d+[.)、])\s+/.test(line) && buffer.length > 0) {
        flushBuffer();
        buffer.push(line);
      } else {
        buffer.push(line);
      }
    }
    flushBuffer();
  }

  const paragraphs = buildParagraphs(blocks);
  const fullText = paragraphs.map((p) => p.text).join('\n');
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);

  return {
    id: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'txt',
    fileSize,
    pageCount: 1,
    charCount: fullText.length,
    sentenceCount,
    paragraphs,
    detectedLang: detectDocumentLanguage(fullText),
  };
}

export async function parseDocxBuffer(
  buffer: ArrayBuffer,
  fileName: string,
): Promise<ParsedDocument> {
  const JSZip = await loadJsZip();
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.file('word/document.xml');
  if (!docFile) {
    throw new Error('无效的 Word (.docx) 文件：未找到 word/document.xml。');
  }
  const xmlText = await docFile.async('string');
  const parser = new DOMParser();
  const xmlDoc = parser.parseFromString(xmlText, 'application/xml');
  const parseError = xmlDoc.getElementsByTagName('parsererror');
  if (parseError.length > 0) {
    throw new Error('Word XML 结构解析失败，请确认文件未损坏。');
  }

  const blocks: Array<{ text: string; kind: 'heading' | 'paragraph' }> = [];
  const pNodes = Array.from(xmlDoc.getElementsByTagNameNS('*', 'p'));

  for (const pNode of pNodes) {
    let styleVal = '';
    const pStyle = pNode.getElementsByTagNameNS('*', 'pStyle')[0];
    if (pStyle) {
      styleVal = pStyle.getAttribute('w:val') || pStyle.getAttribute('val') || '';
    }
    const outlineLvl = pNode.getElementsByTagNameNS('*', 'outlineLvl')[0];
    const isHeading =
      /^(Heading|Title|Subtitle|标题|TOC)/i.test(styleVal) || Boolean(outlineLvl);

    const parts: string[] = [];
    const walk = (node: Node) => {
      for (let i = 0; i < node.childNodes.length; i++) {
        const child = node.childNodes[i];
        if (child.nodeType === 1) {
          const el = child as Element;
          const local = el.localName;
          if (local === 't' || local === 'delText') {
            if (local === 't') parts.push(el.textContent || '');
          } else if (local === 'tab') {
            parts.push(' ');
          } else if (local === 'br' || local === 'cr') {
            parts.push(' ');
          } else if (local !== 'pPr' && local !== 'rPr' && local !== 'del') {
            walk(el);
          }
        }
      }
    };
    walk(pNode);

    const text = parts.join('').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    blocks.push({ text, kind: isHeading && text.length <= 160 ? 'heading' : 'paragraph' });
  }

  if (blocks.length === 0) {
    throw new Error('未在 Word 文档中提取到可读文本内容。');
  }

  const paragraphs = buildParagraphs(blocks);
  const fullText = paragraphs.map((p) => p.text).join('\n');
  const sentenceCount = paragraphs.reduce((sum, p) => sum + p.sentences.length, 0);

  return {
    id: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'docx',
    fileSize: buffer.byteLength,
    pageCount: Math.max(1, Math.ceil(fullText.length / 1800)),
    charCount: fullText.length,
    sentenceCount,
    paragraphs,
    detectedLang: detectDocumentLanguage(fullText),
  };
}

interface PdfLine {
  y: number;
  x: number;
  height: number;
  text: string;
}

export async function parsePdfBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  onProgress?: (page: number, total: number) => void,
): Promise<ParsedDocument> {
  const pdfjsLib = await loadPdfJs();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;
  const totalPages = pdf.numPages;

  const blocks: Array<{ text: string; kind: 'heading' | 'paragraph'; pageNumber: number }> = [];
  const allHeights: number[] = [];
  const pageLinesList: Array<{ pageNumber: number; lines: PdfLine[] }> = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    onProgress?.(pageNum, totalPages);
    const page = await pdf.getPage(pageNum);
    const content = await page.getTextContent();

    type RawItem = { str: string; x: number; y: number; w: number; h: number; hasEOL: boolean };
    const items: RawItem[] = [];
    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const str = raw.str;
      if (!str || !str.trim()) continue;
      const tr = raw.transform || [1, 0, 0, 1, 0, 0];
      const h = Math.max(Math.abs(tr[3]) || Math.abs(raw.height) || 11, 6);
      items.push({
        str,
        x: tr[4] || 0,
        y: tr[5] || 0,
        w: raw.width || 0,
        h,
        hasEOL: Boolean(raw.hasEOL),
      });
      allHeights.push(h);
    }

    if (items.length === 0) continue;

    // Sort top-to-bottom (higher Y first in PDF coordinates), then left-to-right
    items.sort((a, b) => {
      if (Math.abs(b.y - a.y) > Math.min(a.h, b.h) * 0.45) {
        return b.y - a.y;
      }
      return a.x - b.x;
    });

    const lines: PdfLine[] = [];
    for (const item of items) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - item.y) <= Math.max(last.height, item.h) * 0.48) {
        const needsSpace =
          !/[\u4e00-\u9fff]$/.test(last.text) &&
          !/^[\u4e00-\u9fff.,;:!?)\]]/.test(item.str) &&
          !last.text.endsWith(' ') &&
          !item.str.startsWith(' ');
        last.text += (needsSpace ? ' ' : '') + item.str;
        last.height = Math.max(last.height, item.h);
      } else {
        lines.push({
          y: item.y,
          x: item.x,
          height: item.h,
          text: item.str.trim(),
        });
      }
    }

    pageLinesList.push({ pageNumber: pageNum, lines });
  }

  // Median font height to identify headings reliably
  allHeights.sort((a, b) => a - b);
  const medianH = allHeights.length > 0 ? allHeights[Math.floor(allHeights.length * 0.5)] : 11;

  for (const { pageNumber, lines } of pageLinesList) {
    let curText = '';
    let curIsHeading = false;
    let prevLine: PdfLine | null = null;

    const flush = () => {
      const cleaned = curText.replace(/\s+/g, ' ').trim();
      if (cleaned) {
        // Filter standalone page numbers
        if (!/^\d{1,4}$/.test(cleaned)) {
          blocks.push({
            text: cleaned,
            kind: curIsHeading && cleaned.length <= 140 ? 'heading' : 'paragraph',
            pageNumber,
          });
        }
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

      const verticalGap = Math.abs(prevLine.y - line.y);
      const lineStep = Math.max(prevLine.height, line.height, medianH);
      const largeGap = verticalGap > lineStep * 1.55;
      const styleChanged = lineIsHeading !== curIsHeading;
      const startsList = /^([-*•▪◦]|\d+[.)、])\s+/.test(text);
      const prevEndedCleanly = /[.!?。！？:：]$/.test(prevLine.text.trim());
      const indentShift = line.x - prevLine.x > medianH * 1.6 && prevEndedCleanly;

      if (largeGap || styleChanged || startsList || indentShift) {
        flush();
        curText = text;
        curIsHeading = lineIsHeading;
      } else {
        // Smart de-hyphenation and CJK vs Latin line-wrap reconstruction
        if (curText.endsWith('-') && /^[a-z]/.test(text)) {
          curText = curText.slice(0, -1) + text;
        } else if (/[\u4e00-\u9fff]$/.test(curText) && /^[\u4e00-\u9fff]/.test(text)) {
          curText += text;
        } else {
          curText += ` ${text}`;
        }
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

  return {
    id: computeDocumentHash(fileName, fullText, fullText.length),
    fileName,
    format: 'pdf',
    fileSize: buffer.byteLength,
    pageCount: totalPages,
    charCount: fullText.length,
    sentenceCount,
    paragraphs,
    detectedLang: detectDocumentLanguage(fullText),
  };
}

export async function parseUploadedFile(
  file: File,
  onProgress?: (page: number, total: number) => void,
): Promise<ParsedDocument> {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.doc')) {
    throw new Error('暂不支持旧版二进制 .doc 格式，请在 Word/WPS 中另存为 .docx 后拖入。');
  }
  const buffer = await file.arrayBuffer();
  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    return parsePdfBuffer(buffer, file.name, onProgress);
  }
  if (
    lower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return parseDocxBuffer(buffer, file.name);
  }
  if (
    lower.endsWith('.txt') ||
    lower.endsWith('.md') ||
    lower.endsWith('.markdown') ||
    file.type.startsWith('text/')
  ) {
    const decoded = decodeTextBuffer(buffer);
    return parsePlainText(decoded, file.name, file.size);
  }
  throw new Error('目前支持拖拽 PDF (.pdf)、Word (.docx) 与纯文本 (.txt / .md) 文件。');
}

// ---------------------------------------------------------------------------
// IndexedDB Translation Cache for Instant 0ms Reloads on Repeat Documents
// ---------------------------------------------------------------------------
const IDB_NAME = 'lumina_doc_reader_v1';
const IDB_STORE = 'doc_translations';

function openReaderDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadCachedDocTranslations(cacheKey: string): Promise<Record<string, string>> {
  try {
    const db = await openReaderDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(cacheKey);
      req.onsuccess = () => resolve((req.result as Record<string, string>) || {});
      req.onerror = () => resolve({});
    });
  } catch {
    return {};
  }
}

export async function saveCachedDocTranslations(
  cacheKey: string,
  map: Record<string, string>,
): Promise<void> {
  try {
    const db = await openReaderDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(map, cacheKey);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore quota errors gracefully
  }
}
