import { normalizePlanningJourney } from './planning-journey';
import { normalizePlanningModelControls } from './planning-model-controls';
import { normalizeCommercialConfig } from './plan-commercial';
import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type {
  AgencyPlanningDraftV1,
  AudiencePlanPreferences,
  PlanCommercialConfig,
  PlanningFitPreferences,
  PlanningModelControls,
} from '@abonten/contracts/planning-draft';
import type {
  PlanningLocationAllocation,
  PlanningLocationRef,
} from '@abonten/contracts/planning-study';
import { PLANNING_CURRENCIES, planningDays } from './planning-math';

const invalid = () => new BadRequestException('Invalid personal planning draft.');
function object(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const result = value as Record<string, unknown>;
  if (Object.keys(result).some((key) => !keys.includes(key))) throw invalid();
  return result;
}
function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit || value.includes('\u0000'))
    throw invalid();
  return value;
}
function currency(value: unknown): string {
  if (typeof value !== 'string' || !(PLANNING_CURRENCIES as readonly string[]).includes(value))
    throw invalid();
  return value;
}
export function normalizeFitPreferences(value: unknown): PlanningFitPreferences {
  const input = object(value, [
    'version',
    'targetAreas',
    'targetCorridors',
    'audienceTags',
    'approachDirection',
    'daypart',
    'goal',
  ]);
  if (input.version !== 1) throw invalid();
  const result: PlanningFitPreferences = { version: 1 };
  for (const key of ['targetAreas', 'targetCorridors', 'audienceTags'] as const) {
    if (input[key] === undefined) continue;
    if (!Array.isArray(input[key]) || input[key].length > 8) throw invalid();
    const values = input[key].map((value) => text(value, 80).trim());
    if (
      values.some((value) => !value) ||
      new Set(values.map((value) => value.toLocaleLowerCase('en'))).size !== values.length
    )
      throw invalid();
    result[key] = values;
  }
  if (input.approachDirection !== undefined) {
    if (!['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'].includes(String(input.approachDirection)))
      throw invalid();
    result.approachDirection =
      input.approachDirection as PlanningFitPreferences['approachDirection'];
  }
  if (input.daypart !== undefined) {
    if (!['any', 'day', 'night'].includes(String(input.daypart))) throw invalid();
    result.daypart = input.daypart as PlanningFitPreferences['daypart'];
  }
  if (input.goal !== undefined) {
    if (!['balanced', 'coverage', 'value'].includes(String(input.goal))) throw invalid();
    result.goal = input.goal as PlanningFitPreferences['goal'];
  }
  return result;
}
function normalizeAudiencePlan(value: unknown): AudiencePlanPreferences {
  const input = object(value, [
    'objective',
    'reachWeight',
    'targetAudience',
    'minimumOpportunities',
  ]);
  const { objective } = input;
  const minimumOpportunities = text(input.minimumOpportunities, 1000).trim();
  if (
    (objective !== 'reach' &&
      objective !== 'frequency' &&
      objective !== 'reach_and_frequency') ||
    !/^[1-9]\d*$/.test(minimumOpportunities)
  )
    throw invalid();
  let reachWeight: number | undefined;
  if (input.reachWeight !== undefined) {
    if (
      typeof input.reachWeight !== 'number' ||
      !Number.isFinite(input.reachWeight) ||
      input.reachWeight < 0.1 ||
      input.reachWeight > 0.9
    )
      throw invalid();
    reachWeight = input.reachWeight;
  }
  return {
    objective,
    ...(reachWeight !== undefined ? { reachWeight } : {}),
    targetAudience: text(input.targetAudience, 160).trim(),
    minimumOpportunities,
  };
}
function normalizeTargetLocations(value: unknown): PlanningLocationRef[] {
  if (!Array.isArray(value) || value.length > 16) throw invalid();
  const seen = new Set<string>();
  return value.map((item) => {
    const row = object(item, ['id', 'kind', 'countryCode', 'name', 'parentName', 'center', 'bbox']);
    const id = text(row.id, 120).trim();
    if (!id || seen.has(id)) throw invalid();
    seen.add(id);
    const kind = row.kind;
    if (kind !== 'country' && kind !== 'adm1' && kind !== 'adm2' && kind !== 'market')
      throw invalid();
    const countryCode = text(row.countryCode, 8).trim().toUpperCase();
    const name = text(row.name, 140).trim();
    if (!countryCode || !name) throw invalid();
    const c = object(row.center, ['latitude', 'longitude']);
    if (
      typeof c.latitude !== 'number' ||
      !Number.isFinite(c.latitude) ||
      c.latitude < -85 ||
      c.latitude > 85 ||
      typeof c.longitude !== 'number' ||
      !Number.isFinite(c.longitude) ||
      c.longitude < -180 ||
      c.longitude > 180
    )
      throw invalid();
    let bbox: [number, number, number, number] | undefined;
    if (row.bbox !== undefined) {
      if (
        !Array.isArray(row.bbox) ||
        row.bbox.length !== 4 ||
        row.bbox.some((v) => typeof v !== 'number' || !Number.isFinite(v))
      )
        throw invalid();
      bbox = row.bbox as [number, number, number, number];
    }
    return {
      id,
      kind,
      countryCode,
      name,
      ...(row.parentName !== undefined ? { parentName: text(row.parentName, 140).trim() } : {}),
      center: { latitude: c.latitude, longitude: c.longitude },
      ...(bbox ? { bbox } : {}),
    };
  });
}
function normalizeBudgetSplits(value: unknown): PlanningLocationAllocation[] {
  if (!Array.isArray(value) || value.length > 16) throw invalid();
  const seen = new Set<string>();
  return value.map((item) => {
    const row = object(item, ['locationId', 'mode', 'value', 'locked']);
    const locationId = text(row.locationId, 120).trim();
    if (!locationId || seen.has(locationId)) throw invalid();
    seen.add(locationId);
    const mode = row.mode;
    if (mode !== 'auto' && mode !== 'percent' && mode !== 'amount') throw invalid();
    let numVal: number | undefined;
    if (row.value !== undefined) {
      if (typeof row.value !== 'number' || !Number.isFinite(row.value) || row.value < 0)
        throw invalid();
      if (mode === 'percent' && row.value > 100) throw invalid();
      if (mode === 'amount' && row.value > 1e12) throw invalid();
      numVal = row.value;
    }
    if (row.locked !== undefined && typeof row.locked !== 'boolean') throw invalid();
    return {
      locationId,
      mode,
      ...(numVal !== undefined ? { value: numVal } : {}),
      ...(row.locked !== undefined ? { locked: row.locked } : {}),
    };
  });
}
function normalizeModelControls(value: unknown): PlanningModelControls {
  try {
    return normalizePlanningModelControls(value);
  } catch {
    throw invalid();
  }
}
function normalizeJourney(value: unknown) {
  try {
    return normalizePlanningJourney(value);
  } catch {
    throw invalid();
  }
}
function normalizeCommercial(value: unknown): PlanCommercialConfig {
  try {
    return normalizeCommercialConfig(value);
  } catch {
    throw invalid();
  }
}
export function normalizePlanningDraft(value: unknown): AgencyPlanningDraftV1 {
  const input = object(value, [
    'version',
    'briefDerivedContext',
    'planning',
    'fitPreferences',
    'audiencePlan',
    'modelControls',
    'commercial',
    'scoringVersion',
    'window',
    'country',
    'targetLocations',
    'budgetSplits',
    'query',
    'format',
    'budget',
    'currency',
    'faces',
  ]);
  if (input.version !== 1 || !Array.isArray(input.faces) || input.faces.length > 100)
    throw invalid();
  const rawWindow = object(input.window, ['startDate', 'endDate']);
  const window = { startDate: text(rawWindow.startDate, 10), endDate: text(rawWindow.endDate, 10) };
  if (planningDays(window) === null) throw invalid();
  const ids = new Set<string>();
  const faces = input.faces.map((value: unknown) => {
    const face = object(value, ['siteId', 'faceId', 'pricingCurrency']);
    if (
      typeof face.siteId !== 'string' ||
      !isUUID(face.siteId) ||
      typeof face.faceId !== 'string' ||
      !isUUID(face.faceId)
    )
      throw invalid();
    const siteId = face.siteId.toLowerCase(),
      faceId = face.faceId.toLowerCase();
    if (ids.has(faceId)) throw invalid();
    ids.add(faceId);
    return {
      siteId,
      faceId,
      ...(face.pricingCurrency === undefined
        ? {}
        : { pricingCurrency: currency(face.pricingCurrency) }),
    };
  });
  return {
    version: 1,
    ...(input.planning === undefined ? {} : { planning: normalizeJourney(input.planning) }),
    ...(input.briefDerivedContext === true ? { briefDerivedContext: true as const } : {}),
    ...(input.fitPreferences === undefined
      ? {}
      : { fitPreferences: normalizeFitPreferences(input.fitPreferences) }),
    ...(input.audiencePlan === undefined
      ? {}
      : { audiencePlan: normalizeAudiencePlan(input.audiencePlan) }),
    ...(input.modelControls === undefined
      ? {}
      : { modelControls: normalizeModelControls(input.modelControls) }),
    ...(input.commercial === undefined
      ? {}
      : { commercial: normalizeCommercial(input.commercial) }),
    ...(input.scoringVersion === undefined
      ? {}
      : { scoringVersion: text(input.scoringVersion, 64) }),
    window,
    country: text(input.country, 80),
    ...(input.targetLocations === undefined
      ? {}
      : { targetLocations: normalizeTargetLocations(input.targetLocations) }),
    ...(input.budgetSplits === undefined
      ? {}
      : { budgetSplits: normalizeBudgetSplits(input.budgetSplits) }),
    query: text(input.query, 200),
    format: text(input.format, 40),
    budget: text(input.budget, 40),
    currency: currency(input.currency),
    faces,
  };
}
export function normalizeDraftWrite(value: unknown, mode: 'create' | 'update') {
  const input = object(value, [
    'name',
    'draft',
    mode === 'create' ? 'clientRequestId' : 'revision',
  ]);
  const name = text(input.name, 80).trim();
  if (!name) throw invalid();
  const draft = normalizePlanningDraft(input.draft);
  if (mode === 'create') {
    if (typeof input.clientRequestId !== 'string' || !isUUID(input.clientRequestId, '4'))
      throw invalid();
    return {
      name,
      draft,
      clientRequestId: input.clientRequestId.toLowerCase(),
      revision: undefined,
    };
  }
  if (
    !Number.isInteger(input.revision) ||
    Number(input.revision) < 1 ||
    Number(input.revision) >= 2147483647
  )
    throw invalid();
  return { name, draft, revision: Number(input.revision), clientRequestId: undefined };
}
