import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AS_TIER_VERSION,
  classifyFaceAsTier,
  scoreAbontenFace,
} from './abonten-score';
import {
  composeStudy,
  insideStudyZone,
  selectPortfolioWithFrontier,
  type StudyEvidence,
} from './planning-study.model';
import { planningStudyBasis } from './planning-math';
import {
  resolveAgeBandsFromVoiceArgs,
  resolveSecGroupsFromVoiceArgs,
} from './planning-realtime.service';
import { PLANNING_BASELINE } from './planning-calibration';
import type { PlanningStudyFace, PlanningStudyRequest } from '@abonten/contracts/planning-study';

describe('Directional Viewability Fit & Face AS Tiers', () => {
  it('computes Viewability Fit strictly over the intended approach direction (immune to two-way dilution)', () => {
    const peers = Array.from({ length: 16 }, (_, i) => (i + 1) * 8); // max 128
    const result = scoreAbontenFace(
      [
        { direction: 'forward', weight: 100, viewable: true, viewableShare: 1 },
        { direction: 'reverse', weight: 100, viewable: false, viewableShare: 0 },
      ],
      'forward',
      peers,
    );
    assert.equal(result.demandWeight, 100);
    assert.equal(result.viewabilityFit, 100, 'Directional Fit must be 100%, not 50% diluted by back-facing traffic');
    assert.equal(result.directionalAssessmentCoverage, 1);

    const tier = classifyFaceAsTier({
      directionalDemand: result.directionalDemand,
      viewabilityFit: result.viewabilityFit,
      directionalAssessmentCoverage: result.directionalAssessmentCoverage,
      daypartEligibility: 'eligible',
      matchedPeerCount: peers.length,
    });
    assert.equal(tier, 'prime');
    assert.equal(AS_TIER_VERSION, 'as-tiers-v1');
  });

  it('preserves exact floating-point demand parity under fractional digital viewableShare', () => {
    // 8 smaller peers, 2 exactly equal to 123.456, 2 larger => rank = (8 + 0.5 + 0.5) / 12 = 75%
    const w = 123.456;
    const peers = [10, 20, 30, 40, 50, 60, 70, 80, w, w, 200, 300];
    const result = scoreAbontenFace(
      [{ direction: 'forward', weight: w, viewable: true, viewableShare: 0.9 }],
      'forward',
      peers,
    );
    assert.equal(result.demandWeight, w);
    assert.equal(result.directionalDemand, 75);
    assert.ok(Math.abs((result.viewabilityFit ?? 0) - 90) < 1e-9);
    const tier = classifyFaceAsTier({
      directionalDemand: result.directionalDemand,
      viewabilityFit: result.viewabilityFit,
      directionalAssessmentCoverage: result.directionalAssessmentCoverage,
      daypartEligibility: 'eligible',
      matchedPeerCount: peers.length,
    });
    assert.equal(tier, 'prime');
  });

  it('keeps unresolved directional weight in denominator (conservative partial Fit) and withholds tier', () => {
    const peers = Array.from({ length: 16 }, (_, i) => (i + 1) * 5);
    const result = scoreAbontenFace(
      [
        { direction: 'forward', weight: 80, viewable: true, viewableShare: 1 },
        { direction: 'forward', weight: 20, viewable: null, viewableShare: null },
      ],
      'forward',
      peers,
    );
    assert.equal(result.directionalAssessmentCoverage, 0.8);
    assert.equal(result.viewabilityFit, 80);

    const tier = classifyFaceAsTier({
      directionalDemand: result.directionalDemand,
      viewabilityFit: result.viewabilityFit,
      directionalAssessmentCoverage: result.directionalAssessmentCoverage,
      daypartEligibility: 'eligible',
      matchedPeerCount: peers.length,
    });
    assert.equal(tier, null);
  });

  it('withholds Viewability Fit below 80% directional coverage and withholds tiers when ineligible or peers < 12', () => {
    const peers16 = Array.from({ length: 16 }, (_, i) => (i + 1) * 5);
    const partialBelow80 = scoreAbontenFace(
      [
        { direction: 'forward', weight: 79, viewable: true, viewableShare: 1 },
        { direction: 'forward', weight: 21, viewable: null, viewableShare: null },
      ],
      'forward',
      peers16,
    );
    assert.equal(partialBelow80.viewabilityFit, null);

    assert.equal(
      classifyFaceAsTier({
        directionalDemand: 90,
        viewabilityFit: 95,
        directionalAssessmentCoverage: 1,
        daypartEligibility: 'ineligible_unlit',
        matchedPeerCount: 20,
      }),
      null,
    );
    assert.equal(
      classifyFaceAsTier({
        directionalDemand: 90,
        viewabilityFit: 95,
        directionalAssessmentCoverage: 1,
        daypartEligibility: 'eligible',
        matchedPeerCount: 11,
      }),
      null,
    );
    assert.equal(
      classifyFaceAsTier({
        directionalDemand: 60,
        viewabilityFit: 70,
        directionalAssessmentCoverage: 1,
        daypartEligibility: 'eligible',
        matchedPeerCount: 12,
      }),
      'strong',
    );
    assert.equal(
      classifyFaceAsTier({
        directionalDemand: 80,
        viewabilityFit: 30,
        directionalAssessmentCoverage: 1,
        daypartEligibility: 'eligible',
        matchedPeerCount: 12,
      }),
      'selective',
    );
    assert.equal(
      classifyFaceAsTier({
        directionalDemand: 20,
        viewabilityFit: 35,
        directionalAssessmentCoverage: 1,
        daypartEligibility: 'eligible',
        matchedPeerCount: 12,
      }),
      'watch',
    );
  });
});

describe('Plan ACS diagnostics, Coverage Goal, Ceiling, Knee & Daypart Eligibility', () => {
  function makeFace(
    id: string,
    cost: number,
    litAtNight: boolean,
    selected: boolean,
    format: 'static' | 'digital_led' = litAtNight ? 'digital_led' : 'static',
  ): PlanningStudyFace {
    return {
      siteId: `site-${id}`,
      faceId: `face-${id}`,
      siteCode: `LAG-00${id}`,
      siteName: `Victoria Island Board ${id}`,
      format,
      faceLabel: 'A',
      longitude: 3.42,
      latitude: 6.45,
      selected,
      researchReference: false,
      commerciallyEligible: true,
      commercialReason: null,
      flightCost: cost,
      currency: 'NGN',
      availability: 'available',
      approach: {
        longitude: 3.42,
        latitude: 6.45,
        bearingDeg: 0,
        halfWidthMetres: 25,
        source: 'osm',
      },
      illumination: {
        type: litAtNight ? 'led' : 'none',
        hours: litAtNight ? '18:00-06:00' : null,
      },
      profile: {
        facingDeg: 180,
        sightline: { longitude: 3.42, latitude: 6.448 },
        viewingDistanceMetres: 150,
        viewingAngleDeg: 120,
        minimumViewSeconds: 2,
        obstruction: 'clear',
        displaySchedule: { startHour: 0, endHour: 24 },
        illuminationSchedule: litAtNight ? { startHour: 18, endHour: 6 } : null,
      },
      periods: [],
    };
  }

  it('produces non-zero 1+/3+ reach, exact local population, ceiling, unlit evening eligibility, and coverage goal against winner', () => {
    const faceDayUnlit = makeFace('1', 2_000_000, false, false, 'static');
    const faceDigitalLit = makeFace('2', 3_000_000, true, true, 'digital_led');

    // Distinct 1-based zones 1..25 (5x5 grid with distinct road points so generatePairs emits real pairs)
    const zones = Array.from({ length: 25 }, (_, idx) => {
      const id = idx + 1;
      const col = idx % 5;
      const row = Math.floor(idx / 5);
      return {
        id,
        // Unequal populations in zone 6 (outer feeder) vs zone 9 (inner local) & zone 13 (center)
        residents: id === 13 ? 100_000 : id === 9 ? 40_000 : id === 6 ? 50_000 : 10_000,
        populationCoverage: 1,
        places: { home: 10, work: 10, shop: 10, leisure: 10, school: 5 },
        roadPoint: { longitude: 3.40 + col * 0.01, latitude: 6.43 + row * 0.01 },
      };
    });
    assert.equal(insideStudyZone(6), false);
    assert.equal(insideStudyZone(9), true);
    assert.equal(insideStudyZone(13), true);

    const ALL_AGE_BANDS = [
      '0_4', '5_9', '10_14', '15_19', '20_24', '25_29', '30_34', '35_39',
      '40_44', '45_49', '50_54', '55_59', '60_64', '65_69', '70_74', '75_79', '80_plus',
    ];
    const demoCells = zones.flatMap((z) =>
      ALL_AGE_BANDS.flatMap((band) => {
        const share = band === '20_24' ? 0.4 : band === '15_19' ? 0.1 : 0;
        return [
          { zoneId: z.id, sex: 'male' as const, ageBand: band, residents: (z.residents ?? 0) * share, coverage: 1 },
          { zoneId: z.id, sex: 'female' as const, ageBand: band, residents: (z.residents ?? 0) * share, coverage: 1 },
        ];
      }),
    );

    const makeRoute = (id: string) => ({
      id,
      path: '',
      share: 1,
      durationSeconds: 180,
      distanceMetres: 1500,
      evidence: 'mapbox_traffic_indicated' as const,
      points: [
        { longitude: 3.42, latitude: 6.445 },
        { longitude: 3.42, latitude: 6.45 },
        { longitude: 3.42, latitude: 6.455 },
      ],
      segments: [
        { distanceMetres: 550, durationSeconds: 46, speedMps: 12 },
        { distanceMetres: 550, durationSeconds: 46, speedMps: 12 },
      ],
    });
    const pair = {
      id: 'z13-z14',
      originZone: 13,
      destinationZone: 14,
      distanceKm: 1.5,
      origin: { longitude: 3.42, latitude: 6.45 },
      destination: { longitude: 3.43, latitude: 6.45 },
      demandWeight: 100,
      contributions: [
        {
          homeZone: 13,
          activityZone: 14,
          category: 'leisure' as const,
          direction: 'toward_places' as const,
          mappedPlaces: 10,
          weight: 100,
          localTimeFactor: 1,
        },
      ],
    };

    const evidence: StudyEvidence = {
      sources: [],
      zones,
      generatedPairCount: 1,
      populationCoverage: 1,
      warnings: [],
      benchmarkApproaches: Array.from({ length: 12 }, () => ({
        longitude: 3.42,
        latitude: 6.45,
        bearingDeg: 0,
        halfWidthMetres: 25,
        source: 'osm',
      })),
      demographics: {
        sources: [
          {
            layer: 'population_demographics',
            sourceKey: 'worldpop-age-sex:m:20_24',
            version: '2026',
            referenceYear: 2026,
            attribution: 'WorldPop',
            licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
          },
        ],
        supportedAgeBands: ALL_AGE_BANDS,
        sexSupported: true,
        cells: demoCells,
      },
      periods: [
        {
          id: 'weekday_morning',
          departureAt: '2026-12-10T08:00:00Z',
          daypart: 'weekday_morning',
          generatedWeight: 100,
          generatedByHomePurpose: { '13:leisure': 100 },
          pairs: [{ pair, routes: [makeRoute('r-am')], unavailableReason: null }],
        },
        {
          id: 'weekday_evening',
          departureAt: '2026-12-10T19:00:00Z',
          daypart: 'weekday_evening',
          generatedWeight: 100,
          generatedByHomePurpose: { '13:leisure': 100 },
          pairs: [{ pair, routes: [makeRoute('r-eve')], unavailableReason: null }],
        },
      ],
    };

    const request: PlanningStudyRequest = {
      countryCode: 'NG',
      center: { longitude: 3.42, latitude: 6.45 },
      radiusKm: 4,
      timeZone: 'Africa/Lagos',
      flight: { startDate: '2026-12-10', endDate: '2026-12-24' },
      budget: { amount: 6_000_000, currency: 'NGN' },
      objective: 'frequency',
      minimumOpportunities: 3,
      coverageGoalPct: 20,
      faces: [
        { siteId: faceDayUnlit.siteId, faceId: faceDayUnlit.faceId },
        { siteId: faceDigitalLit.siteId, faceId: faceDigitalLit.faceId },
      ],
      selectedFaceIds: [faceDigitalLit.faceId],
      dayparts: [
        { id: 'weekday_morning', label: 'Weekday morning', localHour: 8, dayType: 'weekday' },
        { id: 'weekday_evening', label: 'Weekday evening', localHour: 19, dayType: 'weekday' },
      ],
      sampling: { mode: 'recommended', directedPairs: 1, referencePairs: 1 },
      target: { ageBands: ['20_24'], sex: 'male' },
      assumptions: { ...PLANNING_BASELINE },
      confirmPublicRoadTransfer: true,
    };

    const result = composeStudy('study-test-1', 'sig-1', request, [faceDayUnlit, faceDigitalLit], evidence);

    // 1. Typed daypartEligibility distinguishes unlit evening face accurately
    const unlitEvening = result.faces
      .find((f) => f.faceId === faceDayUnlit.faceId)
      ?.periods.find((p) => p.daypartId === 'weekday_evening');
    assert.equal(unlitEvening?.daypartEligibility, 'ineligible_unlit');
    assert.equal(unlitEvening?.asTier, null);

    const litEvening = result.faces
      .find((f) => f.faceId === faceDigitalLit.faceId)
      ?.periods.find((p) => p.daypartId === 'weekday_evening');
    assert.equal(litEvening?.daypartEligibility, 'eligible');
    assert.equal(litEvening?.viewabilityFit, 100);
    assert.equal(litEvening?.asTier, 'strong');

    // 2. Local 9 zones {7,8,9,12,13,14,17,18,19} have 100k + 40k + 7*10k = 210,000 total => 40% male 20_24 = 84,000
    // (excludes outer feeder zone 6 with 50k residents)
    const baseScenario = result.audience.scenarios.find((s) => s.id === 'base')!;
    assert.ok(Math.abs((baseScenario.localPopulation ?? 0) - 84_000) < 100);
    assert.ok(baseScenario.reach1Plus > 0, 'Distinct endpoints must generate positive 1+ reach');
    assert.ok(result.composite.selectedFaceIds.length > 0, 'ACS must pick faces when reach > 0');
    assert.ok((result.composite.corridorCeiling?.reach1Plus ?? 0) >= (result.composite.totalReach1Plus ?? 0));
    assert.ok(result.composite.costPerThousandTarget != null && result.composite.costPerThousandTarget > 0);
    assert.ok(result.composite.opportunityCost != null && result.composite.opportunityCost.deltaObjectivePeople >= 0);
    assert.ok(result.composite.coverageGoal != null);
    assert.equal(result.composite.coverageGoal!.goalPct, 20);
    assert.ok(Number.isFinite(result.composite.coverageGoal!.achievedLocalPct!));
    assert.ok(Number.isFinite(result.composite.coverageGoal!.gapPp!));

    // 3. Under reach objective with minimumOpportunities=3, frontier[*].reachNPlus must track true 3+ reach (<= reach1Plus), never copying 1+
    const reachResult = composeStudy(
      'study-test-reach',
      'sig-2',
      { ...request, objective: 'reach', minimumOpportunities: 3 },
      [faceDayUnlit, faceDigitalLit],
      evidence,
    );
    for (const pt of reachResult.composite.frontier ?? []) {
      assert.ok(pt.reachNPlus <= pt.reach1Plus + 1e-6);
    }
    assert.equal(
      Math.round(reachResult.composite.frontier?.at(-1)?.reachNPlus ?? 0),
      Math.round(reachResult.composite.totalReachNPlus ?? 0),
    );
  });

  it('enforces monotone Pareto frontier, seeds feasible current selection, and finds cheaper single-face knees', () => {
    // 2 people cohorts: face 0 (cost 100) reaches 100 once; face 1 (cost 60) reaches 90 once.
    // Under reach objective, budget 100: winner is face 0 (cost 100, score 100); knee is face 1 (cost 60 <= 75, score 90 >= 85).
    const people = [
      { weight: 90, local: true, counts: new Uint32Array([1, 1]) },
      { weight: 10, local: true, counts: new Uint32Array([1, 0]) },
    ];
    const { chosen, fullFrontier } = selectPortfolioWithFrontier(
      people,
      [
        { index: 0, cost: 100 },
        { index: 1, cost: 60 },
      ],
      100,
      3,
      'reach',
    );
    assert.deepEqual(chosen, [0]);
    // Every point on reach frontier must report 0 for 3+ reach since max count is 1!
    for (const pt of fullFrontier) {
      assert.equal(pt.reachNPlus, 0);
    }
    const knee = fullFrontier.find((pt) => pt.indices.length > 0 && pt.cost <= 75 && pt.objectiveScore >= 85);
    assert.ok(knee, 'Cheaper 1-face alternative at 60% cost & 90% reach must qualify as knee');
    assert.deepEqual(knee!.indices, [1]);

    // Strict monotonicity under reach_and_frequency
    const rfPeople = [
      { weight: 100, local: true, counts: new Uint32Array([1, 3, 1]) },
      { weight: 20, local: true, counts: new Uint32Array([0, 0, 1]) },
    ];
    const rf = selectPortfolioWithFrontier(
      rfPeople,
      [
        { index: 0, cost: 10 },
        { index: 1, cost: 20 },
        { index: 2, cost: 30 },
      ],
      30,
      3,
      'reach_and_frequency',
      0.5,
    );
    for (let i = 1; i < rf.fullFrontier.length; i++) {
      assert.ok(
        rf.fullFrontier[i].objectiveScore > rf.fullFrontier[i - 1].objectiveScore,
        'reach_and_frequency frontier must be strictly monotone in objectiveScore',
      );
    }
  });

  it('maps 18+ voice age presets conservatively to 20+ with disclosure and keeps planningStudyBasis invariant across demographic edits', () => {
    const adult18 = resolveAgeBandsFromVoiceArgs(undefined, '18_plus');
    assert.equal(adult18.adult18Requested, true);
    assert.ok(adult18.ageBands?.includes('20_24'));
    assert.ok(!adult18.ageBands?.includes('15_19'));
    assert.match(adult18.disclosure ?? '', /ages 20\+ modeled/i);

    const young18_34 = resolveAgeBandsFromVoiceArgs(undefined, '18_34');
    assert.deepEqual(young18_34.ageBands, ['20_24', '25_29', '30_34']);
    assert.equal(young18_34.adult18Requested, true);

    const sec = resolveSecGroupsFromVoiceArgs(['AB', 'C1']);
    assert.deepEqual(sec, ['A', 'B', 'C1']);

    const baseReq: PlanningStudyRequest = {
      countryCode: 'NG',
      center: { longitude: 3.42, latitude: 6.45 },
      radiusKm: 6,
      timeZone: 'Africa/Lagos',
      flight: { startDate: '2026-12-10', endDate: '2027-01-07' },
      budget: { amount: 15_000_000, currency: 'NGN' },
      objective: 'reach',
      minimumOpportunities: 3,
      faces: [{ siteId: 's1', faceId: 'f1' }],
      selectedFaceIds: [],
      dayparts: [
        { id: 'weekday_morning', label: 'Weekday morning', localHour: 8, dayType: 'weekday' },
      ],
      sampling: { mode: 'recommended', directedPairs: 34, referencePairs: 72 },
      target: {
        sex: 'male',
        ageBands: ['20_24', '25_29', '30_34'],
        sec: { groups: ['A', 'B'] },
      },
      assumptions: { ...PLANNING_BASELINE },
      confirmPublicRoadTransfer: true,
    };
    const femReq: PlanningStudyRequest = {
      ...baseReq,
      objective: 'frequency',
      coverageGoalPct: 20,
      target: {
        sex: 'female',
        ageBands: ['25_29', '30_34', '35_39'],
        sec: { groups: ['C1'] },
      },
    };
    assert.equal(planningStudyBasis(baseReq), planningStudyBasis(femReq));
  });
});
