'use client';

import { Bell, CheckCircle2, LoaderCircle, Mail, Save } from 'lucide-react';
import { FormEvent, useEffect, useState } from 'react';
import { apiJson } from '../../lib/api';
import { useAuth } from '../auth/AuthProvider';
import { useLocale } from '../LocaleProvider';

interface NotificationPreferences {
  bookingInApp: boolean;
  bookingEmail: boolean;
  popInApp: boolean;
  popEmail: boolean;
  slaInApp: boolean;
  slaEmail: boolean;
  reportInApp: boolean;
  reportEmail: boolean;
  creativeInApp: boolean;
  creativeEmail: boolean;
  digestCadence: 'daily' | 'weekly' | 'off';
  emailLocale: 'en' | 'fr' | null;
}

const DEFAULT_PREFS: NotificationPreferences = {
  bookingInApp: true,
  bookingEmail: true,
  popInApp: true,
  popEmail: true,
  slaInApp: true,
  slaEmail: true,
  reportInApp: true,
  reportEmail: true,
  creativeInApp: true,
  creativeEmail: true,
  digestCadence: 'weekly',
  emailLocale: null,
};

export function NotificationPreferencesPanel() {
  const { activeOrganization } = useAuth();
  const { locale } = useLocale();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const orgId = activeOrganization?.organizationId;

  const [prefs, setPrefs] = useState<NotificationPreferences>(DEFAULT_PREFS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!orgId) return;
    let active = true;
    setLoading(true);
    void apiJson<NotificationPreferences>('/api/notifications/preferences', {
      headers: { 'X-Org-Id': orgId },
    })
      .then((res) => {
        if (active) setPrefs(res);
      })
      .catch((err) => {
        if (active)
          setError(
            err instanceof Error
              ? err.message
              : t('Could not load notification preferences.', 'Impossible de charger vos préférences.'),
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [orgId]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!orgId) return;
    setSaving(true);
    setNotice('');
    setError('');
    try {
      const updated = await apiJson<NotificationPreferences>('/api/notifications/preferences', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'X-Org-Id': orgId },
        body: JSON.stringify(prefs),
      });
      setPrefs(updated);
      setNotice(t('Notification preferences saved.', 'Préférences de notification enregistrées.'));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not save preferences.', 'Impossible d’enregistrer les préférences.'),
      );
    } finally {
      setSaving(false);
    }
  };

  const rows: Array<{
    keyInApp: keyof NotificationPreferences;
    keyEmail: keyof NotificationPreferences;
    title: string;
    desc: string;
  }> = [
    {
      keyInApp: 'bookingInApp',
      keyEmail: 'bookingEmail',
      title: t('Bookings & Holds', 'Réservations et options'),
      desc: t(
        'New booking requests, 48h holds, expiry warnings, confirmations, amendments & cancellations.',
        'Nouvelles demandes, options 48h, rappels d’expiration, confirmations, modifications et annulations.',
      ),
    },
    {
      keyInApp: 'popInApp',
      keyEmail: 'popEmail',
      title: t('POP Capture & Exceptions', 'Capture POP et anomalies'),
      desc: t(
        'Daily proof-of-performance submissions and non-intact or damaged face flags.',
        'Preuves de diffusion quotidiennes et signalements de panneaux non intacts.',
      ),
    },
    {
      keyInApp: 'slaInApp',
      keyEmail: 'slaEmail',
      title: t('Issue Tracking & SLA Alerts', 'Incidents et alertes SLA'),
      desc: t(
        'New operational issues, status changes, and approaching or breached SLA deadlines.',
        'Nouveaux incidents, changements de statut et échéances SLA proches ou dépassées.',
      ),
    },
    {
      keyInApp: 'reportInApp',
      keyEmail: 'reportEmail',
      title: t('Scheduled Report Digests', 'Synthèses de rapports programmées'),
      desc: t(
        'Recurring daily, weekly, or monthly delivery & compliance digests.',
        'Synthèses quotidiennes, hebdomadaires ou mensuelles de diffusion et conformité.',
      ),
    },
    {
      keyInApp: 'creativeInApp',
      keyEmail: 'creativeEmail',
      title: t('Creative Artwork Reviews', 'Validations de créations'),
      desc: t(
        'New artwork uploaded to storage and partner approval or revision decisions.',
        'Nouvelles créations déposées et décisions d’approbation des partenaires.',
      ),
    },
  ];

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted">
        <LoaderCircle className="h-4 w-4 animate-spin text-primary" />
        {t('Loading preferences…', 'Chargement des préférences…')}
      </div>
    );
  }

  return (
    <form onSubmit={(e) => void save(e)} className="space-y-6">
      <div className="border-b border-border pb-5">
        <h2 className="flex items-center gap-2 text-xl font-bold text-foreground">
          <Bell className="h-5 w-5 text-primary" />
          {t('Notification Preferences & Digests', 'Préférences de notification et synthèses')}
        </h2>
        <p className="mt-1.5 text-sm leading-6 text-muted">
          {t(
            'Choose how you receive operational alerts and localized EN / FR transactional emails for this workspace.',
            'Choisissez comment recevoir les alertes et e-mails transactionnels localisés EN / FR pour cet espace.',
          )}
        </p>
      </div>

      {notice && (
        <div className="flex items-center gap-2 rounded-xl border border-success/40 bg-success/10 px-4 py-3 text-sm font-semibold text-success">
          <CheckCircle2 className="h-4 w-4" />
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-error/40 bg-error/10 px-4 py-3 text-sm font-semibold text-error">
          {error}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-border bg-surface">
        <div className="grid grid-cols-[1fr_92px_92px] items-center border-b border-border bg-surface-2 px-4 py-3 text-[11px] font-bold uppercase tracking-wide text-muted">
          <span>{t('Event category', 'Catégorie d’événement')}</span>
          <span className="text-center">{t('In-App', 'Cloche')}</span>
          <span className="text-center">{t('Email', 'E-mail')}</span>
        </div>
        <div className="divide-y divide-border">
          {rows.map((row) => (
            <div
              key={row.keyInApp}
              className="grid grid-cols-[1fr_92px_92px] items-center gap-3 px-4 py-3.5"
            >
              <div>
                <p className="text-sm font-bold text-foreground">{row.title}</p>
                <p className="mt-0.5 text-xs leading-5 text-muted">{row.desc}</p>
              </div>
              <div className="flex justify-center">
                <input
                  type="checkbox"
                  aria-label={`${row.title} in-app`}
                  checked={Boolean(prefs[row.keyInApp])}
                  onChange={(e) =>
                    setPrefs((prev) => ({ ...prev, [row.keyInApp]: e.target.checked }))
                  }
                  className="h-4 w-4 accent-primary"
                />
              </div>
              <div className="flex justify-center">
                <input
                  type="checkbox"
                  aria-label={`${row.title} email`}
                  checked={Boolean(prefs[row.keyEmail])}
                  onChange={(e) =>
                    setPrefs((prev) => ({ ...prev, [row.keyEmail]: e.target.checked }))
                  }
                  className="h-4 w-4 accent-primary"
                />
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-xl border border-border bg-surface p-4">
          <p className="text-xs font-bold uppercase tracking-wide text-muted">
            {t('Digest Cadence', 'Fréquence des synthèses')}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            {(['daily', 'weekly', 'off'] as const).map((cadence) => (
              <button
                key={cadence}
                type="button"
                onClick={() => setPrefs((prev) => ({ ...prev, digestCadence: cadence }))}
                className={`rounded-lg border px-3 py-1.5 text-xs font-bold transition ${
                  prefs.digestCadence === cadence
                    ? 'border-primary bg-primary text-white'
                    : 'border-border bg-background text-muted hover:text-foreground'
                }`}
              >
                {cadence === 'daily'
                  ? t('Daily', 'Quotidien')
                  : cadence === 'weekly'
                    ? t('Weekly', 'Hebdomadaire')
                    : t('Off', 'Désactivé')}
              </button>
            ))}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-surface p-4">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-muted">
            <Mail className="h-3.5 w-3.5" />
            {t('Email Template Language', 'Langue des e-mails')}
          </p>
          <select
            value={prefs.emailLocale ?? ''}
            onChange={(e) =>
              setPrefs((prev) => ({
                ...prev,
                emailLocale:
                  e.target.value === 'en' || e.target.value === 'fr' ? e.target.value : null,
              }))
            }
            className="mt-3 h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-primary"
          >
            <option value="">
              {t('Follow account / workspace locale', 'Suivre la langue du compte / espace')}
            </option>
            <option value="en">English (EN)</option>
            <option value="fr">Français (FR)</option>
          </select>
        </div>
      </div>

      <button
        type="submit"
        disabled={saving}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 text-sm font-bold text-white transition hover:bg-primary-hover disabled:opacity-60"
      >
        {saving ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        {t('Save Notification Preferences', 'Enregistrer les préférences')}
      </button>
    </form>
  );
}
