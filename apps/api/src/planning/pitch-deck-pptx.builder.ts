import type { PlanVersionAudienceSnapshot } from '@abonten/contracts/plan-versions';
import {
  budgetBasisLabel,
  projectClientCommercialSummary,
  type ClientPlanCommercialLine,
  type ClientPlanCommercialSummary,
  type PlanCommercialSummary,
} from './plan-commercial';
import { buildZipBuffer, xmlEscape } from './ooxml-zip';

export interface PitchDeckPptxInput {
  versionNumber: number;
  versionStatus: string;
  lockedAtIso: string;
  campaignName: string;
  agencyName: string;
  clientName: string;
  flightStart: string | null;
  flightEnd: string | null;
  earliestHoldExpiresAt: string | null;
  agencyCommercial: PlanCommercialSummary;
  audience: PlanVersionAudienceSnapshot | null;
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

function fmtUtc(iso: string | null): string {
  if (!iso) return 'TBC';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

function inclusiveEnd(exclusiveEnd: string | null): string {
  if (!exclusiveEnd || !/^\d{4}-\d{2}-\d{2}$/.test(exclusiveEnd)) return exclusiveEnd ?? '';
  const ms = Date.parse(`${exclusiveEnd}T00:00:00Z`);
  if (!Number.isFinite(ms)) return exclusiveEnd;
  return new Date(ms - 86_400_000).toISOString().slice(0, 10);
}

interface TextBoxSpec {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  fillHex?: string;
  borderHex?: string;
  paragraphs: {
    text: string;
    sizePt?: number;
    bold?: boolean;
    colorHex?: string;
    align?: 'l' | 'ctr' | 'r';
  }[];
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
      const sz = Math.round((p.sizePt ?? 12) * 100);
      const b = p.bold ? ' b="1"' : '';
      const algn = p.align ? ` algn="${p.align}"` : '';
      const color = p.colorHex ?? 'FFFFFF';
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
      <a:prstGeom prst="roundRect"><a:avLst/></a:prstGeom>
      ${fillXml}
      ${lnXml}
    </p:spPr>
    <p:txBody>
      <a:bodyPr wrap="square" lIns="114300" tIns="76200" rIns="114300" bIns="76200"/>
      <a:lstStyle/>
      ${pXml}
    </p:txBody>
  </p:sp>`;
}

function buildSlideXml(bgHex: string, boxes: readonly TextBoxSpec[]): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">
  <p:cSld>
    <p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgHex}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>
    <p:spTree>
      <p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>
      <p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>
      ${boxes.map(renderShapeXml).join('\n')}
    </p:spTree>
  </p:cSld>
  <p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>
</p:sld>`;
}

/**
 * Build an editable widescreen (16:9) OOXML .pptx Client Pitch Pack using
 * Abonten navy (#0A0E27) + brand red (#E4002B) palette.
 *
 * STRICT CONFIDENTIALITY INVARIANT (#1037, #1048):
 * Commercial data is ALWAYS derived strictly through projectClientCommercialSummary() —
 * agency buy rates, discounts, principal margin, and internalNote are NEVER present
 * anywhere in any slide XML.
 */
export function buildPitchDeckPptx(input: PitchDeckPptxInput): Buffer {
  const c: ClientPlanCommercialSummary = projectClientCommercialSummary(input.agencyCommercial);
  const aud = input.audience;
  const deadlineIso = input.earliestHoldExpiresAt ?? c.holds.earliestHoldExpiresAt;
  const deadlineText = deadlineIso
    ? `Approve by ${fmtUtc(deadlineIso)} or partner holds lapse`
    : 'Partner option holds pending confirmation';
  const flightText =
    input.flightStart && input.flightEnd
      ? `${input.flightStart} to ${inclusiveEnd(input.flightEnd)} (inclusive)`
      : 'See schedule dates';

  const slides: string[] = [];

  // --- SLIDE 1: TITLE & EXECUTIVE SUMMARY ---
  slides.push(
    buildSlideXml('0A0E27', [
      {
        id: 2,
        x: 550000,
        y: 420000,
        w: 2200000,
        h: 420000,
        fillHex: 'E4002B',
        paragraphs: [
          { text: `abonten · PLAN v${input.versionNumber}`, sizePt: 13, bold: true, colorHex: 'FFFFFF', align: 'ctr' },
        ],
      },
      {
        id: 3,
        x: 550000,
        y: 1000000,
        w: 11000000,
        h: 1150000,
        paragraphs: [
          { text: input.campaignName, sizePt: 34, bold: true, colorHex: 'FFFFFF' },
          {
            text: `Prepared for ${input.clientName} by ${input.agencyName} · ${flightText}`,
            sizePt: 15,
            colorHex: '9BA8C7',
          },
        ],
      },
      {
        id: 4,
        x: 550000,
        y: 2300000,
        w: 11000000,
        h: 520000,
        fillHex: '131A3A',
        borderHex: 'FFB020',
        paragraphs: [{ text: deadlineText, sizePt: 13, bold: true, colorHex: 'FFB020' }],
      },
      // 4 KPI Cards across bottom
      {
        id: 5,
        x: 550000,
        y: 3150000,
        w: 2600000,
        h: 1850000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: [
          { text: 'GRAND TOTAL PAYABLE', sizePt: 10, bold: true, colorHex: '9BA8C7' },
          { text: fmtMoneyPlain(c.grandTotalPayable, c.currency), sizePt: 20, bold: true, colorHex: 'FFFFFF' },
          {
            text: `Against Budget (${budgetBasisLabel(c.budgetBasis)}): ${fmtMoneyPlain(c.againstBudgetAmount, c.currency)}${c.againstBudgetPct != null ? ` (${c.againstBudgetPct}%)` : ''}`,
            sizePt: 10,
            colorHex: '34D399',
          },
        ],
      },
      {
        id: 6,
        x: 3350000,
        y: 3150000,
        w: 2600000,
        h: 1850000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: [
          { text: '1+ MODELED REACH', sizePt: 10, bold: true, colorHex: '9BA8C7' },
          { text: fmtNumPlain(aud?.reach1Plus), sizePt: 24, bold: true, colorHex: 'FFFFFF' },
          {
            text: `${aud?.targetThreshold ?? 4}+ Reach: ${fmtNumPlain(aud?.reachNPlus)}`,
            sizePt: 11,
            colorHex: '9BA8C7',
          },
        ],
      },
      {
        id: 7,
        x: 6150000,
        y: 3150000,
        w: 2600000,
        h: 1850000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: [
          { text: 'MODELED OTS & CPM', sizePt: 10, bold: true, colorHex: '9BA8C7' },
          { text: fmtNumPlain(aud?.modeledOts), sizePt: 22, bold: true, colorHex: 'FFFFFF' },
          {
            text: c.mediaCpm != null ? `Media CPM: ${fmtMoneyPlain(c.mediaCpm, c.currency)}` : 'Media CPM: —',
            sizePt: 11,
            colorHex: '3B82F6',
          },
        ],
      },
      {
        id: 8,
        x: 8950000,
        y: 3150000,
        w: 2600000,
        h: 1850000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: [
          { text: 'INVENTORY & HOLDS', sizePt: 10, bold: true, colorHex: '9BA8C7' },
          { text: `${c.lines.length} Faces`, sizePt: 24, bold: true, colorHex: 'FFFFFF' },
          {
            text: `${c.holds.heldCount + c.holds.confirmedCount}/${c.holds.totalLines} Held or Confirmed`,
            sizePt: 11,
            colorHex: '34D399',
          },
        ],
      },
      {
        id: 9,
        x: 550000,
        y: 5900000,
        w: 11000000,
        h: 500000,
        paragraphs: [
          {
            text: `Version v${input.versionNumber} (${input.versionStatus.toUpperCase()}) · Locked ${fmtUtc(input.lockedAtIso)} · Target: ${aud?.targetDescription || 'All modeled adults'}`,
            sizePt: 10,
            colorHex: '9BA8C7',
          },
        ],
      },
    ]),
  );

  // --- SLIDE 2: MODELED AUDIENCE & COVERAGE RATIONALE ---
  slides.push(
    buildSlideXml('0A0E27', [
      {
        id: 2,
        x: 550000,
        y: 380000,
        w: 11000000,
        h: 720000,
        paragraphs: [
          { text: 'MODELED AUDIENCE & CORRIDOR COVERAGE RATIONALE', sizePt: 22, bold: true, colorHex: 'FFFFFF' },
          {
            text: `Target Audience: ${aud?.targetDescription || 'All modeled adults'} · Uncalibrated Abonten AAM planning forecast`,
            sizePt: 12,
            colorHex: '9BA8C7',
          },
        ],
      },
      {
        id: 3,
        x: 550000,
        y: 1300000,
        w: 5300000,
        h: 4500000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: [
          { text: 'DELIVERY HIGHLIGHTS', sizePt: 13, bold: true, colorHex: 'E4002B' },
          { text: `• 1+ Modeled Reach: ${fmtNumPlain(aud?.reach1Plus)}`, sizePt: 14, bold: true, colorHex: 'FFFFFF' },
          {
            text: `• ${aud?.targetThreshold ?? 4}+ Modeled Reach: ${fmtNumPlain(aud?.reachNPlus)}`,
            sizePt: 14,
            bold: true,
            colorHex: 'FFFFFF',
          },
          {
            text: `• Average OTS Frequency: ${aud?.avgFrequency != null ? `${fmtNumPlain(aud.avgFrequency, 1)}×` : '—'}`,
            sizePt: 13,
            colorHex: 'E5E7EB',
          },
          {
            text: `• Total Modeled OTS: ${fmtNumPlain(aud?.modeledOts)}`,
            sizePt: 13,
            colorHex: 'E5E7EB',
          },
          {
            text: `• Canonical Media CPM: ${c.mediaCpm != null ? fmtMoneyPlain(c.mediaCpm, c.currency) : '—'}`,
            sizePt: 13,
            colorHex: '34D399',
          },
          {
            text: `• Cost per 1,000 Target 1+: ${c.costPerThousandTarget1Plus != null ? fmtMoneyPlain(c.costPerThousandTarget1Plus, c.currency) : '—'}`,
            sizePt: 13,
            colorHex: 'E5E7EB',
          },
        ],
      },
      {
        id: 4,
        x: 6250000,
        y: 1300000,
        w: 5300000,
        h: 4500000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: [
          { text: 'CORRIDOR COVERAGE & PROVENANCE', sizePt: 13, bold: true, colorHex: '3B82F6' },
          {
            text: `• Local Corridor Coverage (1+): ${aud?.localCoverage1PlusPct != null ? `${aud.localCoverage1PlusPct.toFixed(1)}%` : '—'}`,
            sizePt: 13,
            colorHex: 'FFFFFF',
          },
          {
            text: `• Corridor 100% Inventory Ceiling: ${aud?.corridorCeiling1PlusPct != null ? `${aud.corridorCeiling1PlusPct.toFixed(1)}%` : '—'}`,
            sizePt: 13,
            colorHex: 'E5E7EB',
          },
          {
            text: `• Feeder Commuters Added (1+): ${aud?.feederReach1Plus != null ? `+${fmtNumPlain(aud.feederReach1Plus)}` : '—'}`,
            sizePt: 13,
            colorHex: 'E5E7EB',
          },
          {
            text: '• Exposure Basis: Directional travel demand (ADTM) composed with saved face viewing checks and WorldPop demographic strata.',
            sizePt: 11,
            colorHex: '9BA8C7',
          },
          {
            text: '• Disclosure: Modeled uncalibrated OOH planning estimate; separate from post-campaign proof-of-performance delivery.',
            sizePt: 11,
            colorHex: '9BA8C7',
          },
        ],
      },
    ]),
  );

  // --- SLIDE 3: COMMERCIAL COST BUILD-UP & MARKET MIX ---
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
      text: `• ${mkt}: ${st.count} face${st.count !== 1 ? 's' : ''} — ${fmtMoneyPlain(st.media, c.currency)}`,
      sizePt: 13,
      colorHex: 'E5E7EB',
    }));

  const commercialRows: TextBoxSpec['paragraphs'] = [
    { text: 'CLIENT INVESTMENT BUILD-UP', sizePt: 13, bold: true, colorHex: 'E4002B' },
    { text: `Media Subtotal: ${fmtMoneyPlain(c.mediaSubtotal, c.currency)}`, sizePt: 13, colorHex: 'FFFFFF' },
    { text: `Production & Installation: ${fmtMoneyPlain(c.productionSubtotal, c.currency)}`, sizePt: 13, colorHex: 'E5E7EB' },
  ];
  if (c.arconVettingFee > 0) {
    commercialRows.push({
      text: `${c.vettingLabel}: ${fmtMoneyPlain(c.arconVettingFee, c.currency)}`,
      sizePt: 13,
      colorHex: 'E5E7EB',
    });
  }
  if (c.permitPassThroughSubtotal > 0) {
    commercialRows.push({
      text: `${c.permitLabel} (pass-through): ${fmtMoneyPlain(c.permitPassThroughSubtotal, c.currency)}`,
      sizePt: 13,
      colorHex: 'E5E7EB',
    });
  }
  if (c.commercialModel === 'transparent_fee' && c.agencyFee > 0) {
    commercialRows.push({
      text: `Agency Fee (${c.effectiveAgencyFeePct}%): ${fmtMoneyPlain(c.agencyFee, c.currency)}`,
      sizePt: 13,
      colorHex: 'E5E7EB',
    });
  }
  commercialRows.push(
    { text: `${c.taxLabel} (${c.vatPct}%): ${fmtMoneyPlain(c.vatAmount, c.currency)}`, sizePt: 13, colorHex: 'E5E7EB' },
    { text: `GRAND TOTAL PAYABLE: ${fmtMoneyPlain(c.grandTotalPayable, c.currency)}`, sizePt: 16, bold: true, colorHex: '34D399' },
    {
      text: `Against Budget (${budgetBasisLabel(c.budgetBasis)}): ${fmtMoneyPlain(c.againstBudgetAmount, c.currency)}${c.againstBudgetPct != null ? ` (${c.againstBudgetPct}%)` : ''}`,
      sizePt: 12,
      colorHex: '9BA8C7',
    },
  );
  if (c.billedOnTopAmount > 0) {
    commercialRows.push({
      text: `Billed on top: ${fmtMoneyPlain(c.billedOnTopAmount, c.currency)} (${c.billedOnTopLabels.join(' + ')})`,
      sizePt: 11,
      colorHex: 'FFB020',
    });
  }

  slides.push(
    buildSlideXml('0A0E27', [
      {
        id: 2,
        x: 550000,
        y: 380000,
        w: 11000000,
        h: 720000,
        paragraphs: [
          { text: 'MEDIA INVESTMENT & MARKET MIX', sizePt: 22, bold: true, colorHex: 'FFFFFF' },
          {
            text: `Currency: ${c.currency} (${c.fxRef ?? 'Native'}) · ${c.lines.length} selected faces · ${deadlineText}`,
            sizePt: 12,
            colorHex: '9BA8C7',
          },
        ],
      },
      {
        id: 3,
        x: 550000,
        y: 1300000,
        w: 5800000,
        h: 4800000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: commercialRows,
      },
      {
        id: 4,
        x: 6650000,
        y: 1300000,
        w: 4900000,
        h: 4800000,
        fillHex: '131A3A',
        borderHex: '243056',
        paragraphs: [
          { text: 'ALLOCATION BY MARKET', sizePt: 13, bold: true, colorHex: '3B82F6' },
          ...marketLines,
        ],
      },
    ]),
  );

  // --- SLIDES 4+: SITE CARDS (2 SITES PER SLIDE) ---
  for (let i = 0; i < c.lines.length; i += 2) {
    const pair: ClientPlanCommercialLine[] = c.lines.slice(i, i + 2);
    const cards: TextBoxSpec[] = [
      {
        id: 2,
        x: 550000,
        y: 360000,
        w: 11000000,
        h: 650000,
        paragraphs: [
          {
            text: `RECOMMENDED SITES (${i + 1}–${i + pair.length} OF ${c.lines.length})`,
            sizePt: 20,
            bold: true,
            colorHex: 'FFFFFF',
          },
          { text: `${input.campaignName} · Plan v${input.versionNumber}`, sizePt: 11, colorHex: '9BA8C7' },
        ],
      },
    ];

    pair.forEach((line, idx) => {
      const x = idx === 0 ? 550000 : 6250000;
      const litLabel = line.illuminated === true ? 'Lit' : line.illuminated === false ? 'Unlit' : 'TBC';
      const gpsLabel = line.gps
        ? `${line.gps.latitude.toFixed(4)}, ${line.gps.longitude.toFixed(4)}`
        : 'Recorded in Abonten';
      cards.push({
        id: 3 + idx,
        x,
        y: 1200000,
        w: 5300000,
        h: 5000000,
        fillHex: '131A3A',
        borderHex: line.isMustHave ? 'E4002B' : '243056',
        paragraphs: [
          {
            text: `#${i + idx + 1} ${line.siteName} · ${line.faceName}`,
            sizePt: 15,
            bold: true,
            colorHex: 'FFFFFF',
          },
          {
            text: `${line.vendorName} · ${line.market}${line.isMustHave ? ' · MUST-HAVE' : ''}`,
            sizePt: 11,
            bold: true,
            colorHex: 'E4002B',
          },
          {
            text: `Format & Specs: ${line.format} · ${line.dimensions ?? '—'} · ${litLabel}${line.facing ? ` · Facing ${line.facing}` : ''}`,
            sizePt: 12,
            colorHex: 'E5E7EB',
          },
          {
            text: `Flight: ${line.startDate ?? ''} to ${inclusiveEnd(line.endDate)} (${line.billingQuantity} ${line.billingUnit}${line.billingQuantity !== 1 ? 's' : ''})`,
            sizePt: 12,
            colorHex: 'E5E7EB',
          },
          {
            text: `Client Media Rate: ${fmtMoneyPlain(line.clientMediaTotal, c.currency)}`,
            sizePt: 14,
            bold: true,
            colorHex: '34D399',
          },
          {
            text: `Production & Install: ${fmtMoneyPlain(line.productionCost, c.currency)} · ${c.permitLabel}: ${
              line.permitMode === 'pass_through'
                ? fmtMoneyPlain(line.permitCost, c.currency)
                : 'Included in vendor rate'
            }`,
            sizePt: 11,
            colorHex: '9BA8C7',
          },
          {
            text: `Hold Status: ${line.effectiveHoldStatus.toUpperCase()}${line.holdExpiresAt ? ` (exp ${fmtUtc(line.holdExpiresAt)})` : ''}`,
            sizePt: 11,
            colorHex: 'FFB020',
          },
          { text: `GPS: ${gpsLabel}`, sizePt: 10, colorHex: '9BA8C7' },
          ...(line.clientNote
            ? [{ text: `Note: ${line.clientNote}`, sizePt: 11, colorHex: 'FFFFFF' }]
            : []),
        ],
      });
    });

    slides.push(buildSlideXml('0A0E27', cards));
  }

  // Assemble valid OOXML PresentationML package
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
      <a:dk1><a:srgbClr val="0A0A0A"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="0A0E27"/></a:dk2><a:lt2><a:srgbClr val="F5F5F5"/></a:lt2>
      <a:accent1><a:srgbClr val="E4002B"/></a:accent1><a:accent2><a:srgbClr val="3B82F6"/></a:accent2>
      <a:accent3><a:srgbClr val="34D399"/></a:accent3><a:accent4><a:srgbClr val="FFB020"/></a:accent4>
      <a:accent5><a:srgbClr val="A855F7"/></a:accent5><a:accent6><a:srgbClr val="2DD4BF"/></a:accent6>
      <a:hlink><a:srgbClr val="3B82F6"/></a:hlink><a:folHlink><a:srgbClr val="A855F7"/></a:folHlink>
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

  const slideRelXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
</Relationships>`;

  const entries = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'ppt/presentation.xml', content: presentationXml },
    { name: 'ppt/_rels/presentation.xml.rels', content: presRelsXml },
    { name: 'ppt/slideMasters/slideMaster1.xml', content: slideMasterXml },
    { name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels', content: slideMasterRelsXml },
    { name: 'ppt/slideLayouts/slideLayout1.xml', content: slideLayoutXml },
    { name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels', content: slideLayoutRelsXml },
    { name: 'ppt/theme/theme1.xml', content: themeXml },
    ...slides.flatMap((xml, idx) => [
      { name: `ppt/slides/slide${idx + 1}.xml`, content: xml },
      { name: `ppt/slides/_rels/slide${idx + 1}.xml.rels`, content: slideRelXml },
    ]),
  ];

  return buildZipBuffer(entries);
}
