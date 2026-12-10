'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Calendar,
  ClipboardList,
  Clock,
  FileUp,
  Layers,
  MapPin,
  Moon,
  Plus,
  Search,
  Sun,
} from 'lucide-react';
import type { SavedAgencyPlanningDraft } from '@abonten/contracts/planning-draft';
import type { OrgPlanSummaryItem } from '@abonten/contracts/plan-versions';
import { listPlanningDrafts } from '../../lib/planning-drafts-api';
import { listOrgPlansSummary } from '../../lib/plan-versions-api';
import {
  budgetBasisLabel,
  DEFAULT_COMMERCIAL_CONFIG,
} from '../../lib/plan-commercial';
import { planningDays, planningLastDay } from '../../lib/agency-planning';
import { marketLabel } from '../../lib/markets';
import { formatMoney, parseAmount } from '../../lib/number-format';
import type { OrganizationSummary } from '../auth/AuthProvider';
import type { JourneyLocale } from './JourneyPanels';

export interface MyPlansVersionSummary {
  latestVersionNumber: number;
  status: 'draft' | 'held' | 'sent' | 'approved' | 'superseded' | 'confirmed';
  earliestHoldExpiresAt: string | null;
  heldCount: number;
  totalLines: number;
  againstBudgetAmount: number | null;
  againstBudgetPct: number | null;
  currency: string;
}

function formatShortDate(iso: string, locale: JourneyLocale): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const date = new Date(`${iso}T00:00:00Z`);
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function formatDeadline(iso: string, locale: JourneyLocale): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(date);
}

function deriveDraftStatus(
  item: SavedAgencyPlanningDraft,
  versionMeta?: MyPlansVersionSummary,
  locale: JourneyLocale = 'en',
): { label: string; tone: 'neutral' | 'info' | 'warning' | 'success' } {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  if (versionMeta) {
    switch (versionMeta.status) {
      case 'confirmed':
        return { label: t(`Booked · v${versionMeta.latestVersionNumber}`, `Réservé · v${versionMeta.latestVersionNumber}`), tone: 'success' };
      case 'approved':
        return { label: t(`Approved · v${versionMeta.latestVersionNumber}`, `Approuvé · v${versionMeta.latestVersionNumber}`), tone: 'success' };
      case 'sent':
        return { label: t(`Sent to Client · v${versionMeta.latestVersionNumber}`, `Envoyé client · v${versionMeta.latestVersionNumber}`), tone: 'info' };
      case 'held':
        return { label: t('Held', 'En option'), tone: 'warning' };
      default:
        break;
    }
  }
  const facesCount = item.draft.faces.length;
  const stage = item.draft.commercial?.activeStage;
  if (stage === 'hold_send' && facesCount > 0) {
    return { label: t('Ready to Hold', 'Prêt à bloquer'), tone: 'warning' };
  }
  if (facesCount > 0 || item.draft.modelControls?.studyId) {
    return { label: t('Mix Ready', 'Mix prêt'), tone: 'info' };
  }
  return { label: t('Draft', 'Brouillon'), tone: 'neutral' };
}

export function MyPlansView({
  orgId,
  organizations,
  switchingOrg,
  onSwitchOrg,
  locale,
  onChangeLocale,
  theme,
  onToggleTheme,
  hasUnsavedTabDraft,
  onResumeTabDraft,
  onOpenDraft,
  onOpenCampaign,
  onNewPlan,
  onUploadBrief,
  versionSummaries,
}: {
  orgId: string;
  organizations: OrganizationSummary[];
  switchingOrg: boolean;
  onSwitchOrg: (orgId: string) => void;
  locale: JourneyLocale;
  onChangeLocale: (next: JourneyLocale) => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  hasUnsavedTabDraft: boolean;
  onResumeTabDraft: () => void;
  onOpenDraft: (draftId: string) => void;
  onOpenCampaign?: (campaignId: string) => void;
  onNewPlan: () => void;
  onUploadBrief: () => void;
  versionSummaries?: Record<string, MyPlansVersionSummary>;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const [drafts, setDrafts] = useState<SavedAgencyPlanningDraft[]>([]);
  const [orgPlans, setOrgPlans] = useState<OrgPlanSummaryItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [clientFilter, setClientFilter] = useState<string>('all');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    void Promise.all([
      listPlanningDrafts(orgId, controller.signal),
      listOrgPlansSummary(orgId, controller.signal).catch(() => ({ items: [] as OrgPlanSummaryItem[] })),
    ])
      .then(([draftRes, orgRes]) => {
        if (!controller.signal.aborted) {
          setDrafts(draftRes.items ?? []);
          setOrgPlans(orgRes.items ?? []);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setError(t('Could not load saved plans.', 'Impossible de charger vos plans.'));
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [orgId]);

  const liveVersionSummaries = useMemo(() => {
    const map: Record<string, MyPlansVersionSummary> = { ...(versionSummaries ?? {}) };
    for (const plan of orgPlans) {
      const summary: MyPlansVersionSummary = {
        latestVersionNumber: plan.latestVersionNumber ?? 0,
        status:
          plan.latestVersionStatus === 'confirmed'
            ? 'confirmed'
            : plan.latestVersionStatus === 'approved'
              ? 'approved'
              : plan.latestVersionStatus === 'sent'
                ? 'sent'
                : plan.heldCount > 0 || plan.requestedCount > 0
                  ? 'held'
                  : 'draft',
        earliestHoldExpiresAt: plan.earliestHoldExpiresAt,
        heldCount: plan.heldCount + plan.confirmedCount,
        totalLines: plan.totalLines,
        againstBudgetAmount: plan.againstBudgetAmount,
        againstBudgetPct: plan.againstBudgetPct,
        currency: plan.currency,
      };
      if (plan.sourceDraftId) {
        map[plan.sourceDraftId] = summary;
      }
      map[`campaign:${plan.campaignId}`] = summary;
    }
    return map;
  }, [orgPlans, versionSummaries]);

  const distinctClients = useMemo(() => {
    const set = new Set<string>();
    for (const item of drafts) {
      const c = item.draft.commercial?.clientName?.trim();
      if (c) set.add(c);
    }
    for (const plan of orgPlans) {
      const c = plan.clientName?.trim();
      if (c) set.add(c);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [drafts, orgPlans]);

  const filteredOrgPlans = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orgPlans.filter((plan) => {
      const client = plan.clientName?.trim() || '';
      if (clientFilter !== 'all' && client !== clientFilter) return false;
      if (!q) return true;
      return `${plan.campaignName} ${client} ${plan.countryCode}`.toLowerCase().includes(q);
    });
  }, [orgPlans, search, clientFilter]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return drafts.filter((item) => {
      const client = item.draft.commercial?.clientName?.trim() || '';
      if (clientFilter !== 'all' && client !== clientFilter) return false;
      if (!q) return true;
      const locs = (item.draft.targetLocations ?? []).map((l) => l.name).join(' ');
      const haystack = `${item.name} ${client} ${item.draft.commercial?.campaignName ?? ''} ${locs} ${item.draft.country}`.toLowerCase();
      return haystack.includes(q);
    });
  }, [drafts, search, clientFilter]);

  return (
    <main className="min-h-screen bg-background text-foreground" data-testid="my-plans-view">
      <header className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-2 px-5 py-3">
        <div className="flex items-center gap-3">
          <Link
            href="/dashboard"
            className="text-lg font-black tracking-tight text-foreground no-underline"
            aria-label="Abonten"
          >
            abonten<span className="text-primary">.</span>
          </Link>
          <span className="h-4 w-px bg-border" aria-hidden="true" />
          <span className="text-sm font-semibold text-foreground">
            {t('Media Planner', 'Planificateur Média')}
          </span>
          {organizations.length > 0 && (
            <select
              aria-label={t('Active workspace', 'Espace actif')}
              className="rounded-md border border-border bg-surface px-2.5 py-1 text-xs font-medium text-foreground"
              value={orgId}
              disabled={switchingOrg || organizations.length < 2}
              onChange={(e) => onSwitchOrg(e.target.value)}
            >
              {organizations.map((org) => (
                <option key={org.organizationId} value={org.organizationId}>
                  {org.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/campaigns"
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground no-underline hover:border-primary/50"
          >
            <ClipboardList size={14} aria-hidden="true" />
            <span>{t('Campaigns & Bookings', 'Campagnes')}</span>
          </Link>
          <select
            aria-label={t('Language', 'Langue')}
            className="rounded-md border border-border bg-surface px-2 py-1.5 text-xs font-medium text-foreground"
            value={locale}
            onChange={(e) => onChangeLocale(e.target.value === 'fr' ? 'fr' : 'en')}
          >
            <option value="en">EN</option>
            <option value="fr">FR</option>
          </select>
          <button
            type="button"
            onClick={onToggleTheme}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface text-foreground hover:border-primary/50"
            aria-label={theme === 'dark' ? t('Switch to light mode', 'Thème clair') : t('Switch to dark mode', 'Thème sombre')}
          >
            {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
          </button>
        </div>
      </header>

      <div className="mx-auto max-w-6xl px-5 py-7">
        <div className="flex flex-wrap items-end justify-between gap-4 pb-6">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-muted">
              {t('Agency Planning Desk', 'Bureau de planification agence')}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground">
              {t('My Plans', 'Mes Plans')}
            </h1>
            <p className="mt-1 text-sm text-muted">
              {t(
                'Pick up a client campaign where you left off, check partner hold deadlines, or start a new OOH plan.',
                'Reprenez une campagne client, suivez les délais d’option partenaires ou démarrez un nouveau plan OOH.',
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onUploadBrief}
              data-testid="my-plans-upload-brief"
              className="inline-flex items-center gap-2 rounded-lg border border-border bg-surface px-4 py-2 text-sm font-medium text-foreground hover:border-primary/60"
            >
              <FileUp size={15} aria-hidden="true" />
              <span>{t('Upload Brief', 'Importer un brief')}</span>
            </button>
            <button
              type="button"
              onClick={onNewPlan}
              data-testid="my-plans-new-plan"
              className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-hover"
            >
              <Plus size={16} aria-hidden="true" />
              <span>{t('New Plan', 'Nouveau plan')}</span>
            </button>
          </div>
        </div>

        {hasUnsavedTabDraft && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
            <div className="flex items-center gap-2.5">
              <Clock size={16} className="shrink-0 text-warning" aria-hidden="true" />
              <span>
                <strong className="font-semibold text-foreground">
                  {t('Unsaved plan in this browser tab.', 'Plan non enregistré dans cet onglet.')}
                </strong>{' '}
                <span className="text-muted">
                  {t('Resume directly in the map workspace to continue or save it.', 'Reprenez directement sur la carte pour continuer ou sauvegarder.')}
                </span>
              </span>
            </div>
            <button
              type="button"
              onClick={onResumeTabDraft}
              data-testid="my-plans-resume-tab"
              className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground border border-border hover:border-primary"
            >
              <span>{t('Resume unsaved work', 'Reprendre le brouillon')}</span>
              <ArrowRight size={13} aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative min-w-[240px] flex-1 max-w-md">
            <Search
              size={15}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('Filter by client, campaign, or market…', 'Filtrer par client, campagne ou marché…')}
              className="w-full rounded-lg border border-border bg-surface py-2 pl-9 pr-3 text-sm text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
            />
          </div>

          {distinctClients.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('Filter by client', 'Filtrer par client')}>
              <button
                type="button"
                onClick={() => setClientFilter('all')}
                className={`rounded-full px-3 py-1 text-xs font-medium border ${
                  clientFilter === 'all'
                    ? 'border-primary bg-primary/15 text-foreground'
                    : 'border-border bg-surface text-muted hover:text-foreground'
                }`}
              >
                {t('All clients', 'Tous les clients')} ({drafts.length})
              </button>
              {distinctClients.map((client) => (
                <button
                  key={client}
                  type="button"
                  onClick={() => setClientFilter(client)}
                  className={`rounded-full px-3 py-1 text-xs font-medium border ${
                    clientFilter === client
                      ? 'border-primary bg-primary/15 text-foreground'
                      : 'border-border bg-surface text-muted hover:text-foreground'
                  }`}
                >
                  {client}
                </button>
              ))}
            </div>
          )}
        </div>

        {loading ? (
          <div className="rounded-xl border border-border bg-surface p-8 text-center text-sm text-muted">
            {t('Loading your plans…', 'Chargement de vos plans…')}
          </div>
        ) : error ? (
          <div className="rounded-xl border border-error/40 bg-error/10 p-6 text-center text-sm text-error">
            {error}
          </div>
        ) : filtered.length === 0 && filteredOrgPlans.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border bg-surface p-10 text-center">
            <Layers size={28} className="mx-auto text-muted" aria-hidden="true" />
            <h2 className="mt-3 text-base font-semibold text-foreground">
              {drafts.length === 0
                ? t('No saved plans yet', 'Aucun plan enregistré')
                : t('No plans match this filter', 'Aucun plan ne correspond')}
            </h2>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted">
              {t(
                'Start from a client brief or jump straight into the map workspace to build, hold, and export your first OOH media schedule.',
                'Démarrez depuis un brief client ou ouvrez la carte pour construire, bloquer et exporter votre premier plan média OOH.',
              )}
            </p>
            <div className="mt-5 flex justify-center gap-2.5">
              <button
                type="button"
                onClick={onNewPlan}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white hover:bg-primary-hover"
              >
                <Plus size={15} />
                {t('Start a New Plan', 'Créer un plan')}
              </button>
              <button
                type="button"
                onClick={onUploadBrief}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-medium text-foreground hover:border-primary/60"
              >
                <FileUp size={15} />
                {t('Upload Brief', 'Importer un brief')}
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-6">
            {filteredOrgPlans.length > 0 && (
              <section
                aria-label={t('Agency Active Client Plans', 'Plans clients actifs de l’agence')}
                data-testid="my-plans-org-section"
              >
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                    {t('Agency Active Plans (Shared Team View)', 'Plans actifs agence (partagés)')} (
                    {filteredOrgPlans.length})
                  </h2>
                </div>
                <div className="overflow-hidden rounded-xl border border-border bg-surface">
                  <div className="hidden grid-cols-[2.2fr_1.3fr_1.4fr_1.6fr_auto] gap-4 border-b border-border bg-surface-2 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted md:grid">
                    <span>{t('Client & Campaign', 'Client & Campagne')}</span>
                    <span>{t('Flight', 'Période')}</span>
                    <span>{t('Against Budget', 'Sur le budget')}</span>
                    <span>{t('Holds & Version', 'Options & Version')}</span>
                    <span className="text-right">{t('Action', 'Action')}</span>
                  </div>
                  <ul className="divide-y divide-border">
                    {filteredOrgPlans.map((plan) => {
                      const badge =
                        plan.latestVersionStatus === 'confirmed' || plan.confirmedCount === plan.totalLines && plan.totalLines > 0
                          ? {
                              label: plan.latestVersionNumber
                                ? t(`Confirmed · v${plan.latestVersionNumber}`, `Confirmé · v${plan.latestVersionNumber}`)
                                : t('Booked', 'Réservé'),
                              cls: 'border-success/40 bg-success/10 text-success',
                            }
                          : plan.latestVersionStatus === 'approved'
                            ? {
                                label: t(`Approved · v${plan.latestVersionNumber}`, `Approuvé · v${plan.latestVersionNumber}`),
                                cls: 'border-success/40 bg-success/10 text-success',
                              }
                            : plan.latestVersionStatus === 'sent'
                              ? {
                                  label: t(`Sent to Client · v${plan.latestVersionNumber}`, `Envoyé client · v${plan.latestVersionNumber}`),
                                  cls: 'border-info/40 bg-info/10 text-info',
                                }
                              : plan.heldCount > 0
                                ? {
                                    label: t(`Held (${plan.heldCount}/${plan.totalLines})`, `En option (${plan.heldCount}/${plan.totalLines})`),
                                    cls: 'border-warning/40 bg-warning/10 text-warning',
                                  }
                                : plan.requestedCount > 0
                                  ? {
                                      label: t(`Hold Requested (${plan.requestedCount}/${plan.totalLines})`, `Option demandée (${plan.requestedCount}/${plan.totalLines})`),
                                      cls: 'border-warning/40 bg-warning/10 text-warning',
                                    }
                                  : {
                                      label: t('Planned', 'Planifié'),
                                      cls: 'border-border bg-surface-2 text-muted',
                                    };

                      return (
                        <li
                          key={plan.campaignId}
                          data-testid={`org-plan-row-${plan.campaignId}`}
                          className="grid grid-cols-1 items-center gap-3 px-5 py-4 hover:bg-surface-2/70 md:grid-cols-[2.2fr_1.3fr_1.4fr_1.6fr_auto]"
                        >
                          <div className="min-w-0">
                            <span className="inline-flex items-center rounded-md border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-muted">
                              {plan.clientName || t('Unassigned Client', 'Client non défini')}
                            </span>
                            <p className="mt-1 truncate text-sm font-semibold text-foreground">
                              {plan.campaignName}
                            </p>
                          </div>
                          <div className="text-xs text-muted">
                            {plan.flightStart && plan.flightEnd
                              ? `${formatShortDate(plan.flightStart, locale)} – ${formatShortDate(plan.flightEnd, locale)}`
                              : t('Dates TBC', 'Dates à définir')}
                            <div className="mt-0.5 text-[11px]">
                              {plan.totalLines} {plan.totalLines === 1 ? t('line', 'ligne') : t('lines', 'lignes')}
                            </div>
                          </div>
                          <div className="text-xs space-y-0.5">
                            <div className="font-semibold text-foreground">
                              {plan.againstBudgetAmount != null
                                ? formatMoney(plan.againstBudgetAmount, plan.currency, locale)
                                : '—'}
                              {plan.againstBudgetPct != null && (
                                <span className="ml-1.5 text-muted">({plan.againstBudgetPct}%)</span>
                              )}
                            </div>
                            <div className="text-[11px] text-muted">
                              {budgetBasisLabel(plan.budgetBasis)}
                              {plan.totalBudget != null
                                ? ` · / ${formatMoney(plan.totalBudget, plan.currency, locale)}`
                                : ''}
                            </div>
                          </div>
                          <div className="space-y-1">
                            <span
                              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            {plan.earliestHoldExpiresAt && (
                              <p className="text-[11px] font-medium text-warning">
                                {t(
                                  `Approve by ${formatDeadline(plan.earliestHoldExpiresAt, locale)} UTC or holds lapse`,
                                  `Approuver avant ${formatDeadline(plan.earliestHoldExpiresAt, locale)} UTC`,
                                )}
                              </p>
                            )}
                          </div>
                          <div className="flex justify-end gap-2">
                            {onOpenCampaign ? (
                              <button
                                type="button"
                                data-testid={`open-org-plan-${plan.campaignId}`}
                                onClick={() => onOpenCampaign(plan.campaignId)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary hover:text-primary"
                              >
                                <span>{t('Open in Planner', 'Ouvrir')}</span>
                                <ArrowRight size={13} aria-hidden="true" />
                              </button>
                            ) : plan.sourceDraftId ? (
                              <button
                                type="button"
                                onClick={() => onOpenDraft(plan.sourceDraftId!)}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary hover:text-primary"
                              >
                                <span>{t('Open in Planner', 'Ouvrir')}</span>
                                <ArrowRight size={13} aria-hidden="true" />
                              </button>
                            ) : (
                              <Link
                                href={`/campaigns?id=${encodeURIComponent(plan.campaignId)}`}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground no-underline hover:border-primary hover:text-primary"
                              >
                                <span>{t('Open Campaign', 'Voir campagne')}</span>
                                <ArrowRight size={13} aria-hidden="true" />
                              </Link>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </section>
            )}

            {filtered.length > 0 && (
              <section aria-label={t('Personal Working Drafts', 'Brouillons personnels')}>
                <div className="mb-2 flex items-center justify-between">
                  <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
                    {t('Personal Working Drafts', 'Brouillons personnels')} ({filtered.length})
                  </h2>
                </div>
                <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="hidden grid-cols-[2.2fr_1.4fr_1.4fr_1.4fr_auto] gap-4 border-b border-border bg-surface-2 px-5 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-muted md:grid">
              <span>{t('Client & Campaign', 'Client & Campagne')}</span>
              <span>{t('Market & Flight', 'Marché & Période')}</span>
              <span>{t('Budget & Basis', 'Budget & Base')}</span>
              <span>{t('Status & Holds', 'Statut & Options')}</span>
              <span className="text-right">{t('Action', 'Action')}</span>
            </div>

            <ul className="divide-y divide-border">
              {filtered.map((item) => {
                const commercial = item.draft.commercial ?? DEFAULT_COMMERCIAL_CONFIG;
                const versionMeta =
                  liveVersionSummaries[item.id] ??
                  (commercial.linkedCampaignId
                    ? liveVersionSummaries[`campaign:${commercial.linkedCampaignId}`]
                    : undefined);
                const status = deriveDraftStatus(item, versionMeta, locale);
                const flightDays = planningDays(item.draft.window);
                const lastDay = planningLastDay(item.draft.window.endDate);
                const budgetNum = parseAmount(item.draft.budget);
                const locLabel =
                  item.draft.targetLocations && item.draft.targetLocations.length > 0
                    ? item.draft.targetLocations.map((l) => l.name).slice(0, 2).join(', ')
                    : item.draft.country
                      ? marketLabel(item.draft.country, locale)
                      : t('Market TBC', 'Marché à définir');

                const statusClasses =
                  status.tone === 'success'
                    ? 'border-success/40 bg-success/10 text-success'
                    : status.tone === 'warning'
                      ? 'border-warning/40 bg-warning/10 text-warning'
                      : status.tone === 'info'
                        ? 'border-info/40 bg-info/10 text-info'
                        : 'border-border bg-surface-2 text-muted';

                return (
                  <li
                    key={item.id}
                    className="grid grid-cols-1 items-center gap-3 px-5 py-4 transition-colors hover:bg-surface-2/70 md:grid-cols-[2.2fr_1.4fr_1.4fr_1.4fr_auto]"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="inline-flex items-center rounded-md border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-muted">
                          {commercial.clientName || t('Unassigned Client', 'Client non défini')}
                        </span>
                        <span className="text-[11px] text-muted">
                          {t('Updated', 'Modifié')} {formatShortDate(item.updatedAt.slice(0, 10), locale)}
                        </span>
                      </div>
                      <p className="mt-1 truncate text-sm font-semibold text-foreground">
                        {commercial.campaignName || item.name}
                      </p>
                      {commercial.campaignName && commercial.campaignName !== item.name && (
                        <p className="truncate text-xs text-muted">{item.name}</p>
                      )}
                    </div>

                    <div className="text-xs text-muted space-y-1">
                      <div className="flex items-center gap-1.5 text-foreground font-medium">
                        <MapPin size={13} className="shrink-0 text-muted" aria-hidden="true" />
                        <span className="truncate">{locLabel}</span>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Calendar size={13} className="shrink-0 text-muted" aria-hidden="true" />
                        <span>
                          {flightDays !== null
                            ? `${formatShortDate(item.draft.window.startDate, locale)} – ${formatShortDate(lastDay, locale)} · ${flightDays}d`
                            : t('Dates TBC', 'Dates à définir')}
                        </span>
                      </div>
                    </div>

                    <div className="text-xs space-y-1">
                      <div className="font-semibold text-foreground">
                        {budgetNum !== null && budgetNum > 0
                          ? formatMoney(budgetNum, item.draft.currency, locale)
                          : t('Budget TBC', 'Budget à définir')}
                        {versionMeta?.againstBudgetPct != null && (
                          <span className="ml-1.5 font-medium text-muted">
                            ({versionMeta.againstBudgetPct}% {t('used', 'utilisé')})
                          </span>
                        )}
                      </div>
                      <div className="text-muted">
                        {budgetBasisLabel(commercial.budgetBasis)} · {item.draft.faces.length}{' '}
                        {item.draft.faces.length === 1 ? t('face', 'face') : t('faces', 'faces')}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusClasses}`}
                      >
                        {status.label}
                      </span>
                      {versionMeta?.earliestHoldExpiresAt ? (
                        <p className="text-[11px] font-medium text-warning">
                          {t(
                            `Approve by ${formatDeadline(versionMeta.earliestHoldExpiresAt, locale)} UTC or holds lapse`,
                            `Approuver avant ${formatDeadline(versionMeta.earliestHoldExpiresAt, locale)} UTC`,
                          )}
                        </p>
                      ) : (
                        <p className="text-[11px] text-muted">
                          {versionMeta
                            ? `${versionMeta.heldCount}/${versionMeta.totalLines} ${t('lines held', 'lignes en option')}`
                            : t('No partner holds yet', 'Aucune option partenaire')}
                        </p>
                      )}
                    </div>

                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => onOpenDraft(item.id)}
                        data-testid={`open-draft-${item.id}`}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary hover:text-primary"
                      >
                        <span>{t('Open Plan', 'Ouvrir')}</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
