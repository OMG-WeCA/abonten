'use client';

import { useEffect, useState } from 'react';
import { Camera, CheckCircle2, MapPin, AlertTriangle } from 'lucide-react';
import type {
  IssueLifecycleStatus,
  IssueSeverity,
  PopConditionStatus,
  PopGeofenceStatus,
} from '@abonten/contracts/pop-monitoring';
import { fetchPopPhotoObjectUrl } from '../../lib/pop-monitoring-api';

export function formatPopConditionLabel(
  status: PopConditionStatus | string,
  locale: 'en' | 'fr',
): string {
  const fr = locale === 'fr';
  const labels: Record<string, string> = {
    intact: fr ? 'Intact' : 'Intact',
    damaged: fr ? 'Endommagé' : 'Damaged',
    creative_missing: fr ? 'Visuel absent' : 'Creative Missing',
    lighting_issue: fr ? 'Problème éclairage' : 'Lighting Issue',
    wrong_creative: fr ? 'Mauvais visuel' : 'Wrong Creative',
    obstructed: fr ? 'Obstrué' : 'Obstructed',
    competitor_overlap: fr ? 'Conflit concurrent' : 'Competitor Overlap',
    site_down: fr ? 'Site hors service' : 'Site Down',
  };
  return labels[status] ?? status.replaceAll('_', ' ');
}

export function PopConditionBadge({
  status,
  locale,
  detail,
}: {
  status: PopConditionStatus | string;
  locale: 'en' | 'fr';
  detail?: string | null;
}) {
  const clsMap: Record<string, string> = {
    intact: 'border-success/40 bg-success/15 text-success',
    damaged: 'border-error/40 bg-error/15 text-error',
    creative_missing: 'border-error/50 bg-error/20 text-error',
    lighting_issue: 'border-warning/50 bg-warning/15 text-warning',
    wrong_creative: 'border-error/50 bg-error/20 text-error',
    obstructed: 'border-warning/50 bg-warning/15 text-warning',
    competitor_overlap: 'border-warning/50 bg-warning/15 text-warning',
    site_down: 'border-error/50 bg-error/20 text-error',
  };
  const cls = clsMap[status] ?? 'border-border bg-surface-2 text-muted';
  const label = formatPopConditionLabel(status, locale);
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-tight ${cls}`}
    >
      {detail ? `${label} · ${detail}` : label}
    </span>
  );
}

export function GeofenceBadge({
  status,
  distanceMetres,
  locale,
}: {
  status: PopGeofenceStatus;
  distanceMetres: number | null;
  locale: 'en' | 'fr';
}) {
  const fr = locale === 'fr';
  if (status === 'verified') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-success/40 bg-success/15 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-success">
        <CheckCircle2 size={11} className="shrink-0" aria-hidden="true" />
        {distanceMetres !== null
          ? fr
            ? `À ${distanceMetres} m · GPS vérifié`
            : `Within ${distanceMetres}m · GPS Verified`
          : fr
            ? 'GPS vérifié'
            : 'GPS Verified'}
      </span>
    );
  }
  if (status === 'warning') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-warning/40 bg-warning/15 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-warning">
        <MapPin size={11} className="shrink-0" aria-hidden="true" />
        {distanceMetres !== null
          ? fr
            ? `À ${distanceMetres} m · Proche`
            : `${distanceMetres}m from site`
          : fr
            ? 'Distance GPS modérée'
            : 'GPS warning'}
      </span>
    );
  }
  if (status === 'out_of_range') {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-error/40 bg-error/15 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-error">
        <AlertTriangle size={11} className="shrink-0" aria-hidden="true" />
        {distanceMetres !== null
          ? fr
            ? `Hors zone (${distanceMetres} m)`
            : `Out of geofence (${distanceMetres}m)`
          : fr
            ? 'Hors zone GPS'
            : 'Out of geofence'}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] font-semibold leading-tight text-muted">
      <MapPin size={11} className="shrink-0" aria-hidden="true" />
      {fr ? 'GPS non renseigné' : 'No GPS captured'}
    </span>
  );
}

export function IssueStatusBadge({
  status,
  locale,
}: {
  status: IssueLifecycleStatus | string;
  locale: 'en' | 'fr';
}) {
  const fr = locale === 'fr';
  const map: Record<string, { label: string; cls: string }> = {
    open: { label: fr ? 'Ouvert' : 'Open', cls: 'border-error/40 bg-error/15 text-error' },
    acknowledged: {
      label: fr ? 'Pris en compte' : 'Acknowledged',
      cls: 'border-info/40 bg-info/15 text-info',
    },
    in_progress: {
      label: fr ? 'En cours' : 'In Progress',
      cls: 'border-warning/40 bg-warning/15 text-warning',
    },
    resolved: {
      label: fr ? 'Résolu' : 'Resolved',
      cls: 'border-success/40 bg-success/15 text-success',
    },
    closed: {
      label: fr ? 'Clos' : 'Closed',
      cls: 'border-border bg-surface-2 text-muted',
    },
  };
  const entry = map[status] ?? { label: status, cls: 'border-border bg-surface-2 text-muted' };
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs font-semibold leading-tight ${entry.cls}`}
    >
      {entry.label}
    </span>
  );
}

export function IssueSeverityBadge({
  severity,
  locale,
}: {
  severity: IssueSeverity | string;
  locale: 'en' | 'fr';
}) {
  const fr = locale === 'fr';
  const map: Record<string, { label: string; cls: string }> = {
    critical: { label: fr ? 'Critique' : 'Critical', cls: 'border-error/60 bg-error/20 text-error' },
    high: { label: fr ? 'Haute' : 'High', cls: 'border-error/40 bg-error/15 text-error' },
    medium: { label: fr ? 'Moyenne' : 'Medium', cls: 'border-warning/40 bg-warning/15 text-warning' },
    low: { label: fr ? 'Basse' : 'Low', cls: 'border-info/40 bg-info/15 text-info' },
  };
  const entry = map[severity] ?? { label: severity, cls: 'border-border bg-surface-2 text-muted' };
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-tight ${entry.cls}`}
    >
      {entry.label}
    </span>
  );
}

/** Loads private authenticated POP photo previews via Bearer session. */
export function PopPhotoThumbnail({
  fileUrl,
  alt,
  className = 'h-44 w-full object-cover',
}: {
  fileUrl: string;
  alt: string;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;
    setFailed(false);
    void fetchPopPhotoObjectUrl(fileUrl)
      .then((url) => {
        if (!active) {
          if (url) URL.revokeObjectURL(url);
          return;
        }
        if (url) {
          objectUrl = url;
          setSrc(url);
        } else {
          setFailed(true);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [fileUrl]);

  if (failed) {
    return (
      <div className={`flex items-center justify-center bg-surface-2 text-xs text-muted ${className}`}>
        <Camera size={18} className="mr-1.5 opacity-60" aria-hidden="true" />
        Preview unavailable
      </div>
    );
  }
  if (!src) {
    return (
      <div className={`flex items-center justify-center bg-surface-2 text-xs text-muted animate-pulse ${className}`}>
        Loading proof…
      </div>
    );
  }
  return <img src={src} alt={alt} className={className} />;
}
