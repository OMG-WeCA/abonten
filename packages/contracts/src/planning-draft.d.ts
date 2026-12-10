import type {
  PlanningJourneyContext,
  PlanningLocationAllocation,
  PlanningLocationRef,
  PlanningObjective,
  PlanningStudyTarget,
} from './planning-study';

/** Confirmed planning preferences, never evidence or scores. */
export interface PlanningFitPreferences {
  version: 1;
  targetAreas?: string[];
  targetCorridors?: string[];
  audienceTags?: string[];
  approachDirection?: 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
  daypart?: 'any' | 'day' | 'night';
  goal?: 'balanced' | 'coverage' | 'value';
}

export interface AudiencePlanPreferences {
  objective: PlanningObjective;
  reachWeight?: number;
  targetAudience: string;
  minimumOpportunities: string;
}

/** Saved planner controls. Study IDs are revalidated references, never evidence snapshots. */
export interface PlanningModelControls {
  version: 1;
  center?: { latitude: number; longitude: number };
  radiusKm: number;
  daypart?: `${'weekday' | 'weekend'}_${'morning' | 'afternoon' | 'evening' | 'night'}`;
  sampling: { mode: 'recommended' | 'custom'; directedPairs?: number; referencePairs?: number };
  target: PlanningStudyTarget;
  secondaryTarget?: PlanningStudyTarget;
  digitalAllocations?: { faceId: string; advertiserSpotsPerLoop: number }[];
  studyId?: string;
}

export type PlanBudgetBasis = 'media_only' | 'media_and_production' | 'gross_incl_tax';
export type PlanCommercialModel = 'transparent_fee' | 'principal_margin';
export type PlanPermitMode = 'included' | 'pass_through';
export type PlanJourneyStage = 'brief' | 'mix' | 'hold_send';
export type PlanBillingUnit = 'month' | 'week' | 'day' | 'slot';

export interface PlanExclusions {
  siteIds?: string[];
  areas?: string[];
  vendorNames?: string[];
}

export interface PlanCommercialLineOverride {
  faceId: string;
  /** Client selling total for the flight (used in principal_margin mode). */
  clientMediaTotal?: number;
  /** Production & installation cost for this line. */
  productionCost?: number;
  /** Per-board state signage permit handling (e.g. LASAA). */
  permitMode?: PlanPermitMode;
  /** Pass-through signage permit fee when permitMode === 'pass_through'. */
  permitCost?: number;
  /** Optional per-line inclusive start date (YYYY-MM-DD). */
  startDate?: string;
  /** Optional per-line exclusive end date (YYYY-MM-DD). */
  endDate?: string;
  /** Agency-internal commercial note (buying terms, vendor concessions). NEVER shown to clients. */
  internalNote?: string;
  /** Client-facing schedule note (shown on client schedule and approval view). */
  clientNote?: string;
  /** @deprecated Legacy alias normalized into internalNote (never client-visible). */
  notes?: string;
}

/** Commercial, client-handoff, and guided-journey configuration stored on a draft. */
export interface PlanCommercialConfig {
  version: 1;
  clientOrgId?: string;
  clientName?: string;
  campaignName?: string;
  budgetBasis: PlanBudgetBasis;
  commercialModel: PlanCommercialModel;
  /** Applied only when commercialModel === 'transparent_fee' (0..100). */
  agencyFeePct: number;
  /** VAT / TVA / sales tax rate percentage (0..100, market-defaulted when unset/auto). */
  vatPct: number;
  /** True once planner manually edits vatPct so market changes don't overwrite it. */
  vatCustomized?: boolean;
  /** Campaign-level creative vetting fee (e.g. ARCON in Nigeria). */
  arconVettingFee: number;
  /** Default LASAA / state signage permit handling for lines without an override. */
  permitDefaultMode: PlanPermitMode;
  /** Preferred partner option-hold window in hours. */
  holdWindowHours?: 48 | 72 | 120 | 168;
  /** Org-owned Campaign ID once partner holds or versioned snapshots are created (#1050). */
  linkedCampaignId?: string;
  /** Optional POI Focus toggle (folds former Strategy tab into Stage 1/2). */
  poiFocusEnabled?: boolean;
  /** Last active stage in the 3-stage guided stepper. */
  activeStage?: PlanJourneyStage;
  /** Planner-locked must-have site IDs. */
  mustHaveSiteIds?: string[];
  /** Planner exclusions (never quality rules). */
  exclusions?: PlanExclusions;
  /** Per-face commercial overrides (client rate, production, LASAA permit, flighting). */
  lineOverrides?: PlanCommercialLineOverride[];
}

/** Personal planning interest only: no cached commercial facts or document content. */
export interface AgencyPlanningDraftV1 {
  version: 1;
  planning?: PlanningJourneyContext;
  /** Origin marker only; never document text or provider-sharing consent. */
  briefDerivedContext?: true;
  fitPreferences?: PlanningFitPreferences;
  audiencePlan?: AudiencePlanPreferences;
  modelControls?: PlanningModelControls;
  /** Commercial build-up, client metadata, exclusions, and 3-stage stepper state. */
  commercial?: PlanCommercialConfig;
  /** Informational only: all scores are recalculated from current authorized facts. */
  scoringVersion?: string;
  window: { startDate: string; endDate: string };
  country: string;
  /** Granular multi-location targets (Country / State-Region ADM1 / LGA-District ADM2 / Commercial Market). */
  targetLocations?: PlanningLocationRef[];
  /** Optional per-location budget split controls (auto, %, or fixed currency amount). */
  budgetSplits?: PlanningLocationAllocation[];
  query: string;
  format: string;
  budget: string;
  currency: string;
  faces: { siteId: string; faceId: string; pricingCurrency?: string }[];
}

export interface SavedAgencyPlanningDraft {
  id: string;
  name: string;
  draft: AgencyPlanningDraftV1;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface PlanningDraftList {
  items: SavedAgencyPlanningDraft[];
  limit: number;
}
export interface CreatePlanningDraftInput {
  name: string;
  draft: AgencyPlanningDraftV1;
  /** Retain this UUID across retries of the same create attempt. */
  clientRequestId: string;
}
export interface UpdatePlanningDraftInput {
  name: string;
  draft: AgencyPlanningDraftV1;
  revision: number;
}
