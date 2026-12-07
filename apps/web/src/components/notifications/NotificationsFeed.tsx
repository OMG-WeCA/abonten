'use client';

import {
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCheck,
  CheckCircle2,
  Clock,
  Info,
  LoaderCircle,
  Settings2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { apiJson } from '../../lib/api';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';
import {
  formatRelativeTime,
  type NotificationItem,
  type NotificationListData,
} from './NotificationBell';

type FilterTab = 'all' | 'unread' | 'booking' | 'pop_sla' | 'report' | 'creative';

export function NotificationsFeed() {
  const router = useRouter();
  const { activeOrganization } = useAuth();
  const { locale } = useLocale();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);

  const [filter, setFilter] = useState<FilterTab>('all');
  const [data, setData] = useState<NotificationListData>({ items: [], unreadCount: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const orgId = activeOrganization?.organizationId;

  const load = useCallback(async () => {
    if (!orgId) return;
    setLoading(true);
    setError('');
    try {
      const res = await apiJson<NotificationListData>('/api/notifications?limit=100', {
        headers: { 'X-Org-Id': orgId },
      });
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not load notifications.', 'Impossible de charger les notifications.'),
      );
    } finally {
      setLoading(false);
    }
  }, [orgId, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const markRead = async (item: NotificationItem, navigate = false) => {
    if (orgId && !item.readAt) {
      try {
        await apiJson(`/api/notifications/${item.id}/read`, {
          method: 'PATCH',
          headers: { 'X-Org-Id': orgId },
        });
        const now = new Date().toISOString();
        setData((prev) => ({
          ...prev,
          unreadCount: Math.max(0, prev.unreadCount - 1),
          items: prev.items.map((x) => (x.id === item.id ? { ...x, readAt: now } : x)),
        }));
      } catch {
        // Proceed
      }
    }
    if (navigate && item.deepLink) {
      router.push(item.deepLink);
    }
  };

  const markAllRead = async () => {
    if (!orgId || data.unreadCount === 0) return;
    setBusy(true);
    try {
      await apiJson('/api/notifications/read-all', {
        method: 'POST',
        headers: { 'X-Org-Id': orgId },
      });
      const now = new Date().toISOString();
      setData((prev) => ({
        ...prev,
        unreadCount: 0,
        items: prev.items.map((x) => ({ ...x, readAt: x.readAt ?? now })),
      }));
    } finally {
      setBusy(false);
    }
  };

  const filtered = data.items.filter((item) => {
    if (filter === 'unread') return !item.readAt;
    if (filter === 'booking') return item.category === 'booking';
    if (filter === 'pop_sla') return item.category === 'pop' || item.category === 'sla';
    if (filter === 'report') return item.category === 'report';
    if (filter === 'creative') return item.category === 'creative';
    return true;
  });

  const filterPills: Array<{ id: FilterTab; label: string; count?: number }> = [
    { id: 'all', label: t('All', 'Toutes'), count: data.total },
    { id: 'unread', label: t('Unread', 'Non lues'), count: data.unreadCount },
    { id: 'booking', label: t('Bookings & Holds', 'Réservations & Options') },
    { id: 'pop_sla', label: t('POP & SLA', 'POP & SLA') },
    { id: 'report', label: t('Reports', 'Rapports') },
    { id: 'creative', label: t('Creatives', 'Créations') },
  ];

  const severityBadge = (sev: NotificationItem['severity']) => {
    if (sev === 'critical')
      return 'border-error/40 bg-error/10 text-error';
    if (sev === 'warning')
      return 'border-warning/40 bg-warning/10 text-warning';
    if (sev === 'success')
      return 'border-success/40 bg-success/10 text-success';
    return 'border-info/40 bg-info/10 text-info';
  };

  const categoryLabel = (cat: NotificationItem['category']) => {
    if (cat === 'booking') return t('Bookings', 'Réservations');
    if (cat === 'pop') return 'POP';
    if (cat === 'sla') return 'SLA';
    if (cat === 'report') return t('Reports', 'Rapports');
    return t('Creatives', 'Créations');
  };

  const deepLinkLabel = (link: string | null) => {
    if (link === '/bookings') return t('Open Bookings', 'Voir réservations');
    if (link === '/campaigns') return t('View Campaign', 'Voir campagne');
    if (link === '/monitoring') return t('Open Monitoring', 'Voir suivi live');
    if (link === '/reports') return t('Open Reports', 'Voir rapports');
    return t('Open', 'Ouvrir');
  };

  return (
    <div className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="flex items-center gap-2.5 text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            <Bell className="h-6 w-6 text-primary" />
            {t('Notifications & Activity Feed', 'Notifications et flux d’activité')}
          </h1>
          <p className="mt-1.5 text-sm text-muted">
            {t(
              'Real-time booking holds, POP exceptions, SLA escalations, creative reviews, and scheduled digests.',
              'Options de réservation, anomalies POP, alertes SLA, validations créatives et synthèses périodiques.',
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || data.unreadCount === 0}
            onClick={() => void markAllRead()}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3.5 text-sm font-semibold text-foreground transition hover:border-primary/40 disabled:opacity-50"
          >
            <CheckCheck className="h-4 w-4 text-primary" />
            {t('Mark all read', 'Tout marquer comme lu')}
          </button>
          <button
            type="button"
            onClick={() => router.push('/settings?tab=notifications')}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface-2 px-3.5 text-sm font-semibold text-muted transition hover:text-foreground"
          >
            <Settings2 className="h-4 w-4" />
            {t('Preferences', 'Préférences')}
          </button>
        </div>
      </div>

      <div className="mt-6 flex flex-wrap items-center gap-2">
        {filterPills.map((pill) => {
          const active = filter === pill.id;
          return (
            <button
              key={pill.id}
              type="button"
              onClick={() => setFilter(pill.id)}
              className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 text-xs font-bold transition ${
                active
                  ? 'border-primary bg-primary text-white'
                  : 'border-border bg-surface text-muted hover:border-primary/40 hover:text-foreground'
              }`}
            >
              <span>{pill.label}</span>
              {pill.count !== undefined && (
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[10px] ${
                    active ? 'bg-white/20 text-white' : 'bg-surface-2 text-muted'
                  }`}
                >
                  {pill.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {error && (
        <div className="mt-6 rounded-xl border border-error/40 bg-error/10 p-4 text-sm font-medium text-error">
          {error}
        </div>
      )}

      {loading ? (
        <div className="mt-10 flex items-center justify-center gap-2 py-12 text-sm text-muted">
          <LoaderCircle className="h-5 w-5 animate-spin text-primary" />
          {t('Loading notifications…', 'Chargement des notifications…')}
        </div>
      ) : filtered.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-border bg-surface p-10 text-center">
          <Bell className="mx-auto h-8 w-8 text-muted/60" />
          <p className="mt-3 text-base font-bold text-foreground">
            {t('No notifications in this view', 'Aucune notification dans cette vue')}
          </p>
          <p className="mt-1 text-sm text-muted">
            {t(
              'New booking requests, holds, POP exceptions, and report digests will appear here automatically.',
              'Les nouvelles demandes de réservation, options, anomalies POP et synthèses apparaîtront ici automatiquement.',
            )}
          </p>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {filtered.map((item) => {
            const unread = !item.readAt;
            return (
              <li
                key={item.id}
                className={`rounded-2xl border p-4 transition sm:p-5 ${
                  unread
                    ? 'border-primary/45 bg-surface shadow-sm'
                    : 'border-border bg-surface-2/80 opacity-85'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    {unread && (
                      <span
                        className="h-2.5 w-2.5 rounded-full bg-primary"
                        aria-label={t('Unread', 'Non lue')}
                      />
                    )}
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${severityBadge(item.severity)}`}
                    >
                      {item.severity === 'critical' || item.severity === 'warning' ? (
                        <AlertTriangle className="h-3 w-3" />
                      ) : item.severity === 'success' ? (
                        <CheckCircle2 className="h-3 w-3" />
                      ) : (
                        <Info className="h-3 w-3" />
                      )}
                      {item.severity}
                    </span>
                    <span className="rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] font-semibold text-muted">
                      {categoryLabel(item.category)}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs text-muted">
                    <Clock className="h-3.5 w-3.5" />
                    {formatRelativeTime(item.createdAt, locale)}
                  </span>
                </div>

                <div className="mt-2.5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                  <div className="min-w-0 flex-1">
                    <h2 className="text-base font-bold text-foreground">{item.title}</h2>
                    <p className="mt-1 text-sm leading-6 text-muted">{item.body}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {unread && (
                      <button
                        type="button"
                        onClick={() => void markRead(item, false)}
                        className="rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-muted transition hover:text-foreground"
                      >
                        {t('Mark read', 'Marquer lu')}
                      </button>
                    )}
                    {item.deepLink && (
                      <button
                        type="button"
                        onClick={() => void markRead(item, true)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-primary-hover"
                      >
                        {deepLinkLabel(item.deepLink)}
                        <ArrowRight className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
