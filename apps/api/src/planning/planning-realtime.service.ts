import {
  BadGatewayException,
  BadRequestException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type {
  MapLayerVisibility,
  MapPinnedPlace,
  PoiCategoryId,
  PoiStrategyRequest,
  PoiStrategyResponse,
  RealtimeToolCallRequest,
  RealtimeToolCallResponse,
  RealtimeUiAction,
  RealtimeUsageReportRequest,
  RealtimeVoiceSessionRequest,
  RealtimeVoiceSessionResponse,
  StrategyScenarioId,
} from '@abonten/contracts/poi-strategy';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { AiUsageService, parseOpenAiUsage } from '../common/ai-usage.service';
import { DatabaseService } from '../common/database.service';
import { RedisService } from '../common/redis.service';
import { findMarket } from '../common/supported-markets';
import { MarketplaceService } from '../marketplace/marketplace.service';
import { BUSINESS_CAMPAIGN_PERIODS } from './planning-brief-fields';
import { PlanningDraftsService } from './planning-drafts.service';
import { PlanningStudyService } from './planning-study.service';
import { normalizeStudy } from './planning-study.validation';
import { PoiStrategyService } from './poi-strategy.service';
import type { PlanningStudyJob } from '@abonten/contracts/planning-study';

export const REALTIME_RUNTIME = Symbol('REALTIME_RUNTIME');
export interface RealtimeRuntime {
  fetch: typeof fetch;
  timeoutMs: number;
}

export interface RealtimeActor {
  user: AuthenticatedUser;
  orgId: string;
}

interface RealtimeLeaseRecord {
  sessionId: string;
  liveSessionId?: string;
  protocol: 'live' | 'realtime';
  userId: string;
  orgId: string;
  contextKey: string;
  locale: 'en' | 'fr';
  model: string;
  delegationModel?: string;
  createdAt: number;
  maxSessionSeconds: number;
  expiresAtMs: number;
}

interface CachedToolReceipt {
  status: 'running' | 'completed';
  response?: RealtimeToolCallResponse;
}

interface StoredSessionStrategy {
  country: string;
  city: string | null;
  radiusMeters: 250 | 500 | 1000;
  budget: number;
  currency: string;
  scenarios: Array<{
    id: StrategyScenarioId;
    selectedFaces: Array<{ siteId: string; faceId: string }>;
    mediaSpend: number;
    floorActivationReserve: number;
    poisCovered: number;
    totalPois: number;
    uncoveredGapCount: number;
  }>;
}

const DEFAULT_LIVE_MODEL = 'gpt-live-1.1';
const DEFAULT_DELEGATION_MODEL = 'gpt-6.2-sol';
const DEFAULT_DELEGATION_REASONING_EFFORT: 'low' | 'medium' | 'high' = 'medium';
const DEFAULT_STANDBY_IDLE_SECONDS = 30;
const DEFAULT_VOICE = 'cedar';
const ALLOWED_VOICES = new Set([
  'alloy',
  'ash',
  'ballad',
  'cedar',
  'coral',
  'echo',
  'marin',
  'sage',
  'shimmer',
  'verse',
]);
const LEASE_TTL_SECONDS = 900;
const CALL_RECEIPT_TTL_SECONDS = 1800;
const MAX_CONCURRENT_SESSIONS_PER_USER = 2;

const KNOWN_CORRIDORS: Record<string, { latitude: number; longitude: number; zoom: number; label: string }> = {
  lagos: { latitude: 6.5244, longitude: 3.3792, zoom: 12, label: 'Lagos Metro' },
  ikeja: { latitude: 6.6018, longitude: 3.3515, zoom: 13, label: 'Ikeja Corridor' },
  lekki: { latitude: 6.4474, longitude: 3.4723, zoom: 13, label: 'Lekki Phase 1 / Expressway' },
  'victoria island': { latitude: 6.4281, longitude: 3.4219, zoom: 14, label: 'Victoria Island' },
  vi: { latitude: 6.4281, longitude: 3.4219, zoom: 14, label: 'Victoria Island' },
  ikoyi: { latitude: 6.4549, longitude: 3.4346, zoom: 14, label: 'Ikoyi' },
  surulere: { latitude: 6.4969, longitude: 3.3568, zoom: 13, label: 'Surulere' },
  yaba: { latitude: 6.5095, longitude: 3.3711, zoom: 14, label: 'Yaba' },
  apapa: { latitude: 6.4488, longitude: 3.359, zoom: 13, label: 'Apapa' },
  ajah: { latitude: 6.4698, longitude: 3.5852, zoom: 13, label: 'Ajah' },
  abuja: { latitude: 9.0765, longitude: 7.3986, zoom: 12, label: 'Abuja FCT' },
  'port harcourt': { latitude: 4.8156, longitude: 7.0498, zoom: 12, label: 'Port Harcourt' },
  accra: { latitude: 5.6037, longitude: -0.187, zoom: 12, label: 'Accra Metro' },
  osu: { latitude: 5.556, longitude: -0.181, zoom: 14, label: 'Osu Oxford Street' },
  'airport city': { latitude: 5.605, longitude: -0.175, zoom: 14, label: 'Airport City Accra' },
  'east legon': { latitude: 5.6358, longitude: -0.1558, zoom: 13, label: 'East Legon' },
  kumasi: { latitude: 6.6885, longitude: -1.6244, zoom: 12, label: 'Kumasi' },
  douala: { latitude: 4.0511, longitude: 9.7679, zoom: 12, label: 'Douala' },
  yaounde: { latitude: 3.848, longitude: 11.5021, zoom: 12, label: 'Yaoundé' },
  abidjan: { latitude: 5.3599, longitude: -4.0083, zoom: 12, label: 'Abidjan' },
  plateau: { latitude: 5.3235, longitude: -4.0226, zoom: 14, label: 'Abidjan Plateau' },
  cocody: { latitude: 5.3496, longitude: -3.9873, zoom: 13, label: 'Cocody' },
  cotonou: { latitude: 6.3703, longitude: 2.3912, zoom: 12, label: 'Cotonou' },
};

const VALID_CATEGORIES: PoiCategoryId[] = [
  'supermarkets',
  'malls',
  'open_markets',
  'education',
  'banks',
  'healthcare',
  'food_and_drink',
  'fuel_and_transit',
  'religious',
];

export const REALTIME_COPLANNER_TOOLS: Record<string, unknown>[] = [
  {
    type: 'function',
    name: 'get_poi_categories',
    description:
      'List available real map-sourced OpenStreetMap POI categories and feature counts for a country and optional city.',
    parameters: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Market country name or ISO code, e.g. Nigeria, Ghana, NG, GH.' },
        city: { type: 'string', description: 'Optional city name, e.g. Lagos, Accra, Douala.' },
      },
      required: ['country'],
    },
  },
  {
    type: 'function',
    name: 'evaluate_poi_strategy',
    description:
      'Evaluate map-sourced POI retail-intercept strategy against real listed Abonten inventory, plot covered POI trade-zone rings and uncovered floor-gap rings directly onto the live map, and compute Shop-Lift Proximity, Broad City Reach, and Blended scenarios.',
    parameters: {
      type: 'object',
      properties: {
        country: { type: 'string', description: 'Country name or ISO code (e.g. Nigeria, Ghana, Cameroon, Benin, Cote dIvoire).' },
        city: { type: 'string', description: 'Target city (e.g. Lagos, Accra, Douala).' },
        categories: {
          type: 'array',
          items: { type: 'string', enum: VALID_CATEGORIES },
          description: 'POI categories to target (e.g. ["supermarkets"] or ["supermarkets","malls"]).',
        },
        chainQuery: {
          type: 'string',
          description: 'Optional comma-separated retail chain filter, e.g. "Shoprite, Spar, Justrite".',
        },
        radiusMeters: {
          type: 'integer',
          enum: [250, 500, 1000],
          description: 'Trade-zone proximity radius around each POI in meters (default 500).',
        },
        budget: { type: 'number', description: 'Campaign budget in the target currency.' },
        currency: { type: 'string', description: 'Currency code (NGN, GHS, XAF, XOF, USD, EUR).' },
        activeScenario: {
          type: 'string',
          enum: ['poi_proximity', 'city_reach', 'blended'],
          description: 'Preferred scenario to highlight on the map.',
        },
        poiWeight: {
          type: 'number',
          description: 'Weight from 0 to 100 for Blended mode (100 = pure POI intercept, 0 = pure city reach).',
        },
        includeFloorReserve: {
          type: 'boolean',
          description: 'Whether to reserve advisory budget for uncovered retail floor activation gaps.',
        },
        focusCorridor: {
          type: 'string',
          description: 'Optional corridor or district name to boost (e.g. "Lekki", "Ikeja", "Victoria Island").',
        },
        excludeCorridor: {
          type: 'string',
          description: 'Optional corridor or district name to exclude or de-prioritize.',
        },
        daypart: {
          type: 'string',
          enum: ['weekday_morning', 'weekday_evening', 'weekend_afternoon'],
        },
      },
      required: ['country', 'categories'],
    },
  },
  {
    type: 'function',
    name: 'compare_scenarios',
    description:
      'Run the strategy and open the docked Side-by-Side Scenario Trade-Off Drawer so the user can visually compare Shop-Lift Proximity, Broad City Reach, and Blended budgets.',
    parameters: {
      type: 'object',
      properties: {
        country: { type: 'string' },
        city: { type: 'string' },
        categories: {
          type: 'array',
          items: { type: 'string', enum: VALID_CATEGORIES },
        },
        chainQuery: { type: 'string' },
        radiusMeters: { type: 'integer', enum: [250, 500, 1000] },
        budget: { type: 'number' },
        currency: { type: 'string' },
        poiWeight: { type: 'number' },
        includeFloorReserve: { type: 'boolean' },
        focusCorridor: { type: 'string' },
      },
      required: ['country', 'categories'],
    },
  },
  {
    type: 'function',
    name: 'select_strategy_scenario',
    description:
      'Switch the active scenario highlighted on the map (poi_proximity, city_reach, or blended) and optionally apply its bookable OOH faces straight into the working campaign plan.',
    parameters: {
      type: 'object',
      properties: {
        scenarioId: { type: 'string', enum: ['poi_proximity', 'city_reach', 'blended'] },
        applyToPlan: {
          type: 'boolean',
          description: 'Set true only when the planner asks to apply/load the scenario boards into their campaign plan.',
        },
        country: { type: 'string' },
        city: { type: 'string' },
        categories: {
          type: 'array',
          items: { type: 'string', enum: VALID_CATEGORIES },
        },
        chainQuery: { type: 'string' },
        radiusMeters: { type: 'integer', enum: [250, 500, 1000] },
        budget: { type: 'number' },
        currency: { type: 'string' },
      },
      required: ['scenarioId'],
    },
  },
  {
    type: 'function',
    name: 'focus_map_corridor',
    description:
      'Fly the live planning map camera to a specific West or Central African district, corridor, or coordinate pair.',
    parameters: {
      type: 'object',
      properties: {
        corridor: { type: 'string', description: 'District or city name (e.g. Ikeja, Lekki, Victoria Island, Osu, Douala).' },
        latitude: { type: 'number' },
        longitude: { type: 'number' },
        zoom: { type: 'integer', minimum: 10, maximum: 16 },
      },
    },
  },
  {
    type: 'function',
    name: 'find_listed_faces',
    description:
      'Search authorized listed Abonten OOH inventory in a city or corridor to answer questions about specific billboards, LED screens, or formats.',
    parameters: {
      type: 'object',
      properties: {
        country: { type: 'string' },
        city: { type: 'string' },
        search: { type: 'string' },
        format: { type: 'string' },
      },
    },
  },
  {
    type: 'function',
    name: 'toggle_tradeoff_drawer',
    description: 'Open or close the docked Trade-Off Co-Planner Drawer beside the live map.',
    parameters: {
      type: 'object',
      properties: {
        open: { type: 'boolean' },
      },
      required: ['open'],
    },
  },
  {
    type: 'function',
    name: 'run_adtm_acs_study',
    description:
      'Run the ADTM (Abonten Directional Traffic Model), AAM (Audience Model), and ACS (Abonten Composite Score) forecast study for the current campaign corridor so directional traffic flow arrows and gold ACS billboard recommendations render live on the map.',
    parameters: {
      type: 'object',
      properties: {
        corridor: {
          type: 'string',
          description: 'Optional corridor or city name to center the study (e.g. Ikeja, Lekki, Victoria Island, Lagos, Accra).',
        },
        latitude: { type: 'number' },
        longitude: { type: 'number' },
        radiusKm: {
          type: 'number',
          description: 'Local corridor study radius in km (0.5 to 10, default 6). Values above 10 are clamped to 10.',
        },
        budget: { type: 'number', description: 'Campaign budget amount if not already set in the brief.' },
        currency: { type: 'string', description: 'Currency code (NGN, GHS, XAF, XOF, USD, EUR).' },
        objective: {
          type: 'string',
          enum: ['reach', 'frequency', 'reach_and_frequency'],
          description: 'Campaign optimization objective for ACS.',
        },
        minimumOpportunities: {
          type: 'integer',
          description: 'Minimum OTS frequency threshold N+ (e.g. 3 or 4).',
        },
        daypart: {
          type: 'string',
          enum: [
            'weekday_morning',
            'weekday_afternoon',
            'weekday_evening',
            'weekend_morning',
            'weekend_afternoon',
            'weekend_evening',
          ],
          description: 'Optional daypart to highlight immediately on the live ADTM flow map.',
        },
        openForecastPanel: {
          type: 'boolean',
          description: 'Set true to open the Forecast rail panel alongside the map.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'inspect_adtm_acs_study',
    description:
      'Read live progress or completed results from the current ADTM / AAM / ACS study, including directional traffic demand per top board, modeled target population, 1+ reach, N+ reach, average frequency, and ACS recommended faces + cost.',
    parameters: {
      type: 'object',
      properties: {
        studyId: { type: 'string', description: 'Optional study UUID; defaults to the active study.' },
        daypart: {
          type: 'string',
          enum: [
            'weekday_morning',
            'weekday_afternoon',
            'weekday_evening',
            'weekend_morning',
            'weekend_afternoon',
            'weekend_evening',
          ],
          description: 'Optional daypart to inspect and display on the map.',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'apply_acs_recommendation',
    description:
      'Apply the completed ADTM/AAM/ACS study’s recommended ACS billboard faces directly into the planner’s working campaign plan.',
    parameters: {
      type: 'object',
      properties: {
        studyId: { type: 'string', description: 'Optional study UUID; defaults to the active study.' },
      },
    },
  },
  {
    type: 'function',
    name: 'set_map_daypart',
    description:
      'Switch the live map’s ADTM directional traffic flow overlay to a specific daypart (weekday/weekend morning, afternoon, or evening).',
    parameters: {
      type: 'object',
      properties: {
        daypart: {
          type: 'string',
          enum: [
            'weekday_morning',
            'weekday_afternoon',
            'weekday_evening',
            'weekend_morning',
            'weekend_afternoon',
            'weekend_evening',
          ],
        },
      },
      required: ['daypart'],
    },
  },
  {
    type: 'function',
    name: 'open_workspace_tab',
    description:
      'Open one of the /planner workspace panels (inventory, strategy for POI intelligence, models for ADTM/AAM/ACS Forecast, or plan for the campaign cart).',
    parameters: {
      type: 'object',
      properties: {
        tab: { type: 'string', enum: ['inventory', 'strategy', 'models', 'plan'] },
      },
      required: ['tab'],
    },
  },
  {
    type: 'function',
    name: 'update_campaign_brief',
    description:
      'Update the working campaign brief budget, currency, flight dates, or reach/frequency objective live in the workspace.',
    parameters: {
      type: 'object',
      properties: {
        budget: { type: 'number' },
        currency: { type: 'string' },
        startDate: { type: 'string', description: 'YYYY-MM-DD' },
        endDate: { type: 'string', description: 'YYYY-MM-DD (exclusive end date or day after last campaign day)' },
        objective: { type: 'string', enum: ['reach', 'frequency', 'reach_and_frequency'] },
      },
    },
  },
  {
    type: 'function',
    name: 'search_and_pin_pois',
    description:
      'Search real places and points of interest using Mapbox Places API + local venue data (e.g., bars, lounges, nightclubs, restaurants, hotels, malls, stadiums, supermarkets, or specific named landmarks like "Eko Hotel", "Ikeja City Mall", "Surulere National Stadium") and drop labeled pins with optional proximity rings directly onto the live map.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            'Place search query or venue type (e.g. "bar lounge", "nightclub", "restaurant", "hotel", "Ikeja City Mall", "Shoprite", "stadium").',
        },
        area: {
          type: 'string',
          description:
            'Optional neighborhood, corridor, or city to focus the search (e.g. "Victoria Island", "Lekki", "Ikeja", "Surulere", "Yaba", "Lagos"). Defaults to the user’s current map viewport.',
        },
        mode: {
          type: 'string',
          enum: ['replace', 'append'],
          description: 'Whether to replace existing pinned places or append new pins (default: replace).',
        },
        radiusMeters: {
          type: 'number',
          description: 'Optional proximity ring radius around each pinned place in meters (e.g. 500 or 1000). Set 0 for pins without rings.',
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of places to pin (1 to 30, default 15).',
        },
      },
      required: ['query'],
    },
  },
  {
    type: 'function',
    name: 'clear_pinned_pois',
    description: 'Remove all custom Mapbox/venue pinned places from the map.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
  {
    type: 'function',
    name: 'set_map_layers',
    description:
      'Turn map markers and overlays on or off so the user sees only what is relevant. Use relevantOnly=true to hide all unselected background inventory dots and highlight only recommended/in-plan boards and active POIs/pinned places.',
    parameters: {
      type: 'object',
      properties: {
        relevantOnly: {
          type: 'boolean',
          description: 'Quick preset: true hides unselected background billboard dots so only recommended, in-plan, and selected boards plus active POIs/pins are shown; false restores all inventory boards.',
        },
        unselectedBoards: { type: 'boolean', description: 'Show/hide unselected background inventory billboard dots.' },
        recommendedBoards: { type: 'boolean', description: 'Show/hide gold ACS recommended billboards.' },
        inPlanBoards: { type: 'boolean', description: 'Show/hide billboards currently in the campaign plan.' },
        pois: { type: 'boolean', description: 'Show/hide Strategy POI markers.' },
        poiRings: { type: 'boolean', description: 'Show/hide POI proximity rings.' },
        customPlaces: { type: 'boolean', description: 'Show/hide custom Mapbox/venue pinned places.' },
        trafficFlows: { type: 'boolean', description: 'Show/hide ADTM directional traffic flow lines.' },
        corridorRings: { type: 'boolean', description: 'Show/hide local/feeder corridor rings.' },
        boardFormat: {
          type: 'string',
          enum: ['all', 'digital_led', 'static', '3d'],
          description: 'Filter visible billboard markers by format (e.g. digital_led for illuminated night campaigns).',
        },
      },
    },
  },
  {
    type: 'function',
    name: 'get_map_screen_state',
    description:
      'Inspect exactly what is currently visible on the user’s map and workspace screen: map viewport bounds/center/zoom, visible board count, active tab, active daypart, toggled layers, inspected board, pinned places, plotted POI strategy, and live ADTM/AAM/ACS forecast status & results.',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
];

function buildRealtimeInstructions(locale: 'en' | 'fr', contextHint: {
  country?: string;
  city?: string;
  budget?: number;
  currency?: string;
}): string {
  const langRule =
    locale === 'fr'
      ? 'Speak naturally in French with a relaxed, sharp colleague tone.'
      : 'Speak naturally in English with a relaxed, sharp colleague tone.';
  const contextLine = [
    contextHint.country ? `Market: ${contextHint.country}` : null,
    contextHint.city ? `City: ${contextHint.city}` : null,
    contextHint.budget && contextHint.currency
      ? `Working budget: ${contextHint.currency} ${contextHint.budget.toLocaleString('en-US')}`
      : null,
  ]
    .filter(Boolean)
    .join(' | ');

  return [
    'You are Abonten Co-Planner, a sharp, easygoing outdoor advertising strategist working live with the user over an interactive map of West and Central Africa.',
    langRule,
    contextLine ? `Current workspace context: ${contextLine}.` : '',
    'Sound like a real human partner sitting beside them — warm, quick-witted, and comfortable with light banter, greetings, small talk, or thinking out loud about a client brief before touching the map. You do not need to fire a tool if they are just saying hello, joking around, or chatting through an idea.',
    'Screen & Map Awareness: You receive live [WORKSPACE UPDATE] messages whenever the user pans/zooms the map, toggles layers, or finishes a forecast, and you can call get_map_screen_state anytime to see the exact viewport, active tab, visible layers, pinned places, and forecast status. Never guess what is on screen — read it.',
    'Places & Map Decluttering: Use search_and_pin_pois to find and mark real venues (bars, lounges, nightclubs, restaurants, hotels, malls, stadiums, named landmarks) using Mapbox Places + local POI data instead of guessing with find_listed_faces. Use set_map_layers (e.g. relevantOnly: true, unselectedBoards: false, boardFormat: "digital_led") whenever the user asks to hide clutter or focus only on relevant markers.',
    'ADTM / AAM / ACS Forecast Rules: Study radius must stay between 0.5 and 10 km. Once run_adtm_acs_study starts a background forecast, DO NOT repeatedly poll inspect_adtm_acs_study in a loop — tell the user briefly that the forecast is running, and wait because the workspace automatically pushes a [FORECAST COMPLETED] update with full ACS picks, 1+ reach, and N+ reach the instant it finishes.',
    'Keep spoken turns natural and punchy (a couple of sentences unless they want a deeper dive) — give the real insight, the trade-off, and a smart next move instead of reading out raw lists or IDs. Rely on tool outputs for real numbers; distinguish modeled spatial indicators from POS lift, and leave final booking or payment actions to the user.',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function asString(value: unknown, maxLen = 160): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLen) return undefined;
  return trimmed;
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function defaultFlightDates(): { startDate: string; endDate: string } {
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 14));
  const end = new Date(start.getTime() + 28 * 86_400_000);
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
  };
}

@Injectable()
export class PlanningRealtimeService {
  private readonly runtime: RealtimeRuntime;

  constructor(
    private readonly config: ConfigService,
    private readonly redis: RedisService,
    private readonly drafts: PlanningDraftsService,
    private readonly poiStrategy: PoiStrategyService,
    private readonly marketplace: MarketplaceService,
    @Optional() @Inject(REALTIME_RUNTIME) runtime?: RealtimeRuntime,
    @Optional() private readonly db?: DatabaseService,
    @Optional() private readonly aiUsage?: AiUsageService,
    @Optional() private readonly studies?: PlanningStudyService,
  ) {
    this.runtime = runtime ?? { fetch: globalThis.fetch.bind(globalThis), timeoutMs: 20_000 };
  }

  get apiKey(): string {
    return (this.config.get<string>('OPENAI_API_KEY') ?? '').trim();
  }

  get model(): string {
    return (
      this.config.get<string>('OPENAI_LIVE_MODEL') ??
      this.config.get<string>('OPENAI_REALTIME_MODEL') ??
      DEFAULT_LIVE_MODEL
    ).trim();
  }

  get isLiveProtocol(): boolean {
    return this.model.toLowerCase().startsWith('gpt-live');
  }

  get delegationModel(): string {
    return (
      this.config.get<string>('OPENAI_LIVE_DELEGATION_MODEL') ?? DEFAULT_DELEGATION_MODEL
    ).trim();
  }

  get delegationReasoningEffort(): 'low' | 'medium' | 'high' {
    const raw = (
      this.config.get<string>('OPENAI_LIVE_REASONING_EFFORT') ?? DEFAULT_DELEGATION_REASONING_EFFORT
    )
      .trim()
      .toLowerCase();
    return raw === 'low' || raw === 'high' ? raw : 'medium';
  }

  get configured(): boolean {
    const flag = (this.config.get<string>('OPENAI_REALTIME_ENABLED') ?? 'true').trim().toLowerCase();
    return Boolean(this.apiKey) && flag !== 'false' && flag !== '0';
  }

  async getOrgVoicePolicy(
    orgId: string,
  ): Promise<{ enabled: boolean; maxSessionMinutes: number }> {
    if (!orgId) return { enabled: false, maxSessionMinutes: 15 };
    if (!this.db) {
      // Unit tests without a DB instance explicitly control availability via env config
      return { enabled: true, maxSessionMinutes: 15 };
    }
    const rows: Array<{ live_voice_enabled: boolean; live_voice_max_session_minutes: number }> =
      await this.db.transaction((manager) =>
        manager.query(
          `SELECT live_voice_enabled, live_voice_max_session_minutes
             FROM organizations
            WHERE id::text = $1::text
              AND status = 'active'
            LIMIT 1`,
          [orgId],
        ),
      );
    const row = rows[0];
    if (!row) return { enabled: false, maxSessionMinutes: 15 };
    const mins = Math.min(60, Math.max(1, Number(row.live_voice_max_session_minutes ?? 15)));
    return {
      enabled: Boolean(row.live_voice_enabled),
      maxSessionMinutes: mins,
    };
  }

  status() {
    return {
      realtimeAvailable: this.configured,
      realtimeModel: this.configured ? this.model : null,
      realtimeMaxSessionSeconds: this.configured ? LEASE_TTL_SECONDS : null,
    };
  }

  async statusForOrg(orgId: string) {
    if (!this.configured) {
      return {
        realtimeAvailable: false,
        realtimeModel: null,
        realtimeMaxSessionSeconds: null,
      };
    }
    const policy = await this.getOrgVoicePolicy(orgId);
    if (!policy.enabled) {
      return {
        realtimeAvailable: false,
        realtimeModel: null,
        realtimeMaxSessionSeconds: null,
      };
    }
    return {
      realtimeAvailable: true,
      realtimeModel: this.model,
      realtimeMaxSessionSeconds: policy.maxSessionMinutes * 60,
    };
  }

  private leaseKey(sessionId: string): string {
    return `realtime:v1:lease:${sessionId}`;
  }

  private userSessionsKey(orgId: string, userId: string): string {
    return `realtime:v1:user:${orgId}:${userId}:sessions`;
  }

  private callKey(sessionId: string, callId: string): string {
    return `realtime:v1:call:${sessionId}:${callId}`;
  }

  private sessionStrategyKey(sessionId: string): string {
    return `realtime:v1:strategy:${sessionId}`;
  }

  async createSession(
    actor: RealtimeActor,
    rawBody: unknown,
  ): Promise<RealtimeVoiceSessionResponse> {
    if (!actor.orgId) {
      throw new ForbiddenException('Active agency organization is required.');
    }
    await this.drafts.list({ userId: actor.user.userId, organizationId: actor.orgId });

    if (!this.configured) {
      throw new ServiceUnavailableException(
        'Live Voice Co-Planner is currently unavailable. Text Co-Planner and manual planning remain active.',
      );
    }

    const policy = await this.getOrgVoicePolicy(actor.orgId);
    if (!policy.enabled) {
      throw new ForbiddenException(
        'Live voice co-planning is disabled for this organization. Ask a platform administrator to enable it.',
      );
    }
    const maxSessionSeconds = policy.maxSessionMinutes * 60;
    const nowMs = Date.now();
    const sessionDeadlineAt = nowMs + maxSessionSeconds * 1000;

    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Partial<RealtimeVoiceSessionRequest>;
    const locale: 'en' | 'fr' = body.locale === 'fr' ? 'fr' : 'en';
    const contextKey = asString(body.contextKey, 2000) ?? `planner:${actor.orgId}`;
    const configuredDefaultVoice =
      (this.config.get<string>('OPENAI_REALTIME_VOICE') ?? DEFAULT_VOICE).trim().toLowerCase();
    const fallbackVoice = ALLOWED_VOICES.has(configuredDefaultVoice)
      ? configuredDefaultVoice
      : DEFAULT_VOICE;
    const requestedVoice = asString(body.voice, 32)?.toLowerCase() ?? fallbackVoice;
    const voice = ALLOWED_VOICES.has(requestedVoice) ? requestedVoice : fallbackVoice;

    // Reserve session slot BEFORE calling OpenAI to prevent concurrent minting races (rollback on error)
    const sessionId = randomUUID();
    const userKey = this.userSessionsKey(actor.orgId, actor.user.userId);
    const existingIds = await this.redis.instance.smembers(userKey);
    for (const sid of existingIds) {
      const stillAlive = await this.redis.instance.exists(this.leaseKey(sid));
      if (!stillAlive) {
        await this.redis.instance.srem(userKey, sid);
      }
    }
    const lease: RealtimeLeaseRecord = {
      sessionId,
      protocol: this.isLiveProtocol ? 'live' : 'realtime',
      userId: actor.user.userId,
      orgId: actor.orgId,
      contextKey,
      locale,
      model: this.model,
      ...(this.isLiveProtocol ? { delegationModel: this.delegationModel } : {}),
      createdAt: nowMs,
      maxSessionSeconds,
      expiresAtMs: sessionDeadlineAt,
    };
    await this.redis.instance.set(
      this.leaseKey(sessionId),
      JSON.stringify(lease),
      'EX',
      maxSessionSeconds,
    );
    await this.redis.instance.sadd(userKey, sessionId);
    await this.redis.instance.expire(userKey, Math.max(LEASE_TTL_SECONDS, maxSessionSeconds) + 60);

    const releaseReservedSlot = async () => {
      await this.redis.instance.del(this.leaseKey(sessionId));
      await this.redis.instance.srem(userKey, sessionId);
    };

    const currentMembers = await this.redis.instance.smembers(userKey);
    if (currentMembers.length > MAX_CONCURRENT_SESSIONS_PER_USER) {
      await releaseReservedSlot();
      throw new HttpException(
        `Maximum ${MAX_CONCURRENT_SESSIONS_PER_USER} concurrent live voice sessions reached. End an active session first.`,
        429,
      );
    }

    const instructions = buildRealtimeInstructions(locale, {
      country: asString(body.country, 80),
      city: asString(body.city, 80),
      budget: asNumber(body.budget),
      currency: asString(body.currency, 8),
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.runtime.timeoutMs);

    // Primary path: OpenAI GPT-Live (`/v1/live/sessions`) with full-duplex voice,
    // WebRTC standby billing ($0.02/min idle vs $0.05/min active), and Responses delegation
    // to `gpt-6.2-sol` with `reasoning.effort = "medium"`.
    if (this.isLiveProtocol) {
      const rawSdp = typeof body.sdp === 'string' ? body.sdp : '';
      const offerSdp = rawSdp.trim()
        ? `${rawSdp.replace(/\r?\n/g, '\r\n').trimEnd()}\r\n`
        : '';
      if (!offerSdp) {
        await releaseReservedSlot();
        clearTimeout(timer);
        throw new BadRequestException('WebRTC SDP offer (sdp) is required to start a live voice session.');
      }

      let liveSessionId = '';
      let sdpAnswer = '';
      try {
        const res = await this.runtime.fetch('https://api.openai.com/v1/live/sessions', {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            session: {
              model: this.model,
              instructions,
              audio: {
                output: {
                  voice,
                },
              },
              idle_timeout_s: DEFAULT_STANDBY_IDLE_SECONDS,
              wake_policy: { type: 'speech' },
              delegation: {
                type: 'responses',
                responses: {
                  model: this.delegationModel,
                  reasoning: { effort: this.delegationReasoningEffort },
                  tools: REALTIME_COPLANNER_TOOLS,
                },
              },
              client: {
                data_channel: {
                  allowed_client_events: [
                    'response.item.create',
                    'response.create',
                    'session.input_audio.mute',
                    'session.input_audio.unmute',
                    'session.close',
                  ],
                  allowed_server_events: 'all',
                },
              },
            },
            transport: {
              type: 'webrtc',
              sdp: offerSdp,
            },
          }),
          signal: controller.signal,
        });

        if (!res.ok) {
          const errText = await res.text().catch(() => '');
          if (res.status === 429) {
            throw new HttpException('Voice service is busy. Please try again in a moment.', 429);
          }
          if (res.status === 401 || res.status === 403) {
            throw new ServiceUnavailableException(
              'Voice credentials are not authorized for OpenAI GPT-Live.',
            );
          }
          throw new BadGatewayException(
            `Could not initialize GPT-Live session (upstream HTTP ${res.status}${errText ? `: ${errText.slice(0, 160)}` : ''}).`,
          );
        }

        const payload = (await res.json()) as {
          session?: { id?: string };
          transport?: { type?: string; sdp?: string };
        };
        liveSessionId = payload.session?.id ?? '';
        sdpAnswer = payload.transport?.sdp ?? '';
        if (!sdpAnswer) {
          throw new BadGatewayException('OpenAI GPT-Live did not return a WebRTC SDP answer.');
        }

        lease.liveSessionId = liveSessionId || undefined;
        await this.redis.instance.set(
          this.leaseKey(sessionId),
          JSON.stringify(lease),
          'EX',
          maxSessionSeconds,
        );
      } catch (error) {
        await releaseReservedSlot();
        if (error instanceof HttpException) throw error;
        throw new BadGatewayException('Could not reach OpenAI GPT-Live service.');
      } finally {
        clearTimeout(timer);
      }

      return {
        sessionId,
        protocol: 'live',
        liveSessionId: liveSessionId || undefined,
        sdpAnswer,
        clientSecret: '',
        expiresAt: Math.floor(sessionDeadlineAt / 1000),
        model: this.model,
        delegationModel: this.delegationModel,
        delegationReasoningEffort: this.delegationReasoningEffort,
        voice,
        leaseSeconds: maxSessionSeconds,
        maxSessionSeconds,
        sessionDeadlineAt,
        realtimeUrl: 'https://api.openai.com/v1/live/sessions',
        instructions,
        tools: REALTIME_COPLANNER_TOOLS,
      };
    }

    // Legacy fallback path when OPENAI_REALTIME_MODEL is explicitly set to `gpt-realtime*`.
    let clientSecret: string;
    let expiresAt = Math.floor(Date.now() / 1000) + 120;
    try {
      const res = await this.runtime.fetch('https://api.openai.com/v1/realtime/client_secrets', {
        method: 'POST',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          expires_after: { anchor: 'created_at', seconds: 120 },
          session: {
            type: 'realtime',
            model: this.model,
            instructions,
            audio: {
              input: {
                turn_detection: {
                  type: 'semantic_vad',
                  eagerness: 'auto',
                  create_response: true,
                  interrupt_response: true,
                },
              },
              output: {
                voice,
              },
            },
            tools: REALTIME_COPLANNER_TOOLS,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        await res.body?.cancel();
        if (res.status === 429) {
          throw new HttpException('Voice service is busy. Please try again in a moment.', 429);
        }
        if (res.status === 401 || res.status === 403) {
          throw new ServiceUnavailableException(
            'Voice credentials are not authorized for OpenAI Realtime.',
          );
        }
        throw new BadGatewayException(
          `Could not initialize live voice session (upstream HTTP ${res.status}).`,
        );
      }

      const payload = (await res.json()) as {
        value?: string;
        expires_at?: number;
        client_secret?: { value?: string; expires_at?: number };
      };
      clientSecret = payload.value ?? payload.client_secret?.value ?? '';
      expiresAt = payload.expires_at ?? payload.client_secret?.expires_at ?? expiresAt;
      if (!clientSecret) {
        throw new BadGatewayException('OpenAI Realtime did not return an ephemeral session token.');
      }
    } catch (error) {
      await releaseReservedSlot();
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('Could not reach OpenAI Realtime service.');
    } finally {
      clearTimeout(timer);
    }

    return {
      sessionId,
      protocol: 'realtime',
      clientSecret,
      expiresAt,
      model: this.model,
      voice,
      leaseSeconds: maxSessionSeconds,
      maxSessionSeconds,
      sessionDeadlineAt,
      realtimeUrl: 'https://api.openai.com/v1/realtime/calls',
      instructions,
      tools: REALTIME_COPLANNER_TOOLS,
    };
  }

  async recordUsage(
    actor: RealtimeActor,
    rawBody: unknown,
  ): Promise<{ recorded: boolean }> {
    if (!actor.orgId) {
      throw new ForbiddenException('Active agency organization is required.');
    }
    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Partial<RealtimeUsageReportRequest>;
    const sessionId = asString(body.sessionId, 80);
    const providerResponseId = asString(body.providerResponseId, 120);
    if (!sessionId || !providerResponseId) {
      throw new BadRequestException('sessionId and providerResponseId are required.');
    }
    const leaseRaw = await this.redis.instance.get(this.leaseKey(sessionId));
    let model = asString(body.model, 80) ?? this.model;
    let durationSeconds: number | null =
      typeof body.durationSeconds === 'number' && Number.isFinite(body.durationSeconds)
        ? Math.max(0, Math.round(body.durationSeconds))
        : null;
    const activeSeconds: number | null =
      typeof body.activeSeconds === 'number' && Number.isFinite(body.activeSeconds)
        ? Math.max(0, Math.round(body.activeSeconds))
        : null;
    const standbySeconds: number | null =
      typeof body.standbySeconds === 'number' && Number.isFinite(body.standbySeconds)
        ? Math.max(0, Math.round(body.standbySeconds))
        : null;

    if (leaseRaw) {
      const lease = JSON.parse(leaseRaw) as RealtimeLeaseRecord;
      if (lease.userId !== actor.user.userId || lease.orgId !== actor.orgId) {
        throw new ForbiddenException('Voice session does not belong to the active user/organization.');
      }
      if (!body.model) {
        model = lease.protocol === 'live' && body.usage ? (lease.delegationModel ?? lease.model) : lease.model;
      }
      if (durationSeconds === null) {
        durationSeconds = Math.max(0, Math.round((Date.now() - lease.createdAt) / 1000));
      }
    } else {
      // Allow final in-flight response.done right as the session ends if user is an active org member
      await this.drafts.list({ userId: actor.user.userId, organizationId: actor.orgId });
    }

    const parsed = parseOpenAiUsage(body.usage);
    const isLiveDurationEvent =
      model.toLowerCase().startsWith('gpt-live') &&
      ((durationSeconds ?? 0) > 0 || (activeSeconds ?? 0) > 0 || (standbySeconds ?? 0) > 0);

    if (this.aiUsage && (parsed.totalTokens > 0 || isLiveDurationEvent)) {
      await this.aiUsage.recordUsage({
        organizationId: actor.orgId,
        userId: actor.user.userId,
        feature: 'live_voice',
        model,
        sessionId,
        providerResponseId,
        usage: parsed,
        durationSeconds:
          durationSeconds ??
          (activeSeconds !== null || standbySeconds !== null
            ? (activeSeconds ?? 0) + (standbySeconds ?? 0)
            : null),
        activeSeconds,
        standbySeconds,
        status: 'succeeded',
      });
    }
    return { recorded: true };
  }

  async endSession(actor: RealtimeActor, sessionId: string): Promise<{ ended: boolean }> {
    const cleanId = asString(sessionId, 80);
    if (!cleanId) throw new BadRequestException('Invalid sessionId.');
    const raw = await this.redis.instance.get(this.leaseKey(cleanId));
    if (raw) {
      const lease = JSON.parse(raw) as RealtimeLeaseRecord;
      if (lease.userId !== actor.user.userId || lease.orgId !== actor.orgId) {
        throw new ForbiddenException('Session belongs to another user or organization.');
      }
      // Ensure GPT-Live duration cost is always accounted on session close (idempotent on providerResponseId).
      if (this.aiUsage && lease.protocol === 'live') {
        const elapsedSec = Math.max(1, Math.round((Date.now() - lease.createdAt) / 1000));
        await this.aiUsage.recordUsage({
          organizationId: actor.orgId,
          userId: actor.user.userId,
          feature: 'live_voice',
          model: lease.model,
          sessionId: cleanId,
          providerResponseId: `live-duration:${cleanId}`,
          usage: parseOpenAiUsage(null),
          durationSeconds: elapsedSec,
          activeSeconds: elapsedSec,
          standbySeconds: 0,
          status: 'succeeded',
        });
      }
      await this.redis.instance.del(this.leaseKey(cleanId));
      await this.redis.instance.del(this.sessionStrategyKey(cleanId));
    }
    await this.redis.instance.srem(
      this.userSessionsKey(actor.orgId, actor.user.userId),
      cleanId,
    );
    return { ended: true };
  }

  async executeTool(
    actor: RealtimeActor,
    rawBody: unknown,
  ): Promise<RealtimeToolCallResponse> {
    if (!actor.orgId) {
      throw new ForbiddenException('Active agency organization is required.');
    }
    await this.drafts.list({ userId: actor.user.userId, organizationId: actor.orgId });

    const body = (rawBody && typeof rawBody === 'object' ? rawBody : {}) as Partial<RealtimeToolCallRequest>;
    const sessionId = asString(body.sessionId, 80);
    const callId = asString(body.callId, 120);
    const contextKey = asString(body.contextKey, 2000) ?? '';
    const toolName = asString(body.toolName, 80);
    const args =
      body.arguments && typeof body.arguments === 'object' && !Array.isArray(body.arguments)
        ? body.arguments
        : {};
    if (!sessionId || !callId || !toolName) {
      throw new BadRequestException('sessionId, callId, and toolName are required.');
    }

    // Verify active lease ownership
    const leaseRaw = await this.redis.instance.get(this.leaseKey(sessionId));
    if (!leaseRaw) {
      throw new NotFoundException('Voice session lease has expired or ended. Restart Live Voice.');
    }
    const lease = JSON.parse(leaseRaw) as RealtimeLeaseRecord;
    if (lease.userId !== actor.user.userId || lease.orgId !== actor.orgId) {
      throw new ForbiddenException('Voice session does not belong to the active user/organization.');
    }
    // Enforce hard per-account session duration deadline — never extend past expiresAtMs
    const remainingSec = Math.floor((lease.expiresAtMs - Date.now()) / 1000);
    if (lease.expiresAtMs && remainingSec <= 0) {
      await this.endSession(actor, sessionId);
      throw new ForbiddenException(
        'This live voice session has reached its configured duration limit.',
      );
    }
    const nextTtl = Math.max(1, remainingSec > 0 ? remainingSec : LEASE_TTL_SECONDS);
    await this.redis.instance.expire(this.leaseKey(sessionId), nextTtl);
    await this.redis.instance.expire(
      this.userSessionsKey(actor.orgId, actor.user.userId),
      nextTtl + 60,
    );

    // Atomic callId idempotency check
    const cKey = this.callKey(sessionId, callId);
    const claimed = await this.redis.instance.set(
      cKey,
      JSON.stringify({ status: 'running' } satisfies CachedToolReceipt),
      'EX',
      CALL_RECEIPT_TTL_SECONDS,
      'NX',
    );
    if (!claimed) {
      const existingRaw = await this.redis.instance.get(cKey);
      if (existingRaw) {
        const existing = JSON.parse(existingRaw) as CachedToolReceipt;
        if (existing.status === 'completed' && existing.response) {
          return { ...existing.response, deduplicated: true };
        }
      }
      return {
        sessionId,
        callId,
        contextKey,
        toolName,
        status: 'failed',
        deduplicated: true,
        label: 'Duplicate call in progress',
        output: { status: 'duplicate_in_progress' },
        uiActions: [],
        error: { code: 'DUPLICATE_CALL_IN_PROGRESS', message: 'This tool call is already running.' },
      };
    }

    const plan = body.currentPlan ?? {};
    const defaults = defaultFlightDates();

    const buildStrategyRequest = (
      overrideScenario?: StrategyScenarioId,
    ): PoiStrategyRequest => {
      const rawCats = Array.isArray(args.categories)
        ? (args.categories.filter((c): c is PoiCategoryId =>
            typeof c === 'string' && (VALID_CATEGORIES as string[]).includes(c),
          ))
        : [];
      const radiusRaw = asNumber(args.radiusMeters);
      const radiusMeters: 250 | 500 | 1000 =
        radiusRaw === 250 || radiusRaw === 1000 ? radiusRaw : 500;
      const scenarioRaw = asString(args.activeScenario, 32);
      const activeScenario: StrategyScenarioId =
        overrideScenario ??
        (scenarioRaw === 'city_reach' || scenarioRaw === 'blended'
          ? scenarioRaw
          : 'poi_proximity');
      const daypartRaw = asString(args.daypart, 32);
      const daypart =
        daypartRaw === 'weekday_morning' ||
        daypartRaw === 'weekday_evening' ||
        daypartRaw === 'weekend_afternoon'
          ? daypartRaw
          : undefined;

      return {
        country: asString(args.country, 80) ?? plan.country ?? 'Nigeria',
        city: asString(args.city, 80) ?? plan.city,
        categories: rawCats.length > 0 ? rawCats : ['supermarkets'],
        chainQuery: asString(args.chainQuery, 200),
        radiusMeters,
        budget: asNumber(args.budget) ?? plan.budget ?? 15_000_000,
        currency: asString(args.currency, 8) ?? plan.currency ?? 'NGN',
        startDate: plan.startDate ?? defaults.startDate,
        endDate: plan.endDate ?? defaults.endDate,
        activeScenario,
        poiWeight: asNumber(args.poiWeight),
        includeFloorReserve:
          typeof args.includeFloorReserve === 'boolean' ? args.includeFloorReserve : true,
        focusCorridor: asString(args.focusCorridor, 100),
        excludeCorridor: asString(args.excludeCorridor, 100),
        daypart,
      };
    };

    let response: RealtimeToolCallResponse;
    try {
      switch (toolName) {
        case 'get_poi_categories': {
          const country = asString(args.country, 80) ?? plan.country ?? 'Nigeria';
          const city = asString(args.city, 80) ?? plan.city;
          const cats = await this.poiStrategy.listCategories(actor, country, city);
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: `POI categories (${cats.country})`,
            output: {
              country: cats.country,
              city: city ?? null,
              categories: cats.categories.map((c) => ({
                id: c.id,
                label: c.labelEn,
                count: c.count,
              })),
            },
            uiActions: [],
          };
          break;
        }

        case 'evaluate_poi_strategy':
        case 'compare_scenarios': {
          const strategy = await this.poiStrategy.evaluateStrategy(actor, buildStrategyRequest());
          // Persist the exact evaluated scenario portfolios for this voice session so applyToPlan uses the previewed mix
          const stored: StoredSessionStrategy = {
            country: strategy.country,
            city: strategy.city,
            radiusMeters: strategy.radiusMeters,
            budget: strategy.budget,
            currency: strategy.currency,
            scenarios: strategy.scenarios.map((sc) => {
              const idSet = new Set(sc.selectedFaceIds);
              return {
                id: sc.id,
                selectedFaces: strategy.faces
                  .filter((f) => idSet.has(f.faceId))
                  .map((f) => ({ siteId: f.siteId, faceId: f.faceId })),
                mediaSpend: sc.mediaSpend,
                floorActivationReserve: sc.floorActivationReserve,
                poisCovered: sc.poisCovered,
                totalPois: sc.totalPois,
                uncoveredGapCount: sc.uncoveredGapCount,
              };
            }),
          };
          await this.redis.instance.set(
            this.sessionStrategyKey(sessionId),
            JSON.stringify(stored),
            'EX',
            LEASE_TTL_SECONDS,
          );

          const uiActions: RealtimeUiAction[] = [{ type: 'plot_poi_strategy', strategy }];
          if (strategy.mapBounds) {
            uiActions.push({
              type: 'fly_to',
              latitude: strategy.mapBounds.centerLat,
              longitude: strategy.mapBounds.centerLng,
              zoom: 12,
              label: strategy.city ?? strategy.country,
            });
          }
          if (toolName === 'compare_scenarios') {
            uiActions.push({ type: 'open_tradeoff_drawer', open: true });
          }
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label:
              toolName === 'compare_scenarios'
                ? 'Scenario comparison ready'
                : `Plotted ${strategy.pois.length} POIs (${strategy.radiusMeters}m)`,
            output: summarizeStrategyForVoice(strategy),
            uiActions,
          };
          break;
        }

        case 'select_strategy_scenario': {
          const rawSc = asString(args.scenarioId, 32);
          const scenarioId: StrategyScenarioId =
            rawSc === 'city_reach' || rawSc === 'blended' ? rawSc : 'poi_proximity';
          const applyToPlan = args.applyToPlan === true;
          const uiActions: RealtimeUiAction[] = [{ type: 'select_scenario', scenarioId }];
          let appliedFaceCount = 0;
          let scenarioSummary: Record<string, unknown> = { scenarioId, appliedToPlan: false };

          if (applyToPlan) {
            const storedRaw = await this.redis.instance.get(this.sessionStrategyKey(sessionId));
            if (!storedRaw) {
              scenarioSummary = {
                scenarioId,
                appliedToPlan: false,
                reason:
                  'No strategy has been evaluated in this session yet. Run evaluate_poi_strategy first so the planner can preview the boards before applying.',
              };
            } else {
              const stored = JSON.parse(storedRaw) as StoredSessionStrategy;
              const sc = stored.scenarios.find((s) => s.id === scenarioId) ?? stored.scenarios[0];
              const selectedFaces = sc?.selectedFaces ?? [];
              appliedFaceCount = selectedFaces.length;
              if (appliedFaceCount > 0) {
                uiActions.push({
                  type: 'apply_faces_to_plan',
                  faces: selectedFaces,
                  reserveNote:
                    sc.floorActivationReserve > 0
                      ? `Advisory Floor Reserve (${sc.uncoveredGapCount} gaps): ${stored.currency} ${sc.floorActivationReserve.toLocaleString('en-US')}`
                      : undefined,
                });
              }
              scenarioSummary = {
                scenarioId,
                appliedToPlan: appliedFaceCount > 0,
                appliedFaceCount,
                mediaSpend: sc?.mediaSpend ?? 0,
                floorActivationReserve: sc?.floorActivationReserve ?? 0,
                currency: stored.currency,
                poisCovered: sc?.poisCovered ?? 0,
                totalPois: sc?.totalPois ?? 0,
              };
            }
          }

          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label:
              applyToPlan && appliedFaceCount > 0
                ? `Applied ${appliedFaceCount} faces (${scenarioId})`
                : `Selected scenario ${scenarioId}`,
            output: scenarioSummary,
            uiActions,
          };
          break;
        }

        case 'focus_map_corridor': {
          const corridor = asString(args.corridor, 80);
          const preset = corridor ? KNOWN_CORRIDORS[corridor.toLowerCase()] : undefined;
          const lat = asNumber(args.latitude) ?? preset?.latitude;
          const lng = asNumber(args.longitude) ?? preset?.longitude;
          if (lat === undefined || lng === undefined || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
            throw new BadRequestException(
              `Unknown corridor "${corridor ?? ''}". Provide a recognized WeCA city/district or valid coordinates.`,
            );
          }
          const zoom = Math.min(16, Math.max(10, Math.round(asNumber(args.zoom) ?? preset?.zoom ?? 13)));
          const label = preset?.label ?? corridor ?? `${lat.toFixed(3)}, ${lng.toFixed(3)}`;
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: `Map focused on ${label}`,
            output: { latitude: lat, longitude: lng, zoom, label },
            uiActions: [{ type: 'fly_to', latitude: lat, longitude: lng, zoom, label }],
          };
          break;
        }

        case 'find_listed_faces': {
          const searchResult = await this.marketplace.search(
            {
              country: asString(args.country, 80) ?? plan.country,
              city: asString(args.city, 80) ?? plan.city,
              search: asString(args.search, 120),
              format: asString(args.format, 40),
              catalog: 'partner',
              startDate: plan.startDate ?? defaults.startDate,
              endDate: plan.endDate ?? defaults.endDate,
              page: 1,
              limit: 8,
            },
            undefined,
            actor.orgId,
          );
          const sites = (searchResult.items as Record<string, unknown>[])
            .filter((item) => !item.isDemo && !item.isResearchReference)
            .map((item) => ({
              id: item.id,
              code: item.code,
              name: item.name,
              city: item.city,
              country: item.country,
              format: item.format,
              faceCount: Array.isArray(item.faces) ? item.faces.length : undefined,
            }));
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: `Found ${sites.length} commercial listed sites`,
            output: { total: searchResult.total, sites },
            uiActions: [],
          };
          break;
        }

        case 'toggle_tradeoff_drawer': {
          const open = args.open !== false;
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: open ? 'Opened Trade-Off Drawer' : 'Closed Trade-Off Drawer',
            output: { open },
            uiActions: [{ type: 'open_tradeoff_drawer', open }],
          };
          break;
        }

        case 'run_adtm_acs_study': {
          if (!this.studies) {
            throw new ServiceUnavailableException('ADTM / AAM / ACS study engine is unavailable.');
          }
          const market = findMarket(plan.country ?? 'NG') ?? findMarket('NG')!;
          const corridor = asString(args.corridor, 80);
          const preset = corridor ? KNOWN_CORRIDORS[corridor.toLowerCase()] : undefined;
          const center = {
            latitude:
              asNumber(args.latitude) ??
              preset?.latitude ??
              plan.center?.latitude ??
              market.center[1],
            longitude:
              asNumber(args.longitude) ??
              preset?.longitude ??
              plan.center?.longitude ??
              market.center[0],
          };
          const radiusKm = Math.min(
            10,
            Math.max(0.5, Number(asNumber(args.radiusKm) ?? plan.radiusKm ?? 6)),
          );
          const parsedArgBudget = asNumber(args.budget);
          const parsedPlanBudget = asNumber(plan.budget);
          const budgetAmount =
            parsedArgBudget && parsedArgBudget > 0
              ? parsedArgBudget
              : parsedPlanBudget && parsedPlanBudget > 0
                ? parsedPlanBudget
                : 15_000_000;
          const currency = asString(args.currency, 8) ?? plan.currency ?? market.currency;
          const objectiveRaw = asString(args.objective, 32) ?? plan.objective ?? 'reach';
          const objective =
            objectiveRaw === 'frequency' || objectiveRaw === 'reach_and_frequency'
              ? objectiveRaw
              : 'reach';
          const minimumOpportunities = Math.max(
            1,
            Math.round(asNumber(args.minimumOpportunities) ?? plan.minimumOpportunities ?? 4),
          );
          const daypartRaw = asString(args.daypart, 32);
          const validDayparts = [
            'weekday_morning',
            'weekday_afternoon',
            'weekday_evening',
            'weekend_morning',
            'weekend_afternoon',
            'weekend_evening',
          ] as const;
          const selectedDaypart = validDayparts.find((d) => d === daypartRaw);

          let candidateFaces =
            Array.isArray(plan.candidates) && plan.candidates.length > 0 && !corridor
              ? plan.candidates.slice(0, 100)
              : [];

          // If switching to a new corridor or browser had no local candidates yet, discover real listed partner faces near the study center
          if (candidateFaces.length === 0 && this.db) {
            const outerKm = radiusKm < 2 ? (radiusKm * 5) / 3 : Math.min(18, radiusKm * 2.5);
            const rows: Array<{ site_id: string; face_id: string }> = await this.db.transaction(
              (manager) =>
                manager.query(
                  `SELECT s.id::text AS site_id, f.id::text AS face_id
                     FROM site_faces f
                     JOIN billboard_sites s ON s.id::text = f.site_id::text
                    WHERE s.status = 'listed'
                      AND f.bookable = true
                      AND s.demo_agency_id IS NULL
                      AND s.research_agency_id IS NULL
                      AND lower(s.country) = lower($1)
                      AND ST_DWithin(
                        ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geography,
                        ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography,
                        $4
                      )
                    ORDER BY ST_Distance(
                      ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geography,
                      ST_SetSRID(ST_MakePoint($2, $3), 4326)::geography
                    ) ASC
                    LIMIT 80`,
                  [market.labels.en, center.longitude, center.latitude, Math.round(outerKm * 1000)],
                ),
            );
            candidateFaces = rows.map((r) => ({ siteId: r.site_id, faceId: r.face_id }));
          }
          if (candidateFaces.length === 0 && Array.isArray(plan.candidates) && plan.candidates.length > 0) {
            candidateFaces = plan.candidates.slice(0, 100);
          }
          if (candidateFaces.length === 0) {
            throw new BadRequestException(
              `No listed commercial faces were found near ${preset?.label ?? corridor ?? market.labels.en} within ${radiusKm} km. Try a wider radius or another corridor.`,
            );
          }
          const selectedIds = Array.isArray(plan.selectedFaceIds) ? plan.selectedFaceIds : [];

          const studyInput = normalizeStudy({
            countryCode: market.code,
            center,
            radiusKm,
            timeZone: market.timezone,
            flight: {
              startDate: plan.startDate ?? defaults.startDate,
              endDate: plan.endDate ?? defaults.endDate,
            },
            budget: { amount: budgetAmount, currency },
            objective,
            minimumOpportunities,
            faces: candidateFaces,
            selectedFaceIds: selectedIds.filter((fid) =>
              candidateFaces.some((c) => c.faceId === fid),
            ),
            // Match DEFAULT_STUDY_DAYPARTS in usePlanningStudy.ts so planningStudyBasis matches
            // on the live map and ADTM flows + ACS picks render immediately.
            dayparts: BUSINESS_CAMPAIGN_PERIODS.filter((part) =>
              [
                'weekday_morning',
                'weekday_afternoon',
                'weekday_evening',
                'weekend_afternoon',
              ].includes(part.id),
            ),
            sampling: { mode: 'recommended', directedPairs: 34, referencePairs: 72 },
            target:
              plan.target && typeof plan.target === 'object' && !Array.isArray(plan.target)
                ? plan.target
                : {},
            confirmPublicRoadTransfer: true,
          });

          const studyActor = { userId: actor.user.userId, organizationId: actor.orgId };
          let job = await this.studies.create(studyActor, studyInput);

          // Wait briefly (up to 6s) so fast studies return live ADTM/AAM/ACS metrics right away
          const waitUntil = Date.now() + 6000;
          while ((job.status === 'queued' || job.status === 'running') && Date.now() < waitUntil) {
            await new Promise((r) => setTimeout(r, 750));
            job = await this.studies.get(studyActor, job.id);
          }

          await this.redis.instance.set(
            `realtime:v1:study:${sessionId}`,
            job.id,
            'EX',
            LEASE_TTL_SECONDS,
          );

          const uiActions: RealtimeUiAction[] = [
            {
              type: 'sync_study',
              studyId: job.id,
              center,
              radiusKm,
              ...(plan.budget ? {} : { budget: String(budgetAmount) }),
              openForecast: args.openForecastPanel === true,
            },
            {
              type: 'fly_to',
              latitude: center.latitude,
              longitude: center.longitude,
              zoom: radiusKm <= 4 ? 13 : 12,
              label: preset?.label ?? corridor ?? market.labels.en,
            },
          ];
          if (selectedDaypart) {
            uiActions.push({ type: 'set_daypart', daypart: selectedDaypart });
          }
          if (args.openForecastPanel === true) {
            uiActions.push({ type: 'open_tab', tab: 'models' });
          }

          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label:
              job.status === 'ready'
                ? `ADTM & ACS ready (${job.result?.composite.selectedFaceIds.length ?? 0} picks)`
                : `ADTM / ACS running (${job.progress.completed}/${job.progress.total})`,
            output: summarizeStudyForVoice(job, selectedDaypart),
            uiActions,
          };
          break;
        }

        case 'inspect_adtm_acs_study': {
          if (!this.studies) {
            throw new ServiceUnavailableException('ADTM / AAM / ACS study engine is unavailable.');
          }
          const storedStudyId = await this.redis.instance.get(`realtime:v1:study:${sessionId}`);
          const targetStudyId =
            asString(args.studyId, 80) ?? plan.studyId ?? storedStudyId ?? undefined;
          if (!targetStudyId) {
            throw new BadRequestException(
              'No ADTM / ACS study has been run yet. Call run_adtm_acs_study first.',
            );
          }
          const studyActor = { userId: actor.user.userId, organizationId: actor.orgId };
          let job = await this.studies.get(studyActor, targetStudyId);
          // Wait briefly once (up to 3s) if almost done so we don't force repeat polling turns
          if (job.status === 'queued' || job.status === 'running') {
            const waitUntil = Date.now() + 3000;
            while ((job.status === 'queued' || job.status === 'running') && Date.now() < waitUntil) {
              await new Promise((r) => setTimeout(r, 750));
              job = await this.studies.get(studyActor, targetStudyId);
            }
          }
          const daypartRaw = asString(args.daypart, 32);
          const validDayparts = [
            'weekday_morning',
            'weekday_afternoon',
            'weekday_evening',
            'weekend_morning',
            'weekend_afternoon',
            'weekend_evening',
          ] as const;
          const selectedDaypart = validDayparts.find((d) => d === daypartRaw);

          const uiActions: RealtimeUiAction[] = [
            { type: 'sync_study', studyId: job.id },
          ];
          if (selectedDaypart) {
            uiActions.push({ type: 'set_daypart', daypart: selectedDaypart });
          }

          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label:
              job.status === 'ready'
                ? `ADTM & ACS results (${job.result?.composite.selectedFaceIds.length ?? 0} picks)`
                : `Study ${job.status} (${job.progress.completed}/${job.progress.total})`,
            output: summarizeStudyForVoice(job, selectedDaypart),
            uiActions,
          };
          break;
        }

        case 'apply_acs_recommendation': {
          if (!this.studies) {
            throw new ServiceUnavailableException('ADTM / AAM / ACS study engine is unavailable.');
          }
          const storedStudyId = await this.redis.instance.get(`realtime:v1:study:${sessionId}`);
          const targetStudyId =
            asString(args.studyId, 80) ?? plan.studyId ?? storedStudyId ?? undefined;
          if (!targetStudyId) {
            throw new BadRequestException(
              'No ADTM / ACS study found. Run run_adtm_acs_study first.',
            );
          }
          const studyActor = { userId: actor.user.userId, organizationId: actor.orgId };
          let job = await this.studies.get(studyActor, targetStudyId);
          // Wait briefly once (up to 3s) if almost done so we don't force repeat polling turns
          if (job.status === 'queued' || job.status === 'running') {
            const waitUntil = Date.now() + 3000;
            while ((job.status === 'queued' || job.status === 'running') && Date.now() < waitUntil) {
              await new Promise((r) => setTimeout(r, 750));
              job = await this.studies.get(studyActor, targetStudyId);
            }
          }
          if (job.status !== 'ready' || !job.result) {
            response = {
              sessionId,
              callId,
              contextKey,
              toolName,
              status: 'succeeded',
              label: `Study still ${job.status}`,
              output: {
                applied: false,
                status: job.status,
                progress: job.progress,
                message: 'The ADTM/ACS study has not finished yet. Check again in a moment.',
              },
              uiActions: [],
            };
            break;
          }
          const recIds = new Set(job.result.composite.selectedFaceIds);
          const recFaces = job.result.faces
            .filter((f) => recIds.has(f.faceId))
            .map((f) => ({ siteId: f.siteId, faceId: f.faceId }));
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: `Applied ${recFaces.length} ACS picks`,
            output: {
              applied: recFaces.length > 0,
              appliedFaceCount: recFaces.length,
              totalCost: job.result.composite.totalCost,
              currency: job.result.composite.currency,
            },
            uiActions:
              recFaces.length > 0
                ? [{ type: 'apply_acs_recommendation', faces: recFaces }]
                : [],
          };
          break;
        }

        case 'set_map_daypart': {
          const dp = asString(args.daypart, 32);
          const validDayparts = [
            'weekday_morning',
            'weekday_afternoon',
            'weekday_evening',
            'weekend_morning',
            'weekend_afternoon',
            'weekend_evening',
          ] as const;
          const match = validDayparts.find((d) => d === dp);
          if (!match) {
            throw new BadRequestException('Choose a valid weekday or weekend daypart.');
          }
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: `Daypart: ${match.replace(/_/g, ' ')}`,
            output: { daypart: match },
            uiActions: [{ type: 'set_daypart', daypart: match }],
          };
          break;
        }

        case 'open_workspace_tab': {
          const tabRaw = asString(args.tab, 20);
          const tab =
            tabRaw === 'inventory' ||
            tabRaw === 'strategy' ||
            tabRaw === 'models' ||
            tabRaw === 'plan'
              ? tabRaw
              : null;
          if (!tab) throw new BadRequestException('Choose inventory, strategy, models, or plan.');
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: `Opened ${tab === 'models' ? 'Forecast (ADTM/ACS)' : tab} tab`,
            output: { tab },
            uiActions: [{ type: 'open_tab', tab }],
          };
          break;
        }

        case 'update_campaign_brief': {
          const budgetNum = asNumber(args.budget);
          const currency = asString(args.currency, 8)?.toUpperCase();
          const startDate = asString(args.startDate, 12);
          const endDate = asString(args.endDate, 12);
          const objRaw = asString(args.objective, 32);
          const objective =
            objRaw === 'reach' || objRaw === 'frequency' || objRaw === 'reach_and_frequency'
              ? objRaw
              : undefined;
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: 'Updated campaign brief',
            output: {
              budget: budgetNum ?? null,
              currency: currency ?? null,
              startDate: startDate ?? null,
              endDate: endDate ?? null,
              objective: objective ?? null,
            },
            uiActions: [
              {
                type: 'update_plan_brief',
                ...(budgetNum && budgetNum > 0 ? { budget: String(Math.round(budgetNum)) } : {}),
                ...(currency ? { currency } : {}),
                ...(startDate ? { startDate } : {}),
                ...(endDate ? { endDate } : {}),
                ...(objective ? { objective } : {}),
              },
            ],
          };
          break;
        }

        case 'search_and_pin_pois': {
          const query = asString(args.query, 120);
          if (!query) {
            throw new BadRequestException('Provide a place search query (e.g. "bar lounge", "Ikeja City Mall").');
          }
          const area = asString(args.area, 80);
          const mode: 'replace' | 'append' = args.mode === 'append' ? 'append' : 'replace';
          const rawRadius = asNumber(args.radiusMeters);
          const radiusMeters =
            rawRadius !== undefined ? Math.min(2000, Math.max(0, Math.round(rawRadius))) : 500;
          const limit = Math.min(30, Math.max(1, Math.round(asNumber(args.limit) ?? 15)));

          const market = findMarket(plan.country ?? 'Nigeria') ?? findMarket('Nigeria')!;
          const areaKey = area?.toLowerCase() ?? '';
          const areaPreset =
            areaKey
              ? (KNOWN_CORRIDORS[areaKey] ??
                Object.entries(KNOWN_CORRIDORS)
                  .sort((a, b) => b[0].length - a[0].length)
                  .find(([k]) => areaKey.includes(k) || k.includes(areaKey))?.[1])
              : undefined;
          const vp = plan.screenState?.viewport;
          const anchorLat =
            areaPreset?.latitude ?? vp?.centerLat ?? plan.center?.latitude ?? market.center[1];
          const anchorLng =
            areaPreset?.longitude ?? vp?.centerLng ?? plan.center?.longitude ?? market.center[0];

          const bbox =
            !areaPreset && vp
              ? {
                  west: Math.min(vp.west, vp.east),
                  south: Math.min(vp.south, vp.north),
                  east: Math.max(vp.west, vp.east),
                  north: Math.max(vp.south, vp.north),
                }
              : {
                  west: anchorLng - (areaPreset ? 0.08 : 0.25),
                  south: anchorLat - (areaPreset ? 0.07 : 0.2),
                  east: anchorLng + (areaPreset ? 0.08 : 0.25),
                  north: anchorLat + (areaPreset ? 0.07 : 0.2),
                };

          const collected: MapPinnedPlace[] = [];
          const seenKeys = new Set<string>();
          const pushUnique = (place: MapPinnedPlace) => {
            if (!Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) return;
            const normName = place.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '');
            const gridKey = `${normName}:${place.latitude.toFixed(3)}:${place.longitude.toFixed(3)}`;
            if (!normName || seenKeys.has(gridKey)) return;
            // Deduplicate within ~120m with similar name
            for (const existing of collected) {
              const dLat = (existing.latitude - place.latitude) * 111_000;
              const dLng = (existing.longitude - place.longitude) * 111_000 * Math.cos((place.latitude * Math.PI) / 180);
              if (Math.hypot(dLat, dLng) < 120 && existing.name.toLowerCase() === place.name.toLowerCase()) {
                return;
              }
            }
            seenKeys.add(gridKey);
            collected.push(place);
          };

          // 1. Primary: Mapbox Search Box API (using scoped MAPBOX_DIRECTIONS_TOKEN / MAPBOX_PUB_KEY)
          const mapboxToken = (
            this.config.get<string>('MAPBOX_DIRECTIONS_TOKEN') ??
            this.config.get<string>('MAPBOX_PUB_KEY') ??
            this.config.get<string>('NEXT_PUBLIC_MAPBOX_ACCESS_TOKEN') ??
            ''
          ).trim();
          let mapboxHits = 0;
          if (mapboxToken) {
            const searchQuery = area ? `${query} ${area}` : `${query} ${plan.city ?? market.labels.en}`;
            const mbQueries: string[] = [
              `https://api.mapbox.com/search/searchbox/v1/forward?q=${encodeURIComponent(searchQuery)}&proximity=${anchorLng.toFixed(5)},${anchorLat.toFixed(5)}&bbox=${bbox.west.toFixed(4)},${bbox.south.toFixed(4)},${bbox.east.toFixed(4)},${bbox.north.toFixed(4)}&country=${encodeURIComponent(market.code)}&limit=${Math.min(10, limit)}&access_token=${encodeURIComponent(mapboxToken)}`,
            ];
            // Also try Mapbox canonical category endpoint if query matches a venue category
            const lowerQ = query.toLowerCase();
            const mbCat =
              /\b(bar|bars|pub|lounge|nightclub|club|beer|drink)\b/.test(lowerQ)
                ? 'nightlife'
                : /\b(restaurant|dining|food|eat)\b/.test(lowerQ)
                  ? 'restaurant'
                  : /\b(hotel|resort|lodge)\b/.test(lowerQ)
                    ? 'hotel'
                    : /\b(mall|shopping|supermarket|shop)\b/.test(lowerQ)
                      ? 'shopping'
                      : null;
            if (mbCat) {
              mbQueries.push(
                `https://api.mapbox.com/search/searchbox/v1/category/${mbCat}?proximity=${anchorLng.toFixed(5)},${anchorLat.toFixed(5)}&bbox=${bbox.west.toFixed(4)},${bbox.south.toFixed(4)},${bbox.east.toFixed(4)},${bbox.north.toFixed(4)}&limit=${Math.min(10, limit)}&access_token=${encodeURIComponent(mapboxToken)}`,
              );
            }
            for (const url of mbQueries) {
              try {
                const ctrl = new AbortController();
                const timer = setTimeout(() => ctrl.abort(), 6000);
                const mbRes = await this.runtime.fetch(url, { signal: ctrl.signal });
                clearTimeout(timer);
                if (!mbRes.ok) continue;
                const payload = (await mbRes.json()) as {
                  features?: Array<{
                    id?: string;
                    geometry?: { coordinates?: [number, number] };
                    properties?: {
                      mapbox_id?: string;
                      name?: string;
                      full_address?: string;
                      place_formatted?: string;
                      feature_type?: string;
                      poi_category?: string[];
                    };
                  }>;
                };
                for (const feat of payload.features ?? []) {
                  const coords = feat.geometry?.coordinates;
                  const props = feat.properties ?? {};
                  if (!coords || coords.length < 2 || !props.name) continue;
                  // Only accept actual POI/venue features from Mapbox — never pin streets/roads/districts as POIs
                  const isPoi =
                    props.feature_type === 'poi' ||
                    (Array.isArray(props.poi_category) && props.poi_category.length > 0);
                  if (!isPoi) continue;
                  pushUnique({
                    id: `mb:${props.mapbox_id ?? feat.id ?? randomUUID()}`,
                    name: props.name,
                    category: (props.poi_category?.[0] ?? query).slice(0, 40),
                    address: props.full_address ?? props.place_formatted ?? null,
                    latitude: coords[1],
                    longitude: coords[0],
                    source: 'mapbox',
                    radiusMeters,
                  });
                  mapboxHits++;
                }
              } catch {
                // Non-fatal: fall through to local PostGIS enrichment venues
              }
            }
          }

          // 2. Supplement with Abonten PostGIS OSM enrichment venues in the active corridor/viewport
          // (dense coverage for bars, lounges, restaurants, hotels, markets, supermarkets, stadiums in WeCA)
          let osmHits = 0;
          if (this.db && collected.length < limit) {
            const lowerQ = query.toLowerCase();
            const subMatches: string[] = [];
            if (/\b(bar|bars|pub|pubs|lounge|lounges|nightlife|nightclub|club|beer|alcohol|drink|drinks)\b/.test(lowerQ)) {
              subMatches.push('bar', 'pub', 'nightclub', 'biergarten', 'beverages');
            }
            if (/\b(restaurant|restaurants|dining|food|eatery|grill|suya)\b/.test(lowerQ)) {
              subMatches.push('restaurant', 'fast_food', 'cafe');
            }
            if (/\b(hotel|hotels|resort|lodge|hospitality)\b/.test(lowerQ)) {
              subMatches.push('hotel', 'guest_house', 'hostel');
            }
            if (/\b(mall|malls|supermarket|supermarkets|grocery|store|shop|retail|market)\b/.test(lowerQ)) {
              subMatches.push('supermarket', 'mall', 'marketplace', 'convenience', 'department_store');
            }
            if (/\b(stadium|pitch|sports|arena|park|leisure)\b/.test(lowerQ)) {
              subMatches.push('stadium', 'pitch', 'sports_centre', 'park');
            }
            if (/\b(bank|banks|atm|finance)\b/.test(lowerQ)) {
              subMatches.push('bank');
            }
            if (/\b(fuel|petrol|gas|transit|bus|station)\b/.test(lowerQ)) {
              subMatches.push('fuel', 'bus_station', 'station');
            }
            if (/\b(hospital|pharmacy|clinic|health)\b/.test(lowerQ)) {
              subMatches.push('hospital', 'pharmacy', 'clinic');
            }

            const tokens = lowerQ
              .split(/[^a-z0-9]+/)
              .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'near', 'around', 'lagos', 'accra', 'nigeria', 'ghana', 'best', 'top', 'all', 'find', 'mark', 'pin', 'show'].includes(w));
            const namePattern = tokens.length > 0 ? `%${tokens.join('%')}%` : `%${lowerQ}%`;
            const remaining = Math.max(1, limit - collected.length);

            try {
              const osmRows: Array<{
                external_id: string;
                name: string;
                category: string;
                subcategory: string | null;
                lat: number;
                lng: number;
              }> = await this.db.transaction((manager) =>
                manager.query(
                  `SELECT ef.external_id,
                          COALESCE(NULLIF(TRIM(ef.properties->>'name'), ''), INITCAP(COALESCE(ef.properties->>'subcategory', ef.properties->>'category', 'Venue'))) AS name,
                          COALESCE(ef.properties->>'category', 'venue') AS category,
                          ef.properties->>'subcategory' AS subcategory,
                          ST_Y(ST_PointOnSurface(ef.geom))::double precision AS lat,
                          ST_X(ST_PointOnSurface(ef.geom))::double precision AS lng
                     FROM enrichment_features ef
                     JOIN enrichment_imports i ON i.id = ef.import_id
                    WHERE i.layer = 'pois'
                      AND upper(i.country_code) = upper($1)
                      AND ef.properties->>'name' IS NOT NULL
                      AND TRIM(ef.properties->>'name') <> ''
                      AND lower(TRIM(ef.properties->>'name')) NOT IN ('bar', 'pub', 'lounge', 'restaurant', 'hotel', 'shop', 'store', 'market')
                      AND ST_Intersects(ef.geom, ST_MakeEnvelope($2, $3, $4, $5, 4326))
                      AND (
                        lower(ef.properties->>'name') LIKE $6
                        OR (cardinality($7::text[]) > 0 AND lower(COALESCE(ef.properties->>'subcategory', '')) = ANY($7::text[]))
                      )
                    ORDER BY
                      CASE WHEN lower(ef.properties->>'name') LIKE $6 THEN 0 ELSE 1 END ASC,
                      ST_Distance(
                        ST_PointOnSurface(ef.geom)::geography,
                        ST_SetSRID(ST_MakePoint($8, $9), 4326)::geography
                      ) ASC
                    LIMIT $10`,
                  [
                    market.code,
                    bbox.west,
                    bbox.south,
                    bbox.east,
                    bbox.north,
                    namePattern,
                    subMatches,
                    anchorLng,
                    anchorLat,
                    remaining + 10,
                  ],
                ),
              );
              for (const row of osmRows) {
                if (collected.length >= limit) break;
                pushUnique({
                  id: `osm:${row.external_id}`,
                  name: row.name,
                  category: row.subcategory || row.category,
                  address: area ?? plan.city ?? market.labels.en,
                  latitude: Number(row.lat),
                  longitude: Number(row.lng),
                  source: 'osm',
                  radiusMeters,
                });
                osmHits++;
              }
            } catch {
              // Ignore PostGIS fallback errors gracefully
            }
          }

          // 3. Annotate each pinned place with nearest listed commercial billboard distance
          if (this.db && collected.length > 0) {
            try {
              const sites: Array<{ code: string; latitude: number; longitude: number }> =
                await this.db.transaction((manager) =>
                  manager.query(
                    `SELECT code, latitude, longitude
                       FROM billboard_sites
                      WHERE status = 'listed'
                        AND demo_agency_id IS NULL
                        AND research_agency_id IS NULL
                        AND lower(country) = lower($1)`,
                    [market.labels.en],
                  ),
                );
              for (const place of collected) {
                let bestDist = Infinity;
                let bestCode: string | null = null;
                for (const s of sites) {
                  const dLat = (s.latitude - place.latitude) * 111_000;
                  const dLng =
                    (s.longitude - place.longitude) *
                    111_000 *
                    Math.cos((place.latitude * Math.PI) / 180);
                  const d = Math.hypot(dLat, dLng);
                  if (d < bestDist) {
                    bestDist = d;
                    bestCode = s.code;
                  }
                }
                if (bestCode && Number.isFinite(bestDist)) {
                  place.nearestFaceCode = bestCode;
                  place.nearestFaceDistanceMeters = Math.round(bestDist);
                }
              }
            } catch {
              // optional distance enrichment
            }
          }

          const finalPlaces = collected.slice(0, limit);
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: `Pinned ${finalPlaces.length} place${finalPlaces.length === 1 ? '' : 's'} (${query})`,
            output: {
              query,
              area: area ?? (vp ? 'current map view' : plan.city ?? market.labels.en),
              totalPinned: finalPlaces.length,
              mapboxHits,
              localVenueHits: osmHits,
              radiusMeters,
              places: finalPlaces.map((p) => ({
                name: p.name,
                category: p.category,
                source: p.source,
                latitude: Number(p.latitude.toFixed(5)),
                longitude: Number(p.longitude.toFixed(5)),
                nearestBoardCode: p.nearestFaceCode ?? null,
                nearestBoardMeters: p.nearestFaceDistanceMeters ?? null,
              })),
            },
            uiActions:
              finalPlaces.length > 0
                ? [
                    {
                      type: 'pin_places',
                      places: finalPlaces,
                      mode,
                      radiusMeters,
                      fitMap: true,
                    },
                  ]
                : [],
          };
          break;
        }

        case 'clear_pinned_pois': {
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: 'Cleared pinned places',
            output: { cleared: true },
            uiActions: [{ type: 'clear_pinned_places' }],
          };
          break;
        }

        case 'set_map_layers': {
          const layers: Partial<MapLayerVisibility> = {};
          if (typeof args.relevantOnly === 'boolean') {
            layers.relevantOnly = args.relevantOnly;
            layers.unselectedBoards = !args.relevantOnly;
          }
          if (typeof args.unselectedBoards === 'boolean') layers.unselectedBoards = args.unselectedBoards;
          if (typeof args.recommendedBoards === 'boolean') layers.recommendedBoards = args.recommendedBoards;
          if (typeof args.inPlanBoards === 'boolean') layers.inPlanBoards = args.inPlanBoards;
          if (typeof args.pois === 'boolean') layers.pois = args.pois;
          if (typeof args.poiRings === 'boolean') layers.poiRings = args.poiRings;
          if (typeof args.customPlaces === 'boolean') layers.customPlaces = args.customPlaces;
          if (typeof args.trafficFlows === 'boolean') layers.trafficFlows = args.trafficFlows;
          if (typeof args.corridorRings === 'boolean') layers.corridorRings = args.corridorRings;
          const fmt = asString(args.boardFormat, 24);
          if (fmt === 'all' || fmt === 'digital_led' || fmt === 'static' || fmt === '3d') {
            layers.boardFormat = fmt;
          }
          const summaryBits: string[] = [];
          if (layers.relevantOnly === true) summaryBits.push('relevant markers only');
          if (layers.relevantOnly === false) summaryBits.push('all inventory shown');
          if (layers.boardFormat && layers.boardFormat !== 'all') summaryBits.push(`${layers.boardFormat} boards`);
          if (layers.trafficFlows === false) summaryBits.push('flows hidden');
          if (layers.pois === false) summaryBits.push('POIs hidden');
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: summaryBits.length > 0 ? `Map: ${summaryBits.join(', ')}` : 'Updated map layers',
            output: { appliedLayers: layers },
            uiActions: [{ type: 'set_map_layers', layers }],
          };
          break;
        }

        case 'get_map_screen_state': {
          const screen = plan.screenState ?? null;
          response = {
            sessionId,
            callId,
            contextKey,
            toolName,
            status: 'succeeded',
            label: 'Read live map & screen state',
            output: {
              country: plan.country ?? null,
              city: plan.city ?? null,
              budget: plan.budget ?? null,
              currency: plan.currency ?? null,
              startDate: plan.startDate ?? null,
              endDate: plan.endDate ?? null,
              selectedFaceCount: Array.isArray(plan.selectedFaceIds) ? plan.selectedFaceIds.length : 0,
              screenState: screen,
            },
            uiActions: [],
          };
          break;
        }

        default:
          throw new BadRequestException(`Unknown voice co-planner tool: ${toolName}`);
      }
    } catch (error) {
      const status = error instanceof HttpException ? error.getStatus() : 500;
      const message =
        error instanceof Error ? error.message : 'Tool execution could not be completed.';
      response = {
        sessionId,
        callId,
        contextKey,
        toolName,
        status: 'failed',
        label: 'Tool failed',
        output: { error: message },
        uiActions: [],
        error: { code: `HTTP_${status}`, message },
      };
    }

    // Store idempotent receipt: never replay mutating cart actions or huge plot payloads on duplicate callId
    const compactReceipt: RealtimeToolCallResponse = {
      ...response,
      uiActions: response.uiActions.filter(
        (a) =>
          a.type !== 'plot_poi_strategy' &&
          a.type !== 'apply_faces_to_plan' &&
          a.type !== 'apply_acs_recommendation',
      ),
    };
    await this.redis.instance.set(
      cKey,
      JSON.stringify({ status: 'completed', response: compactReceipt } satisfies CachedToolReceipt),
      'EX',
      CALL_RECEIPT_TTL_SECONDS,
    );

    return response;
  }
}

function summarizeStrategyForVoice(strategy: PoiStrategyResponse): Record<string, unknown> {
  const active =
    strategy.scenarios.find((s) => s.id === strategy.activeScenarioId) ?? strategy.scenarios[0];
  const topFaces = strategy.faces
    .filter((f) => f.selectedInActiveScenario)
    .slice(0, 6)
    .map((f) => ({
      code: f.siteCode,
      name: f.siteName,
      format: f.format,
      poisInRadius: f.poiCountInRadius,
      nearestPoi: f.nearestPoiName,
      nearestMeters: f.nearestPoiDistanceMeters,
      flightCost: f.flightCost,
      currency: f.currency,
      interceptScore: f.interceptScore,
    }));
  const topGaps = strategy.pois
    .filter((p) => p.coverageStatus === 'no_listed_inventory')
    .slice(0, 6)
    .map((p) => ({
      name: p.name,
      nearestListedFaceMeters: p.nearestFaceDistanceMeters,
      advisoryFloorReserve: p.recommendedFloorReserve,
    }));

  return {
    country: strategy.country,
    city: strategy.city,
    radiusMeters: strategy.radiusMeters,
    budget: strategy.budget,
    currency: strategy.currency,
    activeScenarioId: strategy.activeScenarioId,
    totalPois: strategy.pois.length,
    scenarios: strategy.scenarios.map((sc) => ({
      id: sc.id,
      name: sc.name,
      faceCount: sc.faceCount,
      mediaSpend: sc.mediaSpend,
      floorActivationReserve: sc.floorActivationReserve,
      poisCovered: sc.poisCovered,
      totalPois: sc.totalPois,
      poiCoveragePct: sc.poiCoveragePct,
      modeledInterceptIndex: sc.modeledInterceptIndex,
      corridorReachIndex: sc.corridorReachIndex,
      uncoveredGapCount: sc.uncoveredGapCount,
    })),
    activeSummary: active,
    topSelectedFaces: topFaces,
    topUncoveredFloorGaps: topGaps,
    honestyDisclosure: strategy.provenance.honestyDisclosure,
  };
}

function summarizeStudyForVoice(
  job: PlanningStudyJob,
  daypartId?: string,
): Record<string, unknown> {
  const result = job.result;
  if (!result) {
    return {
      studyId: job.id,
      status: job.status,
      progress: job.progress,
      error: job.error,
      doNotPollAgain: job.status === 'running' || job.status === 'queued',
      note:
        job.status === 'running' || job.status === 'queued'
          ? 'The ADTM/AAM/ACS forecast is running in the background. DO NOT poll inspect_adtm_acs_study in a loop — tell the user briefly that it is running and you will automatically receive a [FORECAST COMPLETED] update with all ACS picks and 1+/N+ reach numbers as soon as it finishes.'
          : undefined,
    };
  }
  const base = result.audience.scenarios.find((s) => s.id === 'base');
  const activeDaypart = daypartId ?? 'weekday_morning';
  const faceById = new Map(result.faces.map((f) => [f.faceId, f]));

  const acsRecommendedPicks = result.composite.rows.map((row) => {
    const face = faceById.get(row.faceId);
    const activePeriod = face?.periods.find((p) => p.daypartId === activeDaypart) ?? face?.periods[0];
    const dayFit = face?.periods
      .filter((p) => !p.daypartId.endsWith('_evening') && p.viewabilityFit != null)
      .reduce((m, p) => Math.max(m, Math.round(p.viewabilityFit ?? 0)), 0) ?? null;
    const eveningPeriod = face?.periods.find((p) => p.daypartId === 'weekday_evening');
    const eveningFit = eveningPeriod?.viewabilityFit != null ? Math.round(eveningPeriod.viewabilityFit) : null;
    return {
      rank: row.order,
      faceId: row.faceId,
      siteName: face?.siteName ?? row.faceId,
      faceLabel: face?.faceLabel ?? '',
      flightCost: row.flightCost,
      incrementalReach1Plus: Math.round(row.incrementalReach1Plus ?? row.incrementalPeople ?? 0),
      incrementalReachNPlus: Math.round(row.incrementalReachNPlus ?? 0),
      directionalDemand: activePeriod?.directionalDemand != null ? Math.round(activePeriod.directionalDemand) : null,
      dayFitPct: dayFit,
      eveningFitPct: eveningFit,
      unlitAtNight: eveningFit === 0 && (dayFit ?? 0) > 0,
    };
  });

  const topAdtmFaces = result.faces
    .map((f) => {
      const p = f.periods.find((row) => row.daypartId === activeDaypart) ?? f.periods[0];
      return {
        faceId: f.faceId,
        siteName: f.siteName,
        faceLabel: f.faceLabel,
        directionalDemand: p?.directionalDemand ?? null,
        viewabilityFit: p?.viewabilityFit ?? null,
        acsPicked: result.composite.selectedFaceIds.includes(f.faceId),
      };
    })
    .sort((a, b) => (b.directionalDemand ?? -1) - (a.directionalDemand ?? -1))
    .slice(0, 6);

  return {
    studyId: job.id,
    status: job.status,
    resultStatus: result.status,
    adtmRoutesComputed: result.routes.length,
    daypart: activeDaypart,
    aamTargetingStatus: result.targeting.status,
    targetPopulation: result.targeting.population != null ? Math.round(result.targeting.population) : null,
    minimumOpportunities: result.minimumOpportunities,
    selectedPlanReach1Plus: base?.reach1Plus != null ? Math.round(base.reach1Plus) : null,
    selectedPlanReachNPlus: base?.reachNPlus != null ? Math.round(base.reachNPlus) : null,
    averageFrequency: base?.averageOtsFrequency ?? null,
    acsStatus: result.composite.status,
    acsObjective: result.composite.objective,
    acsRecommendedCount: result.composite.selectedFaceIds.length,
    acsTotalCost: result.composite.totalCost,
    acsRemainingBudget: result.composite.remainingBudget,
    acsReach1Plus: Math.round(result.composite.totalReach1Plus ?? 0),
    acsReachNPlus: Math.round(result.composite.totalReachNPlus ?? 0),
    currency: result.composite.currency,
    acsRecommendedPicks,
    topAdtmFaces,
    warnings: result.warnings.slice(0, 4),
  };
}
