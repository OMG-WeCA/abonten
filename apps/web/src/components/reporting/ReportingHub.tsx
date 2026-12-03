'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CampaignDeliveryReport,
  MarketplaceAnalyticsReport,
  PartnerUtilizationReport,
  ReportFormat,
  ReportKind,
  ReportRunSummary,
  ReportScheduleCadence,
  ReportScheduleSummary,
} from '@abonten/contracts/reporting';
import {
  createReportExport,
  createReportSchedule,
  deleteReportSchedule,
  downloadReportRun,
  getCampaignDeliveryReport,
  getMarketplaceAnalyticsReport,
  getPartnerUtilizationReport,
  listReportRuns,
  listReportSchedules,
} from '../../lib/reporting-api';
import { useAuth } from '../auth/AuthProvider';
import { BookingStatusBadge } from '../booking/BookingStatusBadge';
import { useLocale } from '../LocaleProvider';
import { PopConditionBadge } from '../pop/PopStatusBadge';

function formatMoney(amount: number, currency: string, locale: string): string {
  const tag = locale === 'fr' ? 'fr-FR' : 'en-US';
  return `${currency} ${Math.round(amount).toLocaleString(tag)}`;
}

function formatUtcTimestamp(iso: string | null | undefined, locale: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString(locale === 'fr' ? 'fr-FR' : 'en-GB', {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  })} · ${d.toISOString().slice(11, 16)} UTC`;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${Math.max(1, bytes)} B`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function ReportingHub() {
  const { activeOrganization: org } = useAuth();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const orgType = org?.type ?? 'agency';
  const defaultKind: ReportKind =
    orgType === 'media_partner'
      ? 'partner_utilization'
      : orgType === 'platform'
        ? 'marketplace_analytics'
        : 'campaign_delivery';

  const [activeKind, setActiveKind] = useState<ReportKind>(defaultKind);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | undefined>(undefined);
  const [deliveryReport, setDeliveryReport] = useState<CampaignDeliveryReport | null>(null);
  const [utilizationReport, setUtilizationReport] = useState<PartnerUtilizationReport | null>(null);
  const [marketplaceReport, setMarketplaceReport] = useState<MarketplaceAnalyticsReport | null>(null);
  const [runs, setRuns] = useState<ReportRunSummary[]>([]);
  const [schedules, setSchedules] = useState<ReportScheduleSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [exporting, setExporting] = useState<ReportFormat | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [siteFilter, setSiteFilter] = useState<'all' | 'booked' | 'idle'>('all');

  // Schedule modal state
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [schedTitle, setSchedTitle] = useState('');
  const [schedFormat, setSchedFormat] = useState<ReportFormat>('pdf');
  const [schedCadence, setSchedCadence] = useState<ReportScheduleCadence>('weekly');
  const [schedRecipients, setSchedRecipients] = useState('');
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState('');

  useEffect(() => {
    setActiveKind(defaultKind);
  }, [defaultKind]);

  const loadWorkspace = useCallback(
    async (kind: ReportKind, campaignId?: string) => {
      setLoading(true);
      setError('');
      try {
        const [runsData, schedulesData] = await Promise.all([
          listReportRuns(),
          listReportSchedules(),
        ]);
        setRuns(runsData);
        setSchedules(schedulesData);

        if (kind === 'campaign_delivery') {
          const data = await getCampaignDeliveryReport(campaignId);
          setDeliveryReport(data);
          if (!campaignId && data.campaign?.id) {
            setSelectedCampaignId(data.campaign.id);
          }
        } else if (kind === 'partner_utilization') {
          const data = await getPartnerUtilizationReport();
          setUtilizationReport(data);
        } else {
          const data = await getMarketplaceAnalyticsReport();
          setMarketplaceReport(data);
        }
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t('Could not load reporting data.', 'Impossible de charger les rapports.'),
        );
      } finally {
        setLoading(false);
      }
    },
    [fr],
  );

  useEffect(() => {
    if (!org?.organizationId) return;
    void loadWorkspace(activeKind, selectedCampaignId);
  }, [org?.organizationId, activeKind, selectedCampaignId, loadWorkspace]);

  const handleExport = async (format: ReportFormat) => {
    setExporting(format);
    setError('');
    setToast('');
    try {
      const run = await createReportExport({
        kind: activeKind,
        format,
        campaignId:
          activeKind === 'campaign_delivery'
            ? (selectedCampaignId ?? deliveryReport?.campaign?.id)
            : undefined,
      });
      setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
      await downloadReportRun(run.id, run.fileName);
      setToast(
        t(
          `Exported ${run.fileName} (${formatBytes(run.byteSize)}) and saved to Export History.`,
          `${run.fileName} exporté (${formatBytes(run.byteSize)}) et enregistré dans l’historique.`,
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Export generation failed.', 'Échec de la génération de l’export.'),
      );
    } finally {
      setExporting(null);
    }
  };

  const handleDownloadRun = async (run: ReportRunSummary) => {
    setDownloadingId(run.id);
    setError('');
    try {
      await downloadReportRun(run.id, run.fileName);
      setToast(t(`Downloaded ${run.fileName}.`, `${run.fileName} téléchargé.`));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Download failed.', 'Échec du téléchargement.'),
      );
    } finally {
      setDownloadingId(null);
    }
  };

  const handleCreateSchedule = async (event: React.FormEvent) => {
    event.preventDefault();
    setScheduleError('');
    const trimmed = schedTitle.trim();
    if (trimmed.length < 3) {
      setScheduleError(
        t('Enter a schedule title (at least 3 characters).', 'Saisissez un titre (3 caractères min.).'),
      );
      return;
    }
    const recipients = schedRecipients
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setSavingSchedule(true);
    try {
      const created = await createReportSchedule({
        kind: activeKind,
        format: schedFormat,
        cadence: schedCadence,
        title: trimmed,
        campaignId:
          activeKind === 'campaign_delivery'
            ? (selectedCampaignId ?? deliveryReport?.campaign?.id)
            : undefined,
        recipients,
      });
      setSchedules((prev) => [created, ...prev]);
      setScheduleOpen(false);
      setSchedTitle('');
      setSchedRecipients('');
      setToast(
        t(
          `Scheduled "${created.title}" (${created.cadence} · ${created.format.toUpperCase()}).`,
          `Planifié « ${created.title} » (${created.cadence} · ${created.format.toUpperCase()}).`,
        ),
      );
    } catch (err) {
      setScheduleError(
        err instanceof Error
          ? err.message
          : t('Could not save schedule.', 'Impossible d’enregistrer la planification.'),
      );
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    setError('');
    try {
      await deleteReportSchedule(id);
      setSchedules((prev) => prev.filter((s) => s.id !== id));
      setToast(t('Recurring schedule removed.', 'Planification supprimée.'));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not remove schedule.', 'Impossible de supprimer la planification.'),
      );
    }
  };

  const filteredPartnerSites = useMemo(() => {
    const sites = utilizationReport?.sites ?? [];
    if (siteFilter === 'booked') return sites.filter((s) => s.utilizationStatus !== 'idle');
    if (siteFilter === 'idle') return sites.filter((s) => s.utilizationStatus === 'idle');
    return sites;
  }, [utilizationReport, siteFilter]);

  const canExportCurrent =
    activeKind !== 'campaign_delivery' || Boolean(deliveryReport?.campaign?.id);

  const pageTitle =
    activeKind === 'partner_utilization'
      ? t('Inventory Utilization & Revenue', 'Utilisation de l’inventaire et revenus')
      : activeKind === 'marketplace_analytics'
        ? t('Marketplace Analytics & Governance', 'Analytique de la place de marché')
        : t('Reporting & Executive Exports', 'Rapports et exports exécutifs');

  const pageSubtitle =
    activeKind === 'partner_utilization'
      ? t(
          'Monitor occupancy across markets, spot idle sites for repricing, and export partner performance statements.',
          'Suivez le taux d’occupation par marché, repérez les faces libres et exportez vos relevés de performance.',
        )
      : activeKind === 'marketplace_analytics'
        ? t(
            'Platform-wide GMV, active organizations, listed inventory coverage, and POP compliance across WeCA.',
            'Volume d’affaires, organisations actives, inventaire publié et conformité POP sur toute la plateforme.',
          )
        : t(
            'Reconcile campaign delivery, POP compliance, and committed quotes — export brandable PDF & CSV decks.',
            'Réconciliez livraison, conformité POP et devis engagés — exportez vos rapports PDF et CSV.',
          );

  const cadenceLabel = (c: ReportScheduleCadence) =>
    c === 'daily'
      ? t('Daily · 08:00 UTC', 'Quotidien · 08:00 UTC')
      : c === 'monthly'
        ? t('Monthly · 1st 08:00 UTC', 'Mensuel · 1er 08:00 UTC')
        : t('Weekly · Mon 08:00 UTC', 'Hebdo · Lun 08:00 UTC');

  const formatSeverityLabel = (sev: string | null) => {
    const key = (sev ?? 'open').toLowerCase();
    if (key === 'critical') return t('Critical', 'Critique');
    if (key === 'high') return t('High', 'Haute');
    if (key === 'medium') return t('Medium', 'Moyenne');
    if (key === 'low') return t('Low', 'Basse');
    return t('Open', 'Ouvert');
  };

  const utilizationLabel = (status: 'booked' | 'requested' | 'idle') => {
    if (status === 'booked') return t('Booked', 'Réservé');
    if (status === 'requested') return t('Requested', 'Demandé');
    return t('Idle', 'Libre');
  };

  return (
    <div className="mx-auto max-w-7xl px-4 py-7 sm:px-6">
      {/* Header Row */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-muted">
            <BarChart3 className="h-4 w-4 text-primary" />
            <span>{org?.name ?? 'Abonten'}</span>
            <span>·</span>
            <span>{t('SPEC 5.7 Analytics', 'Analytique SPEC 5.7')}</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {pageTitle}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">{pageSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0 lg:flex-nowrap">
          {activeKind === 'campaign_delivery' &&
            (deliveryReport?.availableCampaigns.length ?? 0) > 0 && (
              <select
                aria-label={t('Select campaign', 'Sélectionner une campagne')}
                value={selectedCampaignId ?? deliveryReport?.campaign?.id ?? ''}
                onChange={(e) => setSelectedCampaignId(e.target.value)}
                className="h-10 max-w-[270px] truncate rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-foreground outline-none transition focus:border-primary"
              >
                {deliveryReport?.availableCampaigns.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}

          <button
            type="button"
            disabled={loading || !canExportCurrent || exporting !== null}
            onClick={() => void handleExport('csv')}
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-surface px-4 text-sm font-semibold text-foreground transition hover:bg-surface-2 disabled:opacity-50"
          >
            {exporting === 'csv' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <FileSpreadsheet className="h-4 w-4 text-success" />
            )}
            {t('Export CSV', 'Exporter CSV')}
          </button>

          <button
            type="button"
            disabled={loading || !canExportCurrent || exporting !== null}
            onClick={() => void handleExport('pdf')}
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover disabled:opacity-50"
          >
            {exporting === 'pdf' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <FileText className="h-4 w-4" />
            )}
            {activeKind === 'campaign_delivery'
              ? t('Export PDF Deck', 'Exporter PDF')
              : t('Export PDF', 'Exporter PDF')}
          </button>
        </div>
      </div>

      {/* Platform Admin Report Kind Switcher */}
      {orgType === 'platform' && (
        <div className="mt-5 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface-2 p-1.5">
          {(
            [
              {
                kind: 'marketplace_analytics' as const,
                label: t('Marketplace Analytics', 'Analytique marché'),
              },
              {
                kind: 'campaign_delivery' as const,
                label: t('Campaign Delivery', 'Livraison campagnes'),
              },
              {
                kind: 'partner_utilization' as const,
                label: t('Partner Utilization', 'Utilisation partenaires'),
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.kind}
              type="button"
              onClick={() => setActiveKind(tab.kind)}
              className={`rounded-lg px-3.5 py-2 text-xs font-bold transition ${
                activeKind === tab.kind
                  ? 'border border-primary/40 bg-primary/15 text-foreground'
                  : 'text-muted hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      )}

      {/* Alerts & Toast */}
      {error && (
        <div
          role="alert"
          className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-error/40 bg-error/10 px-4 py-3 text-sm text-error"
        >
          <span className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => void loadWorkspace(activeKind, selectedCampaignId)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-error/40 px-2.5 py-1 text-xs font-bold"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t('Retry', 'Réessayer')}
          </button>
        </div>
      )}

      {toast && (
        <div
          role="status"
          className="mt-5 flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-success"
        >
          <span className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {toast}
          </span>
          <button
            type="button"
            aria-label={t('Dismiss notification', 'Fermer la notification')}
            onClick={() => setToast('')}
            className="rounded p-1 hover:bg-success/10"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-28 animate-pulse rounded-xl border border-border bg-surface"
            />
          ))}
        </div>
      ) : null}

      {/* ==================================================================== */}
      {/* VIEW 1: CAMPAIGN DELIVERY & EXECUTIVE EXPORTS (Agency / Brand)       */}
      {/* ==================================================================== */}
      {!loading && activeKind === 'campaign_delivery' && deliveryReport && (
        <div className="mt-6 space-y-6">
          {/* 4 KPI Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-success" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('POP Compliance', 'Conformité POP')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {deliveryReport.summary.popCompliancePct}% ({deliveryReport.summary.checkedFaces}/
                {deliveryReport.summary.totalFaces})
              </p>
              <p className="mt-1 text-xs font-medium text-success">
                {deliveryReport.summary.intactFaces} {t('intact', 'intacts')} ·{' '}
                {deliveryReport.summary.exceptionFaces} {t('exception', 'anomalie')} ·{' '}
                {deliveryReport.summary.pendingCheckFaces} {t('pending', 'en attente')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-info" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Confirmed Delivery', 'Livraison confirmée')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {deliveryReport.summary.confirmedFaces} / {deliveryReport.summary.totalFaces}{' '}
                {t('Faces', 'Faces')}
              </p>
              <p className="mt-1 text-xs font-medium text-info">
                {deliveryReport.summary.heldFaces} {t('held', 'optionnées')} ·{' '}
                {deliveryReport.summary.requestedFaces} {t('requested', 'demandées')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-primary" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Committed Spend', 'Budget engagé')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {formatMoney(
                  deliveryReport.summary.issuedSubtotal,
                  deliveryReport.campaign?.currency ?? 'NGN',
                  locale,
                )}
              </p>
              <p className="mt-1 text-xs font-medium text-primary">
                {t('Issued subtotal + VAT', 'Sous-total émis + TVA')}{' '}
                {formatMoney(
                  deliveryReport.summary.issuedTaxes,
                  deliveryReport.campaign?.currency ?? 'NGN',
                  locale,
                )}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-warning" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Issue SLA Health', 'Santé SLA incidents')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {deliveryReport.summary.openIssues} {t('Open', 'Ouvert')} ·{' '}
                {deliveryReport.summary.breachedSlaIssues} {t('Breached', 'Dépassé')}
              </p>
              <p className="mt-1 text-xs font-medium text-warning">
                {deliveryReport.summary.resolvedIssues} {t('resolved', 'résolus')} ·{' '}
                {deliveryReport.summary.totalPopChecks} {t('POP checks synced', 'contrôles POP')}
              </p>
            </div>
          </div>

          {/* Metadata & FX Strip */}
          {deliveryReport.campaign && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 px-4 py-3 text-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="rounded-md border border-primary/40 bg-primary/15 px-2.5 py-1 font-bold text-foreground">
                  {t('Campaign Delivery Report', 'Rapport de livraison campagne')}
                </span>
                <span className="text-muted">
                  {t('Agency:', 'Agence :')}{' '}
                  <strong className="text-foreground">
                    {deliveryReport.campaign.agencyOrgName ?? '—'}
                  </strong>
                </span>
                <span className="text-muted">
                  {t('Client:', 'Client :')}{' '}
                  <strong className="text-foreground">
                    {deliveryReport.campaign.clientOrgName ?? '—'}
                  </strong>
                </span>
              </div>
              {deliveryReport.campaign.fxRateRef && (
                <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-3 py-1 font-bold leading-tight text-info">
                  FX {t('Locked:', 'Verrouillé :')}{' '}
                  {deliveryReport.campaign.fxRateRef.toLocaleString('en-US', {
                    maximumFractionDigits: 2,
                  })}{' '}
                  {deliveryReport.campaign.currency}/USD
                </span>
              )}
            </div>
          )}

          {/* Main 2-column Grid matching Penpot Screen A */}
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Left 8 cols: Per-Face Delivery Table + Reconciliation Summary */}
            <div className="space-y-5 rounded-xl border border-border bg-surface p-5 lg:col-span-8">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                  {t(
                    'Per-Face Delivery & Cost Reconciliation',
                    'Réconciliation livraison et coûts par face',
                  )}
                </h2>
                <span className="text-xs text-muted">
                  {deliveryReport.rows.length} {t('booked faces', 'faces réservées')}
                </span>
              </div>

              {deliveryReport.rows.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border bg-surface-2 p-8 text-center">
                  <p className="text-sm font-semibold text-foreground">
                    {t(
                      'No campaign bookings found in this scope yet.',
                      'Aucune réservation de campagne dans ce périmètre.',
                    )}
                  </p>
                  <p className="mt-1 text-xs text-muted">
                    {t(
                      'Convert a media plan into a booking campaign to reconcile delivery and export executive reports.',
                      'Convertissez un plan média en campagne réservée pour suivre la livraison et exporter vos rapports.',
                    )}
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] border-separate border-spacing-y-2 text-left text-sm">
                    <thead>
                      <tr className="text-[11px] font-bold uppercase tracking-wider text-muted">
                        <th className="px-3 py-1.5">{t('Site & Face', 'Site & Face')}</th>
                        <th className="px-3 py-1.5">{t('Booking', 'Réservation')}</th>
                        <th className="px-3 py-1.5">{t('Latest POP', 'Dernier POP')}</th>
                        <th className="px-3 py-1.5">{t('Issued / Rate', 'Tarif / Émis')}</th>
                        <th className="px-3 py-1.5 text-right">{t('Issues', 'Incidents')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deliveryReport.rows.map((row) => (
                        <tr
                          key={row.bookingId}
                          className="rounded-lg border border-border bg-surface-2"
                        >
                          <td className="rounded-l-lg border-y border-l border-border px-3 py-3">
                            <p className="font-bold text-foreground">
                              {row.siteCode} · {row.siteName}
                            </p>
                            <p className="mt-0.5 text-xs text-muted">
                              {row.faceLabel} · {row.width}×{row.height}
                              {row.units} · {row.partnerOrgName}
                            </p>
                          </td>
                          <td className="border-y border-border px-3 py-3">
                            <BookingStatusBadge status={row.bookingStatus} locale={locale} />
                          </td>
                          <td className="border-y border-border px-3 py-3">
                            {row.latestPopStatus ? (
                              <PopConditionBadge
                                status={row.latestPopStatus}
                                locale={locale}
                                detail={
                                  row.latestPopDistanceMetres !== null
                                    ? `${row.latestPopDistanceMetres}m`
                                    : null
                                }
                              />
                            ) : (
                              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-border bg-surface px-2.5 py-0.5 text-xs font-semibold leading-tight text-muted">
                                {t('Awaiting Check', 'En attente')}
                              </span>
                            )}
                          </td>
                          <td className="whitespace-nowrap border-y border-border px-3 py-3 font-bold tabular-nums text-foreground">
                            {formatMoney(
                              row.quoteSubtotal > 0 ? row.quoteSubtotal : row.rate,
                              row.currency,
                              locale,
                            )}
                          </td>
                          <td className="whitespace-nowrap rounded-r-lg border-y border-r border-border px-3 py-3 text-right">
                            <span
                              className={`whitespace-nowrap text-xs font-bold ${
                                row.openIssueCount > 0 ? 'text-error' : 'text-success'
                              }`}
                            >
                              {row.openIssueCount > 0
                                ? `${row.openIssueCount} ${formatSeverityLabel(row.highestIssueSeverity)}`
                                : t('0 Open', '0 ouvert')}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {/* Financial & Evidence Reconciliation Summary */}
              {deliveryReport.campaign && (
                <div className="rounded-xl border border-border bg-surface-2 p-4">
                  <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                    {t(
                      'Financial & Evidence Reconciliation Summary',
                      'Synthèse financière et preuves terrain',
                    )}
                  </h3>
                  <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                    <div className="flex justify-between gap-2 sm:block">
                      <dt className="text-xs text-muted">
                        {t('Planning Budget Cap', 'Plafond budgétaire')}
                      </dt>
                      <dd className="font-bold tabular-nums text-foreground">
                        {deliveryReport.summary.planningBudgetCap !== null
                          ? formatMoney(
                              deliveryReport.summary.planningBudgetCap,
                              deliveryReport.campaign.currency,
                              locale,
                            )
                          : '—'}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2 sm:block">
                      <dt className="text-xs text-muted">
                        {t('Issued Quote Total (incl. VAT)', 'Total devis émis (TTC)')}
                      </dt>
                      <dd className="font-bold tabular-nums text-success">
                        {formatMoney(
                          deliveryReport.summary.issuedTotal,
                          deliveryReport.campaign.currency,
                          locale,
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2 sm:block">
                      <dt className="text-xs text-muted">
                        {t('Pending / Held Pipeline', 'Pipeline en attente / optionné')}
                      </dt>
                      <dd className="font-bold tabular-nums text-warning">
                        {formatMoney(
                          deliveryReport.summary.pipelineSubtotal,
                          deliveryReport.campaign.currency,
                          locale,
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-2 sm:block">
                      <dt className="text-xs text-muted">
                        {t('Evidence Governance', 'Gouvernance des preuves')}
                      </dt>
                      <dd className="text-xs font-medium text-info">
                        {t(
                          'Derived strictly from synced immutable POP checks & issued quotes (SPEC §5.7).',
                          'Calculé strictement à partir des POP immuables synchronisés et devis émis (SPEC §5.7).',
                        )}
                      </dd>
                    </div>
                  </dl>
                </div>
              )}
            </div>

            {/* Right 4 cols: Export History + Scheduled Digests */}
            <ExportsAndSchedulesSidebar
              runs={runs}
              schedules={schedules}
              locale={locale}
              t={t}
              cadenceLabel={cadenceLabel}
              downloadingId={downloadingId}
              onDownload={handleDownloadRun}
              onOpenSchedule={() => {
                setSchedTitle(
                  deliveryReport.campaign
                    ? `${t('Weekly Delivery Digest', 'Synthèse hebdo')} — ${deliveryReport.campaign.name}`
                    : t('Weekly Campaign Delivery Digest', 'Synthèse hebdomadaire de livraison'),
                );
                setScheduleOpen(true);
              }}
              onDeleteSchedule={handleDeleteSchedule}
            />
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* VIEW 2: MEDIA PARTNER INVENTORY UTILIZATION & REVENUE                */}
      {/* ==================================================================== */}
      {!loading && activeKind === 'partner_utilization' && utilizationReport && (
        <div className="mt-6 space-y-6">
          {/* 4 KPI Cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-info" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Portfolio Occupancy', 'Taux d’occupation')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {utilizationReport.summary.occupancyPct}% ({utilizationReport.summary.bookedFaces}/
                {utilizationReport.summary.totalBookableFaces})
              </p>
              <p className="mt-1 text-xs font-medium text-info">
                {utilizationReport.summary.listedSites} {t('listed sites across', 'sites publiés sur')}{' '}
                {utilizationReport.markets.length} {t('markets', 'marchés')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-warning" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Idle Bookable Faces', 'Faces disponibles')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {utilizationReport.summary.idleFaces} {t('Faces', 'Faces')}
              </p>
              <p className="mt-1 text-xs font-medium text-warning">
                {t('Available for immediate booking', 'Disponibles immédiatement')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-success" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Active Revenue Pipeline', 'Pipeline de revenus actif')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {utilizationReport.summary.revenueByCurrency[0]
                  ? formatMoney(
                      utilizationReport.summary.revenueByCurrency[0].confirmedSubtotal +
                        utilizationReport.summary.revenueByCurrency[0].pipelineSubtotal,
                      utilizationReport.summary.revenueByCurrency[0].currency,
                      locale,
                    )
                  : formatMoney(0, org?.defaultCurrency ?? 'NGN', locale)}
              </p>
              <p className="mt-1 text-xs font-medium text-success">
                {utilizationReport.summary.revenueByCurrency[0]
                  ? `${formatMoney(
                      utilizationReport.summary.revenueByCurrency[0].confirmedSubtotal,
                      utilizationReport.summary.revenueByCurrency[0].currency,
                      locale,
                    )} ${t('confirmed', 'confirmés')}`
                  : t('No active bookings yet', 'Aucune réservation active')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-primary" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Partner POP Compliance', 'Conformité POP partenaire')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {utilizationReport.summary.popCompliancePct}% {t('Checked', 'Vérifiés')}
              </p>
              <p className="mt-1 text-xs font-medium text-primary">
                {utilizationReport.summary.popCheckedActiveBookings}/
                {utilizationReport.summary.activeBookings} {t('active bookings verified', 'réservations vérifiées')}
              </p>
            </div>
          </div>

          {/* 2-Column Main Grid matching Penpot Screen B */}
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Left 5 cols: Market Occupancy Bars + Idle Insight + Exports */}
            <div className="space-y-5 lg:col-span-5">
              <div className="rounded-xl border border-border bg-surface p-5">
                <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                  {t('Occupancy by City / Market', 'Occupation par ville / marché')}
                </h2>
                <div className="mt-4 space-y-3">
                  {utilizationReport.markets.map((m) => (
                    <div
                      key={`${m.city}-${m.country}`}
                      className="rounded-xl border border-border bg-surface-2 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-bold text-foreground">
                          {m.city} ({m.country})
                        </p>
                        <span
                          className={`text-xs font-bold tabular-nums ${
                            m.bookedFaces > 0 ? 'text-success' : 'text-warning'
                          }`}
                        >
                          {m.bookedFaces > 0
                            ? formatMoney(m.confirmedRevenue + m.pipelineRevenue, m.currency, locale)
                            : `${m.currency} 0 · ${t('Idle', 'Libre')}`}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-muted">
                        {m.bookedFaces} / {m.totalFaces} {t('faces booked', 'faces réservées')} (
                        {m.occupancyPct}%)
                      </p>
                      <div className="mt-2.5 h-2 w-full overflow-hidden rounded-full bg-surface">
                        <div
                          className={`h-full rounded-full ${
                            m.bookedFaces > 0 ? 'bg-success' : 'bg-warning'
                          }`}
                          style={{
                            width: `${Math.max(m.bookedFaces > 0 ? 12 : 4, Math.min(100, m.occupancyPct))}%`,
                          }}
                        />
                      </div>
                    </div>
                  ))}
                </div>

                {utilizationReport.idleMarketNames.length > 0 && (
                  <div className="mt-4 rounded-xl border border-info/30 bg-surface-2 p-4">
                    <p className="text-[11px] font-bold uppercase tracking-wider text-info">
                      {t('Optimization Insight', 'Opportunité d’optimisation')}
                    </p>
                    <p className="mt-1.5 text-sm font-bold text-foreground">
                      {utilizationReport.idleMarketNames.join(', ')}{' '}
                      {t('have 0 active bookings.', 'ont 0 réservation active.')}
                    </p>
                    <p className="mt-1 text-xs text-muted">
                      {t(
                        'Review seasonal rate cards or add viewing profiles to increase agency planner recommendation rank.',
                        'Révisez vos grilles tarifaires saisonnières ou profils de visibilité pour gagner en recommandation.',
                      )}
                    </p>
                    <Link
                      href="/sites"
                      className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-bold text-foreground transition hover:bg-background"
                    >
                      {t('Review Idle Sites', 'Voir les sites disponibles')}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                )}
              </div>

              <ExportsAndSchedulesSidebar
                runs={runs}
                schedules={schedules}
                locale={locale}
                t={t}
                cadenceLabel={cadenceLabel}
                downloadingId={downloadingId}
                onDownload={handleDownloadRun}
                onOpenSchedule={() => {
                  setSchedTitle(
                    t(
                      'Monthly Inventory Utilization Statement',
                      'Relevé mensuel d’utilisation d’inventaire',
                    ),
                  );
                  setScheduleOpen(true);
                }}
                onDeleteSchedule={handleDeleteSchedule}
                fullWidth
              />
            </div>

            {/* Right 7 cols: Site Performance & Idle Inventory Breakdown */}
            <div className="rounded-xl border border-border bg-surface p-5 lg:col-span-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                  {t(
                    'Site Performance & Idle Inventory Breakdown',
                    'Performance par site et inventaire disponible',
                  )}
                </h2>
                <div className="flex items-center gap-1 rounded-lg border border-border bg-surface-2 p-1 text-xs font-bold">
                  {(
                    [
                      { id: 'all', label: t('All', 'Tous') },
                      { id: 'booked', label: t('Active', 'Actifs') },
                      { id: 'idle', label: t('Idle', 'Libres') },
                    ] as const
                  ).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setSiteFilter(f.id)}
                      className={`rounded-md px-2.5 py-1 transition ${
                        siteFilter === f.id
                          ? 'bg-primary text-white'
                          : 'text-muted hover:text-foreground'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-4 overflow-x-auto">
                <table className="w-full min-w-[540px] border-separate border-spacing-y-2 text-left text-sm">
                  <thead>
                    <tr className="text-[11px] font-bold uppercase tracking-wider text-muted">
                      <th className="px-3 py-1">{t('Site / City', 'Site / Ville')}</th>
                      <th className="px-3 py-1">{t('Status', 'Statut')}</th>
                      <th className="px-3 py-1">{t('Bookings', 'Réservations')}</th>
                      <th className="px-3 py-1 text-right">{t('Revenue', 'Revenus')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredPartnerSites.slice(0, 20).map((site) => (
                      <tr key={site.siteId} className="bg-surface-2">
                        <td className="rounded-l-lg border-y border-l border-border px-3 py-3">
                          <p className="font-bold text-foreground">
                            {site.siteCode} · {site.siteName}
                          </p>
                          <p className="mt-0.5 text-xs text-muted">
                            {site.city} · {site.format} · {site.bookedFaces}/{site.totalFaces}{' '}
                            {t('faces', 'faces')}
                          </p>
                        </td>
                        <td className="border-y border-border px-3 py-3">
                          <span
                            className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-tight ${
                              site.utilizationStatus === 'booked'
                                ? 'border-success/40 bg-success/15 text-success'
                                : site.utilizationStatus === 'requested'
                                  ? 'border-info/40 bg-info/15 text-info'
                                  : 'border-warning/40 bg-warning/15 text-warning'
                            }`}
                          >
                            {utilizationLabel(site.utilizationStatus)}
                          </span>
                        </td>
                        <td className="whitespace-nowrap border-y border-border px-3 py-3 text-xs font-semibold text-muted">
                          {site.activeBookingCount > 0
                            ? `${site.activeBookingCount} ${t('active', 'actif')}`
                            : `0 ${t('active', 'actif')}`}
                        </td>
                        <td className="whitespace-nowrap rounded-r-lg border-y border-r border-border px-3 py-3 text-right font-bold tabular-nums text-foreground">
                          {formatMoney(
                            site.confirmedRevenue + site.pipelineRevenue,
                            site.currency,
                            locale,
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* VIEW 3: PLATFORM ADMIN MARKETPLACE ANALYTICS                         */}
      {/* ==================================================================== */}
      {!loading && activeKind === 'marketplace_analytics' && marketplaceReport && (
        <div className="mt-6 space-y-6">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-info" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Listed Inventory', 'Inventaire publié')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {marketplaceReport.inventory.listedSites} {t('Sites', 'Sites')}
              </p>
              <p className="mt-1 text-xs font-medium text-info">
                {marketplaceReport.inventory.bookableFaces} {t('bookable faces', 'faces réservables')} ·{' '}
                {marketplaceReport.inventory.marketsCovered} {t('markets', 'marchés')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-success" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Active Organizations', 'Organisations actives')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {marketplaceReport.organizations.total}
              </p>
              <p className="mt-1 text-xs font-medium text-success">
                {marketplaceReport.organizations.mediaPartners} {t('partners', 'partenaires')} ·{' '}
                {marketplaceReport.organizations.agencies} {t('agencies', 'agences')} ·{' '}
                {marketplaceReport.organizations.brands} {t('brands', 'marques')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-primary" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('Confirmed GMV', 'GMV confirmé')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {marketplaceReport.commercial.gmvByCurrency[0]
                  ? formatMoney(
                      marketplaceReport.commercial.gmvByCurrency[0].confirmedTotal,
                      marketplaceReport.commercial.gmvByCurrency[0].currency,
                      locale,
                    )
                  : 'NGN 0'}
              </p>
              <p className="mt-1 text-xs font-medium text-primary">
                {marketplaceReport.commercial.totalBookings} {t('bookings across', 'réservations sur')}{' '}
                {marketplaceReport.commercial.totalCampaigns} {t('campaigns', 'campagnes')}
              </p>
            </div>

            <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
              <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-warning" />
              <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
                {t('POP Intact Rate', 'Taux POP intact')}
              </p>
              <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
                {marketplaceReport.compliance.popIntactPct}%
              </p>
              <p className="mt-1 text-xs font-medium text-warning">
                {marketplaceReport.compliance.openIssues} {t('open issues', 'incidents ouverts')} ·{' '}
                {marketplaceReport.compliance.resolvedIssues} {t('resolved', 'résolus')}
              </p>
            </div>
          </div>

          <div className="grid gap-6 lg:grid-cols-12">
            <div className="rounded-xl border border-border bg-surface p-5 lg:col-span-8">
              <h2 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted">
                <ShieldCheck className="h-4 w-4 text-primary" />
                {t('GMV Rollup by Currency', 'Volume d’affaires par devise')}
              </h2>
              <div className="mt-4 space-y-3">
                {marketplaceReport.commercial.gmvByCurrency.length === 0 ? (
                  <p className="text-sm text-muted">
                    {t('No active commercial bookings recorded yet.', 'Aucune réservation active.')}
                  </p>
                ) : (
                  marketplaceReport.commercial.gmvByCurrency.map((g) => (
                    <div
                      key={g.currency}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 p-4"
                    >
                      <div>
                        <p className="text-base font-extrabold text-foreground">{g.currency}</p>
                        <p className="text-xs text-muted">
                          {t('Confirmed subtotal + VAT', 'Sous-total confirmé + TVA')}:{' '}
                          {formatMoney(g.confirmedTotal, g.currency, locale)}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-xs font-semibold text-warning">
                          {t('Pipeline:', 'Pipeline :')}{' '}
                          {formatMoney(g.pipelineSubtotal, g.currency, locale)}
                        </p>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            <ExportsAndSchedulesSidebar
              runs={runs}
              schedules={schedules}
              locale={locale}
              t={t}
              cadenceLabel={cadenceLabel}
              downloadingId={downloadingId}
              onDownload={handleDownloadRun}
              onOpenSchedule={() => {
                setSchedTitle(
                  t('Weekly OMG WeCA Marketplace Brief', 'Synthèse hebdomadaire OMG WeCA'),
                );
                setScheduleOpen(true);
              }}
              onDeleteSchedule={handleDeleteSchedule}
            />
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* SCHEDULE RECURRING REPORT MODAL                                      */}
      {/* ==================================================================== */}
      {scheduleOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="schedule-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="schedule-modal-title" className="text-lg font-extrabold text-foreground">
                {t('Schedule Recurring Report', 'Planifier un rapport récurrent')}
              </h2>
              <button
                type="button"
                aria-label={t('Close modal', 'Fermer')}
                onClick={() => setScheduleOpen(false)}
                className="rounded-lg p-1.5 text-muted hover:bg-surface-2 hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateSchedule(e)} className="mt-4 space-y-4">
              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-muted">
                  {t('Digest Title', 'Titre du rapport')}
                </label>
                <input
                  type="text"
                  required
                  value={schedTitle}
                  onChange={(e) => setSchedTitle(e.target.value)}
                  placeholder={t('Monday Campaign Delivery Digest', 'Rapport hebdomadaire')}
                  className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-muted">
                    {t('Cadence', 'Fréquence')}
                  </label>
                  <select
                    value={schedCadence}
                    onChange={(e) => setSchedCadence(e.target.value as ReportScheduleCadence)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm text-foreground outline-none focus:border-primary"
                  >
                    <option value="daily">{t('Daily (08:00 UTC)', 'Quotidien')}</option>
                    <option value="weekly">{t('Weekly (Mon 08:00)', 'Hebdomadaire')}</option>
                    <option value="monthly">{t('Monthly (1st 08:00)', 'Mensuel')}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold uppercase tracking-wider text-muted">
                    {t('Format', 'Format')}
                  </label>
                  <select
                    value={schedFormat}
                    onChange={(e) => setSchedFormat(e.target.value as ReportFormat)}
                    className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm text-foreground outline-none focus:border-primary"
                  >
                    <option value="pdf">PDF</option>
                    <option value="csv">CSV</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold uppercase tracking-wider text-muted">
                  {t('Recipient Emails (optional, comma-separated)', 'Destinataires (optionnel)')}
                </label>
                <input
                  type="text"
                  value={schedRecipients}
                  onChange={(e) => setSchedRecipients(e.target.value)}
                  placeholder="director@agency.com, client@brand.com"
                  className="mt-1.5 h-10 w-full rounded-lg border border-border bg-surface-2 px-3 text-sm text-foreground outline-none focus:border-primary"
                />
              </div>

              {scheduleError && (
                <p role="alert" className="text-xs font-semibold text-error">
                  {scheduleError}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setScheduleOpen(false)}
                  className="h-10 rounded-lg border border-border px-4 text-sm font-semibold text-muted hover:text-foreground"
                >
                  {t('Cancel', 'Annuler')}
                </button>
                <button
                  type="submit"
                  disabled={savingSchedule}
                  className="inline-flex h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-white hover:bg-primary-hover disabled:opacity-50"
                >
                  {savingSchedule && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('Save Schedule', 'Enregistrer')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function ExportsAndSchedulesSidebar({
  runs,
  schedules,
  locale,
  t,
  cadenceLabel,
  downloadingId,
  onDownload,
  onOpenSchedule,
  onDeleteSchedule,
  fullWidth = false,
}: {
  runs: ReportRunSummary[];
  schedules: ReportScheduleSummary[];
  locale: string;
  t: (en: string, fr: string) => string;
  cadenceLabel: (c: ReportScheduleCadence) => string;
  downloadingId: string | null;
  onDownload: (run: ReportRunSummary) => Promise<void>;
  onOpenSchedule: () => void;
  onDeleteSchedule: (id: string) => Promise<void>;
  fullWidth?: boolean;
}) {
  return (
    <div
      className={`space-y-5 rounded-xl border border-border bg-surface p-5 ${
        fullWidth ? '' : 'lg:col-span-4'
      }`}
    >
      <div>
        <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
          {t('Export History (Persisted in Storage)', 'Historique des exports')}
        </h2>
        <div className="mt-3 space-y-2.5">
          {runs.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border bg-surface-2 p-4 text-xs text-muted">
              {t(
                'No exports yet. Click Export PDF or Export CSV above to generate your first artifact.',
                'Aucun export. Cliquez sur Exporter PDF ou CSV ci-dessus.',
              )}
            </p>
          ) : (
            runs.slice(0, 6).map((run) => (
              <div
                key={run.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-border bg-surface-2 p-3"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span
                      className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        run.format === 'pdf'
                          ? 'border-primary/40 bg-primary/15 text-primary'
                          : 'border-success/40 bg-success/15 text-success'
                      }`}
                    >
                      {run.format}
                    </span>
                    <p className="truncate text-xs font-bold text-foreground">{run.fileName}</p>
                  </div>
                  <p className="mt-1 text-[11px] text-muted">
                    {formatBytes(run.byteSize)} · {formatUtcTimestamp(run.createdAt, locale)}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={downloadingId === run.id}
                  onClick={() => void onDownload(run)}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-semibold text-foreground transition hover:bg-background disabled:opacity-50"
                >
                  {downloadingId === run.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  {t('Download', 'Télécharger')}
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="border-t border-border pt-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
            {t('Scheduled Recurring Digests', 'Envois récurrents planifiés')}
          </h2>
          <span className="text-xs font-semibold text-muted">{schedules.length}</span>
        </div>

        <div className="mt-3 space-y-2.5">
          {schedules.map((sched) => (
            <div
              key={sched.id}
              className="rounded-xl border border-border bg-surface-2 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2.5 py-0.5 text-[10px] font-bold leading-tight text-info">
                  <CalendarClock className="h-3 w-3 shrink-0" />
                  {cadenceLabel(sched.cadence)}
                </span>
                <button
                  type="button"
                  aria-label={t('Delete schedule', 'Supprimer')}
                  onClick={() => void onDeleteSchedule(sched.id)}
                  className="rounded p-1 text-muted transition hover:bg-error/10 hover:text-error"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
              <p className="mt-2 text-xs font-bold text-foreground">{sched.title}</p>
              <p className="mt-0.5 text-[11px] text-muted">
                {t('Format:', 'Format :')} {sched.format.toUpperCase()}
                {sched.recipients.length > 0 ? ` · ${sched.recipients.length} ${t('recipients', 'destinataires')}` : ''}
              </p>
            </div>
          ))}
        </div>

        <button
          type="button"
          onClick={onOpenSchedule}
          className="mt-4 inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover"
        >
          <Plus className="h-4 w-4" />
          {t('Schedule Recurring Report', 'Planifier un rapport')}
        </button>
      </div>
    </div>
  );
}
