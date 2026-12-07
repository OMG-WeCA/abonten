import type { PlanningStudyInput, PlanningStudyTarget } from '@abonten/contracts/planning-study';

/** Canonical deterministic planning rules for API grounding and the web planner.
 * This module has no transport, framework, provider or secret dependencies. The
 * web re-exports this source so displayed numbers and grounded facts cannot drift.
 * Structural inputs accept existing API DTOs and web contracts without importing
 * either application runtime. Dates are serialized UTC ISO strings. */
export const PLANNING_CURRENCIES = ['NGN', 'GHS', 'XAF', 'XOF', 'USD', 'EUR'] as const;

export interface PlanningRateCard {
  id: string;
  siteId: string;
  faceId?: string | null;
  agencyOrgId?: string | null;
  targetOrgIds?: string[];
  rateTier?: 'rack' | 'agency_negotiated' | string;
  negotiationStatus?: 'accepted' | 'pending_partner_acceptance' | 'declined' | 'revoked' | string;
  notes?: string | null;
  minBookingDays?: number | null;
  currency: string;
  rates: { perDay?: number; perWeek?: number; perMonth?: number };
  seasonalRules?: Record<string, unknown> | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
}
export interface PlanningSite {
  isResearchReference?: boolean;
  id: string;
  format: string;
  rateCards: PlanningRateCard[];
  permitExpiresAt?: string | null;
}
export interface PlanningFace {
  id: string;
  siteId: string;
  bookable: boolean;
  pixelWidth?: number | null;
  pixelHeight?: number | null;
  spotLengthSeconds?: number | null;
  loopLengthSeconds?: number | null;
  spotsPerLoop?: number | null;
}
export interface PlanningGeoPoint {
  latitude: number | null;
  longitude: number | null;
}

/** Database numeric strings are accepted; absent or malformed coordinates stay
 * unknown rather than being coerced to the Gulf of Guinea at zero. */
export function planningCoordinate(value: unknown, axis: 'latitude' | 'longitude'): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (
    typeof value === 'string' &&
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())
  )
    return null;
  const coordinate = Number(value);
  return Number.isFinite(coordinate) && Math.abs(coordinate) <= (axis === 'latitude' ? 90 : 180)
    ? coordinate
    : null;
}
export interface PlanningMetadata {
  id: string;
  dimension: string;
  source?: string | null;
  method?: string | null;
  collectedAt?: string | null;
  expiresAt?: string | null;
  verification?: string | null;
  dataClass?: string | null;
}
/** Only descriptive traffic status is read; observations are never multiplied. */
export interface PlanningTrafficContext {
  dataClass: string;
  traffic: {
    status: 'available' | 'partial' | 'unavailable';
    provenance: object | null;
    value: readonly unknown[] | null;
  };
}

/** Dates are UTC calendar dates. endDate is the first day outside the flight. */
export interface PlanningWindow {
  startDate: string;
  endDate: string;
}
export interface PlanningAvailability {
  status: 'available' | 'unavailable' | 'unknown';
  window?: PlanningWindow;
  checkedAt?: string;
}
export type FaceCostEstimate =
  | {
      status: 'ready';
      faceId: string;
      siteId: string;
      amount: number;
      currency: string;
      days: number;
      window: PlanningWindow;
      rateCardId: string;
      rateTier?: 'rack' | 'agency_negotiated';
      rackAmount?: number;
      rackRateCardId?: string;
      savingsAmount?: number;
      savingsPct?: number;
      rateNotes?: string | null;
      basis: 'perDay' | 'perWeek';
      unitRate: number;
      quantity: number;
      availability: PlanningAvailability['status'];
      availabilityCheckedAt: string | null;
      provenance: string;
      assumptions: string[];
    }
  | { status: 'unavailable'; faceId: string; siteId: string; reason: string };

const DAY_MS = 86_400_000;
function dateDay(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
    ? time / DAY_MS
    : null;
}
function rateDay(value: string | null | undefined, fallback: number): number | null {
  if (value == null) return fallback;
  if (!Number.isFinite(Date.parse(value))) return null;
  return dateDay(value.slice(0, 10));
}
export function planningDays(window: PlanningWindow): number | null {
  const start = dateDay(window.startDate);
  const end = dateDay(window.endDate);
  return start !== null && end !== null && end > start ? end - start : null;
}
function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
function overlaps(card: PlanningRateCard, start: number, last: number): boolean {
  const from = rateDay(card.effectiveFrom, -Infinity);
  const to = rateDay(card.effectiveTo, Infinity);
  return from !== null && to !== null && from <= last && to >= start;
}

export type FaceFlightEligibility =
  { eligible: true; reason: null; interestOnly?: true } | { eligible: false; reason: string };

/** Physical and permit eligibility is independent of price policy. A face may
 * need a partner quote while still meeting the flight's booking requirements.
 * Research references may pass for planning interest only, never commercial
 * eligibility. This check does not establish availability or reserve inventory. */
export function faceFlightEligibility(
  site: Pick<PlanningSite, 'id' | 'format' | 'permitExpiresAt' | 'isResearchReference'>,
  face: PlanningFace,
  window: PlanningWindow,
): FaceFlightEligibility {
  if (planningDays(window) === null) {
    return { eligible: false, reason: 'Choose valid start and exclusive end dates.' };
  }
  if (face.siteId !== site.id) {
    return { eligible: false, reason: 'This face is not bookable.' };
  }
  if (site.isResearchReference) return { eligible: true, reason: null, interestOnly: true };
  if (!face.bookable) {
    return { eligible: false, reason: 'This face is not bookable.' };
  }
  const last = dateDay(window.endDate)! - 1;
  if (site.permitExpiresAt) {
    const permitEnd = rateDay(site.permitExpiresAt, Infinity);
    if (permitEnd === null || permitEnd < last) {
      return { eligible: false, reason: 'The recorded permit does not cover this flight.' };
    }
  }
  if (
    site.format === 'digital_led' &&
    ![
      face.pixelWidth,
      face.pixelHeight,
      face.spotLengthSeconds,
      face.loopLengthSeconds,
      face.spotsPerLoop,
    ].every(positive)
  ) {
    return { eligible: false, reason: 'Digital screen and loop specifications are incomplete.' };
  }
  return { eligible: true, reason: null };
}

function isRackRateCard(card: PlanningRateCard): boolean {
  const hasTargets = Array.isArray(card.targetOrgIds) && card.targetOrgIds.length > 0;
  return (!card.rateTier || card.rateTier === 'rack') && !card.agencyOrgId && !hasTargets;
}

function isAcceptedNegotiatedCard(card: PlanningRateCard): boolean {
  if (isRackRateCard(card)) return false;
  return !card.negotiationStatus || card.negotiationStatus === 'accepted';
}

function negotiatedCardMatchesOrgs(card: PlanningRateCard, orgIds: string[]): boolean {
  if (orgIds.length === 0) return true;
  if (card.agencyOrgId && orgIds.includes(card.agencyOrgId)) return true;
  if (Array.isArray(card.targetOrgIds) && card.targetOrgIds.some((id) => orgIds.includes(id))) {
    return true;
  }
  return false;
}

/** Indicative published media price, never a quote or booking guarantee.
 * Rack rate (`rateTier === 'rack'`, no target orgs) is the default baseline.
 * When one or more partner-accepted Negotiated Rate cards match the requesting
 * agency and/or client brand org, the best active negotiated rate is applied on
 * top of Rack Rate and returns exact Rack vs Negotiated savings. */
export function estimateFaceCost(
  site: PlanningSite,
  face: PlanningFace,
  window: PlanningWindow,
  requestedCurrency?: string,
  availability?: PlanningAvailability,
  targetOrgOrIds?: string | string[] | null,
): FaceCostEstimate {
  const targetIds = Array.isArray(targetOrgOrIds)
    ? targetOrgOrIds.filter((id): id is string => Boolean(id))
    : targetOrgOrIds
      ? [targetOrgOrIds]
      : [];

  const rackCards = site.rateCards.filter(isRackRateCard);
  const negotiatedCards = site.rateCards.filter(
    (card) => isAcceptedNegotiatedCard(card) && negotiatedCardMatchesOrgs(card, targetIds),
  );

  const rackEst = estimateFaceCostSingleTier(
    { ...site, rateCards: rackCards.length ? rackCards : site.rateCards.filter((c) => !c.negotiationStatus || c.negotiationStatus === 'accepted') },
    face,
    window,
    requestedCurrency,
    availability,
  );

  if (negotiatedCards.length > 0) {
    // Evaluate each matching accepted negotiated card and pick the best (lowest) rate for the buyer.
    let bestNeg: Extract<FaceCostEstimate, { status: 'ready' }> | null = null;
    for (const card of negotiatedCards) {
      const candidate = estimateFaceCostSingleTier(
        { ...site, rateCards: [card] },
        face,
        window,
        requestedCurrency,
        availability,
      );
      if (candidate.status === 'ready' && (!bestNeg || candidate.amount < bestNeg.amount)) {
        bestNeg = candidate;
      }
    }
    const negEst =
      bestNeg ??
      estimateFaceCostSingleTier(
        { ...site, rateCards: negotiatedCards },
        face,
        window,
        requestedCurrency,
        availability,
      );
    if (negEst.status === 'ready') {
      const rackAmount =
        rackEst.status === 'ready' && rackEst.currency === negEst.currency
          ? rackEst.amount
          : negEst.amount;
      const savingsAmount =
        rackAmount > negEst.amount ? Math.round((rackAmount - negEst.amount) * 100) / 100 : 0;
      const savingsPct =
        rackAmount > negEst.amount
          ? Math.round(((rackAmount - negEst.amount) / rackAmount) * 1000) / 10
          : 0;
      const matchedCard = negotiatedCards.find((c) => c.id === negEst.rateCardId);
      return {
        ...negEst,
        rateTier: 'agency_negotiated',
        rackAmount,
        rackRateCardId: rackEst.status === 'ready' ? rackEst.rateCardId : undefined,
        savingsAmount,
        savingsPct,
        rateNotes: matchedCard?.notes ?? null,
      };
    }
  }

  if (rackEst.status === 'ready') {
    return {
      ...rackEst,
      rateTier: 'rack',
      rackAmount: rackEst.amount,
      rackRateCardId: rackEst.rateCardId,
      savingsAmount: 0,
      savingsPct: 0,
    };
  }
  return rackEst;
}

function estimateFaceCostSingleTier(
  site: PlanningSite,
  face: PlanningFace,
  window: PlanningWindow,
  requestedCurrency?: string,
  availability?: PlanningAvailability,
): FaceCostEstimate {
  const missing = (reason: string): FaceCostEstimate => ({
    status: 'unavailable',
    siteId: site.id,
    faceId: face.id,
    reason,
  });
  const eligibility = faceFlightEligibility(site, face, window);
  if (!eligibility.eligible) return missing(eligibility.reason);
  if (eligibility.interestOnly)
    return missing(
      'Research interest only; a confirmed full-flight quote and commercial availability are unavailable.',
    );
  const days = planningDays(window)!;
  const start = dateDay(window.startDate)!;
  const last = dateDay(window.endDate)! - 1;
  const matchingWindow =
    availability?.window?.startDate === window.startDate &&
    availability.window.endDate === window.endDate;
  const availabilityStatus = matchingWindow ? availability!.status : 'unknown';
  if (availabilityStatus === 'unavailable')
    return missing('This face is unavailable for the selected flight.');
  if (
    requestedCurrency &&
    !PLANNING_CURRENCIES.some((currency) => currency === requestedCurrency)
  ) {
    return missing('Choose a supported currency.');
  }
  const scoped = site.rateCards.filter(
    (card) => card.siteId === site.id && (!card.faceId || card.faceId === face.id),
  );
  // Invalid override boundaries cannot safely establish the absence of an override.
  if (
    scoped.some(
      (card) =>
        card.faceId === face.id &&
        (rateDay(card.effectiveFrom, -Infinity) === null ||
          rateDay(card.effectiveTo, Infinity) === null),
    )
  )
    return missing('Face-specific rate dates are invalid; request a partner quote.');
  const overrides = scoped.filter((card) => card.faceId === face.id && overlaps(card, start, last));
  const candidates = (overrides.length ? overrides : scoped.filter((card) => !card.faceId)).filter(
    (card) => overlaps(card, start, last),
  );
  const currencies = [...new Set(candidates.map((card) => card.currency))];
  const currency = requestedCurrency ?? (currencies.length === 1 ? currencies[0] : undefined);
  if (!currency)
    return missing(
      currencies.length
        ? 'Choose a currency for this face.'
        : 'No published rate covers this flight.',
    );
  if (!PLANNING_CURRENCIES.some((supported) => supported === currency))
    return missing('The published currency is unsupported.');
  const cards = candidates
    .filter((card) => card.currency === currency)
    .sort(
      (a, b) =>
        rateDay(b.effectiveFrom, -Infinity)! - rateDay(a.effectiveFrom, -Infinity)! ||
        b.id.localeCompare(a.id),
    );
  const card = cards.find((candidate) => rateDay(candidate.effectiveFrom, -Infinity)! <= start);
  if (!card) return missing('No published rate covers the start of this flight.');
  if (
    rateDay(card.effectiveTo, Infinity)! < last ||
    cards.some((candidate) => rateDay(candidate.effectiveFrom, -Infinity)! > start)
  ) {
    return missing('This flight spans a rate change; request a partner quote.');
  }
  if (
    card.minBookingDays != null &&
    (!Number.isInteger(card.minBookingDays) || card.minBookingDays < 1)
  ) {
    return missing('The recorded minimum booking duration is invalid.');
  }
  if (card.minBookingDays != null && days < card.minBookingDays)
    return missing(`Minimum booking duration is ${card.minBookingDays} days.`);
  if (
    card.seasonalRules &&
    Object.keys(card.seasonalRules).length &&
    (!Array.isArray(card.seasonalRules.rules) || card.seasonalRules.rules.length > 0)
  )
    return missing('Seasonal pricing requires a partner quote.');
  // A corrupted non-positive rate must not silently become an alternative price.
  if (Object.values(card.rates).some((value) => value != null && !positive(value)))
    return missing('The published rate is invalid.');
  const basis = positive(card.rates.perDay)
    ? 'perDay'
    : positive(card.rates.perWeek) && days % 7 === 0
      ? 'perWeek'
      : null;
  if (!basis)
    return missing(
      positive(card.rates.perMonth)
        ? 'Monthly billing and proration policy is not recorded; request a partner quote.'
        : positive(card.rates.perWeek)
          ? 'Weekly-only pricing requires a whole number of 7-day weeks.'
          : 'No usable published price is recorded.',
    );
  const unitRate = card.rates[basis]!;
  const quantity = basis === 'perDay' ? days : days / 7;
  const amount = unitRate * quantity;
  if (!Number.isFinite(amount) || amount <= 0 || amount > Number.MAX_SAFE_INTEGER)
    return missing('The calculated media cost is outside the supported range.');
  return {
    status: 'ready',
    siteId: site.id,
    faceId: face.id,
    amount: Math.round(amount * 100) / 100,
    currency,
    days,
    window: { ...window },
    rateCardId: card.id,
    basis,
    unitRate,
    quantity,
    availability: availabilityStatus,
    availabilityCheckedAt: matchingWindow ? (availability?.checkedAt ?? null) : null,
    provenance: `Published ${card.faceId ? 'face' : 'site-default'} rate card ${card.id}; effective dates use UTC calendar days.`,
    assumptions: [
      basis === 'perDay'
        ? 'Daily rate × flight days; no monthly or weekly discount assumed.'
        : 'Weekly rate × complete 7-day weeks; no proration assumed.',
      'Media only; tax, production, installation and negotiated discounts are not recorded.',
      availabilityStatus === 'unknown'
        ? 'Face availability has not been checked for this flight.'
        : 'Availability is indicative; no reservation is created.',
    ],
  };
}

/** Currency choices must be usable for this face and flight, rather than merely
 * present somewhere in the site's rate history. Reuse the complete pricing
 * validation so face overrides, rate changes and minimum terms stay consistent. */
export function applicableFaceCurrencies(
  site: PlanningSite,
  face: PlanningFace,
  window: PlanningWindow,
): string[] {
  const currencies = [
    ...new Set(
      site.rateCards
        .filter((card) => card.siteId === site.id && (!card.faceId || card.faceId === face.id))
        .map((card) => card.currency),
    ),
  ];
  return currencies.filter(
    (currency) => estimateFaceCost(site, face, window, currency).status === 'ready',
  );
}

export interface PlanningBudget {
  amount: number;
  currency: string;
}
/** Currency totals stay separate. Partial priced selections never become a total quote. */
export function summarizeBudget(estimates: FaceCostEstimate[], budget?: PlanningBudget) {
  const totals: Record<string, number> = {};
  const seen = new Set<string>();
  const unique = estimates.filter((estimate) => {
    if (seen.has(estimate.faceId)) return false;
    seen.add(estimate.faceId);
    return true;
  });
  let pricedCount = 0;
  let uncheckedCount = 0;
  for (const estimate of unique) {
    if (estimate.status !== 'ready') continue;
    totals[estimate.currency] =
      Math.round(((totals[estimate.currency] ?? 0) + estimate.amount) * 100) / 100;
    pricedCount += 1;
    if (estimate.availability !== 'available') uncheckedCount += 1;
  }
  const unpricedCount = unique.length - pricedCount;
  const validBudget =
    budget &&
    Number.isFinite(budget.amount) &&
    budget.amount >= 0 &&
    PLANNING_CURRENCIES.some((currency) => currency === budget.currency);
  const allSameCurrency =
    validBudget && Object.keys(totals).every((currency) => currency === budget.currency);
  const knownSubtotal = validBudget ? (totals[budget.currency] ?? 0) : null;
  const complete = unique.length > 0 && unpricedCount === 0 && uncheckedCount === 0;
  const fit: 'within' | 'over' | 'unknown' =
    validBudget && allSameCurrency && complete
      ? knownSubtotal! <= budget.amount
        ? 'within'
        : 'over'
      : 'unknown';
  return {
    totals,
    selectedCount: unique.length,
    pricedCount,
    unpricedCount,
    uncheckedCount,
    fit,
    remaining: fit === 'unknown' ? null : budget!.amount - knownSubtotal!,
    assumptions: [
      'Published media estimates only.',
      'Currencies are not converted without an approved FX snapshot.',
      'Availability checks do not reserve inventory.',
    ],
  };
}

export function straightLineDistanceKm(
  from: PlanningGeoPoint,
  to: PlanningGeoPoint,
): number | null {
  const { latitude: fromLatitude, longitude: fromLongitude } = from;
  const { latitude: toLatitude, longitude: toLongitude } = to;
  if (
    typeof fromLatitude !== 'number' ||
    typeof fromLongitude !== 'number' ||
    typeof toLatitude !== 'number' ||
    typeof toLongitude !== 'number' ||
    ![fromLatitude, fromLongitude, toLatitude, toLongitude].every(Number.isFinite) ||
    Math.abs(fromLatitude) > 90 ||
    Math.abs(toLatitude) > 90 ||
    Math.abs(fromLongitude) > 180 ||
    Math.abs(toLongitude) > 180
  )
    return null;
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const a =
    Math.sin(rad(toLatitude - fromLatitude) / 2) ** 2 +
    Math.cos(rad(fromLatitude)) *
      Math.cos(rad(toLatitude)) *
      Math.sin(rad(toLongitude - fromLongitude) / 2) ** 2;
  return (
    6371.0088 *
    2 *
    Math.atan2(Math.sqrt(Math.max(0, Math.min(1, a))), Math.sqrt(Math.max(0, 1 - a)))
  );
}
export interface PlanningDistanceSite extends PlanningGeoPoint {
  id: string;
  isResearchReference?: boolean;
  researchProvenance?: { siteSourceUrl?: string } | null;
}
export function selectionDistances(sites: PlanningDistanceSite[]) {
  const unique = [...new Map(sites.map((site) => [site.id, site])).values()];
  return unique.flatMap((from, index) =>
    unique.slice(index + 1).map((to) => {
      const research = from.isResearchReference === true || to.isResearchReference === true;
      const distance = straightLineDistanceKm(from, to);
      return {
        fromSiteId: from.id,
        toSiteId: to.id,
        value: research && distance !== null ? Math.round(distance * 10) / 10 : distance,
        unit: 'km' as const,
        method: 'Haversine great-circle distance; mean Earth radius 6,371.0088 km.',
        provenance: research
          ? 'Operator-published WGS84 points; not field verified; positional accuracy unknown.'
          : 'Registered site coordinates (WGS84).',
        assumptions: [
          'Straight-line distance; road routes and travel time are not calculated.',
          ...(research
            ? [
                'Approximate point-to-point distance only; unsuitable for exact location scoring or geofence eligibility.',
              ]
            : []),
        ],
        ...(research
          ? {
              researchReference: true as const,
              eligibleExactScoring: false as const,
              sourceUrls: [
                ...new Set(
                  [from, to]
                    .filter((site) => site.isResearchReference)
                    .map((site) => site.researchProvenance?.siteSourceUrl)
                    .filter(
                      (value): value is string => typeof value === 'string' && Boolean(value),
                    ),
                ),
              ],
            }
          : {}),
      };
    }),
  );
}

export interface GrossOtsEstimate {
  status: 'unavailable';
  value: null;
  unit: 'gross estimated impressions';
  window: PlanningWindow;
  reach: null;
  reason: string;
  provenance: string[];
  assumptions: string[];
}
/** Current production contracts contain finite traffic observations and residential
 * population, but no validated audience conversion/visibility model. Do not turn a
 * short count or a partner's 0–100 visibility score into daily audience impressions. */
export function estimateGrossOts(
  window: PlanningWindow,
  metadata: PlanningMetadata[] = [],
  context?: PlanningTrafficContext | null,
  now = Date.now(),
): GrossOtsEstimate {
  const eligible = metadata.filter(
    (record) =>
      record.dataClass === 'production' &&
      ['field_verified', 'third_party'].includes(record.verification ?? '') &&
      Boolean(record.source?.trim() && record.method?.trim()) &&
      Number.isFinite(Date.parse(record.collectedAt ?? '')) &&
      Date.parse(record.collectedAt!) <= now &&
      Number.isFinite(Date.parse(record.expiresAt ?? '')) &&
      Date.parse(record.expiresAt!) > now,
  );
  const observedTraffic =
    context?.dataClass === 'production' &&
    context.traffic.status === 'available' &&
    context.traffic.provenance &&
    context.traffic.value?.length;
  const reason =
    planningDays(window) === null
      ? 'Choose valid start and exclusive end dates.'
      : observedTraffic
        ? 'Observed traffic counts have no validated audience conversion and visibility model for this flight.'
        : eligible.some((record) => record.dimension === 'traffic')
          ? 'Production traffic metadata has no validated audience conversion and visibility model.'
          : 'Validated, current production traffic and an approved OTS model are unavailable.';
  return {
    status: 'unavailable',
    value: null,
    unit: 'gross estimated impressions',
    window: { ...window },
    reach: null,
    reason,
    provenance: eligible
      .filter((record) => record.dimension === 'traffic' || record.dimension === 'visibility')
      .map((record) => `${record.source}; ${record.method}; record ${record.id}`),
    assumptions: [
      'Residential population is context; it is not added to traffic or impressions.',
      'Traffic observations are not extrapolated into AADT or campaign exposure.',
      'Gross impressions count repeat opportunities. Deduplicated reach requires a separate audience model.',
      'Demo, stale, unverified and incomplete-provenance metadata are excluded from model inputs.',
    ],
  };
}
export function summarizeGrossOts(estimates: GrossOtsEstimate[]) {
  return {
    status: 'unavailable' as const,
    value: null,
    unit: 'gross estimated impressions' as const,
    reach: null,
    excludedCount: estimates.length,
    reason:
      'A plan OTS total requires validated flight estimates for every selected face; deduplicated reach is unavailable.',
  };
}

export interface ResearchPriceSite {
  id?: string;
  siteId?: string;
  isResearchReference?: boolean;
  researchProvenance?: {
    askingPrice?: {
      amount: number;
      currency: string;
      period: 'month';
      qualification: 'published_indicative';
      sourceUrl: string;
      accessedAt: string;
    };
  } | null;
}
/** One source price per physical reference, never a slot or a confirmed quote. */
export function summarizeResearchPrices(
  sites: readonly ResearchPriceSite[],
  window?: PlanningWindow | null,
  budget?: PlanningBudget | null,
) {
  const mixedSelection = sites.some((site) => site.isResearchReference !== true);
  const selected = new Map<string, ResearchPriceSite>();
  for (const site of sites) {
    const id = site.siteId ?? site.id;
    if (site.isResearchReference && id) selected.set(id, site);
  }
  const totals: Record<string, number> = {};
  const sources: {
    siteId: string;
    amount: number;
    currency: string;
    sourceUrl: string;
    accessedAt: string;
  }[] = [];
  for (const [siteId, site] of selected) {
    const price = site.researchProvenance?.askingPrice;
    if (
      !price ||
      price.period !== 'month' ||
      price.qualification !== 'published_indicative' ||
      !Number.isFinite(price.amount) ||
      price.amount <= 0 ||
      !PLANNING_CURRENCIES.some((currency) => currency === price.currency) ||
      !price.sourceUrl ||
      !Number.isFinite(Date.parse(price.accessedAt))
    )
      continue;
    totals[price.currency] = Math.round(((totals[price.currency] ?? 0) + price.amount) * 100) / 100;
    sources.push({
      siteId,
      amount: price.amount,
      currency: price.currency,
      sourceUrl: price.sourceUrl,
      accessedAt: price.accessedAt,
    });
  }
  let windowComparable = false;
  if (window && planningDays(window) !== null && /^\d{4}-\d{2}-01$/.test(window.startDate)) {
    const start = new Date(`${window.startDate}T00:00:00Z`);
    start.setUTCMonth(start.getUTCMonth() + 1);
    windowComparable = start.toISOString().slice(0, 10) === window.endDate;
  }
  const complete = selected.size > 0 && sources.length === selected.size;
  const sameCurrency =
    budget &&
    PLANNING_CURRENCIES.some((currency) => currency === budget.currency) &&
    Object.keys(totals).every((currency) => currency === budget.currency);
  const difference =
    budget &&
    Number.isFinite(budget.amount) &&
    budget.amount >= 0 &&
    sameCurrency &&
    complete &&
    !mixedSelection &&
    windowComparable
      ? Math.round((budget.amount - (totals[budget.currency] ?? 0)) * 100) / 100
      : null;
  return {
    totals,
    referenceCount: selected.size,
    pricedCount: sources.length,
    unpricedCount: selected.size - sources.length,
    period: 'month' as const,
    windowComparable,
    unquotedReserve: difference !== null && difference >= 0 ? difference : null,
    confirmedBudgetFit: false as const,
    sources,
    assumptions: [
      'Published indicative monthly asking prices; one price per researched display, not a confirmed flight quote or slot price.',
      'No daily proration or currency conversion. Comparison requires one whole calendar month; other flights need an operator quote.',
      'An unquoted reserve is budget less the preliminary asking-price subtotal; it does not estimate taxes, production or other unknown charges and does not guarantee all-in budget fit.',
      'Availability, LED slot duration/share, permits and operator approval remain unconfirmed.',
    ],
  };
}

/** Strip space-family group separators (regular, NBSP, narrow NBSP, apostrophe). */
function withoutGrouping(raw: string): string {
  return raw
    .trim()
    .replace(/[\u00A0\u202F\u2009']/g, '')
    .replace(/ /g, '');
}

/**
 * Parse a money amount. Spaces (and NBSP/apostrophes) are thousands grouping;
 * a comma or point followed by at most two digits is a decimal separator.
 * Ambiguous patterns — a separator followed by three digits ('6,000',
 * '6.000'), or both separators present — are rejected, not reinterpreted.
 */
export function parsePlanningAmount(raw: string): number | null {
  const s = withoutGrouping(raw);
  if (!s) return null;
  if (s.includes('.') && s.includes(',')) return null;
  if (s.includes(',')) {
    if (!/^\d+(,\d{1,2})?$/.test(s)) return null; // '6,000' → ambiguous
    const value = Number(s.replace(',', '.'));
    return Number.isFinite(value) ? value : null;
  }
  if (s.includes('.')) {
    if (!/^\d+(\.\d{1,2})?$/.test(s)) return null; // '6.000' → ambiguous
    const value = Number(s);
    return Number.isFinite(value) ? value : null;
  }
  if (!/^\d+$/.test(s)) return null; // signs, letters, stray symbols → invalid
  const value = Number(s);
  return Number.isFinite(value) ? value : null;
}

type StudyBasisInput = Pick<
  PlanningStudyInput,
  | 'countryCode'
  | 'center'
  | 'radiusKm'
  | 'timeZone'
  | 'flight'
  | 'dayparts'
  | 'sampling'
  | 'target'
  | 'secondaryTarget'
>;
const targetBasis = (target: PlanningStudyTarget) => [
  [...(target.locations ?? [])].sort((a, b) => a - b),
  [...(target.travelPurposes ?? [])].sort(),
  [...(target.ageBands ?? [])].sort(),
  target.sex ?? null,
  [...(target.sec?.groups ?? [])].sort(),
  Boolean(target.household?.parentsOfSchoolChildren),
  target.household?.parentsOfSchoolChildren?.childAgeMin ?? null,
  target.household?.parentsOfSchoolChildren?.childAgeMax ?? null,
  target.household?.parentsOfSchoolChildren?.schoolLocation?.scope ?? null,
  target.household?.economicDescription ?? null,
  [...(target.unsupportedCriteria ?? [])].sort(),
];
/** JSONB may reorder objects. Only these semantic values determine whether retained journeys apply. */
export function planningStudyBasis(input: StudyBasisInput): string {
  const sampling = input.sampling ?? { mode: 'recommended' };
  const referencePairs = sampling.referencePairs ?? 72;
  return JSON.stringify([
    input.countryCode,
    input.center.latitude,
    input.center.longitude,
    input.radiusKm,
    input.timeZone,
    input.flight.startDate,
    input.flight.endDate,
    input.dayparts
      .map((part) => [part.id, part.localHour, part.dayType ?? 'all'])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    sampling.mode,
    sampling.mode === 'recommended'
      ? Math.min(sampling.directedPairs ?? 34, referencePairs)
      : (sampling.directedPairs ?? 34),
    referencePairs,
    targetBasis(input.target),
    input.secondaryTarget ? targetBasis(input.secondaryTarget) : null,
  ]);
}
