/**
 * OMG WeCA Platform Admin / Super Admin Control Plane contracts (SPEC.md §5.8, §6.5).
 */

export type AdminSiteLifecycleStatus =
  | 'draft'
  | 'pending_review'
  | 'approved'
  | 'listed'
  | 'rejected'
  | 'suspended'
  | 'decommissioned';

export type AdminSiteModerationAction =
  | 'approve_list'
  | 'reject'
  | 'suspend'
  | 'reinstate'
  | 'decommission';

export interface PlatformAuditLogItem {
  id: string;
  actorUserId: string | null;
  actorName: string | null;
  actorEmail: string | null;
  actorOrgId: string | null;
  actorOrgName: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

export interface PlatformOverviewPendingSite {
  id: string;
  code: string;
  name: string;
  city: string;
  country: string;
  format: string;
  dimensions: string;
  partnerOrgId: string;
  partnerOrgName: string;
  createdAt: string;
}

export interface PlatformOverviewOpenIssue {
  id: string;
  campaignId: string | null;
  campaignName: string | null;
  bookingId: string | null;
  siteCode: string | null;
  siteName: string | null;
  partnerOrgName: string | null;
  type: string;
  severity: string;
  status: string;
  summary: string;
  dueAt: string | null;
  createdAt: string;
}

export interface PlatformMarketCoverageItem {
  city: string;
  country: string;
  totalSites: number;
  listedSites: number;
  pendingSites: number;
  suspendedSites: number;
  draftSites: number;
  bookableFaces: number;
}

export interface PlatformOverviewResponse {
  generatedAt: string;
  inventory: {
    totalSites: number;
    listedSites: number;
    pendingReviewSites: number;
    draftSites: number;
    rejectedSites: number;
    suspendedSites: number;
    decommissionedSites: number;
    totalFaces: number;
    bookableFaces: number;
  };
  organizations: {
    total: number;
    active: number;
    suspended: number;
    mediaPartners: number;
    agencies: number;
    brands: number;
    platform: number;
  };
  commercial: {
    totalCampaigns: number;
    totalBookings: number;
    confirmedBookings: number;
    heldBookings: number;
    requestedBookings: number;
    gmvByCurrency: Array<{
      currency: string;
      confirmedSubtotal: number;
      confirmedTaxes: number;
      confirmedTotal: number;
      pipelineSubtotal: number;
    }>;
  };
  compliance: {
    totalPopChecks: number;
    intactChecks: number;
    popIntactPct: number;
    openIssues: number;
    resolvedIssues: number;
    breachedSlaIssues: number;
  };
  pendingReviewQueue: PlatformOverviewPendingSite[];
  openSlaIssues: PlatformOverviewOpenIssue[];
  marketCoverage: PlatformMarketCoverageItem[];
  recentAuditLogs: PlatformAuditLogItem[];
}

export interface AdminBillboardListItem {
  id: string;
  code: string;
  name: string;
  type: string;
  format: string;
  subFormat: string | null;
  city: string;
  region: string | null;
  country: string;
  address: string | null;
  latitude: number;
  longitude: number;
  width: number | null;
  height: number | null;
  area: number | null;
  units: string | null;
  illuminationType: string;
  illuminationHours: string | null;
  permitRef: string | null;
  status: AdminSiteLifecycleStatus | string;
  rejectionReason: string | null;
  organizationId: string;
  partnerOrgName: string;
  faceCount: number;
  bookableFaceCount: number;
  activeBookingCount: number;
  confirmedBookingCount: number;
  popCount: number;
  openIssueCount: number;
  sampleRateMonthly: number | null;
  sampleCurrency: string;
  createdAt: string;
  updatedAt: string;
}

export interface AdminBillboardListResponse {
  total: number;
  page: number;
  limit: number;
  statusCounts: Record<string, number>;
  filterOptions: {
    cities: string[];
    countries: string[];
    formats: string[];
    partners: Array<{ id: string; name: string }>;
  };
  items: AdminBillboardListItem[];
}

export interface AdminBillboardDetail extends AdminBillboardListItem {
  description: string | null;
  orientationDeg: number | null;
  viewingDistance: number | null;
  elevation: number | null;
  permitExpiresAt: string | null;
  faces: Array<{
    id: string;
    faceLabel: string;
    width: number;
    height: number;
    area: number;
    units: string;
    bookable: boolean;
    pixelWidth: number | null;
    pixelHeight: number | null;
    spotLengthSeconds: number | null;
    loopLengthSeconds: number | null;
    spotsPerLoop: number | null;
  }>;
  rateCards: Array<{
    id: string;
    faceId: string | null;
    currency: string;
    perDay: number | null;
    perWeek: number | null;
    perMonth: number | null;
    minBookingDays: number | null;
    effectiveFrom: string;
  }>;
  recentBookings: Array<{
    id: string;
    status: string;
    startDate: string;
    endDate: string;
    rate: number | null;
    currency: string;
    campaignName: string | null;
    agencyOrgName: string | null;
  }>;
  recentAuditLogs: PlatformAuditLogItem[];
}

export interface UpdateAdminBillboardInput {
  name?: string;
  address?: string;
  city?: string;
  region?: string;
  permitRef?: string;
  illuminationHours?: string;
  description?: string;
}

export interface ModerateBillboardStatusInput {
  action: AdminSiteModerationAction;
  reason?: string;
}

export interface BulkModerateBillboardsInput {
  siteIds: string[];
  action: AdminSiteModerationAction;
  reason?: string;
}

export interface PlatformOrganizationItem {
  id: string;
  name: string;
  type: 'media_partner' | 'agency' | 'brand' | 'platform' | string;
  country: string | null;
  defaultCurrency: string | null;
  status: 'active' | 'suspended' | string;
  liveVoiceEnabled: boolean;
  liveVoiceMaxSessionMinutes: number;
  memberCount: number;
  siteCount: number;
  listedSiteCount: number;
  campaignCount: number;
  createdAt: string;
}

export type AiUsageFeature = 'brief_planner' | 'text_assistant' | 'live_voice' | 'inventory_import';

export interface UpdateOrganizationAiVoiceInput {
  liveVoiceEnabled: boolean;
  liveVoiceMaxSessionMinutes: number;
  reason?: string;
}

export interface PlatformAiUsageSummaryResponse {
  windowDays: number;
  generatedAt: string;
  totals: {
    eventCount: number;
    voiceSessionCount: number;
    inputTextTokens: number;
    cachedInputTextTokens: number;
    outputTextTokens: number;
    inputAudioTokens: number;
    cachedInputAudioTokens: number;
    outputAudioTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  byFeature: Array<{
    feature: AiUsageFeature | string;
    eventCount: number;
    inputTextTokens: number;
    outputTextTokens: number;
    inputAudioTokens: number;
    outputAudioTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  }>;
  byOrganization: Array<{
    organizationId: string;
    organizationName: string;
    organizationType: string;
    liveVoiceEnabled: boolean;
    liveVoiceMaxSessionMinutes: number;
    eventCount: number;
    voiceSessionCount: number;
    totalTokens: number;
    inputAudioTokens: number;
    outputAudioTokens: number;
    estimatedCostUsd: number;
    lastActivityAt: string | null;
  }>;
  recentEvents: Array<{
    id: string;
    organizationId: string;
    organizationName: string | null;
    userId: string | null;
    feature: AiUsageFeature | string;
    model: string;
    totalTokens: number;
    inputTextTokens: number;
    outputTextTokens: number;
    inputAudioTokens: number;
    outputAudioTokens: number;
    estimatedCostUsd: number;
    durationSeconds: number | null;
    status: string;
    createdAt: string;
  }>;
}

export interface PlatformAuditLogListResponse {
  total: number;
  page: number;
  limit: number;
  availableActions: string[];
  items: PlatformAuditLogItem[];
}

export interface PlatformMarketsAndFxResponse {
  markets: Array<{
    id: string;
    name: string;
    country: string;
    siteCount: number;
    listedSiteCount: number;
    createdAt: string;
  }>;
  fxSnapshot: {
    source: string;
    asOf: string;
    indicative: boolean;
    rates: Record<string, number>;
  };
}

export type NegotiatedRateStatus =
  | 'pending_partner_acceptance'
  | 'accepted'
  | 'declined'
  | 'revoked';

export interface NegotiatedRateTargetOrg {
  id: string;
  name: string;
  type: 'agency' | 'brand' | string;
  country?: string | null;
}

export interface PlatformNegotiatedRateItem {
  id: string;
  siteId: string;
  siteName: string;
  siteCode: string | null;
  city: string;
  country: string;
  format: string;
  faceId: string | null;
  partnerOrgId: string;
  partnerOrgName: string;
  currency: string;
  rates: { perDay?: number; perWeek?: number; perMonth?: number };
  rackRates: { perDay?: number; perWeek?: number; perMonth?: number } | null;
  discountPct: number | null;
  targetOrgIds: string[];
  targetOrgs: NegotiatedRateTargetOrg[];
  negotiationStatus: NegotiatedRateStatus;
  notes: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
  acceptedAt: string | null;
  declinedAt: string | null;
  declineReason: string | null;
  createdAt: string;
}

export interface PlatformNegotiatedRateEligibleSite {
  siteId: string;
  siteName: string;
  siteCode: string | null;
  city: string;
  country: string;
  format: string;
  status: string;
  partnerOrgId: string;
  partnerOrgName: string;
  currency: string;
  rackRates: { perDay?: number; perWeek?: number; perMonth?: number };
}

export interface PlatformNegotiatedRatesResponse {
  summary: {
    total: number;
    pendingPartnerAcceptance: number;
    accepted: number;
    declined: number;
    revoked: number;
  };
  proposals: PlatformNegotiatedRateItem[];
  eligibleSites: PlatformNegotiatedRateEligibleSite[];
  targetableOrgs: Array<{
    id: string;
    name: string;
    type: 'agency' | 'brand';
    country: string | null;
    defaultCurrency: string;
  }>;
}
