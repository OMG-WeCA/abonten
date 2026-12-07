'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Building2,
  CheckCircle2,
  FileSearch,
  Handshake,
  Landmark,
  Loader2,
  MapPin,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type { PlatformOverviewResponse } from '@abonten/contracts/platform-admin';
import {
  getPlatformOverview,
  moderateAdminBillboardStatus,
} from '../../lib/platform-admin-api';
import { useLocale } from '../LocaleProvider';
import { IssueSeverityBadge, IssueStatusBadge } from '../pop/PopStatusBadge';

function formatMoney(amount: number, currency: string, locale: string): string {
  return `${currency} ${Math.round(amount).toLocaleString(locale === 'fr' ? 'fr-FR' : 'en-US')}`;
}

function formatRelative(iso: string | null | undefined, locale: 'en' | 'fr'): string {
  if (!iso) return '—';
  const diffMin = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (diffMin < 1) return locale === 'fr' ? 'À l’instant' : 'Just now';
  if (diffMin < 60) return locale === 'fr' ? `Il y a ${diffMin}m` : `${diffMin}m ago`;
  const hrs = Math.round(diffMin / 60);
  if (hrs < 48) return locale === 'fr' ? `Il y a ${hrs}h` : `${hrs}h ago`;
  return iso.slice(0, 10);
}

function formatSla(dueAt: string | null, locale: 'en' | 'fr'): string {
  if (!dueAt) return '';
  const diffMs = Date.parse(dueAt) - Date.now();
  if (diffMs <= 0) return locale === 'fr' ? 'SLA dépassé' : 'SLA breached';
  const hrs = Math.floor(diffMs / 3600000);
  const mins = Math.floor((diffMs % 3600000) / 60000);
  return locale === 'fr' ? `SLA : ${hrs}h ${mins}m` : `SLA: ${hrs}h ${mins}m left`;
}

export function AdminCommandCenter() {
  const router = useRouter();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const [data, setData] = useState<PlatformOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [approvingId, setApprovingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const overview = await getPlatformOverview();
      setData(overview);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not load platform overview.', 'Impossible de charger le tableau de bord.'),
      );
    } finally {
      setLoading(false);
    }
  }, [fr]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleQuickApprove = async (siteId: string, code: string) => {
    setApprovingId(siteId);
    setError('');
    setToast('');
    try {
      await moderateAdminBillboardStatus(siteId, { action: 'approve_list' });
      setToast(
        t(
          `Approved & listed ${code} on the live marketplace.`,
          `${code} approuvé et publié sur la place de marché.`,
        ),
      );
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('Approval failed.', 'Échec de l’approbation.'));
    } finally {
      setApprovingId(null);
    }
  };

  const primaryGmv = data?.commercial.gmvByCurrency[0];
  const maxMarketSites = Math.max(1, ...(data?.marketCoverage.map((m) => m.totalSites) ?? [1]));

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-7 sm:px-6">
      {/* Header */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.14em] text-muted">
            <ShieldCheck className="h-4 w-4 text-primary" />
            <span>OMG WeCA</span>
            <span>·</span>
            <span>{t('Super Admin Control Plane', 'Administration plateforme')}</span>
          </div>
          <h1 className="mt-1.5 text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {t('OMG WeCA Platform Command Center', 'Centre de pilotage OMG WeCA')}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            {t(
              'Live marketplace operations across WeCA — billboards, approvals, SLA health, and governance.',
              'Opérations en direct sur WeCA — panneaux, validations, SLA et gouvernance.',
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 lg:shrink-0 lg:flex-nowrap">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-surface px-3.5 text-sm font-semibold text-foreground transition hover:bg-surface-2"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {t('Refresh', 'Actualiser')}
          </button>
          <Link
            href="/admin/governance?tab=rates"
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-surface px-4 text-sm font-semibold text-foreground transition hover:bg-surface-2"
          >
            <Handshake className="h-4 w-4 text-success" />
            {t('Negotiated Rates', 'Tarifs négociés')}
          </Link>
          <Link
            href="/admin/governance"
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg border border-border bg-surface px-4 text-sm font-semibold text-foreground transition hover:bg-surface-2"
          >
            <FileSearch className="h-4 w-4 text-info" />
            {t('Governance & Audit', 'Gouvernance & Audit')}
          </Link>
          <Link
            href="/admin/inventory"
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-primary px-4 text-sm font-bold text-white transition hover:bg-primary-hover"
          >
            <Landmark className="h-4 w-4" />
            {t('Explore All Billboards', 'Tous les panneaux')}
          </Link>
        </div>
      </div>

      {/* Feedback banners */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-error/40 bg-error/10 px-4 py-3 text-sm text-error"
        >
          <span className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            {error}
          </span>
          <button type="button" onClick={() => setError('')} aria-label={t('Dismiss', 'Fermer')}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {toast && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-success"
        >
          <span className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {toast}
          </span>
          <button type="button" onClick={() => setToast('')} aria-label={t('Dismiss', 'Fermer')}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* 4 Live KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <button
          type="button"
          onClick={() => router.push('/admin/inventory')}
          className="relative overflow-hidden rounded-xl border border-border bg-surface p-5 text-left transition hover:border-info/60"
        >
          <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-info" />
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Global Billboards', 'Panneaux globaux')}
          </p>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
            {data ? `${data.inventory.listedSites} / ${data.inventory.totalSites}` : '—'}{' '}
            <span className="text-sm font-bold text-muted">{t('Listed', 'Publiés')}</span>
          </p>
          <p className="mt-1 text-xs font-medium text-info">
            {data?.inventory.pendingReviewSites ?? 0} {t('pending review', 'en attente')} ·{' '}
            {data?.inventory.bookableFaces ?? 0} {t('bookable faces', 'faces réservables')}
          </p>
        </button>

        <button
          type="button"
          onClick={() => router.push('/admin/governance')}
          className="relative overflow-hidden rounded-xl border border-border bg-surface p-5 text-left transition hover:border-success/60"
        >
          <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-success" />
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Active Organizations', 'Organisations actives')}
          </p>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
            {data?.organizations.active ?? '—'}{' '}
            <span className="text-sm font-bold text-muted">{t('Active', 'Actives')}</span>
          </p>
          <p className="mt-1 text-xs font-medium text-success">
            {data?.organizations.mediaPartners ?? 0} {t('partner', 'régie')} ·{' '}
            {data?.organizations.agencies ?? 0} {t('agency', 'agence')} ·{' '}
            {data?.organizations.brands ?? 0} {t('brand', 'marque')}
          </p>
        </button>

        <button
          type="button"
          onClick={() => router.push('/reports')}
          className="relative overflow-hidden rounded-xl border border-border bg-surface p-5 text-left transition hover:border-primary/60"
        >
          <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-primary" />
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Confirmed GMV', 'GMV confirmé')}
          </p>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
            {primaryGmv
              ? formatMoney(primaryGmv.confirmedTotal, primaryGmv.currency, locale)
              : 'NGN 0'}
          </p>
          <p className="mt-1 text-xs font-medium text-primary">
            {primaryGmv
              ? `${t('Pipeline', 'Pipeline')} ${formatMoney(primaryGmv.pipelineSubtotal, primaryGmv.currency, locale)}`
              : t('No active bookings yet', 'Aucune réservation active')}{' '}
            · {data?.commercial.totalBookings ?? 0} {t('bookings', 'réservations')}
          </p>
        </button>

        <div className="relative overflow-hidden rounded-xl border border-border bg-surface p-5">
          <span className="absolute bottom-3 left-0 top-3 w-1 rounded-r bg-warning" />
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('POP & SLA Health', 'Santé POP & SLA')}
          </p>
          <p className="mt-1.5 text-2xl font-extrabold tabular-nums text-foreground">
            {data?.compliance.openIssues ?? 0}{' '}
            <span className="text-sm font-bold text-muted">
              {t(
                (data?.compliance.openIssues ?? 0) === 1 ? 'Open Issue' : 'Open Issues',
                (data?.compliance.openIssues ?? 0) === 1 ? 'Incident ouvert' : 'Incidents ouverts',
              )}
            </span>
          </p>
          <p className="mt-1 text-xs font-medium text-warning">
            {data?.compliance.popIntactPct ?? 0}% {t('POP intact', 'POP intacts')} ·{' '}
            {data?.compliance.breachedSlaIssues ?? 0} {t('SLA breached', 'SLA dépassé')}
          </p>
        </div>
      </div>

      {/* Main 12-Col Grid matching Penpot Frame 1 */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left 8 Cols: Action Needed Queue + Open SLA Issues + Recent Audit Logs */}
        <div className="space-y-6 lg:col-span-8">
          {/* Action Needed: Pending Site Approvals + Open SLA Issues */}
          <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-warning">
                {t(
                  `Action Needed · Sites Awaiting Review (${data?.inventory.pendingReviewSites ?? 0})`,
                  `À traiter · Sites en attente (${data?.inventory.pendingReviewSites ?? 0})`,
                )}
              </h2>
              <Link
                href="/admin/review"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground transition hover:border-primary/50"
              >
                {t('Open Review Queue', 'File de validation')}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {loading ? (
              <div className="h-20 animate-pulse rounded-xl bg-surface-2" />
            ) : !data?.pendingReviewQueue.length ? (
              <div className="flex items-center gap-2 rounded-xl border border-success/30 bg-success/10 px-4 py-3 text-xs font-semibold text-success">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                {t('All submitted partner sites have been reviewed.', 'Tous les sites soumis ont été traités.')}
              </div>
            ) : (
              <div className="space-y-2.5">
                {data.pendingReviewQueue.map((site) => (
                  <div
                    key={site.id}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-surface-2 p-3.5"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-warning/40 bg-warning/15 px-2.5 py-0.5 text-[11px] font-bold leading-tight text-warning">
                          {t('Pending Review', 'En validation')}
                        </span>
                        <p className="truncate text-sm font-bold text-foreground">
                          {site.code} · {site.name}
                        </p>
                      </div>
                      <p className="text-xs text-muted">
                        {site.city}, {site.country} · {site.format} · {site.dimensions} ·{' '}
                        {site.partnerOrgName}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={approvingId === site.id}
                        onClick={() => void handleQuickApprove(site.id, site.code)}
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-success/50 bg-success/15 px-3 text-xs font-bold text-success transition hover:bg-success/25 disabled:opacity-50"
                      >
                        {approvingId === site.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        )}
                        {t('Approve & List', 'Approuver & Publier')}
                      </button>
                      <Link
                        href={`/admin/inventory?siteId=${encodeURIComponent(site.id)}`}
                        className="inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-foreground transition hover:border-primary/50"
                      >
                        {t('Inspect', 'Inspecter')}
                      </Link>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Open Cross-Platform SLA Issues */}
            <div className="border-t border-border pt-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-error">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {t(
                    `Open Cross-Platform SLA Issues (${data?.compliance.openIssues ?? 0})`,
                    `Incidents SLA ouverts sur la plateforme (${data?.compliance.openIssues ?? 0})`,
                  )}
                </h3>
                <Link
                  href="/reports"
                  className="text-xs font-semibold text-muted hover:text-foreground"
                >
                  {t('View Delivery Reports →', 'Voir rapports →')}
                </Link>
              </div>

              {!data?.openSlaIssues.length ? (
                <p className="mt-2.5 text-xs text-muted">
                  {t('Zero open issues across active campaigns.', 'Aucun incident ouvert.')}
                </p>
              ) : (
                <div className="mt-3 space-y-2">
                  {data.openSlaIssues.map((iss) => (
                    <div
                      key={iss.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/40 bg-surface-2 p-3.5"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <IssueStatusBadge status={iss.status} locale={locale} />
                          <IssueSeverityBadge severity={iss.severity} locale={locale} />
                          <span className="truncate text-sm font-bold text-foreground">
                            {iss.siteCode ? `${iss.siteCode} · ` : ''}
                            {iss.summary}
                          </span>
                        </div>
                        <p className="text-xs text-muted">
                          {iss.campaignName ?? t('Campaign', 'Campagne')} ·{' '}
                          {t('Owner:', 'Responsable :')} {iss.partnerOrgName ?? '—'}
                          {iss.dueAt ? ` · ${formatSla(iss.dueAt, locale)}` : ''}
                        </p>
                      </div>
                      <Link
                        href="/admin/inventory"
                        className="inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-lg border border-error/40 bg-error/15 px-3 text-xs font-bold text-error transition hover:bg-error/25"
                      >
                        {t('Inspect Site', 'Voir site')}
                      </Link>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </section>

          {/* Recent Append-Only Audit Logs */}
          <section className="space-y-3 rounded-xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('Recent Append-Only Audit Logs', 'Activité récente du journal d’audit')}
              </h2>
              <Link
                href="/admin/governance?tab=audit"
                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground transition hover:border-primary/50"
              >
                {t('Full Audit Explorer', 'Journal complet')}
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            {!data?.recentAuditLogs.length ? (
              <p className="py-4 text-center text-xs text-muted">
                {t('No audit entries recorded yet.', 'Aucune entrée d’audit.')}
              </p>
            ) : (
              <div className="space-y-2">
                {data.recentAuditLogs.slice(0, 6).map((a) => (
                  <div
                    key={a.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface-2 px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2.5 py-0.5 text-[11px] font-bold leading-tight text-info">
                        {a.action}
                      </span>
                      <span className="font-bold text-foreground">
                        {a.entityType}
                        {a.entityId ? ` · ${a.entityId.slice(0, 8)}` : ''}
                      </span>
                      <span className="text-muted">
                        {a.actorName ?? a.actorEmail ?? t('System', 'Système')}
                        {a.actorOrgName ? ` (${a.actorOrgName})` : ''}
                      </span>
                    </div>
                    <span className="shrink-0 whitespace-nowrap text-[11px] text-muted">
                      {formatRelative(a.createdAt, locale)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Right 4 Cols: Market Coverage + Quick Admin Actions */}
        <div className="space-y-5 lg:col-span-4">
          <section className="space-y-3 rounded-xl border border-border bg-surface p-5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                {t('WeCA Market Inventory Coverage', 'Couverture par marché WeCA')}
              </h2>
              <MapPin className="h-4 w-4 text-primary" />
            </div>

            <div className="space-y-2.5">
              {(data?.marketCoverage ?? []).slice(0, 6).map((m) => {
                const widthPct = Math.max(8, Math.round((m.totalSites / maxMarketSites) * 100));
                const accent =
                  m.listedSites > 0
                    ? m.pendingSites > 0
                      ? 'bg-success'
                      : 'bg-info'
                    : 'bg-warning';
                return (
                  <Link
                    key={`${m.city}-${m.country}`}
                    href={`/admin/inventory?city=${encodeURIComponent(m.city)}`}
                    className="block rounded-xl border border-border bg-surface-2 p-3 transition hover:border-primary/50"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-foreground">
                        {m.city} ({m.country})
                      </span>
                      <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold text-muted">
                        {m.listedSites} {t('listed', 'publiés')}
                        {m.pendingSites > 0 ? ` · ${m.pendingSites} ${t('pending', 'en att.')}` : ''}
                      </span>
                    </div>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface">
                      <div
                        className={`h-full rounded-full ${accent}`}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>

          <section className="space-y-3 rounded-xl border border-border bg-surface p-5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
              {t('Quick Platform Actions', 'Actions rapides plateforme')}
            </h2>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
              <Link
                href="/admin/inventory"
                className="inline-flex h-10 items-center justify-between rounded-lg bg-primary px-3.5 text-xs font-bold text-white transition hover:bg-primary-hover"
              >
                <span className="flex items-center gap-2">
                  <Landmark className="h-4 w-4" />
                  {t('Manage All Billboards', 'Gérer tous les panneaux')}
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
              <Link
                href="/admin/invitations"
                className="inline-flex h-10 items-center justify-between rounded-lg border border-border bg-surface-2 px-3.5 text-xs font-semibold text-foreground transition hover:border-primary/50"
              >
                <span className="flex items-center gap-2">
                  <UserPlus className="h-4 w-4 text-info" />
                  {t('Invite Organization / User', 'Inviter une organisation')}
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-muted" />
              </Link>
              <Link
                href="/admin/governance"
                className="inline-flex h-10 items-center justify-between rounded-lg border border-border bg-surface-2 px-3.5 text-xs font-semibold text-foreground transition hover:border-primary/50"
              >
                <span className="flex items-center gap-2">
                  <Building2 className="h-4 w-4 text-success" />
                  {t('Organizations, Markets & FX', 'Organisations, Marchés & FX')}
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-muted" />
              </Link>
              <Link
                href="/reports"
                className="inline-flex h-10 items-center justify-between rounded-lg border border-border bg-surface-2 px-3.5 text-xs font-semibold text-foreground transition hover:border-primary/50"
              >
                <span className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-warning" />
                  {t('Marketplace GMV & Reports', 'GMV & Rapports exécutifs')}
                </span>
                <ArrowRight className="h-3.5 w-3.5 text-muted" />
              </Link>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
