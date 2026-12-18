'use client';

import {
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  updateSiteImportReview,
  uploadSiteImportMedia,
  type SiteImportJob,
  type SiteImportSummary,
  type UpdateSiteImportReviewInput,
} from '../../../lib/site-import-api';
import { LegacyV2Review } from './LegacyV2Review';
import { MediaUploadStep } from './MediaUploadStep';
import { ReviewStep } from './ReviewStep';

type WorkspaceStep = 1 | 2 | 3;

class ImportInputError extends Error {}

const SHEET_FIELD_PILLS: Array<{ en: string; fr: string }> = [
  { en: 'Site code', fr: 'Code' },
  { en: 'Name', fr: 'Nom' },
  { en: 'Type', fr: 'Type' },
  { en: 'Country', fr: 'Pays' },
  { en: 'City', fr: 'Ville' },
  { en: 'GPS', fr: 'GPS' },
  { en: 'Width × Height', fr: 'Largeur × Hauteur' },
  { en: 'Unit', fr: 'Unité' },
  { en: 'Faces', fr: 'Faces' },
  { en: 'Monthly rate', fr: 'Tarif mensuel' },
  { en: 'Currency', fr: 'Devise' },
  { en: 'LED specs', fr: 'Specs LED' },
];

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
        <AddBillboardsWorkspace
          key={`${profile?.id}:${activeOrganization.organizationId}`}
          orgId={activeOrganization.organizationId}
          locale={locale}
        />
      ) : (
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">
            {locale === 'fr' ? 'Ajouter des panneaux' : 'Add billboards'}
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-muted">
            {locale === 'fr'
              ? 'Votre compte doit disposer des autorisations d’ajout et de modification de l’inventaire dans une organisation partenaire média.'
              : 'Your account needs inventory upload, create, and edit permissions in a media-partner organization.'}
          </p>
        </div>
      )}
    </WorkspaceFrame>
  );
}

function AddBillboardsWorkspace({
  orgId,
  locale,
}: {
  orgId: string;
  locale: 'en' | 'fr';
}) {
  const router = useRouter();
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);

  const [step, setStep] = useState<WorkspaceStep>(1);
  const [uploads, setUploads] = useState<SiteImportSummary[]>([]);
  const [job, setJob] = useState<SiteImportJob | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [stale, setStale] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [showOtherSaved, setShowOtherSaved] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const alive = useRef(true);
  const actionInFlight = useRef(false);
  const historyRequest = useRef(0);
  const commitIntentRef = useRef<'photos' | 'drafts_only' | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const remember = useCallback((next: SiteImportJob) => {
    if (!alive.current) return;
    historyRequest.current += 1;
    setJob(next);
    setStale(false);
    setUploads((previous) => {
      const existing = previous.find((u) => u.id === next.id);
      const summary: SiteImportSummary = {
        id: next.id,
        status: next.status,
        version: next.version,
        fileName: next.fileName,
        createdAt: next.createdAt,
        totals: next.totals,
        needsPhotos: existing?.needsPhotos,
        readyToSubmit: existing?.readyToSubmit,
      };
      return [summary, ...previous.filter((item) => item.id !== next.id)];
    });
  }, []);

  const refreshHistory = useCallback(
    async (signal?: AbortSignal) => {
      const request = ++historyRequest.current;
      try {
        const response = await listSiteImports(orgId, signal);
        if (!signal?.aborted && request === historyRequest.current && alive.current) {
          setUploads(response.items);
        }
      } catch (failure: unknown) {
        if (!signal?.aborted && request === historyRequest.current && alive.current) {
          setError(
            failure instanceof ApiError
              ? failure.message
              : locale === 'fr'
                ? 'Impossible de charger vos brouillons récents.'
                : 'Could not load recent uploads.',
          );
        }
      }
    },
    [orgId, locale],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoadingHistory(true);
    void refreshHistory(controller.signal).finally(() => {
      if (!controller.signal.aborted && alive.current) setLoadingHistory(false);
    });
    return () => controller.abort();
  }, [refreshHistory]);

  // Poll cleanly while drafts are being saved; auto-transition to Step 3 when done.
  useEffect(() => {
    if (!job || job.status !== 'queued') return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await getSiteImport(orgId, job.id, controller.signal);
        if (controller.signal.aborted || !alive.current) return;
        remember(next);
        if (next.status !== 'queued') {
          const intent = commitIntentRef.current;
          commitIntentRef.current = null;
          if (next.status === 'completed' && next.totals.created > 0) {
            if (intent === 'drafts_only') {
              router.push('/sites?status=draft');
              return;
            }
            if (intent === 'photos' || next.review) {
              setStep(3);
              return;
            }
          }
          return;
        }
      } catch {
        if (!controller.signal.aborted && alive.current) setStale(true);
      }
      if (!controller.signal.aborted) {
        timer = setTimeout(() => void poll(), 800);
      }
    };
    timer = setTimeout(() => void poll(), 600);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [orgId, job?.id, job?.status, remember, router]);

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
          ? `${detail} ${t(
              'Refresh before trying again; saved drafts are kept.',
              'Actualisez avant de réessayer ; les brouillons enregistrés sont conservés.',
            )}`
          : detail,
      );
      if (unknownOutcome && job) setStale(true);
    } finally {
      actionInFlight.current = false;
      if (alive.current) setBusy('');
    }
  };

  const handleDownloadTemplate = () =>
    void act('template', async () => {
      const blob = await downloadSiteImportFile(orgId);
      if (!alive.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Abonten_Billboard_Upload_Simple.xlsx';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    });

  const handleDownloadErrors = (jobId: string) =>
    void act('download-errors', async () => {
      const blob = await downloadSiteImportFile(orgId, jobId);
      if (!alive.current) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'abonten-upload-issues.csv';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    });

  const handleUploadSpreadsheet = (file: File | undefined) => {
    if (!file) return;
    void act(
      'preview',
      async () => {
        if (!/\.(xlsx|xls|csv)$/i.test(file.name) || file.size === 0 || file.size > 5 * 1024 * 1024) {
          throw new ImportInputError(
            t(
              'Choose an .xlsx, .xls, or .csv spreadsheet up to 5 MB.',
              'Choisissez un tableur .xlsx, .xls ou .csv de 5 Mo maximum.',
            ),
          );
        }
        const next = await previewSiteImport(orgId, file);
        remember(next);
        if (!alive.current) return;
        if (next.status === 'completed' && next.totals.created > 0 && next.review) {
          setStep(3);
        } else {
          setStep(2);
        }
      },
      true,
    );
  };

  const handleOpenForPhotos = (summary: SiteImportSummary) => {
    void act('open', async () => {
      const full = await getSiteImport(orgId, summary.id);
      remember(full);
      if (!alive.current) return;
      if (full.totals.created > 0) {
        setStep(3);
      } else {
        setStep(2);
      }
    });
  };

  const handleOpenInReview = (summary: SiteImportSummary) => {
    void act('open', async () => {
      const full = await getSiteImport(orgId, summary.id);
      remember(full);
      if (!alive.current) return;
      setStep(2);
    });
  };

  const handlePatchReview = async (patch: UpdateSiteImportReviewInput, label = 'review') => {
    if (!job) return;
    await act(label, async () => {
      const next = await updateSiteImportReview(orgId, job.id, patch);
      remember(next);
    });
  };

  const handleCommitSimple = async (mode: 'photos' | 'drafts_only') => {
    if (!job) return;
    commitIntentRef.current = mode;
    await act(
      'commit',
      async () => {
        const next = await commitSiteImport(orgId, job.id, job.contentHash);
        remember(next);
        if (!alive.current) return;
        if (next.status === 'completed' && next.totals.created > 0) {
          commitIntentRef.current = null;
          if (mode === 'drafts_only') {
            router.push('/sites?status=draft');
          } else {
            setStep(3);
          }
        }
      },
      true,
    );
  };

  const handleRefreshCurrentJob = useCallback(async () => {
    if (!job) return;
    try {
      const next = await getSiteImport(orgId, job.id);
      remember(next);
      void refreshHistory();
    } catch (failure) {
      if (!alive.current) return;
      setError(
        failure instanceof ApiError
          ? failure.message
          : t('Could not refresh billboard status.', 'Impossible d’actualiser l’état.'),
      );
    }
  }, [job, orgId, remember, refreshHistory, locale]);

  // Split saved uploads into:
  // 1) Drafts waiting for photos (created > 0 and still has drafts needing photos or ready to submit)
  // 2) Other open/legacy saved uploads (preview, paused, blocked, or v2 jobs)
  const { draftsWaiting, otherSaved } = useMemo(() => {
    const waiting: SiteImportSummary[] = [];
    const others: SiteImportSummary[] = [];

    for (const item of uploads) {
      if (item.status === 'archived') continue;
      const hasDrafts = item.totals.created > 0;
      const stillNeedsPhotos =
        typeof item.needsPhotos === 'number' ? item.needsPhotos > 0 : hasDrafts;
      const hasReady = (item.readyToSubmit ?? 0) > 0;

      if (item.status === 'completed' && hasDrafts && (stillNeedsPhotos || hasReady)) {
        waiting.push(item);
      } else if (item.status !== 'completed') {
        others.push(item);
      }
    }
    return { draftsWaiting: waiting, otherSaved: others };
  }, [uploads]);

  const savedDraftCount = job?.totals.created ?? 0;
  const savingDrafts = Boolean(job && (job.status === 'queued' || busy === 'commit'));

  const steps: Array<{ id: WorkspaceStep; en: string; fr: string }> = [
    { id: 1, en: '1. Upload file', fr: '1. Envoyer le fichier' },
    { id: 2, en: '2. Review billboards', fr: '2. Vérifier les panneaux' },
    { id: 3, en: '3. Add photos & video', fr: '3. Ajouter photos et vidéos' },
  ];

  const handleStepClick = (target: WorkspaceStep) => {
    if (busy || savingDrafts) return;
    if (target === 1) {
      setStep(1);
      setError('');
      setNotice('');
    } else if (target === 2 && job) {
      setStep(2);
    } else if (target === 3 && job && job.totals.created > 0) {
      setStep(3);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header + Inline 3-step stepper */}
      <header className="space-y-4">
        <button
          type="button"
          onClick={() => router.push('/sites')}
          className="inline-flex min-h-9 items-center gap-1.5 rounded text-sm font-semibold text-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          {t('Sites', 'Sites')}
        </button>

        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-extrabold tracking-tight text-foreground sm:text-3xl">
              {t('Add billboards', 'Ajouter des panneaux')}
            </h1>
            {step === 3 && savedDraftCount > 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-success/35 bg-success/10 px-3 py-1 text-xs font-bold text-success">
                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                {t(
                  `${savedDraftCount} ${savedDraftCount === 1 ? 'draft' : 'drafts'} saved`,
                  `${savedDraftCount} ${savedDraftCount === 1 ? 'brouillon enregistré' : 'brouillons enregistrés'}`,
                )}
              </span>
            )}
          </div>

          <nav aria-label={t('Upload steps', 'Étapes')} className="flex flex-wrap items-center gap-1.5">
            {steps.map((s, idx) => {
              const active = step === s.id;
              const completed = step > s.id;
              const reachable =
                s.id === 1 || (s.id === 2 && !!job) || (s.id === 3 && !!job && job.totals.created > 0);
              return (
                <div key={s.id} className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!reachable || !!busy || savingDrafts}
                    onClick={() => handleStepClick(s.id)}
                    aria-current={active ? 'step' : undefined}
                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition disabled:cursor-default ${
                      active
                        ? 'border-primary bg-primary text-white'
                        : completed
                          ? 'border-success/35 bg-success/10 text-success hover:bg-success/15'
                          : 'border-border bg-surface-2 text-muted'
                    }`}
                  >
                    {completed && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                    <span>{locale === 'fr' ? s.fr : s.en}</span>
                  </button>
                  {idx < steps.length - 1 && (
                    <span className="hidden text-xs text-muted sm:inline" aria-hidden="true">
                      →
                    </span>
                  )}
                </div>
              );
            })}
          </nav>
        </div>
      </header>

      {error && (
        <p
          role="alert"
          className="rounded-xl border border-error/30 bg-error/10 p-4 text-sm font-medium leading-6 text-error"
        >
          {displayUiText(error, locale)}
        </p>
      )}

      {notice && (
        <p
          role="status"
          aria-live="polite"
          className="rounded-xl border border-border bg-surface p-4 text-sm leading-6 text-foreground"
        >
          {notice}
        </p>
      )}

      {/* STEP 1 — UPLOAD FILE */}
      {step === 1 && (
        <div className="space-y-8">
          <section className="overflow-hidden rounded-2xl border border-border bg-surface-2">
            {/* Hidden spreadsheet input */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".xls,.xlsx,.csv"
              disabled={!!busy}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                handleUploadSpreadsheet(file);
              }}
            />

            {/* Dashed dropzone */}
            <div className="p-6 sm:p-8">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!busy) setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  if (busy) return;
                  const file = e.dataTransfer.files?.[0];
                  handleUploadSpreadsheet(file);
                }}
                className={`flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-12 text-center transition ${
                  dragging
                    ? 'border-primary bg-primary/10'
                    : 'border-border bg-background/50 hover:border-primary/60'
                }`}
              >
                <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/15 text-primary">
                  {busy === 'preview' ? (
                    <Loader2 className="h-7 w-7 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="h-7 w-7" aria-hidden="true" />
                  )}
                </span>

                <h2 className="mt-4 text-xl font-bold text-foreground">
                  {busy === 'preview'
                    ? t('Reading your spreadsheet…', 'Lecture de votre fichier…')
                    : t('Drop your spreadsheet here', 'Déposez votre tableur ici')}
                </h2>

                <p className="mt-1.5 max-w-md text-sm text-muted">
                  {t(
                    'Works with your own rate card or our template (.xlsx, .xls, .csv up to 5 MB).',
                    'Fonctionne avec votre propre grille tarifaire ou notre modèle (.xlsx, .xls, .csv, 5 Mo max).',
                  )}
                </p>

                <button
                  type="button"
                  disabled={!!busy}
                  onClick={() => fileInputRef.current?.click()}
                  className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-bold text-white hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:opacity-50"
                >
                  <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
                  {busy === 'preview'
                    ? t('Checking file…', 'Vérification…')
                    : t('Choose spreadsheet', 'Choisir un tableur')}
                </button>
              </div>
            </div>

            {/* Clean 2-column footer inside the hero card */}
            <div className="grid gap-6 border-t border-border bg-surface/50 p-6 sm:p-8 lg:grid-cols-2">
              {/* Left: Template download */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-foreground">
                  {t('Need a clean starting sheet?', 'Besoin d’un fichier prêt à remplir ?')}
                </h3>
                <div>
                  <button
                    type="button"
                    disabled={!!busy}
                    onClick={handleDownloadTemplate}
                    className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-semibold text-foreground hover:bg-surface disabled:opacity-50"
                  >
                    {busy === 'template' ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Download className="h-4 w-4 text-primary" aria-hidden="true" />
                    )}
                    {t('Download template (.xlsx)', 'Télécharger le modèle (.xlsx)')}
                  </button>
                </div>
              </div>

              {/* Right: What goes in the sheet */}
              <div className="space-y-3">
                <h3 className="text-sm font-bold text-foreground">
                  {t('What goes in the sheet', 'Ce que contient la feuille')}
                </h3>
                <div className="flex flex-wrap gap-1.5">
                  {SHEET_FIELD_PILLS.map((pill) => (
                    <span
                      key={pill.en}
                      className="rounded-md border border-border bg-surface-2 px-2.5 py-1 text-xs font-medium text-foreground"
                    >
                      {locale === 'fr' ? pill.fr : pill.en}
                    </span>
                  ))}
                </div>
                <p className="text-xs text-muted">
                  {t(
                    'Add photos & video right after review — nothing to type in Excel.',
                    'Ajoutez photos et vidéos juste après la vérification — rien à saisir dans Excel.',
                  )}
                </p>
              </div>
            </div>
          </section>

          {/* Drafts waiting for photos */}
          {!loadingHistory && draftsWaiting.length > 0 && (
            <section aria-labelledby="drafts-waiting-heading" className="space-y-3">
              <h2 id="drafts-waiting-heading" className="text-base font-bold text-foreground">
                {t('Drafts waiting for photos', 'Brouillons en attente de photos')}
              </h2>
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface-2">
                {draftsWaiting.map((item) => {
                  const saved = item.totals.created;
                  const needPhotos = item.needsPhotos;
                  const readyCount = item.readyToSubmit ?? 0;
                  return (
                    <div
                      key={item.id}
                      className="flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Camera className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                          <p className="truncate text-sm font-bold text-foreground">
                            {item.fileName}
                          </p>
                          {readyCount > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-bold text-success">
                              <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                              {t(`${readyCount} ready to submit`, `${readyCount} prêts à soumettre`)}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-muted">
                          {t(
                            `${saved} ${saved === 1 ? 'billboard' : 'billboards'} saved`,
                            `${saved} ${saved === 1 ? 'panneau enregistré' : 'panneaux enregistrés'}`,
                          )}
                          {typeof needPhotos === 'number' && needPhotos > 0
                            ? ` · ${t(`${needPhotos} still need photos`, `${needPhotos} sans photos`)}`
                            : ''}
                          {' · '}
                          {new Date(item.createdAt).toLocaleDateString(locale, {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => handleOpenForPhotos(item)}
                        className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-border bg-surface px-4 py-2 text-xs font-bold text-foreground hover:border-primary/60 hover:text-primary disabled:opacity-50"
                      >
                        {t('Add photos', 'Ajouter des photos')}
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Subtle access to unfinished or legacy v2 uploads if any exist */}
          {!loadingHistory && otherSaved.length > 0 && (
            <section className="rounded-xl border border-border bg-surface-2/60">
              <button
                type="button"
                onClick={() => setShowOtherSaved((v) => !v)}
                className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-muted hover:text-foreground"
              >
                <span>
                  {t(
                    `Unfinished spreadsheets (${otherSaved.length})`,
                    `Fichiers en cours (${otherSaved.length})`,
                  )}
                </span>
                <ChevronDown
                  className={`h-4 w-4 transition-transform ${showOtherSaved ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
              {showOtherSaved && (
                <div className="divide-y divide-border border-t border-border">
                  {otherSaved.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-foreground">{item.fileName}</p>
                        <p className="text-muted">
                          {item.totals.created}/{item.totals.sites}{' '}
                          {t('drafts', 'brouillons')} ·{' '}
                          {new Date(item.createdAt).toLocaleDateString(locale, {
                            month: 'short',
                            day: 'numeric',
                          })}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={!!busy}
                        onClick={() => handleOpenInReview(item)}
                        className="inline-flex min-h-8 items-center gap-1 rounded-lg border border-border bg-surface px-3 py-1 font-semibold text-foreground hover:text-primary disabled:opacity-50"
                      >
                        {t('Resume', 'Reprendre')}
                        <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      )}

      {/* STEP 2 — REVIEW BILLBOARDS */}
      {step === 2 && job && (
        job.review ? (
          <ReviewStep
            job={job}
            locale={locale}
            busy={busy}
            savingDrafts={savingDrafts}
            onChangeFile={() => {
              setStep(1);
              setError('');
              setNotice('');
            }}
            onPatchReview={handlePatchReview}
            onCommit={handleCommitSimple}
            onContinueToPhotos={() => setStep(3)}
          />
        ) : (
          <LegacyV2Review
            job={job}
            locale={locale}
            busy={busy}
            stale={stale}
            onChangeFile={() => {
              setStep(1);
              setError('');
              setNotice('');
            }}
            onDownloadErrors={handleDownloadErrors}
            onCommit={() => {
              void act(
                'commit',
                async () => {
                  remember(await commitSiteImport(orgId, job.id, job.contentHash));
                },
                true,
              );
            }}
            onPause={() => {
              void act(
                'pause',
                async () => {
                  remember(await pauseSiteImport(orgId, job.id));
                },
                true,
              );
            }}
            onArchive={() => {
              void act(
                'archive',
                async () => {
                  remember(await archiveSiteImport(orgId, job.id));
                },
                true,
              );
            }}
            onRefresh={() => {
              void act('refresh', async () => {
                remember(await getSiteImport(orgId, job.id));
                await refreshHistory();
              });
            }}
            onUploadMedia={async (files, stopSignal) => {
              await act(
                'media',
                async () => {
                  const manifest = new Set(
                    job.items.flatMap((item) => item.media.map((asset) => asset.fileName)),
                  );
                  const seen = new Set<string>();
                  for (const file of files) {
                    if (!manifest.has(file.name) || seen.has(file.name)) {
                      throw new ImportInputError(
                        t(
                          `Choose each filename once and match the Media sheet: ${file.name}`,
                          `Choisissez chaque fichier une seule fois avec le nom de la feuille Media : ${file.name}`,
                        ),
                      );
                    }
                    seen.add(file.name);
                  }
                  for (const file of files) {
                    if (!alive.current || stopSignal()) break;
                    setNotice(t(`Uploading ${file.name}…`, `Envoi de ${file.name}…`));
                    remember(await uploadSiteImportMedia(orgId, job.id, file));
                  }
                },
                true,
              );
            }}
          />
        )
      )}

      {/* STEP 3 — ADD PHOTOS & VIDEO */}
      {step === 3 && job && (
        <MediaUploadStep
          orgId={orgId}
          job={job}
          locale={locale}
          onRefreshJob={handleRefreshCurrentJob}
        />
      )}
    </div>
  );
}
