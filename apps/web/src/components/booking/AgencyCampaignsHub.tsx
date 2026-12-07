'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileCheck2,
  Image as ImageIcon,
  PencilLine,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AgencyCampaignBookingDetail,
  AgencyCampaignsBookingListResponse,
  BookingLineItem,
} from '@abonten/contracts/booking-workflow';
import {
  addCampaignCreative,
  amendBooking,
  cancelBooking,
  confirmBooking,
  deleteCampaignCreative,
  downloadCampaignInvoicePdf,
  downloadCampaignQuotePdf,
  issueCampaignInvoice,
  listAgencyCampaigns,
  markQuotePaid,
  openCreativeFile,
  uploadCampaignCreative,
} from '../../lib/booking-api';
import { formatMoney } from '../../lib/number-format';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';
import { BookingStatusBadge, formatHoldCountdown } from './BookingStatusBadge';

export function AgencyCampaignsHub() {
  const searchParams = useSearchParams();
  const initialId = searchParams.get('id');
  const { activeOrganization, capabilities } = useAuth();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const isAgency = activeOrganization?.type === 'agency';
  const canConfirmHold = capabilities.includes('BOOKING_REQUEST');
  const canCancelConfirmed = capabilities.includes('BOOKING_CANCEL');
  const canEditCampaign = capabilities.includes('CAMPAIGN_EDIT');

  const [data, setData] = useState<AgencyCampaignsBookingListResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(initialId);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [busyBookingId, setBusyBookingId] = useState<string | null>(null);

  // Cancel modal state
  const [cancelTarget, setCancelTarget] = useState<BookingLineItem | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelSubmitting, setCancelSubmitting] = useState(false);

  // Amend modal state (date extension / site swap)
  const [amendTarget, setAmendTarget] = useState<BookingLineItem | null>(null);
  const [amendType, setAmendType] = useState<'date_extension' | 'site_swap'>('date_extension');
  const [amendStartDate, setAmendStartDate] = useState('');
  const [amendEndDate, setAmendEndDate] = useState('');
  const [amendNewFaceId, setAmendNewFaceId] = useState('');
  const [amendReason, setAmendReason] = useState('');
  const [amendSubmitting, setAmendSubmitting] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [invoicingBusy, setInvoicingBusy] = useState(false);

  // Creative assignment form state
  const [creativeFormOpen, setCreativeFormOpen] = useState(false);
  const [creativeName, setCreativeName] = useState('');
  const [creativeFaceId, setCreativeFaceId] = useState('');
  const [creativeFileRef, setCreativeFileRef] = useState('');
  const [creativeFile, setCreativeFile] = useState<File | null>(null);
  const [creativeDimensions, setCreativeDimensions] = useState('');
  const [creativeStatus, setCreativeStatus] = useState<'draft' | 'uploaded' | 'approved'>('uploaded');
  const [creativeSaving, setCreativeSaving] = useState(false);

  const load = useCallback(async () => {
    if (!isAgency) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const res = await listAgencyCampaigns();
      setData(res);
      setSelectedId((prev) => {
        if (initialId && res.items.some((c) => c.id === initialId)) return initialId;
        if (prev && res.items.some((c) => c.id === prev)) return prev;
        return res.items[0]?.id ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not load campaigns and bookings.', 'Impossible de charger les campagnes.'),
      );
    } finally {
      setLoading(false);
    }
  }, [initialId, isAgency, fr]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedCampaign: AgencyCampaignBookingDetail | null = useMemo(() => {
    if (!data?.items.length) return null;
    return data.items.find((c) => c.id === selectedId) ?? data.items[0];
  }, [data, selectedId]);

  async function handleConfirmBooking(booking: BookingLineItem) {
    setBusyBookingId(booking.id);
    setError(null);
    setActionMessage(null);
    try {
      await confirmBooking(booking.id);
      setActionMessage(
        t(
          `Confirmed ${booking.siteName} (Face ${booking.faceLabel}). Quote issued.`,
          `${booking.siteName} (Face ${booking.faceLabel}) confirmée. Devis émis.`,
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
      setBusyBookingId(null);
    }
  }

  async function handleCancelSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelTarget || cancelReason.trim().length < 3) return;
    setCancelSubmitting(true);
    setError(null);
    setActionMessage(null);
    try {
      await cancelBooking(cancelTarget.id, cancelReason.trim());
      setActionMessage(
        t(
          `Cancelled ${cancelTarget.siteName} (Face ${cancelTarget.faceLabel}).`,
          `${cancelTarget.siteName} (Face ${cancelTarget.faceLabel}) annulée.`,
        ),
      );
      setCancelTarget(null);
      setCancelReason('');
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not cancel booking.', 'Impossible d’annuler la réservation.'),
      );
    } finally {
      setCancelSubmitting(false);
    }
  }

  async function handleAmendSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!amendTarget || amendReason.trim().length < 3) return;
    setAmendSubmitting(true);
    setError(null);
    setActionMessage(null);
    try {
      await amendBooking(amendTarget.id, {
        amendmentType: amendType,
        reason: amendReason.trim(),
        newStartDate: amendStartDate || undefined,
        newEndDate: amendEndDate || undefined,
        ...(amendType === 'site_swap' && amendNewFaceId.trim()
          ? { newFaceId: amendNewFaceId.trim() }
          : {}),
      });
      setActionMessage(
        t(
          `Booking amendment recorded for ${amendTarget.siteName} (quote synced & audited).`,
          `Modification enregistrée pour ${amendTarget.siteName} (devis synchronisé et audité).`,
        ),
      );
      setAmendTarget(null);
      setAmendReason('');
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not amend booking.', 'Impossible de modifier la réservation.'),
      );
    } finally {
      setAmendSubmitting(false);
    }
  }

  async function handleDownloadQuotePdf(mode: 'quote' | 'invoice' = 'quote') {
    if (!selectedCampaign) return;
    setDownloadingPdf(true);
    setError(null);
    try {
      const slug = selectedCampaign.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);
      if (mode === 'invoice') {
        await downloadCampaignInvoicePdf(
          selectedCampaign.id,
          `abonten-invoice-${slug || 'campaign'}.pdf`,
        );
      } else {
        await downloadCampaignQuotePdf(
          selectedCampaign.id,
          `abonten-quote-${slug || 'campaign'}.pdf`,
        );
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not download PDF.', 'Impossible de télécharger le PDF.'),
      );
    } finally {
      setDownloadingPdf(false);
    }
  }

  async function handleIssueInvoice() {
    if (!selectedCampaign) return;
    setInvoicingBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const res = await issueCampaignInvoice(selectedCampaign.id);
      setActionMessage(
        t(
          `Invoice ${res.invoiceNumber} issued (${formatMoney(res.total, res.currency, locale)}).`,
          `Facture ${res.invoiceNumber} émise (${formatMoney(res.total, res.currency, locale)}).`,
        ),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not issue invoice.', 'Impossible d’émettre la facture.'),
      );
    } finally {
      setInvoicingBusy(false);
    }
  }

  async function handleMarkPaid() {
    if (!selectedCampaign) return;
    const target = selectedCampaign.quotes.find(
      (q) => q.status === 'invoiced' || q.status === 'issued',
    );
    if (!target) return;
    const ref =
      window.prompt(
        t('Payment reference (e.g. WIRE-NGN-2026-08421):', 'Référence de paiement :'),
        'WIRE-SETTLED',
      ) ?? undefined;
    if (ref === undefined) return;
    setInvoicingBusy(true);
    setError(null);
    setActionMessage(null);
    try {
      const res = await markQuotePaid(target.id, ref.trim() || undefined);
      setActionMessage(
        t(
          `Payment settled${res.invoiceNumber ? ` for ${res.invoiceNumber}` : ''}.`,
          `Paiement enregistré${res.invoiceNumber ? ` pour ${res.invoiceNumber}` : ''}.`,
        ),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not mark invoice paid.', 'Impossible de marquer comme payé.'),
      );
    } finally {
      setInvoicingBusy(false);
    }
  }

  async function handleAddCreative(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedCampaign) return;
    if (!creativeFile && creativeName.trim().length < 2) return;
    setCreativeSaving(true);
    setError(null);
    setActionMessage(null);
    try {
      if (creativeFile) {
        await uploadCampaignCreative(selectedCampaign.id, {
          file: creativeFile,
          name: creativeName.trim() || creativeFile.name,
          faceId: creativeFaceId || null,
          dimensions: creativeDimensions.trim() || null,
        });
      } else {
        await addCampaignCreative(selectedCampaign.id, {
          name: creativeName.trim(),
          faceId: creativeFaceId || null,
          fileRef: creativeFileRef.trim() || null,
          dimensions: creativeDimensions.trim() || null,
          status: creativeStatus,
        });
      }
      setCreativeName('');
      setCreativeFaceId('');
      setCreativeFileRef('');
      setCreativeFile(null);
      setCreativeDimensions('');
      setCreativeFormOpen(false);
      setActionMessage(
        creativeFile
          ? t(
              'Artwork uploaded to storage and submitted for partner review.',
              'Création importée et envoyée pour validation partenaire.',
            )
          : t('Creative artwork assigned.', 'Création assignée à la campagne.'),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not assign creative.', 'Impossible d’assigner la création.'),
      );
    } finally {
      setCreativeSaving(false);
    }
  }

  async function handleDeleteCreative(creativeId: string) {
    setError(null);
    try {
      await deleteCampaignCreative(creativeId);
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not remove creative.', 'Impossible de supprimer la création.'),
      );
    }
  }

  if (!isAgency) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12">
        <div className="rounded-xl border border-border bg-surface p-8">
          <h1 className="text-xl font-bold text-foreground">
            {t('Agency Campaigns & Bookings', 'Campagnes et réservations agence')}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {t(
              'Switch to an agency workspace to manage campaigns, holds, quotes, and creative assignments.',
              'Passez sur un espace agence pour gérer les campagnes, options, devis et créations.',
            )}
          </p>
        </div>
      </div>
    );
  }

  const summary = data?.summary;
  const committedEntries = Object.entries(summary?.committedSpendByCurrency ?? {});
  const nextHoldLabel = formatHoldCountdown(summary?.nextHoldExpiry, locale);

  // Quote totals for selected campaign (Rack default vs Agency Negotiated savings + Invoicing)
  const issuedQuotes = (selectedCampaign?.quotes ?? []).filter(
    (q) => q.status === 'issued' || q.status === 'invoiced' || q.status === 'paid',
  );
  const draftQuotes = (selectedCampaign?.quotes ?? []).filter((q) => q.status === 'draft');
  const activeQuotes = (selectedCampaign?.quotes ?? []).filter((q) => q.status !== 'void');
  const confirmedSubtotal = issuedQuotes.reduce((s, q) => s + q.subtotal, 0);
  const confirmedTaxes = issuedQuotes.reduce((s, q) => s + q.taxes, 0);
  const confirmedTotal = issuedQuotes.reduce((s, q) => s + q.total, 0);
  const pendingPipeline = draftQuotes.reduce((s, q) => s + q.subtotal, 0);
  const totalRackSubtotal = activeQuotes.reduce((s, q) => s + (q.rackSubtotal ?? q.subtotal), 0);
  const totalNetSubtotal = activeQuotes.reduce((s, q) => s + q.subtotal, 0);
  const totalAgencySavings = Math.max(0, Math.round((totalRackSubtotal - totalNetSubtotal) * 100) / 100);
  const totalSavingsPct =
    totalRackSubtotal > 0 && totalAgencySavings > 0
      ? Math.round((totalAgencySavings / totalRackSubtotal) * 1000) / 10
      : 0;
  const activeInvoiceNumber =
    activeQuotes.find((q) => q.invoiceNumber)?.invoiceNumber ?? null;
  const hasIssuableQuote = activeQuotes.some((q) => q.status === 'issued');
  const hasPayableInvoice = activeQuotes.some((q) => q.status === 'invoiced');
  const allFirmPaid = issuedQuotes.length > 0 && issuedQuotes.every((q) => q.status === 'paid');
  const sampleFxRef = selectedCampaign?.quotes.find((q) => q.fxRateRef)?.fxRateRef ?? null;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      {/* Page header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {t('Campaigns & Bookings', 'Campagnes et réservations')}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {t(
              'Track live partner holds, confirm bookings with locked FX quotes, and assign creative artwork.',
              'Suivez les options partenaires, confirmez vos réservations avec devis figé et assignez vos créations.',
            )}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-sm font-semibold text-foreground transition hover:bg-surface-2"
          >
            <RefreshCw size={15} aria-hidden="true" />
            {t('Refresh', 'Actualiser')}
          </button>
          <Link
            href="/planner?new=1"
            className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-white transition hover:bg-primary-hover"
          >
            <Plus size={16} aria-hidden="true" />
            {t('Plan New Campaign', 'Nouvelle campagne')}
          </Link>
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
      {actionMessage && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm text-success"
        >
          <span className="flex items-center gap-2">
            <CheckCircle2 size={16} aria-hidden="true" />
            {actionMessage}
          </span>
          <button
            type="button"
            onClick={() => setActionMessage(null)}
            aria-label={t('Dismiss', 'Fermer')}
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* 4 KPI cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-border border-l-4 border-l-info bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Active Campaigns', 'Campagnes actives')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {summary?.activeCampaigns ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-info">
            {t(
              `${summary?.pendingRequests ?? 0} pending partner requests`,
              `${summary?.pendingRequests ?? 0} demandes en attente`,
            )}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-warning bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Active Holds', 'Options actives')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {summary?.activeHolds ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-warning">
            {nextHoldLabel ?? t('No expiring holds', 'Aucune option en cours')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-success bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Confirmed Faces', 'Faces confirmées')}
          </div>
          <div className="mt-1 text-2xl font-extrabold tabular-nums text-foreground">
            {summary?.confirmedFaces ?? 0}
          </div>
          <div className="mt-1 text-xs font-medium text-success">
            {t('Zero scheduling conflicts', 'Aucun conflit de calendrier')}
          </div>
        </div>

        <div className="rounded-xl border border-border border-l-4 border-l-primary bg-surface p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Committed Spend', 'Budget engagé')}
          </div>
          <div className="mt-1 text-xl font-extrabold tabular-nums text-foreground">
            {committedEntries.length > 0
              ? committedEntries.map(([cur, amt]) => formatMoney(amt, cur, locale)).join(' + ')
              : formatMoney(0, activeOrganization?.defaultCurrency ?? 'NGN', locale)}
          </div>
          <div className="mt-1 text-xs font-medium text-primary">
            {t('Issued quote subtotal (FX locked)', 'Sous-total devis émis (FX figé)')}
          </div>
        </div>
      </div>

      {/* Main split workspace */}
      {loading ? (
        <div className="rounded-xl border border-border bg-surface p-10 text-center text-sm text-muted">
          {t('Loading campaigns and bookings…', 'Chargement des campagnes et réservations…')}
        </div>
      ) : !data?.items.length ? (
        <div className="rounded-xl border border-dashed border-border bg-surface p-10 text-center">
          <h2 className="text-lg font-bold text-foreground">
            {t('No campaigns yet', 'Aucune campagne pour le moment')}
          </h2>
          <p className="mx-auto mt-2 max-w-md text-sm text-muted">
            {t(
              'Build a shortlist in the Planner and click Review & Launch Campaign to submit partner hold requests.',
              'Créez une sélection dans le Planificateur puis lancez une demande d’option partenaire.',
            )}
          </p>
          <Link
            href="/planner"
            className="mt-4 inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover"
          >
            {t('Open Planner', 'Ouvrir le planificateur')}
          </Link>
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[310px_minmax(0,1fr)]">
          {/* Left Campaign Sidebar */}
          <aside className="space-y-2.5 rounded-xl border border-border bg-surface p-4">
            <h2 className="text-[11px] font-bold uppercase tracking-wider text-muted">
              {t(`Your Campaigns (${data.items.length})`, `Vos campagnes (${data.items.length})`)}
            </h2>
            <ul className="space-y-2">
              {data.items.map((c) => {
                const active = c.id === selectedCampaign?.id;
                const activeCount = c.bookings.filter((b) => b.status !== 'cancelled').length;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedId(c.id)}
                      className={`w-full rounded-lg border p-3 text-left transition ${
                        active
                          ? 'border-primary bg-surface-2 ring-1 ring-primary/30'
                          : 'border-border bg-background/40 hover:border-primary/40 hover:bg-surface-2'
                      }`}
                    >
                      <div className="font-bold text-sm text-foreground">{c.name}</div>
                      <div className="mt-0.5 text-xs text-muted">
                        {c.clientName ?? t('Internal / Unassigned client', 'Client non spécifié')}
                      </div>
                      <div className="mt-2.5 flex items-center justify-between gap-2">
                        <BookingStatusBadge status={c.status} locale={locale} />
                        <span className="text-[11px] text-muted tabular-nums">
                          {activeCount} {t(activeCount === 1 ? 'face' : 'faces', activeCount === 1 ? 'face' : 'faces')}
                        </span>
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>

          {/* Right Campaign Detail Canvas */}
          {selectedCampaign && (
            <section className="space-y-5 rounded-xl border border-border bg-surface p-5">
              {/* Detail Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <h2 className="text-xl font-extrabold text-foreground">{selectedCampaign.name}</h2>
                  <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <span>
                      {t('Client:', 'Client :')}{' '}
                      <strong className="text-foreground">
                        {selectedCampaign.clientName ?? t('Unassigned', 'Non assigné')}
                      </strong>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Calendar size={12} aria-hidden="true" />
                      {selectedCampaign.flightStart ?? '—'} → {selectedCampaign.flightEnd ?? '—'}
                    </span>
                    <span>
                      {t('Currency:', 'Devise :')} <strong>{selectedCampaign.currency}</strong>
                    </span>
                  </p>
                </div>
                <BookingStatusBadge status={selectedCampaign.status} locale={locale} />
              </div>

              {/* Per-face Bookings Table */}
              <div className="space-y-2.5">
                <h3 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                  {t('Booked & Requested Faces', 'Faces demandées et réservées')}
                </h3>
                <div className="space-y-2">
                  {selectedCampaign.bookings.map((b) => {
                    const countdown = b.status === 'held' ? formatHoldCountdown(b.holdExpiresAt, locale) : null;
                    const busy = busyBookingId === b.id;
                    const canCancelRow =
                      ['requested', 'held'].includes(b.status) ||
                      (b.status === 'confirmed' && canCancelConfirmed);
                    return (
                      <div
                        key={b.id}
                        className="grid gap-3 rounded-lg border border-border bg-surface-2 p-3.5 md:grid-cols-[minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,0.9fr)_auto] md:items-center"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold text-foreground">
                            {b.siteCode} · {b.siteName}
                          </div>
                          <div className="mt-0.5 text-xs text-muted">
                            {t('Face', 'Face')} {b.faceLabel} · {b.dimensions} · {b.city} · {b.partnerOrgName}
                          </div>
                          <div className="mt-0.5 text-[11px] text-muted tabular-nums">
                            {b.startDate} → {b.endDate} ({b.days}d)
                          </div>
                          {b.cancelledReason && (
                            <div className="mt-1 text-xs text-error">
                              {t('Reason:', 'Motif :')} {b.cancelledReason}
                            </div>
                          )}
                        </div>

                        <div className="space-y-1">
                          <BookingStatusBadge status={b.status} locale={locale} />
                          {countdown && (
                            <div className="flex items-center gap-1 text-[11px] font-semibold text-warning">
                              <Clock size={11} aria-hidden="true" />
                              {countdown}
                            </div>
                          )}
                          {b.status === 'requested' && (
                            <div className="text-[11px] text-info">
                              {t('Awaiting partner response', 'En attente du partenaire')}
                            </div>
                          )}
                        </div>

                        <div className="text-sm font-bold tabular-nums text-foreground">
                          {b.rate !== null ? formatMoney(b.rate, b.currency, locale) : '—'}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 md:justify-end">
                          {b.status === 'held' && canConfirmHold && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void handleConfirmBooking(b)}
                              className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-white transition hover:bg-primary-hover disabled:opacity-50"
                            >
                              <CheckCircle2 size={14} aria-hidden="true" />
                              {busy ? t('Confirming…', 'Confirmation…') : t('Confirm Booking', 'Confirmer')}
                            </button>
                          )}
                          {(b.status === 'requested' ||
                            b.status === 'held' ||
                            b.status === 'confirmed' ||
                            b.status === 'live') &&
                            (canConfirmHold || canEditCampaign) && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setAmendTarget(b);
                                  setAmendType('date_extension');
                                  setAmendStartDate(b.startDate);
                                  setAmendEndDate(b.endDate);
                                  setAmendNewFaceId('');
                                  setAmendReason('');
                                }}
                                className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-foreground transition hover:border-primary/50 hover:text-primary"
                              >
                                <PencilLine size={13} aria-hidden="true" />
                                {t('Amend', 'Modifier')}
                              </button>
                            )}
                          {canCancelRow && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => {
                                setCancelTarget(b);
                                setCancelReason('');
                              }}
                              className="inline-flex min-h-9 items-center rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-muted transition hover:border-error/40 hover:text-error"
                            >
                              {b.status === 'requested'
                                ? t('Withdraw', 'Retirer')
                                : t('Cancel', 'Annuler')}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Bottom 2-column strip: Quote & FX Snapshot + Creative Assignments */}
              <div className="grid gap-4 lg:grid-cols-2">
                {/* Quote & FX Snapshot */}
                <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">
                      <FileCheck2 size={14} aria-hidden="true" />
                      {t('Quote & FX Snapshot', 'Devis et taux de change')}
                    </h3>
                    <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-success/40 bg-success/10 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-success">
                      {issuedQuotes.length} {t('Issued', 'Émis')} · {draftQuotes.length}{' '}
                      {t('Draft', 'Brouillon')}
                    </span>
                  </div>

                  <dl className="space-y-2 text-xs">
                    {totalAgencySavings > 0 && (
                      <>
                        <div className="flex justify-between">
                          <dt className="text-muted">
                            {t('Standard Rack Value', 'Valeur tarif public (Rack)')}
                          </dt>
                          <dd className="tabular-nums line-through text-muted">
                            {formatMoney(totalRackSubtotal, selectedCampaign.currency, locale)}
                          </dd>
                        </div>
                        <div className="flex justify-between">
                          <dt className="font-semibold text-success">
                            {t(
                              `Agency Negotiated Savings (-${totalSavingsPct}%)`,
                              `Économie négociée agence (-${totalSavingsPct}%)`,
                            )}
                          </dt>
                          <dd className="font-bold tabular-nums text-success">
                            -{formatMoney(totalAgencySavings, selectedCampaign.currency, locale)}
                          </dd>
                        </div>
                      </>
                    )}
                    <div className="flex justify-between">
                      <dt className="text-muted">{t('Confirmed Subtotal', 'Sous-total confirmé')}</dt>
                      <dd className="font-bold tabular-nums text-foreground">
                        {formatMoney(confirmedSubtotal, selectedCampaign.currency, locale)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-muted">{t('Pending / Held Pipeline', 'En attente / option')}</dt>
                      <dd className="font-semibold tabular-nums text-warning">
                        {formatMoney(pendingPipeline, selectedCampaign.currency, locale)}
                      </dd>
                    </div>
                    <div className="flex justify-between">
                      <dt className="text-muted">{t('Estimated Taxes / VAT', 'TVA estimée')}</dt>
                      <dd className="tabular-nums text-muted">
                        {formatMoney(confirmedTaxes, selectedCampaign.currency, locale)}
                      </dd>
                    </div>
                    <div className="flex justify-between border-t border-border pt-2 text-sm">
                      <dt className="font-bold text-foreground">
                        {t('Committed Total', 'Total engagé')}
                      </dt>
                      <dd className="font-extrabold tabular-nums text-success">
                        {formatMoney(confirmedTotal, selectedCampaign.currency, locale)}
                      </dd>
                    </div>
                  </dl>

                  {activeInvoiceNumber && (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-info/30 bg-info/10 px-3 py-2 text-xs">
                      <span className="font-bold text-info">
                        {t('Invoice:', 'Facture :')} {activeInvoiceNumber}
                      </span>
                      <BookingStatusBadge
                        status={allFirmPaid ? 'paid' : 'invoiced'}
                        locale={locale}
                      />
                    </div>
                  )}

                  <p className="text-[11px] text-info">
                    {sampleFxRef
                      ? t(
                          `FX reference locked at quote (${Number(sampleFxRef).toLocaleString('en-US', { maximumFractionDigits: 2 })} vs USD). All transitions recorded in append-only audit log.`,
                          `Taux FX figé au devis (${Number(sampleFxRef).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} / USD). Toutes les actions sont auditées.`,
                        )
                      : t(
                          'FX snapshot captured per booking line. All transitions recorded in append-only audit log.',
                          'Taux FX capturé par ligne. Toutes les actions sont journalisées.',
                        )}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {canEditCampaign && hasIssuableQuote && (
                        <button
                          type="button"
                          disabled={invoicingBusy}
                          onClick={() => void handleIssueInvoice()}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-bold text-white transition hover:bg-primary-hover disabled:opacity-50"
                        >
                          {t('Issue Invoice', 'Émettre facture')}
                        </button>
                      )}
                      {canEditCampaign && hasPayableInvoice && (
                        <button
                          type="button"
                          disabled={invoicingBusy}
                          onClick={() => void handleMarkPaid()}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-success px-3 text-xs font-bold text-white transition hover:opacity-90 disabled:opacity-50"
                        >
                          {t('Mark Paid', 'Marquer payée')}
                        </button>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={downloadingPdf}
                        onClick={() => void handleDownloadQuotePdf('quote')}
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-bold text-foreground transition hover:border-primary/50 hover:text-primary disabled:opacity-50"
                      >
                        <Download size={13} aria-hidden="true" />
                        {t('Quote PDF', 'Devis PDF')}
                      </button>
                      {activeInvoiceNumber && (
                        <button
                          type="button"
                          disabled={downloadingPdf}
                          onClick={() => void handleDownloadQuotePdf('invoice')}
                          className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-info/40 bg-info/10 px-3 text-xs font-bold text-info transition hover:bg-info/20 disabled:opacity-50"
                        >
                          <Download size={13} aria-hidden="true" />
                          {t('Invoice PDF', 'Facture PDF')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Creative Artwork Assignments */}
                <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">
                      <ImageIcon size={14} aria-hidden="true" />
                      {t('Creative Assignments', 'Créations assignées')}
                    </h3>
                    {canEditCampaign && (
                      <button
                        type="button"
                        onClick={() => setCreativeFormOpen((v) => !v)}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-semibold text-white hover:bg-primary-hover"
                      >
                        <Plus size={13} aria-hidden="true" />
                        {t('Assign Creative', 'Assigner')}
                      </button>
                    )}
                  </div>

                  {creativeFormOpen && (
                    <form
                      onSubmit={(e) => void handleAddCreative(e)}
                      className="space-y-2.5 rounded-lg border border-border bg-surface p-3"
                    >
                      <input
                        type="text"
                        required={!creativeFile}
                        minLength={creativeFile ? 0 : 2}
                        value={creativeName}
                        onChange={(e) => setCreativeName(e.target.value)}
                        placeholder={t('Artwork filename or title (e.g. OMO_Q4_12x4m.pdf)', 'Nom de la création')}
                        className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
                      />
                      <label className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-surface-2 px-3 py-2 text-xs text-muted hover:border-primary/50 hover:text-foreground">
                        <span className="inline-flex items-center gap-1.5 truncate">
                          <Upload size={13} aria-hidden="true" />
                          {creativeFile
                            ? `${creativeFile.name} (${Math.round(creativeFile.size / 1024)} KB)`
                            : t(
                                'Upload artwork file (PNG, JPEG, WebP, PDF · max 15 MB)',
                                'Importer un fichier (PNG, JPEG, WebP, PDF · max 15 Mo)',
                              )}
                        </span>
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,application/pdf"
                          className="sr-only"
                          onChange={(e) => {
                            const f = e.target.files?.[0] ?? null;
                            setCreativeFile(f);
                            if (f && !creativeName.trim()) setCreativeName(f.name);
                          }}
                        />
                        {creativeFile && (
                          <button
                            type="button"
                            onClick={(ev) => {
                              ev.preventDefault();
                              setCreativeFile(null);
                            }}
                            className="text-[11px] font-semibold text-error hover:underline"
                          >
                            {t('Clear', 'Retirer')}
                          </button>
                        )}
                      </label>
                      <div className="grid gap-2 sm:grid-cols-2">
                        <select
                          value={creativeFaceId}
                          onChange={(e) => setCreativeFaceId(e.target.value)}
                          className="rounded-lg border border-border bg-surface-2 px-2.5 py-2 text-xs text-foreground outline-none focus:border-primary"
                        >
                          <option value="">{t('All campaign faces', 'Toutes les faces')}</option>
                          {selectedCampaign.bookings.map((b) => (
                            <option key={b.faceId} value={b.faceId}>
                              {b.siteCode} · Face {b.faceLabel}
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          value={creativeDimensions}
                          onChange={(e) => setCreativeDimensions(e.target.value)}
                          placeholder={t('Dimensions (e.g. 12×4m)', 'Dimensions')}
                          className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
                        />
                      </div>
                      <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
                        <input
                          type="text"
                          value={creativeFileRef}
                          onChange={(e) => setCreativeFileRef(e.target.value)}
                          placeholder={t('Storage key or asset URL (optional)', 'Lien / référence fichier')}
                          className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
                        />
                        <select
                          value={creativeStatus}
                          onChange={(e) =>
                            setCreativeStatus(e.target.value as 'draft' | 'uploaded' | 'approved')
                          }
                          className="rounded-lg border border-border bg-surface-2 px-2.5 py-2 text-xs text-foreground outline-none focus:border-primary"
                        >
                          <option value="uploaded">{t('Uploaded', 'Importé')}</option>
                          <option value="approved">{t('Approved', 'Approuvé')}</option>
                          <option value="draft">{t('Draft', 'Brouillon')}</option>
                        </select>
                      </div>
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setCreativeFormOpen(false)}
                          className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted hover:text-foreground"
                        >
                          {t('Cancel', 'Annuler')}
                        </button>
                        <button
                          type="submit"
                          disabled={creativeSaving}
                          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
                        >
                          {creativeSaving ? t('Saving…', 'Enregistrement…') : t('Save Creative', 'Enregistrer')}
                        </button>
                      </div>
                    </form>
                  )}

                  {selectedCampaign.creatives.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted">
                      {t(
                        'No creatives assigned yet. Attach print or digital artwork to prepare for posting.',
                        'Aucune création assignée. Ajoutez vos fichiers print ou LED.',
                      )}
                    </p>
                  ) : (
                    <ul className="space-y-2">
                      {selectedCampaign.creatives.map((cr) => (
                        <li
                          key={cr.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface p-3"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-xs font-bold text-foreground">{cr.name}</div>
                            <div className="mt-0.5 text-[11px] text-muted">
                              {cr.siteName
                                ? `${cr.siteName} · Face ${cr.faceLabel}`
                                : t('Campaign-wide artwork', 'Toute la campagne')}
                              {cr.dimensions ? ` · ${cr.dimensions}` : ''}
                              {cr.fileSizeBytes
                                ? ` · ${Math.max(1, Math.round(cr.fileSizeBytes / 1024))} KB`
                                : ''}
                            </div>
                            {cr.reviewNotes && (
                              <div className="mt-1 text-[11px] text-warning">
                                {t('Partner note:', 'Note partenaire :')} {cr.reviewNotes}
                              </div>
                            )}
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            {cr.storageRef && (
                              <button
                                type="button"
                                onClick={() => void openCreativeFile(cr.id)}
                                aria-label={t('Preview artwork file', 'Aperçu du fichier')}
                                className="rounded p-1 text-muted transition hover:text-info"
                              >
                                <ExternalLink size={14} />
                              </button>
                            )}
                            <BookingStatusBadge status={cr.status} locale={locale} />
                            {canEditCampaign && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteCreative(cr.id)}
                                aria-label={t('Remove creative', 'Supprimer')}
                                className="rounded p-1 text-muted transition hover:text-error"
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </section>
          )}
        </div>
      )}

      {/* Amend Booking Modal (Date Extension / Site Swap) */}
      {amendTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('Amend booking', 'Modifier la réservation')}
        >
          <form
            onSubmit={(e) => void handleAmendSubmit(e)}
            className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-foreground">
                  {t('Amend Booking', 'Avenant de réservation')}
                </h3>
                <p className="mt-0.5 text-xs text-muted">
                  {amendTarget.siteName} · Face {amendTarget.faceLabel} ({amendTarget.startDate} →{' '}
                  {amendTarget.endDate})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAmendTarget(null)}
                className="text-muted hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex gap-2">
              {(['date_extension', 'site_swap'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setAmendType(kind)}
                  className={`flex-1 rounded-lg border px-3 py-2 text-xs font-bold transition ${
                    amendType === kind
                      ? 'border-primary bg-primary/15 text-foreground'
                      : 'border-border bg-surface-2 text-muted hover:text-foreground'
                  }`}
                >
                  {kind === 'date_extension'
                    ? t('Date Extension', 'Prolongation')
                    : t('Site / Face Swap', 'Changement de face')}
                </button>
              ))}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted">
                  {t('Start date', 'Date début')}
                </span>
                <input
                  type="date"
                  required
                  value={amendStartDate}
                  onChange={(e) => setAmendStartDate(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted">
                  {t('End date', 'Date fin')}
                </span>
                <input
                  type="date"
                  required
                  min={amendStartDate}
                  value={amendEndDate}
                  onChange={(e) => setAmendEndDate(e.target.value)}
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
                />
              </label>
            </div>

            {amendType === 'site_swap' && (
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-muted">
                  {t('Replacement Face ID *', 'ID de la face de remplacement *')}
                </span>
                <input
                  type="text"
                  required
                  value={amendNewFaceId}
                  onChange={(e) => setAmendNewFaceId(e.target.value)}
                  placeholder="UUID of listed replacement face"
                  className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-foreground outline-none focus:border-primary"
                />
              </label>
            )}

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-muted">
                {t('Amendment reason *', 'Motif de l’avenant *')}
              </span>
              <textarea
                required
                minLength={3}
                rows={3}
                value={amendReason}
                onChange={(e) => setAmendReason(e.target.value)}
                placeholder={t(
                  'Explain the date extension or swap (audited with pro-rata quote update)…',
                  'Expliquez la modification (auditée avec ajustement pro-rata du devis)…',
                )}
                className="w-full rounded-lg border border-border bg-surface-2 p-2.5 text-sm text-foreground outline-none focus:border-primary"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAmendTarget(null)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-semibold text-muted hover:text-foreground"
              >
                {t('Cancel', 'Annuler')}
              </button>
              <button
                type="submit"
                disabled={amendSubmitting || amendReason.trim().length < 3}
                className="rounded-lg bg-primary px-4 py-2 text-xs font-bold text-white hover:bg-primary-hover disabled:opacity-50"
              >
                {amendSubmitting ? t('Applying…', 'Application…') : t('Apply Amendment', 'Appliquer l’avenant')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Cancel Booking Modal */}
      {cancelTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('Cancel booking', 'Annuler la réservation')}
        >
          <form
            onSubmit={(e) => void handleCancelSubmit(e)}
            className="w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-base font-bold text-foreground">
                  {t('Cancel Booking', 'Annuler la réservation')}
                </h3>
                <p className="mt-0.5 text-xs text-muted">
                  {cancelTarget.siteName} · Face {cancelTarget.faceLabel} ({cancelTarget.startDate} →{' '}
                  {cancelTarget.endDate})
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="text-muted hover:text-foreground"
              >
                <X size={18} />
              </button>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-muted">
                {t('Reason for cancellation *', 'Motif d’annulation *')}
              </span>
              <textarea
                required
                minLength={3}
                rows={3}
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder={t(
                  'Explain why this booking is being cancelled (recorded in the audit log)…',
                  'Expliquez le motif (enregistré dans le journal d’audit)…',
                )}
                className="w-full rounded-lg border border-border bg-surface-2 p-2.5 text-sm text-foreground outline-none focus:border-primary"
              />
            </label>

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCancelTarget(null)}
                className="rounded-lg border border-border px-3.5 py-2 text-xs font-semibold text-muted hover:text-foreground"
              >
                {t('Keep Booking', 'Conserver')}
              </button>
              <button
                type="submit"
                disabled={cancelSubmitting || cancelReason.trim().length < 3}
                className="rounded-lg bg-error px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {cancelSubmitting
                  ? t('Cancelling…', 'Annulation…')
                  : t('Confirm Cancellation', 'Confirmer l’annulation')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
