import type { PlanVersionAudienceSnapshot } from '@abonten/contracts/plan-versions';
import {
  budgetBasisLabel,
  projectClientCommercialSummary,
  type ClientPlanCommercialLine,
  type ClientPlanCommercialSummary,
  type PlanCommercialSummary,
} from './plan-commercial';
import {
  formatAsTierLabel,
  formatPlanningObjectiveLabel,
  projectClientAudienceSnapshot,
  resolveClientCostReachSeries,
} from './cost-reach-chart.builder';
import { formatMarketTimestamp } from './media-schedule-xlsx.builder';
import { buildZipBuffer, xmlEscape, type ZipEntryInput } from './ooxml-zip';

export interface ImageDimensions {
  width: number;
  height: number;
}

export interface ImageCropRect {
  l: number;
  t: number;
  r: number;
  b: number;
}

export interface ComputedImagePlacement {
  x: number;
  y: number;
  w: number;
  h: number;
  srcRect?: ImageCropRect;
  letterboxed: boolean;
}

/**
 * Read pixel width & height from PNG (IHDR) or JPEG (SOF0..SOF15) buffers
 * with zero external dependencies (#1087).
 */
export function getImageDimensions(data: Buffer): ImageDimensions | null {
  if (!data || data.length < 24) return null;

  // PNG: 8-byte signature + IHDR chunk (width at 16, height at 20)
  if (
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    return width > 0 && height > 0 ? { width, height } : null;
  }

  // JPEG: SOI (FF D8) then walk markers to SOF
  if (data[0] === 0xff && data[1] === 0xd8) {
    let i = 2;
    while (i + 3 < data.length) {
      while (i < data.length && data[i] === 0xff) i += 1;
      if (i >= data.length) break;
      const marker = data[i++];
      if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue; // standalone
      if (i + 1 >= data.length) break;
      const segLen = data.readUInt16BE(i);
      if (segLen < 2 || i + segLen > data.length) break;
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSof && i + 6 < data.length) {
        const height = data.readUInt16BE(i + 3);
        const width = data.readUInt16BE(i + 5);
        return width > 0 && height > 0 ? { width, height } : null;
      }
      i += segLen;
    }
  }

  return null;
}

/**
 * Compute undistorted OOXML picture placement (#1087):
 * - Portrait photos in 'auto' mode fit cleanly ('contain') inside the frame so the full
 *   billboard structure & street context stay intact without vertical cropping or squash.
 * - Landscape/square photos (and 'cover' mode for maps) use exact OOXML <a:srcRect>
 *   centre-crop (in 1/1000th % units) to fill the box with zero aspect-ratio distortion.
 */
export function computeImagePlacement(
  imgDims: ImageDimensions | null,
  box: { x: number; y: number; w: number; h: number },
  mode: 'auto' | 'cover' | 'contain' = 'auto',
): ComputedImagePlacement {
  if (!imgDims || imgDims.width <= 0 || imgDims.height <= 0 || box.w <= 0 || box.h <= 0) {
    return { ...box, letterboxed: false };
  }

  const srcRatio = imgDims.width / imgDims.height;
  const boxRatio = box.w / box.h;
  const effectiveMode =
    mode === 'auto' ? (imgDims.width < imgDims.height ? 'contain' : 'cover') : mode;

  if (effectiveMode === 'contain') {
    if (srcRatio < boxRatio) {
      const h = box.h;
      const w = Math.max(1, Math.round(h * srcRatio));
      const x = box.x + Math.round((box.w - w) / 2);
      return { x, y: box.y, w, h, letterboxed: Math.abs(box.w - w) > 20000 };
    }
    const w = box.w;
    const h = Math.max(1, Math.round(w / srcRatio));
    const y = box.y + Math.round((box.h - h) / 2);
    return { x: box.x, y, w, h, letterboxed: Math.abs(box.h - h) > 20000 };
  }

  // 'cover': exact centre-crop via <a:srcRect> (100000 = 100%)
  if (Math.abs(srcRatio - boxRatio) / boxRatio < 0.01) {
    return { ...box, letterboxed: false };
  }
  if (srcRatio > boxRatio) {
    const keepW = boxRatio / srcRatio;
    const crop = Math.max(0, Math.min(45000, Math.round(((1 - keepW) / 2) * 100000)));
    return { ...box, srcRect: { l: crop, t: 0, r: crop, b: 0 }, letterboxed: false };
  }
  const keepH = srcRatio / boxRatio;
  const crop = Math.max(0, Math.min(45000, Math.round(((1 - keepH) / 2) * 100000)));
  return { ...box, srcRect: { l: 0, t: crop, r: 0, b: crop }, letterboxed: false };
}

export interface EmbeddedSlideImage {
  data: Buffer;
  ext: 'png' | 'jpg';
}

export interface PitchDeckPptxInput {
  versionNumber: number;
  versionStatus: string;
  lockedAtIso: string;
  approvedAtIso?: string | null;
  campaignName: string;
  agencyName: string;
  clientName: string;
  flightStart: string | null;
  flightEnd: string | null;
  earliestHoldExpiresAt: string | null;
  agencyCommercial: PlanCommercialSummary;
  audience: PlanVersionAudienceSnapshot | null;
  /** Optional rendered Mapbox Static API corridor map image showing all numbered boards (#1077, #1078). */
  mapImage?: EmbeddedSlideImage | null;
  /** Preferred per-face reference photos keyed by faceId so Face A and Face B never mix photos (#1101). */
  facePhotos?: Record<string, EmbeddedSlideImage>;
  /** Optional site-level fallback reference photos keyed by siteId (#1078). */
  sitePhotos?: Record<string, EmbeddedSlideImage>;
  /** Optional agency buying intention & strategy narrative shown on Slide 1. */
  strategySummary?: string | null;
  /** True when exported directly from a working planning draft before holds/version lock. */
  isIndicativeDraft?: boolean;
}

const SLIDE_W = 12192000; // 13.333 in (16:9 widescreen, EMU)
const SLIDE_H = 6858000; // 7.5 in (EMU)

function fmtMoneyPlain(amount: number, currency: string): string {
  return `${currency} ${Math.round(amount).toLocaleString('en-US')}`;
}

function fmtNumPlain(n: number | null | undefined, digits = 0): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

function inclusiveEnd(exclusiveEnd: string | null): string {
  if (!exclusiveEnd || !/^\d{4}-\d{2}-\d{2}$/.test(exclusiveEnd)) return exclusiveEnd ?? '';
  const ms = Date.parse(`${exclusiveEnd}T00:00:00Z`);
  if (!Number.isFinite(ms)) return exclusiveEnd;
  return new Date(ms - 86_400_000).toISOString().slice(0, 10);
}

function humanFormat(format: string): string {
  switch (format.toLowerCase()) {
    case 'static':
      return 'Static';
    case 'digital_led':
      return 'Digital LED';
    case '3d':
      return '3D Spectacular';
    default:
      return format;
  }
}

export interface TextBoxParagraphSpec {
  text: string;
  sizePt?: number;
  bold?: boolean;
  colorHex?: string;
  align?: 'l' | 'ctr' | 'r';
}

export interface TextBoxSpec {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  shape?: 'roundRect' | 'rect' | 'ellipse';
  fillHex?: string;
  borderHex?: string;
  paragraphs: TextBoxParagraphSpec[];
}

export interface PictureSpec {
  id: number;
  rId: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  srcRect?: ImageCropRect;
  noChangeAspect?: boolean;
}

export interface PitchDeckSlideSpec {
  bgHex: string;
  boxes: TextBoxSpec[];
  pictures: PictureSpec[];
  imageRels: { rId: string; target: string }[];
}

export interface PitchDeckMediaEntry {
  name: string;
  relTarget: string;
  data: Buffer;
  ext: 'png' | 'jpg';
}

export interface PitchDeckSlideModel {
  slideWidthEmu: number;
  slideHeightEmu: number;
  slides: PitchDeckSlideSpec[];
  mediaEntries: PitchDeckMediaEntry[];
}

function renderShapeXml(box: TextBoxSpec): string {
  const fillXml = box.fillHex
    ? `<a:solidFill><a:srgbClr val="${box.fillHex}"/></a:solidFill>`
    : '<a:noFill/>';
  const lnXml = box.borderHex
    ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${box.borderHex}"/></a:solidFill></a:ln>`
    : '<a:ln><a:noFill/></a:ln>';

  const pXml = box.paragraphs
    .map((p) => {
      const sz = Math.round((p.sizePt ?? 11) * 100);
      const b = p.bold ? ' b="1"' : '';
      const algn = p.align ? ` algn="${p.align}"` : '';
      const color = p.colorHex ?? '0F172A';
      return `<a:p><a:pPr${algn}/><a:r><a:rPr lang="en-US" sz="${sz}"${b} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:latin typeface="Calibri"/></a:rPr><a:t>${xmlEscape(p.text)}</a:t></a:r></a:p>`;
    })
    .join('');

  return `<p:sp>
    <p:nvSpPr>
      <p:cNvPr id="${box.id}" name="Shape ${box.id}"/>
      <p:cNvSpPr/>
      <p:nvPr/>
    </p:nvSpPr>
    <p:spPr>
      <a:xfrm><a:off x="${box.x}" y="${box.y}"/><a:ext cx="${box.w}" cy="${box.h}"/></a:xfrm>
      <a:prstGeom prst="${box.shape ?? 'roundRect'}"><a:avLst/></a:prstGeom>
      ${fillXml}
      ${lnXml}
    </p:spPr>
    <p:txBody>
      <a:bodyPr wrap="square" lIns="91440" tIns="68580" rIns="91440" bIns="68580" anchor="ctr"/>
      <a:lstStyle/>
      ${pXml}
    </p:txBody>
  </p:sp>`;
}

function renderPictureXml(pic: PictureSpec): string {
  const srcRectXml = pic.srcRect
    ? `\n      <a:srcRect l="${pic.srcRect.l}" t="${pic.srcRect.t}" r="${pic.srcRect.r}" b="${pic.srcRect.b}"/>`
    : '';
  const lockAspect = pic.noChangeAspect ? '1' : '0';
  return `<p:pic>
    <p:nvPicPr>
      <p:cNvPr id="${pic.id}" name="${xmlEscape(pic.name)}"/>
      <p:cNvPicPr><a:picLocks noChangeAspect="${lockAspect}"/></p:cNvPicPr>
      <p:nvPr/>
    </p:nvPicPr>
    <p:blipFill>
      <a:blip r:embed="${pic.rId}"/>${srcRectXml}
      <a:stretch><a:fillRect/></a:stretch>
    </p:blipFill>
    <p:spPr>
      <a:xfrm><a:off x="${pic.x}" y="${pic.y}"/><a:ext cx="${pic.w}" cy="${pic.h}"/></a:xfrm>
      <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
      <a:ln w="9525"><a:solidFill><a:srgbClr val="CBD5E1"/></a:solidFill></a:ln>
    </p:spPr>
  </p:pic>`;
}

interface BuiltSlide {
  xml: string;
  imageRels: { rId: string; target: string }[];
}

function renderSlideXml(slide: PitchDeckSlideSpec): BuiltSlide {
  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${slide.bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${slide.boxes.map(renderShapeXml).join('\n')}
      ${slide.pictures.map(renderPictureXml).join('\n')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
  return { xml, imageRels: slide.imageRels };
}

function makeSlideSpec(
  bgHex: string,
  boxes: TextBoxSpec[],
  pictures: PictureSpec[] = [],
  imageRels: { rId: string; target: string }[] = [],
): PitchDeckSlideSpec {
  return { bgHex, boxes, pictures, imageRels };
}

function footerBoxes(
  agencyName: string,
  campaignName: string,
  versionNumber: number,
  pageNum: number,
  isIndicativeDraft = false,
): TextBoxSpec[] {
  const versionTag = isIndicativeDraft
    ? 'Buying Intention · Indicative Draft'
    : `Plan v${versionNumber}`;
  return [
    {
      id: 98,
      x: 500000,
      y: 6360000,
      w: 8200000,
      h: 320000,
      paragraphs: [
        {
          text: `${agencyName} · ${campaignName} · ${versionTag}`,
          sizePt: 9,
          colorHex: '64748B',
        },
      ],
    },
    {
      id: 99,
      x: 8900000,
      y: 6360000,
      w: 2790000,
      h: 320000,
      paragraphs: [
        {
          text: `Powered by abonten · Slide ${pageNum}`,
          sizePt: 9,
          colorHex: '94A3B8',
          align: 'r',
        },
      ],
    },
  ];
}

/**
 * Build the canonical 16:9 structured slide model shared by both `.pptx` and `.pdf`
 * Client Pitch Packs & Buying Intention Decks so both formats render identical content,
 * Abonten Models intelligence (ADTM · AS · AAM · ACS), and layout.
 *
 * STRICT CONFIDENTIALITY INVARIANT (#1037, #1048):
 * Derived strictly through projectClientCommercialSummary() and projectClientAudienceSnapshot() —
 * private agency buying rates, discounts, principal margin, and internalNote NEVER appear.
 */
export function buildPitchDeckSlideModel(input: PitchDeckPptxInput): PitchDeckSlideModel {
  const c: ClientPlanCommercialSummary = projectClientCommercialSummary(input.agencyCommercial);
  const aud = projectClientAudienceSnapshot(input.agencyCommercial, input.audience);
  const models = aud?.abontenModels ?? null;
  const faceScores = models?.faceScores ?? null;
  const deadlineIso = input.earliestHoldExpiresAt ?? c.holds.earliestHoldExpiresAt;
  const formattedDeadline = formatMarketTimestamp(deadlineIso, c.countryCode);
  const statusLower = input.versionStatus.toLowerCase();
  const isIndicativeDraft = Boolean(input.isIndicativeDraft || statusLower === 'indicative_draft');
  const unpricedCount = c.unpricedLineCount ?? c.lines.filter((l) => l.rateOnRequest).length;
  const unavailableCount = c.lines.filter((l) => l.effectiveHoldStatus === 'unavailable').length;
  const availableCount = c.lines.length - unavailableCount;
  const unpricedBannerSuffix =
    unpricedCount > 0
      ? ` · ${unpricedCount} ${unpricedCount === 1 ? 'board' : 'boards'} rate on request (excluded from totals)`
      : '';
  const draftAvailabilitySummary =
    unavailableCount > 0
      ? `${availableCount}/${c.lines.length} Available · ${unavailableCount} unavailable`
      : `${availableCount}/${c.lines.length} Available for flight dates · Holds not placed yet`;
  const deadlineText = isIndicativeDraft
    ? `INDICATIVE BUYING INTENTION · ${draftAvailabilitySummary}${unpricedBannerSuffix}`
    : statusLower === 'confirmed'
      ? `Bookings confirmed for Plan v${input.versionNumber} · Inventory locked${unpricedBannerSuffix}`
      : statusLower === 'approved'
        ? `Approved${input.approvedAtIso ? ` ${formatMarketTimestamp(input.approvedAtIso, c.countryCode)}` : ''} · Confirm bookings by ${formattedDeadline}${unpricedBannerSuffix}`
        : deadlineIso
          ? `Approve by ${formattedDeadline} or partner holds lapse${unpricedBannerSuffix}`
          : `Partner holds pending confirmation${unpricedBannerSuffix}`;
  const flightText =
    input.flightStart && input.flightEnd
      ? `${input.flightStart} to ${inclusiveEnd(input.flightEnd)} (inclusive)`
      : 'See schedule dates';
  const faceCountLabel = `${c.lines.length} ${c.lines.length === 1 ? 'Face' : 'Faces'}`;
  const marketsList = [...new Set(c.lines.map((l) => l.market).filter(Boolean))];
  const formatsList = [...new Set(c.lines.map((l) => humanFormat(l.format)))];
  const resolvedStrategySummary =
    (input.strategySummary ?? '').trim() ||
    (isIndicativeDraft
      ? `Proposed ${faceCountLabel.toLowerCase()} buying mix (${formatsList.join(' + ') || 'OOH'}) across ${marketsList.join(', ') || 'target corridor'} targeting ${aud?.targetDescription || 'planned audience'}${aud?.reach1Plus ? `, delivering an estimated ${fmtNumPlain(aud.reach1Plus)} 1+ reach` : ''}.`
      : '');

  const slides: PitchDeckSlideSpec[] = [];
  const mediaEntries: PitchDeckMediaEntry[] = [];
  let mediaCounter = 0;

  function registerImage(img: EmbeddedSlideImage, prefix: string): { path: string; relTarget: string } {
    mediaCounter += 1;
    const filename = `${prefix}-${mediaCounter}.${img.ext}`;
    const name = `ppt/media/${filename}`;
    const relTarget = `../media/${filename}`;
    mediaEntries.push({ name, relTarget, data: img.data, ext: img.ext });
    return { path: name, relTarget };
  }

  // Helper to format the concise Cover Abonten Models KPI strip (complements KPI Card 2 without repeating Reach/Freq)
  const coverAsMixParts: string[] = [];
  if (models?.as) {
    if (models.as.primeCount > 0) coverAsMixParts.push(`${models.as.primeCount} Prime`);
    if (models.as.strongCount > 0) coverAsMixParts.push(`${models.as.strongCount} Strong`);
    if (models.as.selectiveCount > 0) coverAsMixParts.push(`${models.as.selectiveCount} Selective`);
    if (models.as.watchCount > 0) coverAsMixParts.push(`${models.as.watchCount} Watch`);
  }
  const coverModelsSegments: string[] = [];
  if (coverAsMixParts.length > 0) {
    coverModelsSegments.push(`Abonten Score: ${coverAsMixParts.join(' · ')}`);
  }
  const covRadius = models?.adtm?.corridorRadiusKm ?? null;
  const covFeeder = models?.adtm?.feederReach1Plus ?? aud?.feederReach1Plus ?? null;
  const covAdtmParts = [
    covRadius != null ? `${covRadius} km corridor` : null,
    covFeeder != null ? `+${fmtNumPlain(covFeeder)} incoming commuters` : null,
  ].filter(Boolean);
  if (covAdtmParts.length > 0) {
    coverModelsSegments.push(`Catchment: ${covAdtmParts.join(' ')} (ADTM)`);
  }
  const covLocal1 = models?.acs?.localCoverage1PlusPct ?? aud?.localCoverage1PlusPct ?? null;
  const covCeiling1 = models?.acs?.corridorCeiling1PlusPct ?? aud?.corridorCeiling1PlusPct ?? null;
  if (covLocal1 != null) {
    coverModelsSegments.push(
      `Target-Area Coverage: ${covLocal1.toFixed(1)}%${covCeiling1 != null ? ` of ${covCeiling1.toFixed(1)}% max` : ''} (ACS)`,
    );
  } else if (models?.acs && models.acs.acsPickCount > 0) {
    coverModelsSegments.push(`Mix Optimization: ${models.acs.acsPickCount} ACS ${models.acs.acsPickCount === 1 ? 'Pick' : 'Picks'}`);
  }
  const hasCoverModels = coverModelsSegments.length > 0;
  const coverModelsLine = coverModelsSegments.join('  |  ');

  // --- SLIDE 1: AGENCY-BRANDED EXECUTIVE SUMMARY (LIGHT PRINT-READY THEME) ---
  slides.push(
    makeSlideSpec('FFFFFF', [
      // Top brand accent strip
      { id: 2, x: 0, y: 0, w: SLIDE_W, h: 110000, shape: 'rect', fillHex: 'E4002B', paragraphs: [{ text: '' }] },
      {
        id: 3,
        x: 500000,
        y: 260000,
        w: 11100000,
        h: 320000,
        paragraphs: [
          {
            text: isIndicativeDraft
              ? `${input.agencyName.toUpperCase()}  |  BUYING INTENTION & OOH STRATEGY · INDICATIVE DRAFT`
              : `${input.agencyName.toUpperCase()}  |  OUTDOOR MEDIA PROPOSAL · v${input.versionNumber}`,
            sizePt: 11,
            bold: true,
            colorHex: 'E4002B',
          },
        ],
      },
      {
        id: 4,
        x: 500000,
        y: 650000,
        w: 11100000,
        h: 1100000,
        paragraphs: [
          { text: input.campaignName, sizePt: 32, bold: true, colorHex: '0A0E27' },
          {
            text: `Prepared for ${input.clientName} · Flight: ${flightText} · Target: ${aud?.targetDescription || 'All adults'}`,
            sizePt: 13.5,
            colorHex: '475569',
          },
        ],
      },
      {
        id: 5,
        x: 500000,
        y: 1840000,
        w: 11100000,
        h: 440000,
        fillHex: statusLower === 'approved' || statusLower === 'confirmed' ? 'ECFDF5' : 'FFFBEB',
        borderHex: statusLower === 'approved' || statusLower === 'confirmed' ? '10B981' : 'F59E0B',
        paragraphs: [
          {
            text: deadlineText,
            sizePt: 11.5,
            bold: true,
            colorHex: statusLower === 'approved' || statusLower === 'confirmed' ? '065F46' : '92400E',
          },
        ],
      },
      // 4 Executive KPI Cards
      {
        id: 6,
        x: 500000,
        y: 2400000,
        w: 2640000,
        h: 1940000,
        fillHex: 'F8FAFC',
        borderHex: 'CBD5E1',
        paragraphs: [
          { text: 'TOTAL PAYABLE', sizePt: 10, bold: true, colorHex: '64748B' },
          { text: fmtMoneyPlain(c.grandTotalPayable, c.currency), sizePt: 19, bold: true, colorHex: '0A0E27' },
          {
            text:
              unpricedCount > 0
                ? `${unpricedCount} ${unpricedCount === 1 ? 'board' : 'boards'} rate on request · excluded from totals`
                : `Against Budget (${budgetBasisLabel(c.budgetBasis)}): ${fmtMoneyPlain(c.againstBudgetAmount, c.currency)}${c.againstBudgetPct != null ? ` (${c.againstBudgetPct}%)` : ''}`,
            sizePt: 9.5,
            colorHex: unpricedCount > 0 ? 'B45309' : '059669',
          },
        ],
      },
      {
        id: 7,
        x: 3320000,
        y: 2400000,
        w: 2640000,
        h: 1940000,
        fillHex: 'F8FAFC',
        borderHex: 'CBD5E1',
        paragraphs: [
          { text: '1+ REACH', sizePt: 10, bold: true, colorHex: '64748B' },
          { text: fmtNumPlain(aud?.reach1Plus), sizePt: 22, bold: true, colorHex: '0A0E27' },
          {
            text: `${aud?.targetThreshold ?? 4}+ Reach: ${fmtNumPlain(aud?.reachNPlus)} · Avg Freq: ${aud?.avgFrequency != null ? `${fmtNumPlain(aud.avgFrequency, 1)}×` : '—'}`,
            sizePt: 9.5,
            colorHex: '475569',
          },
        ],
      },
      {
        id: 8,
        x: 6140000,
        y: 2400000,
        w: 2640000,
        h: 1940000,
        fillHex: 'F8FAFC',
        borderHex: 'CBD5E1',
        paragraphs: [
          { text: 'IMPRESSIONS & CPM', sizePt: 10, bold: true, colorHex: '64748B' },
          { text: fmtNumPlain(aud?.modeledOts), sizePt: 21, bold: true, colorHex: '0A0E27' },
          {
            text:
              c.mediaCpm != null
                ? `CPM (per 1,000 impressions): ${fmtMoneyPlain(c.mediaCpm, c.currency)}`
                : 'CPM (per 1,000 impressions): —',
            sizePt: 9.5,
            colorHex: '2563EB',
          },
        ],
      },
      {
        id: 9,
        x: 8960000,
        y: 2400000,
        w: 2640000,
        h: 1940000,
        fillHex: 'F8FAFC',
        borderHex: 'CBD5E1',
        paragraphs: [
          { text: 'RECOMMENDED MIX', sizePt: 10, bold: true, colorHex: '64748B' },
          { text: faceCountLabel, sizePt: 22, bold: true, colorHex: '0A0E27' },
          {
            text: isIndicativeDraft
              ? unavailableCount > 0
                ? `${availableCount}/${c.lines.length} Available · ${unavailableCount} Unavailable`
                : `${availableCount}/${c.lines.length} Available · Unheld`
              : `${c.holds.heldCount + c.holds.confirmedCount}/${c.holds.totalLines} Held or Confirmed`,
            sizePt: 10.5,
            colorHex: unavailableCount > 0 ? 'DC2626' : isIndicativeDraft ? 'B45309' : '059669',
          },
        ],
      },
      // Abonten Models Summary Strip — shown only when a forecast is attached (never prints a planner instruction in client decks, #1202)
      ...(hasCoverModels
        ? [
            {
              id: 11,
              x: 500000,
              y: 4460000,
              w: 11100000,
              h: 740000,
              fillHex: '0A0E27',
              borderHex: '1E293B',
              paragraphs: [
                {
                  text: 'ABONTEN MODELS (ADTM · AS · AAM · ACS)',
                  sizePt: 9,
                  bold: true,
                  colorHex: 'FFB020',
                },
                {
                  text: coverModelsLine,
                  sizePt: 10.5,
                  bold: true,
                  colorHex: 'FFFFFF',
                },
              ],
            } as TextBoxSpec,
          ]
        : []),
      ...(resolvedStrategySummary
        ? [
            {
              id: 10,
              x: 500000,
              y: hasCoverModels ? 5320000 : 4520000,
              w: 11100000,
              h: hasCoverModels ? 900000 : 1580000,
              fillHex: 'F8FAFC',
              borderHex: '0A0E27',
              paragraphs: [
                {
                  text: 'BUYING INTENTION & OOH STRATEGY',
                  sizePt: 9.5,
                  bold: true,
                  colorHex: 'E4002B',
                },
                {
                  text: resolvedStrategySummary.slice(0, 320),
                  sizePt: 10.5,
                  colorHex: '1E293B',
                },
              ],
            } as TextBoxSpec,
          ]
        : []),
      ...footerBoxes(input.agencyName, input.campaignName, input.versionNumber, 1, isIndicativeDraft),
    ]),
  );

  // --- SLIDE 2: CORRIDOR MAP & BOARD PLACEMENT (#1077, #1078) ---
  const mapSlideBoxes: TextBoxSpec[] = [
    { id: 2, x: 0, y: 0, w: SLIDE_W, h: 90000, shape: 'rect', fillHex: '0A0E27', paragraphs: [{ text: '' }] },
    {
      id: 3,
      x: 500000,
      y: 240000,
      w: 11100000,
      h: 650000,
      paragraphs: [
        { text: 'CORRIDOR MAP & SITE COVERAGE', sizePt: 22, bold: true, colorHex: '0A0E27' },
        {
          text: `${faceCountLabel} positioned across ${[...new Set(c.lines.map((l) => l.market).filter(Boolean))].join(', ') || 'target corridor'}`,
          sizePt: 12,
          colorHex: '475569',
        },
      ],
    },
  ];
  const mapPictures: PictureSpec[] = [];
  const mapRels: { rId: string; target: string }[] = [];

  if (input.mapImage) {
    const reg = registerImage(input.mapImage, 'corridor-map');
    const mapBox = { x: 500000, y: 1050000, w: 7100000, h: 5050000 };
    const placed = computeImagePlacement(getImageDimensions(input.mapImage.data), mapBox, 'cover');
    mapRels.push({ rId: 'rId2', target: reg.relTarget });
    mapPictures.push({
      id: 20,
      rId: 'rId2',
      name: 'Corridor Map',
      x: placed.x,
      y: placed.y,
      w: placed.w,
      h: placed.h,
      srcRect: placed.srcRect,
      noChangeAspect: true,
    });
  } else {
    // Crisp deterministic geo-plotted schematic map box whenever static PNG isn't fetched
    const mapX = 500000;
    const mapY = 1050000;
    const mapW = 7100000;
    const mapH = 5050000;
    mapSlideBoxes.push({
      id: 10,
      x: mapX,
      y: mapY,
      w: mapW,
      h: mapH,
      fillHex: 'EEF2F6',
      borderHex: 'CBD5E1',
      paragraphs: [{ text: '' }],
    });
    const pts = c.lines
      .map((l, idx) => ({ idx: idx + 1, line: l, gps: l.gps }))
      .filter((p): p is { idx: number; line: ClientPlanCommercialLine; gps: { latitude: number; longitude: number } } => Boolean(p.gps));

    const lats = pts.map((p) => p.gps.latitude);
    const lngs = pts.map((p) => p.gps.longitude);
    const minLat = lats.length ? Math.min(...lats) : 6.42;
    const maxLat = lats.length ? Math.max(...lats) : 6.65;
    const minLng = lngs.length ? Math.min(...lngs) : 3.30;
    const maxLng = lngs.length ? Math.max(...lngs) : 3.55;
    const latSpan = Math.max(0.02, maxLat - minLat);
    const lngSpan = Math.max(0.02, maxLng - minLng);

    pts.slice(0, 20).forEach((p, i) => {
      const normX = (p.gps.longitude - minLng) / lngSpan;
      const normY = 1 - (p.gps.latitude - minLat) / latSpan;
      const pinX = Math.round(mapX + 650000 + normX * (mapW - 1500000));
      const pinY = Math.round(mapY + 550000 + normY * (mapH - 1300000));
      mapSlideBoxes.push({
        id: 21 + i,
        x: pinX,
        y: pinY,
        w: 420000,
        h: 420000,
        shape: 'ellipse',
        fillHex: p.line.isMustHave ? 'E4002B' : '0A0E27',
        borderHex: 'FFFFFF',
        paragraphs: [
          { text: String(p.idx), sizePt: 11, bold: true, colorHex: 'FFFFFF', align: 'ctr' },
        ],
      });
    });

    mapSlideBoxes.push({
      id: 60,
      x: mapX + 180000,
      y: mapY + mapH - 420000,
      w: mapW - 360000,
      h: 320000,
      paragraphs: [
        {
          text: `Geo-plotted board coordinates (${minLat.toFixed(3)}°N–${maxLat.toFixed(3)}°N, ${minLng.toFixed(3)}°E–${maxLng.toFixed(3)}°E) · Red pins = Must-Have sites`,
          sizePt: 9,
          colorHex: '475569',
        },
      ],
    });
  }

  // Numbered board legend on right 34% of Slide 2
  mapSlideBoxes.push({
    id: 70,
    x: 7850000,
    y: 1050000,
    w: 3800000,
    h: 5050000,
    fillHex: 'F8FAFC',
    borderHex: 'CBD5E1',
    paragraphs: [
      { text: 'NUMBERED SITE LEGEND', sizePt: 11, bold: true, colorHex: 'E4002B' },
      ...c.lines.slice(0, 12).map((l, idx) => ({
        text: `${idx + 1}. ${l.siteName} (${l.market || humanFormat(l.format)})${l.isMustHave ? ' ★' : ''}`,
        sizePt: 10,
        colorHex: '0F172A',
      })),
      ...(c.lines.length > 12
        ? [{ text: `+ ${c.lines.length - 12} more faces in full schedule`, sizePt: 9, colorHex: '64748B' }]
        : []),
    ],
  });
  mapSlideBoxes.push(...footerBoxes(input.agencyName, input.campaignName, input.versionNumber, 2, isIndicativeDraft));
  slides.push(makeSlideSpec('FFFFFF', mapSlideBoxes, mapPictures, mapRels));

  // --- SLIDE 3: INVESTMENT BUILD-UP & MARKET MIX ---
  const marketTotals = new Map<string, { count: number; media: number }>();
  for (const l of c.lines) {
    const key = l.market || 'Market';
    const cur = marketTotals.get(key) ?? { count: 0, media: 0 };
    cur.count += 1;
    cur.media += l.clientMediaTotal;
    marketTotals.set(key, cur);
  }
  const marketLines = [...marketTotals.entries()]
    .sort((a, b) => b[1].media - a[1].media)
    .slice(0, 8)
    .map(([mkt, st]) => ({
      text: `• ${mkt}: ${st.count} ${st.count === 1 ? 'face' : 'faces'} — ${fmtMoneyPlain(st.media, c.currency)}`,
      sizePt: 12,
      colorHex: '0F172A',
    }));

  const commercialRows: TextBoxSpec['paragraphs'] = [
    { text: 'INVESTMENT SUMMARY', sizePt: 12, bold: true, colorHex: 'E4002B' },
    { text: `Media Subtotal: ${fmtMoneyPlain(c.mediaSubtotal, c.currency)}`, sizePt: 12, colorHex: '0F172A' },
    { text: `Production & Installation: ${fmtMoneyPlain(c.productionSubtotal, c.currency)}`, sizePt: 12, colorHex: '334155' },
  ];
  if (c.arconVettingFee > 0) {
    commercialRows.push({
      text: `${c.vettingLabel}: ${fmtMoneyPlain(c.arconVettingFee, c.currency)}`,
      sizePt: 12,
      colorHex: '334155',
    });
  }
  if (c.permitPassThroughSubtotal > 0) {
    commercialRows.push({
      text: `${c.permitLabel} (pass-through): ${fmtMoneyPlain(c.permitPassThroughSubtotal, c.currency)}`,
      sizePt: 12,
      colorHex: '334155',
    });
  }
  if (c.commercialModel === 'transparent_fee' && c.agencyFee > 0) {
    commercialRows.push({
      text: `Agency Fee (${c.effectiveAgencyFeePct}%): ${fmtMoneyPlain(c.agencyFee, c.currency)}`,
      sizePt: 12,
      colorHex: '334155',
    });
  }
  commercialRows.push(
    { text: `${c.taxLabel} (${c.vatPct}%): ${fmtMoneyPlain(c.vatAmount, c.currency)}`, sizePt: 12, colorHex: '334155' },
    { text: `GRAND TOTAL PAYABLE: ${fmtMoneyPlain(c.grandTotalPayable, c.currency)}`, sizePt: 15, bold: true, colorHex: '059669' },
    {
      text: `Against Budget (${budgetBasisLabel(c.budgetBasis)}): ${fmtMoneyPlain(c.againstBudgetAmount, c.currency)}${c.againstBudgetPct != null ? ` (${c.againstBudgetPct}%)` : ''}`,
      sizePt: 11,
      colorHex: '475569',
    },
  );
  if (c.billedOnTopAmount > 0) {
    commercialRows.push({
      text: `Billed on top: ${fmtMoneyPlain(c.billedOnTopAmount, c.currency)} (${c.billedOnTopLabels.join(' + ')})`,
      sizePt: 10,
      colorHex: '92400E',
    });
  }

  slides.push(
    makeSlideSpec('FFFFFF', [
      { id: 2, x: 0, y: 0, w: SLIDE_W, h: 90000, shape: 'rect', fillHex: '0A0E27', paragraphs: [{ text: '' }] },
      {
        id: 3,
        x: 500000,
        y: 240000,
        w: 11100000,
        h: 650000,
        paragraphs: [
          { text: 'MEDIA INVESTMENT & MARKET ALLOCATION', sizePt: 22, bold: true, colorHex: '0A0E27' },
          {
            text: `Currency: ${c.currency} (${c.fxRef ?? 'Native'}) · ${faceCountLabel} · ${deadlineText}`,
            sizePt: 12,
            colorHex: '475569',
          },
        ],
      },
      {
        id: 4,
        x: 500000,
        y: 1100000,
        w: 5850000,
        h: 4950000,
        fillHex: 'F8FAFC',
        borderHex: 'CBD5E1',
        paragraphs: commercialRows,
      },
      {
        id: 5,
        x: 6600000,
        y: 1100000,
        w: 5050000,
        h: 4950000,
        fillHex: 'F8FAFC',
        borderHex: 'CBD5E1',
        paragraphs: [
          { text: 'ALLOCATION BY MARKET', sizePt: 12, bold: true, colorHex: '2563EB' },
          ...marketLines,
        ],
      },
      ...footerBoxes(input.agencyName, input.campaignName, input.versionNumber, 3, isIndicativeDraft),
    ]),
  );

  // --- SLIDE 4: WHY THIS MIX — COST VS. REACH EFFICIENCY (#1086) ---
  // Pass unprojected input.audience since resolveClientCostReachSeries scales costs once internally.
  const costReach = resolveClientCostReachSeries(input.agencyCommercial, input.audience);
  const chartSlideBoxes: TextBoxSpec[] = [
    { id: 2, x: 0, y: 0, w: SLIDE_W, h: 90000, shape: 'rect', fillHex: '0A0E27', paragraphs: [{ text: '' }] },
    {
      id: 3,
      x: 500000,
      y: 220000,
      w: 11100000,
      h: 680000,
      paragraphs: [
        { text: 'WHY THIS MIX — COST VS. REACH EFFICIENCY', sizePt: 22, bold: true, colorHex: '0A0E27' },
        { text: costReach.headline, sizePt: 11, colorHex: '475569' },
      ],
    },
    // Chart background frame
    {
      id: 4,
      x: 500000,
      y: 1060000,
      w: 6900000,
      h: 5020000,
      fillHex: 'F8FAFC',
      borderHex: 'CBD5E1',
      paragraphs: [{ text: '' }],
    },
    {
      id: 5,
      x: 680000,
      y: 1140000,
      w: 6500000,
      h: 320000,
      paragraphs: [
        {
          text: `CLIENT MEDIA INVESTMENT (${costReach.currency}) VS. MODELED 1+ REACH`,
          sizePt: 10,
          bold: true,
          colorHex: '334155',
        },
      ],
    },
  ];

  const plotX = 1380000;
  const plotY = 1580000;
  const plotW = 5680000;
  const plotH = 3680000;
  const allChartCosts = [
    ...costReach.curve.map((p) => p.cost),
    costReach.selectedPlan.cost,
    ...(costReach.efficientMix ? [costReach.efficientMix.cost] : []),
    ...(costReach.maxReachMix ? [costReach.maxReachMix.cost] : []),
  ];
  const allChartReaches = [
    ...costReach.curve.map((p) => p.reach1Plus),
    costReach.selectedPlan.reach1Plus,
    ...(costReach.efficientMix ? [costReach.efficientMix.reach1Plus] : []),
    ...(costReach.maxReachMix ? [costReach.maxReachMix.reach1Plus] : []),
  ];
  const chartMaxCost = Math.max(1, ...allChartCosts) * 1.1;
  const chartMaxReach = Math.max(1, ...allChartReaches) * 1.12;
  const mapChartX = (cost: number) => Math.round(plotX + (Math.max(0, cost) / chartMaxCost) * plotW);
  const mapChartY = (reach: number) =>
    Math.round(plotY + plotH - (Math.max(0, reach) / chartMaxReach) * plotH);
  const fmtAxisMoney = (v: number) =>
    v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `${Math.round(v / 1_000)}K` : String(Math.round(v));
  const fmtAxisPeople = (v: number) =>
    v >= 1_000_000 ? `${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `${Math.round(v / 1_000)}K` : String(Math.round(v));

  let chartShapeId = 10;
  // Horizontal gridlines & Y labels
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    const val = chartMaxReach * frac;
    const gy = mapChartY(val);
    chartSlideBoxes.push(
      {
        id: chartShapeId++,
        x: plotX,
        y: gy,
        w: plotW,
        h: 12700,
        shape: 'rect',
        fillHex: 'E2E8F0',
        paragraphs: [{ text: '' }],
      },
      {
        id: chartShapeId++,
        x: 560000,
        y: gy - 140000,
        w: 780000,
        h: 280000,
        paragraphs: [{ text: fmtAxisPeople(val), sizePt: 9, colorHex: '64748B', align: 'r' }],
      },
    );
  }
  // Axes
  chartSlideBoxes.push(
    {
      id: chartShapeId++,
      x: plotX,
      y: plotY,
      w: 19050,
      h: plotH,
      shape: 'rect',
      fillHex: '94A3B8',
      paragraphs: [{ text: '' }],
    },
    {
      id: chartShapeId++,
      x: plotX,
      y: plotY + plotH,
      w: plotW,
      h: 19050,
      shape: 'rect',
      fillHex: '94A3B8',
      paragraphs: [{ text: '' }],
    },
  );
  // X labels
  for (const frac of [0.25, 0.5, 0.75, 1.0]) {
    const val = chartMaxCost * frac;
    const gx = mapChartX(val);
    chartSlideBoxes.push({
      id: chartShapeId++,
      x: gx - 480000,
      y: plotY + plotH + 60000,
      w: 960000,
      h: 280000,
      paragraphs: [{ text: fmtAxisMoney(val), sizePt: 9, colorHex: '64748B', align: 'ctr' }],
    });
  }
  // X axis caption
  chartSlideBoxes.push({
    id: chartShapeId++,
    x: plotX,
    y: plotY + plotH + 340000,
    w: plotW,
    h: 280000,
    paragraphs: [
      {
        text: `Client Media Spend (${costReach.currency}) · Blue = Efficiency Frontier · Green = Recommended · Navy = Max-Reach · Red = This Plan`,
        sizePt: 8.5,
        colorHex: '475569',
        align: 'ctr',
      },
    ],
  });

  // Frontier curve step columns + plotted dots (max 16 dots for clean rendering)
  const sampledCurve =
    costReach.curve.length <= 16
      ? costReach.curve
      : costReach.curve.filter(
          (_, idx) => idx === 0 || idx === costReach.curve.length - 1 || idx % Math.ceil(costReach.curve.length / 14) === 0,
        );
  for (const pt of sampledCurve) {
    const px = mapChartX(pt.cost);
    const py = mapChartY(pt.reach1Plus);
    const barH = Math.max(19050, plotY + plotH - py);
    chartSlideBoxes.push(
      {
        id: chartShapeId++,
        x: px - 28000,
        y: py,
        w: 56000,
        h: barH,
        shape: 'rect',
        fillHex: 'DBEAFE',
        paragraphs: [{ text: '' }],
      },
      {
        id: chartShapeId++,
        x: px - 75000,
        y: py - 75000,
        w: 150000,
        h: 150000,
        shape: 'ellipse',
        fillHex: '2563EB',
        borderHex: 'FFFFFF',
        paragraphs: [{ text: '' }],
      },
    );
  }

  // Max-Reach benchmark marker
  if (costReach.maxReachMix) {
    const mx = mapChartX(costReach.maxReachMix.cost);
    const my = mapChartY(costReach.maxReachMix.reach1Plus);
    chartSlideBoxes.push(
      {
        id: chartShapeId++,
        x: mx - 115000,
        y: my - 115000,
        w: 230000,
        h: 230000,
        shape: 'ellipse',
        fillHex: '0A0E27',
        borderHex: 'FFFFFF',
        paragraphs: [{ text: '' }],
      },
      {
        id: chartShapeId++,
        x: Math.min(mx - 650000, plotX + plotW - 1480000),
        y: Math.max(plotY + 20000, my - 460000),
        w: 1460000,
        h: 310000,
        fillHex: '0A0E27',
        paragraphs: [
          {
            text: `Max-Reach (${costReach.maxReachMix.faceCount}f)`,
            sizePt: 9,
            bold: true,
            colorHex: 'FFFFFF',
            align: 'ctr',
          },
        ],
      },
    );
  }

  // Recommended Efficient Mix marker
  if (costReach.efficientMix) {
    const ex = mapChartX(costReach.efficientMix.cost);
    const ey = mapChartY(costReach.efficientMix.reach1Plus);
    chartSlideBoxes.push(
      {
        id: chartShapeId++,
        x: ex - 135000,
        y: ey - 135000,
        w: 270000,
        h: 270000,
        shape: 'ellipse',
        fillHex: '059669',
        borderHex: 'FFFFFF',
        paragraphs: [{ text: '' }],
      },
      {
        id: chartShapeId++,
        x: Math.max(plotX + 40000, ex - 880000),
        y: Math.max(plotY + 20000, ey - 490000),
        w: 1860000,
        h: 320000,
        fillHex: '059669',
        paragraphs: [
          {
            text: `Recommended (${costReach.efficientMix.faceCount}f · -${costReach.efficientMix.spendSavedPct}%)`,
            sizePt: 9,
            bold: true,
            colorHex: 'FFFFFF',
            align: 'ctr',
          },
        ],
      },
    );
  }

  // Selected plan marker
  if (costReach.selectedPlan.cost > 0 && costReach.selectedPlan.reach1Plus > 0) {
    const sx = mapChartX(costReach.selectedPlan.cost);
    const sy = mapChartY(costReach.selectedPlan.reach1Plus);
    chartSlideBoxes.push({
      id: chartShapeId++,
      x: sx - 105000,
      y: sy - 105000,
      w: 210000,
      h: 210000,
      shape: 'ellipse',
      fillHex: 'E4002B',
      borderHex: 'FFFFFF',
      paragraphs: [{ text: '' }],
    });
  }

  // Right-side Mix Comparison & Rationale panel
  const rationaleParagraphs: TextBoxSpec['paragraphs'] = [
    { text: 'RECOMMENDED VS. MAX-REACH', sizePt: 11, bold: true, colorHex: 'E4002B' },
  ];
  if (costReach.efficientMix) {
    rationaleParagraphs.push(
      {
        text: `Recommended Mix (${costReach.efficientMix.faceCount} faces · Saves ${costReach.efficientMix.spendSavedPct}%)`,
        sizePt: 11,
        bold: true,
        colorHex: '059669',
      },
      {
        text: `${fmtMoneyPlain(costReach.efficientMix.cost, costReach.currency)} · ${fmtNumPlain(costReach.efficientMix.reach1Plus)} 1+ reach (${costReach.efficientMix.reachCapturePct}% of max)`,
        sizePt: 10,
        colorHex: '0F172A',
      },
    );
  }
  if (costReach.maxReachMix) {
    rationaleParagraphs.push(
      {
        text: `Max-Reach Option (${costReach.maxReachMix.faceCount} faces)`,
        sizePt: 11,
        bold: true,
        colorHex: '0A0E27',
      },
      {
        text: `${fmtMoneyPlain(costReach.maxReachMix.cost, costReach.currency)} · ${fmtNumPlain(costReach.maxReachMix.reach1Plus)} 1+ reach`,
        sizePt: 10,
        colorHex: '334155',
      },
    );
  }
  rationaleParagraphs.push(
    {
      text: isIndicativeDraft
        ? `This Proposal — Buying Intention (${costReach.selectedPlan.faceCount} faces)`
        : `This Proposal — Plan v${input.versionNumber} (${costReach.selectedPlan.faceCount} faces)`,
      sizePt: 11,
      bold: true,
      colorHex: 'E4002B',
    },
    {
      text: `${fmtMoneyPlain(costReach.selectedPlan.cost, costReach.currency)} Media · ${fmtNumPlain(costReach.selectedPlan.reach1Plus)} 1+ reach${costReach.selectedPlan.costPer1kReach1Plus != null ? ` (${fmtMoneyPlain(costReach.selectedPlan.costPer1kReach1Plus, costReach.currency)} per 1,000 people reached)` : ''}`,
      sizePt: 10,
      colorHex: '0F172A',
    },
    { text: 'KEY RATIONALE', sizePt: 10, bold: true, colorHex: '475569' },
    ...costReach.rationaleBullets.slice(0, 3).map((b) => ({
      text: `• ${b}`,
      sizePt: 9.5,
      colorHex: '334155',
    })),
  );

  chartSlideBoxes.push(
    {
      id: chartShapeId++,
      x: 7600000,
      y: 1060000,
      w: 4050000,
      h: 5020000,
      fillHex: 'F8FAFC',
      borderHex: 'CBD5E1',
      paragraphs: rationaleParagraphs,
    },
    ...footerBoxes(input.agencyName, input.campaignName, input.versionNumber, 4, isIndicativeDraft),
  );
  slides.push(makeSlideSpec('FFFFFF', chartSlideBoxes));

  // Helper to build the 2×2 Abonten Models Intelligence cards (ADTM · AS · AAM · ACS)
  const buildAbontenModelCards = (gridY: number, cardH: number, rowGap: number): TextBoxSpec[] => {
    const adtm = models?.adtm;
    const asMod = models?.as;
    const aam = models?.aam;
    const acs = models?.acs;
    const threshold = aam?.targetThreshold ?? aud?.targetThreshold ?? 4;
    const cardW = 5420000;
    const col1X = 500000;
    const col2X = 6180000;
    const row2Y = gridY + cardH + rowGap;

    const topBoards = c.lines
      .map((l) => ({ line: l, score: faceScores?.[l.faceId] }))
      .filter((x) => x.score && (x.score.directionalDemand != null || x.score.asTier != null))
      .sort((a, b) => (b.score?.directionalDemand ?? -1) - (a.score?.directionalDemand ?? -1))
      .slice(0, 2)
      .map(
        (x) =>
          `${x.line.siteName} (${formatAsTierLabel(x.score?.asTier)}${x.score?.directionalDemand != null ? ` · ${Math.round(x.score.directionalDemand)}/100` : ''})`,
      );

    const adtmHeadline =
      adtm?.corridorRadiusKm != null
        ? `${adtm.corridorRadiusKm} km Corridor · ${fmtNumPlain(adtm.targetPopulation)} Target Universe`
        : 'Corridor Traffic Forecast Pending';
    const adtmLocalLine =
      adtm?.localPopulation != null
        ? `Local Corridor Residents: ${fmtNumPlain(adtm.localPopulation)}`
        : 'Estimates local corridor residents and outer-catchment commuter flows';
    const adtmFeederLine =
      adtm?.feederReach1Plus != null || aud?.feederReach1Plus != null
        ? `Feeder Commuters (Outer Catchment): +${fmtNumPlain(adtm?.feederReach1Plus ?? aud?.feederReach1Plus)} (1+)${adtm?.feederReachNPlus != null ? ` · +${fmtNumPlain(adtm.feederReachNPlus)} (${threshold}+)` : ''}`
        : null;

    const asHeadline =
      coverAsMixParts.length > 0
        ? coverAsMixParts.join(' · ')
        : 'Site Quality Scoring';
    const asNonZeroBreakdown = [
      ...coverAsMixParts,
      ...(asMod && asMod.unscoredCount > 0 ? [`${asMod.unscoredCount} Unscored`] : []),
    ];
    const asMixLine =
      asNonZeroBreakdown.length > 0
        ? `Scored Mix: ${asNonZeroBreakdown.join(' · ')}`
        : 'Classifies each face into Prime, Strong, Selective, or Watch tiers';
    const asAvgLine = asMod
      ? `Avg Directional Demand: ${asMod.avgDirectionalDemand != null ? `${Math.round(asMod.avgDirectionalDemand)}/100` : '—'} · Avg Viewability Fit: ${asMod.avgViewabilityFit != null ? `${Math.round(asMod.avgViewabilityFit)}/100` : '—'}`
      : 'Evaluates directional traffic demand percentile and physical sightline viewability fit';

    const aamR1 = aam?.reach1Plus ?? aud?.reach1Plus ?? null;
    const aamRN = aam?.reachNPlus ?? aud?.reachNPlus ?? null;
    const aamFreq = aam?.avgFrequency ?? aud?.avgFrequency ?? null;
    const aamOts = aam?.modeledOts ?? aud?.modeledOts ?? null;
    const aamHeadline =
      aamR1 != null
        ? `${fmtNumPlain(aamR1)} 1+ Reach · ${aamFreq != null ? `${fmtNumPlain(aamFreq, 1)}×` : '—'} Avg Freq`
        : 'Audience Reach Forecast Pending';
    const aamRangeLine =
      aam?.lowerReach1Plus != null && aam?.higherReach1Plus != null
        ? `1+ Sensitivity Range: ${fmtNumPlain(aam.lowerReach1Plus)} – ${fmtNumPlain(aam.higherReach1Plus)}${aam.lowerReachNPlus != null && aam.higherReachNPlus != null ? ` · ${threshold}+ Range: ${fmtNumPlain(aam.lowerReachNPlus)} – ${fmtNumPlain(aam.higherReachNPlus)}` : ''}`
        : `Target Cohort: ${aud?.targetDescription || 'All Adults'}`;

    const acsCov1 = acs?.localCoverage1PlusPct ?? aud?.localCoverage1PlusPct ?? null;
    const acsCovN = acs?.localCoverageNPlusPct ?? aud?.localCoverageNPlusPct ?? null;
    const acsCeil1 = acs?.corridorCeiling1PlusPct ?? aud?.corridorCeiling1PlusPct ?? null;
    const acsHeadline =
      acsCov1 != null
        ? `${acsCov1.toFixed(1)}% Local Coverage${acsCeil1 != null ? ` (vs. ${acsCeil1.toFixed(1)}% Ceiling)` : ''}`
        : acs && acs.acsPickCount > 0
          ? `${acs.acsPickCount} ACS-Recommended ${acs.acsPickCount === 1 ? 'Face' : 'Faces'} in Plan`
          : 'Campaign Optimization Pending';
    const acsMetaLine = acs
      ? `Objective: ${formatPlanningObjectiveLabel(acs.objective)} · ACS Picks in Plan: ${acs.acsPickCount}/${c.lines.length} · ${threshold}+ Local: ${acsCovN != null ? `${acsCovN.toFixed(1)}%` : '—'}`
      : 'Optimizes board mix along the Cost-vs-Reach curve within budget';
    const kneeFaceLabel = acs?.frontierKnee
      ? `${acs.frontierKnee.faceCount} ${acs.frontierKnee.faceCount === 1 ? 'face' : 'faces'}`
      : '';
    const acsSweetSpotLine = acs?.frontierKnee
      ? `Recommended Mix: Save ${Math.round(acs.frontierKnee.spendSavedPct)}% spend · ${Math.round(acs.frontierKnee.objectiveCapturePct)}% capture (${kneeFaceLabel} · ${fmtMoneyPlain(acs.frontierKnee.cost, c.currency)})`
      : c.costPerThousandTarget1Plus != null
        ? `Cost per 1,000 Reached (1+): ${fmtMoneyPlain(c.costPerThousandTarget1Plus, c.currency)}`
        : 'Corridor 100% Inventory Ceiling benchmark attached when study is run';

    return [
      {
        id: 21,
        x: col1X,
        y: gridY,
        w: cardW,
        h: cardH,
        fillHex: 'F8FAFC',
        borderHex: '2563EB',
        paragraphs: [
          { text: '1. ADTM — DIRECTIONAL TRAFFIC MODEL', sizePt: 10, bold: true, colorHex: '2563EB' },
          { text: adtmHeadline, sizePt: 13.5, bold: true, colorHex: '0A0E27' },
          { text: adtmLocalLine, sizePt: 9.5, colorHex: '334155' },
          ...(adtmFeederLine ? [{ text: adtmFeederLine, sizePt: 9.5, colorHex: '334155' }] : []),
          {
            text: 'Models directional road-network commuter flows by daypart facing each board approach.',
            sizePt: 8.5,
            colorHex: '64748B',
          },
        ],
      },
      {
        id: 22,
        x: col2X,
        y: gridY,
        w: cardW,
        h: cardH,
        fillHex: 'F8FAFC',
        borderHex: 'E4002B',
        paragraphs: [
          { text: '2. AS — ABONTEN SCORE (BOARD QUALITY)', sizePt: 10, bold: true, colorHex: 'E4002B' },
          { text: asHeadline, sizePt: 13.5, bold: true, colorHex: '0A0E27' },
          ...(asMod && asMod.unscoredCount > 0
            ? [{ text: asMixLine, sizePt: 9.5, colorHex: '334155' }]
            : []),
          { text: asAvgLine, sizePt: 9.5, colorHex: '334155' },
          {
            text:
              topBoards.length > 0
                ? `Top Scored: ${topBoards.join(' | ')}`
                : 'Combines directional demand percentile and physical viewability fit (0–100).',
            sizePt: 8.5,
            colorHex: topBoards.length > 0 ? '0F172A' : '64748B',
          },
        ],
      },
      {
        id: 23,
        x: col1X,
        y: row2Y,
        w: cardW,
        h: cardH,
        fillHex: 'F8FAFC',
        borderHex: '059669',
        paragraphs: [
          { text: '3. AAM — AUDIENCE MODEL (REACH & FREQUENCY)', sizePt: 10, bold: true, colorHex: '059669' },
          { text: aamHeadline, sizePt: 13.5, bold: true, colorHex: '0A0E27' },
          {
            text: `${threshold}+ Target Reach: ${fmtNumPlain(aamRN)} · Modeled OTS Impressions: ${fmtNumPlain(aamOts)}`,
            sizePt: 9.5,
            colorHex: '334155',
          },
          { text: aamRangeLine, sizePt: 9.5, colorHex: '334155' },
          {
            text: 'Deduplicates multi-board exposures across corridor demographics & illumination hours.',
            sizePt: 8.5,
            colorHex: '64748B',
          },
        ],
      },
      {
        id: 24,
        x: col2X,
        y: row2Y,
        w: cardW,
        h: cardH,
        fillHex: 'F8FAFC',
        borderHex: '7C3AED',
        paragraphs: [
          { text: '4. ACS — CAMPAIGN OPTIMIZATION', sizePt: 10, bold: true, colorHex: '7C3AED' },
          { text: acsHeadline, sizePt: 13.5, bold: true, colorHex: '0A0E27' },
          { text: acsMetaLine, sizePt: 9.5, colorHex: '334155' },
          { text: acsSweetSpotLine, sizePt: 9.5, colorHex: '334155' },
          {
            text:
              c.costPerThousandTarget1Plus != null && acs?.frontierKnee
                ? `Selected Plan Cost per 1,000 Reached (1+): ${fmtMoneyPlain(c.costPerThousandTarget1Plus, c.currency)}`
                : 'Selects the highest-yield face combination along the Cost-vs-Reach curve.',
            sizePt: 8.5,
            colorHex: '64748B',
          },
        ],
      },
    ];
  };

  // --- DEDICATED ABONTEN MODELS INTELLIGENCE SLIDE (when model scores are attached) ---
  if (models) {
    const modelsPage = slides.length + 1;
    slides.push(
      makeSlideSpec('FFFFFF', [
        { id: 2, x: 0, y: 0, w: SLIDE_W, h: 90000, shape: 'rect', fillHex: '0A0E27', paragraphs: [{ text: '' }] },
        {
          id: 3,
          x: 500000,
          y: 210000,
          w: 11100000,
          h: 620000,
          paragraphs: [
            { text: 'ABONTEN MODELS INTELLIGENCE (ADTM · AS · AAM · ACS)', sizePt: 21, bold: true, colorHex: '0A0E27' },
            {
              text: `${input.campaignName} · Directional traffic, Abonten Score (AS), deduplicated reach & mix optimization`,
              sizePt: 11,
              colorHex: '475569',
            },
          ],
        },
        ...buildAbontenModelCards(960000, 2480000, 220000),
        ...footerBoxes(input.agencyName, input.campaignName, input.versionNumber, modelsPage, isIndicativeDraft),
      ]),
    );
  }

  // --- SITE SHOWCASE CARDS WITH REFERENCE PHOTOS & PER-BOARD ABONTEN SCORE (2 SITES PER SLIDE, #1078, #1087) ---
  for (let i = 0; i < c.lines.length; i += 2) {
    const pair = c.lines.slice(i, i + 2);
    const pageNum = slides.length + 1;
    const boxes: TextBoxSpec[] = [
      { id: 2, x: 0, y: 0, w: SLIDE_W, h: 90000, shape: 'rect', fillHex: '0A0E27', paragraphs: [{ text: '' }] },
      {
        id: 3,
        x: 500000,
        y: 220000,
        w: 11100000,
        h: 600000,
        paragraphs: [
          {
            text: `RECOMMENDED SITES (${i + 1}–${i + pair.length} OF ${c.lines.length})`,
            sizePt: 20,
            bold: true,
            colorHex: '0A0E27',
          },
          {
            text: isIndicativeDraft
              ? `${input.campaignName} · Buying Intention (Indicative Draft)`
              : `${input.campaignName} · Plan v${input.versionNumber}`,
            sizePt: 11,
            colorHex: '64748B',
          },
        ],
      },
    ];
    const pics: PictureSpec[] = [];
    const rels: { rId: string; target: string }[] = [];

    pair.forEach((line, idx) => {
      const cardX = idx === 0 ? 500000 : 6250000;
      const cardW = 5400000;
      const photoH = 2250000;
      const photoY = 980000;
      const sitePhoto =
        input.facePhotos?.[line.faceId] ??
        input.sitePhotos?.[line.faceId] ??
        input.sitePhotos?.[line.siteId];

      if (sitePhoto) {
        const rId = `rId${2 + idx}`;
        const reg = registerImage(sitePhoto, `site-${i + idx + 1}`);
        const photoBox = { x: cardX, y: photoY, w: cardW, h: photoH };
        const placed = computeImagePlacement(
          getImageDimensions(sitePhoto.data),
          photoBox,
          'auto',
        );
        if (placed.letterboxed) {
          // Subtle light backdrop frame so portrait phone shots sit cleanly without distortion (#1087)
          boxes.push({
            id: 40 + idx,
            x: cardX,
            y: photoY,
            w: cardW,
            h: photoH,
            shape: 'rect',
            fillHex: 'F1F5F9',
            borderHex: 'CBD5E1',
            paragraphs: [{ text: '' }],
          });
        }
        rels.push({ rId, target: reg.relTarget });
        pics.push({
          id: 30 + idx,
          rId,
          name: `${line.siteName} Reference Photo`,
          x: placed.x,
          y: placed.y,
          w: placed.w,
          h: placed.h,
          srcRect: placed.srcRect,
          noChangeAspect: true,
        });
      } else {
        boxes.push({
          id: 30 + idx,
          x: cardX,
          y: photoY,
          w: cardW,
          h: photoH,
          fillHex: 'F1F5F9',
          borderHex: 'CBD5E1',
          paragraphs: [
            {
              text: 'Reference photo pending partner upload',
              sizePt: 11,
              colorHex: '64748B',
              align: 'ctr',
            },
          ],
        });
      }

      const litLabel = line.illuminated === true ? 'Lit' : line.illuminated === false ? 'Unlit' : 'TBC';
      const fs = faceScores?.[line.faceId];
      const hasBoardScore = Boolean(fs && (fs.asTier != null || fs.directionalDemand != null));
      const tierDisplay = fs?.asTier
        ? fs.asTier === 'watch'
          ? 'Watch (targeted local placement)'
          : formatAsTierLabel(fs.asTier)
        : null;
      const boardScoreParts = hasBoardScore && fs
        ? [
            tierDisplay,
            fs.directionalDemand != null ? `Demand ${Math.round(fs.directionalDemand)}/100` : null,
            fs.viewabilityFit != null ? `Fit ${Math.round(fs.viewabilityFit)}/100` : null,
            fs.timeInViewSeconds != null ? `${fs.timeInViewSeconds.toFixed(1)}s view` : null,
            fs.isAcsPick ? 'ACS Pick' : null,
          ].filter(Boolean)
        : [];
      const boardScoreText =
        boardScoreParts.length > 0
          ? `Abonten Score: ${boardScoreParts.join(' · ')}`
          : null;
      const boardScoreColor = !hasBoardScore
        ? '64748B'
        : fs?.asTier === 'prime'
          ? 'B45309'
          : fs?.asTier === 'strong'
            ? '059669'
            : '1D4ED8';

      boxes.push({
        id: 10 + idx,
        x: cardX,
        y: photoY + photoH + 90000,
        w: cardW,
        h: 2900000,
        fillHex: 'F8FAFC',
        borderHex: line.isMustHave ? 'E4002B' : 'CBD5E1',
        paragraphs: [
          {
            text: `#${i + idx + 1} ${line.siteName} · ${line.faceName}`,
            sizePt: 13,
            bold: true,
            colorHex: '0A0E27',
          },
          {
            text: `${line.vendorName} · ${line.market}${line.isMustHave ? ' · MUST-HAVE' : ''}`,
            sizePt: 9.5,
            bold: true,
            colorHex: 'E4002B',
          },
          ...(boardScoreText
            ? [
                {
                  text: boardScoreText,
                  sizePt: 9.5,
                  bold: true,
                  colorHex: boardScoreColor,
                },
              ]
            : []),
          {
            text: `${humanFormat(line.format)} · ${line.dimensions ?? '—'} · ${litLabel}${line.facing ? ` · Facing ${line.facing}` : ''}`,
            sizePt: 10,
            colorHex: '334155',
          },
          {
            text: `Flight: ${line.startDate ?? ''} to ${inclusiveEnd(line.endDate)} (${line.billingQuantity} ${line.billingUnit}${line.billingQuantity !== 1 ? 's' : ''})`,
            sizePt: 10,
            colorHex: '334155',
          },
          {
            text: line.rateOnRequest
              ? 'Client Media Rate: Rate on request'
              : `Client Media Rate: ${fmtMoneyPlain(line.clientMediaTotal, c.currency)}`,
            sizePt: 12,
            bold: true,
            colorHex: line.rateOnRequest ? 'B45309' : '059669',
          },
          {
            text: line.rateOnRequest
              ? 'Pricing excluded from totals pending partner quote'
              : `Prod & Install: ${fmtMoneyPlain(line.productionCost, c.currency)} · ${c.permitLabel}: ${
                  line.permitMode === 'pass_through'
                    ? fmtMoneyPlain(line.permitCost, c.currency)
                    : 'Included'
                }`,
            sizePt: 9.5,
            colorHex: '475569',
          },
          {
            text: line.availabilityLabel
              ? `Availability: ${line.availabilityLabel}${line.holdExpiresAt ? ` (exp ${formatMarketTimestamp(line.holdExpiresAt, c.countryCode)})` : ''}`
              : `Hold: ${line.effectiveHoldStatus.toUpperCase()}${line.holdExpiresAt ? ` (exp ${formatMarketTimestamp(line.holdExpiresAt, c.countryCode)})` : ''}`,
            sizePt: 9.5,
            bold: true,
            colorHex:
              line.effectiveHoldStatus === 'unavailable'
                ? 'DC2626'
                : line.availabilityLabel === 'Available'
                  ? '059669'
                  : '92400E',
          },
          ...(line.clientNote
            ? [{ text: `Note: ${line.clientNote}`, sizePt: 9.5, colorHex: '0F172A' }]
            : []),
        ],
      });
    });

    boxes.push(...footerBoxes(input.agencyName, input.campaignName, input.versionNumber, pageNum, isIndicativeDraft));
    slides.push(makeSlideSpec('FFFFFF', boxes, pics, rels));
  }

  // --- FINAL SLIDE (APPENDIX): AUDIENCE METHODOLOGY & PROVENANCE (#1079) ---
  const appendixPage = slides.length + 1;
  const disclosureParagraphs: TextBoxSpec['paragraphs'] = [
    { text: 'METHODOLOGY DISCLOSURE', sizePt: models ? 12 : 10, bold: true, colorHex: '0A0E27' },
    {
      text: '• Directional travel flows (Abonten ADTM) are composed with saved face viewing profiles, illumination schedules, and WorldPop demographic strata (Abonten AAM) to estimate deduplicated reach and frequency across the flight.',
      sizePt: models ? 10 : 9,
      colorHex: '475569',
    },
    {
      text: '• All audience figures are uncalibrated planning forecasts for media selection and remain separate from post-campaign Proof-of-Performance (POP) delivery evidence.',
      sizePt: models ? 10 : 9,
      colorHex: '475569',
    },
  ];
  const appendixBodyBoxes: TextBoxSpec[] = models
    ? [
        {
          id: 4,
          x: 500000,
          y: 1050000,
          w: 11100000,
          h: 4950000,
          fillHex: 'F8FAFC',
          borderHex: 'CBD5E1',
          paragraphs: [
            { text: 'MODELED DELIVERY BREAKDOWN', sizePt: 12, bold: true, colorHex: '0A0E27' },
            {
              text: `• Target Cohort: ${aud?.targetDescription || 'All modeled adults'} · 1+ Reach: ${fmtNumPlain(aud?.reach1Plus)} · ${aud?.targetThreshold ?? 4}+ Reach: ${fmtNumPlain(aud?.reachNPlus)} · Modeled OTS: ${fmtNumPlain(aud?.modeledOts)}`,
              sizePt: 11,
              colorHex: '334155',
            },
            {
              text: `• Local Corridor Coverage (1+): ${aud?.localCoverage1PlusPct != null ? `${aud.localCoverage1PlusPct.toFixed(1)}%` : '—'} · Corridor 100% Inventory Ceiling: ${aud?.corridorCeiling1PlusPct != null ? `${aud.corridorCeiling1PlusPct.toFixed(1)}%` : '—'} · Feeder Commuters: ${aud?.feederReach1Plus != null ? `+${fmtNumPlain(aud.feederReach1Plus)}` : '—'}`,
              sizePt: 11,
              colorHex: '334155',
            },
            {
              text: `• CPM (per 1,000 impressions): ${c.mediaCpm != null ? fmtMoneyPlain(c.mediaCpm, c.currency) : '—'} · Cost per 1,000 people reached (1+): ${c.costPerThousandTarget1Plus != null ? fmtMoneyPlain(c.costPerThousandTarget1Plus, c.currency) : '—'}`,
              sizePt: 11,
              colorHex: '334155',
            },
            ...disclosureParagraphs,
          ],
        },
      ]
    : [
        ...buildAbontenModelCards(880000, 1980000, 160000),
        {
          id: 4,
          x: 500000,
          y: 5120000,
          w: 11100000,
          h: 1080000,
          fillHex: 'F8FAFC',
          borderHex: 'CBD5E1',
          paragraphs: disclosureParagraphs,
        },
      ];

  slides.push(
    makeSlideSpec('FFFFFF', [
      { id: 2, x: 0, y: 0, w: SLIDE_W, h: 90000, shape: 'rect', fillHex: '64748B', paragraphs: [{ text: '' }] },
      {
        id: 3,
        x: 500000,
        y: models ? 240000 : 200000,
        w: 11100000,
        h: models ? 600000 : 580000,
        paragraphs: [
          {
            text: models
              ? 'APPENDIX — AUDIENCE METHODOLOGY & PROVENANCE'
              : 'APPENDIX — AUDIENCE METHODOLOGY & ABONTEN MODELS (ADTM · AS · AAM · ACS)',
            sizePt: models ? 20 : 18,
            bold: true,
            colorHex: '0A0E27',
          },
          {
            text: models
              ? 'Technical forecasting assumptions and coverage diagnostics for media governance'
              : 'Technical forecasting models, board scoring framework, and governance disclosure',
            sizePt: models ? 11 : 10.5,
            colorHex: '64748B',
          },
        ],
      },
      ...appendixBodyBoxes,
      ...footerBoxes(input.agencyName, input.campaignName, input.versionNumber, appendixPage, isIndicativeDraft),
    ]),
  );

  return {
    slideWidthEmu: SLIDE_W,
    slideHeightEmu: SLIDE_H,
    slides,
    mediaEntries,
  };
}

/**
 * Build an editable, print-friendly light-theme widescreen (16:9) OOXML .pptx
 * Client Pitch Pack branded for the presenting agency (#1077, #1078, #1079).
 */
export function buildPitchDeckPptx(input: PitchDeckPptxInput): Buffer {
  const model = buildPitchDeckSlideModel(input);
  const slides: BuiltSlide[] = model.slides.map(renderSlideXml);
  const mediaFiles: ZipEntryInput[] = model.mediaEntries.map((m) => ({
    name: m.name,
    content: m.data,
  }));

  // Assemble valid OOXML PresentationML package including PNG/JPG image defaults
  const slideOverrides = slides
    .map(
      (_, idx) =>
        `<Override PartName="/ppt/slides/slide${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    )
    .join('\n  ');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Default Extension="jpg" ContentType="image/jpeg"/>
  <Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>
  <Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>
  <Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>
  <Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>
  ${slideOverrides}
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>
</Relationships>`;

  const sldIdList = slides
    .map((_, idx) => `<p:sldId id="${256 + idx}" r:id="rId${idx + 2}"/>`)
    .join('');

  const presentationXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>
  <p:sldIdLst>${sldIdList}</p:sldIdLst>
  <p:sldSz cx="${SLIDE_W}" cy="${SLIDE_H}" type="screen16x9"/>
  <p:notesSz cx="6858000" cy="9144000"/>
</p:presentation>`;

  const presRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>
  ${slides
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${idx + 1}.xml"/>`,
    )
    .join('\n  ')}
</Relationships>`;

  const slideMasterXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
  <p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>
</p:sldMaster>`;

  const slideMasterRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>
</Relationships>`;

  const slideLayoutXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">
  <p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/></p:spTree></p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sldLayout>`;

  const slideLayoutRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>
</Relationships>`;

  const themeXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Abonten">
  <a:themeElements>
    <a:clrScheme name="Abonten">
      <a:dk1><a:srgbClr val="0A0E27"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="334155"/></a:dk2><a:lt2><a:srgbClr val="F8FAFC"/></a:lt2>
      <a:accent1><a:srgbClr val="E4002B"/></a:accent1><a:accent2><a:srgbClr val="2563EB"/></a:accent2>
      <a:accent3><a:srgbClr val="059669"/></a:accent3><a:accent4><a:srgbClr val="F59E0B"/></a:accent4>
      <a:accent5><a:srgbClr val="7C3AED"/></a:accent5><a:accent6><a:srgbClr val="0D9488"/></a:accent6>
      <a:hlink><a:srgbClr val="2563EB"/></a:hlink><a:folHlink><a:srgbClr val="7C3AED"/></a:folHlink>
    </a:clrScheme>
    <a:fontScheme name="Abonten">
      <a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont>
      <a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont>
    </a:fontScheme>
    <a:fmtScheme name="Abonten">
      <a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
      <a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
      <a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
      <a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>
    </a:fmtScheme>
  </a:themeElements>
</a:theme>`;

  const entries: ZipEntryInput[] = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'ppt/presentation.xml', content: presentationXml },
    { name: 'ppt/_rels/presentation.xml.rels', content: presRelsXml },
    { name: 'ppt/slideMasters/slideMaster1.xml', content: slideMasterXml },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', content: slideMasterRelsXml },
    { name: 'ppt/slideLayouts/slideLayout1.xml', content: slideLayoutXml },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', content: slideLayoutRelsXml },
    { name: 'ppt/theme/theme1.xml', content: themeXml },
    ...slides.flatMap((slide, idx) => {
      const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
  ${slide.imageRels
    .map(
      (r) =>
        `<Relationship Id="${r.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${r.target}"/>`,
    )
    .join('\n  ')}
</Relationships>`;
      return [
        { name: `ppt/slides/slide${idx + 1}.xml`, content: slide.xml },
        { name: `ppt/slides/_rels/slide${idx + 1}.xml.rels`, content: relsXml },
      ];
    }),
    ...mediaFiles,
  ];

  return buildZipBuffer(entries);
}
