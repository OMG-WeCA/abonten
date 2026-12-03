import 'reflect-metadata';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { parseImportWorkbook } from './import-workbook';
import { parseBoundedWorkbook } from './import.service';
import {
  IMPORT_COLUMNS,
  IMPORT_CONTRACT_VERSION,
  IMPORT_MAX_BYTES,
  type ImportSheet,
} from './import-contract';

type Value = string | number | boolean | { formula: string; cached?: string | number };
type RecordRow = Record<string, Value>;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const col = (index: number): string =>
  index < 26
    ? String.fromCharCode(65 + index)
    : String.fromCharCode(64 + Math.floor(index / 26)) + String.fromCharCode(65 + (index % 26));
function cell(ref: string, value: Value): string {
  if (typeof value === 'object')
    return `<c r="${ref}"><f>${esc(value.formula)}</f><v>${value.cached ?? ''}</v></c>`;
  if (typeof value === 'number') return `<c r="${ref}"><v>${value}</v></c>`;
  if (typeof value === 'boolean') return `<c r="${ref}" t="b"><v>${value ? 1 : 0}</v></c>`;
  return `<c r="${ref}" t="inlineStr"><is><t>${esc(value)}</t></is></c>`;
}
function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const b of bytes) {
    crc ^= b;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
/** Tiny fixture ZIP writer: test data only, not an import/export implementation. */
function zip(entries: Record<string, string>, compress = false): Buffer {
  const chunks: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const bytes = Buffer.from(text),
      data = compress ? deflateRawSync(bytes) : bytes,
      n = Buffer.from(name),
      crc = crc32(bytes);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(compress ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(n.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(compress ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(bytes.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    chunks.push(local, n, data);
    directory.push(central, n);
    offset += local.length + n.length + data.length;
  }
  const dir = Buffer.concat(directory),
    end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(entries).length, 8);
  end.writeUInt16LE(Object.keys(entries).length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, dir, end]);
}
function parts(
  rows: Partial<Record<ImportSheet, RecordRow[]>> = {},
  date1904 = false,
): Record<string, string> {
  const names = Object.keys(IMPORT_COLUMNS) as ImportSheet[],
    ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const result: Record<string, string> = {
    '[Content_Types].xml':
      '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml" /></Types>',
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><workbookPr date1904="${date1904 ? 1 : 0}"/><sheets>${names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="r${i + 1}"/>`).join('')}</sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships>${names.map((n, i) => `<Relationship Id="r${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}</Relationships>`,
  };
  names.forEach((name, i) => {
    const headers: readonly string[] = IMPORT_COLUMNS[name];
    result[`xl/worksheets/sheet${i + 1}.xml`] =
      `<worksheet xmlns="${ns}"><sheetData><row r="1">${headers.map((h, c) => cell(col(c) + '1', h)).join('')}</row>${(rows[name] ?? []).map((r, index) => `<row r="${index + 2}">${headers.map((h, c) => (r[h] !== undefined ? cell(col(c) + (index + 2), r[h]) : '')).join('')}</row>`).join('')}</sheetData></worksheet>`;
  });
  return result;
}
const site = (code = 'QA-001'): RecordRow => ({
  code,
  name: 'Fictional QA structure',
  format: 'static',
  latitude: 5.6,
  longitude: -0.2,
  city: 'Accra',
  country: 'Ghana',
  width: 12,
  height: 4,
  units: 'm',
});
const face = (siteCode = 'QA-001'): RecordRow => ({
  siteCode,
  faceLabel: 'Face A',
  width: 12,
  height: 4,
  units: 'm',
  bookable: true,
});
const rate = (siteCode = 'QA-001'): RecordRow => ({
  siteCode,
  currency: 'GHS',
  'rates.perMonth': 18000,
  effectiveFrom: '2026-11-01',
});
const errors = (result: Awaited<ReturnType<typeof parseImportWorkbook>>) =>
  result.issues.filter((i) => i.severity === 'error');

test('parses exact workbook contract, typed data, derived area and separate child references', async () => {
  const result = await parseImportWorkbook(
    zip(
      parts({
        Sites: [site('001')],
        Faces: [
          {
            ...face('001'),
            area: { formula: 'C2*D2', cached: 999 },
            rowCheck: { formula: 'BAD()', cached: 'wrong' },
          },
        ],
        Rates: [rate('001')],
        Media: [
          {
            siteCode: '001',
            fileName: 'qa-front.jpg',
            kind: 'front',
            capturedAt: '2026-10-28T08:30:00Z',
          },
        ],
      }),
    ),
  );
  assert.equal(result.version, IMPORT_CONTRACT_VERSION);
  assert.deepEqual(errors(result), []);
  assert.equal(result.sites[0].code, '001');
  assert.equal(result.sites[0].faces[0].dto.area, 48);
  assert.equal(result.sites[0].media[0].capturedAt, '2026-10-28T08:30:00.000Z');
});
test('blank prepared rows and check/area formulas do not create data', async () => {
  const result = await parseImportWorkbook(
    zip(
      parts({
        Sites: [{ rowCheck: { formula: 'IF(1,2,3)' } }],
        Faces: [{ area: { formula: 'C2*D2' }, rowCheck: { formula: '1' } }],
      }),
    ),
  );
  assert.equal(result.sites.length, 0);
  assert.deepEqual(
    errors(result).map((i) => i.code),
    ['empty'],
  );
});
test('rejects formulas in input cells even with cached values', async () => {
  const result = await parseImportWorkbook(
    zip(parts({ Sites: [{ ...site(), latitude: { formula: '1+2', cached: 5.6 } }] })),
  );
  assert.ok(errors(result).some((i) => i.field === 'latitude' && i.code === 'formula'));
});
test('numeric code, numeric text and ambiguous boolean are field errors', async () => {
  const result = await parseImportWorkbook(
    zip(
      parts({
        Sites: [{ ...site(), code: 123, width: '12' }],
        Faces: [{ ...face(), bookable: 1 }],
      }),
    ),
  );
  assert.ok(errors(result).some((i) => i.field === 'code' && i.code === 'text'));
  assert.ok(errors(result).some((i) => i.field === 'width' && i.code === 'number'));
  assert.ok(errors(result).some((i) => i.field === 'bookable' && i.code === 'boolean'));
});
test('normalizes Excel date epochs and rejects fictitious 1900 leap day and rollover ISO dates', async () => {
  const a = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Rates: [{ ...rate(), effectiveFrom: 46327 }] })),
  );
  const b = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Rates: [{ ...rate(), effectiveFrom: 44865 }] }, true)),
  );
  assert.equal(a.sites[0].rates[0].dto.effectiveFrom, b.sites[0].rates[0].dto.effectiveFrom);
  for (const invalid of [60, '2026-02-30', '01/11/2026', 0]) {
    const r = await parseImportWorkbook(
      zip(parts({ Sites: [site()], Rates: [{ ...rate(), effectiveFrom: invalid }] })),
    );
    assert.ok(errors(r).some((i) => i.code === 'date'));
  }
});
test('case-insensitive duplicate sites, faces and invalid child links are errors', async () => {
  const r = await parseImportWorkbook(
    zip(parts({ Sites: [site(), site('qa-001')], Faces: [face()] })),
  );
  assert.equal(errors(r).filter((i) => i.code === 'duplicate').length, 2);
  assert.ok(errors(r).some((i) => i.code === 'reference'));
  const f = await parseImportWorkbook(
    zip(
      parts({
        Sites: [site()],
        Faces: [face(), { ...face(), faceLabel: 'face a' }],
        Rates: [{ ...rate(), faceLabel: 'FACE A' }],
      }),
    ),
  );
  assert.equal(errors(f).filter((i) => i.code === 'duplicate').length, 2);
  assert.ok(errors(f).some((i) => i.field === 'faceLabel' && i.code === 'reference'));
});
test('validates countries, measurement provenance and numeric dimension invariants', async () => {
  const r = await parseImportWorkbook(
    zip(
      parts({
        Sites: [{ ...site(), orientationDeg: 360, elevation: 3, longitude: 20 }],
        Faces: [{ ...face(), area: 1 }],
      }),
    ),
  );
  assert.ok(errors(r).some((i) => i.code === 'provenance'));
  assert.ok(errors(r).some((i) => i.field === 'orientationDeg'));
  assert.ok(errors(r).some((i) => i.field === 'latitude'));
  assert.ok(errors(r).some((i) => i.field === 'area'));
});
test('validates digital timing and warns for incomplete digital drafts', async () => {
  const r = await parseImportWorkbook(
    zip(
      parts({
        Sites: [{ ...site(), format: 'digital_led' }],
        Faces: [
          {
            ...face(),
            pixelWidth: 1920,
            pixelHeight: 960,
            spotsPerLoop: 7,
            spotLengthSeconds: 10,
            loopLengthSeconds: 60,
          },
        ],
      }),
    ),
  );
  assert.ok(errors(r).some((i) => i.field === 'loopLengthSeconds'));
  const partial = await parseImportWorkbook(
    zip(parts({ Sites: [{ ...site(), format: 'digital_led' }], Faces: [face()] })),
  );
  assert.deepEqual(errors(partial), []);
  assert.ok(
    partial.issues.some((i) => i.code === 'incomplete_digital' && i.severity === 'warning'),
  );
});
test('rejects overlap, wrong currency and invalid rate order', async () => {
  const r = await parseImportWorkbook(
    zip(
      parts({
        Sites: [site()],
        Rates: [
          rate(),
          { ...rate(), currency: 'XXX', effectiveTo: '2026-10-01' },
          { ...rate(), effectiveFrom: '2026-11-02' },
        ],
      }),
    ),
  );
  assert.ok(errors(r).some((i) => i.code === 'overlap'));
  assert.ok(errors(r).some((i) => i.field === 'currency'));
  assert.ok(errors(r).some((i) => i.code === 'date_order'));
});
test('requires flat unique media filenames, correct kinds and real dates', async () => {
  const r = await parseImportWorkbook(
    zip(
      parts({
        Sites: [site()],
        Media: [
          { siteCode: 'QA-001', fileName: '../test.jpg', kind: 'front' },
          { siteCode: 'QA-001', fileName: 'file.mp4', kind: 'board_video' },
          {
            siteCode: 'QA-001',
            fileName: 'FILE.MP4',
            kind: 'site_video',
            capturedAt: '2026-10-28T24:00:00Z',
          },
        ],
      }),
    ),
  );
  assert.ok(errors(r).some((i) => i.code === 'filename'));
  assert.ok(errors(r).some((i) => i.code === 'duplicate'));
  assert.ok(errors(r).some((i) => i.code === 'digital_only'));
  assert.ok(errors(r).some((i) => i.code === 'date'));
});
test('stable content digest ignores calculated cells and source row order', async () => {
  const first = await parseImportWorkbook(
    zip(parts({ Sites: [site('A'), site('B')], Faces: [face('A')], Rates: [rate('B')] })),
  );
  const second = await parseImportWorkbook(
    zip(
      parts({
        Sites: [site('B'), { ...site('A'), rowCheck: { formula: '1' } }],
        Faces: [{ ...face('A'), area: { formula: '5+5' } }],
        Rates: [rate('B')],
      }),
    ),
  );
  assert.equal(first.contentHash, second.contentHash);
});
test('version property rejects unknown contracts; legacy original needs no marker', async () => {
  const p = parts({ Sites: [site()] });
  p['docProps/custom.xml'] =
    '<Properties><property name="AbontenImportContract"><lpwstr>future-version</lpwstr></property></Properties>';
  await assert.rejects(parseImportWorkbook(zip(p)), /version/);
  p['docProps/custom.xml'] =
    `<Properties><property name="AbontenImportContract"><lpwstr>${IMPORT_CONTRACT_VERSION}</lpwstr></property></Properties>`;
  assert.deepEqual(errors(await parseImportWorkbook(zip(p))), []);
});
test('rejects malformed XML, duplicate headers, missing sheets and duplicate cells', async () => {
  for (const mutate of [
    (p: Record<string, string>) => {
      p['xl/worksheets/sheet1.xml'] = p['xl/worksheets/sheet1.xml'].replace(
        '</sheetData>',
        '</bad>',
      );
    },
    (p: Record<string, string>) => {
      p['xl/worksheets/sheet1.xml'] = p['xl/worksheets/sheet1.xml'].replace(
        '<t>name</t>',
        '<t>code</t>',
      );
    },
    (p: Record<string, string>) => {
      p['xl/workbook.xml'] = p['xl/workbook.xml'].replace('name="Media"', 'name="Other"');
    },
    (p: Record<string, string>) => {
      p['xl/worksheets/sheet1.xml'] = p['xl/worksheets/sheet1.xml'].replace(
        '<row r="2">',
        '<row r="2">' + cell('A2', 'duplicate'),
      );
    },
  ]) {
    const p = parts({ Sites: [site()] });
    mutate(p);
    await assert.rejects(parseImportWorkbook(zip(p)));
  }
});
test('rejects external links, macros, traversal, XML entities and high-ratio zip bombs', async () => {
  for (const mutate of [
    (p: Record<string, string>) => {
      p['xl/_rels/workbook.xml.rels'] = p['xl/_rels/workbook.xml.rels'].replace(
        '</Relationships>',
        '<Relationship Id="outside" Type="hyperlink" Target="https://example.invalid" TargetMode="External"/></Relationships>',
      );
    },
    (p: Record<string, string>) => {
      p['xl/vbaProject.bin'] = 'macro';
    },
    (p: Record<string, string>) => {
      p['../outside.xml'] = 'bad';
    },
    (p: Record<string, string>) => {
      p['xl/worksheets/sheet1.xml'] =
        '<!DOCTYPE x [<!ENTITY x SYSTEM "file:///etc/passwd">]>' + p['xl/worksheets/sheet1.xml'];
    },
  ]) {
    const p = parts({ Sites: [site()] });
    mutate(p);
    await assert.rejects(parseImportWorkbook(zip(p)));
  }
  const p = parts();
  p['xl/bomb.xml'] = 'a'.repeat(1024 * 1024);
  await assert.rejects(parseImportWorkbook(zip(p, true)), /compressed/);
  await assert.rejects(parseImportWorkbook(Buffer.alloc(IMPORT_MAX_BYTES + 1)), /5 MiB/);
});
test('rejects corrupted ZIP CRC and excess rows without trusting worksheet dimension metadata', async () => {
  const b = zip(parts());
  b[60] ^= 1;
  await assert.rejects(parseImportWorkbook(b));
  const p = parts({ Sites: [site()] });
  p['xl/worksheets/sheet1.xml'] = p['xl/worksheets/sheet1.xml'].replace(
    '<row r="2">',
    '<row r="202">',
  );
  await assert.rejects(parseImportWorkbook(zip(p)), /out-of-range/);
});
test('200 otherwise-valid minimal sites are accepted with bounded draft warnings', async () => {
  const r = await parseImportWorkbook(
    zip(parts({ Sites: Array.from({ length: 200 }, (_, i) => site(`QA-${i}`)) })),
  );
  assert.equal(r.sites.length, 200);
  assert.equal(errors(r).length, 0);
  assert.ok(r.issues.length <= 500);
});

test('a full warning budget cannot suppress a subsequent blocking error', async () => {
  const workbook = zip(
    parts({
      Sites: [{ ...site(), format: 'digital_led' }],
      Faces: Array.from({ length: 500 }, (_, i) => ({ ...face(), faceLabel: `Face ${i}` })),
      Rates: [{ ...rate(), currency: 'XXX' }],
    }),
  );
  await assert.rejects(parseImportWorkbook(workbook), /Too many issues/);
});

test('invalid-preview hashes cannot alias valid omissions or a different invalid file', async () => {
  const valid = await parseImportWorkbook(zip(parts({ Sites: [site()] })));
  const invalidOneBytes = zip(
    parts({ Sites: [{ ...site(), viewingDistance: { formula: '1+2' } }] }),
  );
  const invalidOne = await parseImportWorkbook(invalidOneBytes);
  const repeated = await parseImportWorkbook(invalidOneBytes);
  const invalidTwo = await parseImportWorkbook(
    zip(parts({ Sites: [{ ...site(), viewingDistance: { formula: '9+9' } }] })),
  );
  assert.equal(errors(valid).length, 0);
  assert.ok(errors(invalidOne).some((i) => i.code === 'formula'));
  assert.deepEqual(invalidOne.sites[0].site, valid.sites[0].site);
  assert.notEqual(invalidOne.contentHash, valid.contentHash);
  assert.notEqual(invalidOne.contentHash, invalidTwo.contentHash);
  assert.equal(invalidOne.contentHash, repeated.contentHash);
});

test('capture serials preserve date-only precision and never invent a timezone for Excel times', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 9, 28, 12));
  const base = { siteCode: 'QA-001', fileName: 'capture.jpg', kind: 'front' };
  const whole = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Media: [{ ...base, capturedAt: 46323 }] })),
  );
  assert.equal(errors(whole).length, 0);
  assert.equal(whole.sites[0].media[0].capturedAt, '2026-10-28');
  const fraction = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Media: [{ ...base, capturedAt: 46323.5 }] })),
  );
  assert.ok(
    errors(fraction).some((i) => i.field === 'capturedAt' && i.code === 'capture_timezone'),
  );
  assert.equal(fraction.sites[0].media[0].capturedAt, undefined);
  const date1904 = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Media: [{ ...base, capturedAt: 44861.5 }] }, true)),
  );
  assert.ok(errors(date1904).some((i) => i.code === 'capture_timezone'));
});

test('future capture strings and numeric dates fail preview, while explicit-zone times use domain clock tolerance', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 9, 28, 12));
  const base = { siteCode: 'QA-001', fileName: 'capture.jpg', kind: 'front' };
  const futureSerial = Math.floor((Date.UTC(2099, 0, 1) - Date.UTC(1899, 11, 30)) / 86400000);
  for (const capturedAt of [
    '2099-01-01',
    '2099-01-01T00:00:00Z',
    futureSerial,
    '2026-10-28T12:05:01Z',
  ]) {
    const r = await parseImportWorkbook(
      zip(parts({ Sites: [site()], Media: [{ ...base, capturedAt }] })),
    );
    assert.ok(errors(r).some((i) => i.field === 'capturedAt' && i.code === 'capture_future'));
  }
  const admitted = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Media: [{ ...base, capturedAt: '2026-10-28T13:05:00+01:00' }] })),
  );
  assert.equal(errors(admitted).length, 0);
  assert.equal(admitted.sites[0].media[0].capturedAt, '2026-10-28T12:05:00.000Z');
  t.mock.method(Date, 'now', () => Date.UTC(2026, 9, 28, 23, 59));
  const nextDay = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Media: [{ ...base, capturedAt: '2026-10-29' }] })),
  );
  assert.ok(errors(nextDay).some((i) => i.code === 'capture_future'));
});

test('minimum booking days cannot exceed the database whole-number range', async () => {
  const overflow = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Rates: [{ ...rate(), minBookingDays: 2147483648 }] })),
  );
  assert.ok(errors(overflow).some((i) => i.field === 'minBookingDays' && i.code === 'range'));
  const maximum = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Rates: [{ ...rate(), minBookingDays: 2147483647 }] })),
  );
  assert.equal(errors(maximum).length, 0);
});

test('v2 accepts only the five media kinds implemented by the live legacy service', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 9, 28, 12));
  for (const kind of ['front', 'context', 'night', 'diagram', 'board_video']) {
    const r = await parseImportWorkbook(
      zip(
        parts({
          Sites: [{ ...site(), format: 'digital_led' }],
          Media: [
            {
              siteCode: 'QA-001',
              fileName: kind === 'board_video' ? 'board.mp4' : 'photo.jpg',
              kind,
              capturedAt: '2026-10-27',
            },
          ],
        }),
      ),
    );
    assert.equal(r.version, 'abonten-sites-v2');
    assert.equal(errors(r).length, 0, kind);
  }
  for (const kind of ['wide', 'close_up', 'panorama', 'site_video']) {
    const r = await parseImportWorkbook(
      zip(
        parts({
          Sites: [site()],
          Media: [
            {
              siteCode: 'QA-001',
              fileName: kind === 'site_video' ? 'site.mp4' : 'photo.jpg',
              kind,
            },
          ],
        }),
      ),
    );
    assert.ok(
      errors(r).some((i) => i.field === 'kind' && i.code === 'choice'),
      kind,
    );
  }
  const staticVideo = await parseImportWorkbook(
    zip(
      parts({
        Sites: [site()],
        Media: [{ siteCode: 'QA-001', fileName: 'board.mp4', kind: 'board_video' }],
      }),
    ),
  );
  assert.ok(errors(staticVideo).some((i) => i.code === 'digital_only'));
});

test('v2 rejects explicitly marked v1 properties and visible v1 guide markers', async () => {
  const custom = parts({ Sites: [site()] });
  custom['docProps/custom.xml'] =
    '<Properties><property name="AbontenImportContract"><lpwstr>abonten-sites-v1</lpwstr></property></Properties>';
  await assert.rejects(parseImportWorkbook(zip(custom)), /version/);
  const versionMessage =
    'This workbook uses an unsupported import contract. Download the current v2 template for this portal.';
  await assert.rejects(parseBoundedWorkbook(zip(custom)), { message: versionMessage });
  const visible = parts({ Sites: [site()] });
  visible['xl/workbook.xml'] = visible['xl/workbook.xml'].replace(
    '</sheets>',
    '<sheet name="Instructions" sheetId="5" r:id="r5"/></sheets>',
  );
  visible['xl/_rels/workbook.xml.rels'] = visible['xl/_rels/workbook.xml.rels'].replace(
    '</Relationships>',
    '<Relationship Id="r5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet5.xml"/></Relationships>',
  );
  visible['xl/worksheets/sheet5.xml'] =
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="4">' +
    cell('A4', 'abonten-sites-v1 · Preparation template') +
    '</row></sheetData></worksheet>';
  await assert.rejects(parseImportWorkbook(zip(visible)), /version/);
  await assert.rejects(parseBoundedWorkbook(zip(visible)), { message: versionMessage });
  await assert.rejects(parseBoundedWorkbook(Buffer.from('ordinary malformed bytes')), {
    message:
      'The workbook is malformed or unsupported. Use the import template and remove active content.',
  });
  visible['xl/worksheets/sheet5.xml'] = visible['xl/worksheets/sheet5.xml'].replace(
    'abonten-sites-v1',
    'abonten-sites-v2',
  );
  assert.equal(errors(await parseImportWorkbook(zip(visible))).length, 0);
  assert.equal(errors(await parseImportWorkbook(zip(parts({ Sites: [site()] })))).length, 0);
});

test('legacy completeness warnings describe dated front media and current prices without changing publication policy', async (t) => {
  t.mock.method(Date, 'now', () => Date.UTC(2026, 9, 28, 12));
  const missing = await parseImportWorkbook(
    zip(parts({ Sites: [site()], Faces: [face()], Rates: [rate()] })),
  );
  assert.ok(missing.issues.some((i) => i.code === 'front_photo_required'));
  assert.ok(missing.issues.some((i) => i.code === 'no_current_rate'));
  assert.ok(
    !missing.issues.some((i) => /wide.{0,20}photo|close.up|panorama|site.video/i.test(i.message)),
  );
  const readyFacts = await parseImportWorkbook(
    zip(
      parts({
        Sites: [site()],
        Faces: [face()],
        Rates: [{ ...rate(), effectiveFrom: '2026-10-01' }],
        Media: [
          { siteCode: 'QA-001', fileName: 'front.jpg', kind: 'front', capturedAt: '2026-10-27' },
        ],
      }),
    ),
  );
  assert.deepEqual(
    readyFacts.issues.map((i) => i.code),
    ['draft_only'],
  );
  assert.equal(readyFacts.sites[0].faces[0].dto.area, 48);
});

test('legacy import-only guards retain name bounds, positive dimensions and integer screen values', async () => {
  const r = await parseImportWorkbook(
    zip(
      parts({
        Sites: [{ ...site(), format: 'digital_led', name: 'n'.repeat(161) }],
        Faces: [
          { ...face(), faceLabel: 'f'.repeat(21), width: 0, pixelWidth: 1920.5, spotsPerLoop: 1.5 },
        ],
      }),
    ),
  );
  assert.ok(errors(r).some((i) => i.field === 'name'));
  assert.ok(errors(r).some((i) => i.field === 'faceLabel'));
  assert.ok(errors(r).some((i) => i.field === 'width'));
  assert.ok(errors(r).some((i) => i.field === 'pixelWidth'));
  assert.ok(errors(r).some((i) => i.field === 'spotsPerLoop'));
});
