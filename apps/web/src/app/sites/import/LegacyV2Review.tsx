'use client';

import { Download, Pause, RefreshCw, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { displayUiText } from '../../../lib/display-ui-text';
import type { SiteImportJob } from '../../../lib/site-import-api';

const secondary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-semibold hover:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50';
const primary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-bold text-white hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50';

export function LegacyV2Review({
  job,
  locale,
  busy,
  stale,
  onChangeFile,
  onDownloadErrors,
  onCommit,
  onPause,
  onArchive,
  onRefresh,
  onUploadMedia,
}: {
  job: SiteImportJob;
  locale: 'en' | 'fr';
  busy: string;
  stale: boolean;
  onChangeFile: () => void;
  onDownloadErrors: (jobId: string) => void;
  onCommit: () => void;
  onPause: () => void;
  onArchive: () => void;
  onRefresh: () => void;
  onUploadMedia: (files: File[], stopSignal: () => boolean) => Promise<void>;
}) {
  const router = useRouter();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const [media, setMedia] = useState<File[]>([]);
  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const stopUploads = useRef(false);

  const issues = job.issues ?? [];
  const errors = issues.filter((issue) => issue.severity === 'error');
  const blockingErrors = errors.filter((issue) => issue.code !== 'execution_failed');
  const executionErrors = errors.filter((issue) => issue.code === 'execution_failed');
  const warnings = issues.filter((issue) => issue.severity === 'warning');
  const assets = job.items.flatMap((item) =>
    item.media.map((asset) => ({ ...asset, siteCode: item.code })),
  );

  const statusLabel = (status: string) =>
    ({
      preview: t('Preview', 'Aperçu'),
      queued: t('Saving', 'Enregistrement'),
      paused: t('Paused', 'En pause'),
      blocked: t('Needs attention', 'À vérifier'),
      completed: t('Saved', 'Enregistré'),
      archived: t('Archived', 'Archivé'),
      pending: t('Pending', 'En attente'),
      created: t('Draft saved', 'Brouillon enregistré'),
      failed: t('Failed', 'Échec'),
      missing: t('File not supplied', 'Fichier manquant'),
      staged: t('File saved', 'Fichier enregistré'),
      attached: t('Attached', 'Joint'),
    })[status] ?? status;

  const handleUpload = async () => {
    stopUploads.current = false;
    await onUploadMedia(media, () => stopUploads.current);
    setMedia([]);
  };

  return (
    <section
      aria-labelledby="v2-review-heading"
      className="space-y-5 rounded-xl border border-border bg-surface-2 p-5 sm:p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="v2-review-heading" className="text-xl font-bold text-foreground">
              {t('Review advanced template', 'Vérifier le modèle avancé')}
            </h2>
            <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-muted">
              {statusLabel(job.status)}
            </span>
          </div>
          <p className="mt-1 break-all text-sm text-muted">{job.fileName}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onDownloadErrors(job.id)}
            disabled={!!busy}
            className={secondary}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('Download error report', 'Télécharger le rapport d’erreurs')}
          </button>
          <button
            type="button"
            onClick={onChangeFile}
            disabled={!!busy}
            className={secondary}
          >
            {t('Change file', 'Changer de fichier')}
          </button>
        </div>
      </div>

      {stale && (
        <p
          role="alert"
          className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm leading-6"
        >
          {t(
            'Status may be out of date. Refresh before saving or resuming drafts.',
            'L’état est peut-être périmé. Actualisez avant d’enregistrer ou de reprendre les brouillons.',
          )}
        </p>
      )}

      <p role="status" aria-live="polite" className="text-sm font-semibold">
        {job.status === 'preview' && job.totals.created === 0
          ? t(
              `${job.totals.sites} ${job.totals.sites === 1 ? 'billboard' : 'billboards'} ready to check`,
              `${job.totals.sites} ${job.totals.sites === 1 ? 'panneau' : 'panneaux'} à vérifier`,
            )
          : t(
              `${job.totals.created} of ${job.totals.sites} ${job.totals.sites === 1 ? 'draft' : 'drafts'} saved`,
              `${job.totals.created} ${job.totals.created === 1 ? 'brouillon enregistré' : 'brouillons enregistrés'} sur ${job.totals.sites}`,
            )}
        {job.totals.failed > 0 &&
          t(` · ${job.totals.failed} failed`, ` · ${job.totals.failed} en échec`)}
      </p>

      {(job.status !== 'preview' || job.totals.created > 0) && (
        <progress
          value={job.totals.created}
          max={Math.max(1, job.totals.sites)}
          aria-label={t('Draft progress', 'Progression des brouillons')}
          className="h-2 w-full accent-primary"
        />
      )}

      {errors.length > 0 && (
        <div className="rounded-lg border border-error/30 bg-error/5 p-4">
          <h3 className="font-bold text-error">
            {t(
              `${errors.length} ${errors.length === 1 ? 'error' : 'errors'} to fix`,
              `${errors.length} ${errors.length === 1 ? 'erreur' : 'erreurs'} à corriger`,
            )}
          </h3>
          {blockingErrors.length > 0 && (
            <p className="mt-1 text-sm leading-6">
              {t(
                'Correct the spreadsheet and upload it again to continue.',
                'Corrigez le fichier puis envoyez-le à nouveau pour continuer.',
              )}
            </p>
          )}
          {executionErrors.length > 0 && (
            <p className="mt-1 text-sm leading-6">
              {t(
                'Resume to retry unfinished billboards. Saved drafts are kept.',
                'Reprenez pour réessayer les panneaux inachevés. Les brouillons enregistrés sont conservés.',
              )}
            </p>
          )}
          <ul className="mt-3 max-h-72 space-y-3 overflow-auto">
            {errors.map((issue, index) => (
              <li
                key={`${issue.sheet}:${issue.row}:${issue.field}:${index}`}
                className="border-t border-error/20 pt-3 text-sm"
              >
                <p className="font-semibold">
                  {issue.sheet} · {t('row', 'ligne')} {issue.row} ·{' '}
                  <span className="break-all">{issue.field}</span>
                </p>
                <p className="mt-1 leading-6">{displayUiText(issue.message, locale)}</p>
              </li>
            ))}
          </ul>
        </div>
      )}

      {warnings.length > 0 && (
        <details className="rounded-lg border border-warning/40 bg-warning/5 p-4">
          <summary className="cursor-pointer rounded font-semibold">
            {t(
              `${warnings.length} ${warnings.length === 1 ? 'note' : 'notes'} before publication`,
              `${warnings.length} ${warnings.length === 1 ? 'point à vérifier' : 'points à vérifier'} avant publication`,
            )}
          </summary>
          <ul className="mt-3 max-h-72 space-y-3 overflow-auto">
            {warnings.map((issue, index) => (
              <li
                key={`${issue.sheet}:${issue.row}:${issue.field}:${index}`}
                className="border-t border-border pt-3 text-sm"
              >
                <p className="font-semibold">
                  {issue.sheet} · {t('row', 'ligne')} {issue.row} ·{' '}
                  <span className="break-all">{issue.field}</span>
                </p>
                <p className="mt-1 leading-6">{displayUiText(issue.message, locale)}</p>
              </li>
            ))}
          </ul>
        </details>
      )}

      {job.items.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[590px] text-left text-sm">
            <thead className="bg-surface">
              <tr>
                <th className="p-3">{t('Billboard', 'Panneau')}</th>
                <th className="p-3">{t('Faces', 'Faces')}</th>
                <th className="p-3">{t('Rates', 'Tarifs')}</th>
                <th className="p-3">{t('Status', 'État')}</th>
              </tr>
            </thead>
            <tbody>
              {job.items.map((item) => (
                <tr key={item.id} className="border-t border-border">
                  <td className="p-3 align-top">
                    <div className="font-semibold">{item.code}</div>
                    <div className="mt-0.5 text-muted">{item.name}</div>
                  </td>
                  <td className="p-3 align-top">{item.faces}</td>
                  <td className="p-3 align-top">{item.rates}</td>
                  <td className="p-3 align-top">
                    <span>{statusLabel(item.status)}</span>
                    {item.error && (
                      <p className="mt-1 max-w-sm text-error">
                        {displayUiText(item.error, locale)}
                      </p>
                    )}
                    {item.siteId && (
                      <button
                        type="button"
                        onClick={() =>
                          router.push(`/sites/detail?id=${encodeURIComponent(item.siteId!)}`)
                        }
                        className="mt-1 block min-h-9 rounded text-sm font-semibold text-primary underline underline-offset-4"
                      >
                        {t('Open draft', 'Ouvrir le brouillon')}
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {assets.length > 0 && (
        <div className="space-y-3 border-t border-border pt-5">
          <h3 className="font-bold">{t('Supporting media', 'Médias justificatifs')}</h3>
          <ul className="max-h-60 divide-y divide-border overflow-auto rounded-lg border border-border text-sm">
            {assets.map((asset) => (
              <li
                key={`${asset.siteCode}:${asset.row}`}
                className="flex flex-wrap justify-between gap-2 p-3"
              >
                <div className="min-w-0">
                  <span className="break-all font-semibold">{asset.fileName}</span>
                  <span className="block text-xs text-muted">
                    {asset.siteCode} · {asset.kind}
                  </span>
                </div>
                <span>{statusLabel(asset.status)}</span>
                {asset.error && (
                  <p className="w-full text-error">{displayUiText(asset.error, locale)}</p>
                )}
              </li>
            ))}
          </ul>
          <label className="block text-sm font-semibold">
            {t('Original photos and videos', 'Photos et vidéos originales')}
            <input
              key={job.id}
              type="file"
              multiple
              accept=".jpg,.jpeg,.png,.webp,.mp4,.webm"
              disabled={!!busy || job.status === 'queued' || job.status === 'archived'}
              onChange={(event) => setMedia(Array.from(event.target.files ?? []))}
              className="mt-2 block w-full rounded-lg border border-border p-2 text-sm"
            />
          </label>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => void handleUpload()}
              disabled={
                media.length === 0 ||
                !!busy ||
                stale ||
                job.status === 'queued' ||
                job.status === 'archived'
              }
              className={secondary}
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              {busy === 'media'
                ? t('Uploading…', 'Envoi…')
                : t(
                    `Upload ${media.length} ${media.length === 1 ? 'file' : 'files'}`,
                    `Envoyer ${media.length} ${media.length === 1 ? 'fichier' : 'fichiers'}`,
                  )}
            </button>
            {busy === 'media' && (
              <button
                type="button"
                onClick={() => {
                  stopUploads.current = true;
                }}
                className={secondary}
              >
                {t('Stop after this file', 'Arrêter après ce fichier')}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="flex flex-wrap gap-3 border-t border-border pt-5">
        {job.status === 'queued' ? (
          <button type="button" disabled={!!busy} onClick={onPause} className={secondary}>
            <Pause className="h-4 w-4" aria-hidden="true" />
            {busy === 'pause' ? t('Pausing…', 'Mise en pause…') : t('Pause', 'Mettre en pause')}
          </button>
        ) : job.status !== 'archived' && (job.status !== 'completed' || job.canCommit) ? (
          <button
            type="button"
            disabled={!!busy || stale || !job.canCommit}
            onClick={onCommit}
            className={primary}
          >
            {busy === 'commit'
              ? t('Saving…', 'Enregistrement…')
              : job.status === 'preview' && job.totals.created === 0
                ? t(
                    `Save ${job.totals.sites} ${job.totals.sites === 1 ? 'draft' : 'drafts'}`,
                    `Enregistrer ${job.totals.sites} ${job.totals.sites === 1 ? 'brouillon' : 'brouillons'}`,
                  )
                : t('Resume saving', 'Reprendre l’enregistrement')}
          </button>
        ) : null}
        <button type="button" onClick={onRefresh} disabled={!!busy} className={secondary}>
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {t('Refresh', 'Actualiser')}
        </button>
        {job.status !== 'queued' && job.status !== 'archived' && !archiveConfirm && (
          <button
            type="button"
            disabled={!!busy || stale}
            onClick={() => setArchiveConfirm(true)}
            className={secondary}
          >
            {t('Archive', 'Archiver')}
          </button>
        )}
      </div>

      {archiveConfirm && (
        <div className="rounded-lg border border-warning/40 bg-warning/10 p-4">
          <p className="text-sm leading-6">
            {t(
              'Archiving keeps any drafts already saved. Upload the same file again later to reopen it.',
              'L’archivage conserve les brouillons déjà enregistrés. Renvoyez le même fichier plus tard pour le rouvrir.',
            )}
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            <button
              type="button"
              disabled={!!busy || stale}
              onClick={() => {
                setArchiveConfirm(false);
                onArchive();
              }}
              className={secondary}
            >
              {t('Confirm archive', 'Confirmer l’archivage')}
            </button>
            <button
              type="button"
              disabled={!!busy}
              onClick={() => setArchiveConfirm(false)}
              className={secondary}
            >
              {t('Cancel', 'Annuler')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
