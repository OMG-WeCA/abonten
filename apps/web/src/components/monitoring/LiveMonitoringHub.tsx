'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Flag,
  History,
  MessageSquare,
  RefreshCw,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import type {
  IssueLifecycleStatus,
  IssueSeverity,
  IssueType,
  MonitoringFaceCard,
  MonitoringIssueSummary,
  MonitoringOverviewResponse,
} from '@abonten/contracts/pop-monitoring';
import {
  addMonitoringIssueComment,
  createMonitoringIssue,
  getMonitoringOverview,
  updateMonitoringIssueStatus,
} from '../../lib/pop-monitoring-api';
import { downloadCampaignQuotePdf } from '../../lib/booking-api';
import { formatMoney } from '../../lib/number-format';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';
import { BookingStatusBadge } from '../booking/BookingStatusBadge';
import {
  GeofenceBadge,
  IssueSeverityBadge,
  IssueStatusBadge,
  PopConditionBadge,
  PopPhotoThumbnail,
} from '../pop/PopStatusBadge';

type MonitoringTab = 'gallery' | 'issues' | 'history';

const ISSUE_STEPS: Array<{ id: IssueLifecycleStatus; en: string; fr: string }> = [
  { id: 'open', en: '1. Open', fr: '1. Ouvert' },
  { id: 'acknowledged', en: '2. Acknowledged', fr: '2. Pris en compte' },
  { id: 'in_progress', en: '3. In Progress', fr: '3. En cours' },
  { id: 'resolved', en: '4. Resolved', fr: '4. Résolu' },
  { id: 'closed', en: '5. Closed', fr: '5. Clos' },
];

const ISSUE_TYPE_OPTIONS: Array<{ value: IssueType; en: string; fr: string }> = [
  { value: 'lighting_issue', en: 'Lighting / Illumination Issue', fr: 'Problème d’éclairage' },
  { value: 'damaged', en: 'Panel / Structure Damaged', fr: 'Panneau endommagé' },
  { value: 'obstructed', en: 'Sightline Obstructed', fr: 'Visibilité obstruée' },
  { value: 'creative_missing', en: 'Creative Missing', fr: 'Visuel absent' },
  { value: 'wrong_creative', en: 'Wrong Creative Displayed', fr: 'Mauvais visuel' },
  { value: 'site_down', en: 'Digital Screen Down', fr: 'Écran hors service' },
  { value: 'client_flag', en: 'Client Review Flag', fr: 'Signalement client' },
  { value: 'other', en: 'Other Concern', fr: 'Autre remarque' },
];

function formatRelativeTime(iso: string | null | undefined, locale: 'en' | 'fr'): string {
  if (!iso) return locale === 'fr' ? 'Aucune preuve' : 'No proofs yet';
  const diffMin = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (diffMin < 1) return locale === 'fr' ? 'À l’instant' : 'Just now';
  if (diffMin < 60) return locale === 'fr' ? `Il y a ${diffMin} min` : `${diffMin}m ago`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return locale === 'fr' ? `Il y a ${hrs} h` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return locale === 'fr' ? `Il y a ${days} j` : `${days}d ago`;
}

function formatSlaCountdown(dueAt: string | null | undefined, locale: 'en' | 'fr'): string | null {
  if (!dueAt) return null;
  const diffMin = Math.floor((Date.parse(dueAt) - Date.now()) / 60000);
  if (!Number.isFinite(diffMin)) return null;
  if (diffMin <= 0) return locale === 'fr' ? 'SLA dépassé' : 'SLA overdue';
  const hrs = Math.floor(diffMin / 60);
  const mins = diffMin % 60;
  return locale === 'fr' ? `SLA : ${hrs}h ${mins}m` : `SLA: ${hrs}h ${mins}m left`;
}

export function LiveMonitoringHub() {
  const { activeOrganization, capabilities } = useAuth();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const [data, setData] = useState<MonitoringOverviewResponse | null>(null);
  const [selectedCampaignId, setSelectedCampaignId] = useState<string | undefined>(undefined);
  const [tab, setTab] = useState<MonitoringTab>('gallery');
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Comment & status state
  const [commentBody, setCommentBody] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  const [updatingStatus, setUpdatingStatus] = useState(false);

  // Flag new issue modal state
  const [flagModalOpen, setFlagModalOpen] = useState(false);
  const [flagBookingId, setFlagBookingId] = useState('');
  const [flagType, setFlagType] = useState<IssueType>('client_flag');
  const [flagSeverity, setFlagSeverity] = useState<IssueSeverity>('high');
  const [flagSummary, setFlagSummary] = useState('');
  const [flagSaving, setFlagSaving] = useState(false);

  // Lightbox photo URL
  const [lightboxUrl, setLightboxUrl] = useState<{ url: string; title: string } | null>(null);

  const canCreateIssue =
    capabilities.includes('ISSUE_CREATE') ||
    capabilities.includes('POP_CAPTURE') ||
    capabilities.includes('POP_MANAGE') ||
    capabilities.includes('PLATFORM_ADMIN');

  const load = useCallback(
    async (campaignId?: string) => {
      setError(null);
      try {
        const res = await getMonitoringOverview(campaignId);
        setData(res);
        setSelectedCampaignId(res.selectedCampaignId ?? undefined);
        setSelectedIssueId((prev) => {
          if (prev && res.issues.some((i) => i.id === prev)) return prev;
          return res.issues[0]?.id ?? null;
        });
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : t('Could not load live campaign monitoring.', 'Impossible de charger le suivi live.'),
        );
      } finally {
        setLoading(false);
      }
    },
    [fr],
  );

  useEffect(() => {
    void load(selectedCampaignId);
  }, [activeOrganization?.organizationId]);

  const selectedIssue: MonitoringIssueSummary | null = useMemo(() => {
    if (!data?.issues.length) return null;
    return data.issues.find((i) => i.id === selectedIssueId) ?? data.issues[0];
  }, [data, selectedIssueId]);

  const openIssues = useMemo(
    () => (data?.issues ?? []).filter((i) => !['resolved', 'closed'].includes(i.status)),
    [data],
  );

  function openFlagModalForFace(face?: MonitoringFaceCard) {
    setFlagBookingId(face?.bookingId ?? data?.faces[0]?.bookingId ?? '');
    setFlagType('client_flag');
    setFlagSeverity('high');
    setFlagSummary('');
    setFlagModalOpen(true);
  }

  async function handleCreateIssue(e: React.FormEvent) {
    e.preventDefault();
    if (!data?.selectedCampaignId || flagSummary.trim().length < 4) return;
    setFlagSaving(true);
    setError(null);
    setMessage(null);
    try {
      const created = await createMonitoringIssue({
        campaignId: data.selectedCampaignId,
        bookingId: flagBookingId || null,
        type: flagType,
        severity: flagSeverity,
        summary: flagSummary.trim(),
      });
      setFlagModalOpen(false);
      setFlagSummary('');
      setSelectedIssueId(created.id);
      setTab('issues');
      setMessage(
        t(
          'Issue flagged and routed to the media partner and agency team.',
          'Incident signalé et transmis à la régie et à l’agence.',
        ),
      );
      await load(data.selectedCampaignId);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not report issue.', 'Impossible de signaler l’incident.'),
      );
    } finally {
      setFlagSaving(false);
    }
  }

  async function handleStatusTransition(nextStatus: IssueLifecycleStatus) {
    if (!selectedIssue) return;
    setUpdatingStatus(true);
    setError(null);
    setMessage(null);
    try {
      await updateMonitoringIssueStatus(selectedIssue.id, nextStatus);
      setMessage(
        t(
          `Issue status updated to "${nextStatus.replaceAll('_', ' ')}".`,
          `Statut de l’incident mis à jour (${nextStatus}).`,
        ),
      );
      await load(data?.selectedCampaignId ?? undefined);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not update issue status.', 'Impossible de mettre à jour le statut.'),
      );
    } finally {
      setUpdatingStatus(false);
    }
  }

  async function handlePostComment(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedIssue || commentBody.trim().length < 2) return;
    setPostingComment(true);
    setError(null);
    try {
      await addMonitoringIssueComment(selectedIssue.id, commentBody.trim());
      setCommentBody('');
      await load(data?.selectedCampaignId ?? undefined);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not post comment.', 'Impossible d’ajouter le commentaire.'),
      );
    } finally {
      setPostingComment(false);
    }
  }

  const summary = data?.summary;
  const viewerType = data?.viewerOrgType;
  const selectedCampaign =
    data?.campaigns.find((c) => c.id === (selectedCampaignId ?? data.selectedCampaignId)) ??
    data?.campaigns[0] ??
    null;
  const compliancePct =
    summary && summary.totalActiveFaces > 0
      ? Math.round((summary.verifiedFaces / summary.totalActiveFaces) * 100)
      : 0;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {t('Live Campaign Monitoring', 'Suivi live des campagnes')}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {t(
              'Daily verified proof of performance across live OOH flights — what is up, verified, and needs attention.',
              'Preuves quotidiennes vérifiées sur vos emplacements — ce qui est affiché, vérifié et à traiter.',
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data && data.campaigns.length > 0 && (
            <select
              aria-label={t('Select campaign', 'Sélectionner une campagne')}
              value={data.selectedCampaignId ?? ''}
              onChange={(e) => {
                setSelectedCampaignId(e.target.value);
                void load(e.target.value);
              }}
              className="min-h-10 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-foreground outline-none focus:border-primary"
            >
              {data.campaigns.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          )}
          <button
            type="button"
            onClick={() => void load(data?.selectedCampaignId ?? undefined)}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-sm font-semibold text-foreground transition hover:bg-surface-2"
          >
            <RefreshCw size={14} aria-hidden="true" />
            {t('Refresh', 'Actualiser')}
          </button>
          {canCreateIssue && data?.selectedCampaignId && (
            <button
              type="button"
              onClick={() => openFlagModalForFace()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-primary px-4 text-sm font-semibold text-white transition hover:bg-primary-hover"
            >
              <Flag size={14} aria-hidden="true" />
              {t('Flag Site Issue', 'Signaler un incident')}
            </button>
          )}
        </div>
      </div>

      {/* Feedback banners */}
      {error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-error/40 bg-error/10 px-4 py-3 text-sm text-error"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle size={16} aria-hidden="true" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} aria-label={t('Dismiss', 'Fermer')}>
            <X size={15} />
          </button>
        </div>
      )}
      {message && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-success"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 size={16} aria-hidden="true" />
            {message}
          </span>
          <button type="button" onClick={() => setMessage(null)} aria-label={t('Dismiss', 'Fermer')}>
            <X size={15} />
          </button>
        </div>
      )}

      {/* Status-first Open Issue Alert Banner (SPEC §5.5: issues first!) */}
      {openIssues.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-error/50 bg-error/10 px-4 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5 text-sm">
            <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-error/50 bg-surface px-2.5 py-0.5 text-xs font-bold leading-tight text-error">
              <ShieldAlert size={13} className="shrink-0" aria-hidden="true" />
              {openIssues.length}{' '}
              {t(
                openIssues.length === 1 ? 'Open Issue' : 'Open Issues',
                openIssues.length === 1 ? 'Incident ouvert' : 'Incidents ouverts',
              )}
            </span>
            <span className="font-semibold text-foreground">{openIssues[0].summary}</span>
            {openIssues[0].dueAt && (
              <span className="whitespace-nowrap text-xs font-semibold text-warning">
                {formatSlaCountdown(openIssues[0].dueAt, locale)}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setSelectedIssueId(openIssues[0].id);
              setTab('issues');
            }}
            className="shrink-0 whitespace-nowrap rounded-lg border border-error/50 bg-error/20 px-3.5 py-1.5 text-xs font-bold text-error transition hover:bg-error/30"
          >
            {t('Inspect Issue →', 'Voir l’incident →')}
          </button>
        </div>
      )}

      {/* Agency Buying Value Delivered — showcases Rack Rate vs Agency Negotiated savings to Client */}
      {selectedCampaign?.commercialValue && selectedCampaign.commercialValue.agencySavings > 0 && (
        <div
          data-testid="client-agency-value-card"
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-success/40 bg-success/10 px-5 py-4"
        >
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center rounded-full border border-success/50 bg-success/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wide text-success">
                {t('Agency Buying Value', 'Valeur négociée par votre agence')}
              </span>
              <span className="text-xs font-semibold text-muted">
                {selectedCampaign.agencyOrgName}
              </span>
            </div>
            <p className="text-sm font-bold text-foreground">
              {t(
                `Saved ${formatMoney(selectedCampaign.commercialValue.agencySavings, selectedCampaign.commercialValue.currency, locale)} (${selectedCampaign.commercialValue.savingsPct}% below standard rack rate)`,
                `${formatMoney(selectedCampaign.commercialValue.agencySavings, selectedCampaign.commercialValue.currency, locale)} économisés (-${selectedCampaign.commercialValue.savingsPct}% sur le tarif public)`,
              )}
            </p>
            <p className="text-xs text-muted">
              {t('Standard Rack Rate:', 'Tarif public (Rack) :')}{' '}
              <span className="line-through">
                {formatMoney(
                  selectedCampaign.commercialValue.rackSubtotal,
                  selectedCampaign.commercialValue.currency,
                  locale,
                )}
              </span>{' '}
              →{' '}
              <strong className="text-foreground">
                {t('Negotiated Media Spend:', 'Coût média négocié :')}{' '}
                {formatMoney(
                  selectedCampaign.commercialValue.negotiatedSubtotal,
                  selectedCampaign.commercialValue.currency,
                  locale,
                )}
              </strong>
            </p>
          </div>
          {(viewerType === 'brand' || viewerType === 'agency') && (
            <button
              type="button"
              onClick={() =>
                void downloadCampaignQuotePdf(
                  selectedCampaign.id,
                  `abonten-value-statement-${selectedCampaign.id.slice(0, 8)}.pdf`,
                )
              }
              className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-success/50 bg-surface px-3.5 text-xs font-bold text-foreground transition hover:border-success hover:text-success"
            >
              {t('Download Value Statement PDF', 'Télécharger l’attestation PDF')}
            </button>
          )}
        </div>
      )}

      {/* 4 Calm Monitoring KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border border-l-4 border-l-success bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Verified Faces', 'Faces vérifiées')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {summary?.verifiedFaces ?? 0} / {summary?.totalActiveFaces ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-success">
            {compliancePct}% {t('proof compliance', 'couverture POP')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-info bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Intact & Live', 'Intact & En ligne')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {summary?.intactFaces ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-info">
            {t('Verified intact via latest POP', 'Confirmées intactes au dernier contrôle')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-error bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Open Issues', 'Incidents ouverts')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {summary?.openIssues ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-error">
            {openIssues[0]?.dueAt
              ? formatSlaCountdown(openIssues[0].dueAt, locale)
              : t('All clear — zero open issues', 'Aucun incident en cours')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-warning bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Latest Synced Proof', 'Dernière preuve')}
          </div>
          <div className="mt-1 text-xl font-extrabold text-foreground">
            {formatRelativeTime(summary?.latestProofAt, locale)}
          </div>
          <div className="mt-1 text-xs font-medium text-warning">
            {t('GPS verified · Immutable audit trail', 'GPS vérifié · Journal immuable')}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 p-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'gallery'}
            onClick={() => setTab('gallery')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'gallery'
                ? 'border border-primary bg-primary/15 text-foreground'
                : 'text-muted hover:bg-surface hover:text-foreground'
            }`}
          >
            <Camera size={13} aria-hidden="true" />
            {t(`Proof Gallery (${data?.faces.length ?? 0})`, `Galerie POP (${data?.faces.length ?? 0})`)}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'issues'}
            onClick={() => setTab('issues')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'issues'
                ? 'border border-primary bg-primary/15 text-foreground'
                : 'text-muted hover:bg-surface hover:text-foreground'
            }`}
          >
            <MessageSquare size={13} aria-hidden="true" />
            {t(
              `Issues & SLA (${data?.issues.length ?? 0})`,
              `Incidents & SLA (${data?.issues.length ?? 0})`,
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'history'}
            onClick={() => setTab('history')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'history'
                ? 'border border-primary bg-primary/15 text-foreground'
                : 'text-muted hover:bg-surface hover:text-foreground'
            }`}
          >
            <History size={13} aria-hidden="true" />
            {t(
              `All Check History (${data?.proofs.length ?? 0})`,
              `Historique complet (${data?.proofs.length ?? 0})`,
            )}
          </button>
        </div>
        <span className="px-2 text-xs text-muted">
          {data?.viewerOrgType === 'brand'
            ? t('Brand Client View · Scoped to your brand', 'Vue Annonceur · Limitée à votre marque')
            : data?.viewerOrgType === 'media_partner'
              ? t('Media Partner View · Owned sites only', 'Vue Régie · Vos sites uniquement')
              : t('Agency View · Owned campaigns', 'Vue Agence · Vos campagnes')}
        </span>
      </div>

      {/* Main Content */}
      {loading ? (
        <div className="rounded-xl border border-border bg-surface p-10 text-center text-sm text-muted">
          {t('Loading live monitoring data…', 'Chargement du suivi live…')}
        </div>
      ) : !data?.campaigns.length ? (
        <div className="rounded-xl border border-dashed border-border bg-surface p-10 text-center text-sm text-muted">
          {t(
            'No active campaigns are linked to this workspace yet.',
            'Aucune campagne active n’est associée à cet espace.',
          )}
        </div>
      ) : tab === 'gallery' ? (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {data.faces.map((face) => {
            const pop = face.latestPop;
            const photo = pop?.photos[0] ?? null;
            const hasIssue = face.openIssueCount > 0 || (pop && pop.status !== 'intact');
            const matchingIssue = data.issues.find((i) => i.bookingId === face.bookingId);

            return (
              <article
                key={face.bookingId}
                className={`flex flex-col overflow-hidden rounded-xl border bg-surface ${
                  hasIssue ? 'border-error/60' : 'border-border'
                }`}
              >
                {/* Card Status Strip (above photo — never overlaps proof imagery) */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-2 px-3.5 py-2.5">
                  {pop ? (
                    <PopConditionBadge status={pop.status} locale={locale} />
                  ) : (
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-warning/40 bg-warning/15 px-2.5 py-0.5 text-xs font-semibold leading-tight text-warning">
                      {t('Awaiting Check', 'En attente')}
                    </span>
                  )}
                  {pop ? (
                    <GeofenceBadge
                      status={pop.integrity.geofenceStatus}
                      distanceMetres={pop.integrity.distanceMetres}
                      locale={locale}
                    />
                  ) : (
                    <BookingStatusBadge status={face.bookingStatus} locale={locale} />
                  )}
                </div>

                {/* Photo Header */}
                <div className="relative h-48 overflow-hidden bg-surface-2">
                  {photo ? (
                    <button
                      type="button"
                      onClick={() =>
                        setLightboxUrl({
                          url: photo.fileUrl,
                          title: `${face.siteCode} · ${face.siteName} (Face ${face.faceLabel})`,
                        })
                      }
                      className="block h-full w-full cursor-zoom-in text-left"
                    >
                      <PopPhotoThumbnail
                        fileUrl={photo.fileUrl}
                        alt={`${face.siteCode} proof`}
                        className="h-48 w-full object-cover transition duration-200 hover:scale-[1.02]"
                      />
                    </button>
                  ) : (
                    <div className="flex h-full flex-col items-center justify-center gap-1.5 text-xs text-muted">
                      <Camera size={22} className="opacity-50" aria-hidden="true" />
                      <span>
                        {t('Awaiting field photo', 'En attente de photo terrain')}
                      </span>
                    </div>
                  )}
                </div>

                {/* Card Body */}
                <div className="flex flex-1 flex-col justify-between space-y-3 p-4">
                  <div className="space-y-2">
                    <div>
                      <h2 className="text-sm font-extrabold text-foreground">
                        {face.siteCode} · {face.siteName}
                      </h2>
                      <p className="mt-0.5 text-xs text-muted">
                        {t('Face', 'Face')} {face.faceLabel} · {face.dimensions} · {face.city} ·{' '}
                        {face.partnerOrgName}
                      </p>
                    </div>

                    <div className="rounded-lg border border-border bg-surface-2 p-2.5 text-xs">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-muted">
                        {pop
                          ? `${pop.checkDate} · ${formatRelativeTime(pop.capturedAt, locale)}`
                          : t('Flight schedule', 'Période')}
                      </div>
                      <p className="mt-1 text-foreground">
                        {pop?.conditionNotes ??
                          t(
                            `Scheduled ${face.startDate} → ${face.endDate} (${face.bookingStatus}).`,
                            `Planifié du ${face.startDate} au ${face.endDate} (${face.bookingStatus}).`,
                          )}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    {matchingIssue ? (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedIssueId(matchingIssue.id);
                          setTab('issues');
                        }}
                        className="flex-1 rounded-lg border border-error/50 bg-error/15 px-3 py-2 text-xs font-semibold text-error transition hover:bg-error/25"
                      >
                        {t('Open Issue Thread', 'Ouvrir l’incident')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setTab('history')}
                        className="flex-1 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs font-semibold text-foreground transition hover:border-primary/50"
                      >
                        {t(`Proof History (${face.popCount})`, `Historique (${face.popCount})`)}
                      </button>
                    )}
                    {canCreateIssue && (
                      <button
                        type="button"
                        onClick={() => openFlagModalForFace(face)}
                        className="rounded-lg border border-border px-3 py-2 text-xs font-semibold text-muted transition hover:border-error/40 hover:text-error"
                      >
                        {t('Flag Issue', 'Signaler')}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ) : tab === 'issues' ? (
        <div className="grid gap-5 lg:grid-cols-[340px_minmax(0,1fr)]">
          {/* Left Issue Queue */}
          <aside className="space-y-2.5 rounded-xl border border-border bg-surface p-4">
            <h2 className="text-[11px] font-bold uppercase tracking-wider text-muted">
              {t(`Issues Queue (${data.issues.length})`, `File d’incidents (${data.issues.length})`)}
            </h2>
            {data.issues.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted">
                {t('Zero issues reported for this campaign.', 'Aucun incident signalé.')}
              </p>
            ) : (
              <ul className="space-y-2">
                {data.issues.map((iss) => {
                  const active = iss.id === selectedIssue?.id;
                  return (
                    <li key={iss.id}>
                      <button
                        type="button"
                        onClick={() => setSelectedIssueId(iss.id)}
                        className={`w-full rounded-lg border p-3 text-left transition ${
                          active
                            ? 'border-primary bg-surface-2 ring-1 ring-primary/30'
                            : 'border-border bg-background/40 hover:border-primary/40 hover:bg-surface-2'
                        }`}
                      >
                        <div className="flex flex-wrap items-center gap-1.5">
                          <IssueStatusBadge status={iss.status} locale={locale} />
                          <IssueSeverityBadge severity={iss.severity} locale={locale} />
                        </div>
                        <div className="mt-2 text-xs font-bold text-foreground">
                          {iss.siteCode ? `${iss.siteCode} · ` : ''}
                          {iss.type.replaceAll('_', ' ')}
                        </div>
                        <p className="mt-0.5 line-clamp-2 text-xs text-muted">{iss.summary}</p>
                        <div className="mt-2 flex items-center justify-between text-[11px] text-muted">
                          <span>{iss.ownerOrgName ?? '—'}</span>
                          <span>
                            {iss.commentCount} {t('comments', 'commentaires')}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>

          {/* Right Issue Detail & Thread */}
          {selectedIssue ? (
            <section className="space-y-5 rounded-xl border border-border bg-surface p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <IssueStatusBadge status={selectedIssue.status} locale={locale} />
                    <IssueSeverityBadge severity={selectedIssue.severity} locale={locale} />
                    {selectedIssue.dueAt &&
                      !['resolved', 'closed'].includes(selectedIssue.status) && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-warning">
                          <Clock size={12} aria-hidden="true" />
                          {formatSlaCountdown(selectedIssue.dueAt, locale)}
                        </span>
                      )}
                  </div>
                  <h2 className="mt-2 text-lg font-extrabold text-foreground">
                    {selectedIssue.summary}
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    {selectedIssue.siteCode
                      ? `${selectedIssue.siteCode} · ${selectedIssue.siteName} (Face ${selectedIssue.faceLabel})`
                      : selectedIssue.campaignName}{' '}
                    · {t('Owner:', 'Responsable :')} {selectedIssue.ownerOrgName ?? '—'}
                  </p>
                </div>
              </div>

              {/* 5-Step Lifecycle Stepper */}
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {ISSUE_STEPS.map((step, idx) => {
                  const currentIdx = ISSUE_STEPS.findIndex((s) => s.id === selectedIssue.status);
                  const state =
                    idx < currentIdx ? 'done' : idx === currentIdx ? 'active' : 'todo';
                  const cls =
                    state === 'done'
                      ? 'border-success/50 bg-success/15 text-success'
                      : state === 'active'
                        ? 'border-warning/60 bg-warning/15 text-warning font-bold'
                        : 'border-border bg-surface-2 text-muted';
                  return (
                    <div
                      key={step.id}
                      className={`rounded-lg border px-2.5 py-2 text-center text-xs ${cls}`}
                    >
                      {fr ? step.fr : step.en}
                    </div>
                  );
                })}
              </div>

              {/* Linked Originating POP Proof */}
              {selectedIssue.originatingPop && (
                <div className="flex flex-wrap items-center gap-4 rounded-xl border border-border bg-surface-2 p-3.5">
                  {selectedIssue.originatingPop.photos[0] && (
                    <div className="h-20 w-32 shrink-0 overflow-hidden rounded-lg border border-border">
                      <PopPhotoThumbnail
                        fileUrl={selectedIssue.originatingPop.photos[0].fileUrl}
                        alt="Originating POP"
                        className="h-20 w-32 object-cover"
                      />
                    </div>
                  )}
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-muted">
                      {t('Originating Proof of Performance Check', 'Contrôle POP d’origine')}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <PopConditionBadge
                        status={selectedIssue.originatingPop.status}
                        locale={locale}
                      />
                      <GeofenceBadge
                        status={selectedIssue.originatingPop.integrity.geofenceStatus}
                        distanceMetres={selectedIssue.originatingPop.integrity.distanceMetres}
                        locale={locale}
                      />
                    </div>
                    {selectedIssue.originatingPop.conditionNotes && (
                      <p className="text-xs text-muted">
                        {selectedIssue.originatingPop.conditionNotes}
                      </p>
                    )}
                  </div>
                </div>
              )}

              {/* Cross-Party Comment Thread */}
              <div className="space-y-3">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                  {t(
                    `Cross-Party Resolution Thread (${selectedIssue.comments.length})`,
                    `Fil de résolution (${selectedIssue.comments.length})`,
                  )}
                </h3>
                {selectedIssue.comments.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted">
                    {t('No comments yet. Post the first update below.', 'Aucun commentaire pour le moment.')}
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {selectedIssue.comments.map((cm) => (
                      <li
                        key={cm.id}
                        className="rounded-xl border border-border border-l-4 border-l-info bg-surface-2 p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-foreground">
                            {cm.authorName}
                            {cm.authorOrgName ? (
                              <span className="font-normal text-muted"> · {cm.authorOrgName}</span>
                            ) : null}
                          </span>
                          <span className="text-[11px] text-muted">
                            {formatRelativeTime(cm.createdAt, locale)}
                          </span>
                        </div>
                        <p className="mt-1.5 text-sm text-foreground">{cm.body}</p>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Reply Form + Lifecycle Controls */}
              <form onSubmit={(e) => void handlePostComment(e)} className="space-y-3">
                <textarea
                  rows={2}
                  required
                  minLength={2}
                  value={commentBody}
                  onChange={(e) => setCommentBody(e.target.value)}
                  placeholder={t(
                    'Write an update for the client, agency, and media partner…',
                    'Rédigez une mise à jour pour le client, l’agence et la régie…',
                  )}
                  className="w-full rounded-lg border border-border bg-surface-2 p-3 text-sm text-foreground outline-none focus:border-primary"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedIssue.status === 'open' && (
                      <button
                        type="button"
                        disabled={updatingStatus}
                        onClick={() => void handleStatusTransition('acknowledged')}
                        className="rounded-lg border border-info/50 bg-info/15 px-3 py-2 text-xs font-semibold text-info hover:bg-info/25"
                      >
                        {t('Acknowledge', 'Prendre en compte')}
                      </button>
                    )}
                    {['open', 'acknowledged'].includes(selectedIssue.status) && (
                      <button
                        type="button"
                        disabled={updatingStatus}
                        onClick={() => void handleStatusTransition('in_progress')}
                        className="rounded-lg border border-warning/50 bg-warning/15 px-3 py-2 text-xs font-semibold text-warning hover:bg-warning/25"
                      >
                        {t('Mark In Progress', 'En cours')}
                      </button>
                    )}
                    {['open', 'acknowledged', 'in_progress'].includes(selectedIssue.status) && (
                      <button
                        type="button"
                        disabled={updatingStatus}
                        onClick={() => void handleStatusTransition('resolved')}
                        className="rounded-lg border border-success/50 bg-success/15 px-3 py-2 text-xs font-semibold text-success hover:bg-success/25"
                      >
                        {t('Mark Resolved', 'Marquer résolu')}
                      </button>
                    )}
                    {selectedIssue.status === 'resolved' && (
                      <button
                        type="button"
                        disabled={updatingStatus}
                        onClick={() => void handleStatusTransition('closed')}
                        className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs font-semibold text-foreground hover:border-primary/50"
                      >
                        {t('Close Issue', 'Clôturer')}
                      </button>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={postingComment || commentBody.trim().length < 2}
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
                  >
                    <Send size={13} aria-hidden="true" />
                    {postingComment ? t('Posting…', 'Envoi…') : t('Post Comment', 'Commenter')}
                  </button>
                </div>
              </form>
            </section>
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-surface p-10 text-center text-sm text-muted">
              {t('Select an issue from the queue to inspect its thread.', 'Sélectionnez un incident.')}
            </div>
          )}
        </div>
      ) : (
        /* Full Immutable Check History */
        <div className="space-y-2.5 rounded-xl border border-border bg-surface p-5">
          <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
            {t(
              `Immutable POP Audit Timeline (${data.proofs.length})`,
              `Journal immuable des contrôles POP (${data.proofs.length})`,
            )}
          </h2>
          {data.proofs.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted">
              {t('No synced POP checks yet.', 'Aucun contrôle POP synchronisé.')}
            </p>
          ) : (
            <ul className="space-y-2.5">
              {data.proofs.map((pop) => (
                <li
                  key={pop.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-2 p-3.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    {pop.photos[0] && (
                      <button
                        type="button"
                        onClick={() =>
                          setLightboxUrl({
                            url: pop.photos[0].fileUrl,
                            title: `${pop.siteCode} · ${pop.checkDate}`,
                          })
                        }
                        className="h-14 w-24 shrink-0 overflow-hidden rounded-md border border-border"
                      >
                        <PopPhotoThumbnail
                          fileUrl={pop.photos[0].fileUrl}
                          alt={pop.siteCode}
                          className="h-14 w-24 object-cover"
                        />
                      </button>
                    )}
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <PopConditionBadge status={pop.status} locale={locale} />
                        <GeofenceBadge
                          status={pop.integrity.geofenceStatus}
                          distanceMetres={pop.integrity.distanceMetres}
                          locale={locale}
                        />
                        {pop.integrity.supersedesPopId && (
                          <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2 py-0.5 text-[10px] font-semibold leading-tight text-info">
                            {t('Appended Correction', 'Correction ajoutée')}
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-bold text-foreground">
                        {pop.siteCode} · {pop.siteName} (Face {pop.faceLabel}) · {pop.checkDate}
                      </div>
                      {pop.conditionNotes && (
                        <p className="text-xs text-muted">{pop.conditionNotes}</p>
                      )}
                    </div>
                  </div>
                  <span className="text-xs text-muted">
                    {formatRelativeTime(pop.capturedAt, locale)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {/* Flag Issue Modal */}
      {flagModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('Flag Site Issue', 'Signaler un incident')}
        >
          <form
            onSubmit={(e) => void handleCreateIssue(e)}
            className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-foreground">
                  {t('Flag Site Issue', 'Signaler un incident')}
                </h3>
                <p className="mt-0.5 text-xs text-muted">
                  {t(
                    'Routes immediately to the owning media partner and agency team with an SLA clock.',
                    'Transmis immédiatement à la régie et à l’agence avec suivi SLA.',
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setFlagModalOpen(false)}
                className="text-muted hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-muted">{t('Site / Face', 'Site / Face')}</span>
              <select
                value={flagBookingId}
                onChange={(e) => setFlagBookingId(e.target.value)}
                className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
              >
                {(data?.faces ?? []).map((f) => (
                  <option key={f.bookingId} value={f.bookingId}>
                    {f.siteCode} · {f.siteName} (Face {f.faceLabel})
                  </option>
                ))}
              </select>
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted">{t('Issue Type', 'Type')}</span>
                <select
                  value={flagType}
                  onChange={(e) => setFlagType(e.target.value as IssueType)}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  {ISSUE_TYPE_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {fr ? o.fr : o.en}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted">{t('Severity', 'Gravité')}</span>
                <select
                  value={flagSeverity}
                  onChange={(e) => setFlagSeverity(e.target.value as IssueSeverity)}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  <option value="low">{t('Low', 'Basse')}</option>
                  <option value="medium">{t('Medium', 'Moyenne')}</option>
                  <option value="high">{t('High (24h SLA)', 'Haute (24h)')}</option>
                  <option value="critical">{t('Critical (6h SLA)', 'Critique (6h)')}</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-muted">
                {t('Summary *', 'Description *')}
              </span>
              <textarea
                required
                minLength={4}
                rows={3}
                value={flagSummary}
                onChange={(e) => setFlagSummary(e.target.value)}
                placeholder={t(
                  'Describe what needs attention on this site…',
                  'Décrivez l’anomalie constatée…',
                )}
                className="w-full rounded-lg border border-border bg-surface-2 p-2.5 text-sm text-foreground outline-none focus:border-primary"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setFlagModalOpen(false)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-semibold text-muted hover:text-foreground"
              >
                {t('Cancel', 'Annuler')}
              </button>
              <button
                type="submit"
                disabled={flagSaving || flagSummary.trim().length < 4}
                className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
              >
                {flagSaving ? t('Submitting…', 'Envoi…') : t('Submit Issue', 'Envoyer')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Photo Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/90 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          onClick={() => setLightboxUrl(null)}
        >
          <div
            className="max-w-4xl space-y-3 rounded-xl border border-border bg-surface p-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4">
              <span className="text-sm font-bold text-foreground">{lightboxUrl.title}</span>
              <button
                type="button"
                onClick={() => setLightboxUrl(null)}
                className="text-muted hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>
            <PopPhotoThumbnail
              fileUrl={lightboxUrl.url}
              alt={lightboxUrl.title}
              className="max-h-[75vh] w-full rounded-lg object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
