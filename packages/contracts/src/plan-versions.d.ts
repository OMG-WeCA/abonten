import type {
  AudiencePlanPreferences,
  PlanBudgetBasis,
  PlanCommercialConfig,
  PlanCommercialModel,
  PlanningFitPreferences,
  PlanningModelControls,
} from './planning-draft';
import type { PlanningLocationRef } from './planning-study';

export interface PlanVersionDraftContext {
  audiencePlan?: AudiencePlanPreferences | null;
  modelControls?: PlanningModelControls | null;
  fitPreferences?: PlanningFitPreferences | null;
  targetLocations?: PlanningLocationRef[] | null;
}

export type PlanVersionStatus = 'locked' | 'sent' | 'approved' | 'superseded' | 'confirmed';

export interface CostReachFrontierPoint {
  cost: number;
  faceCount: number;
  reach1Plus: number;
  reachNPlus?: number | null;
}

export interface PlanMixComparisonSnapshot {
  /** Monotone Cost-vs-Reach Pareto frontier curve (always projected to Client Investment on client endpoints/exports). */
  frontier: CostReachFrontierPoint[];
  /** Recommended Efficient Mix ("sweet-spot") point when identified by ACS. */
  efficientMix?: {
    cost: number;
    faceCount: number;
    reach1Plus: number;
    reachNPlus: number | null;
    spendSavedPct: number;
    reachCapturePct: number;
  } | null;
  /** Full-budget Max-Reach benchmark option for side-by-side rationale comparison. */
  maxReachMix?: {
    cost: number;
    faceCount: number;
    reach1Plus: number;
    reachNPlus: number | null;
  } | null;
}

export interface PlanAbontenFaceScore {
  asTier: 'prime' | 'strong' | 'selective' | 'watch' | null;
  directionalDemand: number | null;
  viewabilityFit: number | null;
  timeInViewSeconds: number | null;
  isAcsPick: boolean;
}

export interface PlanAbontenModelsSnapshot {
  adtm?: {
    corridorRadiusKm?: number | null;
    localPopulation?: number | null;
    targetPopulation?: number | null;
    feederReach1Plus?: number | null;
    feederReachNPlus?: number | null;
    usedDirectedPairs?: number | null;
    stable?: boolean | null;
  };
  as?: {
    primeCount: number;
    strongCount: number;
    selectiveCount: number;
    watchCount: number;
    unscoredCount: number;
    avgDirectionalDemand: number | null;
    avgViewabilityFit: number | null;
  };
  aam?: {
    reach1Plus: number | null;
    reachNPlus: number | null;
    targetThreshold: number;
    avgFrequency: number | null;
    modeledOts: number | null;
    lowerReach1Plus?: number | null;
    higherReach1Plus?: number | null;
    lowerReachNPlus?: number | null;
    higherReachNPlus?: number | null;
  };
  acs?: {
    objective: string | null;
    localCoverage1PlusPct: number | null;
    localCoverageNPlusPct: number | null;
    corridorCeiling1PlusPct: number | null;
    acsPickCount: number;
    costPerThousandTarget: number | null;
    frontierKnee?: {
      spendSavedPct: number;
      objectiveCapturePct: number;
      faceCount: number;
      cost: number;
    } | null;
  };
  faceScores?: Record<string, PlanAbontenFaceScore>;
}

export interface PlanVersionAudienceSnapshot {
  targetDescription: string;
  secondaryDescription?: string | null;
  modeledOts: number | null;
  reach1Plus: number | null;
  reachNPlus: number | null;
  targetThreshold: number;
  avgFrequency: number | null;
  localCoverage1PlusPct?: number | null;
  localCoverageNPlusPct?: number | null;
  feederReach1Plus?: number | null;
  corridorCeiling1PlusPct?: number | null;
  distribution?: { opportunities: number; people: number }[];
  mixComparison?: PlanMixComparisonSnapshot | null;
  abontenModels?: PlanAbontenModelsSnapshot | null;
  provenanceNote?: string | null;
}

export interface CampaignPlanLineHoldStatus {
  bookingId: string;
  campaignItemId: string | null;
  siteId: string;
  faceId: string;
  siteCode: string;
  siteName: string;
  faceLabel: string;
  vendorName: string;
  market: string;
  format: string;
  facing: string | null;
  illuminated: boolean | null;
  dimensions: string | null;
  startDate: string;
  endDate: string;
  status: 'requested' | 'held' | 'confirmed' | 'cancelled' | 'lapsed' | 'declined' | 'live' | 'completed';
  effectiveHoldStatus: 'not_held' | 'requested' | 'held' | 'confirmed' | 'lapsed' | 'declined';
  holdExpiresAt: string | null;
  pendingExtensionHours?: number | null;
  pendingExtensionRequestedAt?: string | null;
  gps?: { latitude: number; longitude: number } | null;
  photoRef?: string | null;
  rate: number;
  rackRate: number;
  currency: string;
}

export interface PartnerHoldExtensionItem {
  bookingId: string;
  campaignId: string;
  campaignName: string;
  agencyOrgId: string;
  agencyName: string;
  siteId: string;
  siteName: string;
  faceLabel: string;
  startDate: string;
  endDate: string;
  status: string;
  currentHoldExpiresAt: string | null;
  requestedExtensionHours: number;
  requestedAt: string;
}

export interface PlanVersionSummaryRecord {
  id: string;
  campaignId: string;
  agencyOrgId: string;
  agencyName: string;
  clientOrgId: string | null;
  clientName: string | null;
  sourceDraftId: string | null;
  versionNumber: number;
  status: PlanVersionStatus;
  campaignName: string;
  countryCode: string;
  currency: string;
  flightStart: string | null;
  flightEnd: string | null;
  budgetAmount: number | null;
  budgetBasis: PlanBudgetBasis;
  commercialModel: PlanCommercialModel;
  againstBudgetAmount: number;
  againstBudgetPct: number | null;
  grandTotalPayable: number;
  earliestHoldExpiresAt: string | null;
  lineCount: number;
  faceIds: string[];
  bookingIds: string[];
  createdByUserId: string;
  sentAt: string | null;
  approvedAt: string | null;
  approvedByUserId: string | null;
  approvalNote: string | null;
  confirmedAt: string | null;
  createdAt: string;
}

export interface CampaignPlanStatusResponse {
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  clientOrgId: string | null;
  clientName: string | null;
  countryCode: string;
  currency: string;
  totalBudget: number | null;
  flightStart: string | null;
  flightEnd: string | null;
  lines: CampaignPlanLineHoldStatus[];
  holds: {
    totalLines: number;
    requestedCount: number;
    heldCount: number;
    confirmedCount: number;
    lapsedCount: number;
    allLinesHeld: boolean;
    hasLapsedHold: boolean;
    earliestHoldExpiresAt: string | null;
  };
  versions: PlanVersionSummaryRecord[];
  /** Latest locked version's commercial config so teammates hydrate exact campaign terms, never their own prior draft (#1106, #1108). */
  latestCommercialConfig?: PlanCommercialConfig | null;
  /** Latest locked version's audience snapshot for consistent teammate KPI display (#1106). */
  latestAudience?: PlanVersionAudienceSnapshot | null;
  /** Latest locked version's planning context (modelControls target/daypart/LED spots, fitPreferences, targetLocations) so Stage 2 matches vN (#1115). */
  latestDraftContext?: PlanVersionDraftContext | null;
}

export interface OrgPlanSummaryItem {
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  agencyOrgId: string;
  clientOrgId: string | null;
  clientName: string | null;
  sourceDraftId: string | null;
  countryCode: string;
  currency: string;
  flightStart: string | null;
  flightEnd: string | null;
  totalBudget: number | null;
  budgetBasis: PlanBudgetBasis;
  againstBudgetAmount: number | null;
  againstBudgetPct: number | null;
  grandTotalPayable: number | null;
  totalLines: number;
  requestedCount: number;
  heldCount: number;
  confirmedCount: number;
  lapsedCount: number;
  earliestHoldExpiresAt: string | null;
  latestVersionId: string | null;
  latestVersionNumber: number | null;
  latestVersionStatus: PlanVersionStatus | null;
  updatedAt: string;
}

export interface OrgPlanSummaryListResponse {
  items: OrgPlanSummaryItem[];
}

export interface ClientApprovalLineView {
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
  flightDays: number;
  billingUnit: string;
  billingQuantity: number;
  /** Omitted (null) under principal_margin so client views never show fabricated or conflicting vendor rack rates (#1119). */
  rateCardTotal: number | null;
  clientMediaTotal: number;
  productionCost: number;
  permitMode: 'included' | 'pass_through';
  permitCost: number;
  lineClientSubtotal: number;
  startDate: string | null;
  endDate: string | null;
  effectiveHoldStatus: string;
  holdExpiresAt: string | null;
  isMustHave: boolean;
  clientNote: string;
}

/**
 * Client-safe approval view: structurally omits agencyBuyTotal, agencyDiscountPct,
 * agencyMargin, agencyBuySubtotal, agencyMarginSubtotal, and internalNote (#1037, #1048).
 */
export interface ClientApprovalRecord {
  id: string;
  campaignId: string;
  agencyOrgId: string;
  agencyName: string;
  clientOrgId: string;
  clientName: string;
  versionNumber: number;
  status: PlanVersionStatus;
  campaignName: string;
  countryCode: string;
  currency: string;
  flightStart: string | null;
  flightEnd: string | null;
  earliestHoldExpiresAt: string | null;
  hasLapsedHold: boolean;
  sentAt: string | null;
  approvedAt: string | null;
  approvalNote: string | null;
  confirmedAt: string | null;
  commercial: {
    currency: string;
    countryCode: string;
    taxLabel: string;
    permitLabel: string;
    vettingLabel: string;
    fxRef: string | null;
    budgetAmount: number | null;
    budgetBasis: PlanBudgetBasis;
    commercialModel: PlanCommercialModel;
    effectiveAgencyFeePct: number;
    vatPct: number;
    rateCardSubtotal: number;
    mediaSubtotal: number;
    productionSubtotal: number;
    arconVettingFee: number;
    productionAndVettingSubtotal: number;
    permitPassThroughSubtotal: number;
    agencyFee: number;
    taxableSubtotal: number;
    vatAmount: number;
    grandTotalPayable: number;
    againstBudgetAmount: number;
    againstBudgetPct: number | null;
    remainingBudget: number | null;
    overBudget: boolean;
    billedOnTopAmount: number;
    billedOnTopLabels: string[];
    mediaCpm: number | null;
    costPerThousandTarget1Plus: number | null;
    costPerThousandTargetNPlus: number | null;
    lines: ClientApprovalLineView[];
  };
  audience: PlanVersionAudienceSnapshot | null;
}
