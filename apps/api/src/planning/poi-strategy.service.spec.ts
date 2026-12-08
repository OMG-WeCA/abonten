import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestException, ForbiddenException, HttpException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { DatabaseService } from '../common/database.service';
import type { ExchangeRatesService } from '../inventory/exchange-rates.service';
import type { RedisService } from '../common/redis.service';
import type { MarketplaceService } from '../marketplace/marketplace.service';
import type { PlanningDraftsService } from './planning-drafts.service';
import { PoiStrategyService, type StrategyActor } from './poi-strategy.service';
import { PlanningRealtimeService } from './planning-realtime.service';

const ACTOR: StrategyActor = {
  user: {
    userId: '11111111-1111-4111-8111-111111111111',
    email: 'chidi@mediareach.com',
    activeOrgId: '22222222-2222-4222-8222-222222222222',
    role: 'org_owner',
    sessionVersion: 1,
  },
  orgId: '22222222-2222-4222-8222-222222222222',
};

function makeFakeDb(options?: {
  memberValid?: boolean;
  osmPois?: Record<string, unknown>[];
  faces?: Record<string, unknown>[];
  unavailableFaceIds?: string[];
  rateCards?: Record<string, unknown>[];
}): DatabaseService {
  const memberValid = options?.memberValid ?? true;
  const osmPois = options?.osmPois ?? [
    {
      external_id: 'poi-1',
      name: 'Shoprite Ikeja City Mall',
      category: 'shopping',
      subcategory: 'supermarket',
      lat: 6.6143,
      lng: 3.3581,
      import_version: 'osm-2026-q4',
    },
    {
      external_id: 'poi-2',
      name: 'Spar Lekki Phase 1',
      category: 'shopping',
      subcategory: 'supermarket',
      lat: 6.4475,
      lng: 3.4723,
      import_version: 'osm-2026-q4',
    },
    {
      external_id: 'poi-3',
      name: '=HYPERLINK("http://evil.test","Justrite Badagry")',
      category: 'shopping',
      subcategory: 'supermarket',
      lat: 6.4316,
      lng: 2.8876,
      import_version: 'osm-2026-q4',
    },
  ];
  const faces = options?.faces ?? [
    {
      site_id: 'site-1',
      face_id: 'face-1',
      site_code: 'IKJ-001',
      site_name: 'Alausa Mall Approach LED',
      face_label: 'A',
      city: 'Lagos',
      country: 'Nigeria',
      format: 'digital_led',
      width: 12,
      height: 4,
      units: 'm',
      illumination_type: 'digital',
      latitude: 6.6148,
      longitude: 3.3584, // ~65m from Shoprite Ikeja
      address: 'Alausa Ikeja',
      region: 'Lagos',
      has_conflict: false,
    },
    {
      site_id: 'site-2',
      face_id: 'face-2',
      site_code: 'LEK-001',
      site_name: 'Admiralty Way Billboard',
      face_label: 'A',
      city: 'Lagos',
      country: 'Nigeria',
      format: 'static',
      width: 10,
      height: 4,
      units: 'm',
      illumination_type: 'backlit',
      latitude: 6.448,
      longitude: 3.4728, // ~75m from Spar Lekki
      address: 'Admiralty Way Lekki',
      region: 'Lagos',
      has_conflict: false,
    },
    {
      site_id: 'site-3',
      face_id: 'face-3',
      site_code: '3MB-001',
      site_name: 'Third Mainland Expressway Spectacular',
      face_label: 'A',
      city: 'Lagos',
      country: 'Nigeria',
      format: '3d',
      width: 18,
      height: 6,
      units: 'm',
      illumination_type: 'backlit',
      latitude: 6.502,
      longitude: 3.395, // Far from POIs, high corridor reach!
      address: 'Third Mainland Bridge',
      region: 'Lagos',
      has_conflict: false,
    },
  ];
  const unavailable = new Set(options?.unavailableFaceIds ?? []);
  const rateCards = options?.rateCards ?? [
    { site_id: 'site-1', face_id: 'face-1', currency: 'NGN', rates: { perMonth: 2_500_000 } },
    { site_id: 'site-2', face_id: 'face-2', currency: 'NGN', rates: { perMonth: 2_000_000 } },
    { site_id: 'site-3', face_id: 'face-3', currency: 'NGN', rates: { perMonth: 1_500_000 } },
  ];

  const query = async (sql: string) => {
    if (sql.includes('FROM organizations o')) {
      return memberValid ? [{ type: 'agency', status: 'active' }] : [];
    }
    if (sql.includes('FROM enrichment_imports')) {
      return [{ id: 'imp-ng-1', version: 'osm-2026-q4', reference_year: 2026, feature_count: 5471 }];
    }
    if (sql.includes('FROM enrichment_features')) {
      return osmPois;
    }
    if (sql.includes('FROM site_faces f')) {
      return faces.map((f) => ({
        ...f,
        has_conflict: unavailable.has(String(f.face_id)),
      }));
    }
    if (sql.includes('FROM rate_cards')) {
      return rateCards;
    }
    return [];
  };

  return {
    transaction: async <T>(fn: (manager: { query: typeof query }) => Promise<T>) => fn({ query }),
    dataSource: {
      manager: { query },
    },
  } as unknown as DatabaseService;
}

function makeFakeFx(): ExchangeRatesService {
  return {
    getSnapshot: async () => ({
      base: 'USD',
      asOf: '2026-12-06',
      rates: { USD: 1, NGN: 1500, GHS: 15, XAF: 600, XOF: 600, EUR: 0.92 },
    }),
  } as unknown as ExchangeRatesService;
}

function makeFakeRedis(): RedisService {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  return {
    instance: {
      get: async (k: string) => kv.get(k) ?? null,
      set: async (k: string, v: string, ...args: unknown[]) => {
        if (args.includes('NX') && kv.has(k)) return null;
        kv.set(k, v);
        return 'OK';
      },
      del: async (k: string) => (kv.delete(k) ? 1 : 0),
      exists: async (k: string) => (kv.has(k) ? 1 : 0),
      expire: async () => 1,
      sadd: async (k: string, member: string) => {
        if (!sets.has(k)) sets.set(k, new Set());
        sets.get(k)!.add(member);
        return 1;
      },
      srem: async (k: string, member: string) => {
        return sets.get(k)?.delete(member) ? 1 : 0;
      },
      smembers: async (k: string) => [...(sets.get(k) ?? [])],
    },
  } as unknown as RedisService;
}

describe('PoiStrategyService', () => {
  it('blocks non-members from evaluating POI strategy', async () => {
    const svc = new PoiStrategyService(makeFakeDb({ memberValid: false }), makeFakeFx());
    await assert.rejects(
      () =>
        svc.evaluateStrategy(ACTOR, {
          country: 'Nigeria',
          city: 'Lagos',
          categories: ['supermarkets'],
          budget: 10_000_000,
          currency: 'NGN',
          startDate: '2027-01-01',
          endDate: '2027-01-29',
        }),
      ForbiddenException,
    );
  });

  it('rejects oversized custom CSV pin payloads (> 200)', async () => {
    const svc = new PoiStrategyService(makeFakeDb(), makeFakeFx());
    const customPins = Array.from({ length: 201 }, (_, i) => ({
      name: `Store ${i}`,
      latitude: 6.5,
      longitude: 3.35,
    }));
    await assert.rejects(
      () =>
        svc.evaluateStrategy(ACTOR, {
          country: 'Nigeria',
          categories: ['custom'],
          customPins,
          budget: 10_000_000,
          currency: 'NGN',
          startDate: '2027-01-01',
          endDate: '2027-01-29',
        }),
      BadRequestException,
    );
  });

  it('distinguishes covered POIs, true floor gaps, and budget-unselected POIs while keeping City Reach fair', async () => {
    const svc = new PoiStrategyService(makeFakeDb(), makeFakeFx());
    // Tight budget (2.6M NGN) can only buy 1 of the 2 POI-adjacent boards,
    // leaving 1 POI covered, 1 POI unselected_or_unavailable (nearby board exists!), and 1 POI no_listed_inventory (true floor gap).
    const res = await svc.evaluateStrategy(ACTOR, {
      country: 'Nigeria',
      city: 'Lagos',
      categories: ['supermarkets'],
      radiusMeters: 500,
      budget: 2_600_000,
      currency: 'NGN',
      startDate: '2027-01-01',
      endDate: '2027-01-29',
      includeFloorReserve: false,
      activeScenario: 'poi_proximity',
    });

    assert.equal(res.pois.length, 3);
    const covered = res.pois.filter((p) => p.coverageStatus === 'covered');
    const unselected = res.pois.filter((p) => p.coverageStatus === 'unselected_or_unavailable');
    const floorGaps = res.pois.filter((p) => p.coverageStatus === 'no_listed_inventory');

    assert.equal(covered.length, 1);
    assert.equal(unselected.length, 1);
    assert.equal(floorGaps.length, 1);
    assert.equal(floorGaps[0].name.includes('Justrite Badagry'), true);

    const prox = res.scenarios.find((s) => s.id === 'poi_proximity')!;
    const reach = res.scenarios.find((s) => s.id === 'city_reach')!;
    const blended = res.scenarios.find((s) => s.id === 'blended')!;
    assert.ok(prox && reach && blended);
    // City Reach evaluates across the FULL listed market pool (including 3MB-001 3D spectacular outside POI radii!)
    assert.ok(reach.selectedFaceIds.includes('face-3'));
    assert.match(res.provenance.honestyDisclosure, /not measured POS sales lift/i);
  });

  it('generates valid PDF 1.4 and formula-hardened CSV exports', async () => {
    const svc = new PoiStrategyService(makeFakeDb(), makeFakeFx());
    const req = {
      country: 'Nigeria',
      city: 'Lagos',
      categories: ['supermarkets'] as ('supermarkets')[],
      radiusMeters: 500 as const,
      budget: 10_000_000,
      currency: 'NGN',
      startDate: '2027-01-01',
      endDate: '2027-01-29',
    };
    const pdf = await svc.exportStrategyPdf(ACTOR, req);
    assert.equal(pdf.subarray(0, 8).toString('utf8'), '%PDF-1.4');
    assert.ok(pdf.length > 500);

    const csv = (await svc.exportStrategyCsv(ACTOR, req)).toString('utf8');
    // Leading '=' formula trigger must be stripped/escaped and never appear raw in a CSV cell
    assert.equal(csv.includes(',=HYPERLINK'), false, 'CSV must never emit raw formula trigger');
    assert.equal(csv.includes(',"=HYPERLINK'), false, 'CSV must never emit raw quoted formula trigger');
    assert.ok(csv.includes('Justrite Badagry'), 'CSV should retain sanitized venue name');
  });

  it('never classifies a POI with a booked/unavailable listed neighbor as no_listed_inventory and survives FX outage on native currency', async () => {
    const failingFx = {
      getSnapshot: async () => {
        throw new Error('FX upstream offline');
      },
    } as unknown as ExchangeRatesService;
    // Mark face-1 (65m from Shoprite Ikeja) as booked/unavailable
    const svc = new PoiStrategyService(makeFakeDb({ unavailableFaceIds: ['face-1'] }), failingFx);
    const res = await svc.evaluateStrategy(ACTOR, {
      country: 'Nigeria',
      city: 'Lagos',
      categories: ['supermarkets'],
      radiusMeters: 500,
      budget: 10_000_000,
      currency: 'NGN',
      startDate: '2027-01-01',
      endDate: '2027-01-29',
      includeFloorReserve: true,
      activeScenario: 'poi_proximity',
    });

    const shoprite = res.pois.find((p) => p.name.includes('Shoprite'))!;
    const badagry = res.pois.find((p) => p.name.includes('Badagry'))!;
    // Shoprite has a listed (currently booked) face 65m away -> MUST be unselected_or_unavailable, NOT no_listed_inventory!
    assert.equal(shoprite.coverageStatus, 'unselected_or_unavailable');
    assert.equal(shoprite.recommendedFloorReserve, 0);
    // Badagry truly has 0 listed faces -> no_listed_inventory!
    assert.equal(badagry.coverageStatus, 'no_listed_inventory');
    assert.ok(badagry.recommendedFloorReserve > 0);
  });

  it('rejects inverted or invalid flight date windows', async () => {
    const svc = new PoiStrategyService(makeFakeDb(), makeFakeFx());
    await assert.rejects(
      () =>
        svc.evaluateStrategy(ACTOR, {
          country: 'Nigeria',
          categories: ['supermarkets'],
          budget: 5_000_000,
          currency: 'NGN',
          startDate: '2027-02-15',
          endDate: '2027-02-01',
        }),
      BadRequestException,
    );
  });
});

describe('PlanningRealtimeService', () => {
  const makeConfig = (values: Record<string, string>) =>
    ({
      get: (k: string) => values[k],
    }) as unknown as ConfigService;

  const makeDrafts = () =>
    ({
      list: async () => ({ items: [] }),
    }) as unknown as PlanningDraftsService;

  const makeMarketplace = () =>
    ({
      search: async () => ({ total: 0, items: [] }),
    }) as unknown as MarketplaceService;

  it('respects OPENAI_REALTIME_ENABLED=false kill-switch', async () => {
    const svc = new PlanningRealtimeService(
      makeConfig({ OPENAI_API_KEY: 'sk-test', OPENAI_REALTIME_ENABLED: 'false' }),
      makeFakeRedis(),
      makeDrafts(),
      new PoiStrategyService(makeFakeDb(), makeFakeFx()),
      makeMarketplace(),
    );
    assert.equal(svc.status().realtimeAvailable, false);
    await assert.rejects(
      () => svc.createSession({ user: ACTOR.user as never, orgId: ACTOR.orgId }, { locale: 'en' }),
      ServiceUnavailableException,
    );
  });

  it('enforces max 2 concurrent leases, lease ownership, and atomic callId deduplication', async () => {
    const redis = makeFakeRedis();
    let strategyCalls = 0;
    const poiSvc = new PoiStrategyService(makeFakeDb(), makeFakeFx());
    const origEval = poiSvc.evaluateStrategy.bind(poiSvc);
    poiSvc.evaluateStrategy = async (...args) => {
      strategyCalls += 1;
      return origEval(...args);
    };

    let capturedPayload: Record<string, unknown> | null = null;
    const svc = new PlanningRealtimeService(
      makeConfig({ OPENAI_API_KEY: 'sk-test', OPENAI_REALTIME_ENABLED: 'true' }),
      redis,
      makeDrafts(),
      poiSvc,
      makeMarketplace(),
      {
        timeoutMs: 5000,
        fetch: (async (_url, init) => {
          capturedPayload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          return new Response(
            JSON.stringify({
              session: { id: 'live_test_123' },
              transport: { type: 'webrtc', sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\n' },
            }),
            {
              status: 201,
              headers: { 'Content-Type': 'application/json' },
            },
          );
        }) as typeof fetch,
      },
    );

    const s1 = await svc.createSession(
      { user: ACTOR.user as never, orgId: ACTOR.orgId },
      { locale: 'en', sdp: 'v=0\r\no=browser 1 1 IN IP4 0.0.0.0\r\n' },
    );
    const s2 = await svc.createSession(
      { user: ACTOR.user as never, orgId: ACTOR.orgId },
      { locale: 'fr', sdp: 'v=0\r\no=browser 2 2 IN IP4 0.0.0.0\r\n' },
    );
    assert.equal(s1.protocol, 'live');
    assert.equal(s1.model, 'gpt-live-1.1');
    assert.equal(s1.delegationModel, 'gpt-6.2-sol');
    assert.equal(s1.delegationReasoningEffort, 'medium');
    assert.equal(s1.liveSessionId, 'live_test_123');
    assert.ok(s1.sdpAnswer?.startsWith('v=0'));
    assert.equal((capturedPayload as { session?: { delegation?: { responses?: { model?: string } } } } | null)?.session?.delegation?.responses?.model, 'gpt-6.2-sol');
    assert.ok(s2.sessionId !== s1.sessionId);

    // 3rd concurrent session must fail with 429
    await assert.rejects(
      () => svc.createSession({ user: ACTOR.user as never, orgId: ACTOR.orgId }, { locale: 'en' }),
      (err: unknown) => err instanceof HttpException && err.getStatus() === 429,
    );

    // Different org cannot execute tools on s1
    await assert.rejects(
      () =>
        svc.executeTool(
          { user: ACTOR.user as never, orgId: '33333333-3333-4333-8333-333333333333' },
          {
            sessionId: s1.sessionId,
            callId: 'call-1',
            contextKey: 'ctx',
            toolName: 'focus_map_corridor',
            arguments: { corridor: 'Ikeja' },
            locale: 'en',
          },
        ),
      ForbiddenException,
    );

    // First evaluate_poi_strategy executes and returns plot_poi_strategy UI action
    const r1 = await svc.executeTool(
      { user: ACTOR.user as never, orgId: ACTOR.orgId },
      {
        sessionId: s1.sessionId,
        callId: 'call-eval-1',
        contextKey: 'ctx',
        toolName: 'evaluate_poi_strategy',
        arguments: { country: 'Nigeria', city: 'Lagos', categories: ['supermarkets'] },
        locale: 'en',
      },
    );
    assert.equal(r1.status, 'succeeded');
    assert.equal(r1.deduplicated, undefined);
    assert.equal(strategyCalls, 1);
    assert.ok(r1.uiActions.some((a) => a.type === 'plot_poi_strategy'));

    // Duplicate callId is deduplicated without re-running evaluateStrategy
    const r2 = await svc.executeTool(
      { user: ACTOR.user as never, orgId: ACTOR.orgId },
      {
        sessionId: s1.sessionId,
        callId: 'call-eval-1',
        contextKey: 'ctx',
        toolName: 'evaluate_poi_strategy',
        arguments: { country: 'Nigeria', city: 'Lagos', categories: ['supermarkets'] },
        locale: 'en',
      },
    );
    assert.equal(r2.deduplicated, true);
    assert.equal(strategyCalls, 1);

    // Applying a scenario uses the EXACT stored evaluation without calling evaluateStrategy again
    const rApply = await svc.executeTool(
      { user: ACTOR.user as never, orgId: ACTOR.orgId },
      {
        sessionId: s1.sessionId,
        callId: 'call-apply-1',
        contextKey: 'ctx',
        toolName: 'select_strategy_scenario',
        arguments: { scenarioId: 'city_reach', applyToPlan: true },
        locale: 'en',
      },
    );
    assert.equal(rApply.status, 'succeeded');
    assert.equal(strategyCalls, 1, 'Applying a previewed scenario must reuse stored evaluation, not re-evaluate defaults');
    assert.equal(rApply.output.appliedToPlan, true);
    assert.ok(rApply.uiActions.some((a) => a.type === 'apply_faces_to_plan'));

    // Replaying call-apply-1 must NOT re-emit apply_faces_to_plan
    const rApplyReplay = await svc.executeTool(
      { user: ACTOR.user as never, orgId: ACTOR.orgId },
      {
        sessionId: s1.sessionId,
        callId: 'call-apply-1',
        contextKey: 'ctx',
        toolName: 'select_strategy_scenario',
        arguments: { scenarioId: 'city_reach', applyToPlan: true },
        locale: 'en',
      },
    );
    assert.equal(rApplyReplay.deduplicated, true);
    assert.equal(
      rApplyReplay.uiActions.some((a) => a.type === 'apply_faces_to_plan'),
      false,
      'Replayed apply receipt must not re-apply faces to the cart',
    );

    // Ending s1 frees a slot and invalidates further calls on s1
    await svc.endSession({ user: ACTOR.user as never, orgId: ACTOR.orgId }, s1.sessionId);
    await assert.rejects(
      () =>
        svc.executeTool(
          { user: ACTOR.user as never, orgId: ACTOR.orgId },
          {
            sessionId: s1.sessionId,
            callId: 'call-after-end',
            contextKey: 'ctx',
            toolName: 'focus_map_corridor',
            arguments: { corridor: 'Lekki' },
            locale: 'en',
          },
        ),
      NotFoundException,
    );

    const s3 = await svc.createSession(
      { user: ACTOR.user as never, orgId: ACTOR.orgId },
      { locale: 'en', sdp: 'v=0\r\no=browser 3 3 IN IP4 0.0.0.0\r\n' },
    );
    assert.ok(s3.sessionId);
  });
});
