'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Download,
  Lock,
  MapPin,
  Minus,
  Plus,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type { BrandClientOption } from '@abonten/contracts/booking-workflow';
import type {
  CampaignPlanStatusResponse,
  PlanVersionAudienceSnapshot,
} from '@abonten/contracts/plan-versions';
import type {
  PlanCommercialConfig,
  PlanCommercialLineOverride,
  PlanPermitMode,
  PlanningModelControls,
} from '@abonten/contracts/planning-draft';
import type { PlanningStudyResult } from '@abonten/contracts/planning-study';
import type { AgencyDraft } from '../../lib/agency-draft';
import { planningDays, planningLastDay } from '../../lib/agency-planning';
import { createCampaignFromPlan, listBrandClients } from '../../lib/booking-api';
import {
  confirmApprovedPlanVersion,
  downloadDraftCostReachChartSvg,
  downloadDraftPitchDeckPptx,
  downloadDraftScheduleXlsx,
  downloadPlanCostReachChartSvg,
  downloadPlanPitchDeckPptx,
  downloadPlanScheduleXlsx,
  extendCampaignHolds,
  lockPlanVersion,
  sendPlanVersionToClient,
  type WorkingDraftExportPayload,
} from '../../lib/plan-versions-api';
import { displayNumber } from '../../lib/locale-format';
import { formatMoney, parseAmount } from '../../lib/number-format';
import {
  budgetBasisLabel,
  DEFAULT_COMMERCIAL_CONFIG,
  marketCommercialDefaults,
  PLAN_HOLD_WINDOWS_HOURS,
  type PlanCommercialSummary,
} from '../../lib/plan-commercial';
import { prettyFormat } from '../sites/sites-ui';
import type { JourneyFaceFacts, JourneyLocale, Translate } from './JourneyPanels';

function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function PlanCart({
  orgId,
  sourceDraftId,
  locale,
  t,
  draft,
  shortlist,
  budgetSummary,
  commercial,
  commercialSummary,
  onCommercialChange,
  campaignPlanStatus,
  onRefreshCampaignStatus,
  studyResult,
  inCorridorFaceIds,
  modelControls,
  threshold,
  canPlan,
  onSelectSite,
  onRemoveFace,
  onUpdateDigitalSpots,
  onCenterOnSite,
  onSave,
  onSaveAlternative,
  onCompare,
}: {
  orgId: string;
  sourceDraftId?: string | null;
  locale: JourneyLocale;
  t: Translate;
  draft: AgencyDraft;
  shortlist: JourneyFaceFacts[];
  budgetSummary: {
    totals: Record<string, number>;
    fit: 'within' | 'over' | 'unknown';
    selectedCount: number;
    unpricedCount: number;
    uncheckedCount: number;
  };
  commercial: PlanCommercialConfig;
  commercialSummary: PlanCommercialSummary;
  onCommercialChange: (next: PlanCommercialConfig) => void;
  campaignPlanStatus?: CampaignPlanStatusResponse | null;
  onRefreshCampaignStatus?: (campaignId?: string) => void;
  studyResult: PlanningStudyResult | null;
  inCorridorFaceIds: Set<string>;
  modelControls: PlanningModelControls;
  threshold: string;
  canPlan: boolean;
  onSelectSite: (siteId: string, faceId: string) => void;
  onRemoveFace: (faceId: string) => void;
  onUpdateDigitalSpots: (faceId: string, spots: number) => void;
  onCenterOnSite: (latitude: number, longitude: number) => void;
  onSave: () => void;
  onSaveAlternative: () => void;
  onCompare: () => void;
}) {
  const router = useRouter();
  const [handoffOpen, setHandoffOpen] = useState(false);
  const [campaignName, setCampaignName] = useState(commercial.campaignName ?? '');
  const [clientOrgId, setClientOrgId] = useState(commercial.clientOrgId ?? '');
  const [holdHours, setHoldHours] = useState<48 | 72 | 120 | 168>(
    commercial.holdWindowHours ?? 72,
  );
  const [clients, setClients] = useState<BrandClientOption[]>([]);
  const [faceSchedules, setFaceSchedules] = useState<
    Record<string, { startDate: string; endDate: string }>
  >({});
  const [launching, setLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [versionBusy, setVersionBusy] = useState<string | null>(null);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [versionNotice, setVersionNotice] = useState<string | null>(null);
  const [draftExportBusy, setDraftExportBusy] = useState<string | null>(null);
  const [draftExportError, setDraftExportError] = useState<string | null>(null);
  const [draftExportNotice, setDraftExportNotice] = useState<string | null>(null);
  const [strategyNote, setStrategyNote] = useState<string>(
    draft.planning?.strategy?.summary || draft.planning?.brief?.summary || '',
  );

  useEffect(() => {
    const briefCtx = draft.planning?.strategy?.summary || draft.planning?.brief?.summary || '';
    if (briefCtx && !strategyNote) {
      setStrategyNote(briefCtx);
    }
  }, [draft.planning?.strategy?.summary, draft.planning?.brief?.summary, strategyNote]);

  useEffect(() => {
    if (commercial.holdWindowHours) {
      setHoldHours(commercial.holdWindowHours);
    }
  }, [commercial.holdWindowHours]);

  const updateCommercial = (patch: Partial<PlanCommercialConfig>) => {
    onCommercialChange({
      ...DEFAULT_COMMERCIAL_CONFIG,
      ...commercial,
      ...patch,
      version: 1,
    });
  };

  function getLineOverride(faceId: string): PlanCommercialLineOverride {
    return (
      commercial.lineOverrides?.find((o) => o.faceId === faceId) ?? {
        faceId,
      }
    );
  }

  function patchLineOverride(faceId: string, patch: Partial<PlanCommercialLineOverride>) {
    const existing = commercial.lineOverrides ?? [];
    const current = existing.find((o) => o.faceId === faceId) ?? { faceId };
    const nextRow: PlanCommercialLineOverride = { ...current, ...patch, faceId };
    const others = existing.filter((o) => o.faceId !== faceId);
    updateCommercial({ lineOverrides: [...others, nextRow] });
  }

  useEffect(() => {
    if (!handoffOpen) return;
    setLaunchError(null);
    setCampaignName((prev) => {
      if (commercial.campaignName?.trim()) return commercial.campaignName.trim();
      if (prev.trim()) return prev;
      const loc =
        draft.targetLocations?.[0]?.name ||
        shortlist[0]?.site?.city ||
        'Lagos';
      return `${loc} OOH Campaign (${draft.window.startDate})`;
    });
    if (commercial.clientOrgId) {
      setClientOrgId(commercial.clientOrgId);
    }
    void listBrandClients()
      .then((list) => {
        setClients(list);
        if (!commercial.clientOrgId && list.length === 1) {
          setClientOrgId((cur) => cur || list[0].id);
        }
      })
      .catch(() => {
        setClients([]);
      });
  }, [
    handoffOpen,
    commercial.campaignName,
    commercial.clientOrgId,
    draft.targetLocations,
    draft.window.startDate,
    shortlist,
  ]);
  const budgetAmount = parseAmount(draft.budget);
  const sameCurrencyTotal = budgetSummary.totals[draft.currency] ?? 0;
  const rackTotalsByCurrency = shortlist.reduce<Record<string, number>>((acc, item) => {
    if (item.estimate?.status === 'ready') {
      const rackVal = item.estimate.rackAmount ?? item.estimate.amount;
      acc[item.estimate.currency] = (acc[item.estimate.currency] ?? 0) + rackVal;
    }
    return acc;
  }, {});
  const sameCurrencyRack = rackTotalsByCurrency[draft.currency] ?? sameCurrencyTotal;
  const agencySavingsAmount = Math.max(0, Math.round((sameCurrencyRack - sameCurrencyTotal) * 100) / 100);
  const agencySavingsPct =
    sameCurrencyRack > 0 && agencySavingsAmount > 0
      ? Math.round((agencySavingsAmount / sameCurrencyRack) * 1000) / 10
      : 0;
  const marketDefaults = marketCommercialDefaults(draft.country);
  const showVettingField = marketDefaults.showVettingByDefault || commercial.arconVettingFee > 0;
  const knownBudget = commercialSummary.budgetAmount !== null && commercialSummary.budgetAmount > 0;
  const fitKnown = knownBudget && shortlist.length > 0 && budgetSummary.unpricedCount === 0;
  const utilizationPct =
    fitKnown && commercialSummary.againstBudgetPct !== null
      ? Math.min(100, commercialSummary.againstBudgetPct)
      : 0;
  const remaining = fitKnown ? commercialSummary.remainingBudget : null;

  const baseAudience =
    studyResult?.audience.status !== 'unavailable'
      ? studyResult?.audience.scenarios.find((s) => s.id === 'base')
      : undefined;
  const num = (v: number, digits = 0) =>
    displayNumber(v, locale, { maximumFractionDigits: digits });

  const bookableItems = shortlist.filter(
    (item) =>
      item.site &&
      item.face &&
      !item.site.isDemo &&
      !item.site.isResearchReference &&
      item.availability.status === 'available' &&
      item.estimate?.status === 'ready',
  );
  const nonBookableItems = shortlist.filter((item) => !bookableItems.includes(item));

  function exportCsv() {
    const lastDay = planningLastDay(draft.window.endDate);
    const days = planningDays(draft.window);
    const headers = [
      'Site Code',
      'Board Name',
      'City',
      'Country',
      'Catalog Type',
      'Face',
      'Format',
      'Dimensions',
      'Digital Resolution',
      'Planned Plays / Loop',
      'Flight First Day',
      'Flight Last Day (Inclusive)',
      'Flight Days',
      'Estimated Flight Cost',
      'Currency',
      'Availability',
      'Modeled OTS Plan Status',
    ];
    const rows = shortlist.map((item) => {
      const spots =
        item.site?.format === 'digital_led'
          ? (modelControls.digitalAllocations?.find((a) => a.faceId === item.ref.faceId)
              ?.advertiserSpotsPerLoop ?? 1)
          : '';
      return [
        item.site?.code ?? '',
        item.site?.name ?? '',
        item.site?.city ?? '',
        item.site?.country ?? '',
        item.site?.isDemo ? 'Demo Sample' : item.site?.isResearchReference ? 'Research Reference' : 'Partner Listed',
        item.face?.faceLabel ?? '',
        item.site?.format ?? '',
        item.face ? `${item.face.width}x${item.face.height}${item.face.units}` : '',
        item.face?.pixelWidth && item.face?.pixelHeight
          ? `${item.face.pixelWidth}x${item.face.pixelHeight}`
          : '',
        spots,
        draft.window.startDate,
        lastDay,
        days ?? '',
        item.estimate?.status === 'ready' ? item.estimate.amount : '',
        item.estimate?.status === 'ready' ? item.estimate.currency : '',
        item.availability.status,
        baseAudience
          ? `Modeled OTS (uncalibrated forecast): ${Math.round(baseAudience.modeledOtsImpressions)}`
          : 'Unassessed',
      ];
    });
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `abonten-plan-${draft.window.startDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="plan-cart">
      <section
        className="plan-budget-card"
        aria-label={t('Budget summary', 'Résumé budgétaire')}
        data-testid="stage3-budget-card"
      >
        <div className="plan-budget-top">
          <div>
            <span className="plan-budget-label">
              {t('Against Budget', 'Sur le budget')} ({budgetBasisLabel(commercialSummary.budgetBasis)})
            </span>
            <strong className="plan-budget-total">
              {formatMoney(commercialSummary.againstBudgetAmount, commercialSummary.currency, locale)}
            </strong>
          </div>
          {knownBudget && (
            <div className="plan-budget-cap">
              <span>{t('Campaign budget', 'Budget campagne')}</span>
              <strong>{formatMoney(commercialSummary.budgetAmount!, commercialSummary.currency, locale)}</strong>
            </div>
          )}
        </div>

        <div
          className={`plan-budget-bar${!fitKnown ? ' is-indeterminate' : commercialSummary.overBudget ? ' is-over' : ' is-within'}`}
          role="progressbar"
          aria-valuenow={fitKnown ? Math.round(utilizationPct) : undefined}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          {fitKnown && <div style={{ width: `${utilizationPct}%` }} />}
        </div>

        <p className="plan-budget-note">
          {shortlist.length === 0
            ? t('Add faces from Inventory or apply a recommendation in Mix.', 'Ajoutez des faces depuis l’inventaire ou appliquez une recommandation dans Mix.')
            : fitKnown
              ? commercialSummary.overBudget
                ? t(
                    `${commercialSummary.againstBudgetPct}% used — over budget by ${formatMoney(Math.abs(remaining!), commercialSummary.currency, locale)}.`,
                    `${commercialSummary.againstBudgetPct} % — dépassement de ${formatMoney(Math.abs(remaining!), commercialSummary.currency, locale)}.`,
                  )
                : t(
                    `${commercialSummary.againstBudgetPct}% used · ${formatMoney(remaining!, commercialSummary.currency, locale)} remaining.`,
                    `${commercialSummary.againstBudgetPct} % utilisés · ${formatMoney(remaining!, commercialSummary.currency, locale)} restant.`,
                  )
              : t(
                  'Estimate incomplete — demo, research, or unpriced faces cannot confirm full budget fit.',
                  'Estimation incomplète — certaines faces ne permettent pas de confirmer le budget.',
                )}
        </p>
        {commercialSummary.billedOnTopAmount > 0 && shortlist.length > 0 && (
          <p className="mt-1 text-[11px] text-muted">
            +{formatMoney(commercialSummary.billedOnTopAmount, commercialSummary.currency, locale)}{' '}
            {t('billed on top', 'facturé en sus')}
            {commercialSummary.billedOnTopLabels.length > 0
              ? ` (${commercialSummary.billedOnTopLabels.join(' + ')})`
              : ''}{' '}
            · {t('Grand total', 'Total TTC')}:{' '}
            <strong className="text-foreground">
              {formatMoney(commercialSummary.grandTotalPayable, commercialSummary.currency, locale)}
            </strong>
          </p>
        )}

        {agencySavingsAmount > 0 && (
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-xs">
            <div>
              <span className="font-bold text-success">
                {t('Agency Negotiated Value', 'Valeur négociée agence')}
              </span>
              <div className="mt-0.5 text-[11px] text-muted">
                {t('Rack rate:', 'Tarif public :')}{' '}
                <span className="line-through">
                  {formatMoney(sameCurrencyRack, draft.currency, locale)}
                </span>
              </div>
            </div>
            <div className="text-right">
              <strong className="font-extrabold text-success">
                {t('Save', 'Économie')} {formatMoney(agencySavingsAmount, draft.currency, locale)}
              </strong>
              <div className="text-[11px] font-semibold text-success">
                -{agencySavingsPct}% {t('off rack', 'vs tarif public')}
              </div>
            </div>
          </div>
        )}

        {baseAudience && shortlist.length > 0 && (
          <div className="plan-audience-wrap">
            {(shortlist.some((item) => !inCorridorFaceIds.has(item.ref.faceId)) ||
              studyResult?.audience.status === 'partial') && (
              <p className="plan-audience-scope">
                <AlertTriangle size={12} aria-hidden="true" />
                {t(
                  `Forecast covers ${shortlist.filter((item) => inCorridorFaceIds.has(item.ref.faceId)).length} of ${shortlist.length} selected faces (active corridor only).`,
                  `La prévision couvre ${shortlist.filter((item) => inCorridorFaceIds.has(item.ref.faceId)).length} des ${shortlist.length} faces (corridor actif uniquement).`,
                )}
              </p>
            )}
            <div className="plan-audience-strip">
              <div>
                <span>{t('1+ Reach', 'Portée 1+')}</span>
                <strong>{num(baseAudience.reach1Plus)}</strong>
              </div>
              <div>
                <span>{threshold}+ {t('Reach', 'Portée')}</span>
                <strong>{num(baseAudience.reachNPlus)}</strong>
              </div>
              <div>
                <span>{t('Avg Freq', 'Fréq. moy.')}</span>
                <strong>
                  {baseAudience.averageOtsFrequency != null
                    ? `${displayNumber(baseAudience.averageOtsFrequency, locale, { maximumFractionDigits: 1 })}×`
                    : '—'}
                </strong>
              </div>
              {commercialSummary.mediaCpm != null && (
                <div>
                  <span>{t('Media CPM', 'CPM Média')}</span>
                  <strong>{formatMoney(commercialSummary.mediaCpm, commercialSummary.currency, locale)}</strong>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {shortlist.length > 0 && (
        <section
          className="rounded-xl border border-border bg-surface-2 p-3 space-y-2.5"
          aria-label={t('Partner holds before client sign-off', 'Options partenaires avant validation client')}
          data-testid="stage3-holds-panel"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Clock size={13} className="text-warning" aria-hidden="true" />
              {t('1. Partner Holds (Before Sending)', '1. Options partenaires (avant envoi)')}
            </span>
            <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-[10px] font-semibold text-muted">
              {campaignPlanStatus
                ? `${campaignPlanStatus.holds.heldCount + campaignPlanStatus.holds.confirmedCount}/${campaignPlanStatus.holds.totalLines} ${t('held', 'en option')}${
                    campaignPlanStatus.holds.requestedCount > 0
                      ? ` · ${campaignPlanStatus.holds.requestedCount} ${t('requested', 'demandées')}`
                      : ''
                  }`
                : `${bookableItems.length}/${shortlist.length} ${t('bookable', 'réservables')}`}
            </span>
          </div>

          {campaignPlanStatus?.holds.earliestHoldExpiresAt ? (
            <div
              className="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] font-semibold text-warning"
              data-testid="stage3-hold-deadline-banner"
            >
              {t(
                `Approve by ${new Date(campaignPlanStatus.holds.earliestHoldExpiresAt).toISOString().slice(0, 16).replace('T', ' ')} UTC or holds lapse`,
                `Approuver avant ${new Date(campaignPlanStatus.holds.earliestHoldExpiresAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
              )}
            </div>
          ) : (
            <p className="text-[11px] text-muted">
              {t(
                'Request partner inventory holds before sending the schedule to your client so dates stay locked while they approve.',
                'Demandez les options partenaires avant d’envoyer le plan au client pour sécuriser les dates.',
              )}
            </p>
          )}

          {campaignPlanStatus && campaignPlanStatus.lines.length > 0 && (
            <ul className="space-y-1 text-[11px]" data-testid="stage3-live-hold-lines">
              {campaignPlanStatus.lines.map((line) => (
                <li
                  key={line.bookingId}
                  className="flex items-center justify-between gap-2 rounded-md border border-border bg-surface px-2 py-1"
                >
                  <div className="min-w-0">
                    <span className="block truncate font-medium text-foreground">
                      {line.siteName} · {t('Face', 'Face')} {line.faceLabel}
                    </span>
                    <span className="block truncate text-[10px] text-muted">
                      {line.vendorName}
                      {line.holdExpiresAt
                        ? ` · ${t('Expires', 'Expire')} ${new Date(line.holdExpiresAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`
                        : ''}
                      {line.pendingExtensionHours
                        ? ` · ${t(
                            `Extension requested (+${line.pendingExtensionHours >= 120 ? `${line.pendingExtensionHours / 24}d` : `${line.pendingExtensionHours}h`})`,
                            `Prolongation demandée (+${line.pendingExtensionHours}h)`,
                          )}`
                        : ''}
                    </span>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                      line.effectiveHoldStatus === 'confirmed' || line.effectiveHoldStatus === 'held'
                        ? 'border-success/40 bg-success/10 text-success'
                        : line.effectiveHoldStatus === 'lapsed'
                          ? 'border-error/40 bg-error/10 text-error'
                          : 'border-warning/40 bg-warning/10 text-warning'
                    }`}
                  >
                    {line.effectiveHoldStatus}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1" role="radiogroup" aria-label={t('Hold window', 'Durée d’option')}>
              {PLAN_HOLD_WINDOWS_HOURS.map((hrs) => {
                const active = (commercial.holdWindowHours ?? 72) === hrs;
                const label = hrs >= 120 ? `${hrs / 24}d` : `${hrs}h`;
                return (
                  <button
                    key={hrs}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    data-testid={`hold-window-${label}`}
                    onClick={() => {
                      setHoldHours(hrs);
                      updateCommercial({ holdWindowHours: hrs });
                    }}
                    className={`rounded-md border px-2 py-1 text-[11px] font-semibold ${
                      active
                        ? 'border-primary bg-primary/15 text-foreground'
                        : 'border-border bg-surface text-muted hover:text-foreground'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="flex items-center gap-1.5">
              {campaignPlanStatus && (
                <button
                  type="button"
                  disabled={versionBusy === 'extend'}
                  data-testid="extend-holds-btn"
                  onClick={() => {
                    void (async () => {
                      setVersionBusy('extend');
                      setVersionError(null);
                      try {
                        await extendCampaignHolds(
                          orgId,
                          campaignPlanStatus.campaignId,
                          commercial.holdWindowHours ?? 72,
                        );
                        setVersionNotice(
                          t(
                            'Hold extension requested — partner notified to accept or decline.',
                            'Prolongation demandée — le partenaire a été notifié.',
                          ),
                        );
                        onRefreshCampaignStatus?.(campaignPlanStatus.campaignId);
                      } catch (err) {
                        setVersionError(
                          err instanceof Error ? err.message : t('Could not request extension.', 'Échec de demande.'),
                        );
                      } finally {
                        setVersionBusy(null);
                      }
                    })();
                  }}
                  className="rounded-md border border-border bg-surface px-2.5 py-1 text-[11px] font-semibold text-foreground hover:border-primary disabled:opacity-50"
                >
                  {versionBusy === 'extend'
                    ? t('Requesting…', 'Envoi…')
                    : t('Request Extension', 'Demander prolongation')}
                </button>
              )}
              <button
                type="button"
                data-testid="request-partner-holds-btn"
                className="rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
                disabled={bookableItems.length === 0}
                onClick={() => setHandoffOpen(true)}
              >
                {campaignPlanStatus
                  ? t('New Hold Request', 'Nouvelle option')
                  : t('Request Partner Holds', 'Demander options')}
              </button>
            </div>
          </div>
        </section>
      )}

      {shortlist.length > 0 && (
        <section
          className="rounded-xl border border-border bg-surface-2 p-3 space-y-2.5"
          aria-label={t('Commercial cost build-up', 'Décomposition commerciale')}
          data-testid="stage3-commercial-buildup"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <ShieldCheck size={13} className="text-primary" aria-hidden="true" />
              {t('2. Commercial Cost Build-up', '2. Décomposition commerciale')}
            </span>
          </div>

          <div
            className="grid grid-cols-2 gap-1.5"
            role="radiogroup"
            aria-label={t('Commercial model', 'Modèle commercial')}
          >
            <button
              type="button"
              role="radio"
              aria-checked={commercial.commercialModel === 'transparent_fee'}
              data-testid="commercial-model-transparent"
              onClick={() => updateCommercial({ commercialModel: 'transparent_fee' })}
              className={`rounded-lg border px-2 py-1.5 text-left text-[11px] ${
                commercial.commercialModel === 'transparent_fee'
                  ? 'border-primary bg-primary/15 text-foreground font-semibold'
                  : 'border-border bg-surface text-muted hover:text-foreground'
              }`}
            >
              <div>{t('Transparent Fee', 'Honoraires transparents')}</div>
              <small className="block text-[10px] font-normal text-muted">
                {t('Net media + fee % · 0% markup', 'Média net + honoraires %')}
              </small>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={commercial.commercialModel === 'principal_margin'}
              data-testid="commercial-model-principal"
              onClick={() => updateCommercial({ commercialModel: 'principal_margin' })}
              className={`rounded-lg border px-2 py-1.5 text-left text-[11px] ${
                commercial.commercialModel === 'principal_margin'
                  ? 'border-primary bg-primary/15 text-foreground font-semibold'
                  : 'border-border bg-surface text-muted hover:text-foreground'
              }`}
            >
              <div>{t('Principal Margin', 'Marge mandataire')}</div>
              <small className="block text-[10px] font-normal text-muted">
                {t('Client rate · 0% agency fee', 'Tarif client · 0 % honoraires')}
              </small>
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {commercial.commercialModel === 'transparent_fee' && (
              <label className="block space-y-0.5">
                <span className="text-[10px] font-semibold uppercase text-muted">
                  {t('Agency Fee %', 'Honoraires %')}
                </span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.5}
                  value={commercial.agencyFeePct}
                  onChange={(e) =>
                    updateCommercial({ agencyFeePct: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground"
                />
              </label>
            )}
            <label className="block space-y-0.5">
              <span className="text-[10px] font-semibold uppercase text-muted">
                {marketDefaults.taxLabel} %
              </span>
              <input
                type="number"
                min={0}
                max={100}
                step={0.25}
                value={commercial.vatPct}
                onChange={(e) =>
                  updateCommercial({
                    vatPct: Math.max(0, Number(e.target.value) || 0),
                    vatCustomized: true,
                  })
                }
                className="w-full rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground"
              />
            </label>
            {showVettingField && (
              <label className="block space-y-0.5">
                <span className="text-[10px] font-semibold uppercase text-muted">
                  {marketDefaults.vettingLabel}
                </span>
                <input
                  type="number"
                  min={0}
                  step={50000}
                  value={commercial.arconVettingFee}
                  onChange={(e) =>
                    updateCommercial({ arconVettingFee: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full rounded-md border border-border bg-surface px-2 py-1 text-xs text-foreground"
                />
              </label>
            )}
          </div>

          <dl className="space-y-1 border-t border-border pt-2 text-xs">
            <div className="flex justify-between text-muted">
              <dt>{t('Media Subtotal', 'Sous-total Média')}</dt>
              <dd className="font-medium text-foreground">
                {formatMoney(commercialSummary.mediaSubtotal, commercialSummary.currency, locale)}
              </dd>
            </div>
            <div className="flex justify-between text-muted">
              <dt>{t('Production & Installation', 'Production & Pose')}</dt>
              <dd className="font-medium text-foreground">
                {formatMoney(commercialSummary.productionSubtotal, commercialSummary.currency, locale)}
              </dd>
            </div>
            {commercialSummary.arconVettingFee > 0 && (
              <div className="flex justify-between text-muted">
                <dt>{marketDefaults.vettingLabel}</dt>
                <dd className="font-medium text-foreground">
                  {formatMoney(commercialSummary.arconVettingFee, commercialSummary.currency, locale)}
                </dd>
              </div>
            )}
            {commercialSummary.permitPassThroughSubtotal > 0 && (
              <div className="flex justify-between text-muted">
                <dt>{marketDefaults.permitLabel} ({t('pass-through', 'refacturé')})</dt>
                <dd className="font-medium text-foreground">
                  {formatMoney(commercialSummary.permitPassThroughSubtotal, commercialSummary.currency, locale)}
                </dd>
              </div>
            )}
            {commercialSummary.commercialModel === 'transparent_fee' && (
              <div className="flex justify-between text-muted">
                <dt>
                  {t('Agency Fee', 'Honoraires agence')} ({commercialSummary.effectiveAgencyFeePct}%)
                </dt>
                <dd className="font-medium text-foreground">
                  {formatMoney(commercialSummary.agencyFee, commercialSummary.currency, locale)}
                </dd>
              </div>
            )}
            <div className="flex justify-between text-muted">
              <dt>
                {marketDefaults.taxLabel} ({commercialSummary.vatPct}%)
              </dt>
              <dd className="font-medium text-foreground">
                {formatMoney(commercialSummary.vatAmount, commercialSummary.currency, locale)}
              </dd>
            </div>
            <div className="flex justify-between border-t border-border pt-1.5 text-sm font-bold text-foreground">
              <dt>{t('Grand Total Payable', 'Total TTC Client')}</dt>
              <dd>{formatMoney(commercialSummary.grandTotalPayable, commercialSummary.currency, locale)}</dd>
            </div>
          </dl>

          {commercialSummary.commercialModel === 'principal_margin' && (
            <div className="rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-[11px]">
              <div className="flex items-center gap-1 font-semibold text-warning">
                <Lock size={11} aria-hidden="true" />
                {t('Agency Internal Only (Never Sent to Client)', 'Interne agence uniquement (jamais envoyé au client)')}
              </div>
              <div className="mt-1 flex justify-between text-muted">
                <span>{t('Agency Buy Subtotal', 'Coût d’achat agence')}</span>
                <strong className="text-foreground">
                  {formatMoney(commercialSummary.agencyBuySubtotal, commercialSummary.currency, locale)}
                </strong>
              </div>
              <div className="flex justify-between text-muted">
                <span>{t('Principal Margin', 'Marge brute')}</span>
                <strong className="text-success">
                  {formatMoney(commercialSummary.agencyMarginSubtotal, commercialSummary.currency, locale)}{' '}
                  ({commercialSummary.agencyMarginPct}%)
                </strong>
              </div>
            </div>
          )}
        </section>
      )}

      {shortlist.length > 0 && (
        <section
          className="rounded-xl border border-primary/35 bg-surface-2 p-3 space-y-2.5"
          aria-label={t('Shareable Buying Intention & Strategy Pack', 'Dossier de stratégie et d’intention d’achat')}
          data-testid="stage3-draft-strategy-pack"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              {t('Shareable Strategy & Buying Intention Pack', 'Dossier stratégie & intention d’achat')}
            </span>
            <span className="rounded-full border border-warning/40 bg-warning/10 px-2 py-0.5 text-[10px] font-semibold text-warning">
              {t('Indicative · Ready now', 'Indicatif · Prêt')}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-muted">
            {t(
              'Extract a client-ready deck or schedule right now to share your buying intention, corridors, audience KPIs, and commercial build-up — even before partner holds are placed.',
              'Exportez immédiatement une présentation ou un plan client montrant votre intention d’achat, corridors, KPI d’audience et budget — même avant les options partenaires.',
            )}
          </p>
          <label className="block space-y-1">
            <span className="text-[10px] font-semibold uppercase tracking-wide text-muted">
              {t('Buying intention & strategy rationale (included on Slide 1)', 'Intention d’achat & stratégie (inclus en Slide 1)')}
            </span>
            <textarea
              rows={2}
              value={strategyNote}
              onChange={(e) => setStrategyNote(e.target.value)}
              placeholder={t(
                'e.g. High-impact Victoria Island & Lekki commuter burst targeting 18+ urban adults with 4+ weekly frequency.',
                'ex. Dispositif Victoria Island & Lekki ciblant les adultes 18+ avec répétition 4+.',
              )}
              data-testid="draft-strategy-rationale-input"
              className="w-full rounded-md border border-border bg-surface px-2.5 py-1.5 text-[11px] text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            />
          </label>
          {draftExportError && (
            <div role="alert" className="rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[11px] text-error">
              {draftExportError}
            </div>
          )}
          {draftExportNotice && (
            <div role="status" className="rounded-md border border-success/40 bg-success/10 px-2.5 py-1.5 text-[11px] text-success">
              {draftExportNotice}
            </div>
          )}
          <div className="flex flex-wrap gap-1.5">
            {(() => {
              const buildPayload = (): WorkingDraftExportPayload => {
                const selectedClient = clients.find((c) => c.id === (commercial.clientOrgId || clientOrgId));
                const audiencePayload: PlanVersionAudienceSnapshot | null = baseAudience
                  ? {
                      targetDescription: draft.audiencePlan?.targetAudience || 'Target audience',
                      modeledOts: baseAudience.modeledOtsImpressions,
                      reach1Plus: baseAudience.reach1Plus,
                      reachNPlus: baseAudience.reachNPlus,
                      targetThreshold: Number(threshold) || 4,
                      avgFrequency: baseAudience.averageOtsFrequency,
                      localCoverage1PlusPct: studyResult?.composite.localCoverage1PlusPct ?? null,
                      localCoverageNPlusPct: studyResult?.composite.localCoverageNPlusPct ?? null,
                      feederReach1Plus: studyResult?.composite.feederReach1Plus ?? null,
                      corridorCeiling1PlusPct:
                        studyResult?.composite.corridorCeiling?.localReach1PlusPct ?? null,
                      distribution: baseAudience.distribution,
                      mixComparison: studyResult?.composite
                        ? {
                            frontier: (studyResult.composite.frontier ?? []).map((pt) => ({
                              cost: pt.cost,
                              faceCount: pt.faceIds.length,
                              reach1Plus: pt.reach1Plus,
                              reachNPlus: pt.reachNPlus ?? null,
                            })),
                            efficientMix: studyResult.composite.frontierKnee
                              ? {
                                  cost: studyResult.composite.frontierKnee.cost,
                                  faceCount: studyResult.composite.frontierKnee.faceCount,
                                  reach1Plus: studyResult.composite.frontierKnee.reach1Plus,
                                  reachNPlus: studyResult.composite.frontierKnee.reachNPlus ?? null,
                                  spendSavedPct: studyResult.composite.frontierKnee.spendSavedPct,
                                  reachCapturePct: studyResult.composite.frontierKnee.objectiveCapturePct,
                                }
                              : null,
                            maxReachMix:
                              studyResult.composite.totalCost > 0 &&
                              (studyResult.composite.totalReach1Plus ?? 0) > 0
                                ? {
                                    cost: studyResult.composite.totalCost,
                                    faceCount: studyResult.composite.selectedFaceIds.length,
                                    reach1Plus: studyResult.composite.totalReach1Plus ?? 0,
                                    reachNPlus: studyResult.composite.totalReachNPlus ?? null,
                                  }
                                : null,
                          }
                        : null,
                    }
                  : null;
                return {
                  campaignName:
                    commercial.campaignName?.trim() ||
                    campaignName.trim() ||
                    `${selectedClient?.name ?? 'Client'} OOH Buying Intention`,
                  clientName: selectedClient?.name ?? null,
                  clientOrgId: commercial.clientOrgId || clientOrgId || null,
                  strategySummary:
                    strategyNote.trim() ||
                    draft.planning?.strategy?.summary ||
                    draft.planning?.brief?.summary ||
                    null,
                  countryCode: draft.country || 'NG',
                  currency: draft.currency || 'NGN',
                  flightStart: draft.window.startDate || null,
                  flightEnd: draft.window.endDate || null,
                  budget: parseAmount(draft.budget),
                  commercial,
                  audience: audiencePayload,
                  faces: shortlist.map((item) => ({
                    siteId: item.ref.siteId,
                    faceId: item.ref.faceId,
                    startDate: draft.window.startDate || null,
                    endDate: draft.window.endDate || null,
                    indicativeMediaCost:
                      item.estimate?.status === 'ready' ? item.estimate.amount : null,
                  })),
                };
              };

              const runExport = async (
                key: 'pptx' | 'xlsx_client' | 'xlsx_agency' | 'svg',
                label: string,
                fn: (payload: WorkingDraftExportPayload) => Promise<void>,
              ) => {
                setDraftExportBusy(key);
                setDraftExportError(null);
                setDraftExportNotice(null);
                try {
                  await fn(buildPayload());
                  setDraftExportNotice(t(`Downloaded ${label}.`, `${label} téléchargé.`));
                } catch (err) {
                  setDraftExportError(
                    err instanceof Error ? err.message : t('Export failed.', 'Échec export.'),
                  );
                } finally {
                  setDraftExportBusy(null);
                }
              };

              return (
                <>
                  <button
                    type="button"
                    disabled={draftExportBusy !== null}
                    data-testid="export-draft-pptx-btn"
                    onClick={() =>
                      void runExport(
                        'pptx',
                        'Buying Intention & Strategy Pack (.pptx)',
                        (p) => downloadDraftPitchDeckPptx(p, orgId),
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
                  >
                    <Download size={11} aria-hidden="true" />
                    {draftExportBusy === 'pptx'
                      ? t('Building deck…', 'Génération…')
                      : t('Strategy Deck (.pptx)', 'Présentation Stratégie (.pptx)')}
                  </button>
                  <button
                    type="button"
                    disabled={draftExportBusy !== null}
                    data-testid="export-draft-xlsx-client-btn"
                    onClick={() =>
                      void runExport(
                        'xlsx_client',
                        'Client Media Schedule (.xlsx)',
                        (p) => downloadDraftScheduleXlsx(p, 'client', orgId),
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-1.5 text-[11px] font-semibold text-foreground hover:border-primary disabled:opacity-50"
                  >
                    <Download size={11} aria-hidden="true" />
                    {draftExportBusy === 'xlsx_client'
                      ? t('Building…', 'Génération…')
                      : t('Client Schedule (.xlsx)', 'Plan Client (.xlsx)')}
                  </button>
                  {studyResult?.composite && (
                    <button
                      type="button"
                      disabled={draftExportBusy !== null}
                      data-testid="export-draft-svg-btn"
                      onClick={() =>
                        void runExport(
                          'svg',
                          'Cost vs. Reach Chart (.svg)',
                          (p) => downloadDraftCostReachChartSvg(p, orgId),
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2.5 py-1.5 text-[11px] font-semibold text-foreground hover:border-primary disabled:opacity-50"
                    >
                      <Download size={11} aria-hidden="true" />
                      {t('Cost vs. Reach (.svg)', 'Coût / Couverture (.svg)')}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={draftExportBusy !== null}
                    data-testid="export-draft-xlsx-agency-btn"
                    onClick={() =>
                      void runExport(
                        'xlsx_agency',
                        'Agency Internal Schedule (.xlsx)',
                        (p) => downloadDraftScheduleXlsx(p, 'agency', orgId),
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-1.5 text-[10px] font-semibold text-warning hover:border-warning disabled:opacity-50"
                  >
                    <Lock size={10} aria-hidden="true" />
                    {t('Agency Internal (.xlsx)', 'Interne Agence (.xlsx)')}
                  </button>
                </>
              );
            })()}
          </div>
        </section>
      )}

      {campaignPlanStatus && (
        <section
          className="rounded-xl border border-border bg-surface-2 p-3 space-y-2.5"
          aria-label={t('Version snapshots and client sign-off', 'Versions et validation client')}
          data-testid="stage3-versions-panel"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              {t('3. Versioned Snapshots & Client Sign-off', '3. Versions & Validation client')}
            </span>
            {campaignPlanStatus.versions[0] && (
              <span className="rounded-full border border-border bg-surface px-2 py-0.5 text-[10px] font-semibold text-foreground">
                v{campaignPlanStatus.versions[0].versionNumber} · {campaignPlanStatus.versions[0].status}
              </span>
            )}
          </div>

          {versionError && (
            <div role="alert" className="rounded-md border border-error/40 bg-error/10 px-2.5 py-1.5 text-[11px] text-error">
              {versionError}
            </div>
          )}
          {versionNotice && (
            <div role="status" className="rounded-md border border-success/40 bg-success/10 px-2.5 py-1.5 text-[11px] text-success">
              {versionNotice}
            </div>
          )}

          {campaignPlanStatus.versions.length > 0 && (
            <ul className="space-y-1.5 text-[11px]">
              {campaignPlanStatus.versions.slice(0, 4).map((ver) => (
                <li
                  key={ver.id}
                  className="space-y-1.5 rounded-md border border-border bg-surface px-2.5 py-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <strong className="text-foreground">v{ver.versionNumber}</strong>{' '}
                      <span className="text-muted">
                        · {formatMoney(ver.grandTotalPayable, ver.currency, locale)} · {ver.lineCount}{' '}
                        {t('lines', 'lignes')}
                      </span>
                    </div>
                    <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[10px] font-semibold uppercase text-foreground">
                      {ver.status}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      data-testid={`export-xlsx-client-v${ver.versionNumber}`}
                      onClick={() => {
                        void downloadPlanScheduleXlsx(ver.id, 'client', orgId).catch((err) =>
                          setVersionError(
                            err instanceof Error ? err.message : t('Export failed.', 'Échec export.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-2 py-0.5 text-[10px] font-semibold text-foreground hover:border-primary"
                    >
                      <Download size={10} aria-hidden="true" />
                      {t('Client Schedule (.xlsx)', 'Plan Client (.xlsx)')}
                    </button>
                    <button
                      type="button"
                      data-testid={`export-pptx-v${ver.versionNumber}`}
                      onClick={() => {
                        void downloadPlanPitchDeckPptx(ver.id, orgId).catch((err) =>
                          setVersionError(
                            err instanceof Error ? err.message : t('Export failed.', 'Échec export.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-2 py-0.5 text-[10px] font-semibold text-foreground hover:border-primary"
                    >
                      <Download size={10} aria-hidden="true" />
                      {t('Pitch Pack (.pptx)', 'Présentation (.pptx)')}
                    </button>
                    <button
                      type="button"
                      data-testid={`export-chart-svg-v${ver.versionNumber}`}
                      onClick={() => {
                        void downloadPlanCostReachChartSvg(ver.id, orgId).catch((err) =>
                          setVersionError(
                            err instanceof Error ? err.message : t('Export failed.', 'Échec export.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-2 py-0.5 text-[10px] font-semibold text-foreground hover:border-primary"
                    >
                      <Download size={10} aria-hidden="true" />
                      {t('Cost vs. Reach (.svg)', 'Coût vs Portée (.svg)')}
                    </button>
                    <button
                      type="button"
                      data-testid={`export-xlsx-agency-v${ver.versionNumber}`}
                      onClick={() => {
                        void downloadPlanScheduleXlsx(ver.id, 'agency', orgId).catch((err) =>
                          setVersionError(
                            err instanceof Error ? err.message : t('Export failed.', 'Échec export.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1 rounded border border-warning/40 bg-warning/10 px-2 py-0.5 text-[10px] font-semibold text-warning hover:border-warning"
                    >
                      <Lock size={10} aria-hidden="true" />
                      {t('Agency Internal (.xlsx)', 'Interne Agence (.xlsx)')}
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              disabled={versionBusy !== null}
              data-testid="lock-version-btn"
              onClick={() => {
                void (async () => {
                  setVersionBusy('lock');
                  setVersionError(null);
                  setVersionNotice(null);
                  try {
                    const audiencePayload: PlanVersionAudienceSnapshot | null = baseAudience
                      ? {
                          targetDescription: draft.audiencePlan?.targetAudience || 'Target audience',
                          modeledOts: baseAudience.modeledOtsImpressions,
                          reach1Plus: baseAudience.reach1Plus,
                          reachNPlus: baseAudience.reachNPlus,
                          targetThreshold: Number(threshold) || 4,
                          avgFrequency: baseAudience.averageOtsFrequency,
                          localCoverage1PlusPct: studyResult?.composite.localCoverage1PlusPct ?? null,
                          localCoverageNPlusPct: studyResult?.composite.localCoverageNPlusPct ?? null,
                          feederReach1Plus: studyResult?.composite.feederReach1Plus ?? null,
                          corridorCeiling1PlusPct:
                            studyResult?.composite.corridorCeiling?.localReach1PlusPct ?? null,
                          distribution: baseAudience.distribution,
                          mixComparison: studyResult?.composite
                            ? {
                                frontier: (studyResult.composite.frontier ?? []).map((pt) => ({
                                  cost: pt.cost,
                                  faceCount: pt.faceIds.length,
                                  reach1Plus: pt.reach1Plus,
                                  reachNPlus: pt.reachNPlus ?? null,
                                })),
                                efficientMix: studyResult.composite.frontierKnee
                                  ? {
                                      cost: studyResult.composite.frontierKnee.cost,
                                      faceCount: studyResult.composite.frontierKnee.faceCount,
                                      reach1Plus: studyResult.composite.frontierKnee.reach1Plus,
                                      reachNPlus:
                                        studyResult.composite.frontierKnee.reachNPlus ?? null,
                                      spendSavedPct:
                                        studyResult.composite.frontierKnee.spendSavedPct,
                                      reachCapturePct:
                                        studyResult.composite.frontierKnee.objectiveCapturePct,
                                    }
                                  : null,
                                maxReachMix:
                                  studyResult.composite.totalCost > 0 &&
                                  (studyResult.composite.totalReach1Plus ?? 0) > 0
                                    ? {
                                        cost: studyResult.composite.totalCost,
                                        faceCount: studyResult.composite.selectedFaceIds.length,
                                        reach1Plus: studyResult.composite.totalReach1Plus ?? 0,
                                        reachNPlus: studyResult.composite.totalReachNPlus ?? null,
                                      }
                                    : null,
                              }
                            : null,
                        }
                      : null;
                    const locked = await lockPlanVersion(orgId, campaignPlanStatus.campaignId, {
                      sourceDraftId: sourceDraftId ?? null,
                      countryCode: draft.country || 'NG',
                      commercial,
                      audience: audiencePayload,
                      draftContext: {
                        audiencePlan: draft.audiencePlan ?? null,
                        modelControls: modelControls ?? null,
                        fitPreferences: draft.fitPreferences ?? null,
                        targetLocations: draft.targetLocations ?? null,
                      },
                    });
                    setVersionNotice(
                      t(`Locked immutable snapshot v${locked.versionNumber}.`, `Version v${locked.versionNumber} verrouillée.`),
                    );
                    onRefreshCampaignStatus?.(campaignPlanStatus.campaignId);
                  } catch (err) {
                    setVersionError(
                      err instanceof Error ? err.message : t('Could not lock version.', 'Échec verrouillage.'),
                    );
                  } finally {
                    setVersionBusy(null);
                  }
                })();
              }}
              className="flex-1 rounded-md border border-border bg-surface px-2.5 py-1.5 text-[11px] font-semibold text-foreground hover:border-primary disabled:opacity-50"
            >
              {versionBusy === 'lock'
                ? t('Locking…', 'Verrouillage…')
                : t(
                    `Lock Version v${(campaignPlanStatus.versions[0]?.versionNumber ?? 0) + 1}`,
                    `Verrouiller v${(campaignPlanStatus.versions[0]?.versionNumber ?? 0) + 1}`,
                  )}
            </button>

            {campaignPlanStatus.versions[0]?.status === 'locked' && (
              <button
                type="button"
                disabled={versionBusy !== null}
                data-testid="send-version-client-btn"
                onClick={() => {
                  const latest = campaignPlanStatus.versions[0];
                  void (async () => {
                    setVersionBusy('send');
                    setVersionError(null);
                    setVersionNotice(null);
                    try {
                      await sendPlanVersionToClient(orgId, latest.id);
                      setVersionNotice(
                        t(
                          `Sent v${latest.versionNumber} to ${latest.clientName || 'client'} for approval.`,
                          `v${latest.versionNumber} envoyé au client pour validation.`,
                        ),
                      );
                      onRefreshCampaignStatus?.(campaignPlanStatus.campaignId);
                    } catch (err) {
                      setVersionError(
                        err instanceof Error ? err.message : t('Could not send version.', 'Échec d’envoi.'),
                      );
                    } finally {
                      setVersionBusy(null);
                    }
                  })();
                }}
                className="flex-1 rounded-md bg-primary px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
              >
                {versionBusy === 'send'
                  ? t('Sending…', 'Envoi…')
                  : t(
                      `Send v${campaignPlanStatus.versions[0].versionNumber} to Client`,
                      `Envoyer v${campaignPlanStatus.versions[0].versionNumber} au client`,
                    )}
              </button>
            )}

            {campaignPlanStatus.versions[0]?.status === 'approved' && (
              <button
                type="button"
                disabled={versionBusy !== null}
                data-testid="confirm-approved-version-btn"
                onClick={() => {
                  const latest = campaignPlanStatus.versions[0];
                  void (async () => {
                    setVersionBusy('confirm');
                    setVersionError(null);
                    setVersionNotice(null);
                    try {
                      await confirmApprovedPlanVersion(orgId, latest.id);
                      setVersionNotice(
                        t(
                          `Confirmed exact client-approved v${latest.versionNumber} bookings!`,
                          `Réservations exactes de v${latest.versionNumber} confirmées !`,
                        ),
                      );
                      onRefreshCampaignStatus?.(campaignPlanStatus.campaignId);
                    } catch (err) {
                      setVersionError(
                        err instanceof Error ? err.message : t('Could not confirm bookings.', 'Échec confirmation.'),
                      );
                    } finally {
                      setVersionBusy(null);
                    }
                  })();
                }}
                className="flex-1 rounded-md bg-success px-2.5 py-1.5 text-[11px] font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {versionBusy === 'confirm'
                  ? t('Confirming…', 'Confirmation…')
                  : t(
                      `Confirm Approved v${campaignPlanStatus.versions[0].versionNumber}`,
                      `Confirmer v${campaignPlanStatus.versions[0].versionNumber}`,
                    )}
              </button>
            )}
          </div>
        </section>
      )}

      {shortlist.length === 0 ? (
        <div className="plan-empty">
          <p>{t('Your media plan is empty.', 'Votre plan média est vide.')}</p>
          <small>
            {t(
              'Select faces on the map, add them from Inventory, or run Abonten Models to generate an ACS recommended mix.',
              'Sélectionnez des faces sur la carte ou lancez les modèles Abonten pour obtenir un mix recommandé.',
            )}
          </small>
        </div>
      ) : (
        <ul className="plan-face-list">
          {shortlist.map((item) => {
            const site = item.site;
            const face = item.face;
            const isDigital = site?.format === 'digital_led' && Boolean(face?.spotsPerLoop);
            const spots =
              modelControls.digitalAllocations?.find((a) => a.faceId === item.ref.faceId)
                ?.advertiserSpotsPerLoop ?? 1;
            const outsideCorridor = !inCorridorFaceIds.has(item.ref.faceId);
            const studyFace = studyResult?.faces.find((f) => f.faceId === item.ref.faceId);
            const hasProfile = Boolean(face?.planningProfile);

            return (
              <li key={item.ref.faceId} className="plan-face-item">
                <div className="plan-face-head">
                  <button
                    type="button"
                    className="plan-face-name"
                    onClick={() => onSelectSite(item.ref.siteId, item.ref.faceId)}
                  >
                    <strong>
                      {site?.name ?? t('Loading board…', 'Chargement…')} ·{' '}
                      {t('Face', 'Face')} {face?.faceLabel ?? '—'}
                    </strong>
                    <small>
                      {site ? prettyFormat(site.format, locale) : ''}
                      {face ? ` · ${face.width}×${face.height}${face.units}` : ''}
                      {site?.city ? ` · ${site.city}` : ''}
                    </small>
                  </button>
                  <button
                    type="button"
                    className="journey-icon"
                    aria-label={t('Remove face', 'Retirer la face')}
                    onClick={() => onRemoveFace(item.ref.faceId)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>

                <div className="plan-face-meta">
                  <strong className="plan-face-cost">
                    {item.estimate?.status === 'ready'
                      ? formatMoney(item.estimate.amount, item.estimate.currency, locale)
                      : t('Price unconfirmed', 'Prix non confirmé')}
                  </strong>
                  <span className={`availability-dot is-${item.availability.status}`}>
                    {item.availability.status === 'available'
                      ? t('Available', 'Disponible')
                      : item.availability.status === 'unavailable'
                        ? t('Unavailable', 'Indisponible')
                        : t('Unchecked', 'À vérifier')}
                  </span>
                  {site?.isDemo && <span className="buyer-badge is-muted">{t('Demo', 'Démo')}</span>}
                  {site?.isResearchReference && (
                    <span className="buyer-badge is-muted">{t('Research', 'Recherche')}</span>
                  )}
                  {!hasProfile && face && (
                    <span className="buyer-badge is-warn">
                      {t('No viewing profile', 'Visibilité manquante')}
                    </span>
                  )}
                </div>

                {isDigital && face?.spotsPerLoop && (
                  <div className="plan-digital-control">
                    <div>
                      <span>{t('Spots per loop', 'Passages par boucle')}</span>
                      <small>
                        {face.spotLengthSeconds}s {t('spots', 'spots')} · {face.loopLengthSeconds}s{' '}
                        {t('loop', 'boucle')} ({t('max', 'max')} {face.spotsPerLoop})
                        {spots > 1 ? ` · ${t('Quote required for extra spots', 'Devis requis')}` : ''}
                      </small>
                    </div>
                    <div className="stepper-group">
                      <button
                        type="button"
                        aria-label={t('Decrease spots per loop', 'Réduire les passages')}
                        disabled={spots <= 1}
                        onClick={() => onUpdateDigitalSpots(item.ref.faceId, Math.max(1, spots - 1))}
                      >
                        <Minus size={13} />
                      </button>
                      <span>{spots}</span>
                      <button
                        type="button"
                        aria-label={t('Increase spots per loop', 'Augmenter les passages')}
                        disabled={spots >= face.spotsPerLoop}
                        onClick={() =>
                          onUpdateDigitalSpots(
                            item.ref.faceId,
                            Math.min(face.spotsPerLoop!, spots + 1),
                          )
                        }
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                )}

                {outsideCorridor && site && (
                  <div className="plan-outside-corridor">
                    <span>
                      <MapPin size={12} aria-hidden="true" />
                      {t('Outside active study corridor', 'Hors corridor d’étude actif')}
                    </span>
                    <button
                      type="button"
                      className="journey-text-button text-primary"
                      onClick={() => onCenterOnSite(site.latitude, site.longitude)}
                    >
                      {t('Analyze corridor', 'Analyser ce corridor')}
                    </button>
                  </div>
                )}

                {studyFace && (() => {
                  const peak = studyFace.peakTier;
                  const peakPeriod = peak
                    ? studyFace.periods.find((p) => p.daypartId === peak.daypartId)
                    : studyFace.periods.find((p) => p.directionalDemand != null) ?? studyFace.periods[0];
                  if (!peakPeriod || peakPeriod.directionalDemand == null) return null;
                  const tierLabel = peak?.tier
                    ? ({
                        prime: t('Prime', 'Prime'),
                        strong: t('Strong', 'Fort'),
                        selective: t('Selective', 'Sélectif'),
                        watch: t('Watch', 'À surveiller'),
                      }[peak.tier] ?? peak.tier)
                    : null;
                  const dpShort = peak?.daypartId
                    ? (locale === 'fr'
                        ? peak.daypartId
                            .replace('weekday_', 'Sem. ')
                            .replace('weekend_', 'WE ')
                            .replace('morning', 'Mat.')
                            .replace('afternoon', 'AM')
                            .replace('evening', 'Soir')
                            .replace('night', 'Nuit')
                        : peak.daypartId
                            .replace('weekday_', 'Wk ')
                            .replace('weekend_', 'Wknd ')
                            .replace('morning', 'AM')
                            .replace('afternoon', 'PM')
                            .replace('evening', 'Eve')
                            .replace('night', 'Night'))
                    : null;
                  return (
                    <div className="plan-face-scores">
                      {tierLabel && (
                        <span
                          className={`buyer-badge ${
                            peak?.tier === 'prime'
                              ? 'is-gold'
                              : peak?.tier === 'strong'
                                ? 'is-ready'
                                : 'is-muted'
                          }`}
                        >
                          {tierLabel}
                          {dpShort ? ` · ${dpShort}` : ''}
                        </span>
                      )}
                      <span>
                        {t('Demand', 'Demande')} {Math.round(peakPeriod.directionalDemand)}/100
                      </span>
                      <span>
                        {t('Fit', 'Visibilité')}{' '}
                        {peakPeriod.viewabilityFit != null
                          ? `${Math.round(peakPeriod.viewabilityFit)}%`
                          : '—'}
                      </span>
                    </div>
                  );
                })()}

                <details className="mt-2 border-t border-border/60 pt-1.5 text-[11px]">
                  <summary className="cursor-pointer select-none font-medium text-muted hover:text-foreground">
                    {t(`Line costs & notes (${marketDefaults.permitLabel})`, `Coûts ligne et notes`)}
                  </summary>
                  {(() => {
                    const ov = getLineOverride(item.ref.faceId);
                    const permitMode: PlanPermitMode =
                      ov.permitMode ?? commercial.permitDefaultMode;
                    return (
                      <div className="mt-2 grid grid-cols-2 gap-2">
                        <label className="block space-y-0.5">
                          <span className="text-[10px] text-muted">{t('Production & Install', 'Production & Pose')}</span>
                          <input
                            type="number"
                            min={0}
                            step={25000}
                            value={ov.productionCost ?? 0}
                            onChange={(e) =>
                              patchLineOverride(item.ref.faceId, {
                                productionCost: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                            className="w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-foreground"
                          />
                        </label>
                        <label className="block space-y-0.5">
                          <span className="text-[10px] text-muted">{marketDefaults.permitLabel}</span>
                          <select
                            value={permitMode}
                            onChange={(e) =>
                              patchLineOverride(item.ref.faceId, {
                                permitMode: e.target.value as PlanPermitMode,
                              })
                            }
                            className="w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-foreground"
                          >
                            <option value="included">{t('Included in vendor rate', 'Inclus tarif partenaire')}</option>
                            <option value="pass_through">{t('Pass-through fee', 'Refacturé')}</option>
                          </select>
                        </label>
                        {permitMode === 'pass_through' && (
                          <label className="block space-y-0.5">
                            <span className="text-[10px] text-muted">{marketDefaults.permitLabel}</span>
                            <input
                              type="number"
                              min={0}
                              step={10000}
                              value={ov.permitCost ?? 0}
                              onChange={(e) =>
                                patchLineOverride(item.ref.faceId, {
                                  permitCost: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-foreground"
                            />
                          </label>
                        )}
                        {commercial.commercialModel === 'principal_margin' && (
                          <label className="block space-y-0.5">
                            <span className="text-[10px] text-muted">{t('Client Selling Rate', 'Tarif vente client')}</span>
                            <input
                              type="number"
                              min={0}
                              step={50000}
                              value={
                                ov.clientMediaTotal ??
                                (item.estimate?.status === 'ready'
                                  ? (item.estimate.rackAmount ?? item.estimate.amount)
                                  : 0)
                              }
                              onChange={(e) =>
                                patchLineOverride(item.ref.faceId, {
                                  clientMediaTotal: Math.max(0, Number(e.target.value) || 0),
                                })
                              }
                              className="w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-foreground"
                            />
                          </label>
                        )}
                        <label className="col-span-2 block space-y-0.5">
                          <span className="text-[10px] text-muted">
                            {t('Client Schedule Note (shown to client)', 'Note client (visible sur le plan)')}
                          </span>
                          <input
                            type="text"
                            maxLength={200}
                            value={ov.clientNote ?? ''}
                            placeholder={t('e.g. Facing inbound commuter traffic', 'ex. Face au trafic entrant')}
                            onChange={(e) =>
                              patchLineOverride(item.ref.faceId, {
                                clientNote: e.target.value || undefined,
                              })
                            }
                            className="w-full rounded border border-border bg-surface-2 px-2 py-1 text-xs text-foreground"
                          />
                        </label>
                        <label className="col-span-2 block space-y-0.5">
                          <span className="text-[10px] text-warning">
                            {t('Agency Internal Note (never sent to client)', 'Note interne agence (jamais envoyée au client)')}
                          </span>
                          <input
                            type="text"
                            maxLength={200}
                            value={ov.internalNote ?? ov.notes ?? ''}
                            placeholder={t('e.g. Negotiated 60-day payment concession', 'ex. Conditions d’achat négociées')}
                            onChange={(e) =>
                              patchLineOverride(item.ref.faceId, {
                                internalNote: e.target.value || undefined,
                                notes: undefined,
                              })
                            }
                            className="w-full rounded border border-warning/40 bg-surface-2 px-2 py-1 text-xs text-foreground"
                          />
                        </label>
                      </div>
                    );
                  })()}
                </details>
              </li>
            );
          })}
        </ul>
      )}

      <div className="plan-actions">
        <div className="plan-actions-row">
          <button
            type="button"
            className="journey-button"
            disabled={!canPlan}
            onClick={onSave}
          >
            <Save size={14} aria-hidden="true" />
            {t('Save plan', 'Enregistrer')}
          </button>
          <button
            type="button"
            className="journey-button"
            disabled={!canPlan}
            onClick={onSaveAlternative}
          >
            {t('Save variant', 'Variante')}
          </button>
        </div>
        <div className="plan-actions-row">
          <button type="button" className="journey-button" onClick={onCompare}>
            <ArrowLeftRight size={14} aria-hidden="true" />
            {t('Compare plans', 'Comparer')}
          </button>
          <button
            type="button"
            className="journey-button"
            disabled={shortlist.length === 0}
            onClick={exportCsv}
          >
            <Download size={14} aria-hidden="true" />
            {t('Export CSV', 'Exporter CSV')}
          </button>
        </div>
        <button
          type="button"
          className="journey-primary journey-wide"
          disabled={shortlist.length === 0}
          onClick={() => setHandoffOpen(true)}
        >
          <Send size={15} aria-hidden="true" />
          {campaignPlanStatus
            ? t('Request Additional Partner Holds', 'Demander d’autres options partenaires')
            : t('Request Partner Holds', 'Demander les options partenaires')}
        </button>
      </div>

      {handoffOpen && (
        <div
          className="buyer-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={t('Request Partner Holds', 'Demander les options partenaires')}
        >
          <div className="buyer-modal">
            <header className="buyer-modal-head">
              <h3>{t('Request Partner Holds', 'Demander les options partenaires')}</h3>
              <button
                type="button"
                className="journey-icon"
                aria-label={t('Close', 'Fermer')}
                onClick={() => setHandoffOpen(false)}
              >
                <X size={18} />
              </button>
            </header>
            <div className="buyer-modal-body space-y-4">
              <div className="handoff-summary-grid">
                <div>
                  <span>{t('Flight window', 'Période')}</span>
                  <strong>
                    {draft.window.startDate} → {planningLastDay(draft.window.endDate)} (
                    {planningDays(draft.window)}d)
                  </strong>
                </div>
                <div>
                  <span>{t('Bookable partner faces', 'Faces partenaires réservables')}</span>
                  <strong>
                    {bookableItems.length} / {shortlist.length}
                  </strong>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-muted">
                    {t('Campaign name *', 'Nom de la campagne *')}
                  </span>
                  <input
                    type="text"
                    value={campaignName}
                    onChange={(e) => setCampaignName(e.target.value)}
                    placeholder={t('e.g. Unilever OMO Lagos Q4 Burst', 'ex. Campagne OOH Lagos Q4')}
                    className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-muted">
                    {t('Brand client', 'Annonceur / client')}
                  </span>
                  <select
                    value={clientOrgId}
                    onChange={(e) => setClientOrgId(e.target.value)}
                    className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                  >
                    <option value="">{t('Unassigned / Internal', 'Non assigné / Interne')}</option>
                    {clients.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {c.country ? ` (${c.country} · ${c.defaultCurrency})` : ''}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-2 px-3 py-2.5">
                <span className="text-xs font-semibold text-muted">
                  {t('Requested partner hold window', 'Durée d’option souhaitée')}
                </span>
                <div className="flex items-center gap-2">
                  {PLAN_HOLD_WINDOWS_HOURS.map((hrs) => {
                    const label = hrs >= 120 ? `${hrs / 24}d` : `${hrs}h`;
                    return (
                      <button
                        key={hrs}
                        type="button"
                        onClick={() => {
                          setHoldHours(hrs);
                          updateCommercial({ holdWindowHours: hrs });
                        }}
                        className={`rounded-lg border px-3 py-1 text-xs font-semibold transition ${
                          holdHours === hrs
                            ? 'border-primary bg-primary/15 text-foreground'
                            : 'border-border bg-surface text-muted hover:text-foreground'
                        }`}
                      >
                        {label} {t('Hold', 'Option')}
                      </button>
                    );
                  })}
                </div>
              </div>

              {launchError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-error/40 bg-error/10 p-3 text-xs text-error"
                >
                  <AlertTriangle size={15} className="mt-0.5 shrink-0" />
                  <span>{launchError}</span>
                </div>
              )}

              {bookableItems.length > 0 && (
                <div className="space-y-2">
                  <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-success">
                    <CheckCircle2 size={14} />
                    {t('Ready for booking quote', 'Prêtes pour demande de réservation')}
                  </h4>
                  <ul className="handoff-list">
                    {bookableItems.map((item) => {
                      const sched = faceSchedules[item.ref.faceId] ?? {
                        startDate: draft.window.startDate,
                        endDate: draft.window.endDate,
                      };
                      return (
                        <li key={item.ref.faceId} className="flex-col items-stretch gap-2">
                          <div className="flex items-center justify-between gap-2">
                            <span>
                              {item.site?.name} · Face {item.face?.faceLabel}
                            </span>
                            <strong>
                              {item.estimate?.status === 'ready'
                                ? formatMoney(item.estimate.amount, item.estimate.currency, locale)
                                : '—'}
                            </strong>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
                            <span>{t('Face flight:', 'Dates face :')}</span>
                            <input
                              type="date"
                              aria-label={`${item.site?.name ?? 'Face'} start date`}
                              value={sched.startDate}
                              onChange={(e) =>
                                setFaceSchedules((prev) => ({
                                  ...prev,
                                  [item.ref.faceId]: {
                                    startDate: e.target.value,
                                    endDate: sched.endDate,
                                  },
                                }))
                              }
                              className="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-foreground"
                            />
                            <span>→</span>
                            <input
                              type="date"
                              aria-label={`${item.site?.name ?? 'Face'} end date`}
                              value={sched.endDate}
                              min={sched.startDate}
                              onChange={(e) =>
                                setFaceSchedules((prev) => ({
                                  ...prev,
                                  [item.ref.faceId]: {
                                    startDate: sched.startDate,
                                    endDate: e.target.value,
                                  },
                                }))
                              }
                              className="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-[11px] text-foreground"
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {nonBookableItems.length > 0 && (
                <div className="space-y-2">
                  <h4 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-warning">
                    <AlertTriangle size={14} />
                    {t('Excluded from direct booking', 'Exclues de la réservation directe')}
                  </h4>
                  <ul className="handoff-list">
                    {nonBookableItems.map((item) => (
                      <li key={item.ref.faceId}>
                        <span>
                          {item.site?.name ?? item.ref.siteId} · Face {item.face?.faceLabel ?? '—'}
                        </span>
                        <small className="text-muted">
                          {item.site?.isDemo
                            ? t('Demo sample', 'Démo')
                            : item.site?.isResearchReference
                              ? t('Research ref', 'Réf. recherche')
                              : t('Rate or availability unconfirmed', 'Tarif ou disponibilité à confirmer')}
                        </small>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="text-xs text-muted">
                {t(
                  'Atomic overlap & blackout validation runs on submit, captures live FX reference rates, and notifies each media partner in their Bookings Inbox.',
                  'Une vérification atomique des conflits est exécutée à l’envoi avec capture du taux FX et notification au partenaire.',
                )}
              </p>
            </div>
            <footer className="buyer-modal-foot">
              <button type="button" className="journey-button" onClick={exportCsv}>
                <Download size={14} />
                {t('Export CSV', 'Exporter CSV')}
              </button>
              <button
                type="button"
                className="journey-button"
                onClick={() => {
                  setHandoffOpen(false);
                  onSave();
                }}
              >
                <Save size={14} />
                {t('Save Plan', 'Enregistrer')}
              </button>
              <button
                type="button"
                className="journey-primary"
                disabled={launching || bookableItems.length === 0 || campaignName.trim().length < 2}
                onClick={() => {
                  void (async () => {
                    setLaunching(true);
                    setLaunchError(null);
                    try {
                      const created = await createCampaignFromPlan({
                        name: campaignName.trim(),
                        clientOrgId: clientOrgId || null,
                        objective: draft.audiencePlan?.objective ?? 'reach',
                        targetAudience: draft.audiencePlan?.targetAudience || null,
                        currency: draft.currency,
                        flightStart: draft.window.startDate,
                        flightEnd: draft.window.endDate,
                        totalBudget: budgetAmount && budgetAmount > 0 ? budgetAmount : null,
                        holdRequestedHours: holdHours,
                        items: bookableItems.map((item) => {
                          const sched = faceSchedules[item.ref.faceId];
                          return {
                            faceId: item.ref.faceId,
                            ...(sched?.startDate && sched.startDate !== draft.window.startDate
                              ? { startDate: sched.startDate }
                              : {}),
                            ...(sched?.endDate && sched.endDate !== draft.window.endDate
                              ? { endDate: sched.endDate }
                              : {}),
                            spotsPerLoop:
                              item.site?.format === 'digital_led'
                                ? (modelControls.digitalAllocations?.find(
                                    (a) => a.faceId === item.ref.faceId,
                                  )?.advertiserSpotsPerLoop ?? 1)
                                : 1,
                          };
                        }),
                      });
                      const matchedClient = clients.find((c) => c.id === clientOrgId);
                      updateCommercial({
                        linkedCampaignId: created.id,
                        campaignName: campaignName.trim(),
                        ...(clientOrgId
                          ? { clientOrgId, clientName: matchedClient?.name ?? commercial.clientName }
                          : {}),
                        holdWindowHours: holdHours,
                      });
                      setHandoffOpen(false);
                      onRefreshCampaignStatus?.(created.id);
                    } catch (err) {
                      setLaunchError(
                        err instanceof Error
                          ? err.message
                          : t(
                              'Could not submit partner hold requests.',
                              'Impossible de soumettre la demande d’options.',
                            ),
                      );
                    } finally {
                      setLaunching(false);
                    }
                  })();
                }}
              >
                <Send size={14} />
                {launching
                  ? t('Requesting Holds…', 'Envoi en cours…')
                  : t('Request Partner Holds', 'Demander les options partenaires')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
