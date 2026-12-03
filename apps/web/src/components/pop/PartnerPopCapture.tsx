'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CloudOff,
  CloudUpload,
  Crosshair,
  History,
  Lock,
  MapPin,
  RefreshCw,
  Send,
  Wifi,
  X,
} from 'lucide-react';
import type {
  CreatePopCheckInput,
  PartnerPopAssignment,
  PartnerPopWorkspaceResponse,
  PopConditionStatus,
  PopPhotoKind,
  PopRecordSummary,
} from '@abonten/contracts/pop-monitoring';
import {
  createPopCheck,
  getPartnerPopWorkspace,
  uploadPopPhoto,
} from '../../lib/pop-monitoring-api';
import { useAuth } from '../auth/AuthProvider';
import { BookingStatusBadge } from '../booking/BookingStatusBadge';
import { useLocale } from '../LocaleProvider';
import { GeofenceBadge, PopConditionBadge, PopPhotoThumbnail } from './PopStatusBadge';

const OFFLINE_QUEUE_KEY = 'abonten.pop.offlineQueue.v1';

interface QueuedPopCheck extends CreatePopCheckInput {
  queuedAt: string;
  siteLabel: string;
}

const CONDITION_OPTIONS: Array<{ value: PopConditionStatus; en: string; fr: string }> = [
  { value: 'intact', en: 'Intact', fr: 'Intact' },
  { value: 'damaged', en: 'Damaged', fr: 'Endommagé' },
  { value: 'creative_missing', en: 'Creative Missing', fr: 'Visuel absent' },
  { value: 'lighting_issue', en: 'Lighting Issue', fr: 'Problème éclairage' },
  { value: 'wrong_creative', en: 'Wrong Creative', fr: 'Mauvais visuel' },
  { value: 'obstructed', en: 'Obstructed', fr: 'Obstrué' },
  { value: 'competitor_overlap', en: 'Competitor Overlap', fr: 'Conflit concurrent' },
  { value: 'site_down', en: 'Site Down', fr: 'Site hors service' },
];

function readOfflineQueue(): QueuedPopCheck[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(OFFLINE_QUEUE_KEY);
    return raw ? (JSON.parse(raw) as QueuedPopCheck[]) : [];
  } catch {
    return [];
  }
}

function writeOfflineQueue(items: QueuedPopCheck[]): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items));
  } catch {
    /* ignore storage quota errors */
  }
}

function calcMetres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function PartnerPopCapture() {
  const { activeOrganization, capabilities } = useAuth();
  const { locale } = useLocale();
  const fr = locale === 'fr';
  const t = (en: string, french: string) => (fr ? french : en);

  const isPartner = activeOrganization?.type === 'media_partner';
  const canCapture = capabilities.includes('POP_CAPTURE') || capabilities.includes('POP_MANAGE');

  const [data, setData] = useState<PartnerPopWorkspaceResponse | null>(null);
  const [selectedBookingId, setSelectedBookingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Capture form state
  const [status, setStatus] = useState<PopConditionStatus>('intact');
  const [conditionNotes, setConditionNotes] = useState('');
  const [latitude, setLatitude] = useState('');
  const [longitude, setLongitude] = useState('');
  const [photoKind, setPhotoKind] = useState<PopPhotoKind>('creative_visible');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Append-only correction state
  const [correctingPop, setCorrectingPop] = useState<PopRecordSummary | null>(null);
  const [correctionReason, setCorrectionReason] = useState('');

  // Offline queue state
  const [isOnline, setIsOnline] = useState(true);
  const [offlineQueue, setOfflineQueue] = useState<QueuedPopCheck[]>([]);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (!isPartner) {
      setLoading(false);
      return;
    }
    setError(null);
    try {
      const res = await getPartnerPopWorkspace();
      setData(res);
      setSelectedBookingId((prev) => {
        if (prev && res.assignments.some((a) => a.bookingId === prev)) return prev;
        return res.assignments[0]?.bookingId ?? null;
      });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not load POP capture workspace.', 'Impossible de charger l’espace POP.'),
      );
    } finally {
      setLoading(false);
    }
  }, [isPartner, fr]);

  useEffect(() => {
    setOfflineQueue(readOfflineQueue());
    if (typeof window !== 'undefined') {
      setIsOnline(navigator.onLine);
      const onOnline = () => setIsOnline(true);
      const onOffline = () => setIsOnline(false);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      return () => {
        window.removeEventListener('online', onOnline);
        window.removeEventListener('offline', onOffline);
      };
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return () => {
      if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    };
  }, [photoPreviewUrl]);

  const selectedAssignment: PartnerPopAssignment | null = useMemo(() => {
    if (!data?.assignments.length) return null;
    return data.assignments.find((a) => a.bookingId === selectedBookingId) ?? data.assignments[0];
  }, [data, selectedBookingId]);

  // Pre-fill coordinates with site pin when switching assignments if empty
  useEffect(() => {
    if (!selectedAssignment) return;
    setCorrectingPop(null);
    setCorrectionReason('');
    if (
      selectedAssignment.siteLatitude != null &&
      selectedAssignment.siteLongitude != null
    ) {
      setLatitude(selectedAssignment.siteLatitude.toFixed(6));
      setLongitude(selectedAssignment.siteLongitude.toFixed(6));
    } else {
      setLatitude('');
      setLongitude('');
    }
  }, [selectedAssignment?.bookingId]);

  const bookingHistory = useMemo(() => {
    if (!data || !selectedAssignment) return [];
    return data.recentChecks.filter((p) => p.bookingId === selectedAssignment.bookingId);
  }, [data, selectedAssignment]);

  const liveDistance = useMemo(() => {
    if (
      !selectedAssignment ||
      selectedAssignment.siteLatitude == null ||
      selectedAssignment.siteLongitude == null
    ) {
      return null;
    }
    const lat = Number(latitude);
    const lon = Number(longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || !latitude.trim() || !longitude.trim()) {
      return null;
    }
    return calcMetres(selectedAssignment.siteLatitude, selectedAssignment.siteLongitude, lat, lon);
  }, [selectedAssignment, latitude, longitude]);

  const liveGeoStatus =
    liveDistance === null
      ? 'missing'
      : liveDistance <= 250
        ? 'verified'
        : liveDistance <= 1000
          ? 'warning'
          : 'out_of_range';

  function handleFileChange(file: File | null) {
    if (photoPreviewUrl) URL.revokeObjectURL(photoPreviewUrl);
    setPhotoFile(file);
    setPhotoPreviewUrl(file ? URL.createObjectURL(file) : null);
  }

  function detectBrowserGps() {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError(t('Browser geolocation is unavailable on this device.', 'Géolocalisation indisponible.'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLatitude(pos.coords.latitude.toFixed(6));
        setLongitude(pos.coords.longitude.toFixed(6));
        setError(null);
      },
      () => {
        setError(
          t(
            'Could not read device GPS. You can use the Site Pin coordinates or enter GPS manually.',
            'Impossible de lire le GPS. Utilisez le point du site ou saisissez manuellement.',
          ),
        );
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  }

  async function syncOfflineQueue() {
    if (!offlineQueue.length) return;
    setSyncingQueue(true);
    setError(null);
    const remaining: QueuedPopCheck[] = [];
    let syncedCount = 0;
    for (const item of offlineQueue) {
      try {
        await createPopCheck({
          bookingId: item.bookingId,
          checkDate: item.checkDate,
          status: item.status,
          conditionNotes: item.conditionNotes,
          latitude: item.latitude,
          longitude: item.longitude,
          capturedAt: item.capturedAt,
          deviceId: item.deviceId,
          clientRecordId: item.clientRecordId,
          supersedesPopId: item.supersedesPopId,
          correctionReason: item.correctionReason,
        });
        syncedCount++;
      } catch {
        remaining.push(item);
      }
    }
    setOfflineQueue(remaining);
    writeOfflineQueue(remaining);
    setSyncingQueue(false);
    if (syncedCount > 0) {
      setMessage(
        t(
          `Synced ${syncedCount} offline POP check(s) cleanly.`,
          `${syncedCount} contrôle(s) POP hors ligne synchronisé(s).`,
        ),
      );
      await load();
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedAssignment) return;
    setSubmitting(true);
    setError(null);
    setMessage(null);

    const parsedLat = latitude.trim() ? Number(latitude) : null;
    const parsedLon = longitude.trim() ? Number(longitude) : null;
    const clientRecordId = `pop-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

    const payload: CreatePopCheckInput = {
      bookingId: selectedAssignment.bookingId,
      checkDate: data?.checkDate,
      status,
      conditionNotes: conditionNotes.trim() || null,
      latitude: Number.isFinite(parsedLat) ? parsedLat : null,
      longitude: Number.isFinite(parsedLon) ? parsedLon : null,
      capturedAt: new Date().toISOString(),
      deviceId: 'web-field-capture',
      clientRecordId,
      ...(correctingPop
        ? {
            supersedesPopId: correctingPop.id,
            correctionReason: correctionReason.trim() || 'Field follow-up correction',
          }
        : {}),
    };

    if (!isOnline) {
      const next = [
        ...offlineQueue,
        {
          ...payload,
          queuedAt: new Date().toISOString(),
          siteLabel: `${selectedAssignment.siteCode} · Face ${selectedAssignment.faceLabel}`,
        },
      ];
      setOfflineQueue(next);
      writeOfflineQueue(next);
      setMessage(
        t(
          'Saved to offline sync queue. It will upload idempotently once connectivity returns.',
          'Enregistré hors ligne. La synchronisation s’effectuera dès le retour du réseau.',
        ),
      );
      setSubmitting(false);
      return;
    }

    try {
      const created = await createPopCheck(payload);
      if (photoFile) {
        await uploadPopPhoto(created.id, photoFile, photoKind);
      }
      setConditionNotes('');
      setStatus('intact');
      setCorrectingPop(null);
      setCorrectionReason('');
      handleFileChange(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setMessage(
        created.status === 'intact'
          ? t(
              `Immutable POP check synced for ${selectedAssignment.siteCode} (Face ${selectedAssignment.faceLabel}).`,
              `Contrôle POP immuable synchronisé pour ${selectedAssignment.siteCode} (Face ${selectedAssignment.faceLabel}).`,
            )
          : t(
              `POP exception synced and Issue automatically opened for ${selectedAssignment.siteCode}.`,
              `Anomalie POP enregistrée et incident créé automatiquement pour ${selectedAssignment.siteCode}.`,
            ),
      );
      await load();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : t('Could not submit POP check.', 'Impossible d’enregistrer le contrôle POP.'),
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (!isPartner) {
    return (
      <div className="mx-auto max-w-4xl px-4 py-12">
        <div className="rounded-xl border border-border bg-surface p-8">
          <h1 className="text-xl font-bold text-foreground">
            {t('Daily Field Proof of Performance', 'Preuve de diffusion terrain (POP)')}
          </h1>
          <p className="mt-2 text-sm text-muted">
            {t(
              'Switch to a media partner workspace with POP capture access to submit daily field checks.',
              'Passez sur un espace régie partenaire pour soumettre les contrôles terrain.',
            )}
          </p>
        </div>
      </div>
    );
  }

  const summary = data?.summary;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
            {t('Daily Field Proof of Performance', 'Preuve de diffusion terrain (POP)')}
          </h1>
          <p className="mt-1 text-sm text-muted">
            {t(
              'Capture geotagged daily verification checks for confirmed flights. Synced checks are immutable; corrections append cleanly.',
              'Capturez des preuves géolocalisées quotidiennes. Les contrôles synchronisés sont immuables ; les corrections s’ajoutent au journal.',
            )}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold leading-tight ${
              isOnline
                ? 'border-success/40 bg-success/15 text-success'
                : 'border-warning/40 bg-warning/15 text-warning'
            }`}
          >
            {isOnline ? <Wifi size={13} aria-hidden="true" /> : <CloudOff size={13} aria-hidden="true" />}
            {isOnline
              ? t(`Online · ${offlineQueue.length} Queued`, `En ligne · ${offlineQueue.length} en attente`)
              : t(`Offline · ${offlineQueue.length} Queued`, `Hors ligne · ${offlineQueue.length} en attente`)}
          </span>
          <button
            type="button"
            onClick={() => void load()}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-surface px-3 text-xs font-semibold text-foreground transition hover:bg-surface-2"
          >
            <RefreshCw size={14} aria-hidden="true" />
            {t('Refresh', 'Actualiser')}
          </button>
        </div>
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

      {/* Main 2-column operator workspace */}
      {loading ? (
        <div className="rounded-xl border border-border bg-surface p-10 text-center text-sm text-muted">
          {t('Loading active bookings for POP capture…', 'Chargement des réservations actives…')}
        </div>
      ) : !data?.assignments.length ? (
        <div className="rounded-xl border border-dashed border-border bg-surface p-10 text-center text-sm text-muted">
          {t(
            'No active confirmed or held flights found for your organization yet.',
            'Aucune réservation active ou en option pour votre régie.',
          )}
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[360px_minmax(0,1fr)]">
          {/* Left column: Today's flights + Offline sync box */}
          <aside className="space-y-4">
            <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[11px] font-bold uppercase tracking-wider text-muted">
                  {t(
                    `Active Bookings (${summary?.activeFlights ?? 0})`,
                    `Réservations actives (${summary?.activeFlights ?? 0})`,
                  )}
                </h2>
                <span className="text-[11px] font-semibold text-success">
                  {summary?.checkedToday ?? 0}/{summary?.activeFlights ?? 0}{' '}
                  {t('checked', 'vérifiées')}
                </span>
              </div>
              <div className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs font-semibold text-foreground">
                {t('Check Date (UTC):', 'Date (UTC) :')} {data.checkDate}
              </div>
              <ul className="space-y-2">
                {data.assignments.map((a) => {
                  const active = a.bookingId === selectedAssignment?.bookingId;
                  return (
                    <li key={a.bookingId}>
                      <button
                        type="button"
                        onClick={() => setSelectedBookingId(a.bookingId)}
                        className={`w-full rounded-lg border p-3 text-left transition ${
                          active
                            ? 'border-primary bg-surface-2 ring-1 ring-primary/30'
                            : 'border-border bg-background/40 hover:border-primary/40 hover:bg-surface-2'
                        }`}
                      >
                        <div className="text-sm font-bold text-foreground">
                          {a.siteCode} · {a.siteName}
                        </div>
                        <div className="mt-0.5 text-xs text-muted">
                          {t('Face', 'Face')} {a.faceLabel} · {a.dimensions} · {a.campaignName}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {a.openIssueCount > 0 ? (
                            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-error/40 bg-error/15 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-error">
                              {t('Issue Flagged', 'Incident ouvert')}
                            </span>
                          ) : a.checkedToday ? (
                            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-success/40 bg-success/15 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-success">
                              {t('Checked Today', 'Vérifié aujourd’hui')}
                            </span>
                          ) : (
                            <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-warning/40 bg-warning/15 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-warning">
                              {t('Needs Check', 'À vérifier')}
                            </span>
                          )}
                          <BookingStatusBadge status={a.bookingStatus} locale={locale} />
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>

            {/* Offline Queue Card */}
            <div className="space-y-2.5 rounded-xl border border-border bg-surface-2 p-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-info">
                {t('Offline Sync & Integrity Engine', 'Moteur hors ligne & intégrité')}
              </div>
              <p className="text-xs text-muted">
                {t(
                  'Checks save locally if signal drops and retry idempotently via clientRecordId when online.',
                  'Les contrôles sont mis en file hors ligne et synchronisés sans doublon au retour du réseau.',
                )}
              </p>
              <div className="flex items-center justify-between gap-2 pt-1">
                <span className="inline-flex shrink-0 items-center whitespace-nowrap rounded-full border border-success/40 bg-success/15 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-success">
                  {offlineQueue.length} {t('Pending Offline', 'en file')}
                </span>
                {offlineQueue.length > 0 && isOnline && (
                  <button
                    type="button"
                    disabled={syncingQueue}
                    onClick={() => void syncOfflineQueue()}
                    className="inline-flex items-center gap-1 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50"
                  >
                    <CloudUpload size={13} aria-hidden="true" />
                    {syncingQueue ? t('Syncing…', 'Synchro…') : t('Sync Now', 'Synchroniser')}
                  </button>
                )}
              </div>
            </div>
          </aside>

          {/* Right column: Capture Form + Immutable History */}
          {selectedAssignment && (
            <section className="space-y-5 rounded-xl border border-border bg-surface p-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
                <div>
                  <h2 className="text-xl font-extrabold text-foreground">
                    {selectedAssignment.siteCode} · {selectedAssignment.siteName} ·{' '}
                    {t('Face', 'Face')} {selectedAssignment.faceLabel}
                  </h2>
                  <p className="mt-1 text-xs text-muted">
                    {selectedAssignment.campaignName} ·{' '}
                    {selectedAssignment.clientName ?? selectedAssignment.agencyOrgName} ·{' '}
                    {selectedAssignment.startDate} → {selectedAssignment.endDate}
                  </p>
                </div>
                <BookingStatusBadge status={selectedAssignment.bookingStatus} locale={locale} />
              </div>

              {correctingPop && (
                <div className="space-y-2 rounded-xl border border-warning/50 bg-warning/10 p-3.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-warning">
                      {t(
                        `Appending immutable correction to check ${correctingPop.checkDate} (${correctingPop.status})`,
                        `Ajout d’une correction immuable au contrôle du ${correctingPop.checkDate}`,
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => setCorrectingPop(null)}
                      className="text-muted hover:text-foreground"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={correctionReason}
                    onChange={(e) => setCorrectionReason(e.target.value)}
                    placeholder={t(
                      'Correction reason (e.g. LED module repaired, verified intact)…',
                      'Motif de correction (ex. module LED réparé)…',
                    )}
                    className="w-full rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-foreground outline-none focus:border-primary"
                  />
                </div>
              )}

              <form onSubmit={(e) => void handleSubmit(e)} className="space-y-5">
                {/* 1. Photo Capture */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="pop-photo-input"
                      className="text-[11px] font-bold uppercase tracking-wider text-muted"
                    >
                      {t('1. Geotagged Proof Photograph', '1. Photo preuve géolocalisée')}
                    </label>
                    <select
                      aria-label={t('Photo kind', 'Type de photo')}
                      value={photoKind}
                      onChange={(e) => setPhotoKind(e.target.value as PopPhotoKind)}
                      className="rounded-lg border border-border bg-surface-2 px-2.5 py-1 text-xs font-semibold text-foreground outline-none focus:border-primary"
                    >
                      <option value="creative_visible">
                        {t('creative_visible (Front-on)', 'creative_visible (Face avant)')}
                      </option>
                      <option value="context">{t('context (Approach)', 'context (Contexte)')}</option>
                      <option value="night">{t('night (Illumination)', 'night (Éclairage nuit)')}</option>
                      <option value="detail">{t('detail (Close-up)', 'detail (Détail)')}</option>
                    </select>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-[1fr_220px]">
                    <label
                      htmlFor="pop-photo-input"
                      className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-border bg-surface-2 p-5 text-center transition hover:border-primary/60"
                    >
                      <Camera size={22} className="text-primary" aria-hidden="true" />
                      <span className="mt-2 text-xs font-semibold text-foreground">
                        {photoFile
                          ? photoFile.name
                          : t('Click to upload JPEG, PNG or WebP (max 10 MB)', 'Importer une photo JPEG, PNG ou WebP (max 10 Mo)')}
                      </span>
                      <span className="mt-0.5 text-[11px] text-muted">
                        {t('Stored in object storage with EXIF metadata preserved', 'Stockage objet avec métadonnées EXIF')}
                      </span>
                      <input
                        id="pop-photo-input"
                        ref={fileInputRef}
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        onChange={(e) => handleFileChange(e.target.files?.[0] ?? null)}
                        className="sr-only"
                      />
                    </label>

                    <div className="flex h-32 items-center justify-center overflow-hidden rounded-xl border border-border bg-surface-2">
                      {photoPreviewUrl ? (
                        <img
                          src={photoPreviewUrl}
                          alt={t('Selected proof preview', 'Aperçu photo')}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span className="px-3 text-center text-[11px] text-muted">
                          {t('Photo preview appears here', 'L’aperçu s’affiche ici')}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* 2. GPS Geofence Proof */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-muted">
                      {t('2. Location & Geofence Verification', '2. Vérification GPS / Géofence')}
                    </span>
                    <GeofenceBadge
                      status={liveGeoStatus}
                      distanceMetres={liveDistance}
                      locale={locale}
                    />
                  </div>
                  <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto_auto]">
                    <input
                      type="text"
                      value={latitude}
                      onChange={(e) => setLatitude(e.target.value)}
                      placeholder={t('Latitude', 'Latitude')}
                      aria-label={t('Capture latitude', 'Latitude')}
                      className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs tabular-nums text-foreground outline-none focus:border-primary"
                    />
                    <input
                      type="text"
                      value={longitude}
                      onChange={(e) => setLongitude(e.target.value)}
                      placeholder={t('Longitude', 'Longitude')}
                      aria-label={t('Capture longitude', 'Longitude')}
                      className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs tabular-nums text-foreground outline-none focus:border-primary"
                    />
                    <button
                      type="button"
                      onClick={detectBrowserGps}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs font-semibold text-foreground hover:border-primary/50"
                    >
                      <Crosshair size={13} aria-hidden="true" />
                      {t('Use GPS', 'GPS')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedAssignment.siteLatitude != null)
                          setLatitude(selectedAssignment.siteLatitude.toFixed(6));
                        if (selectedAssignment.siteLongitude != null)
                          setLongitude(selectedAssignment.siteLongitude.toFixed(6));
                      }}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs font-semibold text-muted hover:text-foreground"
                    >
                      <MapPin size={13} aria-hidden="true" />
                      {t('Site Pin', 'Point site')}
                    </button>
                  </div>
                </div>

                {/* 3. SPEC §5.4 Condition Status Picker */}
                <div className="space-y-2">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-muted">
                    {t(
                      '3. Condition Status (Non-intact automatically opens an Issue)',
                      '3. État du panneau (Toute anomalie ouvre un incident)',
                    )}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {CONDITION_OPTIONS.map((opt) => {
                      const active = status === opt.value;
                      const isBad = opt.value !== 'intact';
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setStatus(opt.value)}
                          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                            active
                              ? isBad
                                ? 'border-error bg-error/15 text-error'
                                : 'border-success bg-success/15 text-success'
                              : 'border-border bg-surface-2 text-muted hover:text-foreground'
                          }`}
                        >
                          {fr ? opt.fr : opt.en}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Notes + Submit */}
                <div className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-muted">
                      {t('Condition report notes', 'Notes d’inspection')}
                    </span>
                    <input
                      type="text"
                      value={conditionNotes}
                      onChange={(e) => setConditionNotes(e.target.value)}
                      placeholder={t(
                        'e.g. Creative crisp, zero occlusion, floodlights operational…',
                        'ex. Visuel propre, aucune obstruction, éclairage fonctionnel…',
                      )}
                      className="w-full rounded-lg border border-border bg-surface-2 px-3 py-2.5 text-sm text-foreground outline-none focus:border-primary"
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={!canCapture || submitting}
                    className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary px-5 text-sm font-semibold text-white transition hover:bg-primary-hover disabled:opacity-50"
                  >
                    <Send size={14} aria-hidden="true" />
                    {submitting
                      ? t('Syncing…', 'Envoi…')
                      : correctingPop
                        ? t('Append Correction', 'Ajouter la correction')
                        : t('Submit Immutable POP Check', 'Soumettre le contrôle POP')}
                  </button>
                </div>
              </form>

              {/* Immutable Synced History */}
              <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-muted">
                    <History size={14} aria-hidden="true" />
                    {t(
                      `Immutable Synced History (${bookingHistory.length})`,
                      `Historique immuable synchronisé (${bookingHistory.length})`,
                    )}
                  </h3>
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted">
                    <Lock size={11} aria-hidden="true" />
                    {t('Append-only · Never overwritten', 'Journal append-only')}
                  </span>
                </div>

                {bookingHistory.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted">
                    {t(
                      'No POP checks submitted for this booking yet.',
                      'Aucun contrôle POP enregistré pour cette réservation.',
                    )}
                  </p>
                ) : (
                  <ul className="space-y-2.5">
                    {bookingHistory.map((pop) => (
                      <li
                        key={pop.id}
                        className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3"
                      >
                        <div className="flex min-w-0 items-center gap-3">
                          {pop.photos[0] && (
                            <div className="h-14 w-20 shrink-0 overflow-hidden rounded-md border border-border">
                              <PopPhotoThumbnail
                                fileUrl={pop.photos[0].fileUrl}
                                alt={`${pop.siteCode} POP`}
                                className="h-14 w-20 object-cover"
                              />
                            </div>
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
                                  {t('Correction', 'Correction')}
                                </span>
                              )}
                            </div>
                            <div className="text-xs font-semibold text-foreground">
                              {pop.checkDate} · {new Date(pop.capturedAt).toLocaleTimeString(fr ? 'fr-FR' : 'en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC ·{' '}
                              {pop.photos.length} {t('photo(s)', 'photo(s)')}
                            </div>
                            {pop.conditionNotes && (
                              <div className="truncate text-xs text-muted">{pop.conditionNotes}</div>
                            )}
                          </div>
                        </div>
                        {canCapture && (
                          <button
                            type="button"
                            onClick={() => {
                              setCorrectingPop(pop);
                              setStatus('intact');
                              setCorrectionReason('');
                            }}
                            className="rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs font-semibold text-foreground transition hover:border-primary/50"
                          >
                            {t('Append Correction', 'Corriger (ajout)')}
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
