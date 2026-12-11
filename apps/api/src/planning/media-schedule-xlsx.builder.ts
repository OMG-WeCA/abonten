import type { PlanVersionAudienceSnapshot } from '@abonten/contracts/plan-versions';
import {
  budgetBasisLabel,
  commercialModelLabel,
  projectClientCommercialSummary,
  type AgencyPlanCommercialLine,
  type ClientPlanCommercialLine,
  type ClientPlanCommercialSummary,
  type PlanCommercialSummary,
} from './plan-commercial';
import {
  formatAsTierLabel,
  formatPlanningObjectiveLabel,
  projectClientAudienceSnapshot,
} from './cost-reach-chart.builder';
import { buildZipBuffer, safeExcelText, xmlEscape } from './ooxml-zip';

export interface MediaScheduleXlsxInput {
  view: 'client' | 'agency';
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
  strategySummary?: string | null;
  isIndicativeDraft?: boolean;
}

type CellSpec =
  | { type: 'str'; value: string; style?: number }
  | { type: 'num'; value: number; style?: number }
  | { type: 'formula'; formula: string; cached: number; style?: number };

// Style indices matching buildStylesXml():
const S_DEFAULT = 0;
const S_BANNER = 1; // Navy fill, white bold 13pt
const S_SUBBANNER = 2; // Navy fill, light text
const S_LABEL = 3; // Bold label
const S_TH = 4; // Table header (navy fill, white bold, wrapped)
const S_TEXT = 5; // Regular bordered text
const S_NUM = 6; // Currency #,##0 bordered
const S_PCT = 7; // Percentage 0.0% bordered
const S_TOTAL_LABEL = 8; // Bold total label, surface fill
const S_TOTAL_NUM = 9; // Bold total currency #,##0, surface fill
const S_GRAND_LABEL = 10; // Navy fill, white bold total
const S_GRAND_NUM = 11; // Navy fill, white bold currency
const S_WEEK_ON = 12; // Brand red (#E4002B) shaded flighting cell
const S_WEEK_OFF = 13; // Empty bordered flighting cell
const S_WARN = 14; // Amber deadline/alert bar
const S_INTERNAL_TH = 15; // Agency-internal amber header, wrapped
const S_SUCCESS_BAR = 16; // Emerald approved/confirmed bar

function colLetter(index1Based: number): string {
  let n = index1Based;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function inclusiveEndDate(exclusiveEnd: string | null): string {
  if (!exclusiveEnd || !/^\d{4}-\d{2}-\d{2}$/.test(exclusiveEnd)) return exclusiveEnd ?? '';
  const ms = Date.parse(`${exclusiveEnd}T00:00:00Z`);
  if (!Number.isFinite(ms)) return exclusiveEnd;
  return new Date(ms - 86_400_000).toISOString().slice(0, 10);
}

/** Market-local timezone formatting (#1073): NG/BJ/CM -> WAT (UTC+1), GH/CI -> GMT (UTC+0). */
export function formatMarketTimestamp(iso: string | null, countryCode?: string | null): string {
  if (!iso) return 'Not set';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const cc = (countryCode ?? 'NG').trim().toUpperCase();
  const isWat = cc === 'NG' || cc === 'BJ' || cc === 'CM';
  const offsetHours = isWat ? 1 : 0;
  const tzLabel = isWat ? 'WAT' : 'GMT';
  const shifted = new Date(ms + offsetHours * 3_600_000);
  return `${shifted.toISOString().slice(0, 16).replace('T', ' ')} ${tzLabel}`;
}

function humanFormatLabel(format: string): string {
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

interface FlightSlot {
  label: string;
  startMs: number;
  endMs: number;
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Compute flighting grid columns (#1072):
 * - Flights <= 26 weeks use weekly columns (W1..Wn).
 * - Longer flights (e.g. full-year Jan–Dec campaigns) switch automatically to
 *   calendar-month columns (Jan..Dec) so every active period is shaded with zero cutoff!
 */
function computeFlightSlots(
  startDate: string | null,
  endDate: string | null,
  lines: readonly { startDate: string | null; endDate: string | null }[],
): { cadence: 'weekly' | 'monthly'; slots: FlightSlot[] } {
  const starts: number[] = [];
  const ends: number[] = [];
  if (startDate) {
    const ms = Date.parse(`${startDate}T00:00:00Z`);
    if (Number.isFinite(ms)) starts.push(ms);
  }
  if (endDate) {
    const ms = Date.parse(`${endDate}T00:00:00Z`);
    if (Number.isFinite(ms)) ends.push(ms);
  }
  for (const l of lines) {
    if (l.startDate) {
      const ms = Date.parse(`${l.startDate}T00:00:00Z`);
      if (Number.isFinite(ms)) starts.push(ms);
    }
    if (l.endDate) {
      const ms = Date.parse(`${l.endDate}T00:00:00Z`);
      if (Number.isFinite(ms)) ends.push(ms);
    }
  }

  const baseStart = starts.length ? Math.min(...starts) : Date.UTC(2027, 0, 1);
  const baseEnd = ends.length ? Math.max(...ends) : baseStart + 28 * 86_400_000;
  const totalDays = Math.max(1, Math.round((baseEnd - baseStart) / 86_400_000));
  const weekCount = Math.max(1, Math.ceil(totalDays / 7));

  if (weekCount <= 26) {
    const slots: FlightSlot[] = [];
    for (let w = 0; w < weekCount; w++) {
      slots.push({
        label: `W${w + 1}`,
        startMs: baseStart + w * 7 * 86_400_000,
        endMs: baseStart + (w + 1) * 7 * 86_400_000,
      });
    }
    return { cadence: 'weekly', slots };
  }

  // Monthly flighting grid covering full span from first month to last inclusive month
  const startDt = new Date(baseStart);
  const lastInclusiveDt = new Date(Math.max(baseStart, baseEnd - 86_400_000));
  const slots: FlightSlot[] = [];
  let y = startDt.getUTCFullYear();
  let m = startDt.getUTCMonth();
  const endY = lastInclusiveDt.getUTCFullYear();
  const endM = lastInclusiveDt.getUTCMonth();
  const multiYear = endY > y;

  while ((y < endY || (y === endY && m <= endM)) && slots.length < 36) {
    const slotStart = Date.UTC(y, m, 1);
    const slotEnd = Date.UTC(y, m + 1, 1);
    slots.push({
      label: multiYear ? `${MONTH_SHORT[m]} ${String(y).slice(-2)}` : MONTH_SHORT[m],
      startMs: slotStart,
      endMs: slotEnd,
    });
    m += 1;
    if (m >= 12) {
      m = 0;
      y += 1;
    }
  }
  return { cadence: 'monthly', slots };
}

function lineOverlapsSlot(
  lineStart: string | null,
  lineEnd: string | null,
  slotStartMs: number,
  slotEndMs: number,
): boolean {
  const s = lineStart ? Date.parse(`${lineStart}T00:00:00Z`) : NaN;
  const e = lineEnd ? Date.parse(`${lineEnd}T00:00:00Z`) : NaN;
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return true;
  return s < slotEndMs && e > slotStartMs;
}

function renderRowXml(rowNum: number, cells: readonly CellSpec[], height?: number): string {
  const htAttr = height ? ` ht="${height}" customHeight="1"` : '';
  const body = cells
    .map((cell, idx) => {
      const ref = `${colLetter(idx + 1)}${rowNum}`;
      const sAttr = cell.style ? ` s="${cell.style}"` : '';
      if (cell.type === 'str') {
        const clean = xmlEscape(safeExcelText(cell.value));
        return `<c r="${ref}" t="inlineStr"${sAttr}><is><t>${clean}</t></is></c>`;
      }
      if (cell.type === 'num') {
        const val = Number.isFinite(cell.value) ? cell.value : 0;
        return `<c r="${ref}"${sAttr}><v>${val}</v></c>`;
      }
      const cached = Number.isFinite(cell.cached) ? cell.cached : 0;
      return `<c r="${ref}"${sAttr}><f>${xmlEscape(cell.formula)}</f><v>${cached}</v></c>`;
    })
    .join('');
  return `<row r="${rowNum}"${htAttr}>${body}</row>`;
}

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="2">
    <numFmt numFmtId="164" formatCode="#,##0"/>
    <numFmt numFmtId="165" formatCode="0.0%"/>
  </numFmts>
  <fonts count="7">
    <font><sz val="10"/><color rgb="FF0A0A0A"/><name val="Calibri"/></font>
    <font><b/><sz val="13"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><sz val="10"/><color rgb="FFE5E7EB"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF0A0A0A"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF92400E"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FF065F46"/><name val="Calibri"/></font>
  </fonts>
  <fills count="8">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0A0E27"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFF3F4F6"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE4002B"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFEF3C7"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF78350F"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFD1FAE5"/></patternFill></fill>
  </fills>
  <borders count="3">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD1D5DB"/></left>
      <right style="thin"><color rgb="FFD1D5DB"/></right>
      <top style="thin"><color rgb="FFD1D5DB"/></top>
      <bottom style="thin"><color rgb="FFD1D5DB"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="FFD1D5DB"/></left>
      <right style="thin"><color rgb="FFD1D5DB"/></right>
      <top style="medium"><color rgb="FF0A0E27"/></top>
      <bottom style="double"><color rgb="FF0A0E27"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="17">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="2" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>
    <xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="4" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
    <xf numFmtId="164" fontId="4" fillId="2" borderId="2" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyBorder="1"/>
    <xf numFmtId="0" fontId="4" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
    <xf numFmtId="0" fontId="5" fillId="5" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
    <xf numFmtId="0" fontId="4" fillId="6" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment wrapText="1" vertical="center"/></xf>
    <xf numFmtId="0" fontId="6" fillId="7" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>
  </cellXfs>
</styleSheet>`;
}

/**
 * Build a genuine OOXML .xlsx Media Schedule workbook (Sheet 1: Media Schedule,
 * Sheet 2: Summary & Audience) with live Excel formulas, print-ready landscape
 * 1-page-wide layout, merged full-width banners, market-local timezones, adaptive
 * weekly/monthly flighting grid, and exact naira parity (#1030, #1040, #1072, #1073).
 *
 * STRICT CONFIDENTIALITY INVARIANT (#1037, #1048):
 * When input.view === 'client', commercial data is derived EXCLUSIVELY from
 * projectClientCommercialSummary() — private agency buying rates, discounts,
 * principal margin, internalNote, and internal commercial model labels are
 * physically absent from every sheet, column, cell, formula, and string.
 */
export function buildMediaScheduleXlsx(input: MediaScheduleXlsxInput): Buffer {
  const isAgency = input.view === 'agency';
  const clientSummary: ClientPlanCommercialSummary = projectClientCommercialSummary(
    input.agencyCommercial,
  );
  const summary = isAgency ? input.agencyCommercial : clientSummary;

  const flightGrid = computeFlightSlots(
    input.flightStart ?? summary.lines[0]?.startDate ?? null,
    input.flightEnd ?? summary.lines[0]?.endDate ?? null,
    summary.lines,
  );
  const deadlineIso = input.earliestHoldExpiresAt ?? summary.holds.earliestHoldExpiresAt;
  const formattedDeadline = formatMarketTimestamp(deadlineIso, summary.countryCode);

  const statusLower = input.versionStatus.toLowerCase();
  const isIndicativeDraft = Boolean(input.isIndicativeDraft || statusLower === 'indicative_draft');
  const isApprovedOrConfirmed = statusLower === 'approved' || statusLower === 'confirmed';
  const unpricedCount = summary.unpricedLineCount ?? summary.lines.filter((l) => l.rateOnRequest).length;
  const unavailableCount = summary.lines.filter((l) => l.effectiveHoldStatus === 'unavailable').length;
  const availableCount = summary.lines.length - unavailableCount;
  const draftAvailNote =
    unavailableCount > 0
      ? `${availableCount}/${summary.lines.length} Available · ${unavailableCount} unavailable`
      : `${availableCount}/${summary.lines.length} Available for these dates (no holds placed yet)`;
  const unpricedNote =
    unpricedCount > 0
      ? ` · ${unpricedCount} ${unpricedCount === 1 ? 'board' : 'boards'} rate on request (excluded from totals)`
      : '';
  const deadlineCopy = isIndicativeDraft
    ? `INDICATIVE BUYING INTENTION · ${draftAvailNote}${unpricedNote}`
    : statusLower === 'confirmed'
      ? `Bookings confirmed for Plan v${input.versionNumber} · Inventory locked${unpricedNote}`
      : statusLower === 'approved'
        ? `Approved${input.approvedAtIso ? ` on ${formatMarketTimestamp(input.approvedAtIso, summary.countryCode)}` : ''} · Confirm exact v${input.versionNumber} bookings by ${formattedDeadline} or partner holds lapse${unpricedNote}`
        : deadlineIso
          ? `Approve by ${formattedDeadline} or partner holds lapse${unpricedNote}`
          : `Partner holds pending — confirm option window before client sign-off${unpricedNote}`;

  // #1119 & #1121: Under principal_margin, omit vendor Rate Card column on client copies
  // (client sees only their agreed Client Media Rate — never a fabricated vendor reference rate).
  const showRateCardCol = isAgency || summary.commercialModel !== 'principal_margin';
  const baseClientCols = showRateCardCol ? 20 : 19;
  const abontenModelCols = 4; // AS Tier, ADTM Demand, Viewability Fit, ACS Pick
  const totalCols = baseClientCols + abontenModelCols + (isAgency ? 4 : 0) + flightGrid.slots.length;
  const lastColLetter = colLetter(totalCols);
  const faceScores = input.audience?.abontenModels?.faceScores ?? null;
  const hasModelsData = Boolean(input.audience?.abontenModels);

  const paddedBannerRow = (text: string, style: number): CellSpec[] => [
    { type: 'str', value: text, style },
    ...Array.from({ length: totalCols - 1 }, (): CellSpec => ({ type: 'str', value: '', style })),
  ];

  // --- SHEET 1: MEDIA SCHEDULE ---
  const sheet1Rows: string[] = [];
  let r = 1;

  sheet1Rows.push(
    renderRowXml(
      r++,
      paddedBannerRow(
        isIndicativeDraft
          ? `ABONTEN BUYING INTENTION & MEDIA SCHEDULE — ${input.campaignName} (INDICATIVE DRAFT${isAgency ? ' · AGENCY INTERNAL' : ' · CLIENT COPY'})`
          : `ABONTEN OOH MEDIA SCHEDULE — ${input.campaignName} (v${input.versionNumber}${isAgency ? ' · AGENCY INTERNAL' : ' · CLIENT COPY'})`,
        S_BANNER,
      ),
      26,
    ),
  );
  sheet1Rows.push(
    renderRowXml(
      r++,
      paddedBannerRow(
        isIndicativeDraft
          ? `Client: ${input.clientName} | Agency: ${input.agencyName} | Status: INDICATIVE DRAFT (NO HOLDS) | Generated: ${formatMarketTimestamp(input.lockedAtIso, summary.countryCode)}${input.strategySummary ? ` | Strategy: ${input.strategySummary.slice(0, 140)}` : ''}`
          : `Client: ${input.clientName} | Agency: ${input.agencyName} | Status: ${input.versionStatus.toUpperCase()} | Locked: ${formatMarketTimestamp(input.lockedAtIso, summary.countryCode)}`,
        S_SUBBANNER,
      ),
      20,
    ),
  );
  sheet1Rows.push(
    renderRowXml(
      r++,
      paddedBannerRow(deadlineCopy, isApprovedOrConfirmed ? S_SUCCESS_BAR : S_WARN),
      20,
    ),
  );

  // Header metadata block (rows 4..5) merged across full table width so zero labels clip or overlap (#1073, #1127)
  const flightDisplay =
    input.flightStart && input.flightEnd
      ? `${input.flightStart} to ${inclusiveEndDate(input.flightEnd)} (inclusive)`
      : 'See line flight dates';
  const commercialModelDisplay = isAgency
    ? commercialModelLabel(summary.commercialModel)
    : summary.commercialModel === 'principal_margin'
      ? 'Client Rate Schedule'
      : 'Net Media + Agency Fee';

  sheet1Rows.push(
    renderRowXml(
      r++,
      paddedBannerRow(
        `Flight Window: ${flightDisplay}   ·   Currency: ${summary.currency} (${summary.fxRef ?? 'Native'})   ·   Commercial Basis: ${commercialModelDisplay}`,
        S_LABEL,
      ),
      20,
    ),
  );
  sheet1Rows.push(
    renderRowXml(
      r++,
      paddedBannerRow(
        `Target Audience: ${input.audience?.targetDescription || 'All modeled adults'}   ·   Budget Basis: ${budgetBasisLabel(summary.budgetBasis)}   ·   Campaign Budget: ${summary.budgetAmount != null ? `${summary.currency} ${Math.round(summary.budgetAmount).toLocaleString('en-US')}` : 'Unset'}`,
        S_LABEL,
      ),
      20,
    ),
  );
  r++; // blank spacer row 6

  // Line-item table header (row 7 — repeated on print via Print_Titles)
  const headerCells: CellSpec[] = [
    { type: 'str', value: '#', style: S_TH },
    { type: 'str', value: 'Site & Face', style: S_TH },
    { type: 'str', value: 'Media Partner', style: S_TH },
    { type: 'str', value: 'Market', style: S_TH },
    { type: 'str', value: 'Format', style: S_TH },
    { type: 'str', value: 'Size', style: S_TH },
    { type: 'str', value: 'Lit / Unlit', style: S_TH },
    { type: 'str', value: 'Facing', style: S_TH },
    { type: 'str', value: 'Start Date', style: S_TH },
    { type: 'str', value: 'End Date (Incl.)', style: S_TH },
    { type: 'str', value: 'Duration', style: S_TH },
    ...(showRateCardCol ? [{ type: 'str' as const, value: `Rate Card (${summary.currency})`, style: S_TH }] : []),
    { type: 'str', value: `Client Media Rate (${summary.currency})`, style: S_TH },
    { type: 'str', value: `Production & Install (${summary.currency})`, style: S_TH },
    { type: 'str', value: `${summary.permitLabel} Policy`, style: S_TH },
    { type: 'str', value: `${summary.permitLabel} Fee (${summary.currency})`, style: S_TH },
    { type: 'str', value: `Line Subtotal (${summary.currency})`, style: S_TH },
    { type: 'str', value: 'Hold Status & Expiry', style: S_TH },
    { type: 'str', value: 'GPS / Photo Ref', style: S_TH },
    { type: 'str', value: 'Client Note', style: S_TH },
    { type: 'str', value: 'AS Tier', style: S_TH },
    { type: 'str', value: 'ADTM Demand', style: S_TH },
    { type: 'str', value: 'Viewability Fit', style: S_TH },
    { type: 'str', value: 'ACS Pick', style: S_TH },
  ];

  const COL_RATE_CARD = showRateCardCol ? colLetter(12) : ''; // L when shown
  const COL_CLIENT_MEDIA = colLetter(showRateCardCol ? 13 : 12); // M or L
  const COL_PROD = colLetter(showRateCardCol ? 14 : 13); // N or M
  const COL_PERMIT_COST = colLetter(showRateCardCol ? 16 : 15); // P or O
  const COL_LINE_TOTAL = colLetter(showRateCardCol ? 17 : 16); // Q or P

  let colAgencyBuy = '';
  let colAgencyMargin = '';
  if (isAgency) {
    const agencyStartCol = baseClientCols + abontenModelCols + 1;
    colAgencyBuy = colLetter(agencyStartCol);
    colAgencyMargin = colLetter(agencyStartCol + 2);
    headerCells.push(
      { type: 'str', value: `Agency Buy Rate (${summary.currency})`, style: S_INTERNAL_TH },
      { type: 'str', value: 'Agency Discount %', style: S_INTERNAL_TH },
      { type: 'str', value: `Principal Margin (${summary.currency})`, style: S_INTERNAL_TH },
      { type: 'str', value: 'Agency Internal Note', style: S_INTERNAL_TH },
    );
  }

  for (const slot of flightGrid.slots) {
    headerCells.push({ type: 'str', value: slot.label, style: S_TH });
  }

  sheet1Rows.push(renderRowXml(r++, headerCells, 28));

  const firstDataRow = r;
  for (let i = 0; i < summary.lines.length; i++) {
    const line = summary.lines[i] as ClientPlanCommercialLine & Partial<AgencyPlanCommercialLine>;
    const rowIdx = r;
    const durationText = `${line.billingQuantity} ${line.billingUnit}${line.billingQuantity !== 1 ? 's' : ''} (${line.flightDays}d)`;
    const litText = line.illuminated === true ? 'Lit' : line.illuminated === false ? 'Unlit' : 'TBC';
    const holdText = line.availabilityLabel
      ? line.holdExpiresAt
        ? `${line.availabilityLabel} · exp ${formatMarketTimestamp(line.holdExpiresAt, summary.countryCode)}`
        : line.availabilityLabel
      : line.holdExpiresAt
        ? `${line.effectiveHoldStatus.toUpperCase()} · exp ${formatMarketTimestamp(line.holdExpiresAt, summary.countryCode)}`
        : line.effectiveHoldStatus.toUpperCase();
    const gpsText = line.gps
      ? `${line.gps.latitude.toFixed(4)}, ${line.gps.longitude.toFixed(4)}${line.photoUrl ? ` | ${line.photoUrl}` : ''}`
      : (line.photoUrl ?? '');
    const isUnpriced = line.rateOnRequest === true;

    const rowCells: CellSpec[] = [
      { type: 'num', value: i + 1, style: S_TEXT },
      {
        type: 'str',
        value: `${line.siteName} · ${line.faceName}${line.isMustHave ? ' [Must-Have]' : ''}`,
        style: S_TEXT,
      },
      { type: 'str', value: line.vendorName, style: S_TEXT },
      { type: 'str', value: line.market, style: S_TEXT },
      { type: 'str', value: humanFormatLabel(line.format), style: S_TEXT },
      { type: 'str', value: line.dimensions ?? '—', style: S_TEXT },
      { type: 'str', value: litText, style: S_TEXT },
      { type: 'str', value: line.facing ?? '—', style: S_TEXT },
      { type: 'str', value: line.startDate ?? '', style: S_TEXT },
      { type: 'str', value: inclusiveEndDate(line.endDate), style: S_TEXT },
      { type: 'str', value: durationText, style: S_TEXT },
      ...(showRateCardCol
        ? [
            isUnpriced
              ? ({ type: 'str' as const, value: 'Rate on request', style: S_WARN })
              : ({ type: 'num' as const, value: line.rateCardTotal, style: S_NUM }),
          ]
        : []),
      isUnpriced
        ? { type: 'str', value: 'Rate on request', style: S_WARN }
        : { type: 'num', value: line.clientMediaTotal, style: S_NUM },
      isUnpriced
        ? { type: 'str', value: '—', style: S_TEXT }
        : { type: 'num', value: line.productionCost, style: S_NUM },
      {
        type: 'str',
        value: line.permitMode === 'pass_through' ? 'Pass-through' : 'Included in vendor rate',
        style: S_TEXT,
      },
      isUnpriced
        ? { type: 'str', value: '—', style: S_TEXT }
        : { type: 'num', value: line.permitCost, style: S_NUM },
      isUnpriced
        ? { type: 'str', value: 'Rate on request', style: S_WARN }
        : {
            type: 'formula',
            formula: `${COL_CLIENT_MEDIA}${rowIdx}+${COL_PROD}${rowIdx}+${COL_PERMIT_COST}${rowIdx}`,
            cached: line.lineClientSubtotal,
            style: S_NUM,
          },
      {
        type: 'str',
        value: holdText,
        style: line.effectiveHoldStatus === 'unavailable' ? S_WARN : S_TEXT,
      },
      { type: 'str', value: gpsText, style: S_TEXT },
      { type: 'str', value: line.clientNote, style: S_TEXT },
      ...(() => {
        const fs = faceScores?.[line.faceId];
        return [
          { type: 'str' as const, value: formatAsTierLabel(fs?.asTier), style: S_TEXT },
          {
            type: 'str' as const,
            value: fs?.directionalDemand != null ? `${Math.round(fs.directionalDemand)}/100` : '—',
            style: S_TEXT,
          },
          {
            type: 'str' as const,
            value: fs?.viewabilityFit != null ? `${Math.round(fs.viewabilityFit)}/100` : '—',
            style: S_TEXT,
          },
          {
            type: 'str' as const,
            value: fs ? (fs.isAcsPick ? 'Yes' : 'No') : hasModelsData ? 'No' : '—',
            style: S_TEXT,
          },
        ];
      })(),
    ];

    if (isAgency) {
      const agencyLine = line as AgencyPlanCommercialLine;
      rowCells.push(
        isUnpriced
          ? { type: 'str', value: 'Rate on request', style: S_WARN }
          : { type: 'num', value: agencyLine.agencyBuyTotal, style: S_NUM },
        isUnpriced
          ? { type: 'str', value: '—', style: S_TEXT }
          : { type: 'num', value: agencyLine.agencyDiscountPct / 100, style: S_PCT },
        isUnpriced
          ? { type: 'str', value: 'Rate on request', style: S_WARN }
          : {
              type: 'formula',
              formula:
                summary.commercialModel === 'principal_margin'
                  ? `${COL_CLIENT_MEDIA}${rowIdx}-${colAgencyBuy}${rowIdx}`
                  : '0',
              cached: agencyLine.agencyMargin,
              style: S_NUM,
            },
        { type: 'str', value: agencyLine.internalNote, style: S_TEXT },
      );
    }

    for (const slot of flightGrid.slots) {
      const active = lineOverlapsSlot(line.startDate, line.endDate, slot.startMs, slot.endMs);
      rowCells.push({
        type: 'str',
        value: active ? '■' : '',
        style: active ? S_WEEK_ON : S_WEEK_OFF,
      });
    }

    sheet1Rows.push(renderRowXml(r++, rowCells, 20));
  }
  const lastDataRow = Math.max(firstDataRow, r - 1);

  // Line Totals row with live Excel =SUM(...) formulas
  const totalRowNum = r;
  const totalRowCells: CellSpec[] = [
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    { type: 'str', value: `SUBTOTAL (${summary.lines.length} lines)`, style: S_TOTAL_LABEL },
    ...Array.from({ length: 9 }, (): CellSpec => ({ type: 'str', value: '', style: S_TOTAL_LABEL })),
    ...(showRateCardCol
      ? [
          {
            type: 'formula' as const,
            formula:
              summary.lines.length > 0
                ? `SUM(${COL_RATE_CARD}${firstDataRow}:${COL_RATE_CARD}${lastDataRow})`
                : '0',
            cached: summary.rateCardSubtotal,
            style: S_TOTAL_NUM,
          },
        ]
      : []),
    {
      type: 'formula',
      formula: summary.lines.length > 0 ? `SUM(${COL_CLIENT_MEDIA}${firstDataRow}:${COL_CLIENT_MEDIA}${lastDataRow})` : '0',
      cached: summary.mediaSubtotal,
      style: S_TOTAL_NUM,
    },
    {
      type: 'formula',
      formula: summary.lines.length > 0 ? `SUM(${COL_PROD}${firstDataRow}:${COL_PROD}${lastDataRow})` : '0',
      cached: summary.productionSubtotal,
      style: S_TOTAL_NUM,
    },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    {
      type: 'formula',
      formula: summary.lines.length > 0 ? `SUM(${COL_PERMIT_COST}${firstDataRow}:${COL_PERMIT_COST}${lastDataRow})` : '0',
      cached: summary.permitPassThroughSubtotal,
      style: S_TOTAL_NUM,
    },
    {
      type: 'formula',
      formula: summary.lines.length > 0 ? `SUM(${COL_LINE_TOTAL}${firstDataRow}:${COL_LINE_TOTAL}${lastDataRow})` : '0',
      cached:
        summary.mediaSubtotal + summary.productionSubtotal + summary.permitPassThroughSubtotal,
      style: S_TOTAL_NUM,
    },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
    { type: 'str', value: '', style: S_TOTAL_LABEL },
  ];

  if (isAgency) {
    const ag = input.agencyCommercial;
    totalRowCells.push(
      {
        type: 'formula',
        formula: summary.lines.length > 0 ? `SUM(${colAgencyBuy}${firstDataRow}:${colAgencyBuy}${lastDataRow})` : '0',
        cached: ag.agencyBuySubtotal,
        style: S_TOTAL_NUM,
      },
      { type: 'str', value: '', style: S_TOTAL_LABEL },
      {
        type: 'formula',
        formula: summary.lines.length > 0 ? `SUM(${colAgencyMargin}${firstDataRow}:${colAgencyMargin}${lastDataRow})` : '0',
        cached: ag.agencyMarginSubtotal,
        style: S_TOTAL_NUM,
      },
      { type: 'str', value: '', style: S_TOTAL_LABEL },
    );
  }
  sheet1Rows.push(renderRowXml(r++, totalRowCells, 22));
  r++; // blank row

  // Commercial Cost Build-up block (Column B = wide 42ch Label, Column C = Formula/Value)
  sheet1Rows.push(
    renderRowXml(
      r++,
      [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: 'COMMERCIAL COST BUILD-UP', style: S_TH },
        { type: 'str', value: `Amount (${summary.currency})`, style: S_TH },
      ],
      22,
    ),
  );

  const rowMedia = r;
  sheet1Rows.push(
    renderRowXml(r++, [
      { type: 'str', value: '', style: S_DEFAULT },
      { type: 'str', value: 'Media Subtotal', style: S_TEXT },
      { type: 'formula', formula: `${COL_CLIENT_MEDIA}${totalRowNum}`, cached: summary.mediaSubtotal, style: S_NUM },
    ]),
  );

  const rowProd = r;
  sheet1Rows.push(
    renderRowXml(r++, [
      { type: 'str', value: '', style: S_DEFAULT },
      { type: 'str', value: 'Production & Installation', style: S_TEXT },
      { type: 'formula', formula: `${COL_PROD}${totalRowNum}`, cached: summary.productionSubtotal, style: S_NUM },
    ]),
  );

  const rowVetting = r;
  if (summary.countryCode === 'NG' || summary.arconVettingFee > 0) {
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: `${summary.vettingLabel} (campaign-level)`, style: S_TEXT },
        { type: 'num', value: summary.arconVettingFee, style: S_NUM },
      ]),
    );
  }
  const hasVettingRow = r > rowVetting;

  const rowPermit = r;
  if (summary.permitPassThroughSubtotal > 0) {
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: `${summary.permitLabel} (pass-through)`, style: S_TEXT },
        { type: 'formula', formula: `${COL_PERMIT_COST}${totalRowNum}`, cached: summary.permitPassThroughSubtotal, style: S_NUM },
      ]),
    );
  }
  const hasPermitRow = r > rowPermit;

  const rowAgencyFee = r;
  if (summary.commercialModel === 'transparent_fee') {
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: `Agency Fee (${summary.effectiveAgencyFeePct}%)`, style: S_TEXT },
        {
          type: 'formula',
          formula: `ROUND(C${rowMedia}*${summary.effectiveAgencyFeePct / 100},2)`,
          cached: summary.agencyFee,
          style: S_NUM,
        },
      ]),
    );
  }
  const hasAgencyFeeRow = r > rowAgencyFee;

  const taxableParts = [`C${rowMedia}`, `C${rowProd}`];
  if (hasVettingRow) taxableParts.push(`C${rowVetting}`);
  if (hasPermitRow) taxableParts.push(`C${rowPermit}`);
  if (hasAgencyFeeRow) taxableParts.push(`C${rowAgencyFee}`);

  const rowTaxable = r;
  sheet1Rows.push(
    renderRowXml(r++, [
      { type: 'str', value: '', style: S_DEFAULT },
      { type: 'str', value: 'Subtotal before Tax', style: S_TOTAL_LABEL },
      { type: 'formula', formula: taxableParts.join('+'), cached: summary.taxableSubtotal, style: S_TOTAL_NUM },
    ]),
  );

  const rowVat = r;
  sheet1Rows.push(
    renderRowXml(r++, [
      { type: 'str', value: '', style: S_DEFAULT },
      { type: 'str', value: `${summary.taxLabel} (${summary.vatPct}%)`, style: S_TEXT },
      {
        type: 'formula',
        formula: `ROUND(C${rowTaxable}*${summary.vatPct / 100},2)`,
        cached: summary.vatAmount,
        style: S_NUM,
      },
    ]),
  );

  const rowGrand = r;
  sheet1Rows.push(
    renderRowXml(
      r++,
      [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: 'GRAND TOTAL PAYABLE', style: S_GRAND_LABEL },
        { type: 'formula', formula: `C${rowTaxable}+C${rowVat}`, cached: summary.grandTotalPayable, style: S_GRAND_NUM },
      ],
      22,
    ),
  );

  const againstFormula =
    summary.budgetBasis === 'media_only'
      ? `C${rowMedia}`
      : summary.budgetBasis === 'media_and_production'
        ? [
            `C${rowMedia}`,
            `C${rowProd}`,
            ...(hasVettingRow ? [`C${rowVetting}`] : []),
            ...(hasPermitRow ? [`C${rowPermit}`] : []),
          ].join('+')
        : `C${rowGrand}`;

  const rowAgainst = r;
  sheet1Rows.push(
    renderRowXml(r++, [
      { type: 'str', value: '', style: S_DEFAULT },
      { type: 'str', value: `Against Budget (${budgetBasisLabel(summary.budgetBasis)})`, style: S_TOTAL_LABEL },
      { type: 'formula', formula: againstFormula, cached: summary.againstBudgetAmount, style: S_TOTAL_NUM },
    ]),
  );

  if (summary.budgetAmount != null) {
    const rowBudgetCap = r;
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: 'Campaign Budget Cap', style: S_TEXT },
        { type: 'num', value: summary.budgetAmount, style: S_NUM },
      ]),
    );
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: '% of Budget Used', style: S_TEXT },
        {
          type: 'formula',
          formula: `C${rowAgainst}/C${rowBudgetCap}`,
          cached: (summary.againstBudgetPct ?? 0) / 100,
          style: S_PCT,
        },
      ]),
    );
  }

  sheet1Rows.push(
    renderRowXml(r++, [
      { type: 'str', value: '', style: S_DEFAULT },
      {
        type: 'str',
        value: `Billed on Top${summary.billedOnTopLabels.length ? ` (${summary.billedOnTopLabels.join(' + ')})` : ''}`,
        style: S_TEXT,
      },
      { type: 'formula', formula: `C${rowGrand}-C${rowAgainst}`, cached: summary.billedOnTopAmount, style: S_NUM },
    ]),
  );

  if (isAgency && summary.commercialModel === 'principal_margin') {
    const ag = input.agencyCommercial;
    r++;
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: 'AGENCY INTERNAL MARGIN (NEVER SENT TO CLIENT)', style: S_INTERNAL_TH },
        { type: 'str', value: `Amount (${ag.currency})`, style: S_INTERNAL_TH },
      ]),
    );
    const rowBuyTot = r;
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: 'Agency Buy Subtotal', style: S_TEXT },
        { type: 'formula', formula: `${colAgencyBuy}${totalRowNum}`, cached: ag.agencyBuySubtotal, style: S_NUM },
      ]),
    );
    sheet1Rows.push(
      renderRowXml(r++, [
        { type: 'str', value: '', style: S_DEFAULT },
        { type: 'str', value: 'Principal Margin', style: S_TOTAL_LABEL },
        { type: 'formula', formula: `C${rowMedia}-C${rowBuyTot}`, cached: ag.agencyMarginSubtotal, style: S_TOTAL_NUM },
      ]),
    );
  }

  const colWidths1 = [
    5, 42, 26, 18, 14, 12, 10, 12, 12, 14, 16,
    ...(showRateCardCol ? [16] : []),
    18, 16, 22, 16, 18, 30, 24, 26,
    13, 14, 14, 11,
    ...(isAgency ? [18, 14, 18, 28] : []),
    ...flightGrid.slots.map(() => (flightGrid.cadence === 'monthly' ? 7 : 5)),
  ];
  const colsXml1 = `<cols>${colWidths1
    .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`)
    .join('')}</cols>`;

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="7" topLeftCell="A8" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  ${colsXml1}
  <sheetData>${sheet1Rows.join('')}</sheetData>
  <mergeCells count="5">
    <mergeCell ref="A1:${lastColLetter}1"/>
    <mergeCell ref="A2:${lastColLetter}2"/>
    <mergeCell ref="A3:${lastColLetter}3"/>
    <mergeCell ref="A4:${lastColLetter}4"/>
    <mergeCell ref="A5:${lastColLetter}5"/>
  </mergeCells>
  <pageMargins left="0.3" right="0.3" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>
  <pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;

  // --- SHEET 2: SUMMARY & AUDIENCE ---
  const sheet2Rows: string[] = [];
  let r2 = 1;

  sheet2Rows.push(
    renderRowXml(
      r2++,
      [
        { type: 'str', value: `SUMMARY & MODELED AUDIENCE DELIVERABLES — ${input.campaignName} (v${input.versionNumber})`, style: S_BANNER },
        { type: 'str', value: '', style: S_BANNER },
        { type: 'str', value: '', style: S_BANNER },
        { type: 'str', value: '', style: S_BANNER },
        { type: 'str', value: '', style: S_BANNER },
      ],
      26,
    ),
  );
  r2++;

  function appendGroupTable(title: string, keyFn: (l: ClientPlanCommercialLine) => string) {
    const groups = new Map<string, { count: number; media: number; total: number }>();
    for (const l of summary.lines) {
      const k = keyFn(l) || 'Unspecified';
      const cur = groups.get(k) ?? { count: 0, media: 0, total: 0 };
      cur.count += 1;
      cur.media += l.clientMediaTotal;
      cur.total += l.lineClientSubtotal;
      groups.set(k, cur);
    }

    sheet2Rows.push(
      renderRowXml(
        r2++,
        [
          { type: 'str', value: title, style: S_TH },
          { type: 'str', value: 'Lines', style: S_TH },
          { type: 'str', value: `Media Spend (${summary.currency})`, style: S_TH },
          { type: 'str', value: 'Share of Media', style: S_TH },
          { type: 'str', value: `Line Subtotal (${summary.currency})`, style: S_TH },
        ],
        22,
      ),
    );
    const startR = r2;
    const entries = [...groups.entries()].sort((a, b) => b[1].media - a[1].media);
    const endR = startR + Math.max(0, entries.length - 1);
    const totR = endR + 1;

    for (const [label, stats] of entries) {
      const curR = r2;
      sheet2Rows.push(
        renderRowXml(r2++, [
          { type: 'str', value: label, style: S_TEXT },
          { type: 'num', value: stats.count, style: S_NUM },
          { type: 'num', value: stats.media, style: S_NUM },
          {
            type: 'formula',
            formula: summary.mediaSubtotal > 0 ? `C${curR}/C${totR}` : '0',
            cached: summary.mediaSubtotal > 0 ? stats.media / summary.mediaSubtotal : 0,
            style: S_PCT,
          },
          { type: 'num', value: stats.total, style: S_NUM },
        ]),
      );
    }

    sheet2Rows.push(
      renderRowXml(r2++, [
        { type: 'str', value: 'Total', style: S_TOTAL_LABEL },
        {
          type: 'formula',
          formula: entries.length ? `SUM(B${startR}:B${endR})` : '0',
          cached: summary.lines.length,
          style: S_TOTAL_NUM,
        },
        {
          type: 'formula',
          formula: entries.length ? `SUM(C${startR}:C${endR})` : '0',
          cached: summary.mediaSubtotal,
          style: S_TOTAL_NUM,
        },
        { type: 'num', value: summary.mediaSubtotal > 0 ? 1 : 0, style: S_PCT },
        {
          type: 'formula',
          formula: entries.length ? `SUM(E${startR}:E${endR})` : '0',
          cached: summary.mediaSubtotal + summary.productionSubtotal + summary.permitPassThroughSubtotal,
          style: S_TOTAL_NUM,
        },
      ]),
    );
    r2++;
  }

  appendGroupTable('TOTALS BY MARKET', (l) => l.market);
  appendGroupTable('TOTALS BY FORMAT', (l) => humanFormatLabel(l.format));
  appendGroupTable('TOTALS BY MEDIA PARTNER', (l) => l.vendorName);

  // Modeled Audience Deliverables section
  sheet2Rows.push(
    renderRowXml(
      r2++,
      [
        { type: 'str', value: 'MODELED AUDIENCE DELIVERABLES (UNCALIBRATED PLANNING FORECAST)', style: S_TH },
        { type: 'str', value: 'Value', style: S_TH },
        { type: 'str', value: 'Notes / Provenance', style: S_TH },
      ],
      22,
    ),
  );

  const aud = isAgency
    ? input.audience
    : projectClientAudienceSnapshot(input.agencyCommercial, input.audience);
  const audRows: [string, CellSpec, string][] = [
    ['Target Audience', { type: 'str', value: aud?.targetDescription || 'All modeled adults', style: S_TEXT }, 'Primary optimization target'],
    ['1+ Modeled Reach', aud?.reach1Plus != null ? { type: 'num', value: Math.round(aud.reach1Plus), style: S_NUM } : { type: 'str', value: 'Not modeled', style: S_TEXT }, 'Distinct modeled people with >= 1 OTS'],
    [`${aud?.targetThreshold ?? 4}+ Modeled Reach`, aud?.reachNPlus != null ? { type: 'num', value: Math.round(aud.reachNPlus), style: S_NUM } : { type: 'str', value: 'Not modeled', style: S_TEXT }, 'Distinct modeled people reaching frequency goal'],
    ['Local Corridor Coverage (1+)', aud?.localCoverage1PlusPct != null ? { type: 'num', value: aud.localCoverage1PlusPct / 100, style: S_PCT } : { type: 'str', value: '—', style: S_TEXT }, aud?.corridorCeiling1PlusPct != null ? `Corridor 100% inventory ceiling: ${aud.corridorCeiling1PlusPct.toFixed(1)}%` : 'Within local study radius'],
    ['Feeder Commuters (+1+)', aud?.feederReach1Plus != null ? { type: 'num', value: Math.round(aud.feederReach1Plus), style: S_NUM } : { type: 'str', value: '—', style: S_TEXT }, 'Outer catchment travelers passing corridor'],
    ['Average OTS Frequency', aud?.avgFrequency != null ? { type: 'num', value: Math.round(aud.avgFrequency * 100) / 100, style: S_TEXT } : { type: 'str', value: '—', style: S_TEXT }, 'Modeled OTS per reached person'],
    [
      'Modeled OTS Impressions',
      aud?.modeledOts != null
        ? { type: 'num', value: Math.round(aud.modeledOts), style: S_NUM }
        : { type: 'str', value: 'Not modeled', style: S_TEXT },
      isAgency ? 'Uncalibrated AAM planning estimate' : 'Modelled estimate (Abonten AAM)',
    ],
    [
      `CPM (per 1,000 impressions, ${summary.currency})`,
      summary.mediaCpm != null && aud?.modeledOts
        ? {
            type: 'formula',
            formula: `ROUND('Media Schedule'!C${rowMedia}/(${Math.round(aud.modeledOts)}/1000),0)`,
            cached: summary.mediaCpm,
            style: S_NUM,
          }
        : { type: 'str', value: '—', style: S_TEXT },
      'Canonical Media Spend / (Modeled OTS / 1,000)',
    ],
    [
      `Cost per 1,000 people reached (${summary.currency})`,
      summary.costPerThousandTarget1Plus != null
        ? { type: 'num', value: summary.costPerThousandTarget1Plus, style: S_NUM }
        : { type: 'str', value: '—', style: S_TEXT },
      'Media Spend / (1+ Reach / 1,000)',
    ],
  ];

  for (const [label, valCell, note] of audRows) {
    sheet2Rows.push(
      renderRowXml(r2++, [
        { type: 'str', value: label, style: S_TEXT },
        valCell,
        { type: 'str', value: note, style: S_TEXT },
      ]),
    );
  }

  // Abonten Models Summary (ADTM · AS · AAM · ACS) section — distinct model diagnostics not already in the table above
  r2++;
  sheet2Rows.push(
    renderRowXml(
      r2++,
      [
        { type: 'str', value: 'ABONTEN MODELS SUMMARY (ADTM · AS · AAM · ACS)', style: S_TH },
        { type: 'str', value: 'Metric / Mix', style: S_TH },
        { type: 'str', value: 'Model Diagnostics', style: S_TH },
      ],
      22,
    ),
  );

  const am = aud?.abontenModels ?? null;
  const adtm = am?.adtm;
  const asMod = am?.as;
  const aam = am?.aam;
  const acs = am?.acs;
  const aamThresh = aam?.targetThreshold ?? aud?.targetThreshold ?? 4;

  const fmtInt = (n: number | null | undefined) =>
    typeof n === 'number' && Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
  const fmtPct = (n: number | null | undefined) =>
    typeof n === 'number' && Number.isFinite(n) ? `${n.toFixed(1)}%` : '—';

  const asTierParts = asMod
    ? [
        asMod.primeCount > 0 ? `${asMod.primeCount} Prime` : null,
        asMod.strongCount > 0 ? `${asMod.strongCount} Strong` : null,
        asMod.selectiveCount > 0 ? `${asMod.selectiveCount} Selective` : null,
        asMod.watchCount > 0 ? `${asMod.watchCount} Watch` : null,
        asMod.unscoredCount > 0 ? `${asMod.unscoredCount} Unscored` : null,
      ].filter(Boolean)
    : [];
  const asMixText =
    asTierParts.length > 0 ? asTierParts.join(' · ') : 'Run corridor forecast to score boards';
  const asAvgText =
    asMod && (asMod.avgDirectionalDemand != null || asMod.avgViewabilityFit != null)
      ? `Avg Demand ${asMod.avgDirectionalDemand != null ? `${Math.round(asMod.avgDirectionalDemand)}/100` : '—'} · Avg Fit ${asMod.avgViewabilityFit != null ? `${Math.round(asMod.avgViewabilityFit)}/100` : '—'}`
      : 'Two-axis board quality (directional traffic × sightline viewability)';

  const adtmValText = adtm?.corridorRadiusKm != null
    ? `${adtm.corridorRadiusKm} km corridor · ${fmtInt(adtm.targetPopulation)} target universe`
    : 'Not modeled';
  const adtmDiagText = adtm
    ? [
        adtm.localPopulation != null ? `Local Residents: ${fmtInt(adtm.localPopulation)}` : null,
        adtm.feederReachNPlus != null ? `Feeder ${aamThresh}+: +${fmtInt(adtm.feederReachNPlus)}` : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'Directional road-network traffic flow model'
    : 'Directional road-network traffic flow model';

  const acsValText = acs
    ? `${formatPlanningObjectiveLabel(acs.objective)} · ${acs.acsPickCount} ACS ${acs.acsPickCount === 1 ? 'Pick' : 'Picks'}`
    : 'Not modeled';
  const acsDiagText = acs || aam?.lowerReach1Plus != null
    ? [
        acs?.localCoverageNPlusPct != null ? `Local ${aamThresh}+: ${fmtPct(acs.localCoverageNPlusPct)}` : null,
        aam?.lowerReach1Plus != null && aam?.higherReach1Plus != null
          ? `AAM 1+ Sensitivity: ${fmtInt(aam.lowerReach1Plus)} – ${fmtInt(aam.higherReach1Plus)}${aam.lowerReachNPlus != null && aam.higherReachNPlus != null ? ` (${aamThresh}+: ${fmtInt(aam.lowerReachNPlus)} – ${fmtInt(aam.higherReachNPlus)})` : ''}`
          : null,
        acs?.frontierKnee
          ? `Recommended Mix: Save ${Math.round(acs.frontierKnee.spendSavedPct)}% / ${Math.round(acs.frontierKnee.objectiveCapturePct)}% capture (${acs.frontierKnee.faceCount} ${acs.frontierKnee.faceCount === 1 ? 'face' : 'faces'} · ${summary.currency} ${fmtInt(acs.frontierKnee.cost)})`
          : null,
      ]
        .filter(Boolean)
        .join(' · ') || 'Campaign mix optimization model'
    : 'Campaign mix optimization model';

  const modelSummaryRows: [string, string, string][] = [
    ['ADTM — Directional Traffic Model', adtmValText, adtmDiagText],
    ['AS — Abonten Score (Board Quality)', asMixText, asAvgText],
    ['ACS — Optimization & AAM Sensitivity', acsValText, acsDiagText],
  ];
  for (const [mLabel, mVal, mDiag] of modelSummaryRows) {
    sheet2Rows.push(
      renderRowXml(r2++, [
        { type: 'str', value: mLabel, style: S_TEXT },
        { type: 'str', value: mVal, style: S_TEXT },
        { type: 'str', value: mDiag, style: S_TEXT },
      ]),
    );
  }

  if (aud?.distribution && aud.distribution.length > 0) {
    r2++;
    sheet2Rows.push(
      renderRowXml(r2++, [
        { type: 'str', value: 'Frequency Distribution (Opportunities)', style: S_TH },
        { type: 'str', value: 'Modeled People', style: S_TH },
      ]),
    );
    const sliced = aud.distribution.slice(0, 12);
    sliced.forEach((bin, idx) => {
      const isTail = idx === sliced.length - 1 && (aud.targetThreshold ? bin.opportunities >= aud.targetThreshold : bin.opportunities >= 10);
      sheet2Rows.push(
        renderRowXml(r2++, [
          { type: 'str', value: isTail ? `${bin.opportunities}+` : `${bin.opportunities}×`, style: S_TEXT },
          { type: 'num', value: Math.round(bin.people), style: S_NUM },
        ]),
      );
    });
  }

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
  <cols>
    <col min="1" max="1" width="44" customWidth="1"/>
    <col min="2" max="2" width="18" customWidth="1"/>
    <col min="3" max="3" width="42" customWidth="1"/>
    <col min="4" max="4" width="16" customWidth="1"/>
    <col min="5" max="5" width="22" customWidth="1"/>
  </cols>
  <sheetData>${sheet2Rows.join('')}</sheetData>
  <mergeCells count="1"><mergeCell ref="A1:E1"/></mergeCells>
  <pageMargins left="0.4" right="0.4" top="0.4" bottom="0.4" header="0.2" footer="0.2"/>
  <pageSetup paperSize="8" orientation="landscape" fitToWidth="1" fitToHeight="0"/>
</worksheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Media Schedule" sheetId="1" r:id="rId1"/>
    <sheet name="Summary &amp; Audience" sheetId="2" r:id="rId2"/>
  </sheets>
  <definedNames>
    <definedName name="_xlnm.Print_Titles" localSheetId="0">&apos;Media Schedule&apos;!$7:$7</definedName>
  </definedNames>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  return buildZipBuffer([
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: buildStylesXml() },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml },
  ]);
}
