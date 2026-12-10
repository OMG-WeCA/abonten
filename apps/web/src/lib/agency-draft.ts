import { normalizePlanningModelControls } from '../../../api/src/planning/planning-model-controls';
import { normalizePlanningJourney } from '../../../api/src/planning/planning-journey';
import { normalizeCommercialConfig } from '../../../api/src/planning/plan-commercial';
export { PARENT_EXCLUSION_REQUIREMENT } from '../../../api/src/planning/planning-journey';
import type {
  PlanningJourneyContext,
  PlanningLocationAllocation,
  PlanningLocationRef,
} from '@abonten/contracts/planning-study';
import type {
  AudiencePlanPreferences,
  PlanCommercialConfig,
  PlanningFitPreferences,
  PlanningModelControls,
} from '@abonten/contracts/planning-draft';
import { parsePlanningFitPreferences } from './planning-fit-preferences';
import {
  faceFlightEligibility,
  planningDays,
  PLANNING_CURRENCIES,
  summarizeBudget,
  type FaceCostEstimate,
  type PlanningBudget,
  type PlanningAvailability,
  type PlanningWindow,
} from './agency-planning';
import type { SiteDetail, SiteFace } from './sites-api';

/** A shortlist expresses interest only. Unknown commercial facts must not become
 * a reservation, confirmed availability or a complete budget estimate. */
export function draftFaceEligibility(
  site: Pick<SiteDetail, 'id' | 'status' | 'format' | 'permitExpiresAt' | 'isResearchReference'>,
  face: SiteFace | undefined,
  window: PlanningWindow,
  availability: PlanningAvailability,
) {
  if (site.status !== 'listed' || !face)
    return { eligible: false, reason: 'This listed face is no longer available.' };
  const eligibility = faceFlightEligibility(site, face, window);
  if (!eligibility.eligible) return eligibility;
  const matching =
    availability.window?.startDate === window.startDate &&
    availability.window.endDate === window.endDate;
  return matching && availability.status === 'unavailable'
    ? { eligible: false, reason: 'This face is unavailable for the selected flight.' }
    : eligibility;
}

export interface AgencyDraftFace {
  siteId: string;
  faceId: string;
  pricingCurrency?: string;
}
/** Preserve loaded subtotals while every unresolved stored face contributes an
 * unknown estimate. A partial restore cannot claim the whole draft fits. */
export function summarizeDraftBudget(
  estimates: FaceCostEstimate[],
  unresolved: readonly AgencyDraftFace[],
  budget?: PlanningBudget,
) {
  return summarizeBudget(
    [
      ...estimates,
      ...unresolved.map((face): FaceCostEstimate => ({
        status: 'unavailable',
        siteId: face.siteId,
        faceId: face.faceId,
        reason: 'Fresh board facts have not been loaded for this draft face.',
      })),
    ],
    budget,
  );
}
export interface AgencyDraft {
  version: 1;
  planning?: PlanningJourneyContext;
  fitPreferences?: PlanningFitPreferences;
  audiencePlan?: AudiencePlanPreferences;
  modelControls?: PlanningModelControls;
  commercial?: PlanCommercialConfig;
  scoringVersion?: string;
  window: PlanningWindow;
  country: string;
  targetLocations?: PlanningLocationRef[];
  budgetSplits?: PlanningLocationAllocation[];
  query: string;
  format: string;
  budget: string;
  currency: string;
  faces: AgencyDraftFace[];
  /** Local provenance flag only; never stores document content or sharing consent. */
  briefDerivedContext?: true;
}
const PREFIX = 'abonten.agency-draft.v1.';
const MAX_BYTES = 40_000;
export const MAX_DRAFT_FACES = 100;
const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const currency = (value: unknown): value is string =>
  typeof value === 'string' && PLANNING_CURRENCIES.some((code) => code === value);
const bounded = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;
export function readModelControls(value: unknown): PlanningModelControls | null {
  try {
    return normalizePlanningModelControls(value);
  } catch {
    return null;
  }
}
export function readCommercialConfig(value: unknown): PlanCommercialConfig | null {
  try {
    return normalizeCommercialConfig(value);
  } catch {
    return null;
  }
}
function readAudiencePlan(value: unknown): AudiencePlanPreferences | null {
  if (!value || typeof value !== 'object') return null;
  const { objective, reachWeight, targetAudience, minimumOpportunities } = value as Record<
    string,
    unknown
  >;
  if (
    (objective !== 'reach' &&
      objective !== 'frequency' &&
      objective !== 'reach_and_frequency') ||
    !bounded(targetAudience, 160) ||
    targetAudience.includes('\u0000') ||
    !bounded(minimumOpportunities, 1000) ||
    !/^[1-9]\d*$/.test(minimumOpportunities.trim())
  )
    return null;
  if (
    reachWeight !== undefined &&
    (typeof reachWeight !== 'number' ||
      !Number.isFinite(reachWeight) ||
      reachWeight < 0.1 ||
      reachWeight > 0.9)
  )
    return null;
  return {
    objective,
    ...(reachWeight !== undefined ? { reachWeight } : {}),
    targetAudience: targetAudience.trim(),
    minimumOpportunities: minimumOpportunities.trim(),
  };
}
function readTargetLocations(value: unknown): PlanningLocationRef[] | null {
  if (!Array.isArray(value) || value.length > 16) return null;
  const seen = new Set<string>();
  const out: PlanningLocationRef[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const r = item as Record<string, unknown>;
    if (
      !bounded(r.id, 120) ||
      !r.id.trim() ||
      seen.has(r.id) ||
      (r.kind !== 'country' && r.kind !== 'adm1' && r.kind !== 'adm2' && r.kind !== 'market') ||
      !bounded(r.countryCode, 8) ||
      !bounded(r.name, 140) ||
      !r.center ||
      typeof r.center !== 'object'
    )
      return null;
    const c = r.center as Record<string, unknown>;
    if (typeof c.latitude !== 'number' || typeof c.longitude !== 'number') return null;
    seen.add(r.id);
    out.push({
      id: r.id,
      kind: r.kind,
      countryCode: r.countryCode,
      name: r.name,
      ...(typeof r.parentName === 'string' && bounded(r.parentName, 140)
        ? { parentName: r.parentName }
        : {}),
      center: { latitude: c.latitude, longitude: c.longitude },
      ...(Array.isArray(r.bbox) &&
      r.bbox.length === 4 &&
      r.bbox.every((v) => typeof v === 'number' && Number.isFinite(v))
        ? { bbox: r.bbox as [number, number, number, number] }
        : {}),
    });
  }
  return out;
}
function readBudgetSplits(value: unknown): PlanningLocationAllocation[] | null {
  if (!Array.isArray(value) || value.length > 16) return null;
  const seen = new Set<string>();
  const out: PlanningLocationAllocation[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') return null;
    const r = item as Record<string, unknown>;
    if (
      !bounded(r.locationId, 120) ||
      !r.locationId.trim() ||
      seen.has(r.locationId) ||
      (r.mode !== 'auto' && r.mode !== 'percent' && r.mode !== 'amount')
    )
      return null;
    if (r.value !== undefined && (typeof r.value !== 'number' || !Number.isFinite(r.value) || r.value < 0))
      return null;
    seen.add(r.locationId);
    out.push({
      locationId: r.locationId,
      mode: r.mode,
      ...(typeof r.value === 'number' ? { value: r.value } : {}),
      ...(typeof r.locked === 'boolean' ? { locked: r.locked } : {}),
    });
  }
  return out;
}
function key(userId: string, orgId: string): string | null {
  return id(userId) && id(orgId) ? `${PREFIX}${userId}.${orgId}` : null;
}
/** Reconstruct an allowlisted shape, never spreading stored untrusted objects. */
export function parseAgencyDraft(raw: string | null): AgencyDraft | null {
  if (!raw || raw.length > MAX_BYTES) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const row = value as Record<string, unknown>;
    const planning =
      row.planning === undefined ? undefined : normalizePlanningJourney(row.planning);
    const dates = row.window as PlanningWindow | undefined;
    if (
      row.version !== 1 ||
      !dates ||
      planningDays(dates) === null ||
      !bounded(row.country, 80) ||
      !bounded(row.query, 200) ||
      !bounded(row.format, 40) ||
      !bounded(row.budget, 40) ||
      !currency(row.currency) ||
      !Array.isArray(row.faces) ||
      row.faces.length > MAX_DRAFT_FACES
    )
      return null;
    const fitPreferences =
      row.fitPreferences === undefined
        ? undefined
        : parsePlanningFitPreferences(row.fitPreferences);
    const audiencePlan =
      row.audiencePlan === undefined ? undefined : readAudiencePlan(row.audiencePlan);
    const modelControls =
      row.modelControls === undefined ? undefined : readModelControls(row.modelControls);
    const commercial =
      row.commercial === undefined ? undefined : readCommercialConfig(row.commercial);
    const targetLocations =
      row.targetLocations === undefined ? undefined : readTargetLocations(row.targetLocations);
    const budgetSplits =
      row.budgetSplits === undefined ? undefined : readBudgetSplits(row.budgetSplits);
    if (
      fitPreferences === null ||
      audiencePlan === null ||
      modelControls === null ||
      commercial === null ||
      targetLocations === null ||
      budgetSplits === null ||
      (row.scoringVersion !== undefined && !bounded(row.scoringVersion, 64))
    )
      return null;
    const faces: AgencyDraftFace[] = [];
    const seen = new Set<string>();
    for (const input of row.faces) {
      if (!input || typeof input !== 'object') return null;
      const face = input as Record<string, unknown>;
      if (
        !id(face.siteId) ||
        !id(face.faceId) ||
        (face.pricingCurrency !== undefined && !currency(face.pricingCurrency))
      )
        return null;
      if (seen.has(face.faceId)) continue;
      seen.add(face.faceId);
      faces.push({
        siteId: face.siteId,
        faceId: face.faceId,
        ...(face.pricingCurrency ? { pricingCurrency: face.pricingCurrency as string } : {}),
      });
    }
    return {
      version: 1,
      window: { startDate: dates.startDate, endDate: dates.endDate },
      country: row.country,
      ...(targetLocations ? { targetLocations } : {}),
      ...(budgetSplits ? { budgetSplits } : {}),
      query: row.query,
      format: row.format,
      budget: row.budget,
      currency: row.currency,
      faces,
      ...(planning ? { planning } : {}),
      ...(fitPreferences ? { fitPreferences } : {}),
      ...(audiencePlan ? { audiencePlan } : {}),
      ...(modelControls ? { modelControls } : {}),
      ...(commercial ? { commercial } : {}),
      ...(typeof row.scoringVersion === 'string' ? { scoringVersion: row.scoringVersion } : {}),
      ...(row.briefDerivedContext === true ? { briefDerivedContext: true as const } : {}),
    };
  } catch {
    return null;
  }
}
export function loadAgencyDraft(userId: string, orgId: string): AgencyDraft | null {
  try {
    const storageKey = key(userId, orgId);
    return storageKey ? parseAgencyDraft(sessionStorage.getItem(storageKey)) : null;
  } catch {
    return null;
  }
}
export function saveAgencyDraft(userId: string, orgId: string, draft: AgencyDraft): boolean {
  try {
    const storageKey = key(userId, orgId);
    const safe = parseAgencyDraft(JSON.stringify(draft));
    if (!storageKey || !safe) return false;
    sessionStorage.setItem(storageKey, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}
/** Called at the authentication boundary, including signout outside the dashboard.
 * No tokens, brief content, model replies or full inventory are stored here. */
export function clearAgencyDrafts(): void {
  try {
    const keys: string[] = [];
    for (let index = 0; index < sessionStorage.length; index++) {
      const storageKey = sessionStorage.key(index);
      if (storageKey?.startsWith(PREFIX)) keys.push(storageKey);
    }
    for (const storageKey of keys) sessionStorage.removeItem(storageKey);
  } catch {
    /* Storage denial must not prevent logout. */
  }
}
