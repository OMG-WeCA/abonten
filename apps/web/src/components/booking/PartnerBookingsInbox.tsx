'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  DollarSign,
  ExternalLink,
  Image as ImageIcon,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type {
  BookingLineItem,
  CreativeSummary,
  PartnerBookingsInboxResponse,
} from '@abonten/contracts/booking-workflow';
import {
  cancelBooking,
  confirmBooking,
  grantBookingHold,
  listPartnerBookingRequests,
  openCreativeFile,
  reviewCampaignCreative,
} from '../../lib/booking-api';
import { formatMoney } from '../../lib/number-format';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';
import { BookingStatusBadge, formatHoldCountdown } from './BookingStatusBadge';

type PartnerTab = 'requested' | 'held' | 'confirmed' | 'all';

function dayNumber(isoDate: string): number {
  return Math.floor(Date.parse(`${isoDate}T00:00:00Z`) / 86400000);
}

export function PartnerBookingsInbox() {
  const { activeOrganization, capabilities } = useAuth();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const isPartner = activeOrganization?.type === 'media_partner';
  const canApprove = capabilities.includes('BOOKING_APPROVE');
  const canCancelConfirmed = capabilities.includes('BOOKING_CANCEL');

  const [data, setData] = useState<PartnerBookingsInboxResponse | null>(null);
  const [tab, setTab] = useState<PartnerTab>('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Counter-rate + Hold modal
  const [counterTarget, setCounterTarget] = useState<BookingLineItem | null>(null);
  const [counterRate, setCounterRate] = useState('');
  const [counterHoldHours, setCounterHoldHours] = useState(48);
  const [counterNotes, setCounterNotes] = useState('');
  const [counterSaving, setCounterSaving] = useState(false);

  // Decline / Cancel modal
  const [declineTarget, setDeclineTarget] = useState<BookingLineItem | null>(null);
  const [declineReason, setDeclineReason] = useState('');
  const [declineSaving, setDeclineSaving] = useState(false);

  // Creative review state
  const [reviewingCreativeId, setReviewingCreativeId] = useState<string | null>(null);

  async function handleCreativeDecision(cr: CreativeSummary, decision: 'approved' | 'rejected') {
    const notes =
      decision === 'rejected'
        ? (window.prompt(
            t('Revision note for the agency (optional):', 'Note de révision pour l’agence (optionnel) :'),
          ) ?? undefined)
        : undefined;
    setReviewingCreativeId(cr.id);
    setError(null);
    setMessage(null);
    try {
      await reviewCampaignCreative(cr.id, { decision, notes });
      setMessage(
        decision === 'approved'
          ? t(`Creative "${cr.name}" approved.`, `Création « ${cr.name} » approuvée.`)
          : t(`Revision requested for "${cr.name}".`, `Révision demandée pour « ${cr.name} ».`),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not update creative review.', 'Impossible de valider la création.'),
      );
    } finally {
      setReviewingCreativeId(null);
    }
  }

  const load = useCallback(async () => {
    if (!isPartner) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const res = await listPartnerBookingRequests();
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not load partner booking requests.', 'Impossible de charger les demandes.'),
      );
    } finally {
      setLoading(false);
    }
  }, [isPartner, fr]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleItems = useMemo(() => {
    const list = data?.items ?? [];
    if (tab === 'requested') return list.filter((b) => b.status === 'requested');
    if (tab === 'held') return list.filter((b) => b.status === 'held');
    if (tab === 'confirmed') return list.filter((b) => b.status === 'confirmed' || b.status === 'live');
    return list;
  }, [data, tab]);

  // Compute timeline bounds across calendar rows
  const timelineWindow = useMemo(() => {
    const rows = data?.calendar ?? [];
    const allDates: number[] = [];
    for (const row of rows) {
      for (const blk of row.blocks) {
        allDates.push(dayNumber(blk.startDate), dayNumber(blk.endDate));
      }
    }
    if (!allDates.length) return null;
    const minDay = Math.min(...allDates) - 2;
    const maxDay = Math.max(...allDates) + 2;
    const span = Math.max(14, maxDay - minDay);
    const fmt = (d: number) =>
      new Date(d * 86400000).toLocaleDateString(fr ? 'fr-FR' : 'en-US', {
        month: 'short',
        day: 'numeric',
        timeZone: 'UTC',
      });
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((p) => ({
      pct: p * 100,
      label: fmt(Math.round(minDay + p * span)),
    }));
    return { minDay, span, ticks };
  }, [data, fr]);

  async function handleQuickHold(booking: BookingLineItem, hours: number) {
    setBusyId(booking.id);
    setError(null);
    setMessage(null);
    try {
      await grantBookingHold(booking.id, { holdHours: hours });
      setMessage(
        t(
          `Granted ${hours}h hold on ${booking.siteCode} (Face ${booking.faceLabel}) for ${booking.agencyOrgName}.`,
          `Option de ${hours}h accordée sur ${booking.siteCode} (Face ${booking.faceLabel}).`,
        ),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not grant hold.', 'Impossible d’accorder l’option.'),
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleConfirm(booking: BookingLineItem) {
    setBusyId(booking.id);
    setError(null);
    setMessage(null);
    try {
      await confirmBooking(booking.id);
      setMessage(
        t(
          `Confirmed ${booking.siteCode} (Face ${booking.faceLabel}). Quote issued to ${booking.agencyOrgName}.`,
          `${booking.siteCode} (Face ${booking.faceLabel}) confirmée. Devis émis.`,
        ),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not confirm booking.', 'Impossible de confirmer la réservation.'),
      );
    } finally {
      setBusyId(null);
    }
  }

  async function handleCounterSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!counterTarget) return;
    const parsedRate = Number(counterRate);
    if (!Number.isFinite(parsedRate) || parsedRate <= 0) return;
    setCounterSaving(true);
    setError(null);
    setMessage(null);
    try {
      await grantBookingHold(counterTarget.id, {
        holdHours: counterHoldHours,
        counterRate: parsedRate,
        notes: counterNotes.trim() || undefined,
      });
      setMessage(
        t(
          `Updated rate and granted ${counterHoldHours}h hold on ${counterTarget.siteCode}.`,
          `Tarif ajusté et option de ${counterHoldHours}h accordée sur ${counterTarget.siteCode}.`,
        ),
      );
      setCounterTarget(null);
      setCounterNotes('');
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not submit counter rate.', 'Impossible d’envoyer la contre-offre.'),
      );
    } finally {
      setCounterSaving(false);
    }
  }

  async function handleDeclineSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!declineTarget || declineReason.trim().length < 3) return;
    setDeclineSaving(true);
    setError(null);
    setMessage(null);
    try {
      await cancelBooking(declineTarget.id, declineReason.trim());
      setMessage(
        t(
          `Declined / cancelled booking for ${declineTarget.siteCode} (Face ${declineTarget.faceLabel}).`,
          `Réservation refusée / annulée pour ${declineTarget.siteCode} (Face ${declineTarget.faceLabel}).`,
        ),
      );
      setDeclineTarget(null);
      setDeclineReason('');
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not decline booking.', 'Impossible de refuser la demande.'),
      );
    } finally {
      setDeclineSaving(false);
    }
  }

  if (!isPartner) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12">
        <div className="rounded-xl border border-border bg-surface p-8">
          <h1 className="text-xl font-bold text-foreground">
            {t('Partner Bookings Inbox', 'Boîte de réception des réservations')}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {t(
              'Switch to a media partner workspace to review incoming agency booking requests and holds.',
              'Passez sur un espace régie partenaire pour gérer les demandes de réservation.',
            )}
          </p>
        </div>
      </div>
    );
  }

  const counts = data?.counts;
  const pipelineEntries = Object.entries(data?.pipelineByCurrency ?? {});
  const tabs: Array<{ id: PartnerTab; label: string; count: number }> = [
    {
      id: 'all',
      label: t('All Bookings', 'Toutes'),
      count: counts?.total ?? 0,
    },
    {
      id: 'requested',
      label: t('Pending Requests', 'Demandes en attente'),
      count: counts?.requested ?? 0,
    },
    {
      id: 'held',
      label: t('Active Holds', 'Options actives'),
      count: counts?.held ?? 0,
    },
    {
      id: 'confirmed',
      label: t('Confirmed & Live', 'Confirmées / En ligne'),
      count: (counts?.confirmed ?? 0) + (counts?.live ?? 0),
    },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {t('Partner Bookings Inbox', 'Boîte de réception des réservations')}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {t(
              'Review incoming agency requests, grant time-boxed holds, counter rates, or confirm faces with atomic conflict protection.',
              'Traitez les demandes agences, accordez des options temporisées, proposez un tarif ou confirmez sans double réservation.',
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-sm font-semibold text-foreground transition hover:bg-surface-2"
        >
          <RefreshCw size={15} aria-hidden="true" />
          {t('Refresh', 'Actualiser')}
        </button>
      </div>

      {/* Banners */}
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

      {/* 4 Partner KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border border-l-4 border-l-info bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Pending Requests', 'Demandes en attente')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {counts?.requested ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-info">
            {t('Awaiting hold or confirmation', 'En attente de décision')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-warning bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Active Holds', 'Options actives')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {counts?.held ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-warning">
            {t('Auto-releases on expiry', 'Libération automatique à expiration')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-success bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Confirmed & Live', 'Confirmées & En ligne')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {(counts?.confirmed ?? 0) + (counts?.live ?? 0)}
          </div>
          <div className="mt-1 text-xs font-medium text-success">
            {t('Locked flights with issued quotes', 'Campagnes confirmées avec devis émis')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-primary bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Active Pipeline Value', 'Valeur du pipeline')}
          </div>
          <div className="mt-1 text-xl font-extrabold tabular-nums text-foreground">
            {pipelineEntries.length > 0
              ? pipelineEntries.map(([cur, amt]) => formatMoney(amt, cur, locale)).join(' + ')
              : formatMoney(0, activeOrganization?.defaultCurrency ?? 'NGN', locale)}
          </div>
          <div className="mt-1 text-xs font-medium text-primary">
            {t('Active requests, holds & confirmed', 'Demandes, options et confirmations')}
          </div>
        </div>
      </div>

      {/* Filter Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface-2 p-2">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist">
          {tabs.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(item.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'border border-primary bg-primary/15 text-foreground'
                    : 'text-muted hover:bg-surface hover:text-foreground'
                }`}
              >
                {item.label} ({item.count})
              </button>
            );
          })}
        </div>
        <span className="inline-flex items-center gap-1.5 px-2 text-xs font-semibold text-success">
          <ShieldCheck size={14} aria-hidden="true" />
          {t('Auto-expire stale holds: Active', 'Expiration auto des options : Active')}
        </span>
      </div>

      {/* Request Cards */}
      {loading ? (
        <div className="rounded-xl border border-border bg-surface p-10 text-center text-sm text-muted">
          {t('Loading booking requests…', 'Chargement des demandes…')}
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-surface p-10 text-center text-sm text-muted">
          {t('No booking requests in this view.', 'Aucune demande dans cet onglet.')}
        </div>
      ) : (
        <div className="space-y-3">
          {visibleItems.map((b) => {
            const busy = busyId === b.id;
            const hasConflict = b.conflictCount > 0 || b.blackoutCount > 0;
            const countdown =
              b.status === 'held' ? formatHoldCountdown(b.holdExpiresAt, locale) : null;
            const accent =
              b.status === 'requested'
                ? 'border-l-info'
                : b.status === 'held'
                  ? 'border-l-warning'
                  : b.status === 'confirmed' || b.status === 'live'
                    ? 'border-l-success'
                    : 'border-l-border';

            return (
              <article
                key={b.id}
                className={`space-y-3 rounded-xl border border-border border-l-4 ${accent} bg-surface p-4`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <BookingStatusBadge status={b.status} locale={locale} />
                    <h2 className="text-base font-extrabold text-foreground">
                      {b.siteCode} · {b.siteName} · {t('Face', 'Face')} {b.faceLabel}
                    </h2>
                    {b.status !== 'cancelled' && (
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-tight ${
                          hasConflict
                            ? 'border-error/40 bg-error/15 text-error'
                            : 'border-success/40 bg-success/15 text-success'
                        }`}
                      >
                        {hasConflict ? (
                          <>
                            <AlertTriangle size={11} aria-hidden="true" />
                            {t('Overlap detected', 'Conflit détecté')}
                          </>
                        ) : (
                          <>
                            <CheckCircle2 size={11} aria-hidden="true" />
                            {t('Zero Conflict · Bookable', 'Sans conflit · Réservable')}
                          </>
                        )}
                      </span>
                    )}
                  </div>
                  <div className="text-lg font-extrabold tabular-nums text-foreground">
                    {b.rate !== null ? formatMoney(b.rate, b.currency, locale) : '—'}
                  </div>
                </div>

                <div className="space-y-1 text-xs text-muted">
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span>
                      {t('Agency:', 'Agence :')}{' '}
                      <strong className="text-foreground">{b.agencyOrgName}</strong>
                    </span>
                    <span>
                      {t('Brand Client:', 'Annonceur :')}{' '}
                      <strong className="text-foreground">
                        {b.clientName ?? t('Unassigned', 'Non assigné')}
                      </strong>
                    </span>
                    <span>
                      {t('Campaign:', 'Campagne :')}{' '}
                      <strong className="text-foreground">{b.campaignName}</strong>
                    </span>
                  </p>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      <Calendar size={12} aria-hidden="true" />
                      {b.startDate} → {b.endDate} ({b.days}d)
                    </span>
                    <span>
                      {b.format} · {b.dimensions} · {b.city}
                    </span>
                    {countdown && (
                      <span className="inline-flex items-center gap-1 font-semibold text-warning">
                        <Clock size={12} aria-hidden="true" />
                        {countdown}
                      </span>
                    )}
                  </p>
                  {b.cancelledReason && (
                    <p className="text-error">
                      {t('Cancellation / Decline Reason:', 'Motif :')} {b.cancelledReason}
                    </p>
                  )}
                </div>

                {/* Partner Action Controls */}
                {b.status === 'requested' && canApprove && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy || hasConflict}
                      onClick={() => void handleQuickHold(b, 48)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-warning/50 bg-warning/15 px-3 text-xs font-semibold text-warning transition hover:bg-warning/25 disabled:opacity-50"
                    >
                      <Clock size={13} aria-hidden="true" />
                      {t('Grant 48h Hold', 'Accorder option 48h')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || hasConflict}
                      onClick={() => {
                        setCounterTarget(b);
                        setCounterRate(b.rate ? String(b.rate) : '');
                        setCounterHoldHours(48);
                        setCounterNotes('');
                      }}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 text-xs font-semibold text-foreground transition hover:border-primary/50 disabled:opacity-50"
                    >
                      <DollarSign size={13} aria-hidden="true" />
                      {t('Counter Rate', 'Contre-offre')}
                    </button>
                    <button
                      type="button"
                      disabled={busy || hasConflict}
                      onClick={() => void handleConfirm(b)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-white transition hover:bg-primary-hover disabled:opacity-50"
                    >
                      <CheckCircle2 size={13} aria-hidden="true" />
                      {t('Confirm Booking', 'Confirmer')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDeclineTarget(b);
                        setDeclineReason('');
                      }}
                      className="inline-flex min-h-9 items-center rounded-lg border border-error/40 bg-error/10 px-3 text-xs font-semibold text-error transition hover:bg-error/20 disabled:opacity-50"
                    >
                      {t('Decline', 'Refuser')}
                    </button>
                  </div>
                )}

                {b.status === 'held' && canApprove && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleQuickHold(b, 72)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-warning/50 bg-warning/15 px-3 text-xs font-semibold text-warning transition hover:bg-warning/25 disabled:opacity-50"
                    >
                      <Clock size={13} aria-hidden="true" />
                      {t('Extend Hold (72h)', 'Prolonger (72h)')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleConfirm(b)}
                      className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-white transition hover:bg-primary-hover disabled:opacity-50"
                    >
                      <CheckCircle2 size={13} aria-hidden="true" />
                      {t('Confirm Booking', 'Confirmer')}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDeclineTarget(b);
                        setDeclineReason('');
                      }}
                      className="inline-flex min-h-9 items-center rounded-lg border border-error/40 bg-error/10 px-3 text-xs font-semibold text-error transition hover:bg-error/20 disabled:opacity-50"
                    >
                      {t('Cancel Hold', 'Annuler l’option')}
                    </button>
                  </div>
                )}

                {b.status === 'confirmed' && canCancelConfirmed && (
                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setDeclineTarget(b);
                        setDeclineReason('');
                      }}
                      className="inline-flex min-h-9 items-center rounded-lg border border-border bg-surface-2 px-3 text-xs font-semibold text-muted transition hover:border-error/40 hover:text-error"
                    >
                      {t('Cancel Confirmed Booking', 'Annuler la confirmation')}
                    </button>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Face Availability Timeline */}
      {data && data.calendar.length > 0 && timelineWindow && (
        <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted">
              {t('Face Availability Timeline', 'Calendrier de disponibilité des faces')}
            </h2>
            <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold">
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-success/40 bg-success/15 px-2.5 py-0.5 leading-tight text-success">
                {t('Confirmed', 'Confirmé')}
              </span>
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-warning/40 bg-warning/15 px-2.5 py-0.5 leading-tight text-warning">
                {t('Held', 'Option')}
              </span>
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-info/40 bg-info/15 px-2.5 py-0.5 leading-tight text-info">
                {t('Requested', 'Demandé')}
              </span>
              <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-border bg-surface-2 px-2.5 py-0.5 leading-tight text-muted">
                {t('Blackout', 'Indisponible')}
              </span>
            </div>
          </div>

          <div className="space-y-3 overflow-x-auto">
            <div className="min-w-[680px] space-y-2.5">
              {/* Date axis header */}
              <div className="grid grid-cols-[240px_1fr] items-center gap-4">
                <div className="text-[11px] font-semibold text-muted">{t('Site / Face', 'Site / Face')}</div>
                <div className="relative h-5">
                  {timelineWindow.ticks.map((tick) => (
                    <span
                      key={tick.pct}
                      style={{ left: `${tick.pct}%` }}
                      className="absolute -translate-x-1/2 text-[11px] font-medium text-muted"
                    >
                      {tick.label}
                    </span>
                  ))}
                </div>
              </div>

              {data.calendar.map((row) => (
                <div
                  key={row.faceId}
                  className="grid grid-cols-[240px_1fr] items-center gap-4"
                >
                  <div className="truncate text-xs font-semibold text-foreground">
                    {row.siteCode} · {t('Face', 'Face')} {row.faceLabel}
                    <span className="block truncate text-[11px] font-normal text-muted">
                      {row.siteName}
                    </span>
                  </div>
                  <div className="relative h-8 rounded-lg border border-border bg-surface-2">
                    {row.blocks.map((blk) => {
                      const leftPct = Math.max(
                        0,
                        ((dayNumber(blk.startDate) - timelineWindow.minDay) / timelineWindow.span) *
                          100,
                      );
                      const widthPct = Math.max(
                        4,
                        Math.min(
                          100 - leftPct,
                          ((dayNumber(blk.endDate) - dayNumber(blk.startDate)) /
                            timelineWindow.span) *
                            100,
                        ),
                      );
                      const barCls =
                        blk.kind === 'blackout'
                          ? 'border-border bg-surface text-muted'
                          : blk.status === 'confirmed' || blk.status === 'live'
                            ? 'border-success/60 bg-success/20 text-success'
                            : blk.status === 'held'
                              ? 'border-warning/60 bg-warning/20 text-warning'
                              : 'border-info/60 bg-info/20 text-info';
                      return (
                        <div
                          key={blk.id}
                          title={`${blk.label} (${blk.startDate} → ${blk.endDate})`}
                          style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          className={`absolute top-1 flex h-6 items-center overflow-hidden rounded-md border px-2 text-[11px] font-bold ${barCls}`}
                        >
                          <span className="truncate">{blk.label}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Creative Artwork Review Queue */}
      {data && (data.creatives ?? []).length > 0 && (
        <section className="space-y-4 rounded-xl border border-border bg-surface p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
                <ImageIcon size={16} className="text-primary" aria-hidden="true" />
                {t('Creative Artwork Approvals', 'Validation des créations publicitaires')}
              </h2>
              <p className="mt-0.5 text-xs text-muted">
                {t(
                  'Review agency-uploaded print and digital artwork before flight installation.',
                  'Vérifiez les créations print et LED avant la pose sur vos panneaux.',
                )}
              </p>
            </div>
            <span className="rounded-full border border-border bg-surface-2 px-3 py-1 text-xs font-bold text-muted">
              {(data.creatives ?? []).length} {t('files', 'fichiers')}
            </span>
          </div>

          <div className="divide-y divide-border rounded-lg border border-border bg-surface-2">
            {(data.creatives ?? []).map((cr) => {
              const busyCr = reviewingCreativeId === cr.id;
              return (
                <div
                  key={cr.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-bold text-foreground">{cr.name}</span>
                      <BookingStatusBadge status={cr.status} locale={locale} />
                    </div>
                    <p className="mt-0.5 text-xs text-muted">
                      {cr.campaignName ?? t('Campaign', 'Campagne')}
                      {cr.siteName ? ` · ${cr.siteName} (Face ${cr.faceLabel})` : ''}
                      {cr.dimensions ? ` · ${cr.dimensions}` : ''}
                    </p>
                    {cr.reviewNotes && (
                      <p className="mt-1 text-[11px] text-warning">{cr.reviewNotes}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {cr.storageRef && (
                      <button
                        type="button"
                        onClick={() => void openCreativeFile(cr.id)}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-border bg-surface px-2.5 text-xs font-semibold text-foreground hover:border-info/50 hover:text-info"
                      >
                        <ExternalLink size={12} />
                        {t('Preview', 'Voir')}
                      </button>
                    )}
                    {canApprove && cr.status !== 'approved' && (
                      <button
                        type="button"
                        disabled={busyCr}
                        onClick={() => void handleCreativeDecision(cr, 'approved')}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-success px-3 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50"
                      >
                        <CheckCircle2 size={12} />
                        {t('Approve', 'Approuver')}
                      </button>
                    )}
                    {canApprove && cr.status !== 'rejected' && (
                      <button
                        type="button"
                        disabled={busyCr}
                        onClick={() => void handleCreativeDecision(cr, 'rejected')}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-error/40 bg-error/10 px-2.5 text-xs font-semibold text-error hover:bg-error/20 disabled:opacity-50"
                      >
                        {t('Request Revision', 'Refuser')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Counter Rate Modal */}
      {counterTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('Counter Rate & Grant Hold', 'Proposer un tarif et accorder option')}
        >
          <form
            onSubmit={(e) => void handleCounterSubmit(e)}
            className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-foreground">
                  {t('Counter Rate & Grant Hold', 'Contre-offre et option')}
                </h3>
                <p className="mt-0.5 text-xs text-muted">
                  {counterTarget.siteCode} · {counterTarget.siteName} · Face {counterTarget.faceLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCounterTarget(null)}
                className="text-muted hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted">
                  {t(`Revised Rate (${counterTarget.currency}) *`, `Tarif proposé (${counterTarget.currency}) *`)}
                </span>
                <input
                  type="number"
                  required
                  min={1}
                  step="any"
                  value={counterRate}
                  onChange={(e) => setCounterRate(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted">
                  {t('Hold duration (hours)', 'Durée d’option (heures)')}
                </span>
                <select
                  value={counterHoldHours}
                  onChange={(e) => setCounterHoldHours(Number(e.target.value))}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm text-foreground outline-none focus:border-primary"
                >
                  <option value={24}>24h</option>
                  <option value={48}>48h</option>
                  <option value={72}>72h</option>
                </select>
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-muted">
                {t('Partner notes (optional)', 'Notes partenaire (optionnel)')}
              </span>
              <textarea
                rows={2}
                value={counterNotes}
                onChange={(e) => setCounterNotes(e.target.value)}
                placeholder={t(
                  'e.g. Prime festive December surcharge included…',
                  'ex. Tarif haute saison décembre inclus…',
                )}
                className="w-full rounded-lg border border-border bg-surface-2 p-2.5 text-sm text-foreground outline-none focus:border-primary"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCounterTarget(null)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-semibold text-muted hover:text-foreground"
              >
                {t('Cancel', 'Annuler')}
              </button>
              <button
                type="submit"
                disabled={counterSaving}
                className="rounded-lg bg-primary px-3.5 py-2 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
              >
                {counterSaving
                  ? t('Sending…', 'Envoi…')
                  : t('Send Counter & Grant Hold', 'Envoyer et accorder option')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Decline / Cancel Modal */}
      {declineTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('Decline or cancel booking', 'Refuser ou annuler la réservation')}
        >
          <form
            onSubmit={(e) => void handleDeclineSubmit(e)}
            className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-foreground">
                  {declineTarget.status === 'requested'
                    ? t('Decline Request', 'Refuser la demande')
                    : t('Cancel Booking', 'Annuler la réservation')}
                </h3>
                <p className="mt-0.5 text-xs text-muted">
                  {declineTarget.siteCode} · {declineTarget.siteName} · Face {declineTarget.faceLabel}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDeclineTarget(null)}
                className="text-muted hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-muted">
                {t('Reason *', 'Motif *')}
              </span>
              <textarea
                required
                minLength={3}
                rows={3}
                value={declineReason}
                onChange={(e) => setDeclineReason(e.target.value)}
                placeholder={t(
                  'Provide a clear reason for the agency (recorded in audit log)…',
                  'Indiquez le motif pour l’agence (enregistré dans le journal d’audit)…',
                )}
                className="w-full rounded-lg border border-border bg-surface-2 p-2.5 text-sm text-foreground outline-none focus:border-primary"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeclineTarget(null)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-semibold text-muted hover:text-foreground"
              >
                {t('Keep', 'Conserver')}
              </button>
              <button
                type="submit"
                disabled={declineSaving || declineReason.trim().length < 3}
                className="rounded-lg bg-error px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {declineSaving ? t('Saving…', 'Enregistrement…') : t('Confirm', 'Confirmer')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
