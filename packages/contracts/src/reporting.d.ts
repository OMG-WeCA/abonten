/**
 * Reporting, Partner Utilization, Marketplace Analytics & Export contracts (SPEC.md §5.7, §6.5).
 */

export type ReportKind = 'campaign_delivery' | 'partner_utilization' | 'marketplace_analytics';

export type ReportFormat = 'pdf' | 'csv';

export type ReportScheduleCadence = 'daily' | 'weekly' | 'monthly';

export interface ReportingCampaignOption {
  id: string;
  name: string;
  status: string;
  currency: string;
  clientOrgName: string | null;
  agencyOrgName: string | null;
  flightStart: string | null;
  flightEnd: string | null;
}

export interface CampaignDeliveryFaceRow {
  bookingId: string;
  campaignItemId: string | null;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  country: string;
  format: string;
  faceId: string;
  faceLabel: string;
  width: number;
  height: number;
  units: string;
  partnerOrgName: string;
  bookingStatus: string;
  startDate: string;
  endDate: string;
  rate: number;
  currency: string;
  quoteStatus: string | null;
  quoteSubtotal: number;
  quoteTaxes: number;
  quoteTotal: number;
  fxRateRef: number | null;
  popCount: number;
  latestPopStatus: string | null;
  latestPopCapturedAt: string | null;
  latestPopDistanceMetres: number | null;
  latestPopGeofenceStatus: string | null;
  openIssueCount: number;
  highestIssueSeverity: string | null;
}

export interface CampaignDeliveryReport {
  generatedAt: string;
  viewerOrgId: string;
  viewerOrgName: string;
  viewerOrgType: 'brand' | 'agency' | 'media_partner' | 'platform';
  availableCampaigns: ReportingCampaignOption[];
  campaign: {
    id: string;
    name: string;
    status: string;
    currency: string;
    totalBudget: number | null;
    flightStart: string | null;
    flightEnd: string | null;
    agencyOrgName: string | null;
    clientOrgName: string | null;
    fxRateRef: number | null;
  } | null;
  summary: {
    totalFaces: number;
    confirmedFaces: number;
    heldFaces: number;
    requestedFaces: number;
    checkedFaces: number;
    intactFaces: number;
    exceptionFaces: number;
    pendingCheckFaces: number;
    popCompliancePct: number;
    totalPopChecks: number;
    openIssues: number;
    resolvedIssues: number;
    breachedSlaIssues: number;
    planningBudgetCap: number | null;
    issuedSubtotal: number;
    issuedTaxes: number;
    issuedTotal: number;
    pipelineSubtotal: number;
  };
  rows: CampaignDeliveryFaceRow[];
}

export interface CurrencyRevenueRollup {
  currency: string;
  confirmedSubtotal: number;
  confirmedTaxes: number;
  confirmedTotal: number;
  pipelineSubtotal: number;
}

export interface PartnerMarketUtilization {
  city: string;
  country: string;
  totalFaces: number;
  bookedFaces: number;
  idleFaces: number;
  occupancyPct: number;
  confirmedRevenue: number;
  pipelineRevenue: number;
  currency: string;
}

export interface PartnerSiteUtilizationRow {
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  country: string;
  format: string;
  lifecycleStatus: string;
  totalFaces: number;
  bookedFaces: number;
  idleFaces: number;
  occupancyPct: number;
  activeBookingCount: number;
  confirmedBookingCount: number;
  confirmedRevenue: number;
  pipelineRevenue: number;
  currency: string;
  popCheckCount: number;
  openIssueCount: number;
  utilizationStatus: 'booked' | 'requested' | 'idle';
}

export interface PartnerUtilizationReport {
  generatedAt: string;
  organizationId: string;
  organizationName: string;
  summary: {
    totalSites: number;
    listedSites: number;
    totalBookableFaces: number;
    bookedFaces: number;
    idleFaces: number;
    occupancyPct: number;
    activeBookings: number;
    confirmedBookings: number;
    heldBookings: number;
    requestedBookings: number;
    popCheckedActiveBookings: number;
    popCompliancePct: number;
    openIssues: number;
    revenueByCurrency: CurrencyRevenueRollup[];
  };
  markets: PartnerMarketUtilization[];
  sites: PartnerSiteUtilizationRow[];
  idleMarketNames: string[];
}

export interface MarketplaceAnalyticsReport {
  generatedAt: string;
  organizations: {
    total: number;
    mediaPartners: number;
    agencies: number;
    brands: number;
    platform: number;
  };
  inventory: {
    totalSites: number;
    listedSites: number;
    pendingApprovalSites: number;
    totalFaces: number;
    bookableFaces: number;
    marketsCovered: number;
  };
  commercial: {
    totalCampaigns: number;
    activeCampaigns: number;
    totalBookings: number;
    confirmedBookings: number;
    heldBookings: number;
    requestedBookings: number;
    gmvByCurrency: CurrencyRevenueRollup[];
  };
  compliance: {
    totalPopChecks: number;
    intactChecks: number;
    exceptionChecks: number;
    popIntactPct: number;
    totalIssues: number;
    openIssues: number;
    resolvedIssues: number;
  };
}

export interface ReportRunSummary {
  id: string;
  definitionId: string | null;
  ownerOrgId: string;
  kind: ReportKind;
  format: ReportFormat;
  title: string;
  fileName: string;
  status: string;
  byteSize: number;
  campaignId: string | null;
  downloadUrl: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
}

export interface ReportScheduleSummary {
  id: string;
  ownerOrgId: string;
  kind: ReportKind;
  format: ReportFormat;
  cadence: ReportScheduleCadence;
  schedule: string;
  title: string;
  campaignId: string | null;
  campaignName: string | null;
  recipients: string[];
  lastRunAt: string | null;
  createdAt: string;
}

export interface CreateReportExportInput {
  kind: ReportKind;
  format: ReportFormat;
  campaignId?: string;
}

export interface CreateReportScheduleInput {
  kind: ReportKind;
  format: ReportFormat;
  cadence: ReportScheduleCadence;
  title: string;
  campaignId?: string;
  recipients?: string[];
}
