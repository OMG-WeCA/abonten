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
import { MarketplaceService } from '../marketplace/marketplace.service';
import { PlanningDraftsService } from './planning-drafts.service';
import { PoiStrategyService } from './poi-strategy.service';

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
  userId: string;
  orgId: string;
  contextKey: string;
  locale: 'en' | 'fr';
  model: string;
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

const DEFAULT_REALTIME_MODEL = 'gpt-realtime';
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
    'When the conversation turns to places, retail chains, POIs, budgets, corridors, or trade-offs, use your map and strategy tools seamlessly so the canvas updates live as you talk. Keep spoken turns natural and punchy (a couple of sentences unless they want a deeper dive) — give the real insight, the trade-off, and a smart next move instead of reading out raw lists or IDs.',
    'Keep the facts honest: rely on tool outputs for store counts, board names, coverage, and spend rather than inventing figures. Treat POI proximity and intercept scores as modeled spatial indicators rather than measured POS sales lift, distinguish advisory retail floor reserves from bookable partner OOH quotes, and leave final booking or payment actions to the user.',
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
  ) {
    this.runtime = runtime ?? { fetch: globalThis.fetch.bind(globalThis), timeoutMs: 20_000 };
  }

  get apiKey(): string {
    return (this.config.get<string>('OPENAI_API_KEY') ?? '').trim();
  }

  get model(): string {
    return (this.config.get<string>('OPENAI_REALTIME_MODEL') ?? DEFAULT_REALTIME_MODEL).trim();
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
      userId: actor.user.userId,
      orgId: actor.orgId,
      contextKey,
      locale,
      model: this.model,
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
    let model = this.model;
    let durationSeconds: number | null =
      typeof body.durationSeconds === 'number' && Number.isFinite(body.durationSeconds)
        ? Math.max(0, Math.round(body.durationSeconds))
        : null;
    if (leaseRaw) {
      const lease = JSON.parse(leaseRaw) as RealtimeLeaseRecord;
      if (lease.userId !== actor.user.userId || lease.orgId !== actor.orgId) {
        throw new ForbiddenException('Voice session does not belong to the active user/organization.');
      }
      model = lease.model;
      if (durationSeconds === null) {
        durationSeconds = Math.max(0, Math.round((Date.now() - lease.createdAt) / 1000));
      }
    } else {
      // Allow final in-flight response.done right as the session ends if user is an active org member
      await this.drafts.list({ userId: actor.user.userId, organizationId: actor.orgId });
    }

    const parsed = parseOpenAiUsage(body.usage);
    if (this.aiUsage && parsed.totalTokens > 0) {
      await this.aiUsage.recordUsage({
        organizationId: actor.orgId,
        userId: actor.user.userId,
        feature: 'live_voice',
        model,
        sessionId,
        providerResponseId,
        usage: parsed,
        durationSeconds,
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
        (a) => a.type !== 'plot_poi_strategy' && a.type !== 'apply_faces_to_plan',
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
