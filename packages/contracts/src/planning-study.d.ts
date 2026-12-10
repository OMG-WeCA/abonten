/** Shared, versioned inputs and outputs for the map-led planning study. End dates are exclusive. */
export interface PlanningStudyPoint {
  longitude: number;
  latitude: number;
}
export interface PlanningStudyDaypart {
  id: string;
  label: string;
  localHour: number;
  dayType?: 'weekday' | 'weekend' | 'all';
}
export type PlanningSecGroup = 'A' | 'B' | 'C1' | 'C2' | 'D' | 'E';
export type PlanningObjective = 'reach' | 'frequency' | 'reach_and_frequency';
export type PlanningLocationKind = 'country' | 'adm1' | 'adm2' | 'market';
export interface PlanningLocationRef {
  id: string;
  kind: PlanningLocationKind;
  countryCode: string;
  name: string;
  parentName?: string;
  center: { latitude: number; longitude: number };
  bbox?: [number, number, number, number];
}
export interface PlanningLocationAllocation {
  locationId: string;
  mode: 'auto' | 'percent' | 'amount';
  value?: number;
  locked?: boolean;
}
export interface PlanningStudyTarget {
  /** Empty controls mean all modeled residents/travel purposes. Zone IDs come from study zones. */
  locations?: number[];
  travelPurposes?: string[];
  ageBands?: string[];
  sex?: 'female' | 'male';
  /** Selected Abonten modeled SEC groups; source/method versions are resolved internally. */
  sec?: { groups: PlanningSecGroup[] };
  household?: {
    parentsOfSchoolChildren?: {
      /** Unresolved ages can be saved; a study requires both bounds. */
      childAgeMin?: number;
      childAgeMax?: number;
      schoolLocation?: { scope: 'study_area'; label?: string };
    };
    /** Explicit chosen TG requirement; offer price never populates this field. */
    economicDescription?: string;
  };
  /** Retained audience requirements without usable qualification evidence. Never ignored. */
  unsupportedCriteria?: string[];
}
export interface PlanningTargetGroup {
  description: string;
  rationale: string;
  criteria: PlanningStudyTarget;
}
export interface PlanningJourneyContext {
  version: 1;
  /** Planner-editable brief; legacy offer text remains readable until consolidated by an edit. */
  brief: { summary: string; offer?: string };
  /** Primary audience: the sole audience optimized by Composite. */
  targetGroup: PlanningTargetGroup;
  secondaryTargetGroup?: PlanningTargetGroup;
  strategy: {
    summary: string;
    rationale: string;
    geography?: { center: PlanningStudyPoint; radiusKm: number };
    dayparts?: PlanningStudyDaypart[];
    objective?: PlanningObjective;
    reachWeight?: number;
    minimumOpportunities?: number;
    coverageGoalPct?: number | null;
  };
  origin: 'manual' | 'ai';
}
/** Only fields stated in an uploaded brief are returned. Missing fields stay unchanged. */
export interface PlanningCampaignTargetPatch {
  /** Additional explicit requirements; preserve unrelated existing requirements when applying. */
  unsupportedCriteria?: string[];
  description?: string;
  ageBands?: string[];
  sex?: 'female' | 'male' | null;
  sec?: { groups: PlanningSecGroup[] };
  travelPurposes?: string[];
  parentsOfSchoolChildren?: {
    childAgeMin?: number;
    childAgeMax?: number;
    schoolLocation?: { scope: 'study_area'; label?: string };
  } | null;
}
export interface PlanningCampaignFieldPatch {
  description?: string;
  primaryTargetGroup?: PlanningCampaignTargetPatch;
  secondaryTargetGroup?: PlanningCampaignTargetPatch | null;
  objective?: PlanningObjective;
  reachWeight?: number;
  minimumOpportunities?: number;
  budget?: { amount?: number; currency?: string };
  flight?: { startDate?: string; endDate?: string };
  countryCode?: string;
  daypartIds?: string[];
}
export interface PlanningBriefFieldsRequest {
  locale?: 'en' | 'fr';
  countryCode: string;
  /** Ephemeral document text submitted by the explicit extraction action. */
  briefText: string;
}
export interface PlanningBriefFieldsResult {
  fields: PlanningCampaignFieldPatch;
  notes: string[];
}

export interface PlanningStudyAssumptions {
  tripsPerPersonPerDay: number;
  participation: number;
  /** Share retaining the same trip pair and route across days. */
  recurrence: number;
  weekendTripMultiplier: number;
}
export interface PlanningStudyRequest {
  countryCode: string;
  planning?: PlanningJourneyContext;
  center: PlanningStudyPoint;
  radiusKm: number;
  timeZone: string;
  flight: { startDate: string; endDate: string };
  budget: { amount: number; currency: string };
  objective: PlanningObjective;
  /** Reach priority weight in [0.1, 0.9] when objective is 'reach_and_frequency' (default 0.5). */
  reachWeight?: number;
  minimumOpportunities: number;
  faces: { siteId: string; faceId: string }[];
  selectedFaceIds?: string[];
  dayparts: PlanningStudyDaypart[];
  sampling: { mode: 'recommended' | 'custom'; directedPairs?: number; referencePairs?: number };
  /** Primary audience. */
  target: PlanningStudyTarget;
  secondaryTarget?: PlanningStudyTarget;
  assumptions: PlanningStudyAssumptions;
  /** Explicit planned advertiser plays, evenly spaced through the recorded loop. */
  /** Optional planner-entered local corridor objective coverage goal (0 < goal <= 100). */
  coverageGoalPct?: number | null;
  digitalAllocations?: { faceId: string; advertiserSpotsPerLoop: number }[];
  confirmPublicRoadTransfer: true;
}
/** Customer input omits internal calibration and normally uses recommended sampling. */
export type PlanningStudyInput = Omit<PlanningStudyRequest, 'assumptions' | 'sampling'> & {
  sampling?: PlanningStudyRequest['sampling'];
};
export interface PlanningStudySource {
  layer: string;
  sourceKey: string;
  version: string;
  referenceYear: number;
  attribution: string;
  licenceUrl: string;
}
export interface PlanningStudyIssue {
  code: string;
  message: string;
  action: string;
  faceId?: string;
}
export type FaceAsTier = 'prime' | 'strong' | 'selective' | 'watch';
export type FaceDaypartEligibility =
  | 'eligible'
  | 'ineligible_unlit'
  | 'ineligible_schedule'
  | 'ineligible_obstructed'
  | 'unresolved';

export interface PlanningStudyFacePeriod {
  daypartId: string;
  direction: 'forward' | 'reverse' | null;
  passingWeight: number;
  directionalWeight: number;
  directionShare: number | null;
  directionalDemand: number | null;
  viewabilityFit: number | null;
  assessmentCoverage: number | null;
  directionalAssessmentCoverage?: number | null;
  daypartEligibility?: FaceDaypartEligibility;
  asTier?: FaceAsTier | null;
  asTierVersion?: string | null;
  timeInViewSeconds: number | null;
  speedKph: number | null;
  visibleDistanceMetres: number | null;
  trafficEvidence: 'indicated' | 'unconfirmed' | 'unavailable';
  unavailableReasons: string[];
}
export interface PlanningStudyFace {
  siteId: string;
  faceId: string;
  siteCode?: string | null;
  siteName: string;
  format?: string | null;
  faceLabel: string;
  longitude: number;
  latitude: number;
  selected: boolean;
  researchReference: boolean;
  commerciallyEligible: boolean;
  commercialReason: string | null;
  flightCost: number | null;
  currency: string;
  availability: 'available' | 'unavailable' | 'unknown';
  approach:
    (PlanningStudyPoint & { bearingDeg: number; halfWidthMetres: number; source: string }) | null;
  profile: Record<string, unknown> | null;
  illumination?: { type: string | null; hours: string | null };
  digital?: {
    spotLengthSeconds: number | null;
    loopLengthSeconds: number | null;
    capacitySpotsPerLoop: number | null;
    advertiserSpotsPerLoop: number | null;
  };
  peakTier?: {
    tier: FaceAsTier;
    daypartId: string;
    directionalDemand: number;
    viewabilityFit: number;
    version: string;
  } | null;
  periods: PlanningStudyFacePeriod[];
}
export interface PlanningStudyDistributionBin {
  opportunities: number;
  people: number;
}
export interface PlanningStudyAudienceScenario {
  id: 'lower' | 'base' | 'higher';
  population: number;
  participatingPopulation: number;
  modeledOtsImpressions: number;
  reach1Plus: number;
  reachNPlus: number;
  reach1PlusPercent: number | null;
  reachNPlusPercent: number | null;
  localPopulation?: number;
  localReach1Plus?: number;
  localReach1PlusPercent?: number | null;
  localReachNPlus?: number;
  localReachNPlusPercent?: number | null;
  feederPopulation?: number;
  feederReach1Plus?: number;
  feederReachNPlus?: number;
  averageOtsFrequency: number | null;
  distribution: PlanningStudyDistributionBin[];
  assumptions: PlanningStudyAssumptions;
}
export interface PlanningStudySamplingCheck {
  directedPairs: number;
  maximumDifferencePp: number | null;
  minimumPassingWeightCoverage: number | null;
  passes: boolean;
}
export interface PlanningStudyResult {
  version: 'integrated-planning-v1';
  studyId: string;
  status: 'ready' | 'partial' | 'unavailable';
  generatedAt: string;
  inputSignature: string;
  countryCode: string;
  flight: { startDate: string; endDate: string };
  timeZone: string;
  objective: PlanningObjective;
  /** Reach priority weight in [0.1, 0.9] when objective is 'reach_and_frequency' (default 0.5). */
  reachWeight?: number;
  minimumOpportunities: number;
  coverageGoalPct?: number | null;
  target: PlanningStudyTarget;
  planning?: PlanningJourneyContext;
  /** Separately reported on the same fixed cohorts; audiences can overlap. */
  secondary?: {
    target: PlanningStudyTarget;
    targeting: PlanningStudyResult['targeting'];
    audience: PlanningStudyResult['audience'];
  };
  targeting: {
    status: 'supported' | 'unavailable';
    population: number | null;
    sources: PlanningStudySource[];
    reasons: string[];
    limitations?: string[];
    sec?: {
      status: 'modeled' | 'unavailable';
      referenceVersion: string;
      method: string;
      geographicGrain: string;
      sources: PlanningStudySource[];
      classifiedShare: number | null;
      unknownShare: number | null;
      /** Unclassified adult mass that could qualify; excludes people under18. */
      unknownPotentialShare: number | null;
      publication: {
        status: 'available' | 'withheld';
        policyVersion: string;
        maximumOptimizerSpreadPp: number;
      };
      identification: {
        optimizerMinPopulation: number;
        optimizerMaxPopulation: number;
        spreadPp: number;
        denominator: 'selected_adults';
      } | null;
      range: { lower: number | null; base: number | null; higher: number | null };
      reasons: string[];
      limitations: string[];
    };
    household?: {
      referenceVersion: string;
      method: string;
      geographicGrain: string | null;
      range: { lower: number | null; base: number | null; higher: number | null };
      schoolCoverage?: {
        mappedSchools: number;
        selectedMappedSchools: number;
        modeledDestinationCoverage: number;
      };
    };
    supportedAgeBands?: string[];
    sexSupported?: boolean;
    sourceResolutionMetres?: number;
    calculationBasis?: string;
  };
  population: {
    residents: number | null;
    coverage: number | null;
    geographicBasis: string;
    modeledPeople: number;
    calibration: 'uncalibrated';
  };
  sources: PlanningStudySource[];
  zones: {
    id: number;
    residents: number | null;
    populationCoverage: number;
    places: Record<string, number>;
    roadPoint: PlanningStudyPoint | null;
    insideStudyArea: boolean;
  }[];
  sampling: {
    mode: 'recommended' | 'custom';
    usedDirectedPairs: number;
    referenceDirectedPairs: number;
    recommendedDirectedPairs: number | null;
    generatedDirectedPairs: number;
    localDirectedPairs: number;
    throughDirectedPairs: number;
    maximumDifferencePp: number | null;
    minimumPassingWeightCoverage: number | null;
    stable: boolean;
    reason: string;
    checks: PlanningStudySamplingCheck[];
    periods: {
      daypartId: string;
      candidateRoutes: number;
      routedPairs: number;
      unresolvedDemandShare: number;
      selectedDemandShare: number;
    }[];
  };
  /** Fixed public road approaches used by the directional-demand percentile. */
  benchmarks?: {
    method: string;
    approaches: {
      id: string;
      longitude: number;
      latitude: number;
      bearingDeg: number;
      halfWidthMetres: number;
      direction: 'forward' | 'reverse';
      source: string;
    }[];
    periods: { daypartId: string; approachCount: number; matchedApproachCount: number }[];
  };
  faces: PlanningStudyFace[];
  routes: {
    id: string;
    pairId: string;
    daypartId: string;
    points: PlanningStudyPoint[];
    pairShare: number;
    demandWeight: number;
    faceIds: string[];
    durationSeconds: number;
    distanceMetres: number;
    durationEvidence: string;
  }[];
  audience: {
    status: 'ready' | 'partial' | 'unavailable';
    includedFacePeriods?: {
      faceId: string;
      daypartId: string;
      assessmentCoverage: number | null;
    }[];
    excludedFacePeriods?: { faceId: string; daypartId: string; reasons: string[] }[];
    coverageBasis?: string;
    basis: 'modeled_ots';
    minimumOpportunities: number;
    scenarios: PlanningStudyAudienceScenario[];
    reasons: string[];
    assumptions: string[];
  };
  composite: {
    status: 'ready' | 'partial' | 'unavailable';
    objective: PlanningObjective;
    reachWeight?: number;
    selectedFaceIds: string[];
    totalCost: number;
    currency: string;
    remainingBudget: number;
    objectivePeople: number;
    objectiveScore?: number;
    totalReach1Plus?: number;
    totalReachNPlus?: number;
    localPopulation?: number | null;
    localReach1Plus?: number | null;
    localReachNPlus?: number | null;
    localCoverage1PlusPct?: number | null;
    localCoverageNPlusPct?: number | null;
    feederReach1Plus?: number | null;
    feederReachNPlus?: number | null;
    costPerThousandTarget?: number | null;
    corridorCeiling?: {
      eligibleFaceCount: number;
      totalCost: number;
      reach1Plus: number;
      reachNPlus: number;
      localReach1PlusPct: number | null;
      localReachNPlusPct: number | null;
    } | null;
    frontierKnee?: {
      cost: number;
      faceIds: string[];
      faceCount: number;
      reach1Plus: number;
      reachNPlus: number;
      objectiveScore: number;
      spendSavedPct: number;
      objectiveCapturePct: number;
    } | null;
    opportunityCost?: {
      currentSelectedCost: number;
      currentSelectedObjectivePeople: number;
      deltaObjectivePeople: number;
      deltaLocalCoveragePp: number | null;
      bestFeasibleCost: number;
    } | null;
    coverageGoal?: {
      goalPct: number;
      achievedLocalPct: number | null;
      gapPp: number | null;
      exceedsCorridorCeiling: boolean;
    } | null;
    /** Optional Pareto frontier across feasible budgets for cross-location campaign optimization. */
    frontier?: {
      cost: number;
      faceIds: string[];
      reach1Plus: number;
      reachNPlus: number;
      objectiveScore: number;
    }[];
    rows: {
      faceId: string;
      order: number;
      flightCost: number;
      incrementalPeople: number;
      totalObjectivePeople: number;
      incrementalReach1Plus?: number;
      totalReach1Plus?: number;
      incrementalReachNPlus?: number;
      totalReachNPlus?: number;
      objectiveScore?: number;
      costPerThousandTarget?: number | null;
      reason: string;
    }[];
    excluded: { faceId: string; reason: string }[];
  };
  issues: PlanningStudyIssue[];
  warnings: string[];
}
export interface PlanningStudyReadiness {
  status: 'ready' | 'partial' | 'unavailable';
  referenceVersion: string;
  footprint: { center: PlanningStudyPoint; radiusKm: number; schoolBasis: string };
  targeting: PlanningStudyResult['targeting'];
  secondary?: { target: PlanningStudyTarget; targeting: PlanningStudyResult['targeting'] };
  population: { residents: number | null; coverage: number | null };
  faces: {
    total: number;
    withViewingProfile: number;
    missing: { faceId: string; issues: string[] }[];
  };
  sources: PlanningStudySource[];
  issues: string[];
}
export interface PlanningStudyJob {
  id: string;
  status: 'queued' | 'running' | 'ready' | 'failed' | 'cancelled';
  createdAt: string;
  updatedAt: string;
  progress: { completed: number; total: number; stage: string };
  request: PlanningStudyRequest;
  error: { message: string; retryable: boolean; code?: string; action?: string } | null;
  result: PlanningStudyResult | null;
}
export interface PlanningStudyEvaluateRequest {
  digitalAllocations?: { faceId: string; advertiserSpotsPerLoop: number }[];
  faceIds: string[];
  minimumOpportunities: number;
  objective?: PlanningObjective;
  reachWeight?: number;
  budget?: { amount: number; currency: string };
  faces?: { siteId: string; faceId: string }[];
  target?: PlanningStudyTarget;
  secondaryTarget?: PlanningStudyTarget | null;
  coverageGoalPct?: number | null;
}

/** POST /studies/:id/compare returns an evaluation without changing the retained study. */
export type PlanningStudyCompareRequest = PlanningStudyEvaluateRequest;

/** Reuses geometry already loaded from GET or the initial completed job. */
export type PlanningStudyEvaluation = Omit<PlanningStudyResult, 'routes'> & {
  routeFaceMatches: { id: string; faceIds: string[] }[];
};

export interface PlanningLocationNode extends PlanningLocationRef {
  parentId?: string;
  listedPartnerSites: number;
  listedPartnerFaces: number;
  totalListedSites: number;
}

export interface PlanningLocationSearchResponse {
  countries: PlanningLocationNode[];
  markets: PlanningLocationNode[];
  admin1: PlanningLocationNode[];
  admin2: PlanningLocationNode[];
}

export interface BudgetSplitRecommendationRequest {
  locations: PlanningLocationRef[];
  flight: { startDate: string; endDate: string };
  budget: { amount: number; currency: string };
  objective: PlanningObjective;
  reachWeight?: number;
  minimumOpportunities?: number;
  lockedAllocations?: { locationId: string; mode: 'percent' | 'amount'; value: number }[];
  /** Optional completed study frontiers per location cluster for post-study cross-location optimization. */
  clusterFrontiers?: {
    locationIds: string[];
    frontier: {
      cost: number;
      faceIds: string[];
      reach1Plus: number;
      reachNPlus: number;
      objectiveScore: number;
    }[];
  }[];
}

export interface BudgetSplitLocationRecommendation {
  locationId: string;
  name: string;
  countryCode: string;
  recommendedAmount: number;
  recommendedPercent: number;
  eligibleFaces: number;
  cheapestFaceCost: number | null;
  availableCapacity: number;
  selectedFaceIds?: string[];
  locked: boolean;
  status: 'allocated' | 'no_listed_inventory' | 'no_available_inventory' | 'below_min_cost' | 'capped';
  reason: string;
}

export interface BudgetSplitRecommendationResult {
  stage: 'pre_study' | 'post_study';
  currency: string;
  totalBudget: number;
  allocatedTotal: number;
  unallocatedReserve: number;
  fxSnapshot?: {
    source: string;
    asOf: string;
    indicative: boolean;
    rates: Record<string, number>;
  };
  locations: BudgetSplitLocationRecommendation[];
  recommendedFaceIds?: string[];
  notes: string[];
}
