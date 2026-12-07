'use client';

import {
  AlertTriangle,
  Bell,
  CheckCheck,
  CheckCircle2,
  FileBarChart2,
  Info,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiJson } from '../../lib/api';
import { confirmUnsavedNavigation } from '../../lib/unsaved-navigation';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';

export interface NotificationItem {
  id: string;
  organizationId: string;
  userId: string;
  category: 'booking' | 'pop' | 'sla' | 'report' | 'creative';
  eventType: string;
  severity: 'info' | 'success' | 'warning' | 'critical';
  title: string;
  body: string;
  deepLink: string | null;
  entityType: string | null;
  entityId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface NotificationListData {
  items: NotificationItem[];
  unreadCount: number;
  total: number;
}

export function formatRelativeTime(iso: string, locale: 'en' | 'fr'): string {
  const diffMs = Math.max(0, Date.now() - new Date(iso).getTime());
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return locale === 'fr' ? 'À l’instant' : 'Just now';
  if (mins < 60) return locale === 'fr' ? `Il y a ${mins} min` : `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return locale === 'fr' ? `Il y a ${hours} h` : `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return locale === 'fr' ? `Il y a ${days} j` : `${days}d ago`;
}

export function NotificationBell({ compact = false }: { compact?: boolean }) {
  const router = useRouter();
  const { activeOrganization } = useAuth();
  const { locale } = useLocale();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);

  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NotificationListData>({ items: [], unreadCount: 0, total: 0 });
  const [busy, setBusy] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const orgId = activeOrganization?.organizationId;

  const fetchNotifications = useCallback(async () => {
    if (!orgId) return;
    try {
      const res = await apiJson<NotificationListData>('/api/notifications?limit=6', {
        headers: { 'X-Org-Id': orgId },
      });
      setData(res);
    } catch {
      // Non-fatal in header poll
    }
  }, [orgId]);

  useEffect(() => {
    void fetchNotifications();
    const id = window.setInterval(() => void fetchNotifications(), 45_000);
    return () => window.clearInterval(id);
  }, [fetchNotifications]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const markReadAndOpen = async (item: NotificationItem) => {
    if (orgId && !item.readAt) {
      try {
        await apiJson(`/api/notifications/${item.id}/read`, {
          method: 'PATCH',
          headers: { 'X-Org-Id': orgId },
        });
        setData((prev) => ({
          ...prev,
          unreadCount: Math.max(0, prev.unreadCount - 1),
          items: prev.items.map((x) =>
            x.id === item.id ? { ...x, readAt: new Date().toISOString() } : x,
          ),
        }));
      } catch {
        // Proceed with navigation
      }
    }
    setOpen(false);
    if (item.deepLink && confirmUnsavedNavigation()) {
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

  const severityBarClass = (sev: NotificationItem['severity']) => {
    if (sev === 'critical') return 'bg-error';
    if (sev === 'warning') return 'bg-warning';
    if (sev === 'success') return 'bg-success';
    return 'bg-info';
  };

  const SeverityIcon = ({ sev }: { sev: NotificationItem['severity'] }) => {
    if (sev === 'critical') return <AlertTriangle className="h-3.5 w-3.5 text-error" />;
    if (sev === 'warning') return <AlertTriangle className="h-3.5 w-3.5 text-warning" />;
    if (sev === 'success') return <CheckCircle2 className="h-3.5 w-3.5 text-success" />;
    return <Info className="h-3.5 w-3.5 text-info" />;
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next) void fetchNotifications();
        }}
        aria-label={t('Notifications', 'Notifications')}
        aria-expanded={open}
        data-testid="notification-bell-button"
        className={
          compact
            ? 'agency-workspace-icon relative'
            : 'relative flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-border bg-surface text-foreground transition hover:border-primary/50 hover:text-primary'
        }
      >
        <Bell className="h-4 w-4" aria-hidden />
        {data.unreadCount > 0 && (
          <span
            data-testid="notification-unread-badge"
            className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold leading-none text-white"
          >
            {data.unreadCount > 99 ? '99+' : data.unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label={t('Recent notifications', 'Notifications récentes')}
          className="absolute right-0 top-12 z-50 w-96 max-w-[92vw] overflow-hidden rounded-xl border border-border bg-surface-2 shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-foreground">
                {t('Notifications', 'Notifications')}
              </span>
              {data.unreadCount > 0 && (
                <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-bold text-primary">
                  {data.unreadCount} {t('unread', 'non lues')}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {data.unreadCount > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void markAllRead()}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-info hover:underline disabled:opacity-50"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  {t('Mark all read', 'Tout lire')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={t('Close', 'Fermer')}
                className="rounded p-1 text-muted hover:bg-surface hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div className="max-h-96 divide-y divide-border overflow-y-auto">
            {data.items.length === 0 ? (
              <div className="px-4 py-8 text-center text-sm text-muted">
                {t('You are all caught up.', 'Aucune nouvelle notification.')}
              </div>
            ) : (
              data.items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void markReadAndOpen(item)}
                  className={`flex w-full items-start gap-3 px-4 py-3 text-left transition hover:bg-surface ${
                    item.readAt ? 'opacity-75' : 'bg-surface/60'
                  }`}
                >
                  <span
                    className={`mt-1 h-9 w-1 shrink-0 rounded-full ${severityBarClass(item.severity)}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wide text-muted">
                        <SeverityIcon sev={item.severity} />
                        {item.category}
                      </span>
                      <span className="text-[11px] text-muted">
                        {formatRelativeTime(item.createdAt, locale)}
                      </span>
                    </div>
                    <p className="mt-0.5 line-clamp-1 text-sm font-semibold text-foreground">
                      {item.title}
                    </p>
                    <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-muted">{item.body}</p>
                  </div>
                </button>
              ))
            )}
          </div>

          <div className="border-t border-border bg-surface/50 p-3">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                if (confirmUnsavedNavigation()) router.push('/notifications');
              }}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-bold text-white transition hover:bg-primary-hover"
            >
              <FileBarChart2 className="h-3.5 w-3.5" />
              {t('View all notifications', 'Voir toutes les notifications')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
