import {
  IMPORT_COLUMNS,
  IMPORT_CONTRACT_VERSION,
  IMPORT_MAX_BYTES,
  SIMPLE_IMPORT_CONTRACT_VERSION,
  type ImportSheet,
  type RawSpreadsheetRow,
  type RawSpreadsheetSheet,
} from './import-contract';
import {
  ImportWorkbookError,
  children,
  columnNumber,
  local,
  relationships,
  richText,
  single,
  textContent,
  unzip,
  verifyRoot,
  xml,
  type XmlNode,
} from './import-workbook';

const MAX_SHEETS = 20;
const MAX_ROWS_SCANNED = 2500;
const MAX_NONEMPTY_ROWS = 500;
const MAX_COLS = 64;
const MAX_CELLS_PER_SHEET = 32000;
const MAX_CELL_TEXT = 4000;
const MAX_XLS_STREAM_BYTES = 8 * 1024 * 1024;
const MAX_SST_STRINGS = 32000;

const V2_SHEETS = Object.keys(IMPORT_COLUMNS) as ImportSheet[];

export type ExtractedSpreadsheet =
  | { kind: 'v2' }
  | {
      kind: 'simple';
      sourceFormat: 'xlsx' | 'xls' | 'csv';
      isKnownSimpleTemplate: boolean;
      date1904: boolean;
      sheets: RawSpreadsheetSheet[];
    };

function fail(message: string): never {
  throw new ImportWorkbookError(message);
}

/** Windows-1252 single-byte table for 0x80..0x9F so French/West-African CSVs & BIFF8 decode cleanly. */
const CP1252_EXTRA: Record<number, number> = {
  0x80: 0x20ac,
  0x82: 0x201a,
  0x83: 0x0192,
  0x84: 0x201e,
  0x85: 0x2026,
  0x86: 0x2020,
  0x87: 0x2021,
  0x88: 0x02c6,
  0x89: 0x2030,
  0x8a: 0x0160,
  0x8b: 0x2039,
  0x8c: 0x0152,
  0x8e: 0x017d,
  0x91: 0x2018,
  0x92: 0x2019,
  0x93: 0x201c,
  0x94: 0x201d,
  0x95: 0x2022,
  0x96: 0x2013,
  0x97: 0x2014,
  0x98: 0x02dc,
  0x99: 0x2122,
  0x9a: 0x0161,
  0x9b: 0x203a,
  0x9c: 0x0153,
  0x9e: 0x017e,
  0x9f: 0x0178,
};

function decodeCp1252(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    out += String.fromCharCode(CP1252_EXTRA[b] ?? b);
  }
  return out;
}

function sanitizeCellValue(value: string | number | boolean | null | undefined): string | number | boolean | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  const trimmed = value.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  if (!trimmed.trim()) return null;
  return trimmed.length > MAX_CELL_TEXT ? trimmed.slice(0, MAX_CELL_TEXT) : trimmed;
}

function finalizeRow(
  rowNumber: number,
  cells: Array<string | number | boolean | null>,
): RawSpreadsheetRow | null {
  let lastNonEmpty = -1;
  const cleaned: Array<string | number | boolean | null> = [];
  for (let i = 0; i < Math.min(cells.length, MAX_COLS); i++) {
    const v = sanitizeCellValue(cells[i]);
    cleaned.push(v);
    if (v !== null) lastNonEmpty = i;
  }
  if (lastNonEmpty < 0) return null;
  return { rowNumber, values: cleaned.slice(0, lastNonEmpty + 1) };
}

/**
 * Inspect an uploaded `.xlsx`, `.xls`, or `.csv` file.
 * Routes known `abonten-sites-v2` (or explicit v1) workbooks to the strict v2 parser,
 * and safely extracts bounded raw sheets for `abonten-sites-simple-v1`.
 */
export function extractSpreadsheet(buffer: Buffer, fileName: string): ExtractedSpreadsheet {
  if (!buffer.length || buffer.length > IMPORT_MAX_BYTES)
    fail('Choose a nonempty .xlsx, .xls, or .csv spreadsheet up to 5 MiB.');
  const ext = fileName.toLowerCase().split('.').pop() ?? '';
  if (ext === 'csv') return extractCsv(buffer);
  if (ext === 'xls') return extractXls(buffer);
  if (ext === 'xlsx') return extractXlsx(buffer);
  fail('Unsupported spreadsheet format. Upload an .xlsx, .xls, or .csv file.');
}

/* -------------------------------------------------------------------------- */
/*                                    XLSX                                    */
/* -------------------------------------------------------------------------- */

function extractXlsx(buffer: Buffer): ExtractedSpreadsheet {
  const entries = unzip(buffer);
  for (const [name, data] of entries) {
    if (name.endsWith('.xml') && /<!DOCTYPE|<!ENTITY/i.test(data.toString('utf8')))
      fail('XML entities are not accepted.');
  }
  const contentTypes = xml(entries.get('[Content_Types].xml'));
  if (
    local(contentTypes) !== 'Types' ||
    !contentTypes.children.some(
      (entry) =>
        entry.attrs.ContentType ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml',
    ) ||
    contentTypes.children.some((entry) =>
      /macroEnabled|vbaProject|oleObject|activeX/i.test(entry.attrs.ContentType ?? ''),
    )
  ) {
    fail('Only ordinary XLSX workbooks without macros are accepted.');
  }

  let contractProp: string | undefined;
  const custom = entries.get('docProps/custom.xml');
  if (custom) {
    const values = xml(custom).children.filter((n) => n.attrs.name === 'AbontenImportContract');
    if (values.length === 1) contractProp = textContent(values[0]).trim();
    else if (values.length > 1) fail('Duplicate AbontenImportContract property.');
  }

  const book = xml(entries.get('xl/workbook.xml'));
  verifyRoot(book, 'workbook');
  const dateBasis = single(book, 'workbookPr')?.attrs.date1904 ?? '0';
  const date1904 = ['1', 'true'].includes(dateBasis);

  const relations = relationships(entries);
  const sheetList = single(book, 'sheets');
  if (!sheetList) fail('Workbook worksheets are missing.');

  const sheetDefs: Array<{ name: string; path: string }> = [];
  const seenNames = new Set<string>();
  for (const sheet of children(sheetList, 'sheet')) {
    const name = sheet.attrs.name?.trim();
    const id = sheet.attrs['r:id'];
    if (!name || !id) continue;
    const key = name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    const path = relations.get(id);
    if (!path) continue;
    sheetDefs.push({ name, path });
  }

  // Detect v2 (or explicit v1) workbook so it stays on the exact strict v2 pipeline.
  if (
    contractProp &&
    contractProp !== SIMPLE_IMPORT_CONTRACT_VERSION &&
    (contractProp === IMPORT_CONTRACT_VERSION || /^abonten-sites-v/i.test(contractProp))
  ) {
    return { kind: 'v2' };
  }
  const exactNames = new Set(sheetDefs.map((s) => s.name));
  if (
    contractProp !== SIMPLE_IMPORT_CONTRACT_VERSION &&
    V2_SHEETS.every((required) => exactNames.has(required))
  ) {
    return { kind: 'v2' };
  }

  let shared: string[] = [];
  if (entries.has('xl/sharedStrings.xml')) {
    const strings = xml(entries.get('xl/sharedStrings.xml'));
    verifyRoot(strings, 'sst');
    shared = children(strings, 'si').map(richText);
    if (shared.length > MAX_SST_STRINGS) fail('Shared-string limits exceeded.');
  }

  const sheets: RawSpreadsheetSheet[] = [];
  for (const def of sheetDefs.slice(0, MAX_SHEETS)) {
    const bytes = entries.get(def.path);
    if (!bytes) continue;
    const node = xml(bytes);
    verifyRoot(node, 'worksheet');
    const rows = readRawXlsxSheet(node, shared);
    sheets.push({ name: def.name, rows });
  }
  if (!sheets.length) fail('No readable worksheets were found in this workbook.');

  return {
    kind: 'simple',
    sourceFormat: 'xlsx',
    isKnownSimpleTemplate: contractProp === SIMPLE_IMPORT_CONTRACT_VERSION,
    date1904,
    sheets,
  };
}

function readRawXlsxSheet(node: XmlNode, shared: string[]): RawSpreadsheetRow[] {
  const data = single(node, 'sheetData');
  if (!data) return [];
  const result: RawSpreadsheetRow[] = [];
  let scanned = 0;
  let cellCount = 0;
  let nextRowNum = 1;

  for (const r of children(data, 'row')) {
    if (++scanned > MAX_ROWS_SCANNED) break;
    const rowNum = r.attrs.r ? Number(r.attrs.r) : nextRowNum;
    if (!Number.isInteger(rowNum) || rowNum < 1) continue;
    nextRowNum = rowNum + 1;

    const cells: Array<string | number | boolean | null> = [];
    let nextColIdx = 0;
    for (const c of children(r, 'c')) {
      if (++cellCount > MAX_CELLS_PER_SHEET) fail('Too many worksheet cells. Reduce the file size.');
      let colIdx = nextColIdx;
      if (c.attrs.r) {
        const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(c.attrs.r);
        if (ref) colIdx = columnNumber(ref[1]) - 1;
      }
      nextColIdx = colIdx + 1;
      if (colIdx < 0 || colIdx >= MAX_COLS) continue;
      while (cells.length <= colIdx) cells.push(null);

      const t = c.attrs.t ?? 'n';
      const v = single(c, 'v');
      const inline = single(c, 'is');
      let value: string | number | boolean | null = null;
      if (t === 's') {
        const idx = Number(v?.text);
        if (v && /^\d+$/.test(v.text) && idx >= 0 && idx < shared.length) value = shared[idx];
      } else if (t === 'inlineStr') {
        value = inline ? richText(inline) : null;
      } else if (t === 'str' || t === 'd') {
        value = v?.text ?? null;
      } else if (t === 'b') {
        if (v && (v.text === '0' || v.text === '1')) value = v.text === '1';
      } else if (t === 'n') {
        if (v && v.text !== '') {
          const n = Number(v.text);
          if (Number.isFinite(n)) value = n;
        }
      }
      cells[colIdx] = sanitizeCellValue(value);
    }

    const row = finalizeRow(rowNum, cells);
    if (row) {
      result.push(row);
      if (result.length >= MAX_NONEMPTY_ROWS) break;
    }
  }
  return result.sort((a, b) => a.rowNumber - b.rowNumber);
}

/* -------------------------------------------------------------------------- */
/*                                    CSV                                     */
/* -------------------------------------------------------------------------- */

function detectCsvDelimiter(text: string): string {
  const sampleLines: string[] = [];
  let inQuotes = false;
  let line = '';
  for (let i = 0; i < text.length && sampleLines.length < 12; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        line += '""';
        i++;
      } else {
        inQuotes = !inQuotes;
        line += ch;
      }
    } else if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (line.trim()) sampleLines.push(line);
      line = '';
    } else {
      line += ch;
    }
  }
  if (line.trim() && sampleLines.length < 12) sampleLines.push(line);

  const candidates = [',', ';', '\t'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = sampleLines.map((l) => {
      let q = false;
      let count = 0;
      for (let i = 0; i < l.length; i++) {
        if (l[i] === '"') {
          if (q && l[i + 1] === '"') i++;
          else q = !q;
        } else if (!q && l[i] === delim) {
          count++;
        }
      }
      return count;
    });
    const nonZero = counts.filter((c) => c > 0);
    if (!nonZero.length) continue;
    const median = [...nonZero].sort((a, b) => a - b)[Math.floor(nonZero.length / 2)];
    const consistent = nonZero.filter((c) => c === median).length;
    const score = consistent * 100 + median;
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

function extractCsv(buffer: Buffer): ExtractedSpreadsheet {
  // Reject obvious binary files masquerading as CSV.
  const probeLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < probeLen; i++) {
    if (buffer[i] === 0) fail('This CSV file appears to be binary or unsupported. Save as UTF-8 CSV.');
  }

  let text: string;
  const hasUtf8Bom =
    buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  const slice = hasUtf8Bom ? buffer.subarray(3) : buffer;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(slice);
  } catch {
    text = decodeCp1252(slice);
  }

  const delimiter = detectCsvDelimiter(text);
  const rows: RawSpreadsheetRow[] = [];
  let rowNumber = 1;
  let current: Array<string | null> = [];
  let field = '';
  let inQuotes = false;
  let fieldStarted = false;
  let cellCount = 0;

  const pushRow = () => {
    if (current.length === 0 && !fieldStarted) {
      rowNumber++;
      return;
    }
    current.push(field);
    cellCount += current.length;
    if (cellCount > MAX_CELLS_PER_SHEET) fail('Too many CSV cells. Split into a smaller file.');
    const finalized = finalizeRow(rowNumber, current);
    if (finalized && rows.length < MAX_NONEMPTY_ROWS) rows.push(finalized);
    rowNumber++;
    current = [];
    field = '';
    fieldStarted = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          if (field.length < MAX_CELL_TEXT) field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else if (field.length < MAX_CELL_TEXT) {
        field += ch;
      }
    } else if (ch === '"' && !fieldStarted) {
      inQuotes = true;
      fieldStarted = true;
    } else if (ch === delimiter) {
      if (current.length < MAX_COLS) current.push(field);
      field = '';
      fieldStarted = false;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushRow();
      if (rowNumber > MAX_ROWS_SCANNED || rows.length >= MAX_NONEMPTY_ROWS) break;
    } else {
      fieldStarted = true;
      if (field.length < MAX_CELL_TEXT) field += ch;
    }
  }
  if ((fieldStarted || current.length > 0) && rows.length < MAX_NONEMPTY_ROWS) {
    pushRow();
  }

  return {
    kind: 'simple',
    sourceFormat: 'csv',
    isKnownSimpleTemplate: false,
    date1904: false,
    sheets: [{ name: 'CSV', rows }],
  };
}

/* -------------------------------------------------------------------------- */
/*                           XLS (CFBF / BIFF8)                               */
/* -------------------------------------------------------------------------- */

const CFBF_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;

function readCfbfWorkbookStream(buffer: Buffer): Buffer {
  if (buffer.length < 512 || !buffer.subarray(0, 8).equals(CFBF_MAGIC)) {
    fail('Invalid .xls file. Save as .xls (Excel 97-2003), .xlsx, or .csv and retry.');
  }
  const sectorShift = buffer.readUInt16LE(30);
  const miniSectorShift = buffer.readUInt16LE(32);
  if (sectorShift !== 9 && sectorShift !== 12) fail('Unsupported .xls sector size.');
  if (miniSectorShift < 4 || miniSectorShift > sectorShift) fail('Unsupported .xls mini-sector size.');
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const maxSector = Math.floor((buffer.length - sectorSize) / sectorSize);
  if (maxSector < 1) fail('Truncated .xls file.');

  const numFatSectors = buffer.readUInt32LE(44);
  const firstDirSector = buffer.readUInt32LE(48);
  const miniStreamCutoff = buffer.readUInt32LE(56) || 4096;
  const firstMiniFatSector = buffer.readUInt32LE(60);
  const numMiniFatSectors = buffer.readUInt32LE(64);
  const firstDifatSector = buffer.readUInt32LE(68);
  const numDifatSectors = buffer.readUInt32LE(72);

  if (numFatSectors > 4096 || numDifatSectors > 512 || numMiniFatSectors > 2048)
    fail('Oversized .xls allocation table.');

  const sectorOffset = (sec: number) => (sec + 1) * sectorSize;
  const readSector = (sec: number): Buffer => {
    const off = sectorOffset(sec);
    if (sec < 0 || off < sectorSize || off + sectorSize > buffer.length)
      fail('Corrupt .xls sector reference.');
    return buffer.subarray(off, off + sectorSize);
  };

  // Collect FAT sector IDs from header DIFAT (109 entries) + optional DIFAT chain.
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
    const sec = buffer.readUInt32LE(76 + i * 4);
    if (sec === FREESECT || sec === ENDOFCHAIN) break;
    fatSectorIds.push(sec);
  }
  let difatSec = firstDifatSector;
  const visitedDifat = new Set<number>();
  for (let d = 0; d < numDifatSectors && difatSec !== ENDOFCHAIN && difatSec !== FREESECT; d++) {
    if (visitedDifat.has(difatSec)) fail('Corrupt .xls DIFAT loop.');
    visitedDifat.add(difatSec);
    const data = readSector(difatSec);
    const entriesPerSector = sectorSize / 4 - 1;
    for (let i = 0; i < entriesPerSector && fatSectorIds.length < numFatSectors; i++) {
      const sec = data.readUInt32LE(i * 4);
      if (sec === FREESECT || sec === ENDOFCHAIN) break;
      fatSectorIds.push(sec);
    }
    difatSec = data.readUInt32LE(entriesPerSector * 4);
  }

  // Assemble FAT.
  const intsPerSector = sectorSize / 4;
  const fat = new Uint32Array(fatSectorIds.length * intsPerSector);
  for (let i = 0; i < fatSectorIds.length; i++) {
    const secBuf = readSector(fatSectorIds[i]);
    for (let j = 0; j < intsPerSector; j++) {
      fat[i * intsPerSector + j] = secBuf.readUInt32LE(j * 4);
    }
  }

  const readChain = (startSector: number, expectedLength?: number): Buffer => {
    const chunks: Buffer[] = [];
    const visited = new Set<number>();
    let sec = startSector;
    let total = 0;
    while (sec !== ENDOFCHAIN && sec !== FREESECT) {
      if (visited.has(sec) || sec >= fat.length) fail('Corrupt .xls sector chain.');
      visited.add(sec);
      const chunk = readSector(sec);
      chunks.push(chunk);
      total += chunk.length;
      if (total > MAX_XLS_STREAM_BYTES) fail('Oversized .xls stream.');
      if (expectedLength !== undefined && total >= expectedLength) break;
      sec = fat[sec];
    }
    const combined = Buffer.concat(chunks);
    return expectedLength !== undefined ? combined.subarray(0, expectedLength) : combined;
  };

  // Read directory entries (128 bytes each).
  const dirBuf = readChain(firstDirSector);
  const entryCount = Math.min(Math.floor(dirBuf.length / 128), 512);
  let rootStart = ENDOFCHAIN;
  let rootSize = 0;
  let workbookEntry: { start: number; size: number } | undefined;

  for (let i = 0; i < entryCount; i++) {
    const base = i * 128;
    const objType = dirBuf[base + 66];
    if (objType === 0) continue;
    const nameByteLen = Math.min(dirBuf.readUInt16LE(base + 64), 64);
    const rawName =
      nameByteLen >= 2 ? dirBuf.subarray(base, base + nameByteLen - 2).toString('utf16le') : '';
    const nameLower = rawName.trim().toLowerCase();
    if (nameLower === 'vba' || nameLower === '_vba_project_cur' || nameLower === 'macros') {
      fail('Macro-enabled .xls workbooks are not accepted. Remove macros and retry.');
    }
    const startSec = dirBuf.readUInt32LE(base + 116);
    const sizeLow = dirBuf.readUInt32LE(base + 120);
    const sizeHigh = sectorShift === 12 ? dirBuf.readUInt32LE(base + 124) : 0;
    const size = sizeHigh ? MAX_XLS_STREAM_BYTES + 1 : sizeLow;

    if (objType === 5) {
      rootStart = startSec;
      rootSize = size;
    } else if (objType === 2 && (nameLower === 'workbook' || nameLower === 'book')) {
      workbookEntry = { start: startSec, size };
    }
  }

  if (!workbookEntry) fail('No Excel workbook stream was found inside this .xls file.');
  if (workbookEntry.size <= 0 || workbookEntry.size > MAX_XLS_STREAM_BYTES)
    fail('Workbook stream inside .xls file is empty or oversized.');

  if (workbookEntry.size >= miniStreamCutoff) {
    return readChain(workbookEntry.start, workbookEntry.size);
  }

  // Mini-stream read for small .xls workbooks (< 4096 bytes).
  if (rootStart === ENDOFCHAIN || firstMiniFatSector === ENDOFCHAIN)
    fail('Corrupt .xls mini-stream.');
  const miniStream = readChain(rootStart, rootSize);
  const miniFatBuf = readChain(firstMiniFatSector, numMiniFatSectors * sectorSize);
  const miniFatLen = Math.floor(miniFatBuf.length / 4);
  const miniFat = new Uint32Array(miniFatLen);
  for (let i = 0; i < miniFatLen; i++) miniFat[i] = miniFatBuf.readUInt32LE(i * 4);

  const chunks: Buffer[] = [];
  const visited = new Set<number>();
  let sec = workbookEntry.start;
  let total = 0;
  while (sec !== ENDOFCHAIN && sec !== FREESECT && total < workbookEntry.size) {
    if (visited.has(sec) || sec >= miniFat.length) fail('Corrupt .xls mini-sector chain.');
    visited.add(sec);
    const off = sec * miniSectorSize;
    if (off + miniSectorSize > miniStream.length) fail('Corrupt .xls mini-sector offset.');
    chunks.push(miniStream.subarray(off, off + miniSectorSize));
    total += miniSectorSize;
    sec = miniFat[sec];
  }
  return Buffer.concat(chunks).subarray(0, workbookEntry.size);
}

function decodeRk(rk: number): number {
  const div100 = (rk & 1) !== 0;
  const isInt = (rk & 2) !== 0;
  let value: number;
  if (isInt) {
    value = rk >> 2;
  } else {
    const tmp = Buffer.alloc(8);
    tmp.writeUInt32LE((rk & 0xfffffffc) >>> 0, 4);
    value = tmp.readDoubleLE(0);
  }
  return div100 ? value / 100 : value;
}

interface BiffCursor {
  chunks: Buffer[];
  chunkIdx: number;
  offset: number;
}

function biffReadBytes(cur: BiffCursor, count: number): Buffer {
  const out = Buffer.alloc(count);
  let written = 0;
  while (written < count) {
    if (cur.chunkIdx >= cur.chunks.length) fail('Unexpected end of .xls string table.');
    const chunk = cur.chunks[cur.chunkIdx];
    const avail = chunk.length - cur.offset;
    if (avail <= 0) {
      cur.chunkIdx++;
      cur.offset = 0;
      continue;
    }
    const take = Math.min(avail, count - written);
    chunk.copy(out, written, cur.offset, cur.offset + take);
    cur.offset += take;
    written += take;
  }
  return out;
}

function biffSkipBytes(cur: BiffCursor, count: number): void {
  let rem = count;
  while (rem > 0) {
    if (cur.chunkIdx >= cur.chunks.length) fail('Unexpected end of .xls record.');
    const chunk = cur.chunks[cur.chunkIdx];
    const avail = chunk.length - cur.offset;
    if (avail <= 0) {
      cur.chunkIdx++;
      cur.offset = 0;
      continue;
    }
    const take = Math.min(avail, rem);
    cur.offset += take;
    rem -= take;
  }
}

function readBiff8String(cur: BiffCursor, shortLen = false): string {
  const lenBytes = biffReadBytes(cur, shortLen ? 1 : 2);
  const charCount = shortLen ? lenBytes[0] : lenBytes.readUInt16LE(0);
  const flags = biffReadBytes(cur, 1)[0];
  let highByte = (flags & 0x01) !== 0;
  const hasExt = (flags & 0x04) !== 0;
  const hasRich = (flags & 0x08) !== 0;

  let richRuns = 0;
  if (hasRich) richRuns = biffReadBytes(cur, 2).readUInt16LE(0);
  let extSize = 0;
  if (hasExt) extSize = biffReadBytes(cur, 4).readUInt32LE(0);

  let result = '';
  let charsRemaining = charCount;
  while (charsRemaining > 0) {
    if (cur.chunkIdx >= cur.chunks.length) fail('Truncated .xls string.');
    const chunk = cur.chunks[cur.chunkIdx];
    if (cur.offset >= chunk.length) {
      // BIFF8 inserts a 1-byte compression flag at the beginning of each CONTINUE chunk mid-string.
      cur.chunkIdx++;
      cur.offset = 0;
      if (cur.chunkIdx >= cur.chunks.length) fail('Truncated .xls continued string.');
      const nextChunk = cur.chunks[cur.chunkIdx];
      if (nextChunk.length < 1) fail('Empty .xls continuation record.');
      highByte = (nextChunk[0] & 0x01) !== 0;
      cur.offset = 1;
      continue;
    }
    const bytesPerChar = highByte ? 2 : 1;
    const availChars = Math.floor((chunk.length - cur.offset) / bytesPerChar);
    if (availChars <= 0) {
      cur.chunkIdx++;
      cur.offset = 0;
      continue;
    }
    const takeChars = Math.min(availChars, charsRemaining);
    const slice = chunk.subarray(cur.offset, cur.offset + takeChars * bytesPerChar);
    if (result.length < MAX_CELL_TEXT) {
      const piece = highByte ? slice.toString('utf16le') : decodeCp1252(slice);
      result += piece.slice(0, MAX_CELL_TEXT - result.length);
    }
    cur.offset += takeChars * bytesPerChar;
    charsRemaining -= takeChars;
  }

  if (richRuns > 0) biffSkipBytes(cur, richRuns * 4);
  if (extSize > 0) biffSkipBytes(cur, extSize);
  return result;
}

interface BiffRecord {
  type: number;
  data: Buffer;
  nextOffset: number;
}

function readBiffRecord(stream: Buffer, offset: number): BiffRecord | null {
  if (offset + 4 > stream.length) return null;
  const type = stream.readUInt16LE(offset);
  const len = stream.readUInt16LE(offset + 2);
  const end = offset + 4 + len;
  if (end > stream.length) fail('Truncated .xls BIFF record.');
  return { type, data: stream.subarray(offset + 4, end), nextOffset: end };
}

function extractXls(buffer: Buffer): ExtractedSpreadsheet {
  const stream = readCfbfWorkbookStream(buffer);

  // Workbook globals pass.
  let date1904 = false;
  let isBiff8 = true;
  const boundSheets: Array<{ offset: number; name: string }> = [];
  const sst: string[] = [];

  const first = readBiffRecord(stream, 0);
  if (!first || first.type !== 0x0809 || first.data.length < 4)
    fail('Invalid .xls workbook header (BIFF8 required).');
  const biffVersion = first.data.readUInt16LE(0);
  if (biffVersion !== 0x0600) isBiff8 = false;
  let offset = first.nextOffset;

  while (offset < stream.length) {
    const rec = readBiffRecord(stream, offset);
    if (!rec) break;
    offset = rec.nextOffset;

    if (rec.type === 0x000a) break; // EOF of workbook globals
    if (rec.type === 0x002f) {
      fail('Password-protected .xls files are not supported. Save an unprotected copy and retry.');
    }
    if (rec.type === 0x0022 && rec.data.length >= 2) {
      date1904 = rec.data.readUInt16LE(0) === 1;
    } else if (rec.type === 0x0085 && rec.data.length >= 8) {
      const sheetOffset = rec.data.readUInt32LE(0);
      const sheetType = rec.data[5];
      if (sheetType === 0x40) fail('Macro sheets in .xls files are not accepted.');
      if (sheetType !== 0x00) continue; // Skip chart/VB sheets
      let name: string;
      if (isBiff8) {
        name = readBiff8String({ chunks: [rec.data.subarray(6)], chunkIdx: 0, offset: 0 }, true);
      } else {
        const len = rec.data[6];
        name = decodeCp1252(rec.data.subarray(7, Math.min(rec.data.length, 7 + len)));
      }
      if (boundSheets.length < MAX_SHEETS) {
        boundSheets.push({ offset: sheetOffset, name: name.trim() || `Sheet${boundSheets.length + 1}` });
      }
    } else if (rec.type === 0x00fc && rec.data.length >= 8) {
      const chunks: Buffer[] = [rec.data];
      while (offset < stream.length) {
        const peek = readBiffRecord(stream, offset);
        if (!peek || peek.type !== 0x003c) break;
        chunks.push(peek.data);
        offset = peek.nextOffset;
      }
      const uniqueCount = Math.min(rec.data.readUInt32LE(4), MAX_SST_STRINGS);
      const cur: BiffCursor = { chunks, chunkIdx: 0, offset: 8 };
      for (let i = 0; i < uniqueCount; i++) {
        sst.push(readBiff8String(cur, false));
      }
    }
  }

  if (!boundSheets.length) fail('No readable worksheets were found in this .xls file.');

  const sheets: RawSpreadsheetSheet[] = [];
  for (const sheet of boundSheets) {
    if (sheet.offset >= stream.length) continue;
    let pos = sheet.offset;
    const bof = readBiffRecord(stream, pos);
    if (!bof || bof.type !== 0x0809) continue;
    pos = bof.nextOffset;

    const rowMap = new Map<number, Array<string | number | boolean | null>>();
    let cellCount = 0;
    let pendingFormula: { row: number; col: number } | null = null;

    const setCell = (row: number, col: number, val: string | number | boolean | null) => {
      if (row < 0 || row >= MAX_ROWS_SCANNED || col < 0 || col >= MAX_COLS) return;
      const sanitized = sanitizeCellValue(val);
      if (sanitized === null) return;
      if (++cellCount > MAX_CELLS_PER_SHEET)
        fail('Too many worksheet cells in .xls file. Reduce the file size.');
      let arr = rowMap.get(row);
      if (!arr) {
        if (rowMap.size >= MAX_NONEMPTY_ROWS) return;
        arr = [];
        rowMap.set(row, arr);
      }
      while (arr.length <= col) arr.push(null);
      arr[col] = sanitized;
    };

    while (pos < stream.length) {
      const rec = readBiffRecord(stream, pos);
      if (!rec) break;
      pos = rec.nextOffset;
      if (rec.type === 0x000a) break; // EOF

      if (rec.type === 0x0207 && pendingFormula) {
        // Cached string value for immediately preceding FORMULA record.
        const str = isBiff8
          ? readBiff8String({ chunks: [rec.data], chunkIdx: 0, offset: 0 }, false)
          : decodeCp1252(rec.data.subarray(2, Math.min(rec.data.length, 2 + rec.data.readUInt16LE(0))));
        setCell(pendingFormula.row, pendingFormula.col, str);
        pendingFormula = null;
        continue;
      }
      pendingFormula = null;

      if (rec.type === 0x00fd && rec.data.length >= 10) {
        // LABELSST
        const row = rec.data.readUInt16LE(0);
        const col = rec.data.readUInt16LE(2);
        const idx = rec.data.readUInt32LE(6);
        if (idx < sst.length) setCell(row, col, sst[idx]);
      } else if ((rec.type === 0x0204 || rec.type === 0x00d6) && rec.data.length >= 8) {
        // LABEL / RSTRING
        const row = rec.data.readUInt16LE(0);
        const col = rec.data.readUInt16LE(2);
        const str = isBiff8
          ? readBiff8String({ chunks: [rec.data.subarray(6)], chunkIdx: 0, offset: 0 }, false)
          : decodeCp1252(
              rec.data.subarray(8, Math.min(rec.data.length, 8 + rec.data.readUInt16LE(6))),
            );
        setCell(row, col, str);
      } else if (rec.type === 0x0203 && rec.data.length >= 14) {
        // NUMBER
        setCell(rec.data.readUInt16LE(0), rec.data.readUInt16LE(2), rec.data.readDoubleLE(6));
      } else if (rec.type === 0x027e && rec.data.length >= 10) {
        // RK
        setCell(
          rec.data.readUInt16LE(0),
          rec.data.readUInt16LE(2),
          decodeRk(rec.data.readUInt32LE(6)),
        );
      } else if (rec.type === 0x00bd && rec.data.length >= 6) {
        // MULRK
        const row = rec.data.readUInt16LE(0);
        const colFirst = rec.data.readUInt16LE(2);
        const colLast = rec.data.readUInt16LE(rec.data.length - 2);
        for (let col = colFirst; col <= colLast; col++) {
          const rkOff = 4 + (col - colFirst) * 6 + 2;
          if (rkOff + 4 > rec.data.length - 2) break;
          setCell(row, col, decodeRk(rec.data.readUInt32LE(rkOff)));
        }
      } else if (rec.type === 0x0205 && rec.data.length >= 8) {
        // BOOLERR
        const isErr = rec.data[7] !== 0;
        if (!isErr) setCell(rec.data.readUInt16LE(0), rec.data.readUInt16LE(2), rec.data[6] !== 0);
      } else if (rec.type === 0x0006 && rec.data.length >= 14) {
        // FORMULA cached value
        const row = rec.data.readUInt16LE(0);
        const col = rec.data.readUInt16LE(2);
        if (rec.data.readUInt16LE(12) === 0xffff) {
          const kind = rec.data[6];
          if (kind === 0x00) pendingFormula = { row, col };
          else if (kind === 0x01) setCell(row, col, rec.data[8] !== 0);
        } else {
          setCell(row, col, rec.data.readDoubleLE(6));
        }
      }
    }

    const rows: RawSpreadsheetRow[] = [];
    for (const [zeroRow, cells] of [...rowMap.entries()].sort((a, b) => a[0] - b[0])) {
      const finalized = finalizeRow(zeroRow + 1, cells);
      if (finalized) rows.push(finalized);
    }
    sheets.push({ name: sheet.name, rows });
  }

  return {
    kind: 'simple',
    sourceFormat: 'xls',
    isKnownSimpleTemplate: false,
    date1904,
    sheets,
  };
}
