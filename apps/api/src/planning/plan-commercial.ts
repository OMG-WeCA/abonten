import type {
  PlanBillingUnit,
  PlanBudgetBasis,
  PlanCommercialConfig,
  PlanCommercialLineOverride,
  PlanCommercialModel,
  PlanExclusions,
  PlanJourneyStage,
  PlanPermitMode,
} from '@abonten/contracts/planning-draft';

/**
 * Canonical deterministic commercial, budget-basis, CPM, hold-deadline, and
 * strict client-projection calculations for Abonten planning.
 *
 * Pure module — zero framework, transport, DB, or secret dependencies.
 * Re-exported by apps/web so My Plans, Stage 2 (Mix), Stage 3 (Hold & Send),
 * immutable snapshots, and .xlsx/.pptx deliverables agree to the exact naira.
 */

export const PLAN_BUDGET_BASES: readonly PlanBudgetBasis[] = [
  'media_only',
  'media_and_production',
  'gross_incl_tax',
];

export const PLAN_COMMERCIAL_MODELS: readonly PlanCommercialModel[] = [
  'transparent_fee',
  'principal_margin',
];

export const PLAN_PERMIT_MODES: readonly PlanPermitMode[] = ['included', 'pass_through'];
export const PLAN_JOURNEY_STAGES: readonly PlanJourneyStage[] = ['brief', 'mix', 'hold_send'];
export const PLAN_HOLD_WINDOWS_HOURS = [48, 72, 120, 168] as const;

export interface MarketCommercialDefaults {
  countryCode: string;
  vatPct: number;
  taxLabel: string;
  permitLabel: string;
  vettingLabel: string;
  showVettingByDefault: boolean;
  defaultCurrency: string;
}

const MARKET_COMMERCIAL_DEFAULTS: Record<string, MarketCommercialDefaults> = {
  NG: {
    countryCode: 'NG',
    vatPct: 7.5,
    taxLabel: 'VAT',
    permitLabel: 'LASAA Signage Permit',
    vettingLabel: 'ARCON Creative Vetting',
    showVettingByDefault: true,
    defaultCurrency: 'NGN',
  },
  GH: {
    countryCode: 'GH',
    vatPct: 21,
    taxLabel: 'VAT + Levies',
    permitLabel: 'Municipal Signage Permit',
    vettingLabel: 'Creative Vetting',
    showVettingByDefault: false,
    defaultCurrency: 'GHS',
  },
  CI: {
    countryCode: 'CI',
    vatPct: 18,
    taxLabel: 'TVA',
    permitLabel: 'Municipal Signage Permit',
    vettingLabel: 'Creative Vetting',
    showVettingByDefault: false,
    defaultCurrency: 'XOF',
  },
  BJ: {
    countryCode: 'BJ',
    vatPct: 18,
    taxLabel: 'TVA',
    permitLabel: 'Municipal Signage Permit',
    vettingLabel: 'Creative Vetting',
    showVettingByDefault: false,
    defaultCurrency: 'XOF',
  },
  CM: {
    countryCode: 'CM',
    vatPct: 19.25,
    taxLabel: 'TVA',
    permitLabel: 'Municipal Signage Permit',
    vettingLabel: 'Creative Vetting',
    showVettingByDefault: false,
    defaultCurrency: 'XAF',
  },
};

export function marketCommercialDefaults(countryCode?: string | null): MarketCommercialDefaults {
  const code = (countryCode ?? '').trim().toUpperCase();
  return (
    MARKET_COMMERCIAL_DEFAULTS[code] ?? {
      countryCode: code || 'WECA',
      vatPct: 0,
      taxLabel: 'VAT / Tax',
      permitLabel: 'Signage Permit',
      vettingLabel: 'Creative Vetting',
      showVettingByDefault: false,
      defaultCurrency: 'USD',
    }
  );
}

export function defaultCommercialConfigForCountry(countryCode?: string | null): PlanCommercialConfig {
  const market = marketCommercialDefaults(countryCode);
  return {
    version: 1,
    budgetBasis: 'media_and_production',
    commercialModel: 'transparent_fee',
    agencyFeePct: 8,
    vatPct: market.vatPct,
    arconVettingFee: 0,
    permitDefaultMode: 'included',
    holdWindowHours: 72,
    poiFocusEnabled: false,
    activeStage: 'brief',
  };
}

export const DEFAULT_COMMERCIAL_CONFIG: PlanCommercialConfig =
  defaultCommercialConfigForCountry('NG');

export type PlanHoldStatus =
  | 'not_held'
  | 'requested'
  | 'held'
  | 'confirmed'
  | 'lapsed'
  | 'declined'
  | 'unavailable';

export interface PlanCommercialLineInput {
  siteId: string;
  faceId: string;
  siteName?: string;
  faceName?: string;
  vendorName?: string;
  market?: string;
  format?: string;
  illuminated?: boolean | null;
  dimensions?: string | null;
  facing?: string | null;
  gps?: { latitude: number; longitude: number } | null;
  photoUrl?: string | null;
  flightDays: number;
  billingUnit: PlanBillingUnit;
  billingQuantity: number;
  /** Published rack total for the flight (or rateCardUnitRate * billingQuantity). */
  rateCardTotal: number;
  /** Agency buying total for the flight (negotiated net or rack if no deal). */
  agencyBuyTotal: number;
  /** Optional explicit client selling total (used under principal_margin). */
  clientMediaTotal?: number | null;
  productionCost?: number;
  permitMode?: PlanPermitMode;
  permitCost?: number;
  startDate?: string;
  endDate?: string;
  holdStatus?: PlanHoldStatus;
  holdExpiresAt?: string | null;
  /** Optional explicit availability status label (e.g. 'Available', 'Held by another buyer', 'Booked'). */
  availabilityLabel?: string | null;
  /** True when no verified same-currency rate card exists; line is excluded from monetary totals & CPM (#1191). */
  rateOnRequest?: boolean;
  isMustHave?: boolean;
  /** Agency-internal commercial note (buying terms, concessions). NEVER exposed to clients. */
  internalNote?: string;
  /** Client-facing schedule note (shown in client schedule and approval view). */
  clientNote?: string;
  /** @deprecated Legacy alias routed to internalNote (never client-visible). */
  notes?: string;
}

export interface PlanCommercialAudienceInput {
  modeledOts?: number | null;
  reach1Plus?: number | null;
  reachNPlus?: number | null;
  targetThreshold?: number | null;
  avgFrequency?: number | null;
}

export interface PlanCommercialSummaryInput {
  currency: string;
  /** Optional ISO country code (NG, GH, CI, BJ, CM) to resolve market tax/regulatory labels & default VAT. */
  countryCode?: string | null;
  budgetAmount: number | null;
  budgetBasis: PlanBudgetBasis;
  commercialModel: PlanCommercialModel;
  agencyFeePct: number;
  /** Optional explicit VAT %; defaults to marketCommercialDefaults(countryCode).vatPct when undefined. */
  vatPct?: number;
  arconVettingFee: number;
  fxRef?: string | null;
  lines: readonly PlanCommercialLineInput[];
  audience?: PlanCommercialAudienceInput | null;
  /** Reference clock in epoch ms for hold-lapse evaluation (defaults to Date.now()). */
  nowMs?: number;
}

export interface AgencyPlanCommercialLine {
  siteId: string;
  faceId: string;
  siteName: string;
  faceName: string;
  vendorName: string;
  market: string;
  format: string;
  illuminated: boolean | null;
  dimensions: string | null;
  facing: string | null;
  gps: { latitude: number; longitude: number } | null;
  photoUrl: string | null;
  flightDays: number;
  billingUnit: PlanBillingUnit;
  billingQuantity: number;
  rateCardTotal: number;
  rateCardUnitRate: number;
  /** INTERNAL ONLY — never exposed in client-facing projections or exports. */
  agencyBuyTotal: number;
  /** INTERNAL ONLY — never exposed in client-facing projections or exports. */
  agencyBuyUnitRate: number;
  /** INTERNAL ONLY — discount vs rack rate in percent. */
  agencyDiscountPct: number;
  clientMediaTotal: number;
  clientUnitRate: number;
  /** INTERNAL ONLY — principal margin (clientMediaTotal - agencyBuyTotal). Always 0 in transparent_fee. */
  agencyMargin: number;
  productionCost: number;
  permitMode: PlanPermitMode;
  permitCost: number;
  lineClientSubtotal: number;
  startDate: string | null;
  endDate: string | null;
  holdStatus: PlanHoldStatus;
  effectiveHoldStatus: PlanHoldStatus;
  holdExpiresAt: string | null;
  availabilityLabel?: string | null;
  rateOnRequest?: boolean;
  isMustHave: boolean;
  /** INTERNAL ONLY — buying terms, vendor concessions. Stripped in ClientPlanCommercialLine. */
  internalNote: string;
  /** Client-facing schedule note. */
  clientNote: string;
}

/**
 * Client-safe line shape: structurally omits agencyBuyTotal, agencyBuyUnitRate,
 * agencyDiscountPct, agencyMargin, and internalNote so private buying terms can never leak.
 */
export type ClientPlanCommercialLine = Omit<
  AgencyPlanCommercialLine,
  'agencyBuyTotal' | 'agencyBuyUnitRate' | 'agencyDiscountPct' | 'agencyMargin' | 'internalNote'
>;

export interface PlanHoldSummary {
  totalLines: number;
  heldCount: number;
  confirmedCount: number;
  requestedCount: number;
  lapsedCount: number;
  declinedCount: number;
  unheldCount: number;
  allLinesHeld: boolean;
  hasLapsedHold: boolean;
  earliestHoldExpiresAt: string | null;
}

export interface PlanCommercialSummary {
  currency: string;
  countryCode: string;
  taxLabel: string;
  permitLabel: string;
  vettingLabel: string;
  fxRef: string | null;
  budgetAmount: number | null;
  budgetBasis: PlanBudgetBasis;
  commercialModel: PlanCommercialModel;
  /** Effective agency fee % applied (always 0 under principal_margin). */
  effectiveAgencyFeePct: number;
  vatPct: number;
  lines: AgencyPlanCommercialLine[];
  /** Count of faces lacking a verified same-currency rate card (excluded from totals & CPM, #1191). */
  unpricedLineCount?: number;
  rateCardSubtotal: number;
  /** INTERNAL ONLY — sum of agencyBuyTotal across lines. */
  agencyBuySubtotal: number;
  /** Client-facing media total across lines. */
  mediaSubtotal: number;
  /** INTERNAL ONLY — sum of agencyMargin across lines (0 under transparent_fee). */
  agencyMarginSubtotal: number;
  /** INTERNAL ONLY — agencyMarginSubtotal / mediaSubtotal * 100. */
  agencyMarginPct: number;
  productionSubtotal: number;
  arconVettingFee: number;
  productionAndVettingSubtotal: number;
  permitPassThroughSubtotal: number;
  /** Always 0 under principal_margin; roundMoney(mediaSubtotal * agencyFeePct / 100) under transparent_fee. */
  agencyFee: number;
  taxableSubtotal: number;
  vatAmount: number;
  grandTotalPayable: number;
  /** Canonical spend measured strictly on budgetBasis. */
  againstBudgetAmount: number;
  /** Canonical spend % measured strictly on budgetBasis (1 decimal, null when no positive budget). */
  againstBudgetPct: number | null;
  /** Remaining budget on budgetBasis (negative if over budget). */
  remainingBudget: number | null;
  overBudget: boolean;
  /** Amount payable outside budgetBasis. Invariant: againstBudgetAmount + billedOnTopAmount === grandTotalPayable. */
  billedOnTopAmount: number;
  billedOnTopLabels: string[];
  /** Canonical Media CPM = round(mediaSubtotal / (modeledOts / 1000)). */
  mediaCpm: number | null;
  /** Cost per 1,000 modeled 1+ target people using mediaSubtotal. */
  costPerThousandTarget1Plus: number | null;
  /** Cost per 1,000 modeled N+ target people using mediaSubtotal. */
  costPerThousandTargetNPlus: number | null;
  holds: PlanHoldSummary;
}

/**
 * Client-safe summary shape: structurally omits agencyBuySubtotal,
 * agencyMarginSubtotal, and agencyMarginPct, and uses ClientPlanCommercialLine[].
 */
export type ClientPlanCommercialSummary = Omit<
  PlanCommercialSummary,
  'lines' | 'agencyBuySubtotal' | 'agencyMarginSubtotal' | 'agencyMarginPct'
> & {
  lines: ClientPlanCommercialLine[];
};

export function roundMoney(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function nonNegative(value: number | null | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? roundMoney(value) : 0;
}

function clampPct(value: number | null | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 0;
  return Math.min(100, Math.round(value * 100) / 100);
}

export function resolveEffectiveHoldStatus(
  status: PlanHoldStatus | undefined,
  expiresAt: string | null | undefined,
  nowMs: number,
): PlanHoldStatus {
  const base: PlanHoldStatus = status ?? 'not_held';
  if ((base === 'held' || base === 'requested') && expiresAt) {
    const parsed = Date.parse(expiresAt);
    if (Number.isFinite(parsed) && parsed <= nowMs) {
      return 'lapsed';
    }
  }
  return base;
}

/**
 * Single canonical commercial + budget + CPM calculation used across My Plans,
 * Stage 2 (Mix), Stage 3 (Hold & Send), immutable snapshots, and exports.
 */
export function computePlanCommercialSummary(
  input: PlanCommercialSummaryInput,
): PlanCommercialSummary {
  const nowMs = input.nowMs ?? Date.now();
  const market = marketCommercialDefaults(input.countryCode);
  const commercialModel: PlanCommercialModel =
    input.commercialModel === 'principal_margin' ? 'principal_margin' : 'transparent_fee';
  const budgetBasis: PlanBudgetBasis = PLAN_BUDGET_BASES.includes(input.budgetBasis)
    ? input.budgetBasis
    : 'media_and_production';

  // Enforce mutual exclusivity: never charge an agency fee on top of principal margin.
  const effectiveAgencyFeePct =
    commercialModel === 'transparent_fee' ? clampPct(input.agencyFeePct) : 0;
  const vatPct =
    input.vatPct !== undefined ? clampPct(input.vatPct) : clampPct(market.vatPct);
  const arconVettingFee = nonNegative(input.arconVettingFee);

  const lines: AgencyPlanCommercialLine[] = input.lines.map((raw) => {
    const qty = raw.billingQuantity > 0 && Number.isFinite(raw.billingQuantity) ? raw.billingQuantity : 1;
    const rateOnRequest = raw.rateOnRequest === true;
    const rateCardTotal = rateOnRequest ? 0 : nonNegative(raw.rateCardTotal);
    const agencyBuyTotal = rateOnRequest ? 0 : nonNegative(raw.agencyBuyTotal);

    // Transparent fee passes through agencyBuyTotal at zero markup.
    // Principal margin uses explicit clientMediaTotal when supplied, otherwise rateCardTotal.
    const clientMediaTotal = rateOnRequest
      ? 0
      : commercialModel === 'transparent_fee'
        ? agencyBuyTotal
        : raw.clientMediaTotal !== undefined && raw.clientMediaTotal !== null
          ? nonNegative(raw.clientMediaTotal)
          : rateCardTotal;

    const agencyMargin =
      !rateOnRequest && commercialModel === 'principal_margin'
        ? roundMoney(clientMediaTotal - agencyBuyTotal)
        : 0;

    const agencyDiscountPct =
      !rateOnRequest && rateCardTotal > 0 && agencyBuyTotal < rateCardTotal
        ? Math.round(((rateCardTotal - agencyBuyTotal) / rateCardTotal) * 1000) / 10
        : 0;

    const productionCost = rateOnRequest ? 0 : nonNegative(raw.productionCost);
    const permitMode: PlanPermitMode =
      raw.permitMode === 'pass_through' ? 'pass_through' : 'included';
    const permitCost = rateOnRequest ? 0 : permitMode === 'pass_through' ? nonNegative(raw.permitCost) : 0;
    const lineClientSubtotal = rateOnRequest
      ? 0
      : roundMoney(clientMediaTotal + productionCost + permitCost);

    const holdStatus: PlanHoldStatus = raw.holdStatus ?? 'not_held';
    const holdExpiresAt = raw.holdExpiresAt ?? null;
    const effectiveHoldStatus = resolveEffectiveHoldStatus(holdStatus, holdExpiresAt, nowMs);

    return {
      siteId: raw.siteId,
      faceId: raw.faceId,
      siteName: raw.siteName?.trim() || 'Billboard Site',
      faceName: raw.faceName?.trim() || 'Face A',
      vendorName: raw.vendorName?.trim() || 'Media Partner',
      market: raw.market?.trim() || '',
      format: raw.format?.trim() || 'static',
      illuminated: raw.illuminated ?? null,
      dimensions: raw.dimensions ?? null,
      facing: raw.facing ?? null,
      gps: raw.gps ?? null,
      photoUrl: raw.photoUrl ?? null,
      flightDays: Math.max(1, Math.round(raw.flightDays || 1)),
      billingUnit: raw.billingUnit,
      billingQuantity: roundMoney(qty),
      rateCardTotal,
      rateCardUnitRate: roundMoney(rateCardTotal / qty),
      agencyBuyTotal,
      agencyBuyUnitRate: roundMoney(agencyBuyTotal / qty),
      agencyDiscountPct,
      clientMediaTotal,
      clientUnitRate: roundMoney(clientMediaTotal / qty),
      agencyMargin,
      productionCost,
      permitMode,
      permitCost,
      lineClientSubtotal,
      startDate: raw.startDate ?? null,
      endDate: raw.endDate ?? null,
      holdStatus,
      effectiveHoldStatus,
      holdExpiresAt,
      ...(raw.availabilityLabel ? { availabilityLabel: raw.availabilityLabel } : {}),
      ...(rateOnRequest ? { rateOnRequest: true } : {}),
      isMustHave: raw.isMustHave === true,
      internalNote: (raw.internalNote ?? raw.notes ?? '').trim(),
      clientNote: (raw.clientNote ?? '').trim(),
    };
  });

  const rateCardSubtotal = roundMoney(lines.reduce((sum, l) => sum + l.rateCardTotal, 0));
  const agencyBuySubtotal = roundMoney(lines.reduce((sum, l) => sum + l.agencyBuyTotal, 0));
  const mediaSubtotal = roundMoney(lines.reduce((sum, l) => sum + l.clientMediaTotal, 0));
  const agencyMarginSubtotal =
    commercialModel === 'principal_margin' ? roundMoney(mediaSubtotal - agencyBuySubtotal) : 0;
  const agencyMarginPct =
    commercialModel === 'principal_margin' && mediaSubtotal > 0
      ? Math.round((agencyMarginSubtotal / mediaSubtotal) * 1000) / 10
      : 0;

  const productionSubtotal = roundMoney(lines.reduce((sum, l) => sum + l.productionCost, 0));
  const productionAndVettingSubtotal = roundMoney(productionSubtotal + arconVettingFee);
  const permitPassThroughSubtotal = roundMoney(lines.reduce((sum, l) => sum + l.permitCost, 0));

  const agencyFee =
    commercialModel === 'transparent_fee'
      ? roundMoney(mediaSubtotal * (effectiveAgencyFeePct / 100))
      : 0;

  const taxableSubtotal = roundMoney(
    mediaSubtotal + productionAndVettingSubtotal + permitPassThroughSubtotal + agencyFee,
  );
  const vatAmount = roundMoney(taxableSubtotal * (vatPct / 100));
  const grandTotalPayable = roundMoney(taxableSubtotal + vatAmount);

  let againstBudgetAmount: number;
  const billedOnTopLabels: string[] = [];

  if (budgetBasis === 'media_only') {
    againstBudgetAmount = mediaSubtotal;
    if (productionSubtotal > 0) billedOnTopLabels.push('Production');
    if (arconVettingFee > 0) billedOnTopLabels.push(market.vettingLabel);
    if (permitPassThroughSubtotal > 0) billedOnTopLabels.push(market.permitLabel);
    if (agencyFee > 0) billedOnTopLabels.push('Agency fee');
    if (vatAmount > 0) billedOnTopLabels.push(market.taxLabel);
  } else if (budgetBasis === 'media_and_production') {
    againstBudgetAmount = roundMoney(
      mediaSubtotal + productionAndVettingSubtotal + permitPassThroughSubtotal,
    );
    if (agencyFee > 0) billedOnTopLabels.push('Agency fee');
    if (vatAmount > 0) billedOnTopLabels.push(market.taxLabel);
  } else {
    againstBudgetAmount = grandTotalPayable;
  }

  const billedOnTopAmount = roundMoney(grandTotalPayable - againstBudgetAmount);

  const validBudget =
    typeof input.budgetAmount === 'number' &&
    Number.isFinite(input.budgetAmount) &&
    input.budgetAmount > 0
      ? roundMoney(input.budgetAmount)
      : null;

  const againstBudgetPct =
    validBudget !== null
      ? Math.round((againstBudgetAmount / validBudget) * 1000) / 10
      : null;
  const remainingBudget =
    validBudget !== null ? roundMoney(validBudget - againstBudgetAmount) : null;
  const overBudget = remainingBudget !== null && remainingBudget < 0;

  const modeledOts =
    typeof input.audience?.modeledOts === 'number' &&
    Number.isFinite(input.audience.modeledOts) &&
    input.audience.modeledOts > 0
      ? input.audience.modeledOts
      : null;
  const reach1Plus =
    typeof input.audience?.reach1Plus === 'number' &&
    Number.isFinite(input.audience.reach1Plus) &&
    input.audience.reach1Plus > 0
      ? input.audience.reach1Plus
      : null;
  const reachNPlus =
    typeof input.audience?.reachNPlus === 'number' &&
    Number.isFinite(input.audience.reachNPlus) &&
    input.audience.reachNPlus > 0
      ? input.audience.reachNPlus
      : null;

  const unpricedLineCount = lines.filter((l) => l.rateOnRequest).length;
  const mediaCpm =
    unpricedLineCount === 0 && modeledOts !== null
      ? Math.round(mediaSubtotal / (modeledOts / 1000))
      : null;
  const costPerThousandTarget1Plus =
    unpricedLineCount === 0 && reach1Plus !== null
      ? Math.round(mediaSubtotal / (reach1Plus / 1000))
      : null;
  const costPerThousandTargetNPlus =
    unpricedLineCount === 0 && reachNPlus !== null
      ? Math.round(mediaSubtotal / (reachNPlus / 1000))
      : null;

  let heldCount = 0;
  let confirmedCount = 0;
  let requestedCount = 0;
  let lapsedCount = 0;
  let declinedCount = 0;
  let unheldCount = 0;
  let earliestMs = Infinity;
  let earliestHoldExpiresAt: string | null = null;

  for (const line of lines) {
    switch (line.effectiveHoldStatus) {
      case 'held':
        heldCount += 1;
        break;
      case 'confirmed':
        confirmedCount += 1;
        break;
      case 'requested':
        requestedCount += 1;
        break;
      case 'lapsed':
        lapsedCount += 1;
        break;
      case 'declined':
      case 'unavailable':
        declinedCount += 1;
        break;
      default:
        unheldCount += 1;
        break;
    }
    if (
      (line.effectiveHoldStatus === 'held' || line.effectiveHoldStatus === 'requested') &&
      line.holdExpiresAt
    ) {
      const ms = Date.parse(line.holdExpiresAt);
      if (Number.isFinite(ms) && ms > nowMs && ms < earliestMs) {
        earliestMs = ms;
        earliestHoldExpiresAt = new Date(ms).toISOString();
      }
    }
  }

  const allLinesHeld =
    lines.length > 0 &&
    lines.every(
      (l) => l.effectiveHoldStatus === 'held' || l.effectiveHoldStatus === 'confirmed',
    );

  return {
    currency: input.currency,
    countryCode: market.countryCode,
    taxLabel: market.taxLabel,
    permitLabel: market.permitLabel,
    vettingLabel: market.vettingLabel,
    fxRef: input.fxRef ?? null,
    budgetAmount: validBudget,
    budgetBasis,
    commercialModel,
    effectiveAgencyFeePct,
    vatPct,
    lines,
    ...(unpricedLineCount > 0 ? { unpricedLineCount } : {}),
    rateCardSubtotal,
    agencyBuySubtotal,
    mediaSubtotal,
    agencyMarginSubtotal,
    agencyMarginPct,
    productionSubtotal,
    arconVettingFee,
    productionAndVettingSubtotal,
    permitPassThroughSubtotal,
    agencyFee,
    taxableSubtotal,
    vatAmount,
    grandTotalPayable,
    againstBudgetAmount,
    againstBudgetPct,
    remainingBudget,
    overBudget,
    billedOnTopAmount,
    billedOnTopLabels,
    mediaCpm,
    costPerThousandTarget1Plus,
    costPerThousandTargetNPlus,
    holds: {
      totalLines: lines.length,
      heldCount,
      confirmedCount,
      requestedCount,
      lapsedCount,
      declinedCount,
      unheldCount,
      allLinesHeld,
      hasLapsedHold: lapsedCount > 0,
      earliestHoldExpiresAt,
    },
  };
}

/**
 * Physically strips all private agency buying rates, discounts, and margins.
 * Every client-facing API response, client .xlsx export, and .pptx pitch deck
 * MUST derive its commercial numbers exclusively through this projection.
 */
export function projectClientCommercialSummary(
  summary: PlanCommercialSummary,
): ClientPlanCommercialSummary {
  const clientLines: ClientPlanCommercialLine[] = summary.lines.map((line) => ({
    siteId: line.siteId,
    faceId: line.faceId,
    siteName: line.siteName,
    faceName: line.faceName,
    vendorName: line.vendorName,
    market: line.market,
    format: line.format,
    illuminated: line.illuminated,
    dimensions: line.dimensions,
    facing: line.facing,
    gps: line.gps ? { latitude: line.gps.latitude, longitude: line.gps.longitude } : null,
    photoUrl: line.photoUrl,
    flightDays: line.flightDays,
    billingUnit: line.billingUnit,
    billingQuantity: line.billingQuantity,
    rateCardTotal: line.rateCardTotal,
    rateCardUnitRate: line.rateCardUnitRate,
    clientMediaTotal: line.clientMediaTotal,
    clientUnitRate: line.clientUnitRate,
    productionCost: line.productionCost,
    permitMode: line.permitMode,
    permitCost: line.permitCost,
    lineClientSubtotal: line.lineClientSubtotal,
    startDate: line.startDate,
    endDate: line.endDate,
    holdStatus: line.holdStatus,
    effectiveHoldStatus: line.effectiveHoldStatus,
    holdExpiresAt: line.holdExpiresAt,
    ...(line.availabilityLabel ? { availabilityLabel: line.availabilityLabel } : {}),
    ...(line.rateOnRequest ? { rateOnRequest: true } : {}),
    isMustHave: line.isMustHave,
    clientNote: line.clientNote,
  }));

  return {
    currency: summary.currency,
    countryCode: summary.countryCode,
    taxLabel: summary.taxLabel,
    permitLabel: summary.permitLabel,
    vettingLabel: summary.vettingLabel,
    fxRef: summary.fxRef,
    budgetAmount: summary.budgetAmount,
    budgetBasis: summary.budgetBasis,
    commercialModel: summary.commercialModel,
    effectiveAgencyFeePct: summary.effectiveAgencyFeePct,
    vatPct: summary.vatPct,
    lines: clientLines,
    ...(summary.unpricedLineCount ? { unpricedLineCount: summary.unpricedLineCount } : {}),
    rateCardSubtotal: summary.rateCardSubtotal,
    mediaSubtotal: summary.mediaSubtotal,
    productionSubtotal: summary.productionSubtotal,
    arconVettingFee: summary.arconVettingFee,
    productionAndVettingSubtotal: summary.productionAndVettingSubtotal,
    permitPassThroughSubtotal: summary.permitPassThroughSubtotal,
    agencyFee: summary.agencyFee,
    taxableSubtotal: summary.taxableSubtotal,
    vatAmount: summary.vatAmount,
    grandTotalPayable: summary.grandTotalPayable,
    againstBudgetAmount: summary.againstBudgetAmount,
    againstBudgetPct: summary.againstBudgetPct,
    remainingBudget: summary.remainingBudget,
    overBudget: summary.overBudget,
    billedOnTopAmount: summary.billedOnTopAmount,
    billedOnTopLabels: [...summary.billedOnTopLabels],
    mediaCpm: summary.mediaCpm,
    costPerThousandTarget1Plus: summary.costPerThousandTarget1Plus,
    costPerThousandTargetNPlus: summary.costPerThousandTargetNPlus,
    holds: { ...summary.holds },
  };
}

export function budgetBasisLabel(basis: PlanBudgetBasis): string {
  switch (basis) {
    case 'media_only':
      return 'Media only';
    case 'media_and_production':
      return 'Media + Production';
    case 'gross_incl_tax':
      return 'Gross incl. Tax & Fee';
  }
}

export function commercialModelLabel(model: PlanCommercialModel): string {
  return model === 'principal_margin' ? 'Principal Margin' : 'Transparent Fee';
}

const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

/**
 * Convert numeric orientation degrees (0–360) into human-readable compass facing
 * (e.g. 135° -> 'SE', optionally qualified with road/traffic direction like 'SE · Inbound').
 */
export function formatCompassFacing(
  orientationDeg?: number | null,
  roadDirectionHint?: string | null,
): string | null {
  const hint = roadDirectionHint?.trim() || '';
  if (typeof orientationDeg !== 'number' || !Number.isFinite(orientationDeg)) {
    return hint || null;
  }
  const normalized = ((orientationDeg % 360) + 360) % 360;
  const idx = Math.round(normalized / 45) % 8;
  const compass = COMPASS_8[idx];
  return hint ? `${compass} · ${hint}` : compass;
}

/**
 * Resolve OOH commercial billing unit & quantity from flight dates and format (#1059).
 * - Static / 3D boards are billed by calendar month when the flight covers exact
 *   calendar months (e.g. 2027-01-01 to 2027-02-01 = 31 days = 1 month) or standard
 *   28/30/31-day single-month flights; otherwise weeks/days.
 * - Digital LED boards are billed by week (7-day multiples) or day.
 */
export function resolveBillingDuration(
  startDate: string,
  endDate: string,
  format: string,
  fallbackDays = 28,
): { billingUnit: PlanBillingUnit; billingQuantity: number; flightDays: number } {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  const flightDays =
    Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? Math.round((endMs - startMs) / 86_400_000)
      : Math.max(1, Math.round(fallbackDays));

  if (format === 'digital_led') {
    if (flightDays >= 7 && flightDays % 7 === 0) {
      return { billingUnit: 'week', billingQuantity: flightDays / 7, flightDays };
    }
    return { billingUnit: 'day', billingQuantity: flightDays, flightDays };
  }

  // Static / 3D: check exact whole calendar-month spans (e.g. Jan 1 -> Feb 1 = 1 month)
  if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
    const s = new Date(startMs);
    const e = new Date(endMs);
    const monthDiff =
      (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + (e.getUTCMonth() - s.getUTCMonth());
    if (monthDiff >= 1 && e.getUTCDate() === s.getUTCDate()) {
      return { billingUnit: 'month', billingQuantity: monthDiff, flightDays };
    }
    // Also treat 28–31 day single-month flights as 1 month in WeCA static OOH
    if (flightDays >= 28 && flightDays <= 31) {
      return { billingUnit: 'month', billingQuantity: 1, flightDays };
    }
    if (flightDays >= 56 && flightDays <= 62) {
      return { billingUnit: 'month', billingQuantity: 2, flightDays };
    }
    if (flightDays >= 84 && flightDays <= 92) {
      return { billingUnit: 'month', billingQuantity: 3, flightDays };
    }
  }

  if (flightDays >= 7 && flightDays % 7 === 0) {
    return { billingUnit: 'week', billingQuantity: flightDays / 7, flightDays };
  }
  return { billingUnit: 'day', billingQuantity: flightDays, flightDays };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assertObject(value: unknown, allowedKeys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid commercial config object.');
  }
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.includes(key)) {
      throw new Error(`Unexpected commercial config key: ${key}`);
    }
  }
  return obj;
}

function assertBoundedString(value: unknown, maxLen: number): string {
  if (typeof value !== 'string' || value.length > maxLen || value.includes('\u0000')) {
    throw new Error('Invalid commercial config string.');
  }
  return value.trim();
}

function assertNonNegativeNumber(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) {
    throw new Error('Invalid commercial config number.');
  }
  return roundMoney(value);
}

function assertUuidList(value: unknown, maxItems: number): string[] {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new Error('Invalid UUID list.');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !UUID_RE.test(item)) {
      throw new Error('Invalid UUID in commercial config.');
    }
    const normalized = item.toLowerCase();
    if (!seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

function assertStringList(value: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(value) || value.length > maxItems) {
    throw new Error('Invalid string list.');
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    const cleaned = assertBoundedString(item, maxLen);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cleaned);
    }
  }
  return out;
}

/**
 * Shared validator/normalizer for PlanCommercialConfig used by both API draft
 * validation and Web draft storage parsing so schemas never drift.
 */
export function normalizeCommercialConfig(value: unknown): PlanCommercialConfig {
  const input = assertObject(value, [
    'version',
    'clientOrgId',
    'clientName',
    'campaignName',
    'budgetBasis',
    'commercialModel',
    'agencyFeePct',
    'vatPct',
    'vatCustomized',
    'arconVettingFee',
    'permitDefaultMode',
    'holdWindowHours',
    'linkedCampaignId',
    'poiFocusEnabled',
    'activeStage',
    'mustHaveSiteIds',
    'exclusions',
    'lineOverrides',
  ]);
  if (input.version !== 1) throw new Error('Unsupported commercial config version.');

  const budgetBasis = input.budgetBasis as PlanBudgetBasis;
  if (!PLAN_BUDGET_BASES.includes(budgetBasis)) throw new Error('Invalid budgetBasis.');

  const commercialModel = input.commercialModel as PlanCommercialModel;
  if (!PLAN_COMMERCIAL_MODELS.includes(commercialModel)) {
    throw new Error('Invalid commercialModel.');
  }

  const agencyFeePct = assertNonNegativeNumber(input.agencyFeePct, 100);
  const vatPct = assertNonNegativeNumber(input.vatPct, 100);
  const arconVettingFee = assertNonNegativeNumber(input.arconVettingFee, 1e12);

  const permitDefaultMode = input.permitDefaultMode as PlanPermitMode;
  if (!PLAN_PERMIT_MODES.includes(permitDefaultMode)) {
    throw new Error('Invalid permitDefaultMode.');
  }

  let clientOrgId: string | undefined;
  if (input.clientOrgId !== undefined && input.clientOrgId !== '') {
    if (typeof input.clientOrgId !== 'string' || !UUID_RE.test(input.clientOrgId)) {
      throw new Error('Invalid clientOrgId.');
    }
    clientOrgId = input.clientOrgId.toLowerCase();
  }

  let clientName: string | undefined;
  if (input.clientName !== undefined) {
    const cleaned = assertBoundedString(input.clientName, 120);
    if (cleaned) clientName = cleaned;
  }

  let campaignName: string | undefined;
  if (input.campaignName !== undefined) {
    const cleaned = assertBoundedString(input.campaignName, 140);
    if (cleaned) campaignName = cleaned;
  }

  let holdWindowHours: 48 | 72 | 120 | 168 | undefined;
  if (input.holdWindowHours !== undefined) {
    if (
      input.holdWindowHours !== 48 &&
      input.holdWindowHours !== 72 &&
      input.holdWindowHours !== 120 &&
      input.holdWindowHours !== 168
    ) {
      throw new Error('Invalid holdWindowHours.');
    }
    holdWindowHours = input.holdWindowHours;
  }

  let linkedCampaignId: string | undefined;
  if (input.linkedCampaignId !== undefined && input.linkedCampaignId !== '') {
    if (typeof input.linkedCampaignId !== 'string' || !UUID_RE.test(input.linkedCampaignId)) {
      throw new Error('Invalid linkedCampaignId.');
    }
    linkedCampaignId = input.linkedCampaignId.toLowerCase();
  }

  let poiFocusEnabled: boolean | undefined;
  if (input.poiFocusEnabled !== undefined) {
    if (typeof input.poiFocusEnabled !== 'boolean') throw new Error('Invalid poiFocusEnabled.');
    poiFocusEnabled = input.poiFocusEnabled;
  }

  let activeStage: PlanJourneyStage | undefined;
  if (input.activeStage !== undefined) {
    if (!PLAN_JOURNEY_STAGES.includes(input.activeStage as PlanJourneyStage)) {
      throw new Error('Invalid activeStage.');
    }
    activeStage = input.activeStage as PlanJourneyStage;
  }

  const mustHaveSiteIds =
    input.mustHaveSiteIds === undefined ? undefined : assertUuidList(input.mustHaveSiteIds, 50);

  let exclusions: PlanExclusions | undefined;
  if (input.exclusions !== undefined) {
    const ex = assertObject(input.exclusions, ['siteIds', 'areas', 'vendorNames']);
    const parsed: PlanExclusions = {
      ...(ex.siteIds !== undefined ? { siteIds: assertUuidList(ex.siteIds, 100) } : {}),
      ...(ex.areas !== undefined ? { areas: assertStringList(ex.areas, 30, 80) } : {}),
      ...(ex.vendorNames !== undefined
        ? { vendorNames: assertStringList(ex.vendorNames, 30, 120) }
        : {}),
    };
    if (parsed.siteIds?.length || parsed.areas?.length || parsed.vendorNames?.length) {
      exclusions = parsed;
    }
  }

  let lineOverrides: PlanCommercialLineOverride[] | undefined;
  if (input.lineOverrides !== undefined) {
    if (!Array.isArray(input.lineOverrides) || input.lineOverrides.length > 100) {
      throw new Error('Invalid lineOverrides.');
    }
    const seenFaces = new Set<string>();
    lineOverrides = input.lineOverrides.map((raw) => {
      const row = assertObject(raw, [
        'faceId',
        'clientMediaTotal',
        'productionCost',
        'permitMode',
        'permitCost',
        'startDate',
        'endDate',
        'internalNote',
        'clientNote',
        'notes',
      ]);
      if (typeof row.faceId !== 'string' || !UUID_RE.test(row.faceId)) {
        throw new Error('Invalid override faceId.');
      }
      const faceId = row.faceId.toLowerCase();
      if (seenFaces.has(faceId)) throw new Error('Duplicate faceId in lineOverrides.');
      seenFaces.add(faceId);

      const out: PlanCommercialLineOverride = { faceId };
      if (row.clientMediaTotal !== undefined) {
        out.clientMediaTotal = assertNonNegativeNumber(row.clientMediaTotal, 1e12);
      }
      if (row.productionCost !== undefined) {
        out.productionCost = assertNonNegativeNumber(row.productionCost, 1e12);
      }
      if (row.permitMode !== undefined) {
        if (!PLAN_PERMIT_MODES.includes(row.permitMode as PlanPermitMode)) {
          throw new Error('Invalid line permitMode.');
        }
        out.permitMode = row.permitMode as PlanPermitMode;
      }
      if (row.permitCost !== undefined) {
        out.permitCost = assertNonNegativeNumber(row.permitCost, 1e12);
      }
      if (row.startDate !== undefined) {
        if (typeof row.startDate !== 'string' || !ISO_DATE_RE.test(row.startDate)) {
          throw new Error('Invalid line startDate.');
        }
        out.startDate = row.startDate;
      }
      if (row.endDate !== undefined) {
        if (typeof row.endDate !== 'string' || !ISO_DATE_RE.test(row.endDate)) {
          throw new Error('Invalid line endDate.');
        }
        out.endDate = row.endDate;
      }
      if (row.internalNote !== undefined) {
        const cleaned = assertBoundedString(row.internalNote, 200);
        if (cleaned) out.internalNote = cleaned;
      } else if (row.notes !== undefined) {
        // Legacy notes migrate strictly into internalNote (never client-visible).
        const cleaned = assertBoundedString(row.notes, 200);
        if (cleaned) out.internalNote = cleaned;
      }
      if (row.clientNote !== undefined) {
        const cleaned = assertBoundedString(row.clientNote, 200);
        if (cleaned) out.clientNote = cleaned;
      }
      return out;
    });
  }

  let vatCustomized: boolean | undefined;
  if (input.vatCustomized !== undefined) {
    if (typeof input.vatCustomized !== 'boolean') throw new Error('Invalid vatCustomized.');
    vatCustomized = input.vatCustomized;
  }

  return {
    version: 1,
    ...(clientOrgId ? { clientOrgId } : {}),
    ...(clientName ? { clientName } : {}),
    ...(campaignName ? { campaignName } : {}),
    budgetBasis,
    commercialModel,
    agencyFeePct,
    vatPct,
    ...(vatCustomized !== undefined ? { vatCustomized } : {}),
    arconVettingFee,
    permitDefaultMode,
    ...(holdWindowHours !== undefined ? { holdWindowHours } : {}),
    ...(linkedCampaignId ? { linkedCampaignId } : {}),
    ...(poiFocusEnabled !== undefined ? { poiFocusEnabled } : {}),
    ...(activeStage !== undefined ? { activeStage } : {}),
    ...(mustHaveSiteIds?.length ? { mustHaveSiteIds } : {}),
    ...(exclusions ? { exclusions } : {}),
    ...(lineOverrides?.length ? { lineOverrides } : {}),
  };
}
