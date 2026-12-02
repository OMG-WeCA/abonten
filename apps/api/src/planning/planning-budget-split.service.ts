import { BadRequestException, Injectable } from '@nestjs/common';
import type {
  BudgetSplitLocationRecommendation,
  BudgetSplitRecommendationRequest,
  BudgetSplitRecommendationResult,
  PlanningLocationRef,
  PlanningObjective,
} from '@abonten/contracts/planning-study';
import { DatabaseService } from '../common/database.service';
import { BillboardSiteEntity } from '../common/entities/billboard-site.entity';
import { ExchangeRatesService } from '../inventory/exchange-rates.service';
import { estimateFaceCost, PLANNING_CURRENCIES, planningDays } from './planning-math';
import { parseLocationIds } from '../marketplace/marketplace-locations.service';
import { findMarket } from '../common/supported-markets';
import { demoVisibilitySql } from '../common/demo-inventory';

function objectiveAlpha(objective: PlanningObjective, reachWeight?: number): number {
  if (objective === 'reach') return 1;
  if (objective === 'frequency') return 0;
  const w = typeof reachWeight === 'number' && Number.isFinite(reachWeight) ? reachWeight : 0.5;
  return Math.min(0.9, Math.max(0.1, w));
}

function globalScore(
  objective: PlanningObjective,
  alpha: number,
  r1: number,
  rN: number,
  threshold: number,
): number {
  if (objective === 'reach' || threshold <= 1) return r1;
  if (objective === 'frequency') return rN;
  return r1 > 0 && rN > 0 ? Math.pow(r1, alpha) * Math.pow(rN, 1 - alpha) : 0;
}

@Injectable()
export class PlanningBudgetSplitService {
  constructor(
    private readonly db: DatabaseService,
    private readonly fx: ExchangeRatesService,
  ) {}

  async recommend(
    orgId: string,
    raw: unknown,
  ): Promise<BudgetSplitRecommendationResult> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new BadRequestException('Provide structured budget split inputs.');
    }
    const body = raw as Partial<BudgetSplitRecommendationRequest>;
    if (!Array.isArray(body.locations) || !body.locations.length || body.locations.length > 16) {
      throw new BadRequestException('Choose 1–16 target locations.');
    }
    if (
      !body.budget ||
      typeof body.budget.amount !== 'number' ||
      !Number.isFinite(body.budget.amount) ||
      body.budget.amount <= 0 ||
      !PLANNING_CURRENCIES.includes(body.budget.currency as (typeof PLANNING_CURRENCIES)[number])
    ) {
      throw new BadRequestException('Provide a positive campaign budget and supported currency.');
    }
    if (!body.flight?.startDate || !body.flight?.endDate || !planningDays(body.flight)) {
      throw new BadRequestException('Provide valid campaign flight dates.');
    }
    const objective: PlanningObjective =
      body.objective === 'frequency' || body.objective === 'reach_and_frequency'
        ? body.objective
        : 'reach';
    const threshold = Math.max(1, Math.round(body.minimumOpportunities ?? 4));
    const alpha = objectiveAlpha(objective, body.reachWeight);
    const currency = body.budget.currency;
    const totalBudget = body.budget.amount;
    const locations = body.locations;
    const lockedMap = new Map<string, { mode: 'percent' | 'amount'; value: number }>();
    for (const l of body.lockedAllocations ?? []) {
      if (l && typeof l.locationId === 'string' && typeof l.value === 'number' && l.value >= 0) {
        lockedMap.set(l.locationId, { mode: l.mode, value: l.value });
      }
    }

    const fxSnapshot = await this.fx.getSnapshotOrFallback();

    // Load all authorized listed partner faces + availability + rate cards per location.
    const capacityByLoc = await Promise.all(
      locations.map((loc) =>
        this.measureLocationCapacity(orgId, loc, body.flight!, currency, fxSnapshot.rates),
      ),
    );

    const notes: string[] = [];
    const usesFx = capacityByLoc.some((c) => c.usedFx);
    if (usesFx) {
      notes.push(
        `Cross-currency face rates converted to ${currency} using ${fxSnapshot.source} (${fxSnapshot.asOf.slice(0, 10)}, indicative).`,
      );
    }

    // POST-STUDY MODE: If Pareto frontiers from completed disjoint studies were provided, run sparse multi-choice knapsack DP!
    if (Array.isArray(body.clusterFrontiers) && body.clusterFrontiers.length > 0) {
      return this.recommendPostStudy(
        locations,
        capacityByLoc,
        body.clusterFrontiers,
        totalBudget,
        currency,
        objective,
        alpha,
        threshold,
        lockedMap,
        usesFx ? fxSnapshot : undefined,
        notes,
      );
    }

    // PRE-STUDY MODE: Bounded proportional water-filling over eligible full-flight media capacity, honoring locks.
    const recs: BudgetSplitLocationRecommendation[] = [];
    const lockedBudgetUsed = new Map<string, number>();
    let lockedTotal = 0;

    for (let i = 0; i < locations.length; i++) {
      const loc = locations[i];
      const cap = capacityByLoc[i];
      const lock = lockedMap.get(loc.id);
      if (lock) {
        const targetAmt =
          lock.mode === 'percent' ? (totalBudget * Math.min(100, lock.value)) / 100 : lock.value;
        const clamped = Math.min(targetAmt, Math.max(0, totalBudget - lockedTotal));
        lockedBudgetUsed.set(loc.id, clamped);
        lockedTotal += clamped;
      }
      if (cap.eligibleFaces === 0 && !lock) {
        recs.push({
          locationId: loc.id,
          name: loc.name,
          countryCode: loc.countryCode,
          recommendedAmount: 0,
          recommendedPercent: 0,
          eligibleFaces: 0,
          cheapestFaceCost: null,
          availableCapacity: 0,
          locked: false,
          status: cap.totalPartnerFaces === 0 ? 'no_listed_inventory' : 'no_available_inventory',
          reason:
            cap.totalPartnerFaces === 0
              ? 'No listed partner inventory in this location yet.'
              : 'No available priced partner faces for these flight dates.',
        });
      }
    }

    const freeIndices = locations
      .map((_, i) => i)
      .filter((i) => !lockedMap.has(locations[i].id) && capacityByLoc[i].eligibleFaces > 0);
    let remaining = Math.max(0, totalBudget - lockedTotal);

    // Bounded water-filling: each free location receives proportional share of its available capacity,
    // capped at availableCapacity, with infeasible below-min-face shares redistributed.
    const alloc = new Map<string, number>();
    for (const [id, amt] of lockedBudgetUsed) alloc.set(id, amt);

    let active = [...freeIndices];
    while (active.length > 0 && remaining > 0.01) {
      const totalCap = active.reduce((s, i) => s + capacityByLoc[i].availableCapacity, 0);
      if (totalCap <= 0) break;
      let changed = false;
      const nextActive: number[] = [];
      for (const i of active) {
        const cap = capacityByLoc[i];
        const share = (remaining * cap.availableCapacity) / totalCap;
        if (share >= cap.availableCapacity - 0.01) {
          alloc.set(locations[i].id, cap.availableCapacity);
          remaining = Math.max(0, remaining - cap.availableCapacity);
          changed = true;
        } else {
          nextActive.push(i);
        }
      }
      if (!changed) {
        // Check if any remaining location falls below its cheapest face cost; if so, drop the most expensive unaffordable one.
        const unaffordable = nextActive
          .filter((i) => {
            const share = (remaining * capacityByLoc[i].availableCapacity) / totalCap;
            return capacityByLoc[i].cheapestFaceCost !== null && share < capacityByLoc[i].cheapestFaceCost!;
          })
          .sort((a, b) => (capacityByLoc[b].cheapestFaceCost ?? 0) - (capacityByLoc[a].cheapestFaceCost ?? 0));
        if (unaffordable.length > 0 && nextActive.length > 1) {
          const dropIdx = unaffordable[0];
          alloc.set(locations[dropIdx].id, 0);
          active = nextActive.filter((i) => i !== dropIdx);
          continue;
        }
        // Final proportional allocation across active locations
        const finalCap = nextActive.reduce((s, i) => s + capacityByLoc[i].availableCapacity, 0);
        for (const i of nextActive) {
          const share = Math.round(((remaining * capacityByLoc[i].availableCapacity) / finalCap) * 100) / 100;
          alloc.set(locations[i].id, share);
        }
        remaining = 0;
        break;
      }
      active = nextActive;
    }

    const finalLocations: BudgetSplitLocationRecommendation[] = locations.map((loc, i) => {
      const cap = capacityByLoc[i];
      const existingEmpty = recs.find((r) => r.locationId === loc.id);
      if (existingEmpty) return existingEmpty;
      const amount = Math.round(alloc.get(loc.id) ?? 0);
      const pct = totalBudget > 0 ? Math.round((amount / totalBudget) * 1000) / 10 : 0;
      const isLocked = lockedMap.has(loc.id);
      let status: BudgetSplitLocationRecommendation['status'] = 'allocated';
      let reason = `Proportional to ${cap.eligibleFaces} available partner face${cap.eligibleFaces === 1 ? '' : 's'} (capacity ${currency} ${Math.round(cap.availableCapacity).toLocaleString('en')}).`;
      if (isLocked) {
        reason =
          cap.eligibleFaces === 0
            ? 'Held at your locked allocation (no eligible inventory listed yet).'
            : `Held at your locked allocation (${cap.eligibleFaces} eligible faces available).`;
      } else if (amount === 0 && cap.cheapestFaceCost !== null) {
        status = 'below_min_cost';
        reason = `Share was below cheapest full-flight face (${currency} ${Math.round(cap.cheapestFaceCost).toLocaleString('en')}); budget shifted to higher-capacity locations.`;
      } else if (amount >= cap.availableCapacity - 1 && cap.availableCapacity > 0) {
        status = 'capped';
        reason = `Capped at full available partner capacity (${cap.eligibleFaces} faces).`;
      }
      return {
        locationId: loc.id,
        name: loc.name,
        countryCode: loc.countryCode,
        recommendedAmount: amount,
        recommendedPercent: pct,
        eligibleFaces: cap.eligibleFaces,
        cheapestFaceCost: cap.cheapestFaceCost,
        availableCapacity: Math.round(cap.availableCapacity),
        locked: isLocked,
        status,
        reason,
      };
    });

    const allocatedTotal = finalLocations.reduce((s, r) => s + r.recommendedAmount, 0);
    const unallocatedReserve = Math.max(0, Math.round(totalBudget - allocatedTotal));
    if (unallocatedReserve > 0) {
      notes.push(
        `${currency} ${unallocatedReserve.toLocaleString('en')} remains unallocated because available partner inventory capacity across selected locations is below total budget.`,
      );
    }
    notes.push(
      'Starting split based on available partner full-flight inventory capacity. Run Forecast to optimize across locations by modeled Reach & Frequency.',
    );

    return {
      stage: 'pre_study',
      currency,
      totalBudget,
      allocatedTotal,
      unallocatedReserve,
      ...(usesFx ? { fxSnapshot } : {}),
      locations: finalLocations,
      notes,
    };
  }

  private recommendPostStudy(
    locations: PlanningLocationRef[],
    capacityByLoc: Awaited<ReturnType<PlanningBudgetSplitService['measureLocationCapacity']>>[],
    clusters: NonNullable<BudgetSplitRecommendationRequest['clusterFrontiers']>,
    totalBudget: number,
    currency: string,
    objective: PlanningObjective,
    alpha: number,
    threshold: number,
    lockedMap: Map<string, { mode: 'percent' | 'amount'; value: number }>,
    fxSnapshot: (BudgetSplitRecommendationResult['fxSnapshot']) | undefined,
    notes: string[],
  ): BudgetSplitRecommendationResult {
    // Sparse multi-choice knapsack DP across disjoint study clusters maximizing global campaign objective.
    type DpState = {
      cost: number;
      r1: number;
      rN: number;
      choices: { clusterIdx: number; cost: number; faceIds: string[] }[];
    };
    let states: DpState[] = [{ cost: 0, r1: 0, rN: 0, choices: [] }];

    for (let cIdx = 0; cIdx < clusters.length; cIdx++) {
      const cluster = clusters[cIdx];
      // Enforce any locked cap for locations in this cluster
      let clusterCap = totalBudget;
      const lockedClusterCaps = cluster.locationIds
        .map((id) => lockedMap.get(id))
        .filter((l): l is { mode: 'percent' | 'amount'; value: number } => Boolean(l));
      if (lockedClusterCaps.length === cluster.locationIds.length && lockedClusterCaps.length > 0) {
        clusterCap = lockedClusterCaps.reduce(
          (sum, l) => sum + (l.mode === 'percent' ? (totalBudget * l.value) / 100 : l.value),
          0,
        );
      }
      const options = [
        { cost: 0, faceIds: [] as string[], reach1Plus: 0, reachNPlus: 0, objectiveScore: 0 },
        ...cluster.frontier.filter((opt) => opt.cost > 0 && opt.cost <= clusterCap + 0.01),
      ];
      const nextStates: DpState[] = [];
      for (const s of states) {
        for (const opt of options) {
          const newCost = s.cost + opt.cost;
          if (newCost > totalBudget + 0.01) continue;
          nextStates.push({
            cost: newCost,
            r1: s.r1 + opt.reach1Plus,
            rN: s.rN + opt.reachNPlus,
            choices: [...s.choices, { clusterIdx: cIdx, cost: opt.cost, faceIds: opt.faceIds }],
          });
        }
      }
      // Prune dominated DP states (keep Pareto frontier of cost vs (r1, rN, score), capped at 120 states).
      nextStates.sort((a, b) => a.cost - b.cost || globalScore(objective, alpha, b.r1, b.rN, threshold) - globalScore(objective, alpha, a.r1, a.rN, threshold));
      const pruned: DpState[] = [];
      let bestScore = -1;
      let bestR1 = -1;
      let bestRN = -1;
      for (const st of nextStates) {
        const sc = globalScore(objective, alpha, st.r1, st.rN, threshold);
        if (sc > bestScore + 1e-6 || st.r1 > bestR1 + 1e-6 || st.rN > bestRN + 1e-6 || st.cost === 0) {
          bestScore = Math.max(bestScore, sc);
          bestR1 = Math.max(bestR1, st.r1);
          bestRN = Math.max(bestRN, st.rN);
          pruned.push(st);
        }
      }
      states = pruned.slice(0, 120);
    }

    let winner = states[0];
    let winnerScore = -1;
    for (const st of states) {
      const sc = globalScore(objective, alpha, st.r1, st.rN, threshold);
      if (sc > winnerScore || (sc === winnerScore && st.cost < winner.cost)) {
        winner = st;
        winnerScore = sc;
      }
    }

    const spendByLoc = new Map<string, { amount: number; faceIds: string[] }>();
    for (const choice of winner.choices) {
      const cluster = clusters[choice.clusterIdx];
      const primaryLocId = cluster.locationIds[0];
      if (primaryLocId) {
        const cur = spendByLoc.get(primaryLocId) ?? { amount: 0, faceIds: [] };
        cur.amount += choice.cost;
        cur.faceIds.push(...choice.faceIds);
        spendByLoc.set(primaryLocId, cur);
      }
    }

    const finalLocations: BudgetSplitLocationRecommendation[] = locations.map((loc, i) => {
      const cap = capacityByLoc[i];
      const entry = spendByLoc.get(loc.id);
      const amount = Math.round(entry?.amount ?? 0);
      const pct = totalBudget > 0 ? Math.round((amount / totalBudget) * 1000) / 10 : 0;
      const isLocked = lockedMap.has(loc.id);
      return {
        locationId: loc.id,
        name: loc.name,
        countryCode: loc.countryCode,
        recommendedAmount: amount,
        recommendedPercent: pct,
        eligibleFaces: cap.eligibleFaces,
        cheapestFaceCost: cap.cheapestFaceCost,
        availableCapacity: Math.round(cap.availableCapacity),
        selectedFaceIds: entry?.faceIds ?? [],
        locked: isLocked,
        status:
          cap.eligibleFaces === 0
            ? cap.totalPartnerFaces === 0
              ? 'no_listed_inventory'
              : 'no_available_inventory'
            : amount > 0
              ? 'allocated'
              : 'below_min_cost',
        reason:
          amount > 0
            ? `ACS post-study allocation: ${entry?.faceIds.length ?? 0} face${(entry?.faceIds.length ?? 0) === 1 ? '' : 's'} maximizing campaign ${objective === 'reach_and_frequency' ? 'Reach & Frequency' : objective}.`
            : cap.eligibleFaces === 0
              ? 'No eligible partner inventory in this location.'
              : 'Higher marginal reach/frequency per currency unit achieved in other target locations.',
      };
    });

    const allocatedTotal = finalLocations.reduce((s, r) => s + r.recommendedAmount, 0);
    const unallocatedReserve = Math.max(0, Math.round(totalBudget - allocatedTotal));
    notes.push(
      'Optimized across completed location forecasts using exact face-backed ACS portfolios.',
    );

    return {
      stage: 'post_study',
      currency,
      totalBudget,
      allocatedTotal,
      unallocatedReserve,
      ...(fxSnapshot ? { fxSnapshot } : {}),
      locations: finalLocations,
      recommendedFaceIds: winner.choices.flatMap((c) => c.faceIds),
      notes,
    };
  }

  private async measureLocationCapacity(
    orgId: string,
    loc: PlanningLocationRef,
    flight: { startDate: string; endDate: string },
    targetCurrency: string,
    rates: Record<string, number>,
  ): Promise<{
    totalPartnerFaces: number;
    eligibleFaces: number;
    cheapestFaceCost: number | null;
    availableCapacity: number;
    usedFx: boolean;
  }> {
    const repo = await this.db.repo(BillboardSiteEntity);
    const parsed = parseLocationIds([loc.id]);
    const params: unknown[] = [orgId, flight.startDate, flight.endDate];
    const geoClauses: string[] = [];

    if (parsed.countries.length) {
      params.push(parsed.countries[0]);
      geoClauses.push(`s.country = $${params.length}`);
    } else if (parsed.marketIds.length) {
      params.push(parsed.marketIds[0]);
      geoClauses.push(`s.market_id = $${params.length}`);
    } else if (parsed.admin1ShapeIds.length) {
      const a = parsed.admin1ShapeIds[0];
      params.push(a.countryCode, a.shapeId);
      geoClauses.push(
        `EXISTS (SELECT 1 FROM enrichment_features ef JOIN enrichment_imports ei ON ei.id = ef.import_id
                 WHERE ei.active = true AND ei.data_class = 'production' AND ei.layer = 'admin1'
                   AND ei.country_code = $${params.length - 1} AND ef.external_id = $${params.length}
                   AND ST_DWithin(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002))`,
      );
    } else if (parsed.admin2ShapeIds.length) {
      const a = parsed.admin2ShapeIds[0];
      params.push(a.countryCode, a.shapeId);
      geoClauses.push(
        `EXISTS (SELECT 1 FROM enrichment_features ef JOIN enrichment_imports ei ON ei.id = ef.import_id
                 WHERE ei.active = true AND ei.data_class = 'production' AND ei.layer = 'admin2'
                   AND ei.country_code = $${params.length - 1} AND ef.external_id = $${params.length}
                   AND ST_DWithin(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002))`,
      );
    } else {
      const m = findMarket(loc.countryCode);
      if (m) {
        params.push(m.name);
        geoClauses.push(`s.country = $${params.length}`);
      }
    }

    if (!geoClauses.length) {
      return { totalPartnerFaces: 0, eligibleFaces: 0, cheapestFaceCost: null, availableCapacity: 0, usedFx: false };
    }

    const rows: {
      site_id: string;
      format: string;
      face_id: string;
      available: boolean;
      rate_cards: {
        id: string;
        siteId: string;
        faceId: string | null;
        currency: string;
        rates: { perDay?: number; perWeek?: number; perMonth?: number };
        effectiveFrom: string;
        effectiveTo: string | null;
        minBookingDays: number | null;
      }[];
    }[] = await repo.query(
      `SELECT s.id AS site_id, s.format, f.id AS face_id,
              (NOT EXISTS (SELECT 1 FROM bookings b WHERE b.face_id = f.id::text AND b.status IN ('held','confirmed','live') AND b.start_date < $3::date AND b.end_date > $2::date)
               AND NOT EXISTS (SELECT 1 FROM face_blackouts x WHERE x.face_id = f.id::text AND x.start_date < $3::date AND x.end_date > $2::date)) AS available,
              (SELECT COALESCE(json_agg(json_build_object(
                'id', r.id,
                'siteId', r.site_id,
                'faceId', r.face_id,
                'currency', r.currency,
                'rates', r.rates,
                'effectiveFrom', r.effective_from,
                'effectiveTo', r.effective_to,
                'minBookingDays', r.min_booking_days
              )), '[]'::json) FROM rate_cards r WHERE r.site_id = s.id::text) AS rate_cards
       FROM billboard_sites s
       JOIN site_faces f ON f.site_id = s.id::text
       WHERE s.status = 'listed'
         AND s.demo_agency_id IS NULL
         AND s.research_agency_id IS NULL
         AND ${demoVisibilitySql('s', '$1')}
         AND f.bookable = true
         AND (${geoClauses.join(' OR ')})`,
      params,
    );

    let eligibleFaces = 0;
    let cheapestFaceCost: number | null = null;
    let availableCapacity = 0;
    let usedFx = false;

    for (const row of rows) {
      if (!row.available) continue;
      const cards = row.rate_cards ?? [];
      // Prefer native targetCurrency rate card; otherwise price in first available currency and convert via FX.
      const candidateCurrencies = [
        targetCurrency,
        ...[...new Set(cards.map((c) => c.currency))].filter((c) => c !== targetCurrency),
      ];
      let resolvedCost: number | null = null;
      for (const cur of candidateCurrencies) {
        const est = estimateFaceCost(
          { id: row.site_id, format: row.format, rateCards: cards },
          { id: row.face_id, siteId: row.site_id, bookable: true },
          flight,
          cur,
          { status: 'available' },
        );
        if (est.status === 'ready') {
          if (cur === targetCurrency) {
            resolvedCost = est.amount;
          } else {
            const converted = this.fx.convert(est.amount, cur, targetCurrency, rates);
            if (converted !== null) {
              resolvedCost = converted;
              usedFx = true;
            }
          }
          break;
        }
      }
      if (resolvedCost !== null && resolvedCost > 0) {
        eligibleFaces += 1;
        availableCapacity += resolvedCost;
        cheapestFaceCost =
          cheapestFaceCost === null ? resolvedCost : Math.min(cheapestFaceCost, resolvedCost);
      }
    }

    return {
      totalPartnerFaces: rows.length,
      eligibleFaces,
      cheapestFaceCost,
      availableCapacity,
      usedFx,
    };
  }
}
