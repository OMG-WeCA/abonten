'use client';

import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Check,
  Columns3,
  FileSpreadsheet,
  Loader2,
  Map as MapIcon,
  Pencil,
  SlidersHorizontal,
  Table2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { findMarket, SUPPORTED_MARKETS } from '../../../lib/markets';
import { displayUiText } from '../../../lib/display-ui-text';
import type {
  SimpleColumnMap,
  SimpleImportField,
  SimpleReviewRow,
  SiteImportJob,
  UpdateSiteImportReviewInput,
} from '../../../lib/site-import-api';
import { classifyReviewRow, ReviewPinMap } from './ReviewPinMap';

type FilterTab = 'all' | 'attention' | 'skipped' | 'ready';

type EditFieldGroup =
  | 'code'
  | 'location'
  | 'type'
  | 'size'
  | 'faces'
  | 'rate'
  | 'gps'
  | 'led';

interface MappingFieldDef {
  key: SimpleImportField;
  en: string;
  fr: string;
  required?: boolean;
}

const MAPPING_FIELDS: MappingFieldDef[] = [
  { key: 'code', en: 'Code', fr: 'Code' },
  { key: 'name', en: 'Name', fr: 'Nom', required: true },
  { key: 'type', en: 'Type', fr: 'Type', required: true },
  { key: 'country', en: 'Country', fr: 'Pays', required: true },
  { key: 'city', en: 'City', fr: 'Ville', required: true },
  { key: 'address', en: 'Location / Landmark', fr: 'Repère / Adresse' },
  { key: 'gps', en: 'GPS', fr: 'GPS' },
  { key: 'latitude', en: 'Latitude', fr: 'Latitude' },
  { key: 'longitude', en: 'Longitude', fr: 'Longitude' },
  { key: 'size', en: 'Size (W × H)', fr: 'Dimensions (L × H)' },
  { key: 'width', en: 'Width', fr: 'Largeur' },
  { key: 'height', en: 'Height', fr: 'Hauteur' },
  { key: 'unit', en: 'Unit', fr: 'Unité' },
  { key: 'faces', en: 'Faces', fr: 'Faces' },
  { key: 'lighting', en: 'Lighting', fr: 'Éclairage' },
  { key: 'monthlyRate', en: 'Monthly rate', fr: 'Tarif mensuel' },
  { key: 'currency', en: 'Currency', fr: 'Devise' },
  { key: 'notes', en: 'Notes', fr: 'Notes' },
  { key: 'ledResolution', en: 'LED resolution', fr: 'Résolution LED' },
  { key: 'ledLoop', en: 'LED spot / loop', fr: 'Spot / boucle LED' },
];

const CURRENCIES = ['NGN', 'GHS', 'XOF', 'XAF', 'USD', 'EUR'] as const;

const BILLBOARD_TYPES: Array<{ value: string; en: string; fr: string }> = [
  { value: 'Billboard', en: 'Billboard', fr: 'Panneau' },
  { value: 'Unipole', en: 'Unipole', fr: 'Unipôle' },
  { value: 'Gantry', en: 'Gantry', fr: 'Portique' },
  { value: 'Spectacular', en: 'Spectacular', fr: 'Spectaculaire' },
  { value: 'LED Screen', en: 'LED Screen', fr: 'Écran LED' },
  { value: 'LED Unipole', en: 'LED Unipole', fr: 'Unipôle LED' },
  { value: 'Wall Wrap', en: 'Wall Wrap', fr: 'Bâche murale' },
  { value: 'Tri-vision', en: 'Tri-vision', fr: 'Trivision' },
  { value: 'Street Furniture', en: 'Street Furniture', fr: 'Mobilier urbain' },
  { value: 'Transit', en: 'Transit', fr: 'Transport' },
  { value: '3D', en: '3D', fr: '3D' },
];

function formatRate(amount: number | null | undefined, currency: string | null | undefined, locale: 'en' | 'fr') {
  if (amount == null || !Number.isFinite(amount)) return null;
  const formatted = new Intl.NumberFormat(locale === 'fr' ? 'fr-FR' : 'en', {
    maximumFractionDigits: 0,
  }).format(amount);
  return currency ? `${currency} ${formatted}` : formatted;
}

function formatGpsText(row: SimpleReviewRow): string {
  if (
    typeof row.latitude === 'number' &&
    typeof row.longitude === 'number' &&
    Number.isFinite(row.latitude) &&
    Number.isFinite(row.longitude)
  ) {
    return `${row.latitude.toFixed(4)}, ${row.longitude.toFixed(4)}`;
  }
  return row.gps?.trim() || '';
}

function isDigitalRow(row: SimpleReviewRow): boolean {
  const f = (row.format || row.type || '').toLowerCase();
  return f.includes('digital') || f.includes('led');
}

function hasFieldIssue(row: SimpleReviewRow, fields: string[]): boolean {
  return row.issues.some((issue) =>
    fields.some((f) => issue.field.toLowerCase().includes(f.toLowerCase())),
  );
}

export function ReviewStep({
  job,
  locale,
  busy,
  savingDrafts,
  onChangeFile,
  onPatchReview,
  onCommit,
  onContinueToPhotos,
}: {
  job: SiteImportJob;
  locale: 'en' | 'fr';
  busy: string;
  savingDrafts: boolean;
  onChangeFile: () => void;
  onPatchReview: (patch: UpdateSiteImportReviewInput, label?: string) => Promise<void>;
  onCommit: (nextMode: 'photos' | 'drafts_only') => Promise<void>;
  onContinueToPhotos?: () => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const review = job.review!;
  const rows = review.rows;
  const isCommitted = job.status !== 'preview';

  const [filter, setFilter] = useState<FilterTab>('all');
  const [viewMode, setViewMode] = useState<'split' | 'table'>('split');
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [editingColumns, setEditingColumns] = useState(false);
  const [headerRowDraft, setHeaderRowDraft] = useState(String(review.headerRow || 1));
  const [showDefaultsEditor, setShowDefaultsEditor] = useState(false);

  useEffect(() => {
    setHeaderRowDraft(String(review.headerRow || 1));
  }, [review.headerRow]);

  // Column mapping draft: field -> rawHeaders index as string, or '' if unmapped
  const [mappingDraft, setMappingDraft] = useState<Record<SimpleImportField, string>>(() => {
    const initial = {} as Record<SimpleImportField, string>;
    for (const field of MAPPING_FIELDS) {
      const idx = review.columnMap[field.key];
      initial[field.key] = typeof idx === 'number' ? String(idx) : '';
    }
    return initial;
  });

  useEffect(() => {
    const next = {} as Record<SimpleImportField, string>;
    for (const field of MAPPING_FIELDS) {
      const idx = review.columnMap[field.key];
      next[field.key] = typeof idx === 'number' ? String(idx) : '';
    }
    setMappingDraft(next);
  }, [review.columnMap]);

  // Defaults draft
  const [defaultCountry, setDefaultCountry] = useState(review.detectedDefaults?.country ?? '');
  const [defaultUnit, setDefaultUnit] = useState<'m' | 'ft' | ''>(
    review.detectedDefaults?.unit ?? '',
  );
  const [defaultCurrency, setDefaultCurrency] = useState(review.detectedDefaults?.currency ?? '');

  useEffect(() => {
    setDefaultCountry(review.detectedDefaults?.country ?? '');
    setDefaultUnit(review.detectedDefaults?.unit ?? '');
    setDefaultCurrency(review.detectedDefaults?.currency ?? '');
  }, [
    review.detectedDefaults?.country,
    review.detectedDefaults?.unit,
    review.detectedDefaults?.currency,
  ]);

  // Inline cell editing state
  const [editingCell, setEditingCell] = useState<{ row: number; group: EditFieldGroup } | null>(
    null,
  );
  const [editDraft, setEditDraft] = useState<{
    code: string;
    name: string;
    city: string;
    country: string;
    type: string;
    width: string;
    height: string;
    unit: string;
    faces: string;
    monthlyRate: string;
    currency: string;
    gps: string;
    ledResolution: string;
    ledLoop: string;
  }>({
    code: '',
    name: '',
    city: '',
    country: '',
    type: '',
    width: '',
    height: '',
    unit: 'm',
    faces: '1',
    monthlyRate: '',
    currency: '',
    gps: '',
    ledResolution: '',
    ledLoop: '',
  });

  const rowRefs = useRef<Record<number, HTMLTableRowElement | null>>({});

  const counts = useMemo(() => {
    let attention = 0;
    let skipped = 0;
    let ready = 0;
    let blockingErrors = 0;
    for (const r of rows) {
      const cls = classifyReviewRow(r);
      if (cls === 'skipped') skipped += 1;
      else if (cls === 'flagged') {
        attention += 1;
        if (r.issues.some((i) => i.severity === 'error')) blockingErrors += 1;
      } else ready += 1;
    }
    return {
      all: rows.length,
      attention,
      skipped,
      ready,
      blockingErrors,
      toSave: rows.length - skipped,
    };
  }, [rows]);

  const visibleRows = useMemo(() => {
    return rows.filter((r) => {
      const cls = classifyReviewRow(r);
      if (filter === 'attention') return cls === 'flagged';
      if (filter === 'skipped') return cls === 'skipped';
      if (filter === 'ready') return cls === 'ready';
      return true;
    });
  }, [rows, filter]);

  const matchedChips = useMemo(() => {
    const chips: Array<{ source: string; target: string }> = [];
    for (const field of MAPPING_FIELDS) {
      const idx = review.columnMap[field.key];
      if (typeof idx === 'number' && idx >= 0 && idx < review.rawHeaders.length) {
        const raw = review.rawHeaders[idx]?.split('\n')[0]?.trim();
        if (raw) {
          chips.push({ source: raw, target: locale === 'fr' ? field.fr : field.en });
        }
      }
    }
    return chips;
  }, [review.columnMap, review.rawHeaders, locale]);

  const needsDefaultConfirmation = Boolean(
    review.detectedDefaults?.needsConfirmation && !review.detectedDefaults?.confirmed,
  );

  const handleSelectRowFromMap = (rowNumber: number) => {
    setSelectedRow(rowNumber);
    const cls = (() => {
      const r = rows.find((item) => item.rowNumber === rowNumber);
      return r ? classifyReviewRow(r) : null;
    })();
    if (
      (filter === 'attention' && cls !== 'flagged') ||
      (filter === 'ready' && cls !== 'ready') ||
      (filter === 'skipped' && cls !== 'skipped')
    ) {
      setFilter('all');
    }
    requestAnimationFrame(() => {
      rowRefs.current[rowNumber]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  const startEditing = (row: SimpleReviewRow, group: EditFieldGroup) => {
    if (isCommitted || classifyReviewRow(row) === 'skipped' || !!busy || savingDrafts) return;
    setSelectedRow(row.rowNumber);
    setEditingCell({ row: row.rowNumber, group });
    setEditDraft({
      code: row.code ?? '',
      name: row.name ?? '',
      city: row.city ?? '',
      country: row.country ?? review.detectedDefaults?.country ?? '',
      type: row.type || 'Billboard',
      width: row.width != null ? String(row.width) : '',
      height: row.height != null ? String(row.height) : '',
      unit: row.unit || review.detectedDefaults?.unit || 'm',
      faces: row.faces || String(row.faceCount || 1),
      monthlyRate: row.monthlyRate != null ? String(row.monthlyRate) : '',
      currency:
        row.currency ||
        findMarket(row.country)?.currency ||
        review.detectedDefaults?.currency ||
        'NGN',
      gps: formatGpsText(row),
      ledResolution: row.ledResolution ?? '',
      ledLoop: row.ledLoop ?? '',
    });
  };

  const saveCellEdit = async (row: SimpleReviewRow, group: EditFieldGroup) => {
    const patchFields: Record<string, unknown> = {};
    if (group === 'code') {
      patchFields.code = editDraft.code.trim();
    } else if (group === 'location') {
      patchFields.name = editDraft.name.trim();
      patchFields.city = editDraft.city.trim();
      if (editDraft.country.trim()) patchFields.country = editDraft.country.trim();
    } else if (group === 'type') {
      patchFields.type = editDraft.type.trim();
    } else if (group === 'size') {
      const w = Number(editDraft.width);
      const h = Number(editDraft.height);
      patchFields.width = Number.isFinite(w) && editDraft.width.trim() !== '' ? w : null;
      patchFields.height = Number.isFinite(h) && editDraft.height.trim() !== '' ? h : null;
      patchFields.unit = editDraft.unit || 'm';
    } else if (group === 'faces') {
      patchFields.faces = editDraft.faces.trim() || '1';
    } else if (group === 'rate') {
      const cleaned = editDraft.monthlyRate.replace(/[\s,]/g, '');
      const amount = Number(cleaned);
      patchFields.monthlyRate = cleaned !== '' && Number.isFinite(amount) ? amount : null;
      patchFields.currency = editDraft.currency || null;
    } else if (group === 'gps') {
      const text = editDraft.gps.trim();
      patchFields.gps = text;
      const parts = text.split(/[,\s]+/).filter(Boolean);
      if (parts.length === 2) {
        const lat = Number(parts[0]);
        const lng = Number(parts[1]);
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          patchFields.latitude = lat;
          patchFields.longitude = lng;
        }
      }
    } else if (group === 'led') {
      patchFields.ledResolution = editDraft.ledResolution.trim() || null;
      patchFields.ledLoop = editDraft.ledLoop.trim() || null;
    }

    setEditingCell(null);
    await onPatchReview({ rowEdits: { [String(row.rowNumber)]: patchFields } }, 'row-edit');
  };

  const handleSwapGps = async (row: SimpleReviewRow) => {
    const suggestion = row.swappedGpsSuggestion;
    if (!suggestion) return;
    await onPatchReview(
      {
        rowEdits: {
          [String(row.rowNumber)]: {
            latitude: suggestion.latitude,
            longitude: suggestion.longitude,
            gps: `${suggestion.latitude}, ${suggestion.longitude}`,
          },
        },
      },
      'swap-gps',
    );
  };

  const handleApplyMapping = async () => {
    const parsedHeaderRow = Number(headerRowDraft);
    const headerRowChanged =
      Number.isInteger(parsedHeaderRow) &&
      parsedHeaderRow >= 1 &&
      parsedHeaderRow <= 50 &&
      parsedHeaderRow !== review.headerRow;
    if (headerRowChanged) {
      await onPatchReview({ headerRow: parsedHeaderRow }, 'mapping');
      setEditingColumns(false);
      return;
    }
    const next: SimpleColumnMap = {};
    for (const field of MAPPING_FIELDS) {
      const val = mappingDraft[field.key];
      next[field.key] = val !== '' ? Number(val) : null;
    }
    await onPatchReview({ columnMap: next }, 'mapping');
    setEditingColumns(false);
  };

  const handleConfirmDefaults = async () => {
    await onPatchReview(
      {
        defaults: {
          country: defaultCountry || null,
          unit: defaultUnit || null,
          currency: defaultCurrency || null,
          confirmed: true,
        },
      },
      'defaults',
    );
    setShowDefaultsEditor(false);
  };

  const readyToSaveCount = job.totals.sites > 0 ? job.totals.sites : counts.toSave;
  const canSave = job.canCommit && !needsDefaultConfirmation && !busy && !savingDrafts;

  return (
    <div className="space-y-4 pb-8">
      {/* Compact file & smart mapping bar */}
      <section className="rounded-xl border border-border bg-surface-2 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface text-primary">
              <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate text-sm font-bold text-foreground">{job.fileName}</p>
                <span className="rounded-full bg-surface px-2.5 py-0.5 text-xs font-semibold text-muted">
                  {review.selectedSheet ? `${review.selectedSheet} · ` : ''}
                  {rows.length} {t(rows.length === 1 ? 'row' : 'rows', rows.length === 1 ? 'ligne' : 'lignes')}
                </span>
              </div>
              {review.aiNote && (
                <p className="mt-0.5 text-xs text-muted">
                  {displayUiText(review.aiNote, locale)}
                </p>
              )}
            </div>
          </div>

          {!isCommitted && (
            <div className="flex flex-wrap items-center gap-2">
              {review.sheets && review.sheets.length > 1 && (
                <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted">
                  <span>{t('Sheet', 'Feuille')}</span>
                  <select
                    value={review.selectedSheet}
                    disabled={!!busy || savingDrafts}
                    onChange={(e) => void onPatchReview({ sheetName: e.target.value }, 'sheet')}
                    className="min-h-9 rounded-lg border border-border bg-background px-2.5 py-1 text-xs font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
                  >
                    {review.sheets.map((sheet) => (
                      <option key={sheet} value={sheet}>
                        {sheet}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {!needsDefaultConfirmation && (
                <button
                  type="button"
                  disabled={!!busy || savingDrafts}
                  onClick={() => setShowDefaultsEditor((v) => !v)}
                  className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-surface disabled:opacity-50"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5 text-muted" aria-hidden="true" />
                  {t('File defaults', 'Valeurs par défaut')}
                </button>
              )}
              <button
                type="button"
                disabled={!!busy || savingDrafts}
                onClick={() => setEditingColumns((v) => !v)}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${
                  editingColumns
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border bg-background text-foreground hover:bg-surface'
                }`}
              >
                <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
                {t('Edit columns', 'Modifier les colonnes')}
              </button>
              <button
                type="button"
                disabled={!!busy || savingDrafts}
                onClick={onChangeFile}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-semibold text-muted hover:text-foreground disabled:opacity-50"
              >
                {t('Change file', 'Changer de fichier')}
              </button>
            </div>
          )}
        </div>

        {/* Matched automatically chips */}
        {matchedChips.length > 0 && !editingColumns && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-border/70 pt-3">
            <span className="mr-1 text-xs font-semibold text-muted">
              {t('Matched automatically:', 'Colonnes reconnues :')}
            </span>
            {matchedChips.slice(0, 10).map((chip) => (
              <span
                key={`${chip.source}:${chip.target}`}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-2 py-0.5 text-xs text-foreground"
              >
                <span className="max-w-[140px] truncate text-muted">{chip.source}</span>
                <span className="text-muted" aria-hidden="true">
                  →
                </span>
                <span className="font-semibold">{chip.target}</span>
              </span>
            ))}
            {matchedChips.length > 10 && (
              <button
                type="button"
                onClick={() => setEditingColumns(true)}
                className="rounded-md px-2 py-0.5 text-xs font-semibold text-primary hover:underline"
              >
                +{matchedChips.length - 10} {t('more', 'autres')}
              </button>
            )}
          </div>
        )}

        {/* Inline column-mapping editor */}
        {editingColumns && !isCommitted && (
          <div className="mt-4 space-y-4 border-t border-border pt-4">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-foreground">
                <span>{t('Header row', 'Ligne d’en-tête')}</span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={headerRowDraft}
                  disabled={!!busy || savingDrafts}
                  onChange={(e) => setHeaderRowDraft(e.target.value)}
                  className="min-h-9 w-20 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {MAPPING_FIELDS.map((field) => (
                <label key={field.key} className="block text-xs font-semibold text-foreground">
                  <span>
                    {locale === 'fr' ? field.fr : field.en}
                    {field.required && <span className="ml-0.5 text-primary">*</span>}
                  </span>
                  <select
                    value={mappingDraft[field.key] ?? ''}
                    disabled={!!busy || savingDrafts}
                    onChange={(e) =>
                      setMappingDraft((prev) => ({ ...prev, [field.key]: e.target.value }))
                    }
                    className="mt-1 block min-h-9 w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/25"
                  >
                    <option value="">{t('— Not mapped —', '— Non relié —')}</option>
                    {review.rawHeaders.map((header, idx) => {
                      const label = header.split('\n')[0]?.trim() || `Column ${idx + 1}`;
                      return (
                        <option key={`${idx}:${label}`} value={String(idx)}>
                          {label}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                disabled={!!busy}
                onClick={() => setEditingColumns(false)}
                className="inline-flex min-h-9 items-center rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-muted hover:text-foreground"
              >
                {t('Cancel', 'Annuler')}
              </button>
              <button
                type="button"
                disabled={!!busy || savingDrafts}
                onClick={() => void handleApplyMapping()}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-white hover:bg-primary-hover disabled:opacity-50"
              >
                {busy === 'mapping' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                {t('Apply mapping', 'Appliquer les colonnes')}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Explicit amber Confirm defaults strip */}
      {!isCommitted && (needsDefaultConfirmation || showDefaultsEditor) && (
        <section
          aria-label={t('Confirm defaults', 'Confirmer les valeurs par défaut')}
          className="rounded-xl border border-warning/40 bg-warning/10 p-4"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden="true" />
              <div className="text-sm">
                <p className="font-bold text-foreground">
                  {t('Confirm defaults for rows missing them', 'Confirmez les valeurs par défaut')}
                </p>
                <p className="mt-0.5 text-xs text-muted">
                  {t(
                    'Applied only where the spreadsheet left country, unit, or currency blank.',
                    'Appliquées uniquement lorsque le fichier laisse le pays, l’unité ou la devise vide.',
                  )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-end gap-2.5">
              <label className="block text-xs font-semibold text-foreground">
                {t('Country', 'Pays')}
                <select
                  value={defaultCountry}
                  disabled={!!busy || savingDrafts}
                  onChange={(e) => setDefaultCountry(e.target.value)}
                  className="mt-1 block min-h-9 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold text-foreground focus:border-primary focus:outline-none"
                >
                  <option value="">{t('Select country', 'Choisir le pays')}</option>
                  {SUPPORTED_MARKETS.map((market) => (
                    <option key={market.code} value={market.name}>
                      {market.labels[locale]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block text-xs font-semibold text-foreground">
                {t('Unit', 'Unité')}
                <select
                  value={defaultUnit}
                  disabled={!!busy || savingDrafts}
                  onChange={(e) => setDefaultUnit(e.target.value as 'm' | 'ft' | '')}
                  className="mt-1 block min-h-9 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold text-foreground focus:border-primary focus:outline-none"
                >
                  <option value="">{t('Select unit', 'Unité')}</option>
                  <option value="m">{t('Meters (m)', 'Mètres (m)')}</option>
                  <option value="ft">{t('Feet (ft)', 'Pieds (ft)')}</option>
                </select>
              </label>

              <label className="block text-xs font-semibold text-foreground">
                {t('Currency', 'Devise')}
                <select
                  value={defaultCurrency}
                  disabled={!!busy || savingDrafts}
                  onChange={(e) => setDefaultCurrency(e.target.value)}
                  className="mt-1 block min-h-9 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold text-foreground focus:border-primary focus:outline-none"
                >
                  <option value="">{t('Select currency', 'Devise')}</option>
                  {CURRENCIES.map((cur) => (
                    <option key={cur} value={cur}>
                      {cur}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                disabled={!!busy || savingDrafts}
                onClick={() => void handleConfirmDefaults()}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-warning px-4 py-1.5 text-xs font-bold text-background hover:opacity-90 disabled:opacity-50"
              >
                {busy === 'defaults' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Check className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                {t('Confirm', 'Confirmer')}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Filter pills + Table/Map segmented toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2" role="tablist">
          {(
            [
              { id: 'all' as const, label: t('All', 'Tous'), count: counts.all },
              {
                id: 'attention' as const,
                label: t('Needs attention', 'À vérifier'),
                count: counts.attention,
                warn: counts.attention > 0,
              },
              {
                id: 'skipped' as const,
                label: t('Already in Abonten', 'Déjà dans Abonten'),
                count: counts.skipped,
              },
              { id: 'ready' as const, label: t('Ready', 'Prêts'), count: counts.ready },
            ] as Array<{ id: FilterTab; label: string; count: number; warn?: boolean }>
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
                    tab.warn && !active
                      ? 'bg-warning/20 text-warning'
                      : active
                        ? 'bg-primary text-white'
                        : 'bg-surface text-muted'
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <div
          className="inline-flex rounded-lg border border-border bg-surface-2 p-0.5"
          role="group"
          aria-label={t('Layout mode', 'Mode d’affichage')}
        >
          <button
            type="button"
            onClick={() => setViewMode('split')}
            className={`inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition ${
              viewMode === 'split'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted hover:text-foreground'
            }`}
          >
            <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Table + Map', 'Tableau + Carte')}
          </button>
          <button
            type="button"
            onClick={() => setViewMode('table')}
            className={`inline-flex min-h-8 items-center gap-1.5 rounded-md px-3 text-xs font-semibold transition ${
              viewMode === 'table'
                ? 'bg-surface text-foreground shadow-xs'
                : 'text-muted hover:text-foreground'
            }`}
          >
            <Table2 className="h-3.5 w-3.5" aria-hidden="true" />
            {t('Table only', 'Tableau seul')}
          </button>
        </div>
      </div>

      {/* Split Workspace: Editable Table + Interactive Pin Map */}
      <div
        className={
          viewMode === 'split'
            ? 'grid gap-4 lg:grid-cols-[minmax(0,1.85fr)_minmax(300px,0.95fr)] lg:items-start'
            : ''
        }
      >
        <div className="overflow-hidden rounded-xl border border-border bg-surface-2">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[680px] border-collapse text-left text-sm">
              <thead className="border-b border-border bg-surface text-xs font-semibold text-muted">
                <tr>
                  <th className="px-2.5 py-3">{t('Code', 'Code')}</th>
                  <th className="px-2.5 py-3">{t('Billboard & Location', 'Panneau & Lieu')}</th>
                  <th className="px-2.5 py-3">{t('Type', 'Type')}</th>
                  <th className="px-2.5 py-3">{t('Size', 'Format')}</th>
                  <th className="px-2.5 py-3">{t('Faces', 'Faces')}</th>
                  <th className="px-2.5 py-3">{t('Monthly rate', 'Tarif mensuel')}</th>
                  <th className="px-2.5 py-3">{t('GPS', 'GPS')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted">
                      {t('No billboards match this filter.', 'Aucun panneau ne correspond à ce filtre.')}
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((row) => {
                    const cls = classifyReviewRow(row);
                    const isSkipped = cls === 'skipped';
                    const isFlagged = cls === 'flagged';
                    const isSelected = selectedRow === row.rowNumber;
                    const rateText = formatRate(row.monthlyRate, row.currency, locale);
                    const gpsText = formatGpsText(row);
                    const digital = isDigitalRow(row);

                    const isEditing = (group: EditFieldGroup) =>
                      editingCell?.row === row.rowNumber && editingCell?.group === group;

                    return (
                      <tr
                        key={row.rowNumber}
                        ref={(el) => {
                          rowRefs.current[row.rowNumber] = el;
                        }}
                        onClick={() => setSelectedRow(row.rowNumber)}
                        className={`transition-colors ${
                          isSkipped
                            ? 'bg-surface/40 opacity-65'
                            : isFlagged
                              ? 'border-l-4 border-l-warning bg-warning/5'
                              : ''
                        } ${isSelected ? 'ring-2 ring-inset ring-primary/50' : 'hover:bg-surface/40'}`}
                      >
                        {/* Code */}
                        <td className="px-2.5 py-3 align-top">
                          {isEditing('code') ? (
                            <div
                              className="space-y-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="text"
                                value={editDraft.code}
                                placeholder="LAG-001"
                                onChange={(e) =>
                                  setEditDraft((d) => ({ ...d, code: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void saveCellEdit(row, 'code');
                                  if (e.key === 'Escape') setEditingCell(null);
                                }}
                                autoFocus
                                className="w-28 rounded border border-primary bg-background px-2 py-1 font-mono text-xs text-foreground focus:outline-none"
                              />
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void saveCellEdit(row, 'code')}
                                  className="rounded bg-primary px-2 py-0.5 text-[11px] font-bold text-white"
                                >
                                  {t('Save', 'OK')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCell(null)}
                                  className="rounded border border-border px-2 py-0.5 text-[11px] text-muted"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={isSkipped || isCommitted}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startEditing(row, 'code');
                                }}
                                className="flex items-center gap-1.5 text-left disabled:cursor-default"
                              >
                                <span
                                  className={`font-mono text-xs font-bold ${
                                    hasFieldIssue(row, ['code'])
                                      ? 'text-warning underline decoration-dashed underline-offset-4'
                                      : 'text-foreground hover:text-primary'
                                  }`}
                                >
                                  {row.code || '—'}
                                </span>
                                {row.autoGeneratedCode && (
                                  <span className="rounded bg-surface px-1.5 py-0.5 text-[10px] font-semibold text-muted">
                                    Auto
                                  </span>
                                )}
                              </button>
                              {isSkipped && (
                                <span className="mt-1 inline-flex rounded-full bg-surface px-2 py-0.5 text-[11px] font-semibold text-muted">
                                  {t('Skipped', 'Ignoré')}
                                </span>
                              )}
                            </>
                          )}
                        </td>

                        {/* Billboard & Location */}
                        <td className="px-2.5 py-3 align-top">
                          {isEditing('location') ? (
                            <div
                              className="space-y-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="text"
                                value={editDraft.name}
                                placeholder={t('Billboard name', 'Nom du panneau')}
                                onChange={(e) =>
                                  setEditDraft((d) => ({ ...d, name: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void saveCellEdit(row, 'location');
                                  if (e.key === 'Escape') setEditingCell(null);
                                }}
                                autoFocus
                                className="w-full rounded border border-primary bg-background px-2 py-1 text-xs text-foreground focus:outline-none"
                              />
                              <div className="flex gap-1.5">
                                <input
                                  type="text"
                                  value={editDraft.city}
                                  placeholder={t('City', 'Ville')}
                                  onChange={(e) =>
                                    setEditDraft((d) => ({ ...d, city: e.target.value }))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') void saveCellEdit(row, 'location');
                                    if (e.key === 'Escape') setEditingCell(null);
                                  }}
                                  className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs text-foreground focus:border-primary focus:outline-none"
                                />
                                <select
                                  value={editDraft.country}
                                  onChange={(e) =>
                                    setEditDraft((d) => ({ ...d, country: e.target.value }))
                                  }
                                  className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground focus:border-primary focus:outline-none"
                                >
                                  <option value="">{t('Country', 'Pays')}</option>
                                  {SUPPORTED_MARKETS.map((market) => (
                                    <option key={market.code} value={market.name}>
                                      {market.labels[locale]}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void saveCellEdit(row, 'location')}
                                  className="rounded bg-primary px-2 py-0.5 text-[11px] font-bold text-white"
                                >
                                  {t('Save', 'Enregistrer')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCell(null)}
                                  className="rounded border border-border px-2 py-0.5 text-[11px] font-semibold text-muted"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <button
                                type="button"
                                disabled={isSkipped}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startEditing(row, 'location');
                                }}
                                className="group block text-left disabled:cursor-default"
                              >
                                <span
                                  className={`font-semibold ${
                                    !row.name || hasFieldIssue(row, ['name'])
                                      ? 'text-warning underline decoration-dashed underline-offset-4'
                                      : 'text-foreground group-hover:text-primary'
                                  }`}
                                >
                                  {row.name || t('Add name', 'Ajouter un nom')}
                                </span>
                                <span
                                  className={`block text-xs ${
                                    !row.city || hasFieldIssue(row, ['city'])
                                      ? 'text-warning'
                                      : 'text-muted'
                                  }`}
                                >
                                  {[row.city || t('Missing city', 'Ville manquante'), row.country]
                                    .filter(Boolean)
                                    .join(', ')}
                                  {row.address ? ` · ${row.address}` : ''}
                                </span>
                              </button>

                              {isSkipped && (
                                <p className="text-xs text-muted">
                                  {row.skipReason
                                    ? displayUiText(row.skipReason, locale)
                                    : t(
                                        'Already in Abonten — existing billboard will be skipped, not overwritten.',
                                        'Déjà dans Abonten — le panneau existant sera ignoré, sans être écrasé.',
                                      )}
                                </p>
                              )}

                              {!isSkipped && row.issues.length > 0 && (
                                <ul className="space-y-0.5 pt-0.5">
                                  {row.issues.map((issue, idx) => (
                                    <li
                                      key={`${issue.field}:${issue.code}:${idx}`}
                                      className={`text-xs font-medium ${
                                        issue.severity === 'error' ? 'text-error' : 'text-warning'
                                      }`}
                                    >
                                      {displayUiText(issue.message, locale)}
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Type (+ LED specs inline trigger if digital) */}
                        <td className="px-2.5 py-3 align-top">
                          {isEditing('type') ? (
                            <div
                              className="space-y-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <select
                                value={editDraft.type}
                                onChange={(e) =>
                                  setEditDraft((d) => ({ ...d, type: e.target.value }))
                                }
                                autoFocus
                                className="w-full rounded border border-primary bg-background px-2 py-1 text-xs text-foreground focus:outline-none"
                              >
                                {!BILLBOARD_TYPES.some((opt) => opt.value === editDraft.type) &&
                                  editDraft.type && (
                                    <option value={editDraft.type}>{editDraft.type}</option>
                                  )}
                                {BILLBOARD_TYPES.map((opt) => (
                                  <option key={opt.value} value={opt.value}>
                                    {locale === 'fr' ? opt.fr : opt.en}
                                  </option>
                                ))}
                              </select>
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void saveCellEdit(row, 'type')}
                                  className="rounded bg-primary px-2 py-0.5 text-[11px] font-bold text-white"
                                >
                                  {t('Save', 'OK')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCell(null)}
                                  className="rounded border border-border px-2 py-0.5 text-[11px] text-muted"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <button
                                type="button"
                                disabled={isSkipped}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startEditing(row, 'type');
                                }}
                                className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-semibold ${
                                  hasFieldIssue(row, ['type', 'format'])
                                    ? 'bg-warning/15 text-warning'
                                    : 'bg-surface text-foreground hover:text-primary'
                                } disabled:cursor-default`}
                              >
                                {(row.type || row.siteType || row.format || t('Set type', 'Type')).replace(/_/g, ' ')}
                              </button>
                              {!digital && !isSkipped && !isCommitted && (row.ledResolution || row.ledLoop) && (
                                <button
                                  type="button"
                                  disabled={!!busy || savingDrafts}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void onPatchReview(
                                      {
                                        rowEdits: {
                                          [String(row.rowNumber)]: {
                                            ledResolution: null,
                                            ledLoop: null,
                                          },
                                        },
                                      },
                                      'clear-led',
                                    );
                                  }}
                                  className="block text-[11px] font-semibold text-warning underline hover:opacity-80"
                                >
                                  {t('Clear LED specs', 'Effacer specs LED')}
                                </button>
                              )}
                              {digital && !isSkipped && !isCommitted && (
                                isEditing('led') ? (
                                  <div
                                    className="space-y-1 pt-1"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <input
                                      type="text"
                                      value={editDraft.ledResolution}
                                      placeholder="1920 x 1080"
                                      onChange={(e) =>
                                        setEditDraft((d) => ({
                                          ...d,
                                          ledResolution: e.target.value,
                                        }))
                                      }
                                      className="w-28 rounded border border-primary bg-background px-1.5 py-0.5 text-[11px] text-foreground"
                                    />
                                    <input
                                      type="text"
                                      value={editDraft.ledLoop}
                                      placeholder="10s / 60s / 6"
                                      onChange={(e) =>
                                        setEditDraft((d) => ({ ...d, ledLoop: e.target.value }))
                                      }
                                      className="w-28 rounded border border-border bg-background px-1.5 py-0.5 text-[11px] text-foreground"
                                    />
                                    <div className="flex gap-1">
                                      <button
                                        type="button"
                                        onClick={() => void saveCellEdit(row, 'led')}
                                        className="rounded bg-primary px-2 py-0.5 text-[10px] font-bold text-white"
                                      >
                                        {t('Save', 'OK')}
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setEditingCell(null)}
                                        className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted"
                                      >
                                        <X className="h-3 w-3" />
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      startEditing(row, 'led');
                                    }}
                                    className="block text-[11px] font-medium text-muted hover:text-primary"
                                  >
                                    {row.ledResolution || row.ledLoop
                                      ? [row.ledResolution, row.ledLoop].filter(Boolean).join(' · ')
                                      : t('+ LED specs', '+ Specs LED')}
                                  </button>
                                )
                              )}
                            </div>
                          )}
                        </td>

                        {/* Size */}
                        <td className="px-2.5 py-3 align-top">
                          {isEditing('size') ? (
                            <div
                              className="space-y-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-1">
                                <input
                                  type="number"
                                  step="any"
                                  value={editDraft.width}
                                  placeholder="W"
                                  onChange={(e) =>
                                    setEditDraft((d) => ({ ...d, width: e.target.value }))
                                  }
                                  autoFocus
                                  className="w-14 rounded border border-primary bg-background px-1.5 py-1 text-xs text-foreground"
                                />
                                <span className="text-muted">×</span>
                                <input
                                  type="number"
                                  step="any"
                                  value={editDraft.height}
                                  placeholder="H"
                                  onChange={(e) =>
                                    setEditDraft((d) => ({ ...d, height: e.target.value }))
                                  }
                                  className="w-14 rounded border border-border bg-background px-1.5 py-1 text-xs text-foreground"
                                />
                                <select
                                  value={editDraft.unit}
                                  onChange={(e) =>
                                    setEditDraft((d) => ({ ...d, unit: e.target.value }))
                                  }
                                  className="rounded border border-border bg-background px-1 py-1 text-xs text-foreground"
                                >
                                  <option value="m">m</option>
                                  <option value="ft">ft</option>
                                </select>
                              </div>
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void saveCellEdit(row, 'size')}
                                  className="rounded bg-primary px-2 py-0.5 text-[11px] font-bold text-white"
                                >
                                  {t('Save', 'OK')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCell(null)}
                                  className="rounded border border-border px-2 py-0.5 text-[11px] text-muted"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isSkipped}
                              onClick={(e) => {
                                e.stopPropagation();
                                startEditing(row, 'size');
                              }}
                              className={`whitespace-nowrap text-xs font-medium ${
                                row.width == null ||
                                row.height == null ||
                                hasFieldIssue(row, ['width', 'height', 'unit', 'size'])
                                  ? 'text-warning underline decoration-dashed underline-offset-4'
                                  : 'text-foreground hover:text-primary'
                              } disabled:cursor-default`}
                            >
                              {row.width != null && row.height != null
                                ? `${row.width} × ${row.height} ${row.unit || ''}`.trim()
                                : t('Add size', 'Ajouter taille')}
                            </button>
                          )}
                        </td>

                        {/* Faces */}
                        <td className="px-2.5 py-3 align-top">
                          {isEditing('faces') ? (
                            <div
                              className="flex items-center gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="text"
                                value={editDraft.faces}
                                onChange={(e) =>
                                  setEditDraft((d) => ({ ...d, faces: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void saveCellEdit(row, 'faces');
                                  if (e.key === 'Escape') setEditingCell(null);
                                }}
                                autoFocus
                                className="w-16 rounded border border-primary bg-background px-1.5 py-1 text-xs text-foreground"
                              />
                              <button
                                type="button"
                                onClick={() => void saveCellEdit(row, 'faces')}
                                className="rounded bg-primary px-1.5 py-1 text-[11px] font-bold text-white"
                              >
                                <Check className="h-3 w-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isSkipped}
                              onClick={(e) => {
                                e.stopPropagation();
                                startEditing(row, 'faces');
                              }}
                              className="text-xs font-semibold text-foreground hover:text-primary disabled:cursor-default"
                            >
                              {row.faceCount || 1}
                            </button>
                          )}
                        </td>

                        {/* Monthly rate */}
                        <td className="px-2.5 py-3 align-top">
                          {isEditing('rate') ? (
                            <div
                              className="space-y-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <div className="flex items-center gap-1">
                                <select
                                  value={editDraft.currency}
                                  onChange={(e) =>
                                    setEditDraft((d) => ({ ...d, currency: e.target.value }))
                                  }
                                  className="rounded border border-border bg-background px-1 py-1 text-xs text-foreground"
                                >
                                  {CURRENCIES.map((cur) => (
                                    <option key={cur} value={cur}>
                                      {cur}
                                    </option>
                                  ))}
                                </select>
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={editDraft.monthlyRate}
                                  placeholder="2500000"
                                  onChange={(e) =>
                                    setEditDraft((d) => ({ ...d, monthlyRate: e.target.value }))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') void saveCellEdit(row, 'rate');
                                    if (e.key === 'Escape') setEditingCell(null);
                                  }}
                                  autoFocus
                                  className="w-24 rounded border border-primary bg-background px-2 py-1 text-xs text-foreground"
                                />
                              </div>
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void saveCellEdit(row, 'rate')}
                                  className="rounded bg-primary px-2 py-0.5 text-[11px] font-bold text-white"
                                >
                                  {t('Save', 'OK')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCell(null)}
                                  className="rounded border border-border px-2 py-0.5 text-[11px] text-muted"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={isSkipped}
                              onClick={(e) => {
                                e.stopPropagation();
                                startEditing(row, 'rate');
                              }}
                              className={`whitespace-nowrap text-xs font-semibold ${
                                hasFieldIssue(row, ['rate', 'currency'])
                                  ? 'text-warning underline decoration-dashed underline-offset-4'
                                  : rateText
                                    ? 'text-foreground hover:text-primary'
                                    : 'text-muted hover:text-primary'
                              } disabled:cursor-default`}
                            >
                              {rateText ?? t('+ Add rate', '+ Tarif')}
                            </button>
                          )}
                        </td>

                        {/* GPS */}
                        <td className="px-2.5 py-3 align-top">
                          {isEditing('gps') ? (
                            <div
                              className="space-y-1.5"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <input
                                type="text"
                                value={editDraft.gps}
                                placeholder="6.4531, 3.3958"
                                onChange={(e) =>
                                  setEditDraft((d) => ({ ...d, gps: e.target.value }))
                                }
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') void saveCellEdit(row, 'gps');
                                  if (e.key === 'Escape') setEditingCell(null);
                                }}
                                autoFocus
                                className="w-36 rounded border border-primary bg-background px-2 py-1 font-mono text-xs text-foreground"
                              />
                              <div className="flex gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void saveCellEdit(row, 'gps')}
                                  className="rounded bg-primary px-2 py-0.5 text-[11px] font-bold text-white"
                                >
                                  {t('Save', 'OK')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingCell(null)}
                                  className="rounded border border-border px-2 py-0.5 text-[11px] text-muted"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              <button
                                type="button"
                                disabled={isSkipped}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  startEditing(row, 'gps');
                                }}
                                className={`inline-flex items-center gap-1 whitespace-nowrap font-mono text-xs ${
                                  !gpsText || hasFieldIssue(row, ['gps', 'lat', 'lng', 'lon']) || row.swappedGpsSuggestion
                                    ? 'font-semibold text-warning underline decoration-dashed underline-offset-4'
                                    : 'text-muted hover:text-primary'
                                } disabled:cursor-default`}
                              >
                                <span>{gpsText || t('Add GPS', 'Ajouter GPS')}</span>
                                {!isSkipped && (
                                  <Pencil className="h-3 w-3 opacity-60" aria-hidden="true" />
                                )}
                              </button>
                              {row.swappedGpsSuggestion && !isSkipped && !isCommitted && (
                                <button
                                  type="button"
                                  disabled={!!busy || savingDrafts}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    void handleSwapGps(row);
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-warning/50 bg-warning/15 px-2 py-1 text-[11px] font-bold text-warning hover:bg-warning/25 disabled:opacity-50"
                                >
                                  <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                                  {t(
                                    `Swap to ${row.swappedGpsSuggestion.latitude.toFixed(4)}, ${row.swappedGpsSuggestion.longitude.toFixed(4)}`,
                                    `Inverser → ${row.swappedGpsSuggestion.latitude.toFixed(4)}, ${row.swappedGpsSuggestion.longitude.toFixed(4)}`,
                                  )}
                                </button>
                              )}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {viewMode === 'split' && (
          <div className="lg:sticky lg:top-6">
            <ReviewPinMap
              rows={rows}
              selectedRow={selectedRow}
              onSelectRow={handleSelectRowFromMap}
              locale={locale}
            />
          </div>
        )}
      </div>

      {/* Sticky bottom action bar */}
      <div className="sticky bottom-3 z-30 rounded-xl border border-border bg-background/95 shadow-lg backdrop-blur-md">
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-5">
          {isCommitted ? (
            <>
              <div className="min-w-0">
                <p className="text-sm font-bold text-foreground">
                  {t(
                    `${job.totals.created} ${job.totals.created === 1 ? 'draft' : 'drafts'} saved`,
                    `${job.totals.created} ${job.totals.created === 1 ? 'brouillon enregistré' : 'brouillons enregistrés'}`,
                  )}
                </p>
                <p className="text-xs text-muted">
                  {t(
                    'Edit any saved billboard individually from Sites or continue adding photos.',
                    'Modifiez un panneau depuis Sites ou continuez l’ajout des photos.',
                  )}
                </p>
              </div>
              {onContinueToPhotos && (
                <button
                  type="button"
                  onClick={onContinueToPhotos}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-bold text-white hover:bg-primary-hover"
                >
                  {t('Continue to photos & video', 'Continuer vers les photos et vidéos')}
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </>
          ) : (
            <>
              <div className="min-w-0">
                <p className="text-sm font-bold text-foreground">
                  {savingDrafts
                    ? t(
                        `Saving ${job.totals.created} of ${readyToSaveCount} drafts…`,
                        `Enregistrement de ${job.totals.created} sur ${readyToSaveCount} brouillons…`,
                      )
                    : counts.blockingErrors > 0
                      ? t(
                          `Fix ${counts.blockingErrors} highlighted ${counts.blockingErrors === 1 ? 'billboard' : 'billboards'} to continue`,
                          `Corrigez ${counts.blockingErrors} ${counts.blockingErrors === 1 ? 'panneau signalé' : 'panneaux signalés'} pour continuer`,
                        )
                      : t(
                          `${readyToSaveCount} ${readyToSaveCount === 1 ? 'billboard' : 'billboards'} ready to save as drafts`,
                          `${readyToSaveCount} ${readyToSaveCount === 1 ? 'panneau prêt' : 'panneaux prêts'} à enregistrer en brouillon`,
                        )}
                </p>
                <p className="text-xs text-muted">
                  {needsDefaultConfirmation
                    ? t(
                        'Confirm the file defaults above before saving.',
                        'Confirmez les valeurs par défaut ci-dessus avant d’enregistrer.',
                      )
                    : counts.blockingErrors > 0
                      ? t(
                          'Click any highlighted cell to fix it right here.',
                          'Cliquez sur une cellule signalée pour la corriger ici.',
                        )
                      : [
                          counts.skipped > 0
                            ? t(
                                `${counts.skipped} already in Abonten skipped`,
                                `${counts.skipped} déjà dans Abonten ignorés`,
                              )
                            : null,
                          counts.attention > 0
                            ? t(
                                `${counts.attention} with notes can still be saved`,
                                `${counts.attention} avec remarques enregistrables`,
                              )
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ') ||
                        t(
                          'Existing billboards are never overwritten.',
                          'Les panneaux existants ne sont jamais écrasés.',
                        )}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={!canSave}
                  onClick={() => void onCommit('drafts_only')}
                  className="inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-semibold text-foreground hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {t('Save drafts only', 'Enregistrer sans photos')}
                </button>
                <button
                  type="button"
                  disabled={!canSave}
                  onClick={() => void onCommit('photos')}
                  className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2 text-sm font-bold text-white hover:bg-primary-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {savingDrafts ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      {t('Saving drafts…', 'Enregistrement…')}
                    </>
                  ) : (
                    <>
                      {t(
                        `Save ${readyToSaveCount} ${readyToSaveCount === 1 ? 'draft' : 'drafts'} & add photos`,
                        `Enregistrer ${readyToSaveCount} ${readyToSaveCount === 1 ? 'brouillon' : 'brouillons'} et ajouter des photos`,
                      )}
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </>
                  )}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
