'use client';

import { useState } from 'react';
import {
  Check,
  Compass,
  Info,
  Minus,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  X,
} from 'lucide-react';
import type { PlanningModelControls } from '@abonten/contracts/planning-draft';
import type {
  FaceAsTier,
  FaceDaypartEligibility,
  PlanningLocationRef,
  PlanningObjective,
  PlanningStudyResult,
  PlanningStudySource,
} from '@abonten/contracts/planning-study';
import { displayNumber } from '../../lib/locale-format';
import { planningLastDay } from '../../lib/agency-planning';
import { formatMoney } from '../../lib/number-format';
import {
  budgetBasisLabel,
  type PlanCommercialSummary,
} from '../../lib/plan-commercial';
import { audienceLabels } from './audienceLabels';
import type { JourneyStudy } from './usePlanningStudy';

export type JourneyDaypart =
  `${'weekday' | 'weekend'}_${'morning' | 'afternoon' | 'evening' | 'night'}`;
export interface JourneyPoint {
  latitude: number;
  longitude: number;
}
export interface JourneyRoute {
  id: string;
  points: JourneyPoint[];
  weightShare?: number;
}
type Locale = 'en' | 'fr';

const periods = [
  ['morning', 'Morning', 'Matin'],
  ['afternoon', 'Afternoon', 'Après-midi'],
  ['evening', 'Evening', 'Soir'],
  ['night', 'Night', 'Nuit'],
] as const;

const fmtNum = (value: number, locale: Locale, digits = 0) =>
  displayNumber(value, locale, { maximumFractionDigits: digits });

const fmtPct = (value: number | null | undefined, locale: Locale, ratio = false) =>
  value == null ? '—' : `${fmtNum(value * (ratio ? 100 : 1), locale, 1)}%`;

function formatAsTier(tier: FaceAsTier | null | undefined, locale: Locale): { label: string; tone: string } | null {
  if (!tier) return null;
  if (tier === 'prime') return { label: locale === 'fr' ? 'Prime' : 'Prime', tone: 'is-gold' };
  if (tier === 'strong') return { label: locale === 'fr' ? 'Fort' : 'Strong', tone: 'is-ready' };
  if (tier === 'selective') return { label: locale === 'fr' ? 'Sélectif' : 'Selective', tone: 'is-muted' };
  return { label: locale === 'fr' ? 'À surveiller' : 'Watch', tone: 'is-warn' };
}

function formatEligibilityLabel(
  eligibility: FaceDaypartEligibility | undefined,
  locale: Locale,
): string | null {
  if (!eligibility || eligibility === 'eligible') return null;
  if (eligibility === 'ineligible_unlit') return locale === 'fr' ? 'Nuit non éclairé' : 'Night unlit';
  if (eligibility === 'ineligible_schedule') return locale === 'fr' ? 'Hors horaire' : 'Off-schedule';
  if (eligibility === 'ineligible_obstructed') return locale === 'fr' ? 'Obstrué' : 'Obstructed';
  return locale === 'fr' ? 'Non résolu' : 'Unresolved';
}

const countAt = (bins: { opportunities: number; people: number }[], n: number) =>
  bins.reduce((sum, bin) => sum + (bin.opportunities >= n ? bin.people : 0), 0);

const sourceRows = (sources: PlanningStudySource[]) => [
  ...new Map(
    sources.map((source) => [
      JSON.stringify([source.attribution, source.referenceYear, source.licenceUrl, source.version]),
      source,
    ]),
  ).values(),
];

export function JourneyDayparts({
  locale,
  daypart,
  includedPeriods,
  onChange,
  compact = false,
  disabled = false,
}: {
  locale: Locale;
  daypart: JourneyDaypart;
  includedPeriods: string[];
  onChange: (value: JourneyDaypart) => void;
  compact?: boolean;
  disabled?: boolean;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const currentWeek: 'weekday' | 'weekend' = daypart.startsWith('weekend') ? 'weekend' : 'weekday';
  const currentPeriod = daypart.split('_')[1] as (typeof periods)[number][0];

  const availableWeeks = (['weekday', 'weekend'] as const).filter((w) =>
    periods.some(([id]) => includedPeriods.includes(`${w}_${id}`)),
  );
  const activeWeek = availableWeeks.includes(currentWeek)
    ? currentWeek
    : (availableWeeks[0] ?? 'weekday');

  if (compact) {
    return (
      <div
        className={`map-daypart-bar${disabled ? ' is-muted' : ''}`}
        role="group"
        aria-label={t('Active daypart', 'Période active')}
      >
        <div className="map-daypart-week">
          {availableWeeks.map((week) => {
            const firstPeriod =
              periods.find(([id]) => includedPeriods.includes(`${week}_${id}`))?.[0] ?? 'morning';
            const nextId = (
              includedPeriods.includes(`${week}_${currentPeriod}`)
                ? `${week}_${currentPeriod}`
                : `${week}_${firstPeriod}`
            ) as JourneyDaypart;
            return (
              <button
                key={week}
                type="button"
                aria-pressed={activeWeek === week}
                onClick={() => onChange(nextId)}
              >
                {week === 'weekday' ? t('Weekday', 'Semaine') : t('Weekend', 'Week-end')}
              </button>
            );
          })}
        </div>
        <div className="map-daypart-periods">
          {periods
            .filter(([id]) => includedPeriods.includes(`${activeWeek}_${id}`))
            .map(([id, en, fr]) => {
              const value = `${activeWeek}_${id}` as JourneyDaypart;
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={daypart === value}
                  onClick={() => onChange(value)}
                >
                  {t(en, fr)}
                </button>
              );
            })}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {availableWeeks.map((week) => (
        <div key={week} className="grid items-center gap-1 sm:grid-cols-[4.5rem_minmax(0,1fr)]">
          <p className="text-xs font-semibold text-muted">
            {week === 'weekday' ? t('Weekday', 'Semaine') : t('Weekend', 'Week-end')}
          </p>
          <div className="grid grid-cols-2 gap-1" role="group">
            {periods
              .filter(([id]) => includedPeriods.includes(`${week}_${id}`))
              .map(([id, en, fr]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={daypart === `${week}_${id}`}
                  className={`min-h-9 rounded-md border px-1 text-xs font-semibold ${daypart === `${week}_${id}` ? 'border-primary bg-primary/10 text-primary' : 'border-border text-foreground'}`}
                  onClick={() => onChange(`${week}_${id}`)}
                >
                  {t(en, fr)}
                </button>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export function JourneyFaceEvidence({
  locale,
  faceId,
  daypart,
  result,
}: {
  locale: Locale;
  faceId?: string;
  daypart: JourneyDaypart;
  result: PlanningStudyResult | null;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const face = result?.faces.find((item) => item.faceId === faceId);
  const period = face?.periods.find((item) => item.daypartId === daypart);
  const tierBadge = formatAsTier(period?.asTier, locale);
  const peakBadge = formatAsTier(face?.peakTier?.tier, locale);
  const eligLabel = formatEligibilityLabel(period?.daypartEligibility, locale);
  return (
    <section className="space-y-1.5 text-xs">
      <div className="flex items-center justify-between gap-2">
        <strong>{t('Abonten Score', 'Abonten Score')}</strong>
        {tierBadge ? (
          <span className={`buyer-badge ${tierBadge.tone}`}>{tierBadge.label}</span>
        ) : eligLabel ? (
          <span className="buyer-badge is-warn">{eligLabel}</span>
        ) : null}
      </div>
      {period ? (
        <>
          <dl className="grid grid-cols-2 gap-2">
            <div>
              <dt className="text-muted">{t('Directional Demand', 'Demande')}</dt>
              <dd className="text-base font-bold">
                {period.directionalDemand == null
                  ? '—'
                  : `${fmtNum(period.directionalDemand, locale, 0)} / 100`}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t('Directional Fit', 'Visibilité dir.')}</dt>
              <dd className="text-base font-bold">
                {eligLabel ? eligLabel : fmtPct(period.viewabilityFit, locale)}
              </dd>
            </div>
          </dl>
          <div className="flex flex-wrap gap-1.5 text-[11px] text-muted">
            {period.directionShare != null && (
              <span>
                {t('Approach share', 'Part sens')}: {Math.round(period.directionShare * 100)}%
              </span>
            )}
            {period.directionalAssessmentCoverage != null &&
              period.directionalAssessmentCoverage < 0.999 && (
                <span>
                  · {Math.round(period.directionalAssessmentCoverage * 100)}%{' '}
                  {t('assessed (conservative)', 'évalué (conservateur)')}
                </span>
              )}
            {peakBadge && face?.peakTier && face.peakTier.daypartId !== daypart && (
              <span>
                · {t('Peak', 'Pic')}: {peakBadge.label} (
                {face.peakTier.daypartId.replaceAll('_', ' ')})
              </span>
            )}
          </div>
        </>
      ) : (
        <p className="text-muted">{t('Run models to score this face.', 'Lancez les modèles.')}</p>
      )}
    </section>
  );
}

function FrequencyChart({
  distribution,
  threshold,
  locale,
  t,
}: {
  distribution: { opportunities: number; people: number }[];
  threshold: number;
  locale: Locale;
  t: (en: string, fr: string) => string;
}) {
  const cap = Math.max(6, Math.min(10, threshold + 2));
  const buckets: { label: string; minOpp: number; people: number }[] = [];
  for (let i = 1; i < cap; i++) {
    const people = distribution
      .filter((b) => b.opportunities === i)
      .reduce((s, b) => s + b.people, 0);
    buckets.push({ label: `${i}×`, minOpp: i, people });
  }
  const tailPeople = distribution
    .filter((b) => b.opportunities >= cap)
    .reduce((s, b) => s + b.people, 0);
  buckets.push({ label: `${cap}+`, minOpp: cap, people: tailPeople });

  const maxPeople = Math.max(1, ...buckets.map((b) => b.people));

  return (
    <div className="freq-chart" aria-label={t('Frequency distribution', 'Distribution des fréquences')}>
      <div className="freq-chart-head">
        <span>{t('Exposure distribution (people by OTS)', 'Distribution des expositions')}</span>
        <span className="freq-chart-legend">
          <i aria-hidden="true" />
          {threshold}+ {t('goal', 'objectif')}
        </span>
      </div>
      <div className="freq-bars">
        {buckets.map((bucket) => {
          const pct = Math.max(bucket.people > 0 ? 6 : 0, (bucket.people / maxPeople) * 100);
          const hitsGoal = bucket.minOpp >= threshold;
          return (
            <div key={bucket.label} className={`freq-col${hitsGoal ? ' is-goal' : ''}`}>
              <span className="freq-val">
                {bucket.people >= 1000
                  ? `${fmtNum(bucket.people / 1000, locale, 1)}k`
                  : fmtNum(bucket.people, locale, 0)}
              </span>
              <div className="freq-bar-wrap">
                <div className="freq-bar" style={{ height: `${pct}%` }} />
              </div>
              <span className="freq-axis">{bucket.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export interface CampaignRollupSummary {
  locationCount: number;
  disjointLocationNames: string[];
  overlappingPairs: [string, string][];
  totalPopulation: number;
  reach1Plus: number;
  reachNPlus: number;
  modeledOts: number;
  averageFrequency: number | null;
  combinedDistribution: { opportunities: number; people: number }[];
}

export function JourneyModel({
  locale,
  study,
  candidateCount,
  profiledCandidateCount,
  omittedCandidates,
  controls,
  onControls,
  daypart,
  objective,
  reachWeight,
  onObjectiveChange,
  minimumOpportunities,
  onThresholdChange,
  selectedFaceIds,
  outOfCorridorCount,
  budgetSummary,
  commercialSummary,
  currency,
  corridorPresets,
  targetLocations,
  activeLocationId,
  completedLocationIds,
  activeLocationBudget,
  campaignRollup,
  onSelectLocation,
  onApplyRecommendation,
  onInspectFace,
  onEditBrief,
}: {
  locale: Locale;
  study: JourneyStudy;
  candidateCount: number;
  profiledCandidateCount: number;
  omittedCandidates: number;
  controls: PlanningModelControls;
  onControls: (next: PlanningModelControls) => void;
  daypart: JourneyDaypart;
  objective: PlanningObjective;
  reachWeight?: number;
  onObjectiveChange: (nextObj: PlanningObjective, nextWeight?: number) => void;
  minimumOpportunities: string;
  onThresholdChange: (value: string) => void;
  selectedFaceIds: string[];
  outOfCorridorCount: number;
  budgetSummary: {
    totals: Record<string, number>;
    fit: 'within' | 'over' | 'unknown';
  };
  commercialSummary?: PlanCommercialSummary | null;
  currency: string;
  corridorPresets: { label: string; center: JourneyPoint }[];
  targetLocations?: PlanningLocationRef[];
  activeLocationId?: string | null;
  completedLocationIds?: Set<string>;
  activeLocationBudget?: number | null;
  campaignRollup?: CampaignRollupSummary | null;
  onSelectLocation?: (loc: PlanningLocationRef) => void;
  onApplyRecommendation: (ids: string[]) => void;
  onInspectFace: (siteId: string, faceId: string) => void;
  onEditBrief: () => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const [undoFaces, setUndoFaces] = useState<string[] | null>(null);
  const [corridorOpen, setCorridorOpen] = useState(false);

  const data = study.result;
  const progress = study.job?.progress;
  const set = (change: Partial<PlanningModelControls>) => onControls({ ...controls, ...change });

  const validThreshold = /^[1-9]\d*$/.test(minimumOpportunities);
  const nVal = validThreshold ? Number(minimumOpportunities) : 4;

  const base =
    data && data.audience.status !== 'unavailable'
      ? data.audience.scenarios.find((s) => s.id === 'base')
      : undefined;
  const lower =
    data && data.audience.status !== 'unavailable'
      ? data.audience.scenarios.find((s) => s.id === 'lower')
      : undefined;
  const higher =
    data && data.audience.status !== 'unavailable'
      ? data.audience.scenarios.find((s) => s.id === 'higher')
      : undefined;
  const secondaryBase =
    data?.secondary && data.secondary.audience.status !== 'unavailable'
      ? data.secondary.audience.scenarios.find((s) => s.id === 'base')
      : undefined;

  const inStudySelected = selectedFaceIds.filter((id) =>
    data?.faces.some((f) => f.faceId === id),
  );
  const selectionMatches =
    Boolean(data) &&
    data!.faces
      .filter((f) => f.selected)
      .map((f) => f.faceId)
      .sort()
      .join() === [...inStudySelected].sort().join();

  const reach1 = base ? countAt(base.distribution, 1) : null;
  const reachN = base && validThreshold ? countAt(base.distribution, nVal) : null;
  const targetPop = base?.population ?? data?.targeting.population ?? null;
  const reach1Pct = reach1 !== null && targetPop && targetPop > 0 ? (reach1 / targetPop) * 100 : null;
  const reachNPct = reachN !== null && targetPop && targetPop > 0 ? (reachN / targetPop) * 100 : null;

  const sameCurrencySpend = commercialSummary?.mediaSubtotal ?? (budgetSummary.totals[currency] ?? 0);
  const canShowCpm =
    Boolean(base) &&
    data?.audience.status === 'ready' &&
    outOfCorridorCount === 0 &&
    sameCurrencySpend > 0 &&
    base!.modeledOtsImpressions > 0;
  const modeledCpm =
    commercialSummary?.mediaCpm ??
    (canShowCpm ? Math.round((sameCurrencySpend / base!.modeledOtsImpressions) * 1000) : null);

  const audienceSummary = audienceLabels(controls.target, locale);

  return (
    <div className="models-tab">
      {data && base && selectionMatches && selectedFaceIds.length > 0 && (
        <section
          className="mb-2.5 rounded-xl border border-border bg-surface-2 p-2.5 space-y-2"
          aria-label={t('Plan headline KPIs', 'Indicateurs clés du plan')}
          data-testid="mix-headline-kpis"
        >
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            <div className="rounded-lg border border-primary/30 bg-primary/10 px-2 py-1.5">
              <span className="block text-[10px] font-semibold uppercase text-muted">
                {t('1+ Reach', 'Portée 1+')}
              </span>
              <strong className="text-sm font-bold text-foreground">{fmtNum(reach1!, locale)}</strong>
              {reach1Pct != null && (
                <span className="block text-[10px] text-muted">{fmtNum(reach1Pct, locale, 1)}%</span>
              )}
            </div>
            <div className="rounded-lg border border-border bg-surface px-2 py-1.5">
              <span className="block text-[10px] font-semibold uppercase text-muted">
                {nVal}+ {t('Reach', 'Portée')}
              </span>
              <strong className="text-sm font-bold text-foreground">
                {reachN != null ? fmtNum(reachN, locale) : '—'}
              </strong>
              {reachNPct != null && (
                <span className="block text-[10px] text-muted">{fmtNum(reachNPct, locale, 1)}%</span>
              )}
            </div>
            <div className="rounded-lg border border-border bg-surface px-2 py-1.5">
              <span className="block text-[10px] font-semibold uppercase text-muted">
                {t('Avg Freq', 'Fréq. moy.')}
              </span>
              <strong className="text-sm font-bold text-foreground">
                {base.averageOtsFrequency != null
                  ? `${fmtNum(base.averageOtsFrequency, locale, 1)}×`
                  : '—'}
              </strong>
              <span className="block text-[10px] text-muted">
                {fmtNum(base.modeledOtsImpressions, locale)} OTS
              </span>
            </div>
            <div className="rounded-lg border border-border bg-surface px-2 py-1.5">
              <span className="block text-[10px] font-semibold uppercase text-muted">
                {t('Media CPM', 'CPM Média')}
              </span>
              <strong className="text-sm font-bold text-foreground">
                {modeledCpm != null ? formatMoney(modeledCpm, currency, locale) : '—'}
              </strong>
              <span className="block text-[10px] text-muted">{t('per 1k OTS', '/ 1k ODV')}</span>
            </div>
          </div>

          {commercialSummary && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-1.5 text-xs">
              <span className="text-muted">
                {t('Against Budget', 'Budget')}:{' '}
                <strong className="text-foreground">
                  {formatMoney(commercialSummary.againstBudgetAmount, commercialSummary.currency, locale)}
                </strong>
                {commercialSummary.budgetAmount != null && (
                  <>
                    {' '}
                    / {formatMoney(commercialSummary.budgetAmount, commercialSummary.currency, locale)}
                  </>
                )}
                <span className="ml-1 text-[10px]">
                  ({budgetBasisLabel(commercialSummary.budgetBasis)})
                </span>
              </span>
              <span className="flex items-center gap-1.5">
                {commercialSummary.againstBudgetPct != null && (
                  <strong className={commercialSummary.overBudget ? 'text-error' : 'text-success'}>
                    {commercialSummary.againstBudgetPct}%
                  </strong>
                )}
                {commercialSummary.billedOnTopAmount > 0 && (
                  <span className="text-[10px] text-muted">
                    +{formatMoney(commercialSummary.billedOnTopAmount, commercialSummary.currency, locale)}{' '}
                    {t('on top', 'en sus')}
                  </span>
                )}
              </span>
            </div>
          )}
        </section>
      )}

      {targetLocations && targetLocations.length >= 2 && (
        <section className="models-locations-strip" aria-label={t('Target locations', 'Zones ciblées')}>
          <div className="models-locations-head">
            <span>{t('Active location study', 'Étude par zone')}</span>
            <small>
              {completedLocationIds?.size ?? 0} / {targetLocations.length} {t('forecasted', 'prévisions')}
            </small>
          </div>
          <div className="models-location-pills">
            {targetLocations.map((loc) => {
              const active = activeLocationId === loc.id;
              const done = completedLocationIds?.has(loc.id);
              return (
                <button
                  key={loc.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onSelectLocation?.(loc)}
                >
                  {done && <Check size={11} aria-hidden="true" />}
                  <span>{loc.name}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {campaignRollup && campaignRollup.locationCount >= 2 && (
        <section className="models-rollup-card" aria-label={t('Multi-location campaign roll-up', 'Synthèse multi-zones')}>
          <div className="models-section-head">
            <div>
              <h4>{t('Campaign Roll-up (Disjoint Locations)', 'Synthèse campagne (Zones disjointes)')}</h4>
              <small>{campaignRollup.disjointLocationNames.join(' + ')}</small>
            </div>
            <span className="buyer-badge is-ready">
              {campaignRollup.locationCount} {t('markets', 'zones')}
            </span>
          </div>
          <div className="models-kpi-grid">
            <div className="models-kpi-card is-primary">
              <span>{t('Combined 1+ Reach', 'Portée 1+ cumulée')}</span>
              <strong>{fmtNum(campaignRollup.reach1Plus, locale)}</strong>
              <small>
                {campaignRollup.totalPopulation > 0
                  ? `${fmtNum((100 * campaignRollup.reach1Plus) / campaignRollup.totalPopulation, locale, 1)}% · ${fmtNum(campaignRollup.totalPopulation, locale)} ${t('universe', 'univers')}`
                  : t('Sum of disjoint markets', 'Somme de zones disjointes')}
              </small>
            </div>
            <div className="models-kpi-card">
              <span>{nVal}+ {t('Combined Reach', 'Portée cumulée')}</span>
              <strong>{fmtNum(campaignRollup.reachNPlus, locale)}</strong>
              <small>
                {campaignRollup.averageFrequency != null
                  ? `${fmtNum(campaignRollup.averageFrequency, locale, 1)}× ${t('avg freq', 'fréq. moy.')}`
                  : t('Uncalibrated', 'Non calibré')}
              </small>
            </div>
          </div>
          {campaignRollup.overlappingPairs.length > 0 && (
            <p className="models-notice is-warn">
              {t(
                `Overlapping catchments (${campaignRollup.overlappingPairs.map(([a, b]) => `${a} ↔ ${b}`).join(', ')}) are excluded from naive summing to prevent double-counting commuters.`,
                `Les zones qui se chevauchent ne sont pas additionnées pour éviter le double comptage.`,
              )}
            </p>
          )}
        </section>
      )}

      <section className="models-scope-card" aria-label={t('Study scope', 'Périmètre de l’étude')}>
        <div className="models-scope-top">
          <div>
            <span className="models-kicker">{t('Abonten Models · ADTM · AS · AAM · ACS', 'Modèles Abonten · ADTM · AS · AAM · ACS')}</span>
            <strong>
              {candidateCount} {candidateCount === 1 ? t('face in corridor', 'face dans le corridor') : t('faces in corridor', 'faces dans le corridor')}{' '}
              · {controls.radiusKm} km
            </strong>
            <small>
              {profiledCandidateCount} / {candidateCount}{' '}
              {t('ready for reach forecast', 'prêtes pour la prévision')}
              {study.readiness?.targeting.population != null
                ? ` · ${fmtNum(study.readiness.targeting.population, locale)} ${t('target universe', 'univers cible')}`
                : ''}
              {activeLocationBudget != null
                ? ` · ${t('Split cap', 'Plafond')}: ${formatMoney(activeLocationBudget, currency, locale)}`
                : ''}
            </small>
          </div>
          <button
            type="button"
            className="journey-text-button text-primary"
            onClick={() => setCorridorOpen((v) => !v)}
          >
            <Compass size={13} className="inline mr-1" />
            {t('Corridor', 'Corridor')}
          </button>
        </div>

        <div className="models-objective-bar" role="group" aria-label={t('Optimization objective', 'Objectif d’optimisation')}>
          {(
            [
              ['reach', t('Reach (1+)', 'Portée (1+)')],
              ['reach_and_frequency', t('Both (R & F)', 'Portée & Rép.')],
              ['frequency', t(`Freq (${nVal}+)`, `Rép. (${nVal}+)`)],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              aria-pressed={objective === val}
              onClick={() => onObjectiveChange(val, val === 'reach_and_frequency' ? (reachWeight ?? 0.5) : undefined)}
            >
              {label}
            </button>
          ))}
        </div>
        {objective === 'reach_and_frequency' && (
          <div className="models-balance-bar" role="group" aria-label={t('Reach vs frequency balance', 'Priorité portée/répétition')}>
            {(
              [
                [0.7, t('Reach-led 70/30', 'Portée 70/30')],
                [0.5, t('Balanced 50/50', 'Équilibré 50/50')],
                [0.3, t('Freq-led 30/70', 'Rép. 30/70')],
              ] as const
            ).map(([w, label]) => (
              <button
                key={w}
                type="button"
                aria-pressed={Math.abs((reachWeight ?? 0.5) - w) < 0.05}
                onClick={() => onObjectiveChange('reach_and_frequency', w)}
              >
                {label}
              </button>
            ))}
          </div>
        )}

        {corridorOpen && (
          <div className="models-corridor-drawer">
            <div className="models-radius-pills" role="group" aria-label={t('Corridor radius', 'Rayon du corridor')}>
              {[2, 4, 6, 8, 10].map((km) => (
                <button
                  key={km}
                  type="button"
                  aria-pressed={controls.radiusKm === km}
                  onClick={() => set({ radiusKm: km })}
                >
                  {km} km
                </button>
              ))}
            </div>
            {corridorPresets.length > 0 && (
              <div className="models-preset-row">
                {corridorPresets.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    className="journey-button"
                    onClick={() => set({ center: preset.center })}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {study.stale && (
          <p className="models-notice is-warn" role="status">
            {t('Campaign or corridor changed — refresh models to update results.', 'Paramètres modifiés — actualisez les modèles.')}
          </p>
        )}

        {!study.canRun && (
          <div className="models-notice is-muted">
            <p>
              {t(
                'Set a market, flight, and positive media budget to run Abonten Models.',
                'Définissez le marché, les dates et un budget positif pour lancer les modèles.',
              )}
            </p>
            <button type="button" className="journey-text-button text-primary" onClick={onEditBrief}>
              {t('Open campaign brief →', 'Ouvrir le brief →')}
            </button>
          </div>
        )}

        {omittedCandidates > 0 && (
          <p className="models-notice is-warn">
            {t(
              `Evaluating 100 faces (${omittedCandidates} additional faces omitted). Narrow the corridor to include them.`,
              `Évaluation de 100 faces (${omittedCandidates} autres exclues).`,
            )}
          </p>
        )}

        <div className="models-run-row">
          <button
            type="button"
            className="journey-primary journey-wide"
            disabled={!study.canRun || study.pending}
            onClick={() => {
              setUndoFaces(null);
              void study.run();
            }}
          >
            {study.pending ? (
              <>
                <RefreshCw size={15} className="animate-spin" aria-hidden="true" />
                {t('Forecasting reach & mix…', 'Calcul de portée et mix…')}
              </>
            ) : study.job ? (
              <>
                <RefreshCw size={15} aria-hidden="true" />
                {t('Update Forecast', 'Actualiser la prévision')}
              </>
            ) : (
              <>
                <Play size={15} aria-hidden="true" />
                {t('Forecast Reach & Mix', 'Prévoir la portée et le mix')}
              </>
            )}
          </button>
          {study.pending && (
            <button
              type="button"
              className="journey-button"
              onClick={() => void study.cancel()}
            >
              <X size={15} aria-hidden="true" />
              {t('Cancel', 'Annuler')}
            </button>
          )}
        </div>

        {study.pending && progress && (
          <div className="models-progress" role="status">
            <div className="models-progress-track">
              <div
                style={{
                  width: `${Math.min(100, Math.round((progress.completed / Math.max(1, progress.total)) * 100))}%`,
                }}
              />
            </div>
            <small>
              {progress.stage} · {progress.completed}/{progress.total}
            </small>
          </div>
        )}

        {(study.error || study.job?.status === 'cancelled') && (
          <div className="models-notice is-error" role={study.error ? 'alert' : 'status'}>
            <p>
              {study.error ||
                t('Calculation cancelled. Your plan is kept.', 'Calcul annulé. Votre plan est conservé.')}
            </p>
            <button type="button" className="journey-text-button text-primary" onClick={() => void study.retry()}>
              {t('Retry', 'Réessayer')}
            </button>
          </div>
        )}
      </section>

      {data && (
        <>
          <section className="models-section" aria-label="Abonten Audience Model">
            <div className="models-section-head">
              <div>
                <h4>{t('Audience Forecast (AAM)', 'Prévision d’audience (AAM)')}</h4>
                <small>
                  {data.flight.startDate} → {planningLastDay(data.flight.endDate)} ·{' '}
                  {audienceSummary.length ? audienceSummary.slice(0, 2).join(' · ') : t('All adults', 'Tous adultes')}
                </small>
              </div>
              {data.audience.status === 'partial' && (
                <span className="buyer-badge is-warn">{t('Partial', 'Partiel')}</span>
              )}
              {outOfCorridorCount > 0 && (
                <span className="buyer-badge is-warn">
                  +{outOfCorridorCount} {t('outside corridor', 'hors corridor')}
                </span>
              )}
            </div>

            {selectedFaceIds.length === 0 ? (
              <p className="models-empty-hint">
                {t(
                  'Apply the recommended mix below or add faces from Inventory to forecast your selected plan.',
                  'Appliquez le mix recommandé ci-dessous ou ajoutez des faces pour estimer votre plan.',
                )}
              </p>
            ) : !base || !selectionMatches ? (
              <div className="models-kpi-grid">
                <div className="models-kpi-card">
                  <span>{t('1+ Reach', 'Portée 1+')}</span>
                  <strong>—</strong>
                  <small>
                    {selectionMatches
                      ? t('Viewing details needed on selected faces', 'Données de visibilité requises')
                      : t('Recalculating…', 'Recalcul…')}
                  </small>
                </div>
                <div className="models-kpi-card">
                  <span>{nVal}+ {t('Reach', 'Portée')}</span>
                  <strong>—</strong>
                  <small>{t('Uncalibrated forecast', 'Prévision non calibrée')}</small>
                </div>
              </div>
            ) : (
              <>
                <div className="models-kpi-grid" aria-busy={study.evaluating}>
                  <div className="models-kpi-card is-primary">
                    <span>{t('1+ Reach', 'Portée 1+')}</span>
                    <strong>{fmtNum(reach1!, locale)}</strong>
                    <small>
                      {reach1Pct != null ? `${fmtNum(reach1Pct, locale, 1)}% · ` : ''}
                      {lower && higher
                        ? `${fmtNum(countAt(lower.distribution, 1), locale)}–${fmtNum(countAt(higher.distribution, 1), locale)}`
                        : t('Uncalibrated', 'Non calibré')}
                    </small>
                  </div>

                  <div className="models-kpi-card">
                    <div className="models-kpi-stepper-row">
                      <span>{nVal}+ {t('Reach', 'Portée')}</span>
                      <div className="stepper-group is-compact">
                        <button
                          type="button"
                          aria-label={t('Decrease frequency threshold', 'Réduire le seuil')}
                          disabled={nVal <= 1}
                          onClick={() => onThresholdChange(String(Math.max(1, nVal - 1)))}
                        >
                          <Minus size={11} />
                        </button>
                        <span>{nVal}+</span>
                        <button
                          type="button"
                          aria-label={t('Increase frequency threshold', 'Augmenter le seuil')}
                          onClick={() => onThresholdChange(String(nVal + 1))}
                        >
                          <Plus size={11} />
                        </button>
                      </div>
                    </div>
                    <strong>{reachN != null ? fmtNum(reachN, locale) : '—'}</strong>
                    <small>
                      {reachNPct != null ? `${fmtNum(reachNPct, locale, 1)}% · ` : ''}
                      {t('Uncalibrated forecast', 'Prévision non calibrée')}
                    </small>
                  </div>

                  <div className="models-kpi-card">
                    <span>{t('Avg Frequency', 'Fréquence moy.')}</span>
                    <strong>
                      {base.averageOtsFrequency != null
                        ? `${fmtNum(base.averageOtsFrequency, locale, 1)}×`
                        : '—'}
                    </strong>
                    <small>{t('OTS per reached person', 'ODV par personne')}</small>
                  </div>

                  <div className="models-kpi-card">
                    <span>{t('Modeled OTS', 'ODV modélisées')}</span>
                    <strong>{fmtNum(base.modeledOtsImpressions, locale)}</strong>
                    <small>
                      {modeledCpm != null
                        ? `${formatMoney(modeledCpm, currency, locale)} ${t('Media CPM', 'CPM Média')}`
                        : t('Uncalibrated planning estimate', 'Estimation de planification')}
                    </small>
                  </div>
                </div>

                {commercialSummary && commercialSummary.lines.length > 0 && (
                  <div
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs"
                    data-testid="mix-canonical-budget-bar"
                  >
                    <div>
                      <span className="text-[11px] text-muted">
                        {t('Against Budget', 'Sur le budget')} ({budgetBasisLabel(commercialSummary.budgetBasis)})
                      </span>
                      <div className="font-semibold text-foreground">
                        {formatMoney(commercialSummary.againstBudgetAmount, commercialSummary.currency, locale)}
                        {commercialSummary.budgetAmount != null && (
                          <span className="ml-1 font-normal text-muted">
                            / {formatMoney(commercialSummary.budgetAmount, commercialSummary.currency, locale)}
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="text-right">
                      {commercialSummary.againstBudgetPct != null && (
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
                            commercialSummary.overBudget
                              ? 'border-error/40 bg-error/10 text-error'
                              : 'border-success/40 bg-success/10 text-success'
                          }`}
                        >
                          {commercialSummary.againstBudgetPct}% {t('used', 'utilisé')}
                        </span>
                      )}
                      {commercialSummary.billedOnTopAmount > 0 && (
                        <span className="mt-0.5 block text-[10px] text-muted">
                          +{formatMoney(commercialSummary.billedOnTopAmount, commercialSummary.currency, locale)}{' '}
                          {t('billed on top', 'facturé en sus')}
                          {commercialSummary.billedOnTopLabels.length > 0
                            ? ` (${commercialSummary.billedOnTopLabels.join(' + ')})`
                            : ''}
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {base.localPopulation != null && base.feederPopulation != null && (
                  <div className="models-origin-strip" aria-label={t('Local vs feeder audience', 'Audience locale vs bassin')}>
                    <div className="models-origin-col">
                      <span>
                        {t(
                          `Local corridor (${controls.radiusKm} km)`,
                          `Corridor local (${controls.radiusKm} km)`,
                        )}
                      </span>
                      <strong>{fmtNum(base.localReach1Plus ?? 0, locale)}</strong>
                      <small>
                        {base.localReach1PlusPercent != null
                          ? `${fmtNum(base.localReach1PlusPercent, locale, 1)}% ${t('of', 'sur')} ${fmtNum(base.localPopulation, locale)}`
                          : `${fmtNum(base.localPopulation, locale)} ${t('residents', 'résidents')}`}
                      </small>
                    </div>
                    <div className="models-origin-col">
                      <span>
                        {t(
                          `+ Feeder commuters (${controls.radiusKm < 2 ? Number(((controls.radiusKm * 5) / 3).toFixed(1)) : Math.min(18, Math.round(controls.radiusKm * 2.5 * 10) / 10)} km)`,
                          `+ Navetteurs (${controls.radiusKm < 2 ? Number(((controls.radiusKm * 5) / 3).toFixed(1)) : Math.min(18, Math.round(controls.radiusKm * 2.5 * 10) / 10)} km)`,
                        )}
                      </span>
                      <strong>+{fmtNum(base.feederReach1Plus ?? 0, locale)}</strong>
                      <small>
                        {t(
                          `from ${fmtNum(base.feederPopulation, locale)} outer catchment`,
                          `sur ${fmtNum(base.feederPopulation, locale)} bassin élargi`,
                        )}
                      </small>
                    </div>
                  </div>
                )}

                {secondaryBase && (
                  <div className="models-secondary-strip">
                    <span>{t('Secondary TG (reported separately)', 'Cible secondaire (séparée)')}</span>
                    <div>
                      <strong>1+ {fmtNum(countAt(secondaryBase.distribution, 1), locale)}</strong>
                      <strong>
                        {nVal}+ {fmtNum(countAt(secondaryBase.distribution, nVal), locale)}
                      </strong>
                    </div>
                  </div>
                )}

                {base.distribution.length > 0 && (
                  <FrequencyChart
                    distribution={base.distribution}
                    threshold={nVal}
                    locale={locale}
                    t={t}
                  />
                )}
              </>
            )}
          </section>

          <section className="models-section" aria-label="Composite Abonten Score">
            <div className="models-section-head">
              <div>
                <h4>
                  <Sparkles size={14} className="inline mr-1 text-accent-gold" aria-hidden="true" />
                  {t('Recommended Mix (ACS)', 'Mix recommandé (ACS)')}
                </h4>
                {data.composite.rows.length > 0 && (
                  <small>
                    {data.composite.rows.length} {t('faces', 'faces')} ·{' '}
                    {formatMoney(data.composite.totalCost, data.composite.currency, locale)} ·{' '}
                    {data.composite.objective === 'reach_and_frequency'
                      ? `${fmtNum(data.composite.totalReach1Plus ?? 0, locale)} 1+ · ${fmtNum(data.composite.totalReachNPlus ?? 0, locale)} ${data.minimumOpportunities}+`
                      : `${fmtNum(data.composite.objectivePeople, locale)} ${
                          data.composite.objective === 'reach'
                            ? t('1+ people', 'personnes 1+')
                            : `${data.minimumOpportunities}+ ${t('people', 'personnes')}`
                        }`}
                  </small>
                )}
              </div>
              {undoFaces && (
                <button
                  type="button"
                  className="journey-text-button text-primary"
                  onClick={() => {
                    onApplyRecommendation(undoFaces);
                    setUndoFaces(null);
                  }}
                >
                  <RotateCcw size={12} className="inline mr-1" />
                  {t('Undo', 'Annuler')}
                </button>
              )}
            </div>

            {data.composite.rows.length > 0 ? (
              <>
                <div className="mb-2.5 grid grid-cols-2 gap-1.5 rounded-lg border border-border bg-surface/60 p-2 text-[11px]">
                  <div>
                    <span className="block text-muted">
                      {t('Local Corridor Coverage', 'Couverture corridor local')}
                    </span>
                    <strong className="text-foreground">
                      {data.composite.localCoverage1PlusPct != null
                        ? `${fmtNum(data.composite.localCoverage1PlusPct, locale, 1)}% 1+`
                        : '—'}
                      {data.composite.localCoverageNPlusPct != null
                        ? ` · ${fmtNum(data.composite.localCoverageNPlusPct, locale, 1)}% ${data.minimumOpportunities}+`
                        : ''}
                    </strong>
                    {data.composite.feederReach1Plus != null && data.composite.feederReach1Plus > 0 && (
                      <span className="block text-[10px] text-muted">
                        +{fmtNum(data.composite.feederReach1Plus, locale)}{' '}
                        {t('feeder commuters', 'navetteurs')}
                      </span>
                    )}
                  </div>
                  <div>
                    <span className="block text-muted">
                      {t('Corridor Ceiling', 'Plafond corridor')}
                    </span>
                    <strong className="text-foreground">
                      {data.composite.corridorCeiling
                        ? `${fmtNum(data.composite.corridorCeiling.localReach1PlusPct ?? 0, locale, 1)}% 1+ · ${fmtNum(data.composite.corridorCeiling.localReachNPlusPct ?? 0, locale, 1)}% ${data.minimumOpportunities}+`
                        : '—'}
                    </strong>
                    <span className="block text-[10px] text-muted">
                      {data.composite.corridorCeiling
                        ? `${data.composite.corridorCeiling.eligibleFaceCount} ${t('eligible faces', 'faces admissibles')}`
                        : ''}
                      {data.composite.costPerThousandTarget != null
                        ? ` · ${formatMoney(data.composite.costPerThousandTarget, data.composite.currency, locale)}/1k`
                        : ''}
                    </span>
                  </div>
                  {data.composite.coverageGoal && (
                    <div className="col-span-2 flex flex-wrap items-center justify-between gap-1 border-t border-border/60 pt-1.5">
                      <span className="text-muted">
                        {t('Coverage goal', 'Objectif couverture')}:{' '}
                        <strong className="text-foreground">
                          {fmtNum(data.composite.coverageGoal.goalPct, locale, 1)}%
                        </strong>
                      </span>
                      {data.composite.coverageGoal.exceedsCorridorCeiling ? (() => {
                        const isFreq = data.composite.objective === 'frequency';
                        const ceilingPct = isFreq
                          ? (data.composite.corridorCeiling?.localReachNPlusPct ?? 0)
                          : (data.composite.corridorCeiling?.localReach1PlusPct ?? 0);
                        const metricTag = isFreq ? `${data.minimumOpportunities}+` : '1+';
                        return (
                          <span className="font-semibold text-warning">
                            {t(
                              `Exceeds corridor ceiling (${fmtNum(ceilingPct, locale, 1)}% ${metricTag} max)`,
                              `Dépasse le plafond (${fmtNum(ceilingPct, locale, 1)} % ${metricTag} max)`,
                            )}
                          </span>
                        );
                      })() : data.composite.coverageGoal.gapPp != null &&
                        data.composite.coverageGoal.gapPp >= 0 ? (
                        <span className="font-semibold text-success">
                          {t('Goal met', 'Objectif atteint')} (+
                          {fmtNum(Math.abs(data.composite.coverageGoal.gapPp), locale, 1)} pp)
                        </span>
                      ) : data.composite.coverageGoal.gapPp != null ? (
                        <span className="font-semibold text-warning">
                          {t('Gap', 'Écart')}: -{fmtNum(Math.abs(data.composite.coverageGoal.gapPp), locale, 1)} pp
                        </span>
                      ) : null}
                    </div>
                  )}
                  {data.composite.opportunityCost && selectedFaceIds.length > 0 && (
                    <div className="col-span-2 flex flex-wrap items-center justify-between gap-1 border-t border-border/60 pt-1.5 text-[10px]">
                      <span className="text-muted">
                        {t('Current plan vs best mix', 'Plan actuel vs meilleur mix')}:
                      </span>
                      <strong
                        className={
                          data.composite.opportunityCost.deltaObjectivePeople <= 0
                            ? 'text-success'
                            : 'text-warning'
                        }
                      >
                        {data.composite.opportunityCost.deltaObjectivePeople <= 0
                          ? t('Matches best feasible mix', 'Égal au meilleur mix')
                          : `+${fmtNum(data.composite.opportunityCost.deltaObjectivePeople, locale)} ${t('more objective reach available', 'de portée supplémentaire possible')}`}
                        {data.composite.opportunityCost.deltaLocalCoveragePp != null &&
                        data.composite.opportunityCost.deltaLocalCoveragePp > 0.1
                          ? ` (+${fmtNum(data.composite.opportunityCost.deltaLocalCoveragePp, locale, 1)} pp)`
                          : ''}
                      </strong>
                    </div>
                  )}
                </div>

                {(() => {
                  const hasKnee = Boolean(
                    data.composite.frontierKnee && data.composite.frontierKnee.faceIds.length > 0,
                  );
                  const primaryIds = hasKnee
                    ? data.composite.frontierKnee!.faceIds
                    : data.composite.selectedFaceIds;
                  const primaryCost = hasKnee
                    ? data.composite.frontierKnee!.cost
                    : data.composite.totalCost;
                  const currentSet = new Set(selectedFaceIds);
                  const primarySet = new Set(primaryIds);
                  const addedCount = primaryIds.filter((id) => !currentSet.has(id)).length;
                  const removedCount = selectedFaceIds.filter((id) => !primarySet.has(id)).length;
                  const diffLabel =
                    addedCount === 0 && removedCount === 0
                      ? t('Matches your current plan', 'Identique à votre plan')
                      : [
                          addedCount > 0 ? `+${addedCount} ${t('added', 'ajoutées')}` : null,
                          removedCount > 0 ? `-${removedCount} ${t('removed', 'retirées')}` : null,
                        ]
                          .filter(Boolean)
                          .join(', ');

                  return (
                    <div className="mb-2.5 space-y-1.5">
                      <button
                        type="button"
                        className="journey-primary journey-wide"
                        data-testid="recommend-mix-btn"
                        disabled={study.evaluating}
                        onClick={() => {
                          setUndoFaces(selectedFaceIds);
                          onApplyRecommendation(primaryIds);
                        }}
                      >
                        <Sparkles size={14} aria-hidden="true" />
                        <span>
                          {t(
                            `Recommend mix (${primaryIds.length} faces · ${formatMoney(primaryCost, data.composite.currency, locale)})`,
                            `Recommander le mix (${primaryIds.length} faces · ${formatMoney(primaryCost, data.composite.currency, locale)})`,
                          )}
                        </span>
                      </button>
                      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-[11px] text-muted">
                        <span>
                          {diffLabel}
                          {hasKnee
                            ? ` · ${t(`saves ${Math.round(data.composite.frontierKnee!.spendSavedPct)}% vs max-reach`, `économise ${Math.round(data.composite.frontierKnee!.spendSavedPct)} %`)}`
                            : ''}
                        </span>
                      </div>
                      {hasKnee && (
                        <details className="rounded-lg border border-border bg-surface/60 px-2.5 py-1.5 text-xs">
                          <summary className="cursor-pointer font-medium text-muted hover:text-foreground">
                            {t(
                              `See max-reach option (${data.composite.rows.length} faces · ${formatMoney(data.composite.totalCost, data.composite.currency, locale)})`,
                              `Voir l’option portée max (${data.composite.rows.length} faces)`,
                            )}
                          </summary>
                          <div className="mt-2 flex items-center justify-between gap-2">
                            <span className="text-[11px] text-muted">
                              {t(
                                'Uses full budget ceiling for maximum modeled reach.',
                                'Utilise tout le plafond budgétaire pour maximiser la portée.',
                              )}
                            </span>
                            <button
                              type="button"
                              className="journey-button shrink-0"
                              disabled={study.evaluating}
                              onClick={() => {
                                setUndoFaces(selectedFaceIds);
                                onApplyRecommendation(data.composite.selectedFaceIds);
                              }}
                            >
                              <Check size={12} aria-hidden="true" />
                              {t('Use max-reach', 'Utiliser max')}
                            </button>
                          </div>
                        </details>
                      )}
                    </div>
                  );
                })()}

                <ol className="acs-list">
                  {data.composite.rows.map((row) => {
                    const face = data.faces.find((f) => f.faceId === row.faceId);
                    const period = face?.periods.find((p) => p.daypartId === daypart) ?? face?.periods[0];
                    const inPlan = selectedFaceIds.includes(row.faceId);
                    const tierBadge = formatAsTier(period?.asTier, locale);
                    const eligLabel = formatEligibilityLabel(period?.daypartEligibility, locale);
                    const bestDayFit =
                      face?.periods
                        .filter((p) => !p.daypartId.endsWith('_evening') && p.viewabilityFit != null)
                        .reduce((max, p) => Math.max(max, Math.round(p.viewabilityFit ?? 0)), 0) ?? 0;

                    // One compact quality chip per board row (Night unlit takes precedence when evening-ineligible)
                    const singleChip = eligLabel
                      ? { label: eligLabel, tone: 'is-warn' }
                      : tierBadge;

                    return (
                      <li key={row.faceId} className={`acs-card${inPlan ? ' is-in-plan' : ''}`}>
                        <button
                          type="button"
                          className="acs-card-btn"
                          onClick={() => face && onInspectFace(face.siteId, face.faceId)}
                        >
                          <span className="acs-rank">{row.order}</span>
                          <div className="acs-card-main">
                            <div className="acs-card-title">
                              <strong>
                                {face ? `${face.siteName} · Face ${face.faceLabel}` : row.faceId}
                              </strong>
                              <span className="acs-cost">
                                {formatMoney(row.flightCost, data.composite.currency, locale)}
                              </span>
                            </div>
                            <div className="acs-card-lift">
                              {singleChip && (
                                <span className={`buyer-badge ${singleChip.tone}`}>
                                  {singleChip.label}
                                </span>
                              )}
                              {data.composite.objective === 'reach_and_frequency' ? (
                                <>
                                  <span className="buyer-badge is-gold">
                                    +{fmtNum(row.incrementalReach1Plus ?? 0, locale)} 1+
                                  </span>
                                  <span className="buyer-badge is-ready">
                                    +{fmtNum(row.incrementalReachNPlus ?? 0, locale)} {data.minimumOpportunities}+
                                  </span>
                                </>
                              ) : (
                                <span className="buyer-badge is-gold">
                                  +{fmtNum(row.incrementalPeople, locale)}{' '}
                                  {data.composite.objective === 'reach'
                                    ? t('new reach', 'portée ajoutée')
                                    : t(`at ${data.minimumOpportunities}+`, `à ${data.minimumOpportunities}+`)}
                                </span>
                              )}
                            </div>
                          </div>
                        </button>
                        <details className="px-3 pb-2 text-[11px] text-muted">
                          <summary className="cursor-pointer select-none font-medium text-muted hover:text-foreground">
                            {t('Why this board', 'Pourquoi ce panneau')}
                          </summary>
                          <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 rounded-md border border-border/70 bg-surface-2 p-2 text-[11px]">
                            <span>
                              {t('ADTM Demand', 'Demande ADTM')}:{' '}
                              <strong className="text-foreground">
                                {period?.directionalDemand != null
                                  ? `${Math.round(period.directionalDemand)} pct`
                                  : '—'}
                              </strong>
                            </span>
                            <span>
                              {t('Directional Fit', 'Visibilité dir.')}:{' '}
                              <strong className="text-foreground">
                                {period?.viewabilityFit != null
                                  ? `${Math.round(period.viewabilityFit)}%${
                                      period.directionalAssessmentCoverage != null &&
                                      period.directionalAssessmentCoverage < 0.999
                                        ? ` (${Math.round(period.directionalAssessmentCoverage * 100)}% assessed)`
                                        : ''
                                    }`
                                  : period?.daypartEligibility === 'ineligible_unlit' && bestDayFit > 0
                                    ? `${t('Unlit night · Day', 'Non éclairé · Jour')} ${bestDayFit}%`
                                    : '—'}
                              </strong>
                            </span>
                            {period?.directionShare != null && (
                              <span>
                                {t('Approach Share', 'Part du sens')}:{' '}
                                <strong className="text-foreground">
                                  {Math.round(period.directionShare * 100)}%
                                </strong>
                              </span>
                            )}
                            <span>
                              {t('Rank Rationale', 'Rôle dans le mix')}:{' '}
                              <strong className="text-foreground">
                                #{row.order} {t('marginal lift', 'gain marginal')}
                              </strong>
                            </span>
                          </div>
                        </details>
                      </li>
                    );
                  })}
                </ol>
              </>
            ) : (
              <p className="models-empty-hint">
                {t(
                  'No commercially eligible face mix fits the current budget and corridor viewing data.',
                  'Aucune sélection admissible ne correspond au budget et aux données du corridor.',
                )}
              </p>
            )}
          </section>

          <details className="models-methodology">
            <summary>
              <Info size={13} aria-hidden="true" />
              {t('Methodology, sources & coverage', 'Méthodologie, sources et couverture')}
            </summary>
            <div className="models-methodology-body">
              <p>
                <strong>{t('Population basis:', 'Base de population :')}</strong>{' '}
                {data.population.residents != null ? fmtNum(data.population.residents, locale) : '—'}{' '}
                ({fmtPct(data.population.coverage, locale, true)} {t('coverage', 'couverture')}).{' '}
                {data.population.geographicBasis}
              </p>
              <p>
                <strong>{t('ADTM route sample:', 'Échantillon ADTM :')}</strong>{' '}
                {data.sampling.usedDirectedPairs} / {data.sampling.referenceDirectedPairs}{' '}
                {t('directed pairs', 'paires directionnelles')}.
              </p>
              {data.audience.excludedFacePeriods && data.audience.excludedFacePeriods.length > 0 && (
                <div>
                  <strong>{t('Excluded face periods:', 'Périodes exclues :')}</strong>
                  <ul>
                    {data.audience.excludedFacePeriods.slice(0, 6).map((item) => {
                      const f = data.faces.find((x) => x.faceId === item.faceId);
                      return (
                        <li key={`${item.faceId}:${item.daypartId}`}>
                          {f?.siteName} · {f?.faceLabel} ({item.daypartId.replaceAll('_', ' ')}) —{' '}
                          {item.reasons[0]}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              {data.composite.excluded.length > 0 && (
                <div>
                  <strong>{t('Excluded from ACS:', 'Exclus de l’ACS :')}</strong>
                  <ul>
                    {data.composite.excluded.slice(0, 8).map((row) => {
                      const f = data.faces.find((x) => x.faceId === row.faceId);
                      return (
                        <li key={row.faceId}>
                          {f?.siteName} · {f?.faceLabel}: {row.reason}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
              <div>
                <strong>{t('Data sources:', 'Sources :')}</strong>
                <ul>
                  {sourceRows(data.sources).map((source) => (
                    <li key={`${source.layer}:${source.sourceKey}`}>
                      <a href={source.licenceUrl} target="_blank" rel="noreferrer" className="underline">
                        {source.attribution}
                      </a>{' '}
                      ({source.referenceYear})
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          </details>
        </>
      )}
    </div>
  );
}
