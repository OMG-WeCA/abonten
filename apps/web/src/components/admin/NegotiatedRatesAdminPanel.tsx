'use client';

import { useMemo, useState } from 'react';
import {
  Ban,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Handshake,
  Loader2,
  Percent,
  Send,
  XCircle,
} from 'lucide-react';
import type {
  NegotiatedRateStatus,
  PlatformNegotiatedRatesResponse,
} from '@abonten/contracts/platform-admin';
import {
  proposePlatformNegotiatedRate,
  revokePlatformNegotiatedRate,
} from '../../lib/platform-admin-api';
import { useLocale } from '../LocaleProvider';

interface Props {
  data: PlatformNegotiatedRatesResponse | null;
  onChanged: () => Promise<void>;
  onError: (message: string) => void;
  onToast: (message: string) => void;
}

function fmtMoney(currency: string, value: number | undefined | null): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return `${currency} ${value.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
}

function statusMeta(status: NegotiatedRateStatus, fr: boolean) {
  switch (status) {
    case 'pending_partner_acceptance':
      return {
        label: fr ? 'En attente partenaire' : 'Pending Partner',
        cls: 'border-warning/40 bg-warning/15 text-warning',
        Icon: Clock,
      };
    case 'accepted':
      return {
        label: fr ? 'Accepté · Actif' : 'Accepted · Active',
        cls: 'border-success/40 bg-success/15 text-success',
        Icon: CheckCircle2,
      };
    case 'declined':
      return {
        label: fr ? 'Refusé' : 'Declined',
        cls: 'border-error/40 bg-error/15 text-error',
        Icon: XCircle,
      };
    default:
      return {
        label: fr ? 'Révoqué' : 'Revoked',
        cls: 'border-border bg-surface text-muted',
        Icon: Ban,
      };
  }
}

export function NegotiatedRatesAdminPanel({ data, onChanged, onError, onToast }: Props) {
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const eligibleSites = useMemo(() => data?.eligibleSites ?? [], [data?.eligibleSites]);
  const targetableOrgs = useMemo(() => data?.targetableOrgs ?? [], [data?.targetableOrgs]);
  const proposals = useMemo(() => data?.proposals ?? [], [data?.proposals]);

  const [siteId, setSiteId] = useState<string>('');
  const [selectedOrgIds, setSelectedOrgIds] = useState<string[]>([]);
  const [pricingMode, setPricingMode] = useState<'discount' | 'custom'>('discount');
  const [discountPct, setDiscountPct] = useState<string>('15');
  const [customPerDay, setCustomPerDay] = useState<string>('');
  const [customPerWeek, setCustomPerWeek] = useState<string>('');
  const [customPerMonth, setCustomPerMonth] = useState<string>('');
  const [effectiveFrom, setEffectiveFrom] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [effectiveTo, setEffectiveTo] = useState<string>('');
  const [notes, setNotes] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'all' | NegotiatedRateStatus>('all');

  const activeSite = useMemo(
    () => eligibleSites.find((s) => s.siteId === siteId) ?? eligibleSites[0] ?? null,
    [eligibleSites, siteId],
  );
  const effectiveSiteId = activeSite?.siteId ?? '';

  const previewRates = useMemo(() => {
    if (!activeSite) return null;
    const rack = activeSite.rackRates;
    if (pricingMode === 'discount') {
      const pct = Number(discountPct);
      if (!Number.isFinite(pct) || pct <= 0 || pct >= 90) return null;
      const f = 1 - pct / 100;
      return {
        perDay: rack.perDay ? Math.max(1, Math.round(rack.perDay * f)) : undefined,
        perWeek: rack.perWeek ? Math.max(1, Math.round(rack.perWeek * f)) : undefined,
        perMonth: rack.perMonth ? Math.max(1, Math.round(rack.perMonth * f)) : undefined,
        pct,
      };
    }
    const perDay = Number(customPerDay) || undefined;
    const perWeek = Number(customPerWeek) || undefined;
    const perMonth = Number(customPerMonth) || undefined;
    if (!perDay && !perWeek && !perMonth) return null;
    const pct =
      rack.perDay && perDay && perDay < rack.perDay
        ? Math.round(((rack.perDay - perDay) / rack.perDay) * 1000) / 10
        : null;
    return { perDay, perWeek, perMonth, pct };
  }, [activeSite, pricingMode, discountPct, customPerDay, customPerWeek, customPerMonth]);

  const filteredProposals = useMemo(() => {
    if (statusFilter === 'all') return proposals;
    return proposals.filter((p) => p.negotiationStatus === statusFilter);
  }, [proposals, statusFilter]);

  function toggleTargetOrg(id: string) {
    setSelectedOrgIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveSiteId) {
      onError(t('Select a partner site with an active Rack Rate.', 'Sélectionnez un site partenaire avec un tarif public.'));
      return;
    }
    if (selectedOrgIds.length === 0) {
      onError(
        t(
          'Select at least one Agency or Brand Client this negotiated rate applies to.',
          'Sélectionnez au moins une agence ou un annonceur bénéficiaire.',
        ),
      );
      return;
    }
    setSubmitting(true);
    onError('');
    try {
      const payload =
        pricingMode === 'discount'
          ? {
              siteId: effectiveSiteId,
              targetOrgIds: selectedOrgIds,
              discountPct: Number(discountPct),
              effectiveFrom,
              effectiveTo: effectiveTo || undefined,
              notes: notes.trim() || undefined,
            }
          : {
              siteId: effectiveSiteId,
              targetOrgIds: selectedOrgIds,
              rates: {
                ...(Number(customPerDay) > 0 ? { perDay: Number(customPerDay) } : {}),
                ...(Number(customPerWeek) > 0 ? { perWeek: Number(customPerWeek) } : {}),
                ...(Number(customPerMonth) > 0 ? { perMonth: Number(customPerMonth) } : {}),
              },
              effectiveFrom,
              effectiveTo: effectiveTo || undefined,
              notes: notes.trim() || undefined,
            };
      const created = await proposePlatformNegotiatedRate(payload);
      setNotes('');
      setCustomPerDay('');
      setCustomPerWeek('');
      setCustomPerMonth('');
      setSelectedOrgIds([]);
      onToast(
        t(
          `Proposal sent to ${created.partnerOrgName} for ${created.siteName}. Waiting for partner 1-click acceptance.`,
          `Proposition envoyée à ${created.partnerOrgName} pour ${created.siteName}. En attente de validation partenaire.`,
        ),
      );
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : t('Could not propose negotiated rate.', 'Impossible de créer la proposition.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRevoke(id: string, siteName: string) {
    setRevokingId(id);
    onError('');
    try {
      await revokePlatformNegotiatedRate(id, 'Revoked by Platform Admin');
      onToast(t(`Negotiated rate revoked for ${siteName}.`, `Tarif négocié révoqué pour ${siteName}.`));
      await onChanged();
    } catch (err) {
      onError(err instanceof Error ? err.message : t('Could not revoke negotiated rate.', 'Échec de la révocation.'));
    } finally {
      setRevokingId(null);
    }
  }

  const summary = data?.summary ?? {
    total: 0,
    pendingPartnerAcceptance: 0,
    accepted: 0,
    declined: 0,
    revoked: 0,
  };

  return (
    <div className="space-y-6">
      {/* KPI summary */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-warning/30 bg-warning/10 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-warning">
            {t('Pending Partner Accept', 'En attente partenaire')}
          </div>
          <div className="mt-1 text-2xl font-extrabold text-foreground">
            {summary.pendingPartnerAcceptance}
          </div>
          <div className="mt-0.5 text-xs text-muted">
            {t('Inactive until partner clicks Accept', 'Inactif avant validation partenaire')}
          </div>
        </div>
        <div className="rounded-xl border border-success/30 bg-success/10 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-success">
            {t('Accepted & Live', 'Acceptés & Actifs')}
          </div>
          <div className="mt-1 text-2xl font-extrabold text-foreground">{summary.accepted}</div>
          <div className="mt-0.5 text-xs text-muted">
            {t('Active in Planner, Quotes & Value PDF', 'Actif dans le Planner & Devis')}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-surface-2 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Declined by Partner', 'Refusés par la régie')}
          </div>
          <div className="mt-1 text-2xl font-extrabold text-foreground">{summary.declined}</div>
          <div className="mt-0.5 text-xs text-muted">
            {t('Needs renegotiation', 'À renégocier')}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-surface-2 p-4">
          <div className="text-[11px] font-bold uppercase tracking-wider text-muted">
            {t('Total Negotiated Deals', 'Total accords négociés')}
          </div>
          <div className="mt-1 text-2xl font-extrabold text-foreground">{summary.total}</div>
          <div className="mt-0.5 text-xs text-muted">
            {t(`${eligibleSites.length} partner sites with Rack Rate`, `${eligibleSites.length} sites avec tarif public`)}
          </div>
        </div>
      </div>

      {/* Proposal Builder */}
      <form
        onSubmit={handleSubmit}
        className="space-y-5 rounded-2xl border border-border bg-surface-2 p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-extrabold text-foreground">
              <Handshake className="h-4 w-4 text-primary" />
              {t('Propose Negotiated Rate to Partner', 'Proposer un tarif négocié à une régie')}
            </h2>
            <p className="mt-1 text-xs text-muted">
              {t(
                'Partners enter their public Rack Rate. Enter OMG WeCA negotiated terms here, pick the Agencies and/or Brand Clients they apply to, and send to the partner for 1-click acceptance.',
                'Les régies saisissent leur tarif public. Proposez ici les tarifs négociés OMG WeCA, choisissez les agences et/ou annonceurs bénéficiaires, et envoyez à la régie pour acceptation en un clic.',
              )}
            </p>
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {/* Site picker */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wider text-muted">
              {t('Partner Site (Active Rack Rate)', 'Site partenaire (Tarif public actif)')}
            </label>
            <select
              value={effectiveSiteId}
              onChange={(e) => setSiteId(e.target.value)}
              className="w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm text-foreground focus:border-primary focus:outline-none"
            >
              {eligibleSites.map((s) => (
                <option key={s.siteId} value={s.siteId}>
                  {s.city} · {s.siteName} ({s.partnerOrgName}) — Rack{' '}
                  {fmtMoney(s.currency, s.rackRates.perDay)}/d
                </option>
              ))}
            </select>
            {activeSite && (
              <div className="flex flex-wrap items-center gap-3 pt-1 text-xs text-muted">
                <span>
                  {t('Partner', 'Régie')}:{' '}
                  <strong className="text-foreground">{activeSite.partnerOrgName}</strong>
                </span>
                <span>
                  {t('Public Rack', 'Tarif public')}:{' '}
                  <strong className="text-foreground">
                    {fmtMoney(activeSite.currency, activeSite.rackRates.perDay)}/d
                  </strong>
                  {activeSite.rackRates.perWeek
                    ? ` · ${fmtMoney(activeSite.currency, activeSite.rackRates.perWeek)}/wk`
                    : ''}
                  {activeSite.rackRates.perMonth
                    ? ` · ${fmtMoney(activeSite.currency, activeSite.rackRates.perMonth)}/mo`
                    : ''}
                </span>
              </div>
            )}
          </div>

          {/* Target Agencies & Brands multi-select */}
          <div className="space-y-1.5">
            <label className="text-xs font-bold uppercase tracking-wider text-muted">
              {t(
                'Applies To (Pick Agencies and/or Brand Clients)',
                'S’applique à (Agences et/ou Annonceurs)',
              )}
            </label>
            <div className="flex flex-wrap gap-2 rounded-xl border border-border bg-background p-2.5">
              {targetableOrgs.length === 0 ? (
                <span className="text-xs text-muted">
                  {t('No active agencies or brands found.', 'Aucune agence ou marque active.')}
                </span>
              ) : (
                targetableOrgs.map((org) => {
                  const selected = selectedOrgIds.includes(org.id);
                  return (
                    <button
                      key={org.id}
                      type="button"
                      onClick={() => toggleTargetOrg(org.id)}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                        selected
                          ? 'border-primary bg-primary/15 text-foreground'
                          : 'border-border bg-surface text-muted hover:border-foreground/30 hover:text-foreground'
                      }`}
                    >
                      {selected ? (
                        <Check className="h-3.5 w-3.5 text-primary" />
                      ) : (
                        <Building2 className="h-3 w-3 opacity-70" />
                      )}
                      <span>{org.name}</span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          org.type === 'agency'
                            ? 'bg-info/15 text-info'
                            : 'bg-success/15 text-success'
                        }`}
                      >
                        {org.type === 'agency' ? t('Agency', 'Agence') : t('Brand', 'Marque')}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Pricing mode + inputs + live savings preview */}
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPricingMode('discount')}
                className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-bold ${
                  pricingMode === 'discount'
                    ? 'bg-primary text-white'
                    : 'border border-border bg-surface text-muted hover:text-foreground'
                }`}
              >
                <Percent className="h-3 w-3" />
                {t('% Off Rack', '% sur tarif public')}
              </button>
              <button
                type="button"
                onClick={() => setPricingMode('custom')}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                  pricingMode === 'custom'
                    ? 'bg-primary text-white'
                    : 'border border-border bg-surface text-muted hover:text-foreground'
                }`}
              >
                {t('Custom Amounts', 'Montants directs')}
              </button>
            </div>

            {pricingMode === 'discount' ? (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={85}
                  step={0.5}
                  value={discountPct}
                  onChange={(e) => setDiscountPct(e.target.value)}
                  className="w-28 rounded-xl border border-border bg-background px-3 py-2 text-sm font-bold text-foreground focus:border-primary focus:outline-none"
                />
                <span className="text-xs font-semibold text-muted">
                  {t('% below partner Rack Rate', '% sous le tarif public')}
                </span>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                <input
                  type="number"
                  min={1}
                  placeholder={t('Per day', '/jour')}
                  value={customPerDay}
                  onChange={(e) => setCustomPerDay(e.target.value)}
                  className="rounded-xl border border-border bg-background px-2.5 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
                />
                <input
                  type="number"
                  min={1}
                  placeholder={t('Per week', '/sem')}
                  value={customPerWeek}
                  onChange={(e) => setCustomPerWeek(e.target.value)}
                  className="rounded-xl border border-border bg-background px-2.5 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
                />
                <input
                  type="number"
                  min={1}
                  placeholder={t('Per month', '/mois')}
                  value={customPerMonth}
                  onChange={(e) => setCustomPerMonth(e.target.value)}
                  className="rounded-xl border border-border bg-background px-2.5 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </div>
            )}
          </div>

          {/* Dates & Notes */}
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] font-semibold text-muted">
                  {t('Effective from', 'Début')}
                </label>
                <input
                  type="date"
                  value={effectiveFrom}
                  onChange={(e) => setEffectiveFrom(e.target.value)}
                  className="mt-0.5 w-full rounded-xl border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-muted">
                  {t('Effective to (optional)', 'Fin (optionnel)')}
                </label>
                <input
                  type="date"
                  value={effectiveTo}
                  onChange={(e) => setEffectiveTo(e.target.value)}
                  className="mt-0.5 w-full rounded-xl border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </div>
            </div>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={t(
                'Agreement notes (e.g. OMG WeCA Q1 Preferred Volume Rate)',
                'Notes accord (ex. Tarif volume préférentiel OMG WeCA)',
              )}
              className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none"
            />
          </div>

          {/* Live Preview & Submit */}
          <div className="flex flex-col justify-between rounded-xl border border-success/30 bg-success/5 p-3.5">
            <div className="space-y-1">
              <div className="text-[11px] font-bold uppercase tracking-wider text-success">
                {t('Live Rate Preview', 'Aperçu tarif négocié')}
              </div>
              {activeSite && previewRates ? (
                <div className="space-y-0.5">
                  <div className="flex items-baseline gap-2">
                    <span className="text-xs text-muted line-through">
                      {fmtMoney(activeSite.currency, activeSite.rackRates.perDay)}/d
                    </span>
                    <span className="text-base font-extrabold text-foreground">
                      {fmtMoney(activeSite.currency, previewRates.perDay)}/d
                    </span>
                    {previewRates.pct != null && (
                      <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-bold text-success">
                        -{previewRates.pct}%
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-muted">
                    {previewRates.perWeek
                      ? `${fmtMoney(activeSite.currency, previewRates.perWeek)}/wk`
                      : ''}
                    {previewRates.perWeek && previewRates.perMonth ? ' · ' : ''}
                    {previewRates.perMonth
                      ? `${fmtMoney(activeSite.currency, previewRates.perMonth)}/mo`
                      : ''}
                  </div>
                </div>
              ) : (
                <div className="text-xs text-muted">
                  {t('Enter a discount or rate to preview.', 'Saisissez une remise ou un montant.')}
                </div>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting || !effectiveSiteId || selectedOrgIds.length === 0}
              className="mt-3 inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-xs font-bold text-white transition hover:bg-primary-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {t('Send Proposal to Partner', 'Envoyer la proposition à la régie')}
            </button>
          </div>
        </div>
      </form>

      {/* Proposals Ledger */}
      <div className="space-y-3 rounded-2xl border border-border bg-surface-2 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-foreground">
            {t('Negotiated Rate Agreements', 'Accords de tarifs négociés')}
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['all', t(`All (${summary.total})`, `Tous (${summary.total})`)],
                [
                  'pending_partner_acceptance',
                  t(
                    `Pending (${summary.pendingPartnerAcceptance})`,
                    `En attente (${summary.pendingPartnerAcceptance})`,
                  ),
                ],
                ['accepted', t(`Accepted (${summary.accepted})`, `Acceptés (${summary.accepted})`)],
                ['declined', t(`Declined (${summary.declined})`, `Refusés (${summary.declined})`)],
                ['revoked', t(`Revoked (${summary.revoked})`, `Révoqués (${summary.revoked})`)],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`rounded-lg px-2.5 py-1 text-xs font-bold transition ${
                  statusFilter === key
                    ? 'border border-primary/40 bg-primary/15 text-foreground'
                    : 'border border-border bg-surface text-muted hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredProposals.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted">
            {t('No negotiated rate proposals match this filter.', 'Aucune proposition ne correspond à ce filtre.')}
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredProposals.map((item) => {
              const badge = statusMeta(item.negotiationStatus, fr);
              const StatusIcon = badge.Icon;
              const canRevoke =
                item.negotiationStatus === 'pending_partner_acceptance' ||
                item.negotiationStatus === 'accepted';
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-background p-4"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-foreground">{item.siteName}</span>
                      {item.siteCode && (
                        <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[11px] text-muted">
                          {item.siteCode}
                        </span>
                      )}
                      <span className="text-xs text-muted">
                        {item.city}, {item.country} · {item.partnerOrgName}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold ${badge.cls}`}
                      >
                        <StatusIcon className="h-3 w-3" />
                        {badge.label}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-muted">
                        {t('Applies to:', 'S’applique à :')}
                      </span>
                      {item.targetOrgs.map((org) => (
                        <span
                          key={org.id}
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            org.type === 'agency'
                              ? 'border border-info/30 bg-info/10 text-info'
                              : 'border border-success/30 bg-success/10 text-success'
                          }`}
                        >
                          {org.name} ({org.type === 'agency' ? t('Agency', 'Agence') : t('Brand', 'Marque')})
                        </span>
                      ))}
                    </div>

                    {item.notes && <p className="text-xs text-muted">{item.notes}</p>}
                    {item.declineReason && (
                      <p className="text-xs font-medium text-error">
                        {t('Reason:', 'Motif :')} {item.declineReason}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <div className="text-right">
                      {item.rackRates?.perDay && (
                        <div className="text-[11px] text-muted line-through">
                          {t('Rack', 'Public')} {fmtMoney(item.currency, item.rackRates.perDay)}/d
                        </div>
                      )}
                      <div className="flex items-center justify-end gap-1.5">
                        <span className="text-sm font-extrabold text-foreground">
                          {fmtMoney(item.currency, item.rates.perDay)}/d
                        </span>
                        {item.discountPct != null && (
                          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-bold text-success">
                            -{item.discountPct}%
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted">
                        {item.effectiveFrom.slice(0, 10)}
                        {item.effectiveTo ? ` → ${item.effectiveTo.slice(0, 10)}` : ` · ${t('Open-ended', 'Sans fin')}`}
                      </div>
                    </div>

                    {canRevoke && (
                      <button
                        type="button"
                        disabled={revokingId === item.id}
                        onClick={() => void handleRevoke(item.id, item.siteName)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-error/30 bg-error/10 px-3 py-1.5 text-xs font-bold text-error transition hover:bg-error/20 disabled:opacity-50"
                      >
                        {revokingId === item.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Ban className="h-3.5 w-3.5" />
                        )}
                        {t('Revoke', 'Révoquer')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
