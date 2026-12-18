'use client';

import {
  AlertTriangle,
  ArrowRight,
  Calendar,
  Camera,
  Check,
  CheckCircle2,
  ExternalLink,
  Film,
  ImagePlus,
  Loader2,
  Send,
  Upload,
  X,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api';
import { displayUiText } from '../../../lib/display-ui-text';
import {
  deleteAsset,
  submitSite,
  uploadAsset,
  uploadSiteVideo,
} from '../../../lib/sites-api';
import type {
  SiteImportItem,
  SiteImportJob,
  SiteMediaReadiness,
  SiteMediaSlotStatus,
} from '../../../lib/site-import-api';

type MediaFilter = 'all' | 'needs_photos' | 'ready';
type SlotKey = 'wide' | 'close_up' | 'video_or_pano';
type UploadKind = 'wide' | 'close_up' | 'panorama' | 'site_video';

interface UnassignedFile {
  id: string;
  file: File;
  isVideo: boolean;
  previewUrl: string | null;
}

const EMPTY_READINESS: SiteMediaReadiness = {
  wide: { present: false, needsDate: false },
  closeUp: { present: false, needsDate: false },
  videoOrPanorama: { present: false },
};

function getReadiness(item: SiteImportItem): SiteMediaReadiness {
  return item.mediaReadiness ?? EMPTY_READINESS;
}

function hasAllMedia(r: SiteMediaReadiness): boolean {
  return (
    r.wide.present &&
    !r.wide.needsDate &&
    r.closeUp.present &&
    !r.closeUp.needsDate &&
    r.videoOrPanorama.present
  );
}

function isVideoFile(file: File): boolean {
  return file.type.startsWith('video/') || /\.(mp4|webm)$/i.test(file.name);
}

function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp)$/i.test(file.name);
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function detectFileMatch(
  file: File,
  items: SiteImportItem[],
  readinessMap: Map<string, SiteMediaReadiness>,
): { item: SiteImportItem; kind: UploadKind } | null {
  const lower = file.name.toLowerCase();
  const baseName = lower.replace(/\.[^.]+$/, '');
  const sorted = [...items]
    .filter((i) => i.siteId && i.code.trim().length > 0)
    .sort((a, b) => b.code.trim().length - a.code.trim().length);

  const matchedItem = sorted.find((item) => {
    const code = item.code.trim().toLowerCase();
    const pattern = new RegExp(`(^|[^a-z0-9])${escapeRegExp(code)}($|[^a-z0-9])`, 'i');
    return pattern.test(baseName);
  });

  if (!matchedItem) return null;

  if (isVideoFile(file)) {
    return { item: matchedItem, kind: 'site_video' };
  }

  if (/(^|[^a-z0-9])(360|pano|panorama)([^a-z0-9]|$)/i.test(baseName)) {
    return { item: matchedItem, kind: 'panorama' };
  }
  if (/(^|[^a-z0-9])(close|closeup|close_up|detail|short)([^a-z0-9]|$)/i.test(baseName)) {
    return { item: matchedItem, kind: 'close_up' };
  }
  if (/(^|[^a-z0-9])(wide|long|approach|context)([^a-z0-9]|$)/i.test(baseName)) {
    return { item: matchedItem, kind: 'wide' };
  }

  const r = readinessMap.get(matchedItem.id);
  if (r && !r.wide.present) return { item: matchedItem, kind: 'wide' };
  if (r && !r.closeUp.present) return { item: matchedItem, kind: 'close_up' };
  return null;
}

function formatRate(amount: number | null | undefined, currency: string | null | undefined, locale: 'en' | 'fr') {
  if (amount == null || !Number.isFinite(amount)) return null;
  const formatted = new Intl.NumberFormat(locale === 'fr' ? 'fr-FR' : 'en', {
    maximumFractionDigits: 0,
  }).format(amount);
  return currency ? `${currency} ${formatted}` : formatted;
}

export function MediaUploadStep({
  orgId,
  job,
  locale,
  onRefreshJob,
}: {
  orgId: string;
  job: SiteImportJob;
  locale: 'en' | 'fr';
  onRefreshJob: () => Promise<void>;
}) {
  const router = useRouter();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);

  const createdItems = useMemo(
    () => job.items.filter((item) => item.status === 'created' && item.siteId),
    [job.items],
  );

  const readinessMap = useMemo(() => {
    const map = new Map<string, SiteMediaReadiness>();
    for (const item of createdItems) {
      map.set(item.id, getReadiness(item));
    }
    return map;
  }, [createdItems]);

  const [filter, setFilter] = useState<MediaFilter>('all');
  const [dragging, setDragging] = useState(false);
  const [unassigned, setUnassigned] = useState<UnassignedFile[]>([]);
  const [selectedTrayId, setSelectedTrayId] = useState<string | null>(null);
  const [uploadingSlots, setUploadingSlots] = useState<Record<string, string>>({});
  const [slotErrors, setSlotErrors] = useState<Record<string, string>>({});
  const [dateNeeded, setDateNeeded] = useState<
    Record<string, { file: File; kind: 'wide' | 'close_up'; assetId?: string; value: string }>
  >({});
  const [banner, setBanner] = useState<{ tone: 'info' | 'error' | 'success'; text: string } | null>(
    null,
  );
  const [submittingIds, setSubmittingIds] = useState<Record<string, boolean>>({});
  const [submittedIds, setSubmittedIds] = useState<Record<string, boolean>>({});
  const [submittingAll, setSubmittingAll] = useState(false);

  const bulkInputRef = useRef<HTMLInputElement | null>(null);
  const slotInputRef = useRef<HTMLInputElement | null>(null);
  const pendingDirectSlotRef = useRef<{ item: SiteImportItem; slot: SlotKey } | null>(null);
  const unassignedRef = useRef<UnassignedFile[]>([]);
  unassignedRef.current = unassigned;

  // Revoke all remaining object URLs on unmount
  useEffect(() => {
    return () => {
      for (const entry of unassignedRef.current) {
        if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
      }
    };
  }, []);

  const selectedTrayFile = useMemo(
    () => unassigned.find((u) => u.id === selectedTrayId) ?? null,
    [unassigned, selectedTrayId],
  );

  const isSubmitted = useCallback(
    (item: SiteImportItem) =>
      Boolean(
        (item.siteId && submittedIds[item.siteId]) ||
          (item.siteStatus && item.siteStatus !== 'draft'),
      ),
    [submittedIds],
  );

  const isReady = useCallback(
    (item: SiteImportItem) => !isSubmitted(item) && Boolean(item.readyToSubmit),
    [isSubmitted],
  );

  const counts = useMemo(() => {
    let ready = 0;
    let submitted = 0;
    let needsPhotos = 0;
    let needsDetails = 0;
    for (const item of createdItems) {
      if (isSubmitted(item)) submitted += 1;
      else if (isReady(item)) ready += 1;
      else if (hasAllMedia(readinessMap.get(item.id) ?? EMPTY_READINESS)) needsDetails += 1;
      else needsPhotos += 1;
    }
    return {
      all: createdItems.length,
      ready,
      submitted,
      needsPhotos,
      needsDetails,
    };
  }, [createdItems, isReady, isSubmitted, readinessMap]);

  const visibleItems = useMemo(() => {
    return createdItems.filter((item) => {
      if (filter === 'ready') return isReady(item);
      if (filter === 'needs_photos') {
        return !isReady(item) && !isSubmitted(item) && !hasAllMedia(readinessMap.get(item.id) ?? EMPTY_READINESS);
      }
      return true;
    });
  }, [createdItems, filter, isReady, isSubmitted, readinessMap]);

  const removeFromTray = (id: string) => {
    setUnassigned((prev) => {
      const target = prev.find((u) => u.id === id);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((u) => u.id !== id);
    });
    setSelectedTrayId((cur) => (cur === id ? null : cur));
  };

  const uploadToSiteSlot = async (
    item: SiteImportItem,
    kind: UploadKind,
    file: File,
    capturedAt?: string,
    replaceAssetId?: string,
  ): Promise<boolean> => {
    if (!item.siteId) return false;
    const slotKey: SlotKey =
      kind === 'wide' ? 'wide' : kind === 'close_up' ? 'close_up' : 'video_or_pano';
    const key = `${item.siteId}:${slotKey}`;

    setUploadingSlots((prev) => ({ ...prev, [key]: file.name }));
    setSlotErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });

    try {
      const asset =
        kind === 'site_video'
          ? await uploadSiteVideo(orgId, item.siteId, file, undefined, capturedAt)
          : await uploadAsset(orgId, item.siteId, kind, file, undefined, capturedAt, {
              captureMethod: 'uploaded',
            });

      if (replaceAssetId && replaceAssetId !== asset.id) {
        await deleteAsset(orgId, item.siteId, replaceAssetId).catch(() => undefined);
      }

      const missingTime =
        (kind === 'wide' || kind === 'close_up') &&
        (!asset.capturedAt ||
          asset.metadata?.warningCodes?.includes('capture_time_missing'));

      if (missingTime && !capturedAt) {
        setDateNeeded((prev) => ({
          ...prev,
          [key]: { file, kind, assetId: asset.id, value: '' },
        }));
      } else {
        setDateNeeded((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
      return true;
    } catch (failure) {
      const msg =
        failure instanceof ApiError || failure instanceof Error
          ? failure.message
          : t('Upload failed. Try again.', 'Échec de l’envoi. Réessayez.');
      setSlotErrors((prev) => ({ ...prev, [key]: msg }));
      return false;
    } finally {
      setUploadingSlots((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
  };

  const handleIncomingFiles = async (rawFiles: File[]) => {
    if (rawFiles.length === 0) return;
    setBanner(null);

    const rejected: string[] = [];
    const matched: Array<{ item: SiteImportItem; kind: UploadKind; file: File }> = [];
    const toTray: UnassignedFile[] = [];

    for (const file of rawFiles) {
      const video = isVideoFile(file);
      const image = isImageFile(file);
      if ((!video && !image) || file.size === 0 || file.size > (video ? 50 : 10) * 1024 * 1024) {
        rejected.push(file.name);
        continue;
      }
      const auto = detectFileMatch(file, createdItems, readinessMap);
      if (auto) {
        matched.push({ ...auto, file });
      } else {
        toTray.push({
          id: crypto.randomUUID(),
          file,
          isVideo: video,
          previewUrl: image ? URL.createObjectURL(file) : null,
        });
      }
    }

    if (toTray.length > 0) {
      setUnassigned((prev) => [...prev, ...toTray]);
      setSelectedTrayId((cur) => cur ?? toTray[0].id);
    }

    if (matched.length > 0) {
      setBanner({
        tone: 'info',
        text: t(
          `Uploading ${matched.length} auto-matched ${matched.length === 1 ? 'file' : 'files'}…`,
          `Envoi de ${matched.length} ${matched.length === 1 ? 'fichier reconnu' : 'fichiers reconnus'}…`,
        ),
      });
      let okCount = 0;
      for (const jobItem of matched) {
        const ok = await uploadToSiteSlot(jobItem.item, jobItem.kind, jobItem.file);
        if (ok) okCount += 1;
      }
      await onRefreshJob();
      setBanner({
        tone: okCount === matched.length ? 'success' : 'info',
        text: [
          okCount > 0
            ? t(
                `Matched and uploaded ${okCount} ${okCount === 1 ? 'file' : 'files'}.`,
                `${okCount} ${okCount === 1 ? 'fichier reconnu et envoyé' : 'fichiers reconnus et envoyés'}.`,
              )
            : null,
          toTray.length > 0
            ? t(
                `${toTray.length} waiting in Unassigned files — click one to place it.`,
                `${toTray.length} dans Fichiers non classés — cliquez pour placer.`,
              )
            : null,
          rejected.length > 0
            ? t(
                `Skipped unsupported/oversized: ${rejected.join(', ')}.`,
                `Ignorés (format/taille) : ${rejected.join(', ')}.`,
              )
            : null,
        ]
          .filter(Boolean)
          .join(' '),
      });
    } else if (rejected.length > 0) {
      setBanner({
        tone: 'error',
        text: t(
          `Use JPEG, PNG or WebP up to 10 MB, or MP4/WebM up to 50 MB. Skipped: ${rejected.join(', ')}`,
          `Utilisez JPEG, PNG ou WebP (10 Mo max) ou MP4/WebM (50 Mo max). Ignorés : ${rejected.join(', ')}`,
        ),
      });
    } else if (toTray.length > 0) {
      setBanner({
        tone: 'info',
        text: t(
          `${toTray.length} ${toTray.length === 1 ? 'file' : 'files'} added to Unassigned — click a highlighted slot to place.`,
          `${toTray.length} ${toTray.length === 1 ? 'fichier ajouté' : 'fichiers ajoutés'} aux fichiers non classés — cliquez sur un emplacement.`,
        ),
      });
    }
  };

  const isSlotCompatible = (slot: SlotKey, entry: UnassignedFile | null): boolean => {
    if (!entry) return false;
    if (slot === 'video_or_pano') return true;
    return !entry.isVideo;
  };

  const handleSlotClick = async (item: SiteImportItem, slot: SlotKey) => {
    if (!item.siteId || isSubmitted(item)) return;
    if (selectedTrayFile) {
      if (!isSlotCompatible(slot, selectedTrayFile)) return;
      const kind: UploadKind =
        slot === 'wide'
          ? 'wide'
          : slot === 'close_up'
            ? 'close_up'
            : selectedTrayFile.isVideo
              ? 'site_video'
              : 'panorama';
      const entry = selectedTrayFile;
      const ok = await uploadToSiteSlot(item, kind, entry.file);
      if (ok) {
        removeFromTray(entry.id);
        await onRefreshJob();
      }
      return;
    }

    pendingDirectSlotRef.current = { item, slot };
    if (slotInputRef.current) {
      slotInputRef.current.accept =
        slot === 'video_or_pano'
          ? '.mp4,.webm,.jpg,.jpeg,.png,.webp'
          : '.jpg,.jpeg,.png,.webp';
      slotInputRef.current.value = '';
      slotInputRef.current.click();
    }
  };

  const handleDirectSlotFile = async (file: File | undefined) => {
    const target = pendingDirectSlotRef.current;
    pendingDirectSlotRef.current = null;
    if (!file || !target) return;
    const video = isVideoFile(file);
    const image = isImageFile(file);
    if ((!video && !image) || file.size === 0 || file.size > (video ? 50 : 10) * 1024 * 1024) {
      setBanner({
        tone: 'error',
        text: t(
          'Use JPEG, PNG or WebP up to 10 MB, or MP4/WebM up to 50 MB.',
          'Utilisez JPEG, PNG ou WebP (10 Mo max) ou MP4/WebM (50 Mo max).',
        ),
      });
      return;
    }
    const kind: UploadKind =
      target.slot === 'wide'
        ? 'wide'
        : target.slot === 'close_up'
          ? 'close_up'
          : video
            ? 'site_video'
            : 'panorama';
    const currentReadiness = readinessMap.get(target.item.id) ?? EMPTY_READINESS;
    const existingAssetId =
      target.slot === 'wide'
        ? currentReadiness.wide.needsDate
          ? currentReadiness.wide.assetId ?? undefined
          : undefined
        : target.slot === 'close_up'
          ? currentReadiness.closeUp.needsDate
            ? currentReadiness.closeUp.assetId ?? undefined
            : undefined
          : undefined;
    const ok = await uploadToSiteSlot(target.item, kind, file, undefined, existingAssetId);
    if (ok) await onRefreshJob();
  };

  const handleSaveSlotDate = async (item: SiteImportItem, slotKey: 'wide' | 'close_up') => {
    if (!item.siteId) return;
    const key = `${item.siteId}:${slotKey}`;
    const entry = dateNeeded[key];
    if (!entry || !entry.value) return;
    const ok = await uploadToSiteSlot(
      item,
      entry.kind,
      entry.file,
      entry.value,
      entry.assetId,
    );
    if (ok) await onRefreshJob();
  };

  const handleSubmitOne = async (item: SiteImportItem) => {
    if (!item.siteId || submittingIds[item.siteId]) return;
    const siteId = item.siteId;
    setSubmittingIds((prev) => ({ ...prev, [siteId]: true }));
    setBanner(null);
    try {
      await submitSite(orgId, siteId, locale);
      setSubmittedIds((prev) => ({ ...prev, [siteId]: true }));
      await onRefreshJob();
      setBanner({
        tone: 'success',
        text: t(
          `${item.code} submitted for review.`,
          `${item.code} soumis pour vérification.`,
        ),
      });
    } catch (failure) {
      setBanner({
        tone: 'error',
        text:
          failure instanceof ApiError || failure instanceof Error
            ? failure.message
            : t('Could not submit billboard.', 'Impossible de soumettre le panneau.'),
      });
    } finally {
      setSubmittingIds((prev) => {
        const next = { ...prev };
        delete next[siteId];
        return next;
      });
    }
  };

  const handleSubmitAllReady = async () => {
    const readyList = createdItems.filter((item) => isReady(item) && item.siteId);
    if (readyList.length === 0 || submittingAll) return;
    setSubmittingAll(true);
    setBanner(null);
    let ok = 0;
    const failures: string[] = [];

    for (const item of readyList) {
      if (!item.siteId) continue;
      setSubmittingIds((prev) => ({ ...prev, [item.siteId!]: true }));
      try {
        await submitSite(orgId, item.siteId, locale);
        setSubmittedIds((prev) => ({ ...prev, [item.siteId!]: true }));
        ok += 1;
      } catch (failure) {
        const msg =
          failure instanceof ApiError || failure instanceof Error
            ? failure.message
            : t('Failed', 'Échec');
        failures.push(`${item.code}: ${msg}`);
      } finally {
        setSubmittingIds((prev) => {
          const next = { ...prev };
          delete next[item.siteId!];
          return next;
        });
      }
    }

    await onRefreshJob();
    setSubmittingAll(false);

    if (failures.length === 0) {
      setBanner({
        tone: 'success',
        text: t(
          `Submitted ${ok} ${ok === 1 ? 'billboard' : 'billboards'} for review.`,
          `${ok} ${ok === 1 ? 'panneau soumis' : 'panneaux soumis'} pour vérification.`,
        ),
      });
    } else {
      setBanner({
        tone: 'error',
        text: t(
          `Submitted ${ok} of ${readyList.length}. Could not submit: ${failures.join(' · ')}`,
          `${ok} sur ${readyList.length} soumis. Échecs : ${failures.join(' · ')}`,
        ),
      });
    }
  };

  const todayIso = new Date().toISOString().slice(0, 10);

  return (
    <div className="space-y-5 pb-8">
      {/* Hidden inputs for bulk & single-slot pickers */}
      <input
        ref={bulkInputRef}
        type="file"
        multiple
        accept=".jpg,.jpeg,.png,.webp,.mp4,.webm"
        className="sr-only"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          void handleIncomingFiles(files);
        }}
      />
      <input
        ref={slotInputRef}
        type="file"
        className="sr-only"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          void handleDirectSlotFile(file);
        }}
      />

      {/* Compact dashed top dropzone bar (Click 2) */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const files = Array.from(e.dataTransfer.files ?? []);
          void handleIncomingFiles(files);
        }}
        className={`flex flex-col items-start justify-between gap-4 rounded-xl border-2 border-dashed p-4 transition sm:flex-row sm:items-center sm:px-5 ${
          dragging
            ? 'border-primary bg-primary/10'
            : 'border-border bg-surface-2 hover:border-primary/60'
        }`}
      >
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
            <Upload className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <p className="text-sm font-bold text-foreground">
              {t(
                `Drop photos & videos for your ${createdItems.length} ${createdItems.length === 1 ? 'billboard' : 'billboards'}`,
                `Déposez les photos et vidéos pour vos ${createdItems.length} ${createdItems.length === 1 ? 'panneau' : 'panneaux'}`,
              )}
            </p>
            <p className="text-xs text-muted">
              {t(
                'Files with a site code auto-match (e.g. LAG-001_wide.jpg). Generic phone photos land in Unassigned to place in one click.',
                'Les fichiers avec un code sont associés automatiquement (ex. LAG-001_wide.jpg). Les autres arrivent dans Non classés.',
              )}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => bulkInputRef.current?.click()}
          className="inline-flex min-h-11 shrink-0 items-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-bold text-white hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ImagePlus className="h-4 w-4" aria-hidden="true" />
          {t('Select photos & videos', 'Choisir photos et vidéos')}
        </button>
      </div>

      {banner && (
        <p
          role={banner.tone === 'error' ? 'alert' : 'status'}
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            banner.tone === 'error'
              ? 'border-error/30 bg-error/10 text-error'
              : banner.tone === 'success'
                ? 'border-success/30 bg-success/10 text-success'
                : 'border-border bg-surface text-foreground'
          }`}
        >
          {displayUiText(banner.text, locale)}
        </p>
      )}

      {/* Main 2-column workspace: Billboard cards left, Unassigned files tray right */}
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(280px,0.85fr)] lg:items-start">
        {/* Left column: filters + billboard cards */}
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2" role="tablist">
              {(
                [
                  { id: 'all' as const, label: t('All', 'Tous'), count: counts.all },
                  {
                    id: 'needs_photos' as const,
                    label: t('Needs photos', 'Photos manquantes'),
                    count: counts.needsPhotos,
                  },
                  {
                    id: 'ready' as const,
                    label: t('Ready to submit', 'Prêts à soumettre'),
                    count: counts.ready,
                  },
                ] as Array<{ id: MediaFilter; label: string; count: number }>
              ).map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(tab.id)}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3.5 py-1 text-xs font-semibold transition ${
                      active
                        ? 'border-primary bg-primary/15 text-foreground'
                        : 'border-border bg-surface-2 text-muted hover:text-foreground'
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[11px] font-bold ${
                        active ? 'bg-primary text-white' : 'bg-surface text-muted'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </div>
            {selectedTrayFile && (
              <div className="flex items-center gap-2 rounded-full border border-primary/40 bg-primary/10 px-3 py-1 text-xs font-semibold text-foreground">
                <span className="truncate max-w-[180px]">
                  {t('Placing:', 'Placement :')} {selectedTrayFile.file.name}
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedTrayId(null)}
                  className="text-muted hover:text-foreground"
                  aria-label={t('Cancel placement', 'Annuler le placement')}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {visibleItems.length === 0 ? (
            <div className="rounded-xl border border-border bg-surface-2 p-8 text-center text-sm text-muted">
              {t('No billboards in this view.', 'Aucun panneau dans cette vue.')}
            </div>
          ) : (
            <div className="space-y-3">
              {visibleItems.map((item) => {
                const r = readinessMap.get(item.id) ?? EMPTY_READINESS;
                const submitted = isSubmitted(item);
                const ready = isReady(item);
                const mediaComplete = hasAllMedia(r);
                const nonMediaBlockers = mediaComplete && !ready && !submitted ? (item.publicationProblems ?? []) : [];
                const rateText = formatRate(item.monthlyRate, item.currency, locale);
                const siteId = item.siteId!;

                const slots: Array<{
                  key: SlotKey;
                  label: string;
                  emptyAction: string;
                  status: SiteMediaSlotStatus;
                  icon: typeof Camera;
                }> = [
                  {
                    key: 'wide',
                    label: t('Wide photo', 'Photo large'),
                    emptyAction: t('Add wide photo', 'Ajouter photo large'),
                    status: r.wide,
                    icon: Camera,
                  },
                  {
                    key: 'close_up',
                    label: t('Close-up', 'Gros plan'),
                    emptyAction: t('Add close-up', 'Ajouter gros plan'),
                    status: r.closeUp,
                    icon: Camera,
                  },
                  {
                    key: 'video_or_pano',
                    label: t('Video or 360°', 'Vidéo ou 360°'),
                    emptyAction: t('Add video / 360°', 'Ajouter vidéo / 360°'),
                    status: r.videoOrPanorama,
                    icon: Film,
                  },
                ];

                return (
                  <article
                    key={item.id}
                    className={`rounded-xl border bg-surface-2 p-4 transition ${
                      submitted
                        ? 'border-success/30'
                        : ready
                          ? 'border-success/40'
                          : 'border-border'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-primary">
                            {item.code}
                          </span>
                          <h3 className="truncate text-sm font-bold text-foreground">
                            {item.name}
                          </h3>
                          {submitted ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-bold text-success">
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                              {t('Submitted', 'Soumis')}
                            </span>
                          ) : ready ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-bold text-success">
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              {t('Ready to submit', 'Prêt à soumettre')}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-0.5 text-xs text-muted">
                          {[
                            item.city,
                            item.format === 'digital_led'
                              ? t('Digital LED', 'LED numérique')
                              : (item.type || item.format)?.replace(/_/g, ' '),
                            `${item.faces} ${t(item.faces === 1 ? 'face' : 'faces', item.faces === 1 ? 'face' : 'faces')}`,
                            rateText,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {item.missingDigitalSpecs && !submitted && (
                          <button
                            type="button"
                            onClick={() =>
                              router.push(`/sites/detail?id=${encodeURIComponent(siteId)}`)
                            }
                            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1 text-xs font-bold text-warning hover:bg-warning/20"
                          >
                            {t('Add LED specs', 'Specs LED')}
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                        {!item.missingDigitalSpecs && nonMediaBlockers.length > 0 && !submitted && (
                          <button
                            type="button"
                            onClick={() =>
                              router.push(`/sites/detail?id=${encodeURIComponent(siteId)}`)
                            }
                            className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-warning/40 bg-warning/10 px-3 py-1 text-xs font-bold text-warning hover:bg-warning/20"
                          >
                            {t('Finish details', 'Compléter')}
                            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                        {ready && !submitted && (
                          <button
                            type="button"
                            disabled={Boolean(submittingIds[siteId]) || submittingAll}
                            onClick={() => void handleSubmitOne(item)}
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 py-1.5 text-xs font-bold text-white hover:bg-primary-hover disabled:opacity-50"
                          >
                            {submittingIds[siteId] ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Send className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            {t('Submit', 'Soumettre')}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            router.push(`/sites/detail?id=${encodeURIComponent(siteId)}`)
                          }
                          aria-label={t(`Open ${item.code}`, `Ouvrir ${item.code}`)}
                          className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-xs font-semibold text-muted hover:text-foreground"
                        >
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>

                    {/* 3 publication slots */}
                    <div className="mt-3.5 grid gap-2.5 sm:grid-cols-3">
                      {slots.map((slot) => {
                        const key = `${siteId}:${slot.key}`;
                        const uploadingName = uploadingSlots[key];
                        const slotError = slotErrors[key];
                        const localDatePrompt = dateNeeded[key];
                        const needsDate =
                          Boolean(localDatePrompt) ||
                          (slot.status.present && Boolean(slot.status.needsDate));
                        const filledOk = slot.status.present && !needsDate;
                        const activeTarget =
                          !submitted &&
                          !uploadingName &&
                          selectedTrayFile !== null &&
                          isSlotCompatible(slot.key, selectedTrayFile) &&
                          !filledOk;
                        const Icon = slot.icon;

                        return (
                          <div key={slot.key} className="flex flex-col gap-1.5">
                            <button
                              type="button"
                              disabled={submitted || Boolean(uploadingName)}
                              onClick={() => void handleSlotClick(item, slot.key)}
                              className={`flex min-h-[76px] w-full flex-col items-start justify-between rounded-lg border p-3 text-left transition disabled:cursor-default ${
                                uploadingName
                                  ? 'border-primary/40 bg-primary/5'
                                  : filledOk
                                    ? 'border-success/35 bg-success/10'
                                    : needsDate
                                      ? 'border-warning/50 bg-warning/10'
                                      : activeTarget
                                        ? 'border-2 border-dashed border-primary bg-primary/10 ring-2 ring-primary/25 hover:bg-primary/15'
                                        : 'border-dashed border-border bg-surface/50 hover:border-primary/60 hover:bg-surface'
                              }`}
                            >
                              <div className="flex w-full items-center justify-between gap-2">
                                <span className="text-xs font-bold text-foreground">
                                  {slot.label}
                                </span>
                                {uploadingName ? (
                                  <Loader2
                                    className="h-4 w-4 animate-spin text-primary"
                                    aria-hidden="true"
                                  />
                                ) : filledOk ? (
                                  <CheckCircle2
                                    className="h-4 w-4 text-success"
                                    aria-hidden="true"
                                  />
                                ) : needsDate ? (
                                  <AlertTriangle
                                    className="h-4 w-4 text-warning"
                                    aria-hidden="true"
                                  />
                                ) : (
                                  <Icon className="h-4 w-4 text-muted" aria-hidden="true" />
                                )}
                              </div>

                              <span
                                className={`mt-2 block w-full truncate text-xs font-semibold ${
                                  uploadingName
                                    ? 'text-primary'
                                    : filledOk
                                      ? 'text-success'
                                      : needsDate
                                        ? 'text-warning'
                                        : activeTarget
                                          ? 'text-primary'
                                          : 'text-muted'
                                }`}
                              >
                                {uploadingName
                                  ? t(`Uploading ${uploadingName}…`, `Envoi de ${uploadingName}…`)
                                  : filledOk
                                    ? t('Uploaded', 'Ajouté')
                                    : needsDate
                                      ? t('Capture date needed', 'Date de capture requise')
                                      : activeTarget && selectedTrayFile
                                        ? `+ ${t('Place', 'Placer')} ${selectedTrayFile.file.name}`
                                        : `+ ${slot.emptyAction}`}
                              </span>
                            </button>

                            {/* Inline capture date input when EXIF date is missing (never defaults to today) */}
                            {needsDate && !submitted && (slot.key === 'wide' || slot.key === 'close_up') && (
                              <div className="rounded-lg border border-warning/40 bg-warning/5 p-2">
                                {localDatePrompt ? (
                                  <div className="space-y-1.5">
                                    <label className="flex items-center gap-1 text-[11px] font-semibold text-foreground">
                                      <Calendar className="h-3 w-3 text-warning" aria-hidden="true" />
                                      {t('Photo capture date', 'Date de prise de vue')}
                                    </label>
                                    <div className="flex items-center gap-1.5">
                                      <input
                                        type="date"
                                        max={todayIso}
                                        value={localDatePrompt.value}
                                        onChange={(e) =>
                                          setDateNeeded((prev) => ({
                                            ...prev,
                                            [key]: { ...prev[key], value: e.target.value },
                                          }))
                                        }
                                        className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                                      />
                                      <button
                                        type="button"
                                        disabled={!localDatePrompt.value || Boolean(uploadingName)}
                                        onClick={() => void handleSaveSlotDate(item, slot.key as 'wide' | 'close_up')}
                                        className="rounded bg-warning px-2.5 py-1 text-xs font-bold text-background disabled:opacity-50"
                                      >
                                        {t('Save', 'OK')}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <p className="text-[11px] text-warning">
                                    {t(
                                      'Missing capture date — click to upload a dated photo.',
                                      'Date de capture manquante — cliquez pour envoyer une photo datée.',
                                    )}
                                  </p>
                                )}
                              </div>
                            )}

                            {slotError && (
                              <p role="alert" className="text-[11px] font-medium text-error">
                                {displayUiText(slotError, locale)}
                              </p>
                            )}
                          </div>
                        );
                      })}
                    </div>

                    {nonMediaBlockers.length > 0 && (
                      <p className="mt-2.5 text-xs font-medium text-warning">
                        {t('Before submitting: ', 'Avant de soumettre : ')}
                        {nonMediaBlockers.map((msg) => displayUiText(msg, locale)).join(' · ')}
                      </p>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>

        {/* Right column: Unassigned files tray */}
        <aside className="rounded-xl border border-border bg-surface-2 p-4 lg:sticky lg:top-6">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-foreground">
              {t('Unassigned files', 'Fichiers non classés')}
            </h3>
            <span className="rounded-full bg-surface px-2 py-0.5 text-xs font-bold text-muted">
              {unassigned.length}
            </span>
          </div>

          {unassigned.length === 0 ? (
            <p className="mt-3 text-xs leading-5 text-muted">
              {t(
                'Generic photos and videos (like IMG_4021.jpg) appear here. Click a file, then click any matching slot on the left.',
                'Les photos et vidéos génériques (ex. IMG_4021.jpg) apparaissent ici. Cliquez sur un fichier puis sur un emplacement à gauche.',
              )}
            </p>
          ) : (
            <>
              <p className="mt-1.5 text-xs text-muted">
                {t(
                  'Click a file, then click a highlighted slot to place it.',
                  'Cliquez sur un fichier, puis sur un emplacement mis en évidence.',
                )}
              </p>
              <ul className="mt-3 max-h-[480px] space-y-2 overflow-y-auto pr-0.5">
                {unassigned.map((entry) => {
                  const selected = selectedTrayId === entry.id;
                  return (
                    <li
                      key={entry.id}
                      className={`group flex items-center gap-2.5 rounded-lg border p-2 transition ${
                        selected
                          ? 'border-primary bg-primary/10 ring-2 ring-primary/35'
                          : 'border-border bg-background hover:border-primary/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedTrayId((cur) => (cur === entry.id ? null : entry.id))
                        }
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
                      >
                        {entry.previewUrl ? (
                          <img
                            src={entry.previewUrl}
                            alt={entry.file.name}
                            className="h-11 w-14 shrink-0 rounded-md border border-border object-cover"
                          />
                        ) : (
                          <span className="flex h-11 w-14 shrink-0 items-center justify-center rounded-md border border-border bg-surface text-primary">
                            <Film className="h-5 w-5" aria-hidden="true" />
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-xs font-bold text-foreground">
                            {entry.file.name}
                          </p>
                          <p className="mt-0.5 text-[11px] text-muted">
                            {entry.isVideo ? t('Video', 'Vidéo') : t('Photo', 'Photo')} ·{' '}
                            {formatBytes(entry.file.size)}
                          </p>
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => removeFromTray(entry.id)}
                        aria-label={t(`Remove ${entry.file.name}`, `Retirer ${entry.file.name}`)}
                        className="rounded p-1.5 text-muted hover:bg-surface hover:text-foreground"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </aside>
      </div>

      {/* Sticky bottom bar */}
      <div className="sticky bottom-3 z-30 rounded-xl border border-border bg-background/95 shadow-lg backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          <div className="min-w-0">
            <p className="text-sm font-bold text-foreground">
              {counts.submitted === counts.all && counts.all > 0
                ? t(
                    `All ${counts.all} ${counts.all === 1 ? 'billboard' : 'billboards'} submitted for review`,
                    `Les ${counts.all} ${counts.all === 1 ? 'panneau est soumis' : 'panneaux sont soumis'} pour vérification`,
                  )
                : counts.submitted > 0
                  ? t(
                      `${counts.submitted} submitted · ${counts.ready} ready to submit`,
                      `${counts.submitted} soumis · ${counts.ready} prêts à soumettre`,
                    )
                  : t(
                      `${counts.ready} of ${counts.all} ${counts.all === 1 ? 'billboard' : 'billboards'} ready to submit for review`,
                      `${counts.ready} sur ${counts.all} ${counts.all === 1 ? 'panneau prêt' : 'panneaux prêts'} à soumettre`,
                    )}
            </p>
            {(counts.needsPhotos > 0 || counts.needsDetails > 0) && (
              <p className="text-xs text-muted">
                {[
                  counts.needsPhotos > 0
                    ? t(
                        `${counts.needsPhotos} still need photos or video`,
                        `${counts.needsPhotos} attendent encore des photos ou vidéos`,
                      )
                    : null,
                  counts.needsDetails > 0
                    ? t(
                        `${counts.needsDetails} need a rate or LED spec before submitting`,
                        `${counts.needsDetails} nécessitent un tarif ou des specs LED`,
                      )
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}{' '}
                — {t('you can finish them anytime in Sites.', 'vous pourrez les terminer dans Sites.')}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => router.push('/sites?status=draft')}
              className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-semibold text-foreground hover:bg-surface"
            >
              {t('Finish later in Sites', 'Terminer plus tard dans Sites')}
            </button>
            <button
              type="button"
              disabled={counts.ready === 0 || submittingAll}
              onClick={() => void handleSubmitAllReady()}
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-bold text-white hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              {submittingAll ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {t('Submitting…', 'Soumission…')}
                </>
              ) : (
                <>
                  <Send className="h-4 w-4" aria-hidden="true" />
                  {t(
                    `Submit ${counts.ready} ready ${counts.ready === 1 ? 'billboard' : 'billboards'}`,
                    `Soumettre ${counts.ready} ${counts.ready === 1 ? 'panneau prêt' : 'panneaux prêts'}`,
                  )}
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
