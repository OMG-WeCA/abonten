/**
 * Pure-Node executive PDF 1.4 & CSV report generator (SPEC.md §5.7).
 * Zero headless-browser dependency; produces brandable OMD-styled executive PDFs
 * with byte-accurate xref tables and CSV exports hardened against formula injection.
 */

export interface PdfKpiItem {
  label: string;
  value: string;
  sublabel?: string;
  accent?: 'red' | 'green' | 'blue' | 'amber';
}

export interface PdfTableColumn {
  header: string;
  width: number; // points (total <= 515pt on A4 portrait with 40pt margins)
  align?: 'left' | 'right';
}

export interface PdfExecutiveReportSpec {
  title: string;
  subtitle: string;
  organizationName: string;
  generatedAtIso: string;
  kpis: PdfKpiItem[];
  sectionTitle: string;
  columns: PdfTableColumn[];
  rows: string[][];
  summaryLines: string[];
  footerNote?: string;
}

/** Neutralize spreadsheet formula triggers and RFC-4180 quote CSV cells safely. */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function buildCsvBuffer(headers: string[], rows: unknown[][]): Buffer {
  const lines = [
    headers.map((h) => escapeCsvCell(h)).join(','),
    ...rows.map((r) => r.map((cell) => escapeCsvCell(cell)).join(',')),
  ];
  return Buffer.from(`${lines.join('\r\n')}\r\n`, 'utf8');
}

/** Normalize Unicode punctuation to clean WinAnsi/ASCII for standard Helvetica PDF Type1 font. */
function pdfSafeText(input: string): string {
  return input
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u00b7/g, '|')
    .replace(/\u00d7/g, 'x')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function pdfEscape(input: string): string {
  return pdfSafeText(input).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function truncateForWidth(text: string, maxWidthPt: number, fontSize: number): string {
  const safe = pdfSafeText(text);
  const avgCharW = fontSize * 0.54;
  const maxChars = Math.max(4, Math.floor((maxWidthPt - 6) / avgCharW));
  if (safe.length <= maxChars) return safe;
  return `${safe.slice(0, Math.max(1, maxChars - 3))}...`;
}

function accentRgb(accent: PdfKpiItem['accent']): string {
  switch (accent) {
    case 'green':
      return '0.086 0.639 0.290';
    case 'blue':
      return '0.145 0.388 0.922';
    case 'amber':
      return '0.851 0.467 0.024';
    default:
      return '0.894 0.000 0.169'; // OMD Brand Red #E4002B
  }
}

/**
 * Generate a valid, multi-page PDF 1.4 Buffer styled with Abonten's OMD navy/red palette.
 * A4 portrait: 595 x 842 pt.
 */
export function buildExecutivePdf(spec: PdfExecutiveReportSpec): Buffer {
  const PAGE_W = 595;
  const PAGE_H = 842;
  const MARGIN_X = 40;
  const CONTENT_W = PAGE_W - MARGIN_X * 2; // 515pt

  const pages: string[][] = [];
  let ops: string[] = [];

  const drawRect = (
    x: number,
    yTop: number,
    w: number,
    h: number,
    fillRgb: string | null,
    strokeRgb?: string,
  ) => {
    const yPdf = PAGE_H - yTop - h;
    if (fillRgb && strokeRgb) {
      ops.push(`q ${fillRgb} rg ${strokeRgb} RG 0.6 w ${x.toFixed(2)} ${yPdf.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re B Q`);
    } else if (fillRgb) {
      ops.push(`q ${fillRgb} rg ${x.toFixed(2)} ${yPdf.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f Q`);
    } else if (strokeRgb) {
      ops.push(`q ${strokeRgb} RG 0.6 w ${x.toFixed(2)} ${yPdf.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S Q`);
    }
  };

  const drawText = (
    x: number,
    yTop: number,
    text: string,
    fontSize: number,
    rgb: string,
    bold = false,
  ) => {
    const yPdf = PAGE_H - yTop - fontSize * 0.85;
    const font = bold ? 'F2' : 'F1';
    ops.push(
      `BT /${font} ${fontSize} Tf ${rgb} rg 1 0 0 1 ${x.toFixed(2)} ${yPdf.toFixed(2)} Tm (${pdfEscape(text)}) Tj ET`,
    );
  };

  const drawHeader = (pageNumber: number) => {
    // OMD Navy Header Banner (#0A0E27)
    drawRect(0, 0, PAGE_W, pageNumber === 1 ? 104 : 62, '0.039 0.055 0.153');
    // OMD Brand Red Accent Strip (#E4002B)
    drawRect(0, pageNumber === 1 ? 104 : 62, PAGE_W, 4, '0.894 0.000 0.169');

    // Brand badge
    drawRect(MARGIN_X, 18, 22, 22, '0.894 0.000 0.169');
    drawText(MARGIN_X + 7, 23, 'A', 13, '1 1 1', true);
    drawText(MARGIN_X + 30, 23, 'ABONTEN OOH PLATFORM', 10, '0.78 0.83 0.94', true);
    drawText(
      PAGE_W - MARGIN_X - 185,
      23,
      truncateForWidth(spec.organizationName, 185, 9),
      9,
      '0.78 0.83 0.94',
      false,
    );

    if (pageNumber === 1) {
      drawText(MARGIN_X, 50, truncateForWidth(spec.title, CONTENT_W, 18), 18, '1 1 1', true);
      drawText(
        MARGIN_X,
        74,
        truncateForWidth(spec.subtitle, CONTENT_W - 140, 9.5),
        9.5,
        '0.72 0.78 0.90',
        false,
      );
      drawText(
        PAGE_W - MARGIN_X - 140,
        74,
        `UTC ${spec.generatedAtIso.slice(0, 16).replace('T', ' ')}`,
        8.5,
        '0.65 0.72 0.85',
        false,
      );
    } else {
      drawText(
        MARGIN_X,
        42,
        truncateForWidth(`${spec.title} (continued)`, CONTENT_W, 11),
        11,
        '1 1 1',
        true,
      );
    }
  };

  const drawTableHeader = (yTop: number) => {
    drawRect(MARGIN_X, yTop, CONTENT_W, 22, '0.075 0.102 0.227');
    let cx = MARGIN_X + 6;
    for (const col of spec.columns) {
      drawText(cx, yTop + 6, truncateForWidth(col.header.toUpperCase(), col.width, 7.5), 7.5, '1 1 1', true);
      cx += col.width;
    }
  };

  // Start Page 1
  drawHeader(1);
  let cursorY = 124;

  // KPI cards (up to 4 in one row)
  const kpis = spec.kpis.slice(0, 4);
  if (kpis.length > 0) {
    const gap = 10;
    const cardW = (CONTENT_W - gap * (kpis.length - 1)) / kpis.length;
    kpis.forEach((kpi, idx) => {
      const kx = MARGIN_X + idx * (cardW + gap);
      drawRect(kx, cursorY, cardW, 64, '0.965 0.970 0.985', '0.86 0.88 0.93');
      drawRect(kx, cursorY + 8, 3, 48, accentRgb(kpi.accent));
      drawText(kx + 10, cursorY + 10, truncateForWidth(kpi.label.toUpperCase(), cardW - 14, 7), 7, '0.35 0.40 0.50', true);
      drawText(kx + 10, cursorY + 25, truncateForWidth(kpi.value, cardW - 14, 12.5), 12.5, '0.04 0.06 0.15', true);
      if (kpi.sublabel) {
        drawText(kx + 10, cursorY + 46, truncateForWidth(kpi.sublabel, cardW - 14, 7.5), 7.5, accentRgb(kpi.accent), false);
      }
    });
    cursorY += 80;
  }

  // Section heading
  drawText(MARGIN_X, cursorY, spec.sectionTitle.toUpperCase(), 9.5, '0.04 0.06 0.15', true);
  cursorY += 16;
  drawTableHeader(cursorY);
  cursorY += 24;

  // Table rows with automatic pagination
  const ROW_H = 22;
  const BOTTOM_LIMIT = PAGE_H - 96;

  if (spec.rows.length === 0) {
    drawRect(MARGIN_X, cursorY, CONTENT_W, 28, '0.97 0.97 0.98', '0.88 0.90 0.94');
    drawText(MARGIN_X + 10, cursorY + 9, 'No records in this reporting scope.', 9, '0.40 0.45 0.55', false);
    cursorY += 36;
  } else {
    spec.rows.forEach((row, rowIdx) => {
      if (cursorY + ROW_H > BOTTOM_LIMIT) {
        pages.push(ops);
        ops = [];
        drawHeader(pages.length + 1);
        cursorY = 82;
        drawTableHeader(cursorY);
        cursorY += 24;
      }
      const bg = rowIdx % 2 === 0 ? '1 1 1' : '0.968 0.974 0.988';
      drawRect(MARGIN_X, cursorY, CONTENT_W, ROW_H, bg, '0.90 0.92 0.95');
      let cx = MARGIN_X + 6;
      spec.columns.forEach((col, colIdx) => {
        const val = row[colIdx] ?? '';
        drawText(
          cx,
          cursorY + 6.5,
          truncateForWidth(val, col.width - 4, 8),
          8,
          '0.10 0.14 0.22',
          colIdx === 0,
        );
        cx += col.width;
      });
      cursorY += ROW_H;
    });
  }

  // Summary / Reconciliation Box
  if (spec.summaryLines.length > 0) {
    const boxH = 24 + spec.summaryLines.length * 14;
    if (cursorY + boxH + 20 > PAGE_H - 58) {
      pages.push(ops);
      ops = [];
      drawHeader(pages.length + 1);
      cursorY = 82;
    } else {
      cursorY += 16;
    }
    drawRect(MARGIN_X, cursorY, CONTENT_W, boxH, '0.965 0.972 0.988', '0.84 0.87 0.93');
    drawRect(MARGIN_X, cursorY, 3, boxH, '0.039 0.055 0.153');
    drawText(MARGIN_X + 12, cursorY + 8, 'RECONCILIATION & GOVERNANCE NOTES', 8, '0.04 0.06 0.15', true);
    spec.summaryLines.forEach((line, idx) => {
      drawText(
        MARGIN_X + 12,
        cursorY + 22 + idx * 14,
        truncateForWidth(line, CONTENT_W - 24, 8.5),
        8.5,
        '0.20 0.24 0.34',
        false,
      );
    });
  }

  pages.push(ops);

  // Stamp footer onto every page with page count
  const totalPages = pages.length;
  const footerNote =
    spec.footerNote ??
    'Abonten OOH Platform | OMG WeCA | Derived strictly from verified bookings & immutable POP records (SPEC 5.7)';

  const finalizedStreams = pages.map((pageOps, idx) => {
    const footerOps = [...pageOps];
    const lineY = PAGE_H - 36;
    footerOps.push(`q 0.85 0.87 0.92 RG 0.5 w ${MARGIN_X} ${lineY} m ${PAGE_W - MARGIN_X} ${lineY} l S Q`);
    footerOps.push(
      `BT /F1 7.5 Tf 0.42 0.46 0.55 rg 1 0 0 1 ${MARGIN_X} 22 Tm (${pdfEscape(truncateForWidth(footerNote, CONTENT_W - 70, 7.5))}) Tj ET`,
    );
    footerOps.push(
      `BT /F2 7.5 Tf 0.25 0.30 0.40 rg 1 0 0 1 ${PAGE_W - MARGIN_X - 55} 22 Tm (Page ${idx + 1} of ${totalPages}) Tj ET`,
    );
    return footerOps.join('\n');
  });

  // Assemble PDF 1.4 objects
  // Object 1: Catalog, 2: Pages, 3: Helvetica Regular, 4: Helvetica Bold
  // Then for each page i: (5 + 2*i) = Page object, (6 + 2*i) = Content stream
  const objects: string[] = [];
  const pageObjNums: number[] = [];

  for (let i = 0; i < finalizedStreams.length; i++) {
    pageObjNums.push(5 + i * 2);
  }

  objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pageObjNums.length} >>\nendobj\n`,
  );
  objects.push(
    `3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`,
  );
  objects.push(
    `4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n`,
  );

  finalizedStreams.forEach((stream, i) => {
    const pageNum = 5 + i * 2;
    const contentNum = 6 + i * 2;
    const streamLen = Buffer.byteLength(stream, 'latin1');
    objects.push(
      `${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentNum} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentNum} 0 obj\n<< /Length ${streamLen} >>\nstream\n${stream}\nendstream\nendobj\n`,
    );
  });

  const chunks: string[] = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  let offset = Buffer.byteLength(chunks[0], 'latin1');
  const xrefOffsets: number[] = [0];

  for (const obj of objects) {
    xrefOffsets.push(offset);
    chunks.push(obj);
    offset += Buffer.byteLength(obj, 'latin1');
  }

  const xrefStart = offset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i < xrefOffsets.length; i++) {
    xrefLines.push(`${String(xrefOffsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(xrefLines.join(''), trailer);

  return Buffer.from(chunks.join(''), 'latin1');
}
