import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  forwardRef,
} from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import type {
  CampaignPlanLineHoldStatus,
  CampaignPlanStatusResponse,
  ClientApprovalRecord,
  OrgPlanSummaryItem,
  OrgPlanSummaryListResponse,
  PartnerHoldExtensionItem,
  PlanAbontenFaceScore,
  PlanAbontenModelsSnapshot,
  PlanVersionAudienceSnapshot,
  PlanVersionDraftContext,
  PlanVersionStatus,
  PlanVersionSummaryRecord,
} from '@abonten/contracts/plan-versions';
import type { PlanCommercialConfig } from '@abonten/contracts/planning-draft';
import type {
  PlanningStudyEvaluation,
  PlanningStudyJob,
  PlanningStudyResult,
} from '@abonten/contracts/planning-study';
import { DatabaseService } from '../common/database.service';
import {
  AuditLogEntity,
  BookingEntity,
  CampaignEntity,
  NotificationEntity,
  OrganizationEntity,
  PlanVersionEntity,
} from '../common/entities';
import { BookingService, type BookingActor } from '../booking/booking.service';
import { Capability } from '../capabilities/capability.enum';
import {
  computePlanCommercialSummary,
  DEFAULT_COMMERCIAL_CONFIG,
  formatCompassFacing,
  marketCommercialDefaults,
  normalizeCommercialConfig,
  projectClientCommercialSummary,
  resolveBillingDuration,
  resolveEffectiveHoldStatus,
  type PlanCommercialLineInput,
  type PlanCommercialSummary,
  type PlanHoldStatus,
} from './plan-commercial';
import { projectClientAudienceSnapshot } from './cost-reach-chart.builder';
import { PlanningStudyService } from './planning-study.service';

export interface PlanVersionActor {
  userId: string;
  organizationId: string;
  ip?: string;
}

export interface LockPlanVersionInput {
  sourceDraftId?: string | null;
  countryCode?: string | null;
  commercial: PlanCommercialConfig;
  audience?: PlanVersionAudienceSnapshot | null;
  draftContext?: PlanVersionDraftContext | null;
  fxRef?: string | null;
}

export interface WorkingDraftExportFaceInput {
  siteId: string;
  faceId: string;
  startDate?: string | null;
  endDate?: string | null;
}

export interface WorkingDraftExportInput {
  campaignName?: string | null;
  clientName?: string | null;
  clientOrgId?: string | null;
  strategySummary?: string | null;
  targetDescription?: string | null;
  /** Authoritative server-side study ID; audience metrics are loaded/evaluated strictly from this study (#1191). */
  studyId?: string | null;
  countryCode?: string | null;
  currency?: string | null;
  flightStart?: string | null;
  flightEnd?: string | null;
  budget?: number | null;
  commercial?: PlanCommercialConfig | null;
  faces: WorkingDraftExportFaceInput[];
}

interface StoredPlanSnapshot {
  agencyCommercial: PlanCommercialSummary;
  commercialConfig?: PlanCommercialConfig | null;
  audience: PlanVersionAudienceSnapshot | null;
  draftContext?: PlanVersionDraftContext | null;
  faceIds: string[];
  bookingIds: string[];
  flightStart: string | null;
  flightEnd: string | null;
  agencyName: string;
  clientName: string | null;
}

function reconstructCommercialConfigFromSnapshot(
  snap: StoredPlanSnapshot | undefined,
): PlanCommercialConfig | null {
  if (!snap) return null;
  if (snap.commercialConfig) return snap.commercialConfig;
  const ac = snap.agencyCommercial;
  if (!ac) return null;
  return {
    version: 1,
    budgetBasis: ac.budgetBasis,
    commercialModel: ac.commercialModel,
    agencyFeePct: ac.effectiveAgencyFeePct,
    vatPct: ac.vatPct,
    arconVettingFee: ac.arconVettingFee,
    permitDefaultMode: 'included',
    mustHaveSiteIds: [...new Set(ac.lines.filter((l) => l.isMustHave).map((l) => l.siteId))],
    lineOverrides: ac.lines.map((l) => ({
      faceId: l.faceId,
      ...(ac.commercialModel === 'principal_margin' ? { clientMediaTotal: l.clientMediaTotal } : {}),
      productionCost: l.productionCost,
      permitMode: l.permitMode,
      permitCost: l.permitCost,
      ...(l.internalNote ? { internalNote: l.internalNote } : {}),
      ...(l.clientNote ? { clientNote: l.clientNote } : {}),
    })),
  };
}

interface RawCampaignBookingRow {
  bookingId: string;
  campaignItemId: string | null;
  siteId: string;
  faceId: string;
  siteCode: string;
  siteName: string;
  faceLabel: string;
  vendorName: string;
  market: string;
  country: string;
  format: string;
  orientationDeg: number | null;
  illuminationType: string | null;
  width: number | null;
  height: number | null;
  units: string | null;
  latitude: number | null;
  longitude: number | null;
  startDate: string;
  endDate: string;
  status: string;
  holdExpiresAt: Date | string | null;
  pendingExtensionHours?: number | null;
  pendingExtensionRequestedAt?: Date | string | null;
  photoRef?: string | null;
  rate: number | null;
  rackRate: number | null;
  currency: string;
}

function mapBookingStatusToHoldStatus(status: string): PlanHoldStatus {
  switch (status) {
    case 'held':
      return 'held';
    case 'confirmed':
    case 'live':
    case 'completed':
      return 'confirmed';
    case 'requested':
      return 'requested';
    case 'cancelled':
      return 'lapsed';
    case 'declined':
      return 'declined';
    default:
      return 'not_held';
  }
}

export function buildAbontenModelsSnapshot(
  job: PlanningStudyJob,
  evaluated: PlanningStudyResult | PlanningStudyEvaluation | null,
  selectedFaceIds: readonly string[],
): PlanAbontenModelsSnapshot {
  const baseResult = evaluated ?? job.result;
  const studyFaces = baseResult?.faces ?? [];
  const faceById = new Map(studyFaces.map((f) => [f.faceId, f]));
  const acsPickSet = new Set([
    ...(baseResult?.composite?.selectedFaceIds ?? []),
    ...(baseResult?.composite?.frontierKnee?.faceIds ?? []),
  ]);

  const faceScores: Record<string, PlanAbontenFaceScore> = {};
  let primeCount = 0;
  let strongCount = 0;
  let selectiveCount = 0;
  let watchCount = 0;
  let unscoredCount = 0;
  let demandSum = 0;
  let demandCount = 0;
  let fitSum = 0;
  let fitCount = 0;

  for (const faceId of selectedFaceIds) {
    const sf = faceById.get(faceId);
    if (!sf) {
      unscoredCount += 1;
      continue;
    }

    const bestPeriod =
      (sf.peakTier
        ? sf.periods.find((p) => p.daypartId === sf.peakTier?.daypartId)
        : undefined) ??
      [...sf.periods]
        .filter((p) => p.directionalDemand != null || p.viewabilityFit != null)
        .sort((a, b) => (b.directionalDemand ?? -1) - (a.directionalDemand ?? -1))[0] ??
      sf.periods[0];

    const asTier = sf.peakTier?.tier ?? bestPeriod?.asTier ?? null;
    const directionalDemand = sf.peakTier?.directionalDemand ?? bestPeriod?.directionalDemand ?? null;
    const viewabilityFit = sf.peakTier?.viewabilityFit ?? bestPeriod?.viewabilityFit ?? null;
    const timeInViewSeconds = bestPeriod?.timeInViewSeconds ?? null;
    const isAcsPick = acsPickSet.has(faceId);

    faceScores[faceId] = {
      asTier,
      directionalDemand:
        typeof directionalDemand === 'number' && Number.isFinite(directionalDemand)
          ? Math.round(directionalDemand * 10) / 10
          : null,
      viewabilityFit:
        typeof viewabilityFit === 'number' && Number.isFinite(viewabilityFit)
          ? Math.round(viewabilityFit * 10) / 10
          : null,
      timeInViewSeconds:
        typeof timeInViewSeconds === 'number' && Number.isFinite(timeInViewSeconds)
          ? Math.round(timeInViewSeconds * 10) / 10
          : null,
      isAcsPick,
    };

    if (asTier === 'prime') primeCount += 1;
    else if (asTier === 'strong') strongCount += 1;
    else if (asTier === 'selective') selectiveCount += 1;
    else if (asTier === 'watch') watchCount += 1;
    else unscoredCount += 1;

    if (typeof directionalDemand === 'number' && Number.isFinite(directionalDemand)) {
      demandSum += directionalDemand;
      demandCount += 1;
    }
    if (typeof viewabilityFit === 'number' && Number.isFinite(viewabilityFit)) {
      fitSum += viewabilityFit;
      fitCount += 1;
    }
  }

  const evaluatedScenarios =
    evaluated && evaluated.audience.status !== 'unavailable' ? evaluated.audience.scenarios : [];
  const baseSc = evaluatedScenarios.find((sc) => sc.id === 'base');
  const lowerSc = evaluatedScenarios.find((sc) => sc.id === 'lower');
  const higherSc = evaluatedScenarios.find((sc) => sc.id === 'higher');

  const comp = evaluated?.composite ?? null;
  const fallbackComp = baseResult?.composite ?? null;
  const sampling = baseResult?.sampling;
  const targeting = baseResult?.targeting;
  const pop = baseResult?.population;

  const targetThreshold =
    evaluated?.minimumOpportunities ?? job.request.minimumOpportunities ?? 4;

  return {
    adtm: {
      corridorRadiusKm:
        typeof job.request.radiusKm === 'number' && Number.isFinite(job.request.radiusKm)
          ? job.request.radiusKm
          : null,
      localPopulation:
        comp?.localPopulation ??
        baseSc?.localPopulation ??
        fallbackComp?.localPopulation ??
        pop?.residents ??
        null,
      targetPopulation: targeting?.population ?? baseSc?.population ?? null,
      feederReach1Plus: comp?.feederReach1Plus ?? baseSc?.feederReach1Plus ?? null,
      feederReachNPlus: comp?.feederReachNPlus ?? baseSc?.feederReachNPlus ?? null,
      usedDirectedPairs: sampling?.usedDirectedPairs ?? null,
      stable: typeof sampling?.stable === 'boolean' ? sampling.stable : null,
    },
    as: {
      primeCount,
      strongCount,
      selectiveCount,
      watchCount,
      unscoredCount,
      avgDirectionalDemand:
        demandCount > 0 ? Math.round((demandSum / demandCount) * 10) / 10 : null,
      avgViewabilityFit: fitCount > 0 ? Math.round((fitSum / fitCount) * 10) / 10 : null,
    },
    ...(baseSc
      ? (() => {
          const r1Vals = [lowerSc?.reach1Plus, baseSc.reach1Plus, higherSc?.reach1Plus].filter(
            (v): v is number => typeof v === 'number' && Number.isFinite(v),
          );
          const rNVals = [lowerSc?.reachNPlus, baseSc.reachNPlus, higherSc?.reachNPlus].filter(
            (v): v is number => typeof v === 'number' && Number.isFinite(v),
          );
          return {
            aam: {
              reach1Plus: baseSc.reach1Plus,
              reachNPlus: baseSc.reachNPlus,
              targetThreshold,
              avgFrequency: baseSc.averageOtsFrequency,
              modeledOts: baseSc.modeledOtsImpressions,
              lowerReach1Plus: r1Vals.length > 1 ? Math.min(...r1Vals) : null,
              higherReach1Plus: r1Vals.length > 1 ? Math.max(...r1Vals) : null,
              lowerReachNPlus: rNVals.length > 1 ? Math.min(...rNVals) : null,
              higherReachNPlus: rNVals.length > 1 ? Math.max(...rNVals) : null,
            },
          };
        })()
      : {}),
    acs: {
      objective:
        comp?.objective ??
        fallbackComp?.objective ??
        evaluated?.objective ??
        job.request.objective ??
        null,
      localCoverage1PlusPct: comp?.localCoverage1PlusPct ?? null,
      localCoverageNPlusPct: comp?.localCoverageNPlusPct ?? null,
      corridorCeiling1PlusPct:
        comp?.corridorCeiling?.localReach1PlusPct ??
        fallbackComp?.corridorCeiling?.localReach1PlusPct ??
        null,
      acsPickCount: selectedFaceIds.filter((id) => acsPickSet.has(id)).length,
      costPerThousandTarget: comp?.costPerThousandTarget ?? null,
      frontierKnee: (comp?.frontierKnee ?? fallbackComp?.frontierKnee)
        ? {
            spendSavedPct: (comp?.frontierKnee ?? fallbackComp?.frontierKnee)!.spendSavedPct,
            objectiveCapturePct: (comp?.frontierKnee ?? fallbackComp?.frontierKnee)!
              .objectiveCapturePct,
            faceCount: (comp?.frontierKnee ?? fallbackComp?.frontierKnee)!.faceCount,
            cost: (comp?.frontierKnee ?? fallbackComp?.frontierKnee)!.cost,
          }
        : null,
    },
    faceScores,
  };
}

function normalizeAudienceStudyCostsToBuyBasis(
  audience: PlanVersionAudienceSnapshot | null,
  studySelectedCost: number | null,
  agencyBuySubtotal: number,
): PlanVersionAudienceSnapshot | null {
  if (!audience || !studySelectedCost || studySelectedCost <= 0 || agencyBuySubtotal <= 0) {
    return audience;
  }
  const ratio = agencyBuySubtotal / studySelectedCost;
  if (!Number.isFinite(ratio) || ratio <= 0 || Math.abs(ratio - 1) < 1e-4) {
    return audience;
  }
  const scaleCost = (v: number) => Math.round(Math.max(0, v * ratio));

  const mc = audience.mixComparison;
  const normalizedMix = mc
    ? {
        frontier: (mc.frontier ?? []).map((pt) => ({
          ...pt,
          cost: scaleCost(pt.cost),
        })),
        efficientMix: mc.efficientMix
          ? {
              ...mc.efficientMix,
              cost: scaleCost(mc.efficientMix.cost),
            }
          : null,
        maxReachMix: mc.maxReachMix
          ? {
              ...mc.maxReachMix,
              cost: scaleCost(mc.maxReachMix.cost),
            }
          : null,
      }
    : mc;

  const am = audience.abontenModels;
  const normalizedModels = am
    ? {
        ...am,
        ...(am.acs
          ? {
              acs: {
                ...am.acs,
                costPerThousandTarget:
                  am.acs.costPerThousandTarget != null
                    ? scaleCost(am.acs.costPerThousandTarget)
                    : null,
                frontierKnee: am.acs.frontierKnee
                  ? {
                      ...am.acs.frontierKnee,
                      cost: scaleCost(am.acs.frontierKnee.cost),
                    }
                  : am.acs.frontierKnee,
              },
            }
          : {}),
      }
    : am;

  return {
    ...audience,
    ...(mc !== undefined ? { mixComparison: normalizedMix } : {}),
    ...(am !== undefined ? { abontenModels: normalizedModels } : {}),
  };
}

@Injectable()
export class PlanVersionsService {
  constructor(
    private readonly db: DatabaseService,
    private readonly bookingService: BookingService,
    @Optional()
    @Inject(forwardRef(() => PlanningStudyService))
    private readonly studies?: PlanningStudyService,
  ) {}

  private async resolveStudyAudienceSnapshot(
    actor: PlanVersionActor,
    rawStudyId: string | null | undefined,
    faceIds: readonly string[],
    targetDescription?: string | null,
    existingAudience?: PlanVersionAudienceSnapshot | null,
  ): Promise<{ audience: PlanVersionAudienceSnapshot | null; studySelectedCost: number | null }> {
    const studyId = typeof rawStudyId === 'string' ? rawStudyId.trim() : '';
    if (!studyId || !this.studies) {
      return { audience: existingAudience ?? null, studySelectedCost: null };
    }

    try {
      const studyActor = { userId: actor.userId, organizationId: actor.organizationId };
      const job = await this.studies.get(studyActor, studyId);
      if (job?.status !== 'ready' || !job.result) {
        return { audience: existingAudience ?? null, studySelectedCost: null };
      }

      const prevSelected = [...(job.request.selectedFaceIds ?? [])].sort().join(',');
      const nextSelected = [...faceIds].sort().join(',');
      let evaluated: PlanningStudyResult | PlanningStudyEvaluation | null = null;
      if (prevSelected === nextSelected) {
        evaluated = job.result;
      } else {
        try {
          evaluated = await this.studies.compare(studyActor, studyId, {
            faceIds: [...faceIds],
            minimumOpportunities: Math.max(1, Math.round(job.request.minimumOpportunities ?? 4)),
          });
        } catch {
          // Do not attach a stale forecast computed for a different face selection;
          // still extract per-face Abonten Scores (AS) for matching corridor faces below.
          evaluated = null;
        }
      }

      const abontenModels = buildAbontenModelsSnapshot(job, evaluated, faceIds);
      const baseResult = evaluated ?? job.result;
      const studyFaceMap = new Map(baseResult.faces.map((f) => [f.faceId, f]));
      let summedStudyFaceCost = 0;
      let allFacesPricedInStudy = faceIds.length > 0;
      for (const fid of faceIds) {
        const fc = studyFaceMap.get(fid)?.flightCost;
        if (typeof fc === 'number' && Number.isFinite(fc) && fc > 0) {
          summedStudyFaceCost += fc;
        } else {
          allFacesPricedInStudy = false;
        }
      }
      let studySelectedCost: number | null =
        allFacesPricedInStudy && summedStudyFaceCost > 0 ? summedStudyFaceCost : null;
      if (studySelectedCost == null && evaluated) {
        const kneeIds = [...(evaluated.composite.frontierKnee?.faceIds ?? [])].sort().join(',');
        const recIds = [...(evaluated.composite.selectedFaceIds ?? [])].sort().join(',');
        if (kneeIds && kneeIds === nextSelected && (evaluated.composite.frontierKnee?.cost ?? 0) > 0) {
          studySelectedCost = evaluated.composite.frontierKnee!.cost;
        } else if (recIds && recIds === nextSelected && evaluated.composite.totalCost > 0) {
          studySelectedCost = evaluated.composite.totalCost;
        }
      }

      const baseScenario =
        evaluated && evaluated.audience.status !== 'unavailable'
          ? evaluated.audience.scenarios.find((sc) => sc.id === 'base')
          : undefined;

      const targetDesc =
        (typeof targetDescription === 'string' && targetDescription.trim()) ||
        existingAudience?.targetDescription ||
        job.request.planning?.targetGroup?.description ||
        'All Adults';

      if (evaluated && baseScenario) {
        return {
          studySelectedCost,
          audience: {
            ...(existingAudience ?? {}),
            targetDescription: targetDesc,
            modeledOts: baseScenario.modeledOtsImpressions,
            reach1Plus: baseScenario.reach1Plus,
            reachNPlus: baseScenario.reachNPlus,
            targetThreshold: evaluated.minimumOpportunities ?? job.request.minimumOpportunities ?? 4,
            avgFrequency: baseScenario.averageOtsFrequency,
            localCoverage1PlusPct: evaluated.composite.localCoverage1PlusPct ?? null,
            localCoverageNPlusPct: evaluated.composite.localCoverageNPlusPct ?? null,
            feederReach1Plus: evaluated.composite.feederReach1Plus ?? null,
            corridorCeiling1PlusPct:
              evaluated.composite.corridorCeiling?.localReach1PlusPct ?? null,
            distribution: baseScenario.distribution,
            mixComparison: {
              frontier: (evaluated.composite.frontier ?? []).map((pt) => ({
                cost: pt.cost,
                faceCount: pt.faceIds.length,
                reach1Plus: pt.reach1Plus,
                reachNPlus: pt.reachNPlus ?? null,
              })),
              efficientMix: evaluated.composite.frontierKnee
                ? {
                    cost: evaluated.composite.frontierKnee.cost,
                    faceCount: evaluated.composite.frontierKnee.faceCount,
                    reach1Plus: evaluated.composite.frontierKnee.reach1Plus,
                    reachNPlus: evaluated.composite.frontierKnee.reachNPlus ?? null,
                    spendSavedPct: evaluated.composite.frontierKnee.spendSavedPct,
                    reachCapturePct: evaluated.composite.frontierKnee.objectiveCapturePct,
                  }
                : null,
              maxReachMix:
                evaluated.composite.totalCost > 0 && (evaluated.composite.totalReach1Plus ?? 0) > 0
                  ? {
                      cost: evaluated.composite.totalCost,
                      faceCount: evaluated.composite.selectedFaceIds.length,
                      reach1Plus: evaluated.composite.totalReach1Plus ?? 0,
                      reachNPlus: evaluated.composite.totalReachNPlus ?? null,
                    }
                  : null,
            },
            abontenModels,
          },
        };
      }

      const hasAnyFaceScore = Object.keys(abontenModels.faceScores ?? {}).length > 0;
      if (existingAudience) {
        return {
          studySelectedCost,
          audience: {
            ...existingAudience,
            abontenModels,
          },
        };
      }
      if (hasAnyFaceScore) {
        return {
          studySelectedCost,
          audience: {
            targetDescription: targetDesc,
            modeledOts: null,
            reach1Plus: null,
            reachNPlus: null,
            targetThreshold: job.request.minimumOpportunities ?? 4,
            avgFrequency: null,
            localCoverage1PlusPct: null,
            localCoverageNPlusPct: null,
            feederReach1Plus: null,
            corridorCeiling1PlusPct: job.result.composite.corridorCeiling?.localReach1PlusPct ?? null,
            abontenModels,
          },
        };
      }
      return { audience: null, studySelectedCost: null };
    } catch {
      // Unowned or expired studyId is safely ignored rather than failing export or leaking another tenant's study
      return { audience: existingAudience ?? null, studySelectedCost: null };
    }
  }

  private async audit(
    manager: EntityManager,
    actor: PlanVersionActor,
    action: string,
    entityType: string,
    entityId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    await manager.getRepository(AuditLogEntity).save(
      manager.getRepository(AuditLogEntity).create({
        actorUserId: actor.userId,
        actorOrgId: actor.organizationId,
        action,
        entityType,
        entityId,
        before,
        after,
        ip: actor.ip,
      }),
    );
  }

  private async loadCampaignLines(
    manager: EntityManager,
    campaignId: string,
    nowMs = Date.now(),
  ): Promise<CampaignPlanLineHoldStatus[]> {
    const rows = await manager.query<RawCampaignBookingRow[]>(
      `SELECT
          b.id::text AS "bookingId",
          b.campaign_item_id::text AS "campaignItemId",
          s.id::text AS "siteId",
          f.id::text AS "faceId",
          s.code AS "siteCode",
          s.name AS "siteName",
          COALESCE(f.face_label, 'A') AS "faceLabel",
          COALESCE(partner.name, 'Media Partner') AS "vendorName",
          COALESCE(s.city, s.region, s.country, '') AS market,
          COALESCE(s.country, 'NG') AS country,
          COALESCE(s.format, 'static') AS format,
          s.orientation_deg AS "orientationDeg",
          s.illumination_type AS "illuminationType",
          COALESCE(f.width, s.width) AS width,
          COALESCE(f.height, s.height) AS height,
          COALESCE(f.units, s.units, 'm') AS units,
          s.latitude AS latitude,
          s.longitude AS longitude,
          b.start_date::text AS "startDate",
          b.end_date::text AS "endDate",
          b.status AS status,
          b.hold_expires_at AS "holdExpiresAt",
          b.pending_extension_hours AS "pendingExtensionHours",
          b.pending_extension_requested_at AS "pendingExtensionRequestedAt",
          front_asset.storage_ref AS "photoRef",
          b.rate AS rate,
          COALESCE(q.rack_subtotal, b.rate) AS "rackRate",
          COALESCE(b.currency, c.currency, 'NGN') AS currency
       FROM campaign_items ci
       JOIN campaigns c ON c.id::text = ci.campaign_id::text
       JOIN bookings b ON b.campaign_item_id::text = ci.id::text
       JOIN site_faces f ON f.id::text = b.face_id::text
       JOIN billboard_sites s ON s.id::text = f.site_id::text
       LEFT JOIN organizations partner ON partner.id::text = s.organization_id::text
       LEFT JOIN quotes q ON q.booking_id::text = b.id::text
       LEFT JOIN LATERAL (
         SELECT a.storage_ref
         FROM site_assets a
         WHERE a.site_id::text = s.id::text
           AND a.media_type = 'image'
           AND COALESCE(a.kind, '') <> 'diagram'
           AND (a.face_id::text = f.id::text OR a.face_id IS NULL)
         ORDER BY
           CASE WHEN a.face_id::text = f.id::text THEN 0 ELSE 1 END,
           CASE a.kind
             WHEN 'front' THEN 0
             WHEN 'context' THEN 1
             WHEN 'night' THEN 2
             ELSE 3 END,
           a.created_at DESC
         LIMIT 1
       ) front_asset ON true
       WHERE ci.campaign_id::text = $1::text
         AND b.status <> 'cancelled'
       ORDER BY b.created_at ASC`,
      [campaignId],
    );

    return rows.map((row) => {
      const expiresIso = row.holdExpiresAt ? new Date(row.holdExpiresAt).toISOString() : null;
      const baseHold = mapBookingStatusToHoldStatus(row.status);
      const effectiveHold = resolveEffectiveHoldStatus(baseHold, expiresIso, nowMs);
      const rate = typeof row.rate === 'number' && Number.isFinite(row.rate) ? row.rate : 0;
      const rackRate =
        typeof row.rackRate === 'number' && Number.isFinite(row.rackRate)
          ? Math.max(rate, row.rackRate)
          : rate;

      return {
        bookingId: row.bookingId,
        campaignItemId: row.campaignItemId,
        siteId: row.siteId,
        faceId: row.faceId,
        siteCode: row.siteCode,
        siteName: row.siteName,
        faceLabel: row.faceLabel,
        vendorName: row.vendorName,
        market: row.market,
        format: row.format,
        facing: formatCompassFacing(row.orientationDeg),
        illuminated:
          row.illuminationType != null
            ? row.illuminationType !== 'none' && row.illuminationType !== 'unlit'
            : null,
        dimensions:
          row.width != null && row.height != null
            ? `${row.width}×${row.height}${row.units ?? 'm'}`
            : null,
        startDate: row.startDate.slice(0, 10),
        endDate: row.endDate.slice(0, 10),
        status: row.status as CampaignPlanLineHoldStatus['status'],
        effectiveHoldStatus:
          effectiveHold === 'unavailable' ? 'declined' : effectiveHold,
        holdExpiresAt: expiresIso,
        pendingExtensionHours:
          typeof row.pendingExtensionHours === 'number' ? row.pendingExtensionHours : null,
        pendingExtensionRequestedAt: row.pendingExtensionRequestedAt
          ? new Date(row.pendingExtensionRequestedAt).toISOString()
          : null,
        gps:
          typeof row.latitude === 'number' &&
          typeof row.longitude === 'number' &&
          Number.isFinite(row.latitude) &&
          Number.isFinite(row.longitude)
            ? { latitude: row.latitude, longitude: row.longitude }
            : null,
        photoRef: row.photoRef ?? null,
        rate,
        rackRate,
        currency: row.currency,
      };
    });
  }

  private summarizeHolds(lines: readonly CampaignPlanLineHoldStatus[], nowMs = Date.now()) {
    let requestedCount = 0;
    let heldCount = 0;
    let confirmedCount = 0;
    let lapsedCount = 0;
    let earliestMs = Infinity;
    let earliestHoldExpiresAt: string | null = null;

    for (const line of lines) {
      if (line.effectiveHoldStatus === 'requested') requestedCount += 1;
      else if (line.effectiveHoldStatus === 'held') heldCount += 1;
      else if (line.effectiveHoldStatus === 'confirmed') confirmedCount += 1;
      else if (line.effectiveHoldStatus === 'lapsed') lapsedCount += 1;

      if (
        (line.effectiveHoldStatus === 'held' || line.effectiveHoldStatus === 'requested') &&
        line.holdExpiresAt
      ) {
        const ms = Date.parse(line.holdExpiresAt);
        if (Number.isFinite(ms) && ms > nowMs && ms < earliestMs) {
          earliestMs = ms;
          earliestHoldExpiresAt = new Date(ms).toISOString();
        }
      }
    }

    return {
      totalLines: lines.length,
      requestedCount,
      heldCount,
      confirmedCount,
      lapsedCount,
      allLinesHeld:
        lines.length > 0 &&
        lines.every(
          (l) => l.effectiveHoldStatus === 'held' || l.effectiveHoldStatus === 'confirmed',
        ),
      hasLapsedHold: lapsedCount > 0,
      earliestHoldExpiresAt,
    };
  }

  private toVersionSummary(
    entity: PlanVersionEntity,
    agencyName: string,
    clientName: string | null,
  ): PlanVersionSummaryRecord {
    const snap = entity.snapshotJson as unknown as StoredPlanSnapshot;
    const comm = snap?.agencyCommercial;
    return {
      id: entity.id,
      campaignId: entity.campaignId,
      agencyOrgId: entity.agencyOrgId,
      agencyName: snap?.agencyName || agencyName,
      clientOrgId: entity.clientOrgId ?? null,
      clientName: snap?.clientName ?? clientName,
      sourceDraftId: entity.sourceDraftId ?? null,
      versionNumber: entity.versionNumber,
      status: entity.status,
      campaignName: entity.campaignName,
      countryCode: entity.countryCode,
      currency: entity.currency,
      flightStart: snap?.flightStart ?? null,
      flightEnd: snap?.flightEnd ?? null,
      budgetAmount: comm?.budgetAmount ?? null,
      budgetBasis: (entity.budgetBasis as PlanVersionSummaryRecord['budgetBasis']) || 'media_and_production',
      commercialModel:
        (entity.commercialModel as PlanVersionSummaryRecord['commercialModel']) ||
        'transparent_fee',
      againstBudgetAmount: entity.againstBudgetAmount,
      againstBudgetPct: entity.againstBudgetPct ?? null,
      grandTotalPayable: entity.grandTotalPayable,
      earliestHoldExpiresAt: entity.earliestHoldExpiresAt
        ? new Date(entity.earliestHoldExpiresAt).toISOString()
        : null,
      lineCount: snap?.faceIds?.length ?? comm?.lines?.length ?? 0,
      faceIds: Array.isArray(snap?.faceIds) ? [...snap.faceIds] : [],
      bookingIds: Array.isArray(snap?.bookingIds) ? [...snap.bookingIds] : [],
      createdByUserId: entity.createdByUserId,
      sentAt: entity.sentAt ? new Date(entity.sentAt).toISOString() : null,
      approvedAt: entity.approvedAt ? new Date(entity.approvedAt).toISOString() : null,
      approvedByUserId: entity.approvedByUserId ?? null,
      approvalNote: entity.approvalNote ?? null,
      confirmedAt: entity.confirmedAt ? new Date(entity.confirmedAt).toISOString() : null,
      createdAt: new Date(entity.createdAt).toISOString(),
    };
  }

  /**
   * Agency-wide shared plans list (#1050, #1058) so every planner in the agency
   * (e.g. aisha, emeka, chidi) sees active client campaigns, live holds, expiry
   * deadlines, and latest version status on My Plans.
   */
  async listOrgPlansSummary(actor: PlanVersionActor): Promise<OrgPlanSummaryListResponse> {
    return this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const campaigns = await manager.getRepository(CampaignEntity).find({
        where: { organizationId: actor.organizationId },
        order: { updatedAt: 'DESC' },
        take: 100,
      });

      if (campaigns.length === 0) return { items: [] };

      const clientOrgIds = [
        ...new Set(campaigns.map((c) => c.clientOrgId).filter((id): id is string => Boolean(id))),
      ];
      const clientOrgs = clientOrgIds.length
        ? await manager
            .getRepository(OrganizationEntity)
            .createQueryBuilder('o')
            .where('o.id IN (:...ids)', { ids: clientOrgIds })
            .getMany()
        : [];
      const clientNameMap = new Map(clientOrgs.map((o) => [o.id, o.name]));

      const campaignIds = campaigns.map((c) => c.id);
      const versions = await manager
        .getRepository(PlanVersionEntity)
        .createQueryBuilder('v')
        .where('v.campaign_id IN (:...ids)', { ids: campaignIds })
        .orderBy('v.version_number', 'DESC')
        .getMany();
      const latestVersionByCampaign = new Map<string, PlanVersionEntity>();
      for (const v of versions) {
        if (!latestVersionByCampaign.has(v.campaignId)) {
          latestVersionByCampaign.set(v.campaignId, v);
        }
      }

      const nowMs = Date.now();
      const items: OrgPlanSummaryItem[] = [];

      for (const camp of campaigns) {
        const lines = await this.loadCampaignLines(manager, camp.id, nowMs);
        const holds = this.summarizeHolds(lines, nowMs);
        const latest = latestVersionByCampaign.get(camp.id);
        const snap = latest?.snapshotJson as unknown as StoredPlanSnapshot | undefined;
        const countryCode = latest?.countryCode ?? 'NG';
        const currency = latest?.currency ?? camp.currency ?? 'NGN';

        const againstBudgetAmount = latest
          ? latest.againstBudgetAmount
          : lines.reduce((sum, l) => sum + l.rate, 0);
        const againstBudgetPct =
          latest?.againstBudgetPct ??
          (camp.totalBudget && camp.totalBudget > 0
            ? Math.round((againstBudgetAmount / camp.totalBudget) * 1000) / 10
            : null);

        items.push({
          campaignId: camp.id,
          campaignName: camp.name,
          campaignStatus: camp.status,
          agencyOrgId: camp.organizationId,
          clientOrgId: camp.clientOrgId ?? null,
          clientName:
            (camp.clientOrgId ? clientNameMap.get(camp.clientOrgId) : null) ??
            snap?.clientName ??
            null,
          sourceDraftId: latest?.sourceDraftId ?? null,
          countryCode,
          currency,
          flightStart: camp.flightStart ? new Date(camp.flightStart).toISOString().slice(0, 10) : null,
          flightEnd: camp.flightEnd ? new Date(camp.flightEnd).toISOString().slice(0, 10) : null,
          totalBudget: camp.totalBudget ?? null,
          budgetBasis:
            (latest?.budgetBasis as OrgPlanSummaryItem['budgetBasis']) ?? 'media_and_production',
          againstBudgetAmount,
          againstBudgetPct,
          grandTotalPayable: latest?.grandTotalPayable ?? null,
          totalLines: holds.totalLines,
          requestedCount: holds.requestedCount,
          heldCount: holds.heldCount,
          confirmedCount: holds.confirmedCount,
          lapsedCount: holds.lapsedCount,
          earliestHoldExpiresAt:
            holds.earliestHoldExpiresAt ??
            (latest?.earliestHoldExpiresAt
              ? new Date(latest.earliestHoldExpiresAt).toISOString()
              : null),
          latestVersionId: latest?.id ?? null,
          latestVersionNumber: latest?.versionNumber ?? null,
          latestVersionStatus: latest?.status ?? null,
          updatedAt: new Date(latest?.updatedAt ?? camp.updatedAt).toISOString(),
        });
      }

      return { items };
    });
  }

  /**
   * Live campaign hold statuses + immutable versions for Stage 3 (Hold & Send).
   */
  async getCampaignPlanStatus(
    actor: PlanVersionActor,
    campaignId: string,
  ): Promise<CampaignPlanStatusResponse> {
    return this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const campaign = await manager.getRepository(CampaignEntity).findOne({
        where: { id: campaignId, organizationId: actor.organizationId },
      });
      if (!campaign) throw new NotFoundException('Campaign not found for this organization.');

      const [agencyOrg, clientOrg, lines, versions] = await Promise.all([
        manager.getRepository(OrganizationEntity).findOne({ where: { id: actor.organizationId } }),
        campaign.clientOrgId
          ? manager.getRepository(OrganizationEntity).findOne({ where: { id: campaign.clientOrgId } })
          : Promise.resolve(null),
        this.loadCampaignLines(manager, campaign.id),
        manager.getRepository(PlanVersionEntity).find({
          where: { campaignId: campaign.id, agencyOrgId: actor.organizationId },
          order: { versionNumber: 'DESC' },
        }),
      ]);

      const holds = this.summarizeHolds(lines);
      const agencyName = agencyOrg?.name ?? 'Agency';
      const clientName = clientOrg?.name ?? null;
      const latestVer = versions[0] ?? null;
      const latestSnap = latestVer?.snapshotJson as unknown as StoredPlanSnapshot | undefined;
      const countryCode =
        latestVer?.countryCode ??
        (campaign.currency === 'GHS'
          ? 'GH'
          : campaign.currency === 'XAF'
            ? 'CM'
            : campaign.currency === 'XOF'
              ? 'CI'
              : 'NG');

      return {
        campaignId: campaign.id,
        campaignName: campaign.name,
        campaignStatus: campaign.status,
        clientOrgId: campaign.clientOrgId ?? null,
        clientName,
        countryCode,
        currency: campaign.currency ?? 'NGN',
        totalBudget: campaign.totalBudget ?? null,
        flightStart: campaign.flightStart
          ? new Date(campaign.flightStart).toISOString().slice(0, 10)
          : null,
        flightEnd: campaign.flightEnd
          ? new Date(campaign.flightEnd).toISOString().slice(0, 10)
          : null,
        lines,
        holds,
        versions: versions.map((v) => this.toVersionSummary(v, agencyName, clientName)),
        latestCommercialConfig: reconstructCommercialConfigFromSnapshot(latestSnap),
        latestAudience: latestSnap?.audience ?? null,
        latestDraftContext: latestSnap?.draftContext ?? null,
      };
    });
  }

  /**
   * Request a hold extension from each media partner on a campaign's active holds (#1068).
   * Agencies NEVER mutate partner holdExpiresAt directly — the media partner must accept
   * or decline the extension request via respondToHoldExtension().
   */
  async extendCampaignHolds(
    actor: PlanVersionActor,
    campaignId: string,
    holdHours: 48 | 72 | 120 | 168,
  ): Promise<CampaignPlanStatusResponse> {
    if (![48, 72, 120, 168].includes(holdHours)) {
      throw new BadRequestException('Choose a hold window of 48, 72, 120 (5d), or 168 (7d) hours.');
    }

    await this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const campaign = await manager.getRepository(CampaignEntity).findOne({
        where: { id: campaignId, organizationId: actor.organizationId },
      });
      if (!campaign) throw new NotFoundException('Campaign not found for this organization.');

      const lines = await this.loadCampaignLines(manager, campaign.id);
      const extendable = lines.filter(
        (l) => l.status === 'requested' || l.status === 'held',
      );
      if (extendable.length === 0) {
        throw new BadRequestException('No active or requested holds available to extend.');
      }

      // Record pending extension request on each active booking (#1075) — never mutating holdExpiresAt!
      const requestedAt = new Date();
      const bookingRepo = manager.getRepository(BookingEntity);
      for (const line of extendable) {
        await bookingRepo.update(
          { id: line.bookingId },
          {
            pendingExtensionHours: holdHours,
            pendingExtensionRequestedAt: requestedAt,
            pendingExtensionRequestedBy: actor.userId,
          },
        );
      }

      // Resolve owning partner org per booking and notify their approvers (never self-mutating hold_expires_at!)
      const partnerOwners = await manager.query<
        { bookingId: string; partnerOrgId: string; siteName: string; userId: string }[]
      >(
        `SELECT DISTINCT b.id::text AS "bookingId",
                s.organization_id::text AS "partnerOrgId",
                s.name AS "siteName",
                m.user_id::text AS "userId"
         FROM bookings b
         JOIN site_faces f ON f.id::text = b.face_id::text
         JOIN billboard_sites s ON s.id::text = f.site_id::text
         JOIN memberships m ON m.organization_id::text = s.organization_id::text
         WHERE b.id = ANY($1::uuid[])
           AND m.status = 'active'
           AND m.role IN ('org_owner', 'org_admin', 'inventory_manager')`,
        [extendable.map((l) => l.bookingId)],
      );

      const notifRepo = manager.getRepository(NotificationEntity);
      const labelWindow = holdHours >= 120 ? `${holdHours / 24}d` : `${holdHours}h`;
      for (const row of partnerOwners) {
        await notifRepo.save(
          notifRepo.create({
            organizationId: row.partnerOrgId,
            userId: row.userId,
            category: 'booking',
            eventType: 'booking.hold_extension_requested',
            severity: 'info',
            title: `Hold extension requested (${labelWindow}): ${row.siteName}`,
            body: `Agency requested a ${labelWindow} hold extension for campaign "${campaign.name}". Accept or decline in your Bookings Inbox.`,
            deepLink: `/bookings`,
            entityType: 'booking',
            entityId: row.bookingId,
            metadata: {
              campaignId: campaign.id,
              bookingId: row.bookingId,
              requestedHoldHours: holdHours,
              status: 'pending',
            },
          }),
        );
      }

      await this.audit(
        manager,
        actor,
        'plan.hold_extension_requested',
        'campaign',
        campaign.id,
        null,
        {
          bookingIds: extendable.map((l) => l.bookingId),
          requestedHoldHours: holdHours,
          notifiedPartnerUsers: partnerOwners.length,
        },
      );
    });

    return this.getCampaignPlanStatus(actor, campaignId);
  }

  /**
   * List pending hold extension requests awaiting media partner Accept/Decline (#1075, #1076).
   */
  async listPartnerHoldExtensions(
    actor: PlanVersionActor,
  ): Promise<{ items: PartnerHoldExtensionItem[] }> {
    return this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const rows = await manager.query<
        {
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
          currentHoldExpiresAt: Date | string | null;
          requestedExtensionHours: number;
          requestedAt: Date | string;
        }[]
      >(
        `SELECT b.id::text AS "bookingId",
                c.id::text AS "campaignId",
                c.name AS "campaignName",
                c.organization_id::text AS "agencyOrgId",
                COALESCE(agency.name, 'Agency') AS "agencyName",
                s.id::text AS "siteId",
                s.name AS "siteName",
                COALESCE(f.face_label, 'A') AS "faceLabel",
                b.start_date::text AS "startDate",
                b.end_date::text AS "endDate",
                b.status AS status,
                b.hold_expires_at AS "currentHoldExpiresAt",
                b.pending_extension_hours AS "requestedExtensionHours",
                b.pending_extension_requested_at AS "requestedAt"
         FROM bookings b
         JOIN site_faces f ON f.id::text = b.face_id::text
         JOIN billboard_sites s ON s.id::text = f.site_id::text
         JOIN campaign_items ci ON ci.id::text = b.campaign_item_id::text
         JOIN campaigns c ON c.id::text = ci.campaign_id::text
         LEFT JOIN organizations agency ON agency.id::text = c.organization_id::text
         WHERE s.organization_id::text = $1::text
           AND b.status IN ('requested', 'held')
           AND b.pending_extension_hours IS NOT NULL
         ORDER BY b.pending_extension_requested_at DESC`,
        [actor.organizationId],
      );

      return {
        items: rows.map((r) => ({
          bookingId: r.bookingId,
          campaignId: r.campaignId,
          campaignName: r.campaignName,
          agencyOrgId: r.agencyOrgId,
          agencyName: r.agencyName,
          siteId: r.siteId,
          siteName: r.siteName,
          faceLabel: r.faceLabel,
          startDate: r.startDate.slice(0, 10),
          endDate: r.endDate.slice(0, 10),
          status: r.status,
          currentHoldExpiresAt: r.currentHoldExpiresAt
            ? new Date(r.currentHoldExpiresAt).toISOString()
            : null,
          requestedExtensionHours: Number(r.requestedExtensionHours),
          requestedAt: new Date(r.requestedAt).toISOString(),
        })),
      };
    });
  }

  /**
   * Media partner accepts or declines a pending agency hold extension request (#1068, #1075).
   * - Refuses lapsed/cancelled bookings (never revives dead bookings).
   * - Refuses bookings without an active pending extension request.
   * - On accept, locks face row and re-checks zero overlapping active holds/confirmed bookings!
   */
  async respondToHoldExtension(
    actor: PlanVersionActor,
    bookingId: string,
    decision: 'accept' | 'decline',
    holdHours?: 48 | 72 | 120 | 168,
    reason?: string,
  ): Promise<{ bookingId: string; decision: 'accept' | 'decline'; holdExpiresAt: string | null }> {
    return this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const bookingRepo = manager.getRepository(BookingEntity);
      const booking = await bookingRepo.findOne({ where: { id: bookingId } });
      if (!booking) throw new NotFoundException('Booking not found.');

      const [meta] = await manager.query<
        { partnerOrgId: string; agencyOrgId: string; campaignId: string; siteName: string }[]
      >(
        `SELECT s.organization_id::text AS "partnerOrgId",
                c.organization_id::text AS "agencyOrgId",
                c.id::text AS "campaignId",
                s.name AS "siteName"
         FROM site_faces f
         JOIN billboard_sites s ON s.id::text = f.site_id::text
         JOIN campaign_items ci ON ci.id::text = $2::text
         JOIN campaigns c ON c.id::text = ci.campaign_id::text
         WHERE f.id::text = $1::text`,
        [booking.faceId, booking.campaignItemId],
      );
      if (!meta) throw new NotFoundException('Booking context not found.');
      if (meta.partnerOrgId !== actor.organizationId) {
        throw new ForbiddenException('Only the owning media partner can approve or decline hold extensions.');
      }

      if (booking.status !== 'held' && booking.status !== 'requested') {
        throw new ConflictException(
          `Cannot respond to a hold extension on a booking with status '${booking.status}' (hold may have lapsed).`,
        );
      }
      if (!booking.pendingExtensionHours) {
        throw new BadRequestException('No pending hold extension request exists on this booking.');
      }
      if (
        booking.status === 'held' &&
        booking.holdExpiresAt &&
        new Date(booking.holdExpiresAt).getTime() <= Date.now()
      ) {
        throw new ConflictException('This hold has already lapsed and cannot be extended.');
      }

      const previousExpiry = booking.holdExpiresAt
        ? new Date(booking.holdExpiresAt).toISOString()
        : null;
      let updatedExpiry: string | null = previousExpiry;

      if (decision === 'accept') {
        // Lock the face and verify no other active held/confirmed/live booking overlaps (#1075)
        await manager.query(`SELECT id FROM site_faces WHERE id = $1::uuid FOR UPDATE`, [
          booking.faceId,
        ]);
        const conflicts = await manager.query<{ id: string }[]>(
          `SELECT id::text AS id
           FROM bookings
           WHERE face_id::text = $1::text
             AND id <> $2::uuid
             AND status IN ('held', 'confirmed', 'live')
             AND start_date < $4::date
             AND end_date > $3::date
             AND (status <> 'held' OR hold_expires_at IS NULL OR hold_expires_at > now())
           LIMIT 1`,
          [booking.faceId, booking.id, booking.startDate, booking.endDate],
        );
        if (conflicts.length > 0) {
          throw new ConflictException(
            'Another active hold or confirmed booking now overlaps this face and dates.',
          );
        }

        const effectiveHours = holdHours ?? (booking.pendingExtensionHours as 48 | 72 | 120 | 168);
        const nextExpiry = new Date(Date.now() + effectiveHours * 3_600_000);
        booking.status = 'held';
        booking.holdExpiresAt = nextExpiry;
        updatedExpiry = nextExpiry.toISOString();
      }

      // Clear pending extension fields in both accept & decline branches
      booking.pendingExtensionHours = null;
      booking.pendingExtensionRequestedAt = null;
      booking.pendingExtensionRequestedBy = null;
      await bookingRepo.save(booking);

      const agencyUsers = await manager.query<{ userId: string }[]>(
        `SELECT DISTINCT user_id::text AS "userId"
         FROM memberships
         WHERE organization_id::text = $1::text AND status = 'active'`,
        [meta.agencyOrgId],
      );
      const notifRepo = manager.getRepository(NotificationEntity);
      for (const u of agencyUsers) {
        await notifRepo.save(
          notifRepo.create({
            organizationId: meta.agencyOrgId,
            userId: u.userId,
            category: 'booking',
            eventType:
              decision === 'accept'
                ? 'booking.hold_extension_accepted'
                : 'booking.hold_extension_declined',
            severity: decision === 'accept' ? 'success' : 'warning',
            title:
              decision === 'accept'
                ? `Hold extension accepted: ${meta.siteName}`
                : `Hold extension declined: ${meta.siteName}`,
            body:
              decision === 'accept'
                ? `Media partner extended hold until ${updatedExpiry?.slice(0, 16).replace('T', ' ')} UTC.`
                : `Media partner declined the hold extension${reason ? `: ${reason}` : '.'}`,
            deepLink: `/campaigns?id=${meta.campaignId}`,
            entityType: 'booking',
            entityId: booking.id,
            metadata: { decision, holdExpiresAt: updatedExpiry, reason: reason ?? null },
          }),
        );
      }

      await this.audit(
        manager,
        actor,
        decision === 'accept' ? 'plan.hold_extension_accepted' : 'plan.hold_extension_declined',
        'booking',
        booking.id,
        { holdExpiresAt: previousExpiry },
        { decision, holdExpiresAt: updatedExpiry, reason: reason ?? null },
      );

      return { bookingId: booking.id, decision, holdExpiresAt: updatedExpiry };
    });
  }

  /**
   * Lock an immutable dated snapshot (v1, v2, …) from live campaign lines and
   * commercial build-up (#1029, #1050, #1059). Supersedes earlier unconfirmed versions.
   */
  async lockPlanVersion(
    actor: PlanVersionActor,
    campaignId: string,
    input: LockPlanVersionInput,
  ): Promise<PlanVersionSummaryRecord> {
    let commercial: PlanCommercialConfig;
    try {
      commercial = normalizeCommercialConfig(input.commercial ?? DEFAULT_COMMERCIAL_CONFIG);
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : 'Invalid commercial configuration.',
      );
    }

    return this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const campaign = await manager.getRepository(CampaignEntity).findOne({
        where: { id: campaignId, organizationId: actor.organizationId },
      });
      if (!campaign) throw new NotFoundException('Campaign not found for this organization.');

      const lines = await this.loadCampaignLines(manager, campaign.id);
      if (lines.length === 0) {
        throw new BadRequestException(
          'Cannot lock a plan version with zero active booking lines. Request partner holds first.',
        );
      }

      const [agencyOrg, clientOrg] = await Promise.all([
        manager.getRepository(OrganizationEntity).findOne({ where: { id: actor.organizationId } }),
        (commercial.clientOrgId ?? campaign.clientOrgId)
          ? manager.getRepository(OrganizationEntity).findOne({
              where: { id: (commercial.clientOrgId ?? campaign.clientOrgId)! },
            })
          : Promise.resolve(null),
      ]);

      const countryCode = (input.countryCode ?? 'NG').trim().toUpperCase();
      const mktDefaults = marketCommercialDefaults(countryCode);
      const mustHaveSet = new Set(commercial.mustHaveSiteIds ?? []);

      const lineInputs: PlanCommercialLineInput[] = lines.map((line) => {
        const ov = commercial.lineOverrides?.find((o) => o.faceId === line.faceId);
        const billing = resolveBillingDuration(line.startDate, line.endDate, line.format);
        return {
          siteId: line.siteId,
          faceId: line.faceId,
          siteName: line.siteName,
          faceName: `Face ${line.faceLabel}`,
          vendorName: line.vendorName,
          market: line.market,
          format: line.format,
          illuminated: line.illuminated,
          dimensions: line.dimensions,
          facing: line.facing,
          gps: line.gps ?? null,
          photoUrl: line.photoRef ?? null,
          flightDays: billing.flightDays,
          billingUnit: billing.billingUnit,
          billingQuantity: billing.billingQuantity,
          rateCardTotal: line.rackRate,
          agencyBuyTotal: line.rate,
          clientMediaTotal: ov?.clientMediaTotal,
          productionCost: ov?.productionCost ?? 0,
          permitMode: ov?.permitMode ?? commercial.permitDefaultMode,
          permitCost: ov?.permitCost ?? 0,
          startDate: line.startDate,
          endDate: line.endDate,
          holdStatus: line.effectiveHoldStatus,
          holdExpiresAt: line.holdExpiresAt,
          isMustHave: mustHaveSet.has(line.siteId),
          internalNote: ov?.internalNote ?? ov?.notes,
          clientNote: ov?.clientNote,
        };
      });

      const { audience: resolvedRawAudience, studySelectedCost } =
        await this.resolveStudyAudienceSnapshot(
          actor,
          input.draftContext?.modelControls?.studyId,
          lines.map((l) => l.faceId),
          input.audience?.targetDescription ?? input.draftContext?.audiencePlan?.targetAudience,
          input.audience ?? null,
        );

      const agencyCommercial = computePlanCommercialSummary({
        currency: campaign.currency ?? 'NGN',
        countryCode,
        budgetAmount: campaign.totalBudget ?? null,
        budgetBasis: commercial.budgetBasis,
        commercialModel: commercial.commercialModel,
        agencyFeePct: commercial.agencyFeePct,
        vatPct: commercial.vatCustomized ? commercial.vatPct : mktDefaults.vatPct,
        arconVettingFee: commercial.arconVettingFee,
        fxRef: input.fxRef ?? `${campaign.currency ?? 'NGN'} native`,
        lines: lineInputs,
        audience: resolvedRawAudience
          ? {
              modeledOts: resolvedRawAudience.modeledOts,
              reach1Plus: resolvedRawAudience.reach1Plus,
              reachNPlus: resolvedRawAudience.reachNPlus,
              targetThreshold: resolvedRawAudience.targetThreshold,
              avgFrequency: resolvedRawAudience.avgFrequency,
            }
          : null,
      });

      const resolvedAudience = normalizeAudienceStudyCostsToBuyBasis(
        resolvedRawAudience,
        studySelectedCost,
        agencyCommercial.agencyBuySubtotal,
      );

      const repo = manager.getRepository(PlanVersionEntity);
      const existing = await repo.find({
        where: { campaignId: campaign.id, agencyOrgId: actor.organizationId },
        order: { versionNumber: 'DESC' },
      });
      const nextVersionNumber = (existing[0]?.versionNumber ?? 0) + 1;

      // Mark earlier unconfirmed versions superseded without mutating their snapshotJson
      for (const prev of existing) {
        if (prev.status === 'locked' || prev.status === 'sent' || prev.status === 'approved') {
          await repo.update({ id: prev.id }, { status: 'superseded' });
        }
      }

      const clientOrgId = commercial.clientOrgId ?? campaign.clientOrgId ?? null;
      if (clientOrgId && campaign.clientOrgId !== clientOrgId) {
        await manager.getRepository(CampaignEntity).update(
          { id: campaign.id },
          { clientOrgId },
        );
      }

      const agencyName = agencyOrg?.name ?? 'Agency';
      const clientName = clientOrg?.name ?? commercial.clientName ?? null;
      const snapshot: StoredPlanSnapshot = {
        agencyCommercial,
        commercialConfig: commercial,
        audience: resolvedAudience,
        draftContext: input.draftContext ?? null,
        faceIds: lines.map((l) => l.faceId),
        bookingIds: lines.map((l) => l.bookingId),
        flightStart: campaign.flightStart
          ? new Date(campaign.flightStart).toISOString().slice(0, 10)
          : lines[0]?.startDate ?? null,
        flightEnd: campaign.flightEnd
          ? new Date(campaign.flightEnd).toISOString().slice(0, 10)
          : lines[0]?.endDate ?? null,
        agencyName,
        clientName,
      };

      const saved = await repo.save(
        repo.create({
          campaignId: campaign.id,
          agencyOrgId: actor.organizationId,
          clientOrgId,
          sourceDraftId: input.sourceDraftId ?? null,
          versionNumber: nextVersionNumber,
          status: 'locked',
          campaignName: commercial.campaignName || campaign.name,
          countryCode,
          currency: agencyCommercial.currency,
          budgetBasis: agencyCommercial.budgetBasis,
          commercialModel: agencyCommercial.commercialModel,
          againstBudgetAmount: agencyCommercial.againstBudgetAmount,
          againstBudgetPct: agencyCommercial.againstBudgetPct,
          grandTotalPayable: agencyCommercial.grandTotalPayable,
          earliestHoldExpiresAt: agencyCommercial.holds.earliestHoldExpiresAt
            ? new Date(agencyCommercial.holds.earliestHoldExpiresAt)
            : null,
          snapshotJson: snapshot as unknown as Record<string, unknown>,
          createdByUserId: actor.userId,
        }),
      );

      await this.audit(
        manager,
        actor,
        'plan.version_locked',
        'plan_version',
        saved.id,
        null,
        {
          campaignId: campaign.id,
          versionNumber: nextVersionNumber,
          lineCount: lines.length,
          againstBudgetAmount: agencyCommercial.againstBudgetAmount,
          grandTotalPayable: agencyCommercial.grandTotalPayable,
          earliestHoldExpiresAt: agencyCommercial.holds.earliestHoldExpiresAt,
        },
      );

      return this.toVersionSummary(saved, agencyName, clientName);
    });
  }

  /**
   * Send an immutable locked version vN to the assigned brand client for in-app
   * approval (#1029). Notifies client_admin / org_owner with earliest hold expiry.
   */
  async sendVersionToClient(
    actor: PlanVersionActor,
    versionId: string,
  ): Promise<PlanVersionSummaryRecord> {
    return this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const repo = manager.getRepository(PlanVersionEntity);
      const version = await repo.findOne({
        where: { id: versionId, agencyOrgId: actor.organizationId },
      });
      if (!version) throw new NotFoundException('Plan version not found.');
      if (version.status === 'superseded') {
        throw new ConflictException('This version has been superseded by a newer snapshot.');
      }
      if (version.status === 'confirmed') {
        throw new ConflictException('This version is already confirmed.');
      }
      if (!version.clientOrgId) {
        throw new BadRequestException(
          'Assign a Brand Client organization before sending this plan for approval.',
        );
      }

      const lines = await this.loadCampaignLines(manager, version.campaignId);
      const holds = this.summarizeHolds(lines);
      if (holds.hasLapsedHold) {
        throw new ConflictException(
          'One or more partner holds have lapsed. Extend or refresh holds before sending to client.',
        );
      }

      const now = new Date();
      version.status = 'sent';
      version.sentAt = now;
      version.sentByUserId = actor.userId;
      if (holds.earliestHoldExpiresAt) {
        version.earliestHoldExpiresAt = new Date(holds.earliestHoldExpiresAt);
      }
      await repo.save(version);

      // Notify active client_admin / org_owner members in the brand org
      const clientRecipients = await manager.query<{ userId: string }[]>(
        `SELECT DISTINCT user_id::text AS "userId"
         FROM memberships
         WHERE organization_id::text = $1::text
           AND status = 'active'
           AND role IN ('org_owner', 'org_admin', 'client_admin')`,
        [version.clientOrgId],
      );

      const deadlineText = version.earliestHoldExpiresAt
        ? `Approve by ${new Date(version.earliestHoldExpiresAt).toISOString().slice(0, 16).replace('T', ' ')} UTC or partner holds lapse.`
        : 'Review and approve the media schedule to confirm inventory.';

      const notifRepo = manager.getRepository(NotificationEntity);
      for (const r of clientRecipients) {
        await notifRepo.save(
          notifRepo.create({
            organizationId: version.clientOrgId,
            userId: r.userId,
            category: 'booking',
            eventType: 'plan.version_sent',
            severity: 'info',
            title: `Media Plan v${version.versionNumber} ready for approval: ${version.campaignName}`,
            body: deadlineText,
            deepLink: `/campaigns?approval=${version.id}`,
            entityType: 'plan_version',
            entityId: version.id,
            metadata: {
              campaignId: version.campaignId,
              versionNumber: version.versionNumber,
              earliestHoldExpiresAt: version.earliestHoldExpiresAt
                ? new Date(version.earliestHoldExpiresAt).toISOString()
                : null,
            },
          }),
        );
      }

      await this.audit(
        manager,
        actor,
        'plan.version_sent',
        'plan_version',
        version.id,
        null,
        {
          clientOrgId: version.clientOrgId,
          versionNumber: version.versionNumber,
          notifiedUsers: clientRecipients.length,
          earliestHoldExpiresAt: version.earliestHoldExpiresAt?.toISOString() ?? null,
        },
      );

      const snap = version.snapshotJson as unknown as StoredPlanSnapshot;
      return this.toVersionSummary(version, snap?.agencyName ?? 'Agency', snap?.clientName ?? null);
    });
  }

  private buildClientApprovalRecord(
    entity: PlanVersionEntity,
    nowMs = Date.now(),
  ): ClientApprovalRecord {
    const snap = entity.snapshotJson as unknown as StoredPlanSnapshot;
    // STRICT #1037 + #1048 ISOLATION: project through projectClientCommercialSummary
    const clientCommercial = projectClientCommercialSummary(snap.agencyCommercial);
    const earliestIso = entity.earliestHoldExpiresAt
      ? new Date(entity.earliestHoldExpiresAt).toISOString()
      : clientCommercial.holds.earliestHoldExpiresAt;
    const hasLapsedHold =
      clientCommercial.holds.hasLapsedHold ||
      Boolean(earliestIso && Date.parse(earliestIso) <= nowMs && entity.status === 'sent');

    return {
      id: entity.id,
      campaignId: entity.campaignId,
      agencyOrgId: entity.agencyOrgId,
      agencyName: snap.agencyName || 'Media Agency',
      clientOrgId: entity.clientOrgId ?? '',
      clientName: snap.clientName || 'Client',
      versionNumber: entity.versionNumber,
      status: entity.status,
      campaignName: entity.campaignName,
      countryCode: entity.countryCode,
      currency: entity.currency,
      flightStart: snap.flightStart ?? null,
      flightEnd: snap.flightEnd ?? null,
      earliestHoldExpiresAt: earliestIso,
      hasLapsedHold,
      sentAt: entity.sentAt ? new Date(entity.sentAt).toISOString() : null,
      approvedAt: entity.approvedAt ? new Date(entity.approvedAt).toISOString() : null,
      approvalNote: entity.approvalNote ?? null,
      confirmedAt: entity.confirmedAt ? new Date(entity.confirmedAt).toISOString() : null,
      commercial: {
        currency: clientCommercial.currency,
        countryCode: clientCommercial.countryCode,
        taxLabel: clientCommercial.taxLabel,
        permitLabel: clientCommercial.permitLabel,
        vettingLabel: clientCommercial.vettingLabel,
        fxRef: clientCommercial.fxRef,
        budgetAmount: clientCommercial.budgetAmount,
        budgetBasis: clientCommercial.budgetBasis,
        commercialModel: clientCommercial.commercialModel,
        effectiveAgencyFeePct: clientCommercial.effectiveAgencyFeePct,
        vatPct: clientCommercial.vatPct,
        rateCardSubtotal: clientCommercial.rateCardSubtotal,
        mediaSubtotal: clientCommercial.mediaSubtotal,
        productionSubtotal: clientCommercial.productionSubtotal,
        arconVettingFee: clientCommercial.arconVettingFee,
        productionAndVettingSubtotal: clientCommercial.productionAndVettingSubtotal,
        permitPassThroughSubtotal: clientCommercial.permitPassThroughSubtotal,
        agencyFee: clientCommercial.agencyFee,
        taxableSubtotal: clientCommercial.taxableSubtotal,
        vatAmount: clientCommercial.vatAmount,
        grandTotalPayable: clientCommercial.grandTotalPayable,
        againstBudgetAmount: clientCommercial.againstBudgetAmount,
        againstBudgetPct: clientCommercial.againstBudgetPct,
        remainingBudget: clientCommercial.remainingBudget,
        overBudget: clientCommercial.overBudget,
        billedOnTopAmount: clientCommercial.billedOnTopAmount,
        billedOnTopLabels: clientCommercial.billedOnTopLabels,
        mediaCpm: clientCommercial.mediaCpm,
        costPerThousandTarget1Plus: clientCommercial.costPerThousandTarget1Plus,
        costPerThousandTargetNPlus: clientCommercial.costPerThousandTargetNPlus,
        lines: clientCommercial.lines.map((l) => ({
          siteId: l.siteId,
          faceId: l.faceId,
          siteName: l.siteName,
          faceName: l.faceName,
          vendorName: l.vendorName,
          market: l.market,
          format: l.format,
          illuminated: l.illuminated,
          dimensions: l.dimensions,
          facing: l.facing,
          flightDays: l.flightDays,
          billingUnit: l.billingUnit,
          billingQuantity: l.billingQuantity,
          rateCardTotal:
            clientCommercial.commercialModel === 'principal_margin' ? null : l.rateCardTotal,
          clientMediaTotal: l.clientMediaTotal,
          productionCost: l.productionCost,
          permitMode: l.permitMode,
          permitCost: l.permitCost,
          lineClientSubtotal: l.lineClientSubtotal,
          startDate: l.startDate,
          endDate: l.endDate,
          effectiveHoldStatus: l.effectiveHoldStatus,
          holdExpiresAt: l.holdExpiresAt,
          isMustHave: l.isMustHave,
          clientNote: l.clientNote,
        })),
      },
      audience: projectClientAudienceSnapshot(snap.agencyCommercial, snap.audience ?? null),
    };
  }

  /**
   * List plan versions sent to the signed-in brand client organization (#1029).
   * Strictly projected to omit all private agency buy rates, margins, and internalNotes.
   */
  async listClientApprovals(actor: PlanVersionActor): Promise<{ items: ClientApprovalRecord[] }> {
    return this.db.transaction(async (manager) => {
      const org = await manager.getRepository(OrganizationEntity).findOne({
        where: { id: actor.organizationId },
      });
      if (!org || org.type !== 'brand') {
        throw new ForbiddenException('Brand client organization access is required.');
      }

      const versions = await manager
        .getRepository(PlanVersionEntity)
        .createQueryBuilder('v')
        .where('v.client_org_id = :orgId', { orgId: actor.organizationId })
        .andWhere("v.status IN ('sent', 'approved', 'confirmed', 'superseded')")
        .andWhere('v.sent_at IS NOT NULL')
        .orderBy('v.sent_at', 'DESC')
        .take(50)
        .getMany();

      return { items: versions.map((v) => this.buildClientApprovalRecord(v)) };
    });
  }

  async getClientApproval(
    actor: PlanVersionActor,
    versionId: string,
  ): Promise<ClientApprovalRecord> {
    return this.db.transaction(async (manager) => {
      const version = await manager.getRepository(PlanVersionEntity).findOne({
        where: { id: versionId, clientOrgId: actor.organizationId },
      });
      if (!version || version.status === 'locked' || !version.sentAt) {
        throw new NotFoundException('Client approval record not found.');
      }
      return this.buildClientApprovalRecord(version);
    });
  }

  /**
   * Brand client_admin / org_owner approves an exact sent version vN (#1029).
   */
  async approveClientVersion(
    actor: PlanVersionActor,
    versionId: string,
    note?: string,
  ): Promise<ClientApprovalRecord> {
    return this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const repo = manager.getRepository(PlanVersionEntity);
      const version = await repo.findOne({
        where: { id: versionId, clientOrgId: actor.organizationId },
      });
      if (!version) throw new NotFoundException('Plan version not found for your organization.');
      if (version.status === 'superseded') {
        throw new ConflictException(
          'This plan version was superseded by a newer revision. Please approve the latest version.',
        );
      }
      if (version.status !== 'sent') {
        throw new ConflictException(`Plan version cannot be approved from status '${version.status}'.`);
      }

      // Check that the user holds org_owner, org_admin, or client_admin in this brand org
      const [membership] = await manager.query<{ role: string }[]>(
        `SELECT role FROM memberships
         WHERE organization_id::text = $1::text AND user_id::text = $2::text AND status = 'active'
         LIMIT 1`,
        [actor.organizationId, actor.userId],
      );
      if (!membership || !['org_owner', 'org_admin', 'client_admin'].includes(membership.role)) {
        throw new ForbiddenException('Client admin approval permission is required to sign off.');
      }

      const lines = await this.loadCampaignLines(manager, version.campaignId);
      const holds = this.summarizeHolds(lines);
      if (holds.hasLapsedHold) {
        throw new ConflictException(
          'Partner holds on this plan have lapsed. Ask your agency to extend holds and re-send.',
        );
      }

      version.status = 'approved';
      version.approvedAt = new Date();
      version.approvedByUserId = actor.userId;
      version.approvalNote = note?.trim() ? note.trim().slice(0, 500) : null;
      await repo.save(version);

      // Notify agency team that vN is approved and ready to confirm
      const agencyRecipients = await manager.query<{ userId: string }[]>(
        `SELECT DISTINCT user_id::text AS "userId"
         FROM memberships
         WHERE organization_id::text = $1::text
           AND status = 'active'`,
        [version.agencyOrgId],
      );
      const notifRepo = manager.getRepository(NotificationEntity);
      for (const r of agencyRecipients) {
        await notifRepo.save(
          notifRepo.create({
            organizationId: version.agencyOrgId,
            userId: r.userId,
            category: 'booking',
            eventType: 'plan.version_approved',
            severity: 'success',
            title: `Client approved v${version.versionNumber}: ${version.campaignName}`,
            body: `Ready to confirm the exact v${version.versionNumber} booking lines before holds expire.`,
            deepLink: version.sourceDraftId
              ? `/planner?draft=${version.sourceDraftId}&view=review`
              : `/campaigns`,
            entityType: 'plan_version',
            entityId: version.id,
            metadata: { campaignId: version.campaignId, versionNumber: version.versionNumber },
          }),
        );
      }

      await this.audit(
        manager,
        actor,
        'plan.version_approved',
        'plan_version',
        version.id,
        { status: 'sent' },
        { status: 'approved', versionNumber: version.versionNumber, approvalNote: version.approvalNote },
      );

      return this.buildClientApprovalRecord(version);
    });
  }

  /**
   * Confirm bookings for the EXACT approved vN lines only (#1029).
   * Rejects if version is not 'approved', if any hold has lapsed, or if live
   * campaign lines diverged from the approved vN snapshot.
   */
  async confirmApprovedVersion(
    actor: PlanVersionActor,
    versionId: string,
  ): Promise<PlanVersionSummaryRecord> {
    const { bookingIdsToConfirm, versionRecord } = await this.db.transaction(async (manager) => {
      await this.bookingService.expireStaleHolds(manager);
      const repo = manager.getRepository(PlanVersionEntity);
      const version = await repo.findOne({
        where: { id: versionId, agencyOrgId: actor.organizationId },
      });
      if (!version) throw new NotFoundException('Plan version not found.');
      if (version.status !== 'approved') {
        throw new ConflictException(
          `Only a client-approved plan version can be confirmed (current status: '${version.status}').`,
        );
      }

      const snap = version.snapshotJson as unknown as StoredPlanSnapshot;
      const expectedLines = (snap.agencyCommercial?.lines ?? []).map((l) => ({
        faceId: l.faceId,
        startDate: l.startDate ?? '',
        endDate: l.endDate ?? '',
        rate: Math.round((l.agencyBuyTotal ?? 0) * 100) / 100,
      }));
      const liveLines = await this.loadCampaignLines(manager, version.campaignId);
      const liveComparable = liveLines.map((l) => ({
        faceId: l.faceId,
        startDate: l.startDate,
        endDate: l.endDate,
        rate: Math.round((l.rate ?? 0) * 100) / 100,
      }));

      const sortByFace = <T extends { faceId: string }>(arr: T[]) =>
        [...arr].sort((a, b) => a.faceId.localeCompare(b.faceId));
      const expSorted = sortByFace(expectedLines);
      const liveSorted = sortByFace(liveComparable);

      const exactMatch =
        expSorted.length > 0 &&
        expSorted.length === liveSorted.length &&
        expSorted.every(
          (exp, idx) =>
            exp.faceId === liveSorted[idx].faceId &&
            exp.startDate === liveSorted[idx].startDate &&
            exp.endDate === liveSorted[idx].endDate &&
            Math.abs(exp.rate - liveSorted[idx].rate) < 0.01,
        );

      if (!exactMatch) {
        throw new ConflictException(
          'Campaign lines (faces, dates, or rates) no longer match the exact approved version. Lock and re-send a new version.',
        );
      }

      const notReady = liveLines.filter(
        (l) => l.effectiveHoldStatus !== 'held' && l.effectiveHoldStatus !== 'confirmed',
      );
      if (notReady.length > 0) {
        const hasLapsed = notReady.some((l) => l.effectiveHoldStatus === 'lapsed');
        throw new ConflictException(
          hasLapsed
            ? 'One or more holds have lapsed and cannot be confirmed. Extend holds and lock a fresh version.'
            : 'All lines must have active partner holds before confirming the approved version.',
        );
      }

      return {
        bookingIdsToConfirm: liveLines
          .filter((l) => l.effectiveHoldStatus === 'held')
          .map((l) => l.bookingId),
        versionRecord: version,
      };
    });

    const bookingActor: BookingActor = {
      userId: actor.userId,
      organizationId: actor.organizationId,
      ip: actor.ip,
    };

    for (const bookingId of bookingIdsToConfirm) {
      await this.bookingService.confirmBooking(bookingActor, bookingId, {
        notes: `Confirmed exact client-approved Plan v${versionRecord.versionNumber}`,
      });
    }

    return this.db.transaction(async (manager) => {
      const repo = manager.getRepository(PlanVersionEntity);
      const updated = await repo.findOne({ where: { id: versionId } });
      if (!updated) throw new NotFoundException('Plan version not found.');
      updated.status = 'confirmed';
      updated.confirmedAt = new Date();
      updated.confirmedByUserId = actor.userId;
      await repo.save(updated);

      await manager.getRepository(CampaignEntity).update(
        { id: updated.campaignId },
        { status: 'booked' },
      );

      await this.audit(
        manager,
        actor,
        'plan.version_confirmed',
        'plan_version',
        updated.id,
        { status: 'approved' },
        {
          status: 'confirmed',
          versionNumber: updated.versionNumber,
          confirmedBookings: bookingIdsToConfirm.length,
        },
      );

      const snap = updated.snapshotJson as unknown as StoredPlanSnapshot;
      return this.toVersionSummary(updated, snap?.agencyName ?? 'Agency', snap?.clientName ?? null);
    });
  }

  /**
   * Internal helper used by Step 4/5 (.xlsx & .pptx builders) to load a version
   * snapshot with strict tenant + role enforcement.
   */
  async loadAuthorizedVersionSnapshot(
    actor: PlanVersionActor,
    versionId: string,
    view: 'client' | 'agency',
  ): Promise<{
    entity: PlanVersionEntity;
    snapshot: StoredPlanSnapshot;
  }> {
    return this.db.transaction(async (manager) => {
      const version = await manager.getRepository(PlanVersionEntity).findOne({
        where: { id: versionId },
      });
      if (!version) throw new NotFoundException('Plan version not found.');

      const isAgencyOwner = version.agencyOrgId === actor.organizationId;
      const isClientViewer =
        version.clientOrgId != null && version.clientOrgId === actor.organizationId;

      if (view === 'agency') {
        if (!isAgencyOwner) {
          throw new ForbiddenException('Agency internal view is restricted to the owning agency.');
        }
      } else {
        if (!isAgencyOwner && !isClientViewer) {
          throw new ForbiddenException('You do not have access to this plan version.');
        }
        if (isClientViewer && (version.status === 'locked' || !version.sentAt)) {
          throw new NotFoundException('Plan version has not been sent to the client.');
        }
      }

      return {
        entity: version,
        snapshot: version.snapshotJson as unknown as StoredPlanSnapshot,
      };
    });
  }

  /**
   * Build a server-verified Buying Intention & Strategy snapshot directly from an agency's
   * working planning draft — BEFORE partner holds or formal campaign booking exist.
   *
   * - Reads authoritative billboard specs, partner names, GPS coordinates, per-face reference
   *   photos, and active partner/negotiated rate cards from Postgres.
   * - Explicitly marks every line `holdStatus: 'not_requested'` and status `indicative_draft`
   *   so indicative strategy packs are never mistaken for reserved inventory.
   * - Writes an append-only audit log entry (`planning.draft_export.downloaded`).
   */
  async buildWorkingDraftExportSnapshot(
    actor: PlanVersionActor,
    input: WorkingDraftExportInput,
    format: 'xlsx_client' | 'xlsx_agency' | 'pptx_client' | 'pdf_client' | 'svg_chart',
  ): Promise<{
    campaignName: string;
    agencyName: string;
    clientName: string;
    strategySummary: string | null;
    flightStart: string | null;
    flightEnd: string | null;
    generatedAtIso: string;
    agencyCommercial: PlanCommercialSummary;
    audience: PlanVersionAudienceSnapshot | null;
  }> {
    const rawFaces = Array.isArray(input?.faces) ? input.faces : [];
    const dedupedFaces: WorkingDraftExportFaceInput[] = [];
    const seenFaceIds = new Set<string>();
    for (const f of rawFaces) {
      const faceId = typeof f?.faceId === 'string' ? f.faceId.trim() : '';
      const siteId = typeof f?.siteId === 'string' ? f.siteId.trim() : '';
      if (!faceId || !siteId || seenFaceIds.has(faceId)) continue;
      seenFaceIds.add(faceId);
      dedupedFaces.push({
        siteId,
        faceId,
        startDate: typeof f.startDate === 'string' ? f.startDate : null,
        endDate: typeof f.endDate === 'string' ? f.endDate : null,
      });
      if (dedupedFaces.length >= 60) break;
    }

    if (dedupedFaces.length === 0) {
      throw new BadRequestException(
        'Select at least one billboard face before exporting a Buying Intention & Strategy Pack.',
      );
    }

    const countryCode = (input.countryCode ?? 'NG').trim().toUpperCase().slice(0, 4) || 'NG';
    const defaults = marketCommercialDefaults(countryCode);
    const currency =
      (input.currency ?? '').trim().toUpperCase().slice(0, 3) ||
      (countryCode === 'GH'
        ? 'GHS'
        : countryCode === 'CM'
          ? 'XAF'
          : countryCode === 'BJ' || countryCode === 'CI'
            ? 'XOF'
            : 'NGN');

    const isoDateRe = /^\d{4}-\d{2}-\d{2}$/;
    const flightStart =
      input.flightStart && isoDateRe.test(input.flightStart) ? input.flightStart : null;
    const flightEnd = input.flightEnd && isoDateRe.test(input.flightEnd) ? input.flightEnd : null;
    const flightDays = (() => {
      if (!flightStart || !flightEnd) return 28;
      const ms = Date.parse(`${flightEnd}T00:00:00Z`) - Date.parse(`${flightStart}T00:00:00Z`);
      return Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 86_400_000)) : 28;
    })();

    const commercialConfig = normalizeCommercialConfig(input.commercial ?? DEFAULT_COMMERCIAL_CONFIG);
    const mustHaveSet = new Set(commercialConfig.mustHaveSiteIds ?? []);

    const faceIds = dedupedFaces.map((f) => f.faceId);

    // Server-verified audience & Abonten Models forecast from saved studyId (#1191): never trust client-posted reach/OTS.
    const rawStudyId = typeof input.studyId === 'string' ? input.studyId.trim() : '';
    const { audience: verifiedAudience, studySelectedCost } =
      await this.resolveStudyAudienceSnapshot(
        actor,
        rawStudyId,
        faceIds,
        input.targetDescription,
        null,
      );

    const result = await this.db.transaction(async (manager) => {
      const agencyOrg = await manager.getRepository(OrganizationEntity).findOne({
        where: { id: actor.organizationId },
      });
      if (!agencyOrg || agencyOrg.type !== 'agency') {
        throw new ForbiddenException('Active agency organization is required.');
      }

      // Tenant-safe client lookup (#1191): only allow active brand orgs (matching listBrandClients scope)
      let resolvedClientName = (input.clientName ?? '').trim();
      if (!resolvedClientName && input.clientOrgId) {
        const clientOrg = await manager.getRepository(OrganizationEntity).findOne({
          where: { id: input.clientOrgId, type: 'brand', status: 'active' },
        });
        if (clientOrg?.name) resolvedClientName = clientOrg.name;
      }
      if (!resolvedClientName) resolvedClientName = 'Prospective Client';

      const faceRows = await manager.query<
        Array<{
          siteId: string;
          faceId: string;
          siteCode: string | null;
          siteName: string;
          faceLabel: string;
          vendorName: string;
          market: string;
          country: string;
          format: string;
          orientationDeg: number | null;
          illuminationType: string | null;
          width: number | null;
          height: number | null;
          units: string | null;
          latitude: number | null;
          longitude: number | null;
          photoRef: string | null;
        }>
      >(
        `SELECT
            s.id::text AS "siteId",
            f.id::text AS "faceId",
            s.code AS "siteCode",
            s.name AS "siteName",
            COALESCE(f.face_label, 'A') AS "faceLabel",
            COALESCE(partner.name, 'Media Partner') AS "vendorName",
            COALESCE(s.city, s.region, s.country, '') AS market,
            COALESCE(s.country, 'NG') AS country,
            COALESCE(s.format, 'static') AS format,
            s.orientation_deg AS "orientationDeg",
            s.illumination_type AS "illuminationType",
            COALESCE(f.width, s.width) AS width,
            COALESCE(f.height, s.height) AS height,
            COALESCE(f.units, s.units, 'm') AS units,
            s.latitude AS latitude,
            s.longitude AS longitude,
            front_asset.storage_ref AS "photoRef"
         FROM site_faces f
         JOIN billboard_sites s ON s.id::text = f.site_id::text
         LEFT JOIN organizations partner ON partner.id::text = s.organization_id::text
         LEFT JOIN LATERAL (
           SELECT a.storage_ref
           FROM site_assets a
           WHERE a.site_id::text = s.id::text
             AND a.media_type = 'image'
             AND COALESCE(a.kind, '') <> 'diagram'
             AND (a.face_id::text = f.id::text OR a.face_id IS NULL)
           ORDER BY
             CASE WHEN a.face_id::text = f.id::text THEN 0 ELSE 1 END,
             CASE a.kind
               WHEN 'front' THEN 0
               WHEN 'context' THEN 1
               WHEN 'night' THEN 2
               ELSE 3 END,
             a.created_at DESC
           LIMIT 1
         ) front_asset ON true
         WHERE f.id::text = ANY($1::text[])
           AND (
             s.status = 'listed'
             OR s.demo_agency_id::text = $2::text
             OR s.research_agency_id::text = $2::text
           )`,
        [faceIds, actor.organizationId],
      );

      if (faceRows.length === 0) {
        throw new BadRequestException(
          'None of the selected billboard faces could be verified for export.',
        );
      }

      const siteIds = Array.from(new Set(faceRows.map((r) => r.siteId)));

      // Compute outer date envelope across campaign + any per-face custom flight dates (#1191)
      const allStarts = [
        flightStart,
        ...dedupedFaces.map((f) =>
          f.startDate && isoDateRe.test(f.startDate) ? f.startDate : null,
        ),
      ].filter((d): d is string => Boolean(d));
      const allEnds = [
        flightEnd,
        ...dedupedFaces.map((f) => (f.endDate && isoDateRe.test(f.endDate) ? f.endDate : null)),
      ].filter((d): d is string => Boolean(d));
      const windowStart = allStarts.length > 0 ? [...allStarts].sort()[0] : null;
      const windowEnd = allEnds.length > 0 ? [...allEnds].sort()[allEnds.length - 1] : null;

      // Live date-overlap check against bookings & face_blackouts (#1191) so planners never pitch already-booked boards
      const overlappingBookings =
        windowStart && windowEnd
          ? await manager.query<
              Array<{
                faceId: string;
                status: string;
                agencyOrgId: string | null;
                holdExpiresAt: Date | string | null;
                startDate: string;
                endDate: string;
              }>
            >(
              `SELECT
                  b.face_id::text AS "faceId",
                  b.status AS status,
                  c.organization_id::text AS "agencyOrgId",
                  b.hold_expires_at AS "holdExpiresAt",
                  b.start_date::text AS "startDate",
                  b.end_date::text AS "endDate"
               FROM bookings b
               LEFT JOIN campaign_items ci ON ci.id::text = b.campaign_item_id::text
               LEFT JOIN campaigns c ON c.id::text = ci.campaign_id::text
               WHERE b.face_id::text = ANY($1::text[])
                 AND b.status IN ('held', 'confirmed', 'live')
                 AND b.start_date < $3::date
                 AND b.end_date > $2::date
                 AND (b.status <> 'held' OR b.hold_expires_at IS NULL OR b.hold_expires_at > NOW())`,
              [faceIds, windowStart, windowEnd],
            )
          : [];

      const overlappingBlackouts =
        windowStart && windowEnd
          ? await manager.query<Array<{ faceId: string; startDate: string; endDate: string }>>(
              `SELECT
                  fb.face_id::text AS "faceId",
                  fb.start_date::text AS "startDate",
                  fb.end_date::text AS "endDate"
               FROM face_blackouts fb
               WHERE fb.face_id::text = ANY($1::text[])
                 AND fb.start_date < $3::date
                 AND fb.end_date > $2::date`,
              [faceIds, windowStart, windowEnd],
            )
          : [];

      const rateRows = await manager.query<
        Array<{
          siteId: string;
          faceId: string | null;
          currency: string;
          rates: {
            perDay?: number;
            perWeek?: number;
            perMonth?: number;
            daily?: number;
            weekly?: number;
            monthly?: number;
          } | null;
          rateTier: string | null;
          agencyOrgId: string | null;
          targetOrgIds: string[] | null;
          negotiationStatus: string | null;
        }>
      >(
        `SELECT
            site_id::text AS "siteId",
            face_id::text AS "faceId",
            currency,
            rates,
            rate_tier AS "rateTier",
            agency_org_id::text AS "agencyOrgId",
            target_org_ids AS "targetOrgIds",
            negotiation_status AS "negotiationStatus"
         FROM rate_cards
         WHERE site_id::text = ANY($1::text[])
           AND upper(currency) = upper($3::text)
           AND (effective_to IS NULL OR effective_to >= NOW())
           AND (
             (rate_tier = 'rack' AND agency_org_id IS NULL)
             OR (
               negotiation_status = 'accepted'
               AND (
                 agency_org_id::text = $2::text
                 OR (target_org_ids IS NOT NULL AND target_org_ids ? $2::text)
               )
             )
           )
         ORDER BY
           CASE WHEN rate_tier = 'agency_negotiated' AND negotiation_status = 'accepted' THEN 0 ELSE 1 END,
           CASE WHEN face_id IS NOT NULL THEN 0 ELSE 1 END,
           effective_from DESC`,
        [siteIds, actor.organizationId, currency],
      );

      const computeProratedCost = (
        rates: {
          perDay?: number;
          perWeek?: number;
          perMonth?: number;
          daily?: number;
          weekly?: number;
          monthly?: number;
        } | null,
        days: number,
      ): number | null => {
        if (!rates) return null;
        const perMonth = Number(rates.perMonth ?? rates.monthly);
        if (Number.isFinite(perMonth) && perMonth > 0) {
          return Math.round((perMonth / 30) * days);
        }
        const perWeek = Number(rates.perWeek ?? rates.weekly);
        if (Number.isFinite(perWeek) && perWeek > 0) {
          return Math.round((perWeek / 7) * days);
        }
        const perDay = Number(rates.perDay ?? rates.daily);
        if (Number.isFinite(perDay) && perDay > 0) {
          return Math.round(perDay * days);
        }
        return null;
      };

      const rowByFaceId = new Map(faceRows.map((r) => [r.faceId, r]));
      const lineInputs: PlanCommercialLineInput[] = [];

      for (const reqFace of dedupedFaces) {
        const row = rowByFaceId.get(reqFace.faceId);
        if (!row) continue;

        // Strictly same-currency rate cards only (#1191) — never silently reinterpret GHS as NGN!
        const matchingRates = rateRows.filter(
          (rc) =>
            rc.siteId === row.siteId &&
            rc.currency.toUpperCase() === currency &&
            (rc.faceId === null || rc.faceId === row.faceId),
        );
        const pickedCard = matchingRates[0] ?? null;
        const standardCard =
          matchingRates.find((rc) => rc.rateTier === 'rack' && !rc.agencyOrgId) ?? pickedCard;

        const lineStart =
          reqFace.startDate && isoDateRe.test(reqFace.startDate) ? reqFace.startDate : flightStart;
        const lineEnd =
          reqFace.endDate && isoDateRe.test(reqFace.endDate) ? reqFace.endDate : flightEnd;
        const lineDays = (() => {
          if (!lineStart || !lineEnd) return flightDays;
          const ms = Date.parse(`${lineEnd}T00:00:00Z`) - Date.parse(`${lineStart}T00:00:00Z`);
          return Number.isFinite(ms) && ms > 0 ? Math.max(1, Math.round(ms / 86_400_000)) : flightDays;
        })();

        const netFromCard = pickedCard ? computeProratedCost(pickedCard.rates, lineDays) : null;
        const rackFromCard = standardCard ? computeProratedCost(standardCard.rates, lineDays) : null;
        const rateOnRequest = netFromCard === null || netFromCard <= 0;
        const netMediaRate = rateOnRequest ? 0 : netFromCard;
        const rackRate = rateOnRequest
          ? 0
          : rackFromCard != null
            ? Math.max(rackFromCard, netMediaRate)
            : netMediaRate;

        // Live availability check for this face & dates (#1191)
        const faceBookings = overlappingBookings.filter((b) => {
          if (b.faceId !== row.faceId) return false;
          if (!lineStart || !lineEnd) return true;
          return b.startDate < lineEnd && b.endDate > lineStart;
        });
        const faceBlackouts = overlappingBlackouts.filter((fb) => {
          if (fb.faceId !== row.faceId) return false;
          if (!lineStart || !lineEnd) return true;
          return fb.startDate < lineEnd && fb.endDate > lineStart;
        });

        let holdStatus: PlanHoldStatus = 'not_held';
        let holdExpiresAt: string | null = null;
        let availabilityLabel = 'Available';

        const otherBooked = faceBookings.find(
          (b) => b.agencyOrgId !== actor.organizationId && (b.status === 'confirmed' || b.status === 'live'),
        );
        const otherHeld = faceBookings.find(
          (b) => b.agencyOrgId !== actor.organizationId && b.status === 'held',
        );
        const ownBooked = faceBookings.find(
          (b) => b.agencyOrgId === actor.organizationId && (b.status === 'confirmed' || b.status === 'live'),
        );
        const ownHeld = faceBookings.find(
          (b) => b.agencyOrgId === actor.organizationId && b.status === 'held',
        );

        if (otherBooked || faceBlackouts.length > 0) {
          holdStatus = 'unavailable';
          availabilityLabel = 'Booked';
        } else if (otherHeld) {
          holdStatus = 'unavailable';
          availabilityLabel = 'Held by another buyer';
        } else if (ownBooked) {
          holdStatus = 'confirmed';
          availabilityLabel = 'Booked (this agency)';
        } else if (ownHeld) {
          holdStatus = 'held';
          holdExpiresAt = ownHeld.holdExpiresAt
            ? new Date(ownHeld.holdExpiresAt).toISOString()
            : null;
          availabilityLabel = 'Held (this agency)';
        }

        const dimensions =
          row.width != null && row.height != null
            ? `${row.width}×${row.height}${row.units ?? 'm'}`
            : null;
        const billing = resolveBillingDuration(
          lineStart ?? '2026-12-01',
          lineEnd ?? '2026-12-29',
          row.format,
        );
        const ov = (commercialConfig.lineOverrides ?? []).find((o) => o.faceId === row.faceId);

        lineInputs.push({
          siteId: row.siteId,
          faceId: row.faceId,
          siteName: row.siteName,
          faceName: `Face ${row.faceLabel}`,
          vendorName: row.vendorName,
          market: row.market,
          format: row.format,
          facing: formatCompassFacing(row.orientationDeg),
          illuminated:
            row.illuminationType != null
              ? row.illuminationType !== 'none' && row.illuminationType !== 'unlit'
              : null,
          dimensions,
          gps:
            row.latitude != null && row.longitude != null
              ? { latitude: Number(row.latitude), longitude: Number(row.longitude) }
              : null,
          photoUrl: row.photoRef ?? null,
          startDate: lineStart ?? undefined,
          endDate: lineEnd ?? undefined,
          flightDays: billing.flightDays,
          billingUnit: billing.billingUnit,
          billingQuantity: billing.billingQuantity,
          rateCardTotal: rackRate,
          agencyBuyTotal: netMediaRate,
          clientMediaTotal: rateOnRequest ? 0 : ov?.clientMediaTotal,
          productionCost: rateOnRequest ? 0 : ov?.productionCost ?? 0,
          permitMode: ov?.permitMode ?? commercialConfig.permitDefaultMode,
          permitCost: rateOnRequest ? 0 : ov?.permitCost ?? 0,
          holdStatus,
          holdExpiresAt,
          availabilityLabel,
          rateOnRequest,
          isMustHave: mustHaveSet.has(row.siteId),
          internalNote: ov?.internalNote ?? ov?.notes,
          clientNote: ov?.clientNote,
        });
      }

      const campaignName =
        (input.campaignName ?? '').trim() ||
        `${resolvedClientName} OOH Buying Intention`;
      const budget =
        typeof input.budget === 'number' && Number.isFinite(input.budget) && input.budget > 0
          ? input.budget
          : null;
      const agencyCommercial = computePlanCommercialSummary({
        currency,
        countryCode,
        budgetAmount: budget,
        budgetBasis: commercialConfig.budgetBasis,
        commercialModel: commercialConfig.commercialModel,
        agencyFeePct: commercialConfig.agencyFeePct,
        vatPct: commercialConfig.vatCustomized ? commercialConfig.vatPct : defaults.vatPct,
        arconVettingFee: commercialConfig.arconVettingFee,
        fxRef: `${currency} native`,
        lines: lineInputs,
        audience: verifiedAudience
          ? {
              modeledOts: verifiedAudience.modeledOts,
              reach1Plus: verifiedAudience.reach1Plus,
              reachNPlus: verifiedAudience.reachNPlus,
              targetThreshold: verifiedAudience.targetThreshold,
              avgFrequency: verifiedAudience.avgFrequency,
            }
          : null,
      });

      const audience = normalizeAudienceStudyCostsToBuyBasis(
        verifiedAudience,
        studySelectedCost,
        agencyCommercial.agencyBuySubtotal,
      );

      const strategySummary = (input.strategySummary ?? '').trim() || null;

      await this.audit(
        manager,
        actor,
        'planning.draft_export.downloaded',
        'planning_draft_export',
        `draft:${actor.organizationId}:${Date.now()}`,
        null,
        {
          format,
          campaignName,
          clientName: resolvedClientName,
          lineCount: lineInputs.length,
          unpricedLineCount: agencyCommercial.unpricedLineCount ?? 0,
          unavailableLineCount: lineInputs.filter((l) => l.holdStatus === 'unavailable').length,
          studyId: rawStudyId || null,
          currency,
          commercialModel: agencyCommercial.commercialModel,
        },
      );

      return {
        campaignName,
        agencyName: agencyOrg.name || 'Agency',
        clientName: resolvedClientName,
        strategySummary,
        flightStart,
        flightEnd,
        generatedAtIso: new Date().toISOString(),
        agencyCommercial,
        audience,
      };
    });

    return result;
  }
}
