import type { FacePlanningProfile } from '@abonten/contracts/planning-profile';
export type { FacePlanningProfile } from '@abonten/contracts/planning-profile';
import type { ResearchProvenance } from '../../../api/src/common/research-inventory';
// Typed client for the inventory API (apps/api/src/inventory). All calls carry the
// tenant context via the X-Org-Id header, matching the controller's orgContext().
import { apiJson, apiUrl, ApiError } from './api';

export type SiteStatus =
  'draft' | 'pending_review' | 'approved' | 'listed' | 'rejected' | 'suspended' | 'decommissioned';

export interface GeoPoint {
  longitude: number;
  latitude: number;
}

export interface SiteSummary {
  isResearchReference?: boolean;
  ownershipKind?: 'agency_curated_reference';
  researchProvenance?: ResearchProvenance | null;
  isDemo?: boolean;
  commerciallyBookable?: boolean;
  demoProvenance?: string;
  id: string;
  organizationId: string;
  code: string;
  name: string;
  type: string;
  format: string;
  subFormat?: string | null;
  latitude: number;
  longitude: number;
  address?: string | null;
  city?: string | null;
  region?: string | null;
  country: string;
  width?: number | null;
  height?: number | null;
  area?: number | null;
  units?: string | null;
  orientationDeg?: number | null;
  viewingDistance?: number | null;
  elevation?: number | null;
  illuminationType: string;
  illuminationHours?: string | null;
  description?: string | null;
  status: SiteStatus;
  rejectionReason?: string | null;
  locationVerification?: SiteLocationVerification | null;
  permitRef?: string | null;
  permitExpiresAt?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Present on list responses: newest front photo, for thumbnails. Seeded
   * placeholders store an external URL (render directly); uploads store a local
   * ref served through the authenticated /file endpoint. */
  frontAssetId?: string | null;
  frontAssetRef?: string | null;
}

export interface AssetDisplay {
  /** Directly loadable URL (external http(s) ref or resolved object URL). */
  plain: string | null;
  /** Endpoint URL requiring the bearer token, when the ref is stored locally. */
  authUrl: string | null;
}

export interface SiteDetail extends SiteSummary {
  mediaRequirementsVersion?: number;
  geoPolygon?: GeoPoint[] | null;
  marketId?: string | null;
  faces: SiteFace[];
  assets: SiteAsset[];
  metadata: SiteMetadata[];
  rateCards: RateCard[];
}

export interface SiteFace {
  planningProfile?: FacePlanningProfile | null;
  id: string;
  siteId: string;
  faceLabel: string;
  width: number;
  height: number;
  area: number;
  units: string;
  printableArea?: string | null;
  bleedMm?: number | null;
  substrate?: string | null;
  fileRequirements?: string | null;
  bookable: boolean;
  /** Digital-face attributes (SPEC §5.1): collected for digital_led faces. */
  pixelWidth?: number | null;
  pixelHeight?: number | null;
  spotLengthSeconds?: number | null;
  loopLengthSeconds?: number | null;
  spotsPerLoop?: number | null;
  proofOfPlay?: boolean | null;
}

export interface SiteAsset {
  id: string;
  siteId: string;
  faceId?: string | null;
  kind: string; // front | context | night | diagram
  storageRef: string;
  capturedAt?: string | null;
  createdAt: string;
  mediaType?: 'image' | 'video';
  contentType?: string | null;
  byteSize?: number | null;
  width?: number | null;
  height?: number | null;
  durationSeconds?: number | null;
  metadata?: SiteMediaEvidence | null;
}

export interface SiteLocationVerification {
  status: 'matched' | 'mismatch' | 'unable_to_verify';
  reasonCode: string;
  distanceMeters: number | null;
  toleranceMeters: number;
  policyVersion: string;
  checkedAt: string;
  inputFingerprint: string;
  provider: 'mapbox' | null;
  message: string;
  lastAttempt?: {
    status: 'unable_to_verify';
    reasonCode: string;
    checkedAt: string;
    provider: 'mapbox' | null;
    message: string;
  };
}

export interface SiteMediaEvidence {
  verification: 'unverified';
  captureMethod: 'uploaded' | 'device_camera';
  location?: {
    source: 'exif' | 'device_gps' | 'missing';
    latitude?: number;
    longitude?: number;
    accuracyMeters?: number;
    recordedAt?: string;
  };
  time?: {
    source: 'exif' | 'device_capture' | 'partner_declared' | 'missing';
    value?: string;
    localValue?: string;
    precision?: 'day' | 'second' | 'unknown';
    declaredDate?: string;
  };
  evidenceDistanceMeters?: number | null;
  comparisonScope?: 'current_site_pin';
  missingMetadataReason?: string;
  warnings?: string[];
  warningCodes?: string[];
}

export interface MediaUploadOptions {
  captureMethod?: 'uploaded' | 'device_camera';
  deviceLatitude?: number;
  deviceLongitude?: number;
  deviceAccuracyMeters?: number;
  deviceCapturedAt?: string;
  deviceLocationRecordedAt?: string;
  missingMetadataReason?: string;
  clientRequestId?: string;
}

export interface SiteMetadata {
  id: string;
  siteId: string;
  dimension: string;
  payload: Record<string, unknown>;
  source?: string | null;
  method?: string | null;
  confidence?: number | null;
  collectedAt?: string | null;
  expiresAt?: string | null;
  verification?: string | null;
  dataClass?: string | null;
}

export interface RateCardTargetOrg {
  id: string;
  name: string;
  type: 'agency' | 'brand' | string;
}

export interface RateCard {
  id: string;
  siteId: string;
  faceId?: string | null;
  agencyOrgId?: string | null;
  agencyOrgName?: string | null;
  targetOrgIds?: string[];
  targetOrgs?: RateCardTargetOrg[];
  rateTier?: 'rack' | 'agency_negotiated' | string;
  negotiationStatus?: 'accepted' | 'pending_partner_acceptance' | 'declined' | 'revoked' | string;
  proposedByOrgName?: string | null;
  acceptedAt?: string | null;
  declinedAt?: string | null;
  declineReason?: string | null;
  rackRates?: { perDay?: number; perWeek?: number; perMonth?: number } | null;
  discountPct?: number | null;
  notes?: string | null;
  minBookingDays?: number | null;
  currency: string;
  rates: { perDay?: number; perWeek?: number; perMonth?: number };
  seasonalRules?: Record<string, unknown> | null;
  effectiveFrom: string;
  effectiveTo?: string | null;
}

export interface PartnerNegotiatedRateProposal {
  id: string;
  siteId: string;
  siteName: string;
  siteCode: string | null;
  city: string;
  country: string;
  format: string;
  faceId: string | null;
  currency: string;
  rates: { perDay?: number; perWeek?: number; perMonth?: number };
  rackRates: { perDay?: number; perWeek?: number; perMonth?: number } | null;
  discountPct: number | null;
  targetOrgIds: string[];
  targetOrgs: RateCardTargetOrg[];
  proposedByOrgName: string;
  negotiationStatus: 'pending_partner_acceptance' | 'accepted' | 'declined' | 'revoked';
  notes: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  createdAt: string;
}

export interface PartnerNegotiatedRatesResponse {
  summary: {
    pendingPartnerAcceptance: number;
    accepted: number;
    declined: number;
    revoked: number;
  };
  proposals: PartnerNegotiatedRateProposal[];
}

export interface AgencyOrganizationOption {
  id: string;
  name: string;
  country: string | null;
  defaultCurrency: string;
}

export interface SiteDraftInput {
  screenResolutions?: {
    clientRequestId?: string;
    faceId?: string;
    pixelWidth?: number;
    pixelHeight?: number;
  }[];
  name: string;
  code?: string;
  type?: string;
  format: string;
  subFormat?: string;
  latitude: number;
  longitude: number;
  address?: string;
  city: string;
  region?: string;
  country: string;
  marketId?: string;
  width: number;
  height: number;
  units?: string;
  orientationDeg?: number;
  viewingDistance?: number;
  elevation?: number;
  illuminationType: string;
  illuminationHours?: string;
  description?: string;
  permitRef?: string;
  permitExpiresAt?: string;
  /** Provenance for hand-entered structure values (SPEC §5.1 trust contract 3). */
  structureProvenance?: { source: string; method: string; collectedAt?: string };
}

/** Digital-face attributes sent with a face create/update. */
export interface DigitalFaceAttrs {
  planningProfile?: FacePlanningProfile | null;
  pixelWidth?: number;
  pixelHeight?: number;
  spotLengthSeconds?: number;
  loopLengthSeconds?: number;
  spotsPerLoop?: number;
  proofOfPlay?: boolean;
}

/** Seasonal pricing rules for a rate card (SPEC §6.3 seasonal_rules). */
export interface SeasonalRule {
  label: string;
  from: string;
  to: string;
  multiplier: number;
}

function orgHeaders(orgId: string | undefined): Record<string, string> {
  return orgId ? { 'X-Org-Id': orgId } : {};
}

export class SiteApiError extends ApiError {
  // Re-exported so callers can catch a domain-flavoured error without importing api.ts.
}

function path(p: string): string {
  return `/api/inventory${p}`;
}

async function request<T>(
  p: string,
  init: Parameters<typeof apiJson<T>>[1],
  orgId?: string,
): Promise<T> {
  const jsonBody = typeof init?.body === 'string';
  return apiJson<T>(path(p), {
    ...init,
    headers: {
      ...(jsonBody ? { 'Content-Type': 'application/json' } : {}),
      ...orgHeaders(orgId),
      ...(init?.headers as Record<string, string>),
    },
  });
}

export function assetFileUrl(asset: Pick<SiteAsset, 'siteId' | 'id'>): string {
  return apiUrl(path(`/sites/${asset.siteId}/assets/${asset.id}/file`));
}

/** Thumbnail source for a list row's front photo (see frontAssetId/frontAssetRef). */
export function siteThumbUrl(
  site: Pick<SiteSummary, 'id' | 'frontAssetId' | 'frontAssetRef'>,
): AssetDisplay {
  if (site.frontAssetRef && /^https?:\/\//i.test(site.frontAssetRef)) {
    return { plain: site.frontAssetRef, authUrl: null };
  }
  return site.frontAssetId
    ? { plain: null, authUrl: assetFileUrl({ siteId: site.id, id: site.frontAssetId }) }
    : { plain: null, authUrl: null };
}

export function assetDisplay(asset: SiteAsset): AssetDisplay {
  if (/^https?:\/\//i.test(asset.storageRef)) return { plain: asset.storageRef, authUrl: null };
  return { plain: null, authUrl: assetFileUrl(asset) };
}

// ------------------------------------------------------------------- sites
export type ListSitesParams = { status?: string; page?: number; limit?: number };

export function listSites(
  orgId: string | undefined,
  params: ListSitesParams = {},
): Promise<{ items: SiteSummary[]; total: number }> {
  const query = new URLSearchParams({ limit: String(params.limit ?? 100) });
  if (params.status) query.set('status', params.status);
  if (params.page) query.set('page', String(params.page));
  const qs = query.toString();
  return request(`/sites?${qs}`, { method: 'GET' }, orgId);
}

export function getSite(
  orgId: string | undefined,
  siteId: string,
  signal?: AbortSignal,
): Promise<SiteDetail> {
  return request(`/sites/${siteId}`, { method: 'GET', signal }, orgId);
}

export function createSite(
  orgId: string | undefined,
  draft: SiteDraftInput & { clientRequestId?: string },
): Promise<SiteSummary> {
  return request('/sites', { method: 'POST', body: JSON.stringify(draft) }, orgId);
}

export type SitePatch = Omit<
  Partial<SiteDraftInput>,
  | 'orientationDeg'
  | 'viewingDistance'
  | 'elevation'
  | 'illuminationHours'
  | 'address'
  | 'region'
  | 'description'
  | 'permitRef'
  | 'permitExpiresAt'
  | 'subFormat'
> & {
  orientationDeg?: number | null;
  viewingDistance?: number | null;
  elevation?: number | null;
  illuminationHours?: string | null;
  address?: string | null;
  region?: string | null;
  description?: string | null;
  permitRef?: string | null;
  permitExpiresAt?: string | null;
  subFormat?: string | null;
  structureProvenance?: SiteDraftInput['structureProvenance'];
};

export function updateSite(
  orgId: string | undefined,
  siteId: string,
  patch: SitePatch,
): Promise<SiteDetail> {
  return request(`/sites/${siteId}`, { method: 'PATCH', body: JSON.stringify(patch) }, orgId);
}

export function submitSite(
  orgId: string | undefined,
  siteId: string,
  locale: 'en' | 'fr' = 'en',
): Promise<{ status: string; locationVerification?: SiteLocationVerification }> {
  return request(
    `/sites/${siteId}/submit`,
    { method: 'POST', body: JSON.stringify({ locale }) },
    orgId,
  );
}

export function verifySiteLocation(
  orgId: string | undefined,
  siteId: string,
  locale: 'en' | 'fr' = 'en',
): Promise<SiteLocationVerification> {
  return request(
    `/sites/${siteId}/verify-location`,
    { method: 'POST', body: JSON.stringify({ locale }), timeoutMs: 15_000 },
    orgId,
  );
}

// ------------------------------------------------- platform review actions
export function approveSite(
  orgId: string | undefined,
  siteId: string,
): Promise<{ status: string }> {
  return request(`/sites/${siteId}/approve`, { method: 'POST' }, orgId);
}

export function rejectSite(
  orgId: string | undefined,
  siteId: string,
  reason: string,
): Promise<{ status: string }> {
  return request(
    `/sites/${siteId}/reject`,
    { method: 'POST', body: JSON.stringify({ reason }) },
    orgId,
  );
}

// ------------------------------------------------------------------- faces
export function addFace(
  orgId: string | undefined,
  siteId: string,
  face: {
    faceLabel: string;
    width: number;
    height: number;
    area: number;
    units: string;
    bookable: boolean;
    printableArea?: string;
    bleedMm?: number;
    substrate?: string;
    fileRequirements?: string;
  } & DigitalFaceAttrs,
): Promise<SiteFace> {
  return request(`/sites/${siteId}/faces`, { method: 'POST', body: JSON.stringify(face) }, orgId);
}

export function updateFace(
  orgId: string | undefined,
  faceId: string,
  patch: Partial<{
    faceLabel: string;
    width: number;
    height: number;
    area: number;
    units: string;
    printableArea: string | null;
    bleedMm: number | null;
    substrate: string | null;
    fileRequirements: string | null;
    bookable: boolean;
  }> &
    DigitalFaceAttrs,
): Promise<SiteFace> {
  return request(`/faces/${faceId}`, { method: 'PATCH', body: JSON.stringify(patch) }, orgId);
}

export function removeFace(orgId: string | undefined, faceId: string): Promise<void> {
  return request(`/faces/${faceId}`, { method: 'DELETE' }, orgId);
}

export interface FaceBlackout {
  id: string;
  faceId: string;
  organizationId: string;
  startDate: string;
  endDate: string;
  reason: string;
}

export function listFaceBlackouts(
  orgId: string | undefined,
  faceId: string,
): Promise<FaceBlackout[]> {
  return request(`/faces/${encodeURIComponent(faceId)}/blackouts`, { method: 'GET' }, orgId);
}

export function addFaceBlackout(
  orgId: string | undefined,
  faceId: string,
  blackout: { startDate: string; endDate: string; reason: string },
): Promise<FaceBlackout> {
  return request(
    `/faces/${encodeURIComponent(faceId)}/blackouts`,
    { method: 'POST', body: JSON.stringify(blackout) },
    orgId,
  );
}

export function removeFaceBlackout(orgId: string | undefined, blackoutId: string): Promise<void> {
  return request(`/blackouts/${encodeURIComponent(blackoutId)}`, { method: 'DELETE' }, orgId);
}

// ------------------------------------------------------------------ assets
export function uploadAsset(
  orgId: string | undefined,
  siteId: string,
  kind: string,
  file: File,
  signal?: AbortSignal,
  capturedAt?: string,
  options?: MediaUploadOptions,
): Promise<SiteAsset> {
  const form = new FormData();
  form.append('file', file);
  form.append('kind', kind);
  if (capturedAt) form.append('capturedAt', capturedAt);
  for (const [key, value] of Object.entries(options ?? {})) {
    if (value !== undefined && value !== '') form.append(key, String(value));
  }
  // Photos up to PHOTO_MAX_BYTES ride on mobile uplinks; give them a long budget.
  return request(
    `/sites/${siteId}/assets`,
    { method: 'POST', body: form, timeoutMs: 180_000, signal },
    orgId,
  );
}

export function uploadBoardVideo(
  orgId: string | undefined,
  siteId: string,
  file: File,
  signal?: AbortSignal,
  capturedAt?: string,
  clientRequestId?: string,
): Promise<SiteAsset> {
  const form = new FormData();
  form.append('file', file);
  if (capturedAt) form.append('capturedAt', capturedAt);
  if (clientRequestId) form.append('clientRequestId', clientRequestId);
  return request(
    `/sites/${siteId}/board-videos`,
    { method: 'POST', body: form, timeoutMs: 180_000, signal },
    orgId,
  );
}

export function uploadSiteVideo(
  orgId: string | undefined,
  siteId: string,
  file: File,
  signal?: AbortSignal,
  capturedAt?: string,
  clientRequestId?: string,
): Promise<SiteAsset> {
  const form = new FormData();
  form.append('file', file);
  if (capturedAt) form.append('capturedAt', capturedAt);
  if (clientRequestId) form.append('clientRequestId', clientRequestId);
  return request(
    `/sites/${siteId}/site-videos`,
    { method: 'POST', body: form, timeoutMs: 180_000, signal },
    orgId,
  );
}

export function deleteAsset(
  orgId: string | undefined,
  siteId: string,
  assetId: string,
): Promise<void> {
  return request(`/sites/${siteId}/assets/${assetId}`, { method: 'DELETE' }, orgId);
}

// -------------------------------------------------------------- rate cards
export function listAgencyOrganizations(
  orgId: string | undefined,
): Promise<AgencyOrganizationOption[]> {
  return request('/agencies', { method: 'GET' }, orgId);
}

export function addRateCard(
  orgId: string | undefined,
  siteId: string,
  card: {
    faceId?: string;
    notes?: string | null;
    minBookingDays?: number;
    currency: string;
    rates: { perDay?: number; perWeek?: number; perMonth?: number };
    effectiveFrom: string;
    seasonalRules?: { rules: SeasonalRule[] };
  },
): Promise<RateCard> {
  return request(
    `/sites/${siteId}/rate-cards`,
    { method: 'POST', body: JSON.stringify(card) },
    orgId,
  );
}

export function listPartnerNegotiatedRates(
  orgId: string | undefined,
): Promise<PartnerNegotiatedRatesResponse> {
  return request('/negotiated-rates', { method: 'GET' }, orgId);
}

export function acceptNegotiatedRate(
  orgId: string | undefined,
  rateCardId: string,
): Promise<RateCard> {
  return request(`/rate-cards/${encodeURIComponent(rateCardId)}/accept`, { method: 'POST' }, orgId);
}

export function declineNegotiatedRate(
  orgId: string | undefined,
  rateCardId: string,
  reason?: string,
): Promise<RateCard> {
  return request(
    `/rate-cards/${encodeURIComponent(rateCardId)}/decline`,
    { method: 'POST', body: JSON.stringify({ reason }) },
    orgId,
  );
}

export function endRateCard(
  orgId: string | undefined,
  rateCardId: string,
  effectiveTo: string,
): Promise<RateCard> {
  return request(
    `/rate-cards/${rateCardId}`,
    { method: 'PATCH', body: JSON.stringify({ effectiveTo }) },
    orgId,
  );
}

export function withdrawFutureRateCard(
  orgId: string | undefined,
  rateCardId: string,
): Promise<void> {
  return request(`/rate-cards/${rateCardId}/future`, { method: 'DELETE' }, orgId);
}

export function listSiteRateCards(orgId: string, siteId: string): Promise<RateCard[]> {
  return request(`/sites/${encodeURIComponent(siteId)}/rate-cards`, { method: 'GET' }, orgId);
}

export interface Market {
  id: string;
  name: string;
  country: string;
}

/** Read-only market/zone reference list (SPEC §5.1 "market/zone"). */
export function listMarkets(orgId: string | undefined): Promise<{ items: Market[] }> {
  // apiJson resolves the path against the API base itself; do not pre-wrap
  // with apiUrl or the URL becomes BASE + 'https://BASE/api/...'.
  return apiJson<{ items: Market[] }>('/api/markets', {
    method: 'GET',
    headers: orgHeaders(orgId),
  });
}

export interface ExchangeSnapshot {
  source: string;
  asOf: string;
  rates: Record<string, number>;
}
export function getExchangeRates(orgId: string): Promise<ExchangeSnapshot> {
  return request('/exchange-rates', { method: 'GET' }, orgId);
}
