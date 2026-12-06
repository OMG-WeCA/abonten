export type PoiCategoryId =
  | 'supermarkets'
  | 'malls'
  | 'open_markets'
  | 'education'
  | 'banks'
  | 'healthcare'
  | 'food_and_drink'
  | 'fuel_and_transit'
  | 'religious'
  | 'custom';

export interface PoiCategoryMeta {
  id: PoiCategoryId;
  labelEn: string;
  labelFr: string;
  descriptionEn: string;
  descriptionFr: string;
  count: number;
}

export interface CustomPoiPin {
  id?: string;
  name: string;
  latitude: number;
  longitude: number;
  category?: string;
  note?: string;
}

export type PoiCoverageStatus =
  | 'covered'
  | 'no_listed_inventory'
  | 'unselected_or_unavailable';

export interface StrategyPoiFeature {
  id: string;
  name: string;
  category: PoiCategoryId;
  rawCategory: string;
  subcategory: string | null;
  latitude: number;
  longitude: number;
  source: 'osm' | 'custom';
  sourceVersion: string | null;
  coverageStatus: PoiCoverageStatus;
  nearestFaceId: string | null;
  nearestFaceCode: string | null;
  nearestFaceDistanceMeters: number | null;
  coveringFaceIds: string[];
  nearbyEligibleFaceCount: number;
  recommendedFloorReserve: number;
}

export interface StrategyInterceptFace {
  siteId: string;
  faceId: string;
  siteCode: string;
  siteName: string;
  faceLabel: string;
  city: string;
  country: string;
  format: string;
  dimensions: string | null;
  latitude: number;
  longitude: number;
  flightCost: number | null;
  currency: string;
  pricingStatus: 'priced' | 'fx_converted' | 'quote_required';
  availabilityStatus: 'available' | 'unavailable' | 'unknown';
  poiCountInRadius: number;
  nearestPoiName: string | null;
  nearestPoiDistanceMeters: number | null;
  coveredPoiIds: string[];
  interceptScore: number;
  corridorReachScore: number;
  rationale: string;
  selectedInActiveScenario: boolean;
}

export type StrategyScenarioId = 'poi_proximity' | 'city_reach' | 'blended';

export interface StrategyScenarioSummary {
  id: StrategyScenarioId;
  name: string;
  badge: string;
  description: string;
  selectedFaceIds: string[];
  selectedSiteIds: string[];
  faceCount: number;
  mediaSpend: number;
  floorActivationReserve: number;
  totalAllocated: number;
  budgetRemaining: number;
  currency: string;
  poisCovered: number;
  totalPois: number;
  poiCoveragePct: number;
  costPerCoveredPoi: number | null;
  modeledInterceptIndex: number;
  corridorReachIndex: number;
  uncoveredGapCount: number;
  unselectedNearbyCount: number;
  excludedUnavailableCount: number;
  excludedUnpricedCount: number;
}

export interface PoiStrategyRequest {
  country: string;
  city?: string;
  categories: PoiCategoryId[];
  chainQuery?: string;
  customPins?: CustomPoiPin[];
  radiusMeters?: 250 | 500 | 1000;
  budget: number;
  currency: string;
  startDate: string;
  endDate: string;
  activeScenario?: StrategyScenarioId;
  poiWeight?: number;
  includeFloorReserve?: boolean;
  floorReservePerGap?: number;
  focusCorridor?: string;
  excludeCorridor?: string;
  daypart?: 'weekday_morning' | 'weekday_evening' | 'weekend_afternoon';
  maxPois?: number;
}

export interface PoiStrategyResponse {
  country: string;
  countryCode: string;
  city: string | null;
  radiusMeters: 250 | 500 | 1000;
  budget: number;
  currency: string;
  flightDays: number;
  activeScenarioId: StrategyScenarioId;
  poiWeight: number;
  includeFloorReserve: boolean;
  floorReservePerGap: number;
  provenance: {
    osmImportVersion: string | null;
    osmReferenceYear: number | null;
    osmFeatureCountInCountry: number;
    customPinCount: number;
    fxAsOf: string | null;
    honestyDisclosure: string;
    warnings: string[];
  };
  scenarios: StrategyScenarioSummary[];
  pois: StrategyPoiFeature[];
  faces: StrategyInterceptFace[];
  mapBounds: {
    north: number;
    south: number;
    east: number;
    west: number;
    centerLat: number;
    centerLng: number;
  } | null;
}

export interface RealtimeVoiceSessionRequest {
  locale: 'en' | 'fr';
  contextKey: string;
  country?: string;
  city?: string;
  budget?: number;
  currency?: string;
  voice?: 'alloy' | 'ash' | 'ballad' | 'cedar' | 'coral' | 'echo' | 'marin' | 'sage' | 'shimmer' | 'verse';
}

export interface RealtimeVoiceSessionResponse {
  sessionId: string;
  clientSecret: string;
  expiresAt: number;
  model: string;
  voice: string;
  leaseSeconds: number;
  maxSessionSeconds: number;
  sessionDeadlineAt: number;
  realtimeUrl: string;
  instructions: string;
  tools: Record<string, unknown>[];
}

export interface RealtimeUsageReportRequest {
  sessionId: string;
  providerResponseId: string;
  usage: Record<string, unknown>;
  durationSeconds?: number;
}

export type RealtimeUiAction =
  | { type: 'plot_poi_strategy'; strategy: PoiStrategyResponse }
  | { type: 'select_scenario'; scenarioId: StrategyScenarioId }
  | { type: 'fly_to'; latitude: number; longitude: number; zoom?: number; label?: string }
  | { type: 'apply_faces_to_plan'; faces: { siteId: string; faceId: string }[]; reserveNote?: string }
  | { type: 'open_tradeoff_drawer'; open: boolean }
  | {
      type: 'sync_study';
      studyId: string;
      center?: { latitude: number; longitude: number };
      radiusKm?: number;
      budget?: string;
      openForecast?: boolean;
    }
  | {
      type: 'set_daypart';
      daypart:
        | 'weekday_morning'
        | 'weekday_afternoon'
        | 'weekday_evening'
        | 'weekend_morning'
        | 'weekend_afternoon'
        | 'weekend_evening';
    }
  | { type: 'open_tab'; tab: 'inventory' | 'strategy' | 'models' | 'plan' }
  | { type: 'apply_acs_recommendation'; faces: { siteId: string; faceId: string }[] }
  | {
      type: 'update_plan_brief';
      budget?: string;
      currency?: string;
      startDate?: string;
      endDate?: string;
      objective?: 'reach' | 'frequency' | 'reach_and_frequency';
    };

export interface RealtimeToolCallRequest {
  sessionId: string;
  callId: string;
  contextKey: string;
  toolName: string;
  arguments: Record<string, unknown>;
  locale: 'en' | 'fr';
  currentPlan?: {
    country?: string;
    city?: string;
    budget?: number;
    currency?: string;
    startDate?: string;
    endDate?: string;
    selectedFaceIds?: string[];
    studyId?: string;
    center?: { latitude: number; longitude: number };
    radiusKm?: number;
    candidates?: { siteId: string; faceId: string }[];
    objective?: 'reach' | 'frequency' | 'reach_and_frequency';
    minimumOpportunities?: number;
    target?: Record<string, unknown>;
  };
}

export interface RealtimeToolCallResponse {
  sessionId: string;
  callId: string;
  contextKey: string;
  toolName: string;
  status: 'succeeded' | 'failed';
  deduplicated?: boolean;
  label: string;
  output: Record<string, unknown>;
  uiActions: RealtimeUiAction[];
  error?: { code: string; message: string };
}
