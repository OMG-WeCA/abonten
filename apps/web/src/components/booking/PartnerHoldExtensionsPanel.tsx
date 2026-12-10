'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Clock, X } from 'lucide-react';
import type { PartnerHoldExtensionItem } from '@abonten/contracts/plan-versions';
import {
  listPartnerHoldExtensions,
  respondToPartnerHoldExtension,
} from '../../lib/plan-versions-api';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';

export function PartnerHoldExtensionsPanel() {
  const { activeOrganization, capabilities } = useAuth();
  const { locale } = useLocale();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);

  const isPartner = activeOrganization?.type === 'media_partner';
  const canApprove = capabilities.includes('BOOKING_APPROVE');
  const orgId = activeOrganization?.organizationId;

  const [items, setItems] = useState<PartnerHoldExtensionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [reasonById, setReasonById] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!isPartner || !orgId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await listPartnerHoldExtensions(orgId);
      setItems(res.items ?? []);
    } catch {
      setError(t('Could not load hold extension requests.', 'Impossible de charger les demandes de prolongation.'));
    } finally {
      setLoading(false);
    }
  }, [isPartner, orgId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!isPartner || (!loading && items.length === 0 && !error)) return null;

  async function decide(item: PartnerHoldExtensionItem, decision: 'accept' | 'decline') {
    if (!orgId) return;
    setBusyId(item.bookingId);
    setError(null);
    try {
      await respondToPartnerHoldExtension(
        item.bookingId,
        {
          decision,
          holdHours: item.requestedExtensionHours as 48 | 72 | 120 | 168,
          reason: reasonById[item.bookingId],
        },
        orgId,
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not process hold extension decision.', 'Échec du traitement de la demande.'),
      );
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      className="mb-6 rounded-2xl border border-warning/40 bg-warning/10 p-4 space-y-3"
      aria-label={t('Pending hold extension requests', 'Demandes de prolongation d’option')}
      data-testid="partner-hold-extensions-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-bold text-foreground">
          <Clock size={16} className="text-warning" aria-hidden="true" />
          {t('Pending Hold Extension Requests', 'Demandes de prolongation d’option')} ({items.length})
        </h2>
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-xs text-error">
          {error}
        </div>
      )}

      {items.length > 0 && (
        <ul className="space-y-2.5">
          {items.map((item) => {
            const reqLabel =
              item.requestedExtensionHours >= 120
                ? `${item.requestedExtensionHours / 24}d`
                : `${item.requestedExtensionHours}h`;
            return (
              <li
                key={item.bookingId}
                data-testid={`partner-extension-row-${item.bookingId}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-surface p-3 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="font-semibold text-foreground">
                    {item.siteName} · {t('Face', 'Face')} {item.faceLabel}
                  </div>
                  <div className="text-muted">
                    {item.agencyName} · {item.campaignName} · {item.startDate} → {item.endDate}
                  </div>
                  <div className="text-[11px] text-warning font-medium">
                    {t('Requested extension:', 'Prolongation demandée :')} +{reqLabel}
                    {item.currentHoldExpiresAt
                      ? ` · ${t('Current expiry:', 'Expiration actuelle :')} ${item.currentHoldExpiresAt.slice(0, 16).replace('T', ' ')} UTC`
                      : ''}
                  </div>
                </div>

                {canApprove && (
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      maxLength={200}
                      value={reasonById[item.bookingId] ?? ''}
                      onChange={(e) =>
                        setReasonById((prev) => ({ ...prev, [item.bookingId]: e.target.value }))
                      }
                      placeholder={t('Optional reason if declining…', 'Motif si refus…')}
                      className="rounded-lg border border-border bg-surface-2 px-2.5 py-1.5 text-xs text-foreground"
                    />
                    <button
                      type="button"
                      disabled={busyId === item.bookingId}
                      data-testid={`decline-extension-${item.bookingId}`}
                      onClick={() => void decide(item, 'decline')}
                      className="inline-flex items-center gap-1 rounded-lg border border-error/40 bg-error/10 px-3 py-1.5 text-xs font-semibold text-error hover:bg-error/20 disabled:opacity-50"
                    >
                      <X size={13} aria-hidden="true" />
                      {t('Decline', 'Refuser')}
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.bookingId}
                      data-testid={`accept-extension-${item.bookingId}`}
                      onClick={() => void decide(item, 'accept')}
                      className="inline-flex items-center gap-1 rounded-lg bg-success px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50"
                    >
                      <Check size={13} aria-hidden="true" />
                      {t(`Accept (+${reqLabel})`, `Accepter (+${reqLabel})`)}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
