// Hardened, bounded Office & image preview parser for Cloud Gateway (SEC-003).
// Performs zero-decompression ZIP Central Directory pre-flight checks, live streaming decompressed-byte caps,
// XXE/DOCTYPE rejection, and pure bounded XML parsing for DOCX, PPTX, and XLSX (no ExcelJS in Gateway).
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';

export const SAFE_PREVIEW_LIMITS = {
  maxFileBytes: 15 * 1024 * 1024,
  maxImageBytes: 8 * 1024 * 1024,
  maxZipEntries: 1_000,
  maxTotalUncompressedBytes: 20 * 1024 * 1024,
  maxEntryUncompressedBytes: 2 * 1024 * 1024,
  maxCompressionRatio: 100,
  ratioMinUncompressedBytes: 256 * 1024,
  maxChars: 200_000,
  maxBlocks: 400,
  maxSheets: 12,
  maxRowsPerSheet: 200,
  maxColsPerRow: 40,
  maxSlides: 100,
};

const IMAGE_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};

function fail(code) {
  const err = new Error(code);
  err.code = code;
  throw err;
}

/** Validates image magic bytes before embedding as a data: URL. */
function checkImageMagic(ext, bytes) {
  if (ext === '.png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (ext === '.webp') {
    return (
      bytes.length >= 12 &&
      bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

/**
 * Inspects the ZIP End of Central Directory and Central Directory headers BEFORE decompressing any bytes.
 * Blocks ZIP bombs, Zip Slip traversal paths, ZIP64, encrypted archives, and excessive entry counts.
 */
export function inspectZipPreFlight(buf) {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) fail('PREVIEW_UNREADABLE');
  // Locate EOCD signature (0x06054b50) within last 65,557 bytes.
  const minOffset = Math.max(0, buf.length - 65_557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) fail('PREVIEW_UNREADABLE');

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdSize = buf.readUInt32LE(eocdOffset + 12);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    fail('PREVIEW_LIMIT');
  }
  if (totalEntries > SAFE_PREVIEW_LIMITS.maxZipEntries) fail('PREVIEW_LIMIT');
  if (cdOffset + cdSize > buf.length) fail('PREVIEW_UNREADABLE');

  let pos = cdOffset;
  let totalUncompressed = 0;
  for (let i = 0; i < totalEntries; i++) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) fail('PREVIEW_UNREADABLE');
    const flags = buf.readUInt16LE(pos + 8);
    if ((flags & 1) !== 0) fail('PREVIEW_UNREADABLE');
    const compressedSize = buf.readUInt32LE(pos + 20);
    const uncompressedSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    if (compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) fail('PREVIEW_LIMIT');
    if (pos + 46 + nameLen + extraLen + commentLen > buf.length) fail('PREVIEW_UNREADABLE');
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (
      !name ||
      name.includes('\0') ||
      name.startsWith('/') ||
      name.startsWith('\\') ||
      /^[A-Za-z]:/.test(name) ||
      name.split(/[\\/]/).includes('..')
    ) {
      fail('PREVIEW_UNREADABLE');
    }
    if (uncompressedSize > SAFE_PREVIEW_LIMITS.maxTotalUncompressedBytes) fail('PREVIEW_LIMIT');
    if (
      uncompressedSize > SAFE_PREVIEW_LIMITS.ratioMinUncompressedBytes &&
      uncompressedSize / Math.max(compressedSize, 1) > SAFE_PREVIEW_LIMITS.maxCompressionRatio
    ) {
      fail('PREVIEW_LIMIT');
    }
    totalUncompressed += uncompressedSize;
    if (totalUncompressed > SAFE_PREVIEW_LIMITS.maxTotalUncompressedBytes) fail('PREVIEW_LIMIT');
    pos += 46 + nameLen + extraLen + commentLen;
  }
}

/** Streams a ZIP entry with a live decompressed-byte counter to catch forged ZIP headers. */
async function readEntryBounded(
  zip,
  name,
  tracker,
  maxEntryBytes = SAFE_PREVIEW_LIMITS.maxEntryUncompressedBytes,
) {
  const entry = zip.file(name);
  if (!entry) return null;
  const chunks = [];
  let entryBytes = 0;
  await new Promise((resolve, reject) => {
    const stream = entry.nodeStream('nodebuffer');
    stream.on('data', (chunk) => {
      entryBytes += chunk.length;
      tracker.total += chunk.length;
      if (entryBytes > maxEntryBytes || tracker.total > SAFE_PREVIEW_LIMITS.maxTotalUncompressedBytes) {
        stream.destroy();
        reject(Object.assign(new Error('PREVIEW_LIMIT'), { code: 'PREVIEW_LIMIT' }));
        return;
      }
      chunks.push(chunk);
    });
    stream.on('end', resolve);
    stream.on('error', () =>
      reject(Object.assign(new Error('PREVIEW_UNREADABLE'), { code: 'PREVIEW_UNREADABLE' })),
    );
  });
  return Buffer.concat(chunks).toString('utf8');
}

function parseXmlStrict(xml) {
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) fail('PREVIEW_UNREADABLE');
  try {
    return new DOMParser({
      errorHandler: { warning() {}, error() {}, fatalError() {} },
    }).parseFromString(xml, 'text/xml');
  } catch {
    fail('PREVIEW_UNREADABLE');
  }
}

const childElements = (node) => {
  const out = [];
  for (let child = node?.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) out.push(child);
  }
  return out;
};

const collectText = (node, tagName) => {
  let text = '';
  const walk = (n) => {
    for (let child = n?.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1) {
        if (child.localName === tagName) text += child.textContent || '';
        else if (child.localName === 'tab') text += '\t';
        else if (child.localName === 'br' || child.localName === 'cr') text += '\n';
        else walk(child);
      }
    }
  };
  walk(node);
  return text.trim();
};

function makeCollector() {
  const blocks = [];
  let chars = 0;
  let truncated = false;
  const push = (block) => {
    if (truncated || blocks.length >= SAFE_PREVIEW_LIMITS.maxBlocks) {
      truncated = true;
      return false;
    }
    const size =
      block.kind === 'table'
        ? block.rows.reduce((sum, r) => sum + r.reduce((s, c) => s + c.length, 0), 0)
        : (block.text ?? block.title ?? '').length;
    if (chars + size > SAFE_PREVIEW_LIMITS.maxChars) {
      truncated = true;
      return false;
    }
    chars += size;
    blocks.push(block);
    return true;
  };
  return {
    blocks,
    push,
    get truncated() {
      return truncated;
    },
    markTruncated() {
      truncated = true;
    },
  };
}

async function previewDocx(zip, tracker) {
  const xml = await readEntryBounded(zip, 'word/document.xml', tracker);
  if (!xml) fail('PREVIEW_UNREADABLE');
  const doc = parseXmlStrict(xml);
  const body = doc.getElementsByTagNameNS('*', 'body')[0];
  if (!body) fail('PREVIEW_UNREADABLE');
  const out = makeCollector();
  for (const child of childElements(body)) {
    if (child.localName === 'p') {
      const text = collectText(child, 't');
      if (!text) continue;
      const pStyle = child.getElementsByTagNameNS('*', 'pStyle')[0]?.getAttribute('w:val') ?? '';
      const kind = /^Heading/i.test(pStyle) ? 'heading' : 'paragraph';
      if (!out.push({ kind, text })) break;
    } else if (child.localName === 'tbl') {
      const rows = [];
      for (const tr of childElements(child)) {
        if (tr.localName !== 'tr') continue;
        const row = [];
        for (const tc of childElements(tr)) {
          if (tc.localName !== 'tc') continue;
          row.push(collectText(tc, 't'));
          if (row.length >= SAFE_PREVIEW_LIMITS.maxColsPerRow) break;
        }
        if (row.some(Boolean)) rows.push(row);
        if (rows.length >= SAFE_PREVIEW_LIMITS.maxRowsPerSheet) {
          out.markTruncated();
          break;
        }
      }
      if (rows.length && !out.push({ kind: 'table', rows })) break;
    }
  }
  return { kind: 'document', blocks: out.blocks, truncated: out.truncated };
}

async function previewPptx(zip, tracker) {
  const slides = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => Number(a.match(/\d+/)?.[0] ?? 0) - Number(b.match(/\d+/)?.[0] ?? 0));
  if (!slides.length) fail('PREVIEW_UNREADABLE');
  const out = makeCollector();
  if (slides.length > SAFE_PREVIEW_LIMITS.maxSlides) out.markTruncated();
  for (const name of slides.slice(0, SAFE_PREVIEW_LIMITS.maxSlides)) {
    const xml = await readEntryBounded(zip, name, tracker);
    if (!xml) continue;
    const doc = parseXmlStrict(xml);
    const num = name.match(/(\d+)/)?.[1] ?? '';
    if (!out.push({ kind: 'section', title: num })) break;
    const paragraphs = doc.getElementsByTagNameNS('*', 'p');
    for (let i = 0; i < paragraphs.length; i++) {
      const text = collectText(paragraphs[i], 't');
      if (text && !out.push({ kind: 'paragraph', text })) break;
    }
    if (out.truncated) break;
  }
  return { kind: 'slides', blocks: out.blocks, truncated: out.truncated };
}

function colIndexFromRef(ref) {
  const letters = (ref || '').match(/^([A-Z]+)/i)?.[1]?.toUpperCase();
  if (!letters) return -1;
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

async function previewXlsx(zip, tracker) {
  // 1. Parse optional sharedStrings.xml
  const sharedStrings = [];
  const ssXml = await readEntryBounded(zip, 'xl/sharedStrings.xml', tracker);
  if (ssXml) {
    const ssDoc = parseXmlStrict(ssXml);
    const sis = ssDoc.getElementsByTagNameNS('*', 'si');
    for (let i = 0; i < sis.length && i < 100_000; i++) {
      sharedStrings.push(collectText(sis[i], 't'));
    }
  }

  // 2. Discover sheet names & targets from workbook.xml + _rels/workbook.xml.rels
  const wbXml = await readEntryBounded(zip, 'xl/workbook.xml', tracker);
  if (!wbXml) fail('PREVIEW_UNREADABLE');
  const wbDoc = parseXmlStrict(wbXml);
  const relTargets = new Map();
  const relsXml = await readEntryBounded(zip, 'xl/_rels/workbook.xml.rels', tracker);
  if (relsXml) {
    const relsDoc = parseXmlStrict(relsXml);
    const rels = relsDoc.getElementsByTagNameNS('*', 'Relationship');
    for (let i = 0; i < rels.length; i++) {
      const id = rels[i].getAttribute('Id');
      const target = rels[i].getAttribute('Target');
      if (id && target) {
        const clean = target.replace(/^\/+/, '').replace(/^xl\//, '');
        if (!clean.includes('..')) relTargets.set(id, `xl/${clean}`);
      }
    }
  }

  const sheetNodes = wbDoc.getElementsByTagNameNS('*', 'sheet');
  const sheets = [];
  for (let i = 0; i < sheetNodes.length; i++) {
    const title = sheetNodes[i].getAttribute('name') || `Sheet${i + 1}`;
    const rId =
      sheetNodes[i].getAttribute('r:id') ||
      sheetNodes[i].getAttributeNS(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        'id',
      );
    const path = (rId && relTargets.get(rId)) || `xl/worksheets/sheet${i + 1}.xml`;
    sheets.push({ title, path });
  }
  if (!sheets.length) fail('PREVIEW_UNREADABLE');

  const out = makeCollector();
  if (sheets.length > SAFE_PREVIEW_LIMITS.maxSheets) out.markTruncated();

  for (const sheet of sheets.slice(0, SAFE_PREVIEW_LIMITS.maxSheets)) {
    const sheetXml = await readEntryBounded(zip, sheet.path, tracker);
    if (!sheetXml) continue;
    const sheetDoc = parseXmlStrict(sheetXml);
    if (!out.push({ kind: 'section', title: sheet.title })) break;
    const rowNodes = sheetDoc.getElementsByTagNameNS('*', 'row');
    const rows = [];
    for (let r = 0; r < rowNodes.length; r++) {
      if (rows.length >= SAFE_PREVIEW_LIMITS.maxRowsPerSheet) {
        out.markTruncated();
        break;
      }
      const cells = childElements(rowNodes[r]).filter((n) => n.localName === 'c');
      const row = [];
      for (const cell of cells) {
        const ref = cell.getAttribute('r') || '';
        const colIdx = colIndexFromRef(ref);
        const targetCol = colIdx >= 0 ? colIdx : row.length;
        if (targetCol >= SAFE_PREVIEW_LIMITS.maxColsPerRow) {
          out.markTruncated();
          continue;
        }
        const type = cell.getAttribute('t') || '';
        let value = '';
        if (type === 's') {
          const v = cell.getElementsByTagNameNS('*', 'v')[0]?.textContent?.trim() ?? '';
          const idx = Number(v);
          value = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
        } else if (type === 'inlineStr') {
          value = collectText(cell, 't');
        } else if (type === 'b') {
          const v = cell.getElementsByTagNameNS('*', 'v')[0]?.textContent?.trim();
          value = v === '1' ? 'TRUE' : 'FALSE';
        } else {
          value = (cell.getElementsByTagNameNS('*', 'v')[0]?.textContent ?? '').trim();
        }
        while (row.length < targetCol) row.push('');
        row[targetCol] = value.slice(0, 500);
      }
      if (row.some(Boolean)) rows.push(row);
    }
    if (rows.length && !out.push({ kind: 'table', rows })) break;
    if (out.truncated) break;
  }
  return { kind: 'sheet', blocks: out.blocks, truncated: out.truncated };
}

export async function safeFilePreview(bytes, ext) {
  const lower = String(ext || '').toLowerCase();
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

  if (lower in IMAGE_MIME) {
    if (buf.length > SAFE_PREVIEW_LIMITS.maxImageBytes) fail('PREVIEW_LIMIT');
    if (!checkImageMagic(lower, buf)) fail('PREVIEW_UNREADABLE');
    return { kind: 'image', url: `data:${IMAGE_MIME[lower]};base64,${buf.toString('base64')}` };
  }

  if (lower !== '.docx' && lower !== '.pptx' && lower !== '.xlsx') {
    fail('PREVIEW_UNSUPPORTED');
  }
  if (buf.length > SAFE_PREVIEW_LIMITS.maxFileBytes) fail('PREVIEW_LIMIT');

  inspectZipPreFlight(buf);

  let zip;
  try {
    zip = await JSZip.loadAsync(buf, { checkCRC32: false });
  } catch {
    fail('PREVIEW_UNREADABLE');
  }

  const tracker = { total: 0 };
  if (lower === '.docx') return previewDocx(zip, tracker);
  if (lower === '.pptx') return previewPptx(zip, tracker);
  return previewXlsx(zip, tracker);
}
