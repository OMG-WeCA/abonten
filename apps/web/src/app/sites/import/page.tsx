'use client';

import { ArrowLeft, Download, FileSpreadsheet, Pause, RefreshCw, Upload } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { WorkspaceFrame } from '../../../components/account/WorkspaceFrame';
import { useAuth } from '../../../components/auth/AuthProvider';
import { useLocale } from '../../../components/LocaleProvider';
import { ApiError } from '../../../lib/api';
import { displayUiText } from '../../../lib/display-ui-text';
import {
  archiveSiteImport,
  commitSiteImport,
  downloadSiteImportFile,
  getSiteImport,
  listSiteImports,
  pauseSiteImport,
  previewSiteImport,
  uploadSiteImportMedia,
  type SiteImportJob,
  type SiteImportSummary,
} from '../../../lib/site-import-api';

const secondary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-semibold hover:bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-50';
const primary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-bold text-white hover:bg-primary-hover focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50';

class ImportInputError extends Error {}

export default function SiteImportPage() {
  const { activeOrganization, capabilities, profile } = useAuth();
  const { locale } = useLocale();
  const permitted =
    activeOrganization?.type === 'media_partner' &&
    ['INVENTORY_BULK_IMPORT', 'INVENTORY_CREATE', 'INVENTORY_EDIT'].every((capability) =>
      capabilities.includes(capability),
    );
  return (
    <WorkspaceFrame current="sites">
      {permitted && activeOrganization ? (
        <ImportWorkspace
          key={`${profile?.id}:${activeOrganization.organizationId}`}
          orgId={activeOrganization.organizationId}
          orgName={activeOrganization.name}
          locale={locale}
        />
      ) : (
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">
            {locale === 'fr' ? 'Importer des sites' : 'Import sites'}
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-muted">
            {locale === 'fr'
              ? 'Votre compte doit disposer des autorisations d’importation, de création et de modification de l’inventaire dans une organisation partenaire média.'
              : 'Your account needs bulk import, inventory create and inventory edit permissions in a media-partner organization.'}
          </p>
        </div>
      )}
    </WorkspaceFrame>
  );
}

function ImportWorkspace({
  orgId,
  orgName,
  locale,
}: {
  orgId: string;
  orgName: string;
  locale: 'en' | 'fr';
}) {
  const router = useRouter();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const [jobs, setJobs] = useState<SiteImportSummary[]>([]);
  const [job, setJob] = useState<SiteImportJob | null>(null);
  const [workbook, setWorkbook] = useState<File | null>(null);
  const [media, setMedia] = useState<File[]>([]);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [archiveConfirm, setArchiveConfirm] = useState(false);
  const [stale, setStale] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [historyFailed, setHistoryFailed] = useState(false);
  const alive = useRef(true);
  const actionInFlight = useRef(false);
  const historyRequest = useRef(0);
  const stopUploads = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      stopUploads.current = true;
    };
  }, []);

  const remember = useCallback((next: SiteImportJob) => {
    if (!alive.current) return;
    historyRequest.current += 1;
    setJob(next);
    setArchiveConfirm(false);
    setStale(false);
    setJobs((previous) => [next, ...previous.filter((item) => item.id !== next.id)]);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const request = ++historyRequest.current;
    setLoadingHistory(true);
    setHistoryFailed(false);
    listSiteImports(orgId, controller.signal)
      .then((response) => {
        if (!controller.signal.aborted && request === historyRequest.current)
          setJobs(response.items);
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted && request === historyRequest.current) {
          setHistoryFailed(true);
          setError(
            failure instanceof ApiError
              ? failure.message
              : locale === 'fr'
                ? 'Impossible de charger les importations enregistrées. Réessayez.'
                : 'Saved imports could not be loaded. Try again.',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingHistory(false);
      });
    return () => controller.abort();
  }, [orgId, locale]);

  // Only one read is in flight. Cleanup prevents old polling responses replacing a
  // newer action result or a different selected job, organization or signed-in user.
  useEffect(() => {
    if (!job || job.status !== 'queued' || busy) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await getSiteImport(orgId, job.id, controller.signal);
        if (!controller.signal.aborted) remember(next);
      } catch {
        if (!controller.signal.aborted) setStale(true);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), 3000);
      }
    };
    timer = setTimeout(() => void poll(), 1500);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [orgId, job?.id, job?.status, busy, remember]);

  const act = async (label: string, action: () => Promise<void>, uncertain = false) => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    setBusy(label);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (failure) {
      if (!alive.current) return;
      const unknownOutcome =
        uncertain &&
        !(failure instanceof ImportInputError) &&
        !(failure instanceof ApiError && failure.status >= 400 && failure.status < 500);
      const detail =
        failure instanceof ApiError || failure instanceof Error
          ? failure.message
          : t('The request could not be completed.', 'La demande n’a pas pu aboutir.');
      setError(
        unknownOutcome
          ? `${detail} ${t('The response may have been lost. Refresh the saved import before trying again; completed drafts are retained.', 'La réponse a peut-être été perdue. Actualisez l’importation enregistrée avant de réessayer ; les brouillons créés sont conservés.')}`
          : detail,
      );
      if (unknownOutcome && job) setStale(true);
    } finally {
      actionInFlight.current = false;
      if (alive.current) setBusy('');
    }
  };

  const refresh = () =>
    act('refresh', async () => {
      if (job) remember(await getSiteImport(orgId, job.id));
      const response = await listSiteImports(orgId);
      if (alive.current) {
        setJobs(response.items);
        setHistoryFailed(false);
      }
    });

  const download = (id?: string) =>
    act('download', async () => {
      const blob = await downloadSiteImportFile(orgId, id);
      if (!alive.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = id ? 'abonten-import-errors.csv' : 'Abonten_Site_Import.xlsx';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    });

  const preview = () =>
    act(
      'preview',
      async () => {
        if (!workbook) return;
        if (!/\.xlsx$/i.test(workbook.name) || workbook.size > 5 * 1024 * 1024) {
          throw new ImportInputError(
            t(
              'Choose an .xlsx workbook no larger than 5 MB.',
              'Choisissez un classeur .xlsx de 5 Mo maximum.',
            ),
          );
        }
        const next = await previewSiteImport(orgId, workbook);
        remember(next);
        if (alive.current) {
          setMedia([]);
          setNotice(
            t(
              'Workbook checked. Review the results below.',
              'Classeur vérifié. Consultez les résultats ci-dessous.',
            ),
          );
          requestAnimationFrame(() => heading.current?.focus());
        }
      },
      true,
    );

  const upload = () =>
    act(
      'media',
      async () => {
        if (!job) return;
        const manifest = new Set(
          job.items.flatMap((item) => item.media.map((asset) => asset.fileName)),
        );
        const seen = new Set<string>();
        for (const file of media) {
          if (!manifest.has(file.name) || seen.has(file.name))
            throw new ImportInputError(
              t(
                `Choose each filename once and match the Media sheet: ${file.name}`,
                `Choisissez chaque fichier une seule fois, avec le nom de la feuille Media : ${file.name}`,
              ),
            );
          const image = /\.(jpe?g|png|webp)$/i.test(file.name);
          const video = /\.(mp4|webm)$/i.test(file.name);
          if ((!image && !video) || file.size === 0 || file.size > (image ? 10 : 50) * 1024 * 1024)
            throw new ImportInputError(
              t(
                `Invalid media file: ${file.name}. Use a still JPEG, PNG or WebP up to 10 MB, or an MP4/WebM up to 50 MB.`,
                `Fichier non valide : ${file.name}. Utilisez une image JPEG, PNG ou WebP de 10 Mo maximum, ou une vidéo MP4/WebM de 50 Mo maximum.`,
              ),
            );
          seen.add(file.name);
        }
        stopUploads.current = false;
        const remaining = [...media];
        for (const file of media) {
          if (!alive.current || stopUploads.current) break;
          setNotice(t(`Uploading ${file.name}…`, `Envoi de ${file.name}…`));
          remember(await uploadSiteImportMedia(orgId, job.id, file));
          remaining.shift();
          if (alive.current) setMedia([...remaining]);
        }
        if (alive.current)
          setNotice(
            stopUploads.current
              ? t(
                  'Uploads stopped after the current file. Uploaded files are retained.',
                  'Envois arrêtés après le fichier en cours. Les fichiers envoyés sont conservés.',
                )
              : t(
                  'Files saved. Create or resume drafts to attach them.',
                  'Fichiers enregistrés. Créez ou reprenez les brouillons pour les joindre.',
                ),
          );
      },
      true,
    );

  const issues = job?.issues ?? [];
  const errors = issues.filter((issue) => issue.severity === 'error');
  const blockingErrors = errors.filter((issue) => issue.code !== 'execution_failed');
  const executionErrors = errors.filter((issue) => issue.code === 'execution_failed');
  const warnings = issues.filter((issue) => issue.severity === 'warning');
  const assets =
    job?.items.flatMap((item) => item.media.map((asset) => ({ ...asset, siteCode: item.code }))) ??
    [];
  const statusLabel = (status: string) =>
    ({
      preview: t('Preview', 'Aperçu'),
      queued: t('Processing', 'En cours'),
      paused: t('Paused', 'En pause'),
      blocked: t('Needs attention', 'À vérifier'),
      completed: t('Finished', 'Terminé'),
      archived: t('Archived', 'Archivé'),
      pending: t('Pending', 'En attente'),
      created: t('Draft created', 'Brouillon créé'),
      failed: t('Failed', 'Échec'),
      missing: t('File not supplied', 'Fichier manquant'),
      staged: t('File saved', 'Fichier enregistré'),
      attached: t('Attached', 'Joint'),
    })[status] ?? status;

  return (
    <div className="space-y-7">
      <div>
        <button
          type="button"
          onClick={() => router.push('/sites')}
          className="mb-4 inline-flex min-h-10 items-center gap-2 rounded text-sm font-semibold text-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {t('Sites', 'Sites')}
        </button>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-3xl font-extrabold tracking-tight">
              {t('Import sites', 'Importer des sites')}
            </h1>
            <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
              {t('Add site drafts to', 'Ajoutez des brouillons de sites à')}{' '}
              <strong className="text-foreground">{orgName}</strong>.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void download()}
            disabled={!!busy}
            className={secondary}
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('Download template', 'Télécharger le modèle')}
          </button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-error/30 bg-error/10 p-4 text-sm leading-6 text-error"
        >
          {displayUiText(error, locale)}
        </p>
      )}
      <div
        role="status"
        aria-live="polite"
        className={
          notice ? 'rounded-xl border border-border bg-surface p-4 text-sm leading-6' : 'sr-only'
        }
      >
        {notice}
      </div>

      <section
        aria-labelledby="upload-heading"
        className="rounded-xl border border-border bg-surface-2 p-5 sm:p-6"
      >
        <h2 id="upload-heading" className="text-lg font-bold">
          {t('1. Upload workbook', '1. Choisir le classeur')}
        </h2>
        <details className="mt-2 text-sm text-muted">
          <summary className="w-fit cursor-pointer rounded py-2 font-semibold focus-visible:ring-2 focus-visible:ring-primary">
            {t('How to fill the template', 'Comment remplir le modèle')}
          </summary>
          <p className="mt-1 max-w-3xl leading-6">
            {t(
              'Add one structure per row in Sites. Link Faces, Rates and Media by site code. Leave examples and check columns as they are; blank rows are ignored. Existing sites are never overwritten.',
              'Ajoutez une structure par ligne dans Sites. Reliez Faces, Rates et Media par le code du site. Laissez les exemples et colonnes de contrôle tels quels ; les lignes vides sont ignorées. Les sites existants ne sont jamais écrasés.',
            )}
          </p>
        </details>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="min-w-0 flex-1 text-sm font-semibold">
            {t('Excel workbook (.xlsx, up to 5 MB)', 'Classeur Excel (.xlsx, 5 Mo maximum)')}
            <input
              type="file"
              accept=".xlsx"
              disabled={!!busy}
              onChange={(event) => setWorkbook(event.target.files?.[0] ?? null)}
              className="mt-2 block w-full rounded-lg border border-border bg-background p-2 text-sm file:mr-3 file:rounded file:border-0 file:bg-surface file:px-3 file:py-2 file:font-semibold file:text-foreground focus-visible:ring-2 focus-visible:ring-primary"
            />
          </label>
          <button
            type="button"
            disabled={!workbook || !!busy}
            onClick={() => void preview()}
            className={primary}
          >
            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
            {busy === 'preview'
              ? t('Checking…', 'Vérification…')
              : t('Check workbook', 'Vérifier le classeur')}
          </button>
        </div>
      </section>

      <section aria-labelledby="history-heading">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="history-heading" className="text-lg font-bold">
            {t('Saved imports', 'Importations enregistrées')}
          </h2>
          <button
            type="button"
            onClick={() => void refresh()}
            disabled={!!busy}
            className={secondary}
          >
            <RefreshCw className="h-4 w-4" aria-hidden="true" />
            {t('Refresh status', 'Actualiser l’état')}
          </button>
        </div>
        {loadingHistory ? (
          <p className="mt-3 text-sm text-muted">{t('Loading saved imports…', 'Chargement…')}</p>
        ) : historyFailed && jobs.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            {t(
              'Saved imports are unavailable. Use Refresh status to retry.',
              'Les importations enregistrées sont indisponibles. Utilisez Actualiser l’état pour réessayer.',
            )}
          </p>
        ) : jobs.length === 0 ? (
          <p className="mt-3 text-sm text-muted">
            {t('No saved imports yet.', 'Aucune importation enregistrée.')}
          </p>
        ) : (
          <label className="mt-3 block max-w-xl text-sm font-semibold">
            <span className="sr-only">{t('Open a saved import', 'Ouvrir une importation')}</span>
            <select
              value={job?.id ?? ''}
              disabled={!!busy}
              onChange={(event) => {
                const id = event.target.value;
                if (!id) return;
                void act('open', async () => {
                  remember(await getSiteImport(orgId, id));
                  if (alive.current) setMedia([]);
                });
              }}
              className="min-h-11 w-full rounded-lg border border-border bg-surface-2 px-3 text-foreground focus-visible:ring-2 focus-visible:ring-primary"
            >
              <option value="">{t('Choose a saved import', 'Choisir une importation')}</option>
              {jobs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.fileName} · {statusLabel(item.status)} ·{' '}
                  {new Date(item.createdAt).toLocaleString(locale)}
                </option>
              ))}
            </select>
          </label>
        )}
      </section>

      {job && (
        <section
          aria-labelledby="preview-heading"
          className="space-y-5 rounded-xl border border-border bg-surface-2 p-5 sm:p-6"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                id="preview-heading"
                ref={heading}
                tabIndex={-1}
                className="break-words text-xl font-bold outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {t('2. Review import', '2. Vérifier l’importation')}
              </h2>
              <p className="mt-2 break-all text-sm text-muted">
                {job.fileName} · {statusLabel(job.status)}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void download(job.id)}
              disabled={!!busy}
              className={secondary}
            >
              <Download className="h-4 w-4" aria-hidden="true" />
              {t('Download error report', 'Télécharger le rapport d’erreurs')}
            </button>
          </div>
          {stale && (
            <p
              role="alert"
              className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm leading-6"
            >
              {t(
                'Status may be out of date. Refresh status before creating or resuming drafts. You can still request a pause.',
                'L’état est peut-être périmé. Actualisez-le avant de créer ou reprendre les brouillons. Vous pouvez toujours demander une pause.',
              )}
            </p>
          )}
          <p role="status" aria-live="polite" className="text-sm font-semibold">
            {job.status === 'preview' && job.totals.created === 0
              ? t(
                  `${job.totals.sites} ${job.totals.sites === 1 ? 'site' : 'sites'} to import`,
                  `${job.totals.sites} ${job.totals.sites === 1 ? 'site' : 'sites'} à importer`,
                )
              : t(
                  `${job.totals.created} of ${job.totals.sites} ${job.totals.sites === 1 ? 'draft' : 'drafts'} created`,
                  `${job.totals.created} ${job.totals.created === 1 ? 'brouillon créé' : 'brouillons créés'} sur ${job.totals.sites}`,
                )}
            {job.totals.failed > 0 &&
              t(` · ${job.totals.failed} failed`, ` · ${job.totals.failed} en échec`)}
          </p>
          {(job.status !== 'preview' || job.totals.created > 0) && (
            <progress
              value={job.totals.created}
              max={Math.max(1, job.totals.sites)}
              aria-label={t('Draft creation progress', 'Progression des brouillons')}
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
                    'Correct the workbook, then check it again to continue.',
                    'Corrigez le classeur, puis vérifiez-le à nouveau pour continuer.',
                  )}
                </p>
              )}
              {executionErrors.length > 0 && (
                <p className="mt-1 text-sm leading-6">
                  {t(
                    'Resume to retry unfinished sites. Completed drafts are saved. If it fails again, contact an administrator.',
                    'Reprenez pour réessayer les sites inachevés. Les brouillons terminés sont enregistrés. Si l’échec persiste, contactez un administrateur.',
                  )}
                </p>
              )}
              <ul
                className="mt-3 max-h-80 space-y-3 overflow-auto"
                tabIndex={0}
                aria-label={t('Errors to correct', 'Erreurs à corriger')}
              >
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
              <summary className="cursor-pointer rounded font-semibold focus-visible:ring-2 focus-visible:ring-primary">
                {t(
                  `${warnings.length} ${warnings.length === 1 ? 'check' : 'checks'} before publication`,
                  `${warnings.length} ${warnings.length === 1 ? 'point à vérifier' : 'points à vérifier'} avant publication`,
                )}
              </summary>
              <ul
                className="mt-3 max-h-80 space-y-3 overflow-auto"
                tabIndex={0}
                aria-label={t('Draft checks', 'Points à vérifier')}
              >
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
            <div
              className="overflow-x-auto rounded-lg border border-border"
              tabIndex={0}
              aria-label={t('Sites to import', 'Sites à importer')}
            >
              <table className="w-full min-w-[590px] text-left text-sm">
                <thead className="bg-surface">
                  <tr>
                    <th className="p-3">{t('Site', 'Site')}</th>
                    <th className="p-3">{t('Faces', 'Faces')}</th>
                    <th className="p-3">{t('Rates', 'Tarifs')}</th>
                    <th className="p-3">{t('Result', 'Résultat')}</th>
                  </tr>
                </thead>
                <tbody>
                  {job.items.map((item) => (
                    <tr key={item.id} className="border-t border-border">
                      <td className="p-3 align-top">
                        <div className="font-semibold">{item.code}</div>
                        <div className="mt-1 text-muted">{item.name}</div>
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
                            className="mt-1 block min-h-10 rounded text-sm font-semibold text-primary underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-primary"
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
              <p className="max-w-3xl text-sm leading-6 text-muted">
                {t(
                  'Choose original files named in the Media sheet. You can add missing media to drafts later.',
                  'Choisissez les fichiers originaux nommés dans la feuille Media. Vous pourrez compléter les médias des brouillons plus tard.',
                )}
              </p>
              <ul className="max-h-64 divide-y divide-border overflow-auto rounded-lg border border-border text-sm">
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
                  className="mt-2 block w-full rounded-lg border border-border p-2 text-sm focus-visible:ring-2 focus-visible:ring-primary"
                />
              </label>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  onClick={() => void upload()}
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
                      setNotice(
                        t('Stopping after the current file…', 'Arrêt après le fichier en cours…'),
                      );
                    }}
                    className={secondary}
                  >
                    {t('Stop after this file', 'Arrêter après ce fichier')}
                  </button>
                )}
              </div>
            </div>
          )}

          <div className="border-t border-border pt-5">
            <p className="mb-4 max-w-3xl text-sm leading-6 text-muted">
              {t(
                'Sites are created as drafts. Review them before submitting for publication.',
                'Les sites sont créés en brouillon. Vérifiez-les avant de les soumettre pour publication.',
              )}
            </p>
            <div className="flex flex-wrap gap-3">
              {job.status === 'queued' ? (
                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() =>
                    void act(
                      'pause',
                      async () => {
                        remember(await pauseSiteImport(orgId, job.id));
                      },
                      true,
                    )
                  }
                  className={secondary}
                >
                  <Pause className="h-4 w-4" aria-hidden="true" />
                  {busy === 'pause'
                    ? t('Requesting pause…', 'Demande de pause…')
                    : t('Pause import', 'Mettre en pause')}
                </button>
              ) : job.status !== 'archived' && (job.status !== 'completed' || job.canCommit) ? (
                <button
                  type="button"
                  disabled={!!busy || stale || !job.canCommit}
                  onClick={() =>
                    void act(
                      'commit',
                      async () => {
                        remember(await commitSiteImport(orgId, job.id, job.contentHash));
                      },
                      true,
                    )
                  }
                  className={primary}
                >
                  {busy === 'commit'
                    ? t('Saving request…', 'Enregistrement…')
                    : job.status === 'preview' && job.totals.created === 0
                      ? t(
                          `Create ${job.totals.sites} ${job.totals.sites === 1 ? 'draft' : 'drafts'}`,
                          `Créer ${job.totals.sites} ${job.totals.sites === 1 ? 'brouillon' : 'brouillons'}`,
                        )
                      : t('Resume import', 'Reprendre l’importation')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={!!busy}
                className={secondary}
              >
                {t('Refresh status', 'Actualiser l’état')}
              </button>
              {job.status !== 'queued' && job.status !== 'archived' && !archiveConfirm && (
                <button
                  type="button"
                  disabled={!!busy || stale}
                  onClick={() => setArchiveConfirm(true)}
                  className={secondary}
                >
                  {t('Archive import', 'Archiver l’importation')}
                </button>
              )}
            </div>
            <details className="mt-4 text-sm text-muted">
              <summary className="w-fit cursor-pointer rounded py-2 font-semibold focus-visible:ring-2 focus-visible:ring-primary">
                {t(
                  'Pausing, resuming and file requirements',
                  'Pause, reprise et formats de fichiers',
                )}
              </summary>
              <ul className="mt-1 max-w-3xl list-disc space-y-2 pl-5 leading-6">
                <li>
                  {t(
                    'Pause stops between sites. Completed drafts stay saved. Reopen this import from Saved imports and resume unfinished work.',
                    'La pause s’applique entre deux sites. Les brouillons terminés restent enregistrés. Rouvrez cette importation dans les importations enregistrées pour reprendre le travail.',
                  )}
                </li>
                <li>
                  {t(
                    'Checking the same workbook reopens its saved progress. Existing sites are never overwritten. To fix workbook errors, upload the corrected file and check it again.',
                    'Vérifier le même classeur rouvre sa progression enregistrée. Les sites existants ne sont jamais écrasés. Pour corriger des erreurs, chargez le classeur corrigé et vérifiez-le à nouveau.',
                  )}
                </li>
                <li>
                  {t(
                    'Use JPEG, PNG or WebP images up to 10 MB, or MP4/WebM videos up to 50 MB. Files upload one at a time. Original evidence is preserved; missing capture dates or locations stay unknown.',
                    'Utilisez des images JPEG, PNG ou WebP de 10 Mo maximum, ou des vidéos MP4/WebM de 50 Mo maximum. Les fichiers sont envoyés un par un. Les originaux sont conservés ; les dates ou positions de capture manquantes restent inconnues.',
                  )}
                </li>
              </ul>
            </details>
            {archiveConfirm && (
              <div className="mt-4 rounded-lg border border-warning/40 bg-warning/10 p-4">
                <p className="text-sm leading-6">
                  {t(
                    'Archiving stops this import and keeps its history and created drafts. To continue later, upload the same workbook to reopen this saved import.',
                    'L’archivage arrête cette importation et conserve son historique et les brouillons créés. Pour continuer plus tard, renvoyez le même classeur afin de rouvrir cette importation.',
                  )}
                </p>
                <div className="mt-3 flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={!!busy || stale}
                    onClick={() =>
                      void act(
                        'archive',
                        async () => {
                          remember(await archiveSiteImport(orgId, job.id));
                        },
                        true,
                      )
                    }
                    className={secondary}
                  >
                    {t('Archive and keep created drafts', 'Archiver et conserver les brouillons')}
                  </button>
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={() => setArchiveConfirm(false)}
                    className={secondary}
                  >
                    {t('Keep this import active', 'Garder cette importation active')}
                  </button>
                </div>
              </div>
            )}
            {job.status === 'archived' && (
              <p className="mt-3 text-sm leading-6 text-muted">
                {t(
                  'This import is archived. Upload the same workbook to reopen it; completed drafts will not be recreated.',
                  'Cette importation est archivée. Renvoyez le même classeur pour la rouvrir ; les brouillons terminés ne seront pas recréés.',
                )}
              </p>
            )}
            {job.status === 'completed' && (
              <p className="mt-3 text-sm leading-6 text-muted">
                {t(
                  'Drafts saved. Open each draft to review its details and media.',
                  'Brouillons enregistrés. Ouvrez chaque brouillon pour vérifier ses informations et médias.',
                )}
              </p>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
