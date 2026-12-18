import { createHash } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { posix } from 'node:path';
import { plainToInstance } from 'class-transformer';
import { validateSync, type ValidationError } from 'class-validator';
import { CreateFaceDto, CreateRateCardDto, CreateSiteDto } from '../dto/inventory.dto';
import { plausibilityProblems } from '../inventory-validation';
import { findMarket } from '../../common/supported-markets';
import {
  IMPORT_COLUMNS,
  IMPORT_CONTRACT_VERSION,
  IMPORT_MAX_BYTES,
  IMPORT_MAX_CHILD_ROWS,
  IMPORT_MAX_ISSUES,
  IMPORT_MAX_SITES,
  IMPORT_MEDIA_KINDS,
  normalizeImportKey,
  safeImportFileName,
  type ImportIssue,
  type ImportMedia,
  type ImportSheet,
  type ImportSite,
  type ParsedImport,
} from './import-contract';

export class ImportWorkbookError extends Error {}
const fail = (message: string): never => {
  throw new ImportWorkbookError(message);
};
const SHEETS = Object.keys(IMPORT_COLUMNS) as ImportSheet[];
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const NUMBER_FIELDS = new Set([
  'latitude',
  'longitude',
  'width',
  'height',
  'area',
  'orientationDeg',
  'viewingDistance',
  'elevation',
  'bleedMm',
  'pixelWidth',
  'pixelHeight',
  'spotLengthSeconds',
  'loopLengthSeconds',
  'spotsPerLoop',
  'rates.perDay',
  'rates.perWeek',
  'rates.perMonth',
  'minBookingDays',
]);
const DATE_FIELDS = new Set([
  'structureProvenance.collectedAt',
  'permitExpiresAt',
  'effectiveFrom',
  'effectiveTo',
  'capturedAt',
]);
const BOOL_FIELDS = new Set(['bookable', 'proofOfPlay']);
const TYPES = ['billboard', 'unipole', 'gantry', 'building_wrap', 'spectacular', 'other'];
const LIGHTS = ['none', 'front_lit', 'back_lit', 'edge_lit', 'led'];

// Import-only preparation rules. They do not alter the legacy registration or
// publication services, and deliberately import no newer inventory policy module.
const IMPORT_FORMATS = [
  'static',
  'digital_led',
  '3d',
  'tri_vision',
  'mural',
  'transit',
  'street_furniture',
];
const IMPORT_CURRENCIES = ['NGN', 'GHS', 'XAF', 'XOF', 'USD', 'EUR'];
export function importDimensionProblems(input: {
  width: number;
  height: number;
  area?: number;
}): string[] {
  const issues: string[] = [];
  for (const field of ['width', 'height'] as const)
    if (!Number.isFinite(input[field]) || input[field] <= 0)
      issues.push(`${field} must be finite and greater than zero`);
  if (issues.length) return issues;
  const computed = input.width * input.height;
  if (!Number.isFinite(computed)) issues.push('dimensions exceed the supported range');
  if (
    input.area !== undefined &&
    (!Number.isFinite(input.area) || Math.abs(input.area - computed) > Math.max(1, computed) * 1e-8)
  )
    issues.push('area must equal width × height in the recorded units');
  return issues;
}
export function importDigitalProblems(face: CreateFaceDto): string[] {
  const issues: string[] = [];
  for (const field of ['pixelWidth', 'pixelHeight', 'spotsPerLoop'] as const)
    if (face[field] !== undefined && (!Number.isInteger(face[field]) || face[field]! < 1))
      issues.push(`${field} must be a positive whole number`);
  for (const field of ['spotLengthSeconds', 'loopLengthSeconds'] as const)
    if (face[field] !== undefined && (!Number.isFinite(face[field]) || face[field]! <= 0))
      issues.push(`${field} must be finite and greater than zero`);
  if (face.spotLengthSeconds != null && face.loopLengthSeconds != null) {
    if (face.spotLengthSeconds > face.loopLengthSeconds)
      issues.push('spot length exceeds loop length');
    if (
      face.spotsPerLoop != null &&
      face.spotLengthSeconds * face.spotsPerLoop > face.loopLengthSeconds + 1e-8
    )
      issues.push('recorded spots exceed loop capacity');
  }
  return issues;
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
/** Bounded in-memory ZIP reader based on the existing brief parser; never extracts paths. */
export function unzip(buffer: Buffer): Map<string, Buffer> {
  if (!buffer.length || buffer.length > IMPORT_MAX_BYTES)
    fail('Use a nonempty XLSX workbook up to 5 MiB.');
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65557); i--) {
    if (
      buffer.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + buffer.readUInt16LE(i + 20) === buffer.length
    ) {
      end = i;
      break;
    }
  }
  if (end < 0) fail('Invalid XLSX archive.');
  const count = buffer.readUInt16LE(end + 10),
    size = buffer.readUInt32LE(end + 12),
    offset = buffer.readUInt32LE(end + 16);
  if (
    buffer.readUInt16LE(end + 4) ||
    buffer.readUInt16LE(end + 6) ||
    count !== buffer.readUInt16LE(end + 8) ||
    count > 200 ||
    offset + size !== end
  )
    fail('Unsupported or oversized XLSX archive.');
  const result = new Map<string, Buffer>(),
    folded = new Set<string>(),
    ranges: Array<[number, number]> = [];
  let cursor = offset,
    total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50)
      fail('Malformed XLSX directory.');
    const flags = buffer.readUInt16LE(cursor + 8),
      compression = buffer.readUInt16LE(cursor + 10),
      crc = buffer.readUInt32LE(cursor + 16),
      packed = buffer.readUInt32LE(cursor + 20),
      expanded = buffer.readUInt32LE(cursor + 24),
      nl = buffer.readUInt16LE(cursor + 28),
      extra = buffer.readUInt16LE(cursor + 30),
      comment = buffer.readUInt16LE(cursor + 32),
      local = buffer.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nl + extra + comment;
    if (next > end) fail('Malformed XLSX entry.');
    const name = buffer.subarray(cursor + 46, cursor + 46 + nl).toString('utf8');
    if (
      !name ||
      name.includes('..') ||
      name.includes('\\') ||
      name.startsWith('/') ||
      // eslint-disable-next-line no-control-regex -- reject control bytes in untrusted archive names
      /[\u0000-\u001f:]/.test(name) ||
      folded.has(name.toLowerCase()) ||
      /vba|activex|embeddings|externallinks|connections\.xml|querytables/i.test(name) ||
      ((buffer.readUInt32LE(cursor + 38) >>> 16) & 0xf000) === 0xa000
    )
      fail('Unsafe, duplicate or active XLSX content is not accepted.');
    total += expanded;
    if (
      flags & ~0x0808 ||
      ![0, 8].includes(compression) ||
      expanded > 4 * 1024 * 1024 ||
      total > 16 * 1024 * 1024 ||
      expanded > Math.max(1, packed) * 200
    )
      fail('Encrypted or excessively compressed XLSX content is not accepted.');
    if (local + 30 > offset || buffer.readUInt32LE(local) !== 0x04034b50)
      fail('Malformed XLSX local entry.');
    const localNl = buffer.readUInt16LE(local + 26),
      start = local + 30 + localNl + buffer.readUInt16LE(local + 28);
    if (
      buffer.subarray(local + 30, local + 30 + localNl).toString('utf8') !== name ||
      buffer.readUInt16LE(local + 8) !== compression ||
      buffer.readUInt16LE(local + 6) !== flags ||
      start + packed > offset
    )
      fail('Inconsistent XLSX entry.');
    if (
      !(flags & 8) &&
      (buffer.readUInt32LE(local + 14) !== crc ||
        buffer.readUInt32LE(local + 18) !== packed ||
        buffer.readUInt32LE(local + 22) !== expanded)
    )
      fail('Inconsistent XLSX entry size.');
    const compressed = buffer.subarray(start, start + packed);
    let bytes: Buffer;
    try {
      bytes =
        compression === 0
          ? compressed
          : inflateRawSync(compressed, { maxOutputLength: Math.max(1, expanded) });
    } catch {
      fail('Corrupt or excessively expanded XLSX content.');
    }
    if (bytes!.length !== expanded || crc32(bytes!) !== crc) fail('Corrupt XLSX content.');
    ranges.push([local, start + packed]);
    folded.add(name.toLowerCase());
    result.set(name, bytes!);
    cursor = next;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  if (cursor !== end || ranges.some((r, i) => i > 0 && r[0] < ranges[i - 1][1]))
    fail('Overlapping or malformed XLSX entries.');
  return result;
}

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}
function unescapeXml(value: string): string {
  return value.replace(/&([^;]*);/g, (_entity, body: string) => {
    const known: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (Object.hasOwn(known, body)) return known[body];
    if (!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(body)) fail('Unsupported XML entity.');
    const n = body.startsWith('#x') ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
    if (
      !Number.isSafeInteger(n) ||
      n < 1 ||
      (n < 32 && ![9, 10, 13].includes(n)) ||
      n > 0x10ffff ||
      (n >= 0xd800 && n <= 0xdfff)
    )
      fail('Invalid XML character.');
    return String.fromCodePoint(n);
  });
}
/** Strict small XML parser. No DTD, entity expansion, network, evaluation or recovery. */
export function xml(bytes: Buffer | undefined): XmlNode {
  if (!bytes) fail('Required XLSX part is missing.');
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '');
  // eslint-disable-next-line no-control-regex -- XML 1.0 disallows these literal control characters
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(source))
    fail('Invalid XML control character.');
  if (/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(source))
    fail('XML declarations and entity definitions are not accepted.');
  const root: XmlNode = { name: '#document', attrs: {}, children: [], text: '' },
    stack = [root];
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<[^>]*>|[^<]+/g;
  let end = 0,
    nodes = 0;
  for (const match of source.matchAll(tokens)) {
    if (match.index !== end) fail('Malformed XML.');
    end = match.index + match[0].length;
    const token = match[0];
    if (token.startsWith('<!--')) continue;
    if (token.startsWith('<?')) {
      if (!/^<\?xml\s[^?]*\?>$/.test(token) || stack.length !== 1 || root.children.length)
        fail('Unsupported XML instruction.');
      continue;
    }
    if (token.startsWith('</')) {
      if (
        !/^<\/[A-Za-z_][\w:.-]*\s*>$/.test(token) ||
        stack.length < 2 ||
        stack[stack.length - 1].name !== token.slice(2, -1).trim()
      )
        fail('Mismatched XML tags.');
      stack.pop();
      continue;
    }
    if (token.startsWith('<')) {
      const m = /^<([A-Za-z_][\w:.-]*)([\s\S]*?)(\/?)>$/.exec(token);
      if (!m || ++nodes > 150000 || stack.length > 32) fail('Invalid or overly complex XML.');
      const attrs: Record<string, string> = Object.create(null);
      let rest = m![2];
      const attribute = /^\s+([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/;
      while (rest.trim()) {
        const a = attribute.exec(rest);
        if (!a || Object.hasOwn(attrs, a[1])) fail('Malformed XML attributes.');
        attrs[a![1]] = unescapeXml(a![2] ?? a![3]);
        rest = rest.slice(a![0].length);
      }
      const node = { name: m![1], attrs, children: [], text: '' };
      stack[stack.length - 1].children.push(node);
      if (!m![3]) stack.push(node);
    } else {
      if (token.replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[\da-f]+);/gi, '').includes('&'))
        fail('Malformed XML entity.');
      stack[stack.length - 1].text += unescapeXml(token);
    }
  }
  if (end !== source.length || stack.length !== 1 || root.children.length !== 1 || root.text.trim())
    fail('Incomplete XML.');
  return root.children[0];
}
export const local = (node: XmlNode): string => node.name.split(':').pop()!;
export const children = (node: XmlNode, name: string): XmlNode[] =>
  node.children.filter((n) => local(n) === name);
export function single(node: XmlNode, name: string): XmlNode | undefined {
  const values = children(node, name);
  if (values.length > 1) fail('Duplicate XLSX element.');
  return values[0];
}
export const textContent = (node: XmlNode): string =>
  node.text + node.children.map(textContent).join('');
export const richText = (node: XmlNode): string =>
  node.children
    .map((n) => (local(n) === 't' ? textContent(n) : local(n) === 'r' ? richText(n) : ''))
    .join('');
export function verifyRoot(node: XmlNode, name: string): void {
  const prefix = node.name.includes(':') ? node.name.split(':')[0] : '';
  if (local(node) !== name || node.attrs[prefix ? `xmlns:${prefix}` : 'xmlns'] !== NS)
    fail('Unexpected XLSX XML namespace.');
}
export function relationships(entries: Map<string, Buffer>): Map<string, string> {
  const result = new Map<string, string>();
  for (const [path, data] of entries) {
    if (!path.endsWith('.rels')) continue;
    const root = xml(data);
    if (local(root) !== 'Relationships') fail('Invalid XLSX relationships.');
    const seen = new Set<string>();
    for (const child of root.children) {
      const { Id: id, Target: target, TargetMode: mode, Type: type } = child.attrs;
      if (local(child) !== 'Relationship' || !id || !target || !type || seen.has(id))
        fail('Invalid XLSX relationship.');
      seen.add(id);
      if (
        (mode && mode !== 'Internal') ||
        // eslint-disable-next-line no-control-regex -- relationship targets must not contain control bytes
        /[\\\u0000-\u001f]/.test(target) ||
        /^[a-z][a-z0-9+.-]*:/i.test(target) ||
        target.startsWith('//')
      )
        fail('External XLSX links are not accepted.');
      if (path === 'xl/_rels/workbook.xml.rels' && type.endsWith('/worksheet')) {
        const resolved = target.startsWith('/')
          ? target.slice(1)
          : posix.normalize(posix.join('xl', target));
        if (
          !/^xl\/worksheets\/[A-Za-z0-9_.-]+\.xml$/.test(resolved) ||
          target.split('/').includes('..') ||
          !entries.has(resolved)
        )
          fail('Invalid worksheet relationship.');
        result.set(id, resolved);
      }
    }
  }
  return result;
}
interface Cell {
  value?: string | number | boolean;
  formula: boolean;
  invalid?: string;
}
interface Row {
  number: number;
  cells: Record<string, Cell>;
}
export function columnNumber(name: string): number {
  return [...name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
}
function readSheet(node: XmlNode, shared: string[], sheet: ImportSheet): Row[] {
  verifyRoot(node, 'worksheet');
  const data = single(node, 'sheetData');
  if (!data) fail(`${sheet}: worksheet data is missing.`);
  const limit = sheet === 'Sites' ? IMPORT_MAX_SITES + 1 : IMPORT_MAX_CHILD_ROWS + 1;
  const seen = new Set<number>(),
    rows: Row[] = [];
  let count = 0;
  for (const r of children(data!, 'row')) {
    const row = Number(r.attrs.r);
    if (!Number.isInteger(row) || row < 1 || row > limit || seen.has(row))
      fail(`${sheet}: duplicate or out-of-range row (maximum ${limit - 1} data rows).`);
    seen.add(row);
    const cells: Record<string, Cell> = Object.create(null);
    for (const c of children(r, 'c')) {
      if (++count > 32000) fail('Too many worksheet cells.');
      const ref = /^([A-Z]{1,3})([1-9]\d*)$/.exec(c.attrs.r ?? '');
      if (
        !ref ||
        Number(ref[2]) !== row ||
        columnNumber(ref[1]) > 64 ||
        Object.hasOwn(cells, ref[1])
      )
        fail('Invalid, duplicate or out-of-range cell reference.');
      const formula = !!single(c, 'f'),
        v = single(c, 'v'),
        inline = single(c, 'is'),
        t = c.attrs.t ?? 'n';
      const cell: Cell = { formula };
      if (t === 's') {
        const index = Number(v?.text);
        if (!v || !/^\d+$/.test(v.text) || !Number.isInteger(index) || index >= shared.length)
          fail('Invalid shared-string reference.');
        cell.value = shared[index];
      } else if (t === 'inlineStr') {
        cell.value = inline ? richText(inline) : '';
      } else if (t === 'str' || t === 'd') cell.value = v?.text ?? '';
      else if (t === 'b') {
        if (!v || !['0', '1'].includes(v.text)) cell.invalid = 'Invalid boolean cell.';
        else cell.value = v.text === '1';
      } else if (t === 'n') {
        if (v && v.text !== '') {
          const n = Number(v.text);
          if (
            !Number.isFinite(n) ||
            !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(v.text)
          )
            cell.invalid = 'Invalid numeric cell.';
          else cell.value = n;
        }
      } else cell.invalid = 'Excel error or unsupported cell type.';
      if (typeof cell.value === 'string' && cell.value.length > 4000)
        fail('Cell text exceeds 4,000 characters.');
      cells[ref![1]] = cell;
    }
    rows.push({ number: row, cells });
  }
  return rows.sort((a, b) => a.number - b.number);
}

function dateValue(
  value: string | number | boolean,
  date1904: boolean,
  timestamp: boolean,
): string | undefined {
  if (typeof value === 'number') {
    if (
      !Number.isFinite(value) ||
      value < (date1904 ? 0 : 1) ||
      (!date1904 && Math.floor(value) === 60) ||
      !Number.isInteger(value)
    )
      return;
    const epoch = Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 31);
    const ms = epoch + Math.round((value - (!date1904 && value >= 61 ? 1 : 0)) * 86400000);
    const d = new Date(ms);
    if (!Number.isFinite(ms) || ms > Date.UTC(9999, 11, 31, 23, 59, 59, 999)) return;
    // Excel serials do not carry a timezone: only whole date-only values are accepted.
    return d.toISOString().slice(0, 10);
  }
  if (typeof value !== 'string') return;
  const s = value.trim();
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(s) &&
    !(
      timestamp &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(s)
    )
  )
    return;
  const [year, month, day] = s.slice(0, 10).split('-').map(Number);
  if (
    year < 1900 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > new Date(Date.UTC(year, month, 0)).getUTCDate()
  )
    return;
  if (
    s.length > 10 &&
    (Number(s.slice(11, 13)) > 23 || Number(s.slice(14, 16)) > 59 || Number(s.slice(17, 19)) > 59)
  )
    return;
  const parsed = new Date(s);
  if (!Number.isFinite(parsed.getTime())) return;
  return s.length === 10 ? s : parsed.toISOString();
}

/** Parse only workbook input facts. Run in the bounded import worker, not an HTTP event loop. */
export async function parseImportWorkbook(buffer: Buffer): Promise<ParsedImport> {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  const entries = unzip(buffer);
  // Inspect all XML so dormant DTD/active content is rejected, even on ignored guide tabs.
  for (const [name, data] of entries)
    if (name.endsWith('.xml') && /<!DOCTYPE|<!ENTITY/i.test(data.toString('utf8')))
      fail('XML entities are not accepted.');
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
  )
    fail('Only ordinary XLSX workbooks are accepted.');
  const book = xml(entries.get('xl/workbook.xml'));
  verifyRoot(book, 'workbook');
  const dateBasis = single(book, 'workbookPr')?.attrs.date1904 ?? '0';
  if (!['0', '1', 'true', 'false'].includes(dateBasis)) fail('Invalid workbook date system.');
  const date1904 = ['1', 'true'].includes(dateBasis);
  const custom = entries.get('docProps/custom.xml');
  if (custom) {
    const values = xml(custom).children.filter((n) => n.attrs.name === 'AbontenImportContract');
    if (
      values.length > 1 ||
      (values.length === 1 && textContent(values[0]).trim() !== IMPORT_CONTRACT_VERSION)
    )
      fail('Unsupported Abonten import template version.');
  }
  const relations = relationships(entries),
    paths = new Map<ImportSheet, string>(),
    seenNames = new Set<string>();
  let instructionsPath: string | undefined;
  const sheetList = single(book, 'sheets');
  if (!sheetList) fail('Workbook worksheets are missing.');
  for (const sheet of children(sheetList!, 'sheet')) {
    const name = sheet.attrs.name,
      id = sheet.attrs['r:id'];
    if (!name || seenNames.has(name.toLowerCase())) fail('Duplicate or unnamed worksheet.');
    seenNames.add(name.toLowerCase());
    if (name === 'Instructions') instructionsPath = relations.get(id);
    if (SHEETS.includes(name as ImportSheet)) {
      const path = relations.get(id);
      if (!path || [...paths.values()].includes(path))
        fail('Missing or shared input worksheet relationship.');
      paths.set(name as ImportSheet, path!);
    }
  }
  if (paths.size !== SHEETS.length)
    fail('Use the Sites, Faces, Rates and Media worksheets from the Abonten template.');
  let shared: string[] = [];
  if (entries.has('xl/sharedStrings.xml')) {
    const strings = xml(entries.get('xl/sharedStrings.xml'));
    verifyRoot(strings, 'sst');
    shared = children(strings, 'si').map(richText);
    if (shared.length > 32000 || shared.some((s) => s.length > 4000))
      fail('Shared-string limits exceeded.');
  }
  // The shipped v1 file displayed its version in Instructions!A4 without a
  // custom property. Respect that explicit marker while accepting the original
  // unversioned preparation workbook. Other guide/example content stays ignored.
  if (instructionsPath) {
    const instructions = xml(entries.get(instructionsPath));
    verifyRoot(instructions, 'worksheet');
    const data = single(instructions, 'sheetData');
    const row4 = data && children(data, 'row').find((row) => row.attrs.r === '4');
    const a4 = row4 && children(row4, 'c').find((cell) => cell.attrs.r === 'A4');
    if (a4) {
      if (single(a4, 'f')) fail('The import template version must be plain text.');
      const value = single(a4, 'v');
      const inline = single(a4, 'is');
      const label =
        a4.attrs.t === 's' ? shared[Number(value?.text)] : inline ? richText(inline) : value?.text;
      const explicit = /^abonten-sites-v[^\s|·—–]*/.exec(label?.trim() ?? '')?.[0];
      if (explicit && explicit !== IMPORT_CONTRACT_VERSION)
        fail(
          'Unsupported Abonten import template version. Download the v2 template for this portal.',
        );
    }
  }
  const issues: ImportIssue[] = [];
  const issue = (
    sheet: ImportSheet | 'Workbook',
    row: number,
    field: string,
    code: string,
    message: string,
    severity: 'error' | 'warning' = 'error',
  ) => {
    if (issues.length >= IMPORT_MAX_ISSUES) {
      if (severity === 'warning') return;
      fail('Too many issues. Correct the first rows and upload a smaller workbook.');
    }
    issues.push({ sheet, row, field, code, message, severity });
  };
  type Values = Record<string, string | number | boolean>;
  const records = {} as Record<ImportSheet, Array<{ row: number; values: Values }>>;
  for (const sheet of SHEETS) {
    const rows = readSheet(xml(entries.get(paths.get(sheet)!)), shared, sheet),
      header = rows.find((r) => r.number === 1);
    if (!header) fail(`${sheet}: row 1 must contain template headers.`);
    const headers = new Map<string, string>(),
      used = new Set<string>();
    for (const [col, cell] of Object.entries(header!.cells)) {
      if (cell.value === undefined || cell.value === '') continue;
      if (cell.formula || cell.invalid || typeof cell.value !== 'string')
        fail(`${sheet}: headers must be text.`);
      const name = (cell.value as string).trim();
      if (!(IMPORT_COLUMNS[sheet] as readonly string[]).includes(name) || used.has(name))
        fail(`${sheet}: unknown or duplicate header.`);
      used.add(name);
      headers.set(col, name);
    }
    // All input headers remain stable; calculated check columns may be omitted.
    if (
      IMPORT_COLUMNS[sheet].some(
        (h) => h !== 'rowCheck' && !(sheet === 'Faces' && h === 'area') && !used.has(h),
      )
    )
      fail(`${sheet}: a template input header is missing.`);
    records[sheet] = [];
    for (const row of rows.filter((r) => r.number !== 1)) {
      const values: Values = Object.create(null);
      let populated = false;
      for (const [col, cell] of Object.entries(row.cells)) {
        const field = headers.get(col);
        if (field === 'rowCheck' || (sheet === 'Faces' && field === 'area' && cell.formula))
          continue;
        if (cell.value === undefined && !cell.formula && !cell.invalid) continue;
        if (cell.value === '' && !cell.formula && !cell.invalid) continue;
        if (!field) {
          issue(
            sheet,
            row.number,
            col,
            'unknown_column',
            'Data appears outside a named input column.',
          );
          populated = true;
          continue;
        }
        if (typeof cell.value === 'string' && !cell.value.trim() && !cell.formula && !cell.invalid)
          continue;
        populated = true;
        if (cell.formula) {
          issue(
            sheet,
            row.number,
            field,
            'formula',
            'Replace this input formula with its actual value.',
          );
          continue;
        }
        if (cell.invalid) {
          issue(sheet, row.number, field, 'cell_type', cell.invalid);
          continue;
        }
        const value = cell.value!;
        if (NUMBER_FIELDS.has(field)) {
          if (typeof value !== 'number')
            issue(
              sheet,
              row.number,
              field,
              'number',
              'Enter a numeric Excel value, without a unit or currency symbol.',
            );
          else values[field] = value;
        } else if (BOOL_FIELDS.has(field)) {
          if (typeof value === 'boolean') values[field] = value;
          else if (typeof value === 'string' && ['TRUE', 'FALSE'].includes(value.trim()))
            values[field] = value.trim() === 'TRUE';
          else issue(sheet, row.number, field, 'boolean', 'Choose TRUE or FALSE.');
        } else if (DATE_FIELDS.has(field)) {
          const date = dateValue(value, date1904, field === 'capturedAt');
          if (field === 'capturedAt' && typeof value === 'number' && !Number.isInteger(value))
            issue(
              sheet,
              row.number,
              field,
              'capture_timezone',
              'Excel times have no timezone. Use a date-only Excel value or an ISO timestamp with an explicit timezone.',
            );
          else if (!date)
            issue(
              sheet,
              row.number,
              field,
              'date',
              'Enter a valid Excel date or ISO date; capture times need an explicit timezone.',
            );
          else if (
            field === 'capturedAt' &&
            (date.length === 10 ? date > today : new Date(date).getTime() > now + 5 * 60_000)
          )
            issue(
              sheet,
              row.number,
              field,
              'capture_future',
              'Use a capture date that is not in the future. Capture timestamps allow at most five minutes of clock difference.',
            );
          else values[field] = date;
        } else if (typeof value !== 'string')
          issue(
            sheet,
            row.number,
            field,
            'text',
            'Enter text; format reference codes as Text to preserve leading zeros.',
          );
        else values[field] = value.trim();
      }
      if (populated) records[sheet].push({ row: row.number, values });
    }
  }
  const validate = (sheet: ImportSheet, row: number, value: object) => {
    const walk = (errors: ValidationError[], prefix = '') => {
      for (const e of errors) {
        const field = prefix + e.property;
        if (e.constraints)
          issue(sheet, row, field, 'validation', Object.values(e.constraints).join('; '));
        if (e.children) walk(e.children, field + '.');
      }
    };
    walk(
      validateSync(value, {
        forbidUnknownValues: true,
        validationError: { target: false, value: false },
      }),
    );
  };
  const choice = (
    sheet: ImportSheet,
    row: number,
    v: Values,
    field: string,
    choices: readonly string[],
    required = false,
  ) => {
    if ((required || v[field] !== undefined) && !choices.includes(String(v[field] ?? '')))
      issue(sheet, row, field, 'choice', 'Choose a supported value from the template dropdown.');
  };
  const text = (values: Values, field: string): string =>
    typeof values[field] === 'string' ? (values[field] as string) : '';
  const sites: ImportSite[] = [],
    byCode = new Map<string, ImportSite[]>();
  for (const { row, values: v } of records.Sites) {
    const code = text(v, 'code');
    if (!code || code.length > 64 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(code))
      issue(
        'Sites',
        row,
        'code',
        'code',
        'Use 1–64 letters, numbers, dots, underscores or hyphens; start with a letter or number.',
      );
    const input: Record<string, unknown> = { ...v };
    delete input.rowCheck;
    const prov: Record<string, unknown> = {};
    for (const key of ['source', 'method', 'collectedAt']) {
      const field = `structureProvenance.${key}`;
      if (input[field] !== undefined) prov[key] = input[field];
      delete input[field];
    }
    if (Object.keys(prov).length) input.structureProvenance = prov;
    const dto = plainToInstance(CreateSiteDto, input);
    validate('Sites', row, dto);
    if (!dto.name?.trim() || dto.name.length > 160)
      issue('Sites', row, 'name', 'length', 'Enter a nonblank name of at most 160 characters.');
    if (!dto.city?.trim()) issue('Sites', row, 'city', 'required', 'Enter the city.');
    for (const problem of importDimensionProblems(dto))
      issue('Sites', row, problem.startsWith('height') ? 'height' : 'width', 'dimensions', problem);
    if (
      ['orientationDeg', 'viewingDistance', 'elevation'].some((k) => v[k] !== undefined) &&
      (!prov.source || !prov.method)
    )
      issue(
        'Sites',
        row,
        'structureProvenance.source',
        'provenance',
        'Add both a measurement source and method.',
      );
    choice('Sites', row, v, 'units', ['m', 'ft'], true);
    choice('Sites', row, v, 'format', IMPORT_FORMATS, true);
    choice('Sites', row, v, 'type', TYPES);
    choice('Sites', row, v, 'illuminationType', LIGHTS);
    const market = findMarket(text(v, 'country'));
    if (!market)
      issue('Sites', row, 'country', 'country', 'Choose one of the five supported countries.');
    else dto.country = market.name;
    for (const problem of plausibilityProblems(dto)) {
      const field = problem.startsWith('coordinates')
        ? 'latitude'
        : problem.startsWith('orientation')
          ? 'orientationDeg'
          : problem.startsWith('viewing')
            ? 'viewingDistance'
            : problem.startsWith('elevation')
              ? 'elevation'
              : problem.startsWith('illumination')
                ? 'illuminationHours'
                : problem.startsWith('longitude')
                  ? 'longitude'
                  : 'latitude';
      issue('Sites', row, field, 'plausibility', problem);
    }
    const item: ImportSite = { row, code, site: dto, faces: [], rates: [], media: [] };
    sites.push(item);
    const k = normalizeImportKey(code);
    byCode.set(k, [...(byCode.get(k) ?? []), item]);
  }
  for (const matches of byCode.values())
    if (matches.length > 1)
      for (const s of matches)
        issue(
          'Sites',
          s.row,
          'code',
          'duplicate',
          'This site code is duplicated (case and surrounding spaces are ignored).',
        );
  const parent = (sheet: ImportSheet, row: number, values: Values): ImportSite | undefined => {
    const matches = byCode.get(normalizeImportKey(text(values, 'siteCode')));
    if (!matches || matches.length !== 1) {
      issue(sheet, row, 'siteCode', 'reference', 'Site code is missing or ambiguous in Sites.');
      return;
    }
    return matches[0];
  };
  for (const { row, values: v } of records.Faces) {
    const site = parent('Faces', row, v),
      input = { ...v };
    delete input.siteCode;
    const dto = plainToInstance(CreateFaceDto, input);
    if (!dto.faceLabel?.trim() || dto.faceLabel.length > 20)
      issue(
        'Faces',
        row,
        'faceLabel',
        'length',
        'Enter a nonblank face label of at most 20 characters.',
      );
    choice('Faces', row, v, 'units', ['m', 'ft'], true);
    for (const problem of [...importDimensionProblems(dto), ...importDigitalProblems(dto)])
      issue(
        'Faces',
        row,
        problem.startsWith('area')
          ? 'area'
          : problem.includes('pixelHeight')
            ? 'pixelHeight'
            : problem.includes('pixelWidth')
              ? 'pixelWidth'
              : problem.includes('spotsPerLoop')
                ? 'spotsPerLoop'
                : problem.includes('loop')
                  ? 'loopLengthSeconds'
                  : 'width',
        'dimensions',
        problem,
      );
    for (const key of ['pixelWidth', 'pixelHeight', 'spotsPerLoop'] as const)
      if (dto[key] != null && dto[key]! > 2147483647)
        issue('Faces', row, key, 'range', 'Value exceeds the supported whole-number range.');
    // The live face DTO requires area; derive it after checking any manually supplied value.
    dto.area = dto.width * dto.height;
    validate('Faces', row, dto);
    if (site) {
      const digital = [
        'pixelWidth',
        'pixelHeight',
        'spotLengthSeconds',
        'loopLengthSeconds',
        'spotsPerLoop',
        'proofOfPlay',
      ];
      if (site.site.format !== 'digital_led' && digital.some((k) => v[k] !== undefined))
        issue(
          'Faces',
          row,
          'pixelWidth',
          'digital_only',
          'Clear digital-screen fields on a non-digital site.',
        );
      if (
        site.site.format === 'digital_led' &&
        dto.bookable !== false &&
        digital.slice(0, 5).some((k) => v[k] === undefined)
      )
        issue(
          'Faces',
          row,
          'pixelWidth',
          'incomplete_digital',
          'Draft will need complete screen pixels and loop/spot details before publication.',
          'warning',
        );
      site.faces.push({ row, dto });
    }
  }
  for (const site of sites) {
    const names = new Map<string, number[]>();
    for (const f of site.faces) {
      const k = normalizeImportKey(f.dto.faceLabel ?? '');
      names.set(k, [...(names.get(k) ?? []), f.row]);
    }
    for (const rows of names.values())
      if (rows.length > 1)
        for (const row of rows)
          issue('Faces', row, 'faceLabel', 'duplicate', 'Face label is duplicated for this site.');
  }
  for (const { row, values: v } of records.Rates) {
    const site = parent('Rates', row, v),
      faceLabel = text(v, 'faceLabel') || undefined;
    const rates: Record<string, unknown> = {};
    for (const key of ['perDay', 'perWeek', 'perMonth'])
      if (v[`rates.${key}`] !== undefined) rates[key] = v[`rates.${key}`];
    const dto = plainToInstance(CreateRateCardDto, {
      currency: v.currency,
      rates,
      effectiveFrom: v.effectiveFrom,
      ...(v.effectiveTo !== undefined ? { effectiveTo: v.effectiveTo } : {}),
      ...(v.minBookingDays !== undefined ? { minBookingDays: v.minBookingDays } : {}),
    });
    validate('Rates', row, dto);
    if (dto.minBookingDays != null && dto.minBookingDays > 2147483647)
      issue(
        'Rates',
        row,
        'minBookingDays',
        'range',
        'Value exceeds the supported whole-number range.',
      );
    choice('Rates', row, v, 'currency', IMPORT_CURRENCIES, true);
    if (!Object.keys(rates).length)
      issue(
        'Rates',
        row,
        'rates.perDay',
        'rate',
        'Enter at least one daily, weekly or monthly price.',
      );
    if (dto.effectiveTo && dto.effectiveFrom && dto.effectiveTo < dto.effectiveFrom)
      issue(
        'Rates',
        row,
        'effectiveTo',
        'date_order',
        'End date must be on or after the start date.',
      );
    if (site) {
      if (
        faceLabel &&
        site.faces.filter(
          (f) => normalizeImportKey(f.dto.faceLabel ?? '') === normalizeImportKey(faceLabel),
        ).length !== 1
      )
        issue(
          'Rates',
          row,
          'faceLabel',
          'reference',
          'Face label is missing or ambiguous for this site.',
        );
      site.rates.push({ row, ...(faceLabel ? { faceLabel } : {}), dto });
    }
  }
  for (const site of sites)
    for (let i = 0; i < site.rates.length; i++) {
      const a = site.rates[i];
      for (const b of site.rates.slice(i + 1))
        if (
          normalizeImportKey(a.faceLabel ?? '') === normalizeImportKey(b.faceLabel ?? '') &&
          a.dto.effectiveFrom <= (b.dto.effectiveTo ?? '9999-12-31') &&
          b.dto.effectiveFrom <= (a.dto.effectiveTo ?? '9999-12-31')
        ) {
          issue(
            'Rates',
            b.row,
            'effectiveFrom',
            'overlap',
            `Rate period overlaps row ${a.row} for the same target.`,
          );
        }
    }
  if (records.Media.length > 200) fail('Media: use at most 200 media files per workbook.');
  const fileNames = new Map<string, number>();
  for (const { row, values: v } of records.Media) {
    const site = parent('Media', row, v),
      fileName = text(v, 'fileName'),
      kind = text(v, 'kind');
    if (!safeImportFileName(fileName))
      issue(
        'Media',
        row,
        'fileName',
        'filename',
        'Use a flat JPEG, PNG, WebP, MP4 or WebM filename (120 characters maximum); paths, URLs and archives are not accepted.',
      );
    const key = fileName.toLowerCase();
    if (fileNames.has(key))
      issue(
        'Media',
        row,
        'fileName',
        'duplicate',
        'Use a unique filename per media row across the workbook.',
      );
    fileNames.set(key, row);
    choice('Media', row, v, 'kind', IMPORT_MEDIA_KINDS, true);
    const video = kind === 'board_video';
    if (video !== /\.(mp4|webm)$/i.test(fileName))
      issue(
        'Media',
        row,
        'fileName',
        'media_type',
        'Filename extension must match the selected image or video kind.',
      );
    if (kind === 'board_video' && site?.site.format !== 'digital_led')
      issue('Media', row, 'kind', 'digital_only', 'Board recordings require a digital LED site.');
    if (text(v, 'missingMetadataReason').length > 500)
      issue('Media', row, 'missingMetadataReason', 'length', 'Use at most 500 characters.');
    if (!v.capturedAt)
      issue(
        'Media',
        row,
        'capturedAt',
        'capture_unknown',
        'Capture date is unknown; do not substitute upload time.',
        'warning',
      );
    if (site)
      site.media.push({
        row,
        fileName,
        kind: kind as ImportMedia['kind'],
        ...(v.capturedAt ? { capturedAt: text(v, 'capturedAt') } : {}),
        ...(v.missingMetadataReason
          ? { missingMetadataReason: text(v, 'missingMetadataReason') }
          : {}),
      });
  }
  if (!sites.length)
    issue(
      'Workbook',
      0,
      'Sites',
      'empty',
      'Add at least one site to the Sites sheet. Example and guide sheets are never imported.',
    );
  for (const site of sites) {
    if (!site.faces.some((f) => f.dto.bookable !== false))
      issue(
        'Sites',
        site.row,
        'code',
        'no_bookable_face',
        'Draft has no bookable face; add one before publication.',
        'warning',
      );
    if (!site.rates.length)
      issue(
        'Sites',
        site.row,
        'code',
        'no_rate',
        'Draft has no rate card; add current prices before publication.',
        'warning',
      );
    if (
      site.rates.length &&
      site.faces.some(
        (face) =>
          face.dto.bookable !== false &&
          !site.rates.some(
            (rate) =>
              (!rate.faceLabel ||
                normalizeImportKey(rate.faceLabel) ===
                  normalizeImportKey(face.dto.faceLabel ?? '')) &&
              rate.dto.effectiveFrom <= today &&
              (!rate.dto.effectiveTo || rate.dto.effectiveTo >= today) &&
              Object.values(rate.dto.rates).some(
                (price) => typeof price === 'number' && Number.isFinite(price) && price > 0,
              ),
          ),
      )
    )
      issue(
        'Sites',
        site.row,
        'code',
        'no_current_rate',
        'Before publication, every bookable face needs a current site-wide or face-specific price.',
        'warning',
      );
    if (site.site.permitExpiresAt && site.site.permitExpiresAt < today)
      issue(
        'Sites',
        site.row,
        'permitExpiresAt',
        'permit_expired',
        'The recorded permit has expired; correct it before publication.',
        'warning',
      );
    issue(
      'Sites',
      site.row,
      'code',
      'draft_only',
      'Imported sites remain drafts. Before publication, add dated wide and close-up photos plus a site video or full 360° panorama in each draft. These media types are added from the draft page, outside this v2 workbook.',
      'warning',
    );
  }
  const facts = sites
    .map(({ code, site, faces, rates, media }) => ({
      code,
      site,
      faces: faces
        .map((f) => f.dto)
        .sort((a, b) => String(a.faceLabel).localeCompare(String(b.faceLabel))),
      rates: rates
        .map(({ faceLabel, dto }) => ({ faceLabel, dto }))
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
      media: media
        .map(({ row: _row, ...m }) => m)
        .sort((a, b) => a.fileName.localeCompare(b.fileName)),
    }))
    .sort((a, b) => a.code.localeCompare(b.code));
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([k, v]) => [k, canonical(v)]),
          )
        : value;
  // Invalid cells are deliberately absent from DTOs. Include their original bytes in
  // invalid-preview identity so a formula/type error cannot alias a valid omission,
  // or reuse another file's row-error report. Valid files retain semantic deduplication.
  const invalidWorkbookHash = issues.some((entry) => entry.severity === 'error')
    ? createHash('sha256').update(buffer).digest('hex')
    : undefined;
  const contentHash = createHash('sha256')
    .update(
      JSON.stringify(canonical({ version: IMPORT_CONTRACT_VERSION, facts, invalidWorkbookHash })),
    )
    .digest('hex');
  return { version: IMPORT_CONTRACT_VERSION, sites, issues, contentHash };
}
