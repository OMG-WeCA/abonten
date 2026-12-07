'use client';

import type { BookingWorkflowStatus } from '@abonten/contracts/booking-workflow';

export function formatHoldCountdown(
  holdExpiresAt: string | null | undefined,
  locale: 'en' | 'fr',
): string | null {
  if (!holdExpiresAt) return null;
  const diffMs = Date.parse(holdExpiresAt) - Date.now();
  if (!Number.isFinite(diffMs)) return null;
  if (diffMs <= 0) {
    return locale === 'fr' ? 'Option expirée' : 'Hold expired';
  }
  const totalMinutes = Math.floor(diffMs / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours >= 1) {
    return locale === 'fr'
      ? `Expire dans ${hours}h ${minutes}m`
      : `Expires in ${hours}h ${minutes}m`;
  }
  return locale === 'fr' ? `Expire dans ${minutes}m` : `Expires in ${minutes}m`;
}

export function BookingStatusBadge({
  status,
  locale,
}: {
  status: BookingWorkflowStatus | string;
  locale: 'en' | 'fr';
}) {
  const fr = locale === 'fr';
  const map: Record<string, { label: string; cls: string }> = {
    requested: {
      label: fr ? 'Demandé' : 'Requested',
      cls: 'border-info/40 bg-info/15 text-info',
    },
    held: {
      label: fr ? 'Option active' : 'Held',
      cls: 'border-warning/40 bg-warning/15 text-warning',
    },
    confirmed: {
      label: fr ? 'Confirmé' : 'Confirmed',
      cls: 'border-success/40 bg-success/15 text-success',
    },
    live: {
      label: fr ? 'En ligne' : 'Live',
      cls: 'border-success/50 bg-success/20 text-success',
    },
    completed: {
      label: fr ? 'Terminé' : 'Completed',
      cls: 'border-border bg-surface-2 text-muted',
    },
    cancelled: {
      label: fr ? 'Annulé' : 'Cancelled',
      cls: 'border-error/40 bg-error/15 text-error',
    },
    booking: {
      label: fr ? 'En réservation' : 'Booking',
      cls: 'border-warning/40 bg-warning/15 text-warning',
    },
    planned: {
      label: fr ? 'Planifié' : 'Planned',
      cls: 'border-info/40 bg-info/15 text-info',
    },
    draft: {
      label: fr ? 'Brouillon' : 'Draft',
      cls: 'border-border bg-surface-2 text-muted',
    },
    issued: {
      label: fr ? 'Émis' : 'Issued',
      cls: 'border-success/40 bg-success/15 text-success',
    },
    invoiced: {
      label: fr ? 'Facturé' : 'Invoiced',
      cls: 'border-info/40 bg-info/15 text-info',
    },
    paid: {
      label: fr ? 'Payé' : 'Paid',
      cls: 'border-success/50 bg-success/20 text-success',
    },
    void: {
      label: fr ? 'Annulé' : 'Void',
      cls: 'border-error/40 bg-error/15 text-error',
    },
    uploaded: {
      label: fr ? 'Importé' : 'Uploaded',
      cls: 'border-info/40 bg-info/15 text-info',
    },
    approved: {
      label: fr ? 'Approuvé' : 'Approved',
      cls: 'border-success/40 bg-success/15 text-success',
    },
    rejected: {
      label: fr ? 'Révision demandée' : 'Revision requested',
      cls: 'border-error/40 bg-error/15 text-error',
    },
  };
  const entry = map[status] ?? {
    label: status,
    cls: 'border-border bg-surface-2 text-muted',
  };
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-tight ${entry.cls}`}
    >
      {entry.label}
    </span>
  );
}
