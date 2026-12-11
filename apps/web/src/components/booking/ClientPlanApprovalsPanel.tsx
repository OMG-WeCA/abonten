'use client';

import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { CheckCircle2, Clock, Download, FileCheck2, ShieldAlert } from 'lucide-react';
import type { ClientApprovalRecord } from '@abonten/contracts/plan-versions';
import {
  approveClientPlanVersion,
  downloadPitchDeckPdf,
  downloadPlanCostReachChartSvg,
  downloadPlanPitchDeckPptx,
  downloadPlanScheduleXlsx,
  listClientApprovals,
} from '../../lib/plan-versions-api';
import { budgetBasisLabel } from '../../lib/plan-commercial';
import { formatMoney } from '../../lib/number-format';
import { displayNumber } from '../../lib/locale-format';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';

function formatUtcDeadline(iso: string, locale: 'en' | 'fr'): string {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  }).format(date);
}

export function ClientPlanApprovalsPanel() {
  const { activeOrganization } = useAuth();
  const { locale } = useLocale();
  const searchParams = useSearchParams();
  const highlightId = searchParams.get('approval');
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);

  const [items, setItems] = useState<ClientApprovalRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [noteById, setNoteById] = useState<Record<string, string>>({});

  const isBrand = activeOrganization?.type === 'brand';
  const orgId = activeOrganization?.organizationId;

  const load = useCallback(async () => {
    if (!isBrand || !orgId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await listClientApprovals(orgId);
      setItems(res.items ?? []);
    } catch {
      setError(t('Could not load pending media plan approvals.', 'Impossible de charger les plans à approuver.'));
    } finally {
      setLoading(false);
    }
  }, [isBrand, orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!isBrand) return null;

  async function handleApprove(versionId: string) {
    if (!orgId) return;
    setBusyId(versionId);
    setError(null);
    try {
      await approveClientPlanVersion(versionId, noteById[versionId], orgId);
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not approve this plan version.', 'Impossible d’approuver cette version.'),
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      className="mb-6 rounded-2xl border border-border bg-surface p-5 space-y-4"
      aria-label={t('Media plan approvals', 'Approbations de plans média')}
      data-testid="client-plan-approvals-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-foreground">
            <FileCheck2 size={18} className="text-primary" aria-hidden="true" />
            {t('Media Plan Approvals', 'Approbations de plans média')}
          </h2>
          <p className="mt-0.5 text-xs text-muted">
            {t(
              'Review exact client-facing media schedules sent by your agency and approve before partner holds expire.',
              'Vérifiez les plans média envoyés par votre agence et approuvez avant l’expiration des options.',
            )}
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-xs text-error">
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-muted">{t('Loading proposals…', 'Chargement des propositions…')}</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted">
          {t('No media plan versions have been sent for approval yet.', 'Aucun plan média n’a encore été envoyé pour approbation.')}
        </p>
      ) : (
        <div className="space-y-4">
          {items.map((item) => {
            const isHighlighted = highlightId === item.id;
            const c = item.commercial;
            const statusTone =
              item.status === 'confirmed' || item.status === 'approved'
                ? 'border-success/40 bg-success/10 text-success'
                : item.status === 'superseded'
                  ? 'border-border bg-surface-2 text-muted'
                  : 'border-warning/40 bg-warning/10 text-warning';

            return (
              <article
                key={item.id}
                data-testid={`client-approval-card-${item.id}`}
                className={`rounded-xl border p-4 space-y-3 ${
                  isHighlighted ? 'border-primary bg-surface-2' : 'border-border bg-surface-2/60'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md border border-border bg-surface px-2 py-0.5 text-[11px] font-bold text-foreground">
                        v{item.versionNumber}
                      </span>
                      <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${statusTone}`}>
                        {item.status === 'sent'
                          ? t('Awaiting your approval', 'En attente de validation')
                          : item.status === 'approved'
                            ? t('Approved', 'Approuvé')
                            : item.status === 'confirmed'
                              ? t('Bookings Confirmed', 'Réservations confirmées')
                              : t('Superseded', 'Remplacé')}
                      </span>
                      <span className="text-xs text-muted">
                        {t('From', 'De')} {item.agencyName}
                      </span>
                    </div>
                    <h3 className="mt-1 text-base font-bold text-foreground">
                      {item.campaignName}
                    </h3>
                    {item.flightStart && item.flightEnd && (
                      <p className="text-xs text-muted">
                        {t('Flight', 'Période')}: {item.flightStart} → {item.flightEnd} · {c.lines.length}{' '}
                        {t('boards/faces', 'faces')}
                      </p>
                    )}
                  </div>

                  <div className="text-right">
                    <div className="text-[11px] text-muted">
                      {t('Grand Total Payable', 'Total TTC Client')}
                    </div>
                    <div className="text-lg font-extrabold text-foreground">
                      {formatMoney(c.grandTotalPayable, c.currency, locale)}
                    </div>
                    <div className="text-[11px] text-muted">
                      {t('Against Budget', 'Sur le budget')} ({budgetBasisLabel(c.budgetBasis)}):{' '}
                      <strong>{formatMoney(c.againstBudgetAmount, c.currency, locale)}</strong>
                      {c.againstBudgetPct != null ? ` (${c.againstBudgetPct}%)` : ''}
                    </div>
                  </div>
                </div>

                {item.earliestHoldExpiresAt && item.status === 'sent' && (
                  <div
                    className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
                      item.hasLapsedHold
                        ? 'border-error/40 bg-error/10 text-error'
                        : 'border-warning/40 bg-warning/10 text-warning'
                    }`}
                  >
                    {item.hasLapsedHold ? (
                      <ShieldAlert size={15} aria-hidden="true" />
                    ) : (
                      <Clock size={15} aria-hidden="true" />
                    )}
                    <span>
                      {item.hasLapsedHold
                        ? t(
                            'Partner holds on this version have lapsed. Ask your agency to refresh holds.',
                            'Les options partenaires de cette version ont expiré.',
                          )
                        : t(
                            `Approve by ${formatUtcDeadline(item.earliestHoldExpiresAt, locale)} UTC or partner holds lapse.`,
                            `Approuvez avant le ${formatUtcDeadline(item.earliestHoldExpiresAt, locale)} UTC sinon les options expirent.`,
                          )}
                    </span>
                  </div>
                )}

                {item.audience && (
                  <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-surface p-2.5 text-xs sm:grid-cols-4">
                    <div>
                      <span className="block text-[10px] uppercase text-muted">{t('1+ Reach', 'Portée 1+')}</span>
                      <strong className="text-foreground">
                        {item.audience.reach1Plus != null
                          ? displayNumber(item.audience.reach1Plus, locale, { maximumFractionDigits: 0 })
                          : '—'}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-muted">
                        {item.audience.targetThreshold}+ {t('Reach', 'Portée')}
                      </span>
                      <strong className="text-foreground">
                        {item.audience.reachNPlus != null
                          ? displayNumber(item.audience.reachNPlus, locale, { maximumFractionDigits: 0 })
                          : '—'}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-muted">{t('Modeled OTS', 'ODV modélisées')}</span>
                      <strong className="text-foreground">
                        {item.audience.modeledOts != null
                          ? displayNumber(item.audience.modeledOts, locale, { maximumFractionDigits: 0 })
                          : '—'}
                      </strong>
                    </div>
                    <div>
                      <span className="block text-[10px] uppercase text-muted">{t('Media CPM', 'CPM Média')}</span>
                      <strong className="text-foreground">
                        {c.mediaCpm != null ? formatMoney(c.mediaCpm, c.currency, locale) : '—'}
                      </strong>
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto rounded-lg border border-border bg-surface">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-border bg-surface-2 text-[10px] uppercase text-muted">
                      <tr>
                        <th className="px-3 py-2">{t('Board & Face', 'Panneau & Face')}</th>
                        <th className="px-3 py-2">{t('Vendor', 'Partenaire')}</th>
                        <th className="px-3 py-2">{t('Specs', 'Spécs')}</th>
                        <th className="px-3 py-2">{t('Hold', 'Option')}</th>
                        <th className="px-3 py-2 text-right">{t('Media', 'Média')}</th>
                        <th className="px-3 py-2 text-right">{t('Prod & Permit', 'Prod & Permis')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {c.lines.map((line) => (
                        <tr key={line.faceId}>
                          <td className="px-3 py-2">
                            <div className="font-semibold text-foreground">
                              {line.siteName} · {line.faceName}
                            </div>
                            <div className="text-[11px] text-muted">
                              {line.market}
                              {line.facing ? ` · ${line.facing}` : ''}
                              {line.clientNote ? ` · ${line.clientNote}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-muted">{line.vendorName}</td>
                          <td className="px-3 py-2 text-muted">
                            {line.format}
                            {line.dimensions ? ` · ${line.dimensions}` : ''}
                            {` · ${line.billingQuantity} ${line.billingUnit}${line.billingQuantity !== 1 ? 's' : ''}`}
                          </td>
                          <td className="px-3 py-2">
                            <span className="rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[10px] font-semibold text-foreground">
                              {line.effectiveHoldStatus}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-foreground">
                            {formatMoney(line.clientMediaTotal, c.currency, locale)}
                          </td>
                          <td className="px-3 py-2 text-right text-muted">
                            {formatMoney(line.productionCost + line.permitCost, c.currency, locale)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-xs">
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted">
                    <span>
                      {t('Media', 'Média')}:{' '}
                      <strong className="text-foreground">{formatMoney(c.mediaSubtotal, c.currency, locale)}</strong>
                    </span>
                    {c.productionAndVettingSubtotal > 0 && (
                      <span>
                        {t('Prod & Vetting', 'Prod & Visa')}:{' '}
                        <strong className="text-foreground">
                          {formatMoney(c.productionAndVettingSubtotal, c.currency, locale)}
                        </strong>
                      </span>
                    )}
                    {c.agencyFee > 0 && (
                      <span>
                        {t('Agency Fee', 'Honoraires')} ({c.effectiveAgencyFeePct}%):{' '}
                        <strong className="text-foreground">{formatMoney(c.agencyFee, c.currency, locale)}</strong>
                      </span>
                    )}
                    <span>
                      {c.taxLabel} ({c.vatPct}%):{' '}
                      <strong className="text-foreground">{formatMoney(c.vatAmount, c.currency, locale)}</strong>
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid={`client-download-xlsx-v${item.versionNumber}`}
                      onClick={() => {
                        void downloadPlanScheduleXlsx(item.id, 'client', orgId).catch((err) =>
                          setError(
                            err instanceof Error
                              ? err.message
                              : t('Could not download schedule.', 'Échec du téléchargement.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary"
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>{t('Schedule (.xlsx)', 'Plan (.xlsx)')}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`client-download-pptx-v${item.versionNumber}`}
                      onClick={() => {
                        void downloadPlanPitchDeckPptx(item.id, orgId).catch((err) =>
                          setError(
                            err instanceof Error
                              ? err.message
                              : t('Could not download pitch pack.', 'Échec du téléchargement.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary"
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>{t('Strategy Deck (.pptx)', 'Présentation (.pptx)')}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`client-download-pdf-v${item.versionNumber}`}
                      onClick={() => {
                        void downloadPitchDeckPdf(item.id, orgId).catch((err) =>
                          setError(
                            err instanceof Error
                              ? err.message
                              : t('Could not download PDF pitch deck.', 'Échec du téléchargement.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary"
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>{t('Strategy Deck (.pdf)', 'Présentation (.pdf)')}</span>
                    </button>
                    <button
                      type="button"
                      data-testid={`client-download-chart-v${item.versionNumber}`}
                      onClick={() => {
                        void downloadPlanCostReachChartSvg(item.id, orgId).catch((err) =>
                          setError(
                            err instanceof Error
                              ? err.message
                              : t('Could not download chart.', 'Échec du téléchargement.'),
                          ),
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary"
                    >
                      <Download size={13} aria-hidden="true" />
                      <span>{t('Cost vs. Reach (.svg)', 'Coût vs Portée (.svg)')}</span>
                    </button>

                    {item.status === 'sent' && !item.hasLapsedHold && (
                      <>
                        <input
                          type="text"
                          maxLength={200}
                          value={noteById[item.id] ?? ''}
                          onChange={(e) =>
                            setNoteById((prev) => ({ ...prev, [item.id]: e.target.value }))
                          }
                          placeholder={t('Optional approval note / PO ref…', 'Note ou référence BC…')}
                          className="rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-foreground"
                        />
                        <button
                          type="button"
                          disabled={busyId === item.id}
                          data-testid={`approve-plan-v${item.versionNumber}-btn`}
                          onClick={() => void handleApprove(item.id)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
                        >
                          <CheckCircle2 size={14} aria-hidden="true" />
                          <span>
                            {busyId === item.id
                              ? t('Approving…', 'Validation…')
                              : t(`Approve Plan v${item.versionNumber}`, `Approuver le plan v${item.versionNumber}`)}
                          </span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
