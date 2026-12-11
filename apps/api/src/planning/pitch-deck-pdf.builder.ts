import * as zlib from 'node:zlib';
import sharp from 'sharp';
import {
  buildPitchDeckSlideModel,
  type ImageCropRect,
  type PitchDeckMediaEntry,
  type PitchDeckPptxInput,
  type TextBoxSpec,
} from './pitch-deck-pptx.builder';

const EMU_PER_PT = 12700;
const BEZIER_K = 0.55228475;

function n(v: number): string {
  const rounded = Math.round(v * 1000) / 1000;
  return Object.is(rounded, -0) ? '0' : String(rounded);
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [0.06, 0.09, 0.16];
  return [
    parseInt(clean.slice(0, 2), 16) / 255,
    parseInt(clean.slice(2, 4), 16) / 255,
    parseInt(clean.slice(4, 6), 16) / 255,
  ];
}

function rgbFill(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return `${n(r)} ${n(g)} ${n(b)} rg`;
}

function rgbStroke(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return `${n(r)} ${n(g)} ${n(b)} RG`;
}

/** Map Unicode characters into WinAnsi (Windows-1252) byte codes with clean ASCII fallbacks. */
const WIN_ANSI_EXT: Record<number, number> = {
  0x20ac: 0x80, // €
  0x201a: 0x82, // ‚
  0x0192: 0x83, // ƒ
  0x201e: 0x84, // „
  0x2026: 0x85, // …
  0x2020: 0x86, // †
  0x2021: 0x87, // ‡
  0x02c6: 0x88, // ˆ
  0x2030: 0x89, // ‰
  0x0160: 0x8a, // Š
  0x2039: 0x8b, // ‹
  0x0152: 0x8c, // Œ
  0x017d: 0x8e, // Ž
  0x2018: 0x91, // ‘
  0x2019: 0x92, // ’
  0x201c: 0x93, // “
  0x201d: 0x94, // ”
  0x2022: 0x95, // •
  0x2013: 0x96, // –
  0x2014: 0x97, // —
  0x02dc: 0x98, // ˜
  0x2122: 0x99, // ™
  0x0161: 0x9a, // š
  0x203a: 0x9b, // ›
  0x0153: 0x9c, // œ
  0x017e: 0x9e, // ž
  0x0178: 0x9f, // Ÿ
};

function sanitizeForWinAnsi(text: string): string {
  return text
    .replace(/\u2605/g, '*') // ★
    .replace(/\u20a6/g, 'NGN ') // ₦
    .replace(/\u20b5/g, 'GHS ') // ₵
    .replace(/\u2192/g, '->') // →
    .replace(/\u25a0/g, '*') // ■
    .replace(/\u2265/g, '>=') // ≥
    .replace(/\u2264/g, '<=') // ≤
    .replace(/\u00a0/g, ' '); // nbsp
}

function encodePdfWinAnsiLiteral(raw: string): string {
  const clean = sanitizeForWinAnsi(raw);
  let out = '(';
  for (let i = 0; i < clean.length; i++) {
    const cp = clean.charCodeAt(i);
    let byte: number;
    if (cp >= 0x20 && cp <= 0x7e) {
      byte = cp;
    } else if (cp >= 0xa0 && cp <= 0xff) {
      byte = cp;
    } else if (WIN_ANSI_EXT[cp] !== undefined) {
      byte = WIN_ANSI_EXT[cp];
    } else if (cp === 0x09 || cp === 0x0a || cp === 0x0d) {
      byte = 0x20;
    } else {
      continue;
    }

    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) {
      out += `\\${String.fromCharCode(byte)}`;
    } else if (byte >= 0x80) {
      out += `\\${byte.toString(8).padStart(3, '0')}`;
    } else {
      out += String.fromCharCode(byte);
    }
  }
  return `${out})`;
}

/** Approximate Helvetica / Helvetica-Bold string width in points for clean wrapping & alignment. */
function measureHelveticaWidth(raw: string, sizePt: number, bold: boolean): number {
  const text = sanitizeForWinAnsi(raw);
  let units = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ') {
      units += 0.28;
    } else if ("ilIjft.,:;!|'·•".includes(ch)) {
      units += 0.28;
    } else if ('r()-/–'.includes(ch)) {
      units += 0.36;
    } else if ('mwMW@%—'.includes(ch)) {
      units += 0.84;
    } else if ('GOQDHNU'.includes(ch)) {
      units += 0.72;
    } else if (ch >= 'A' && ch <= 'Z') {
      units += 0.65;
    } else if (ch >= '0' && ch <= '9') {
      units += 0.56;
    } else {
      units += 0.53;
    }
  }
  return units * sizePt * (bold ? 1.05 : 1);
}

function wrapTextToWidth(
  raw: string,
  maxWidthPt: number,
  sizePt: number,
  bold: boolean,
): string[] {
  const cleaned = sanitizeForWinAnsi(raw).replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (measureHelveticaWidth(cleaned, sizePt, bold) <= maxWidthPt) {
    return [cleaned];
  }

  const words = cleaned.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (measureHelveticaWidth(candidate, sizePt, bold) <= maxWidthPt) {
      current = candidate;
      continue;
    }
    if (current) {
      lines.push(current);
      current = '';
    }
    if (measureHelveticaWidth(word, sizePt, bold) <= maxWidthPt) {
      current = word;
    } else {
      // Break an exceptionally long unspaced token safely so it never overflows the box
      let chunk = '';
      for (const ch of word) {
        if (chunk && measureHelveticaWidth(chunk + ch, sizePt, bold) > maxWidthPt) {
          lines.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      current = chunk;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function buildRoundedRectPath(x: number, y: number, w: number, h: number, radius: number): string {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  if (r <= 0.1) return `${n(x)} ${n(y)} ${n(w)} ${n(h)} re`;
  const k = r * BEZIER_K;
  const x0 = x;
  const y0 = y;
  const x1 = x + w;
  const y1 = y + h;
  return [
    `${n(x0 + r)} ${n(y0)} m`,
    `${n(x1 - r)} ${n(y0)} l`,
    `${n(x1 - r + k)} ${n(y0)} ${n(x1)} ${n(y0 + r - k)} ${n(x1)} ${n(y0 + r)} c`,
    `${n(x1)} ${n(y1 - r)} l`,
    `${n(x1)} ${n(y1 - r + k)} ${n(x1 - r + k)} ${n(y1)} ${n(x1 - r)} ${n(y1)} c`,
    `${n(x0 + r)} ${n(y1)} l`,
    `${n(x0 + r - k)} ${n(y1)} ${n(x0)} ${n(y1 - r + k)} ${n(x0)} ${n(y1 - r)} c`,
    `${n(x0)} ${n(y0 + r)} l`,
    `${n(x0)} ${n(y0 + r - k)} ${n(x0 + r - k)} ${n(y0)} ${n(x0 + r)} ${n(y0)} c`,
    'h',
  ].join('\n');
}

function buildEllipsePath(x: number, y: number, w: number, h: number): string {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rx = w / 2;
  const ry = h / 2;
  const kx = rx * BEZIER_K;
  const ky = ry * BEZIER_K;
  return [
    `${n(cx + rx)} ${n(cy)} m`,
    `${n(cx + rx)} ${n(cy + ky)} ${n(cx + kx)} ${n(cy + ry)} ${n(cx)} ${n(cy + ry)} c`,
    `${n(cx - kx)} ${n(cy + ry)} ${n(cx - rx)} ${n(cy + ky)} ${n(cx - rx)} ${n(cy)} c`,
    `${n(cx - rx)} ${n(cy - ky)} ${n(cx - kx)} ${n(cy - ry)} ${n(cx)} ${n(cy - ry)} c`,
    `${n(cx + kx)} ${n(cy - ry)} ${n(cx + rx)} ${n(cy - ky)} ${n(cx + rx)} ${n(cy)} c`,
    'h',
  ].join('\n');
}

function renderBoxOps(box: TextBoxSpec, pageH: number): string {
  const px = box.x / EMU_PER_PT;
  const pw = box.w / EMU_PER_PT;
  const ph = box.h / EMU_PER_PT;
  const py = pageH - (box.y + box.h) / EMU_PER_PT;
  const ops: string[] = [];

  if (box.fillHex || box.borderHex) {
    ops.push('q');
    if (box.fillHex) ops.push(rgbFill(box.fillHex));
    if (box.borderHex) {
      ops.push(rgbStroke(box.borderHex));
      ops.push('0.9 w');
    }
    const shape = box.shape ?? 'roundRect';
    if (shape === 'ellipse') {
      ops.push(buildEllipsePath(px, py, pw, ph));
    } else if (shape === 'rect') {
      ops.push(`${n(px)} ${n(py)} ${n(pw)} ${n(ph)} re`);
    } else {
      ops.push(buildRoundedRectPath(px, py, pw, ph, Math.min(8, pw * 0.1, ph * 0.14)));
    }
    ops.push(box.fillHex && box.borderHex ? 'B' : box.fillHex ? 'f' : 'S');
    ops.push('Q');
  }

  const nonEmptyParagraphs = box.paragraphs.filter((p) => p.text.trim().length > 0);
  if (nonEmptyParagraphs.length === 0) return ops.join('\n');

  const isTinyBadge = pw <= 36 || ph <= 28;
  const padX = isTinyBadge ? 2 : 7.2;
  const padY = isTinyBadge ? 1.5 : 5.2;
  const availW = Math.max(8, pw - padX * 2);
  const availH = Math.max(8, ph - padY * 2);

  interface LaidOutLine {
    text: string;
    sizePt: number;
    bold: boolean;
    colorHex: string;
    align: 'l' | 'ctr' | 'r';
    lineH: number;
    gapAfter: number;
  }

  const layoutAtScale = (scale: number): { lines: LaidOutLine[]; totalH: number } => {
    const laid: LaidOutLine[] = [];
    let totalH = 0;
    nonEmptyParagraphs.forEach((p, pIdx) => {
      const sz = Math.max(6.5, (p.sizePt ?? 11) * scale);
      const bold = Boolean(p.bold);
      const wrapped = wrapTextToWidth(p.text, availW, sz, bold);
      const lineH = sz * 1.24;
      const paraGap = pIdx < nonEmptyParagraphs.length - 1 ? sz * 0.24 : 0;
      wrapped.forEach((lineText, lIdx) => {
        const gapAfter = lIdx === wrapped.length - 1 ? paraGap : 0;
        laid.push({
          text: lineText,
          sizePt: sz,
          bold,
          colorHex: p.colorHex ?? '0F172A',
          align: p.align ?? 'l',
          lineH,
          gapAfter,
        });
        totalH += lineH + gapAfter;
      });
    });
    return { lines: laid, totalH };
  };

  let scale = 1;
  let layout = layoutAtScale(scale);
  while (layout.totalH > availH && scale > 0.68) {
    scale = Math.max(0.68, scale - 0.06);
    layout = layoutAtScale(scale);
  }

  ops.push('q');
  ops.push(`${n(px)} ${n(py)} ${n(pw)} ${n(ph)} re W n`);

  let curTop = py + ph - padY - Math.max(0, (availH - layout.totalH) / 2);
  for (const line of layout.lines) {
    const baselineY = curTop - line.sizePt * 0.85;
    const lineW = measureHelveticaWidth(line.text, line.sizePt, line.bold);
    let tx = px + padX;
    if (line.align === 'ctr') {
      tx = px + padX + Math.max(0, (availW - lineW) / 2);
    } else if (line.align === 'r') {
      tx = px + pw - padX - lineW;
    }
    const fontKey = line.bold ? '/F2' : '/F1';
    ops.push(
      `BT ${fontKey} ${n(line.sizePt)} Tf ${rgbFill(line.colorHex)} 1 0 0 1 ${n(tx)} ${n(baselineY)} Tm ${encodePdfWinAnsiLiteral(line.text)} Tj ET`,
    );
    curTop -= line.lineH + line.gapAfter;
  }

  ops.push('Q');
  return ops.join('\n');
}

interface PreparedPdfImage {
  jpeg: Buffer;
  width: number;
  height: number;
}

async function prepareJpegForPdf(
  media: PitchDeckMediaEntry,
  srcRect?: ImageCropRect,
): Promise<PreparedPdfImage | null> {
  try {
    let pipeline = sharp(media.data);
    const meta = await pipeline.metadata();
    const origW = meta.width ?? 0;
    const origH = meta.height ?? 0;
    if (origW <= 0 || origH <= 0) return null;

    if (srcRect && (srcRect.l > 0 || srcRect.t > 0 || srcRect.r > 0 || srcRect.b > 0)) {
      const left = Math.max(0, Math.min(origW - 1, Math.round((srcRect.l / 100000) * origW)));
      const top = Math.max(0, Math.min(origH - 1, Math.round((srcRect.t / 100000) * origH)));
      const right = Math.max(0, Math.round((srcRect.r / 100000) * origW));
      const bottom = Math.max(0, Math.round((srcRect.b / 100000) * origH));
      const cropW = Math.max(1, Math.min(origW - left, origW - left - right));
      const cropH = Math.max(1, Math.min(origH - top, origH - top - bottom));
      pipeline = pipeline.extract({ left, top, width: cropW, height: cropH });
    }

    const { data, info } = await pipeline
      .resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .toColorspace('srgb')
      .jpeg({ quality: 86, progressive: false, mozjpeg: false })
      .toBuffer({ resolveWithObject: true });

    if (!data || data.length === 0 || info.width <= 0 || info.height <= 0) return null;
    return { jpeg: data, width: info.width, height: info.height };
  } catch {
    return null;
  }
}

/**
 * Build a print-ready landscape 16:9 PDF 1.4 Client Pitch Pack & Buying Intention Deck
 * from the exact same shared slide model as `.pptx` (`buildPitchDeckSlideModel`).
 *
 * STRICT CONFIDENTIALITY INVARIANT (#1037, #1048):
 * Inherits strict client commercial & audience projection from buildPitchDeckSlideModel() —
 * zero private agency buy rates, discounts, principal margin, or internal notes appear.
 */
export async function buildPitchDeckPdf(input: PitchDeckPptxInput): Promise<Buffer> {
  const model = buildPitchDeckSlideModel(input);
  const pageW = model.slideWidthEmu / EMU_PER_PT;
  const pageH = model.slideHeightEmu / EMU_PER_PT;

  const mediaByRelTarget = new Map<string, PitchDeckMediaEntry>(
    model.mediaEntries.map((m) => [m.relTarget, m]),
  );

  // Prepare deduplicated JPEG XObjects for all embedded images
  const imageCache = new Map<string, { imgName: string; prepared: PreparedPdfImage }>();
  const orderedImages: { imgName: string; prepared: PreparedPdfImage; objId: number }[] = [];
  let imgCounter = 0;

  // Map (slideIndex, pictureIndex) -> imgName | null
  const slidePicMap: Array<Array<string | null>> = [];

  for (const slide of model.slides) {
    const relById = new Map(slide.imageRels.map((r) => [r.rId, r.target]));
    const perSlide: Array<string | null> = [];
    for (const pic of slide.pictures) {
      const relTarget = relById.get(pic.rId);
      const media = relTarget ? mediaByRelTarget.get(relTarget) : undefined;
      if (!media) {
        perSlide.push(null);
        continue;
      }
      const cropKey = pic.srcRect
        ? `${pic.srcRect.l},${pic.srcRect.t},${pic.srcRect.r},${pic.srcRect.b}`
        : 'full';
      const cacheKey = `${media.name}:${cropKey}`;
      const cached = imageCache.get(cacheKey);
      if (cached) {
        perSlide.push(cached.imgName);
        continue;
      }
      const prepared = await prepareJpegForPdf(media, pic.srcRect);
      if (!prepared) {
        perSlide.push(null);
        continue;
      }
      imgCounter += 1;
      const imgName = `Im${imgCounter}`;
      imageCache.set(cacheKey, { imgName, prepared });
      orderedImages.push({ imgName, prepared, objId: 0 });
      perSlide.push(imgName);
    }
    slidePicMap.push(perSlide);
  }

  // Assign PDF object numbers:
  // 1: Catalog, 2: Pages, 3: Helvetica (/F1), 4: Helvetica-Bold (/F2)
  // 5..(4 + orderedImages.length): Image XObjects
  // Next: pairs of (contentStreamObjId, pageObjId) per slide
  let nextObjId = 5;
  for (const img of orderedImages) {
    img.objId = nextObjId++;
  }
  const imgObjByName = new Map(orderedImages.map((i) => [i.imgName, i.objId]));

  const pageRecords: Array<{
    contentObjId: number;
    pageObjId: number;
    compressedStream: Buffer;
    usedImageNames: string[];
  }> = [];

  model.slides.forEach((slide, sIdx) => {
    const ops: string[] = [];
    // Slide background
    ops.push(`q ${rgbFill(slide.bgHex)} 0 0 ${n(pageW)} ${n(pageH)} re f Q`);

    for (const box of slide.boxes) {
      const boxOps = renderBoxOps(box, pageH);
      if (boxOps) ops.push(boxOps);
    }

    const usedImageNames = new Set<string>();
    const picNames = slidePicMap[sIdx] ?? [];
    slide.pictures.forEach((pic, pIdx) => {
      const px = pic.x / EMU_PER_PT;
      const pw = pic.w / EMU_PER_PT;
      const ph = pic.h / EMU_PER_PT;
      const py = pageH - (pic.y + pic.h) / EMU_PER_PT;
      const imgName = picNames[pIdx];
      if (imgName) {
        usedImageNames.add(imgName);
        ops.push(`q ${n(pw)} 0 0 ${n(ph)} ${n(px)} ${n(py)} cm /${imgName} Do Q`);
        ops.push(`q 0.75 w ${rgbStroke('CBD5E1')} ${n(px)} ${n(py)} ${n(pw)} ${n(ph)} re S Q`);
      } else {
        ops.push(
          `q 0.75 w ${rgbFill('F1F5F9')} ${rgbStroke('CBD5E1')} ${n(px)} ${n(py)} ${n(pw)} ${n(ph)} re B Q`,
        );
      }
    });

    const contentStream = Buffer.from(ops.join('\n'), 'latin1');
    const compressedStream = zlib.deflateSync(contentStream);
    const contentObjId = nextObjId++;
    const pageObjId = nextObjId++;
    pageRecords.push({
      contentObjId,
      pageObjId,
      compressedStream,
      usedImageNames: [...usedImageNames],
    });
  });

  // Assemble PDF binary with exact byte offsets
  const chunks: Buffer[] = [];
  let offset = 0;
  const offsets: number[] = [0]; // index 0 = free entry

  const pushBuf = (b: Buffer) => {
    chunks.push(b);
    offset += b.length;
  };
  const pushStr = (s: string) => pushBuf(Buffer.from(s, 'latin1'));

  pushBuf(Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  const writeObj = (objId: number, body: Buffer | string) => {
    offsets[objId] = offset;
    pushStr(`${objId} 0 obj\n`);
    if (typeof body === 'string') pushStr(body);
    else pushBuf(body);
    pushStr('\nendobj\n');
  };

  const kidsRef = pageRecords.map((p) => `${p.pageObjId} 0 R`).join(' ');
  writeObj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  writeObj(2, `<< /Type /Pages /Kids [${kidsRef}] /Count ${pageRecords.length} >>`);
  writeObj(
    3,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  );
  writeObj(
    4,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
  );

  for (const img of orderedImages) {
    const dict = `<< /Type /XObject /Subtype /Image /Width ${img.prepared.width} /Height ${img.prepared.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.prepared.jpeg.length} >>\nstream\n`;
    const body = Buffer.concat([
      Buffer.from(dict, 'latin1'),
      img.prepared.jpeg,
      Buffer.from('\nendstream', 'latin1'),
    ]);
    writeObj(img.objId, body);
  }

  for (const page of pageRecords) {
    const streamDict = `<< /Length ${page.compressedStream.length} /Filter /FlateDecode >>\nstream\n`;
    const streamBody = Buffer.concat([
      Buffer.from(streamDict, 'latin1'),
      page.compressedStream,
      Buffer.from('\nendstream', 'latin1'),
    ]);
    writeObj(page.contentObjId, streamBody);

    const xobjEntries = page.usedImageNames
      .map((name) => `/${name} ${imgObjByName.get(name)} 0 R`)
      .join(' ');
    const xobjPart = xobjEntries ? ` /XObject << ${xobjEntries} >>` : '';
    writeObj(
      page.pageObjId,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(pageW)} ${n(pageH)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjPart} >> /Contents ${page.contentObjId} 0 R >>`,
    );
  }

  const xrefOffset = offset;
  const totalObjs = nextObjId;
  let xref = `xref\n0 ${totalObjs}\n0000000000 65535 f \n`;
  for (let i = 1; i < totalObjs; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pushStr(xref);
  pushStr(
    `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
  );

  return Buffer.concat(chunks);
}
