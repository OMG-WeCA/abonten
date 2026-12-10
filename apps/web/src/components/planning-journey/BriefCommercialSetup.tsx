'use client';

import { useEffect, useState } from 'react';
import { Building2, FilterX, Lock, Plus, Target, X } from 'lucide-react';
import type { BrandClientOption } from '@abonten/contracts/booking-workflow';
import type {
  PlanBudgetBasis,
  PlanCommercialConfig,
} from '@abonten/contracts/planning-draft';
import { listBrandClients } from '../../lib/booking-api';
import {
  budgetBasisLabel,
  DEFAULT_COMMERCIAL_CONFIG,
  PLAN_BUDGET_BASES,
} from '../../lib/plan-commercial';
import type { JourneyLocale } from './JourneyPanels';

export function BriefCommercialSetup({
  locale,
  commercial,
  onChange,
  mustHaveSiteNames,
  onRemoveMustHave,
}: {
  locale: JourneyLocale;
  commercial: PlanCommercialConfig;
  onChange: (next: PlanCommercialConfig) => void;
  mustHaveSiteNames: { id: string; name: string }[];
  onRemoveMustHave: (siteId: string) => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const [clients, setClients] = useState<BrandClientOption[]>([]);
  const [areaDraft, setAreaDraft] = useState('');
  const [vendorDraft, setVendorDraft] = useState('');
  const [showExclusions, setShowExclusions] = useState(
    Boolean(
      commercial.exclusions?.areas?.length ||
        commercial.exclusions?.vendorNames?.length ||
        commercial.exclusions?.siteIds?.length,
    ),
  );

  useEffect(() => {
    void listBrandClients()
      .then((list) => setClients(list))
      .catch(() => setClients([]));
  }, []);

  const update = (patch: Partial<PlanCommercialConfig>) => {
    onChange({
      ...DEFAULT_COMMERCIAL_CONFIG,
      ...commercial,
      ...patch,
      version: 1,
    });
  };

  function addExclusion(kind: 'areas' | 'vendorNames', raw: string) {
    const cleaned = raw.trim();
    if (!cleaned) return;
    const prev = commercial.exclusions?.[kind] ?? [];
    if (prev.some((v) => v.toLowerCase() === cleaned.toLowerCase())) return;
    update({
      exclusions: {
        ...commercial.exclusions,
        [kind]: [...prev, cleaned],
      },
    });
    if (kind === 'areas') setAreaDraft('');
    else setVendorDraft('');
  }

  function removeExclusion(kind: 'areas' | 'vendorNames', value: string) {
    const nextList = (commercial.exclusions?.[kind] ?? []).filter((v) => v !== value);
    update({
      exclusions: {
        ...commercial.exclusions,
        [kind]: nextList.length ? nextList : undefined,
      },
    });
  }

  const excludedAreas = commercial.exclusions?.areas ?? [];
  const excludedVendors = commercial.exclusions?.vendorNames ?? [];

  return (
    <section
      className="mb-3 rounded-xl border border-border bg-surface-2 p-3 space-y-3"
      aria-label={t('Client & commercial setup', 'Client et paramètres commerciaux')}
      data-testid="brief-commercial-setup"
    >
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <label className="block space-y-1">
          <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
            <Building2 size={12} aria-hidden="true" />
            {t('Client / Brand', 'Client / Marque')}
          </span>
          <select
            value={commercial.clientOrgId ?? ''}
            data-testid="brief-client-select"
            onChange={(e) => {
              const id = e.target.value;
              const match = clients.find((c) => c.id === id);
              update({
                clientOrgId: id || undefined,
                clientName: match?.name || undefined,
              });
            }}
            className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-foreground focus:border-primary focus:outline-none"
          >
            <option value="">{t('Select client brand…', 'Choisir un client…')}</option>
            {clients.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
            {t('Campaign Name', 'Nom de campagne')}
          </span>
          <input
            type="text"
            maxLength={140}
            value={commercial.campaignName ?? ''}
            data-testid="brief-campaign-name"
            placeholder={t('e.g. Unilever Q1 Lagos Launch', 'ex. Lancement Q1 Lagos')}
            onChange={(e) => update({ campaignName: e.target.value || undefined })}
            className="w-full rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted focus:border-primary focus:outline-none"
          />
        </label>
      </div>

      <div className="space-y-1">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted">
          {t('Budget Basis (what counts against budget)', 'Base budgétaire')}
        </span>
        <div className="grid grid-cols-3 gap-1.5" role="radiogroup" aria-label={t('Budget basis', 'Base budgétaire')}>
          {PLAN_BUDGET_BASES.map((basis: PlanBudgetBasis) => {
            const active = commercial.budgetBasis === basis;
            return (
              <button
                key={basis}
                type="button"
                role="radio"
                aria-checked={active}
                data-testid={`budget-basis-${basis}`}
                onClick={() => update({ budgetBasis: basis })}
                className={`rounded-lg border px-2 py-1.5 text-center text-[11px] font-semibold transition-colors ${
                  active
                    ? 'border-primary bg-primary/15 text-foreground'
                    : 'border-border bg-surface text-muted hover:text-foreground'
                }`}
              >
                {budgetBasisLabel(basis)}
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-muted">
          {commercial.budgetBasis === 'media_only'
            ? t(
                'Production, ARCON vetting, agency fee, and VAT are shown transparently as billed on top.',
                'Production, ARCON, honoraires et TVA sont affichés en sus.',
              )
            : commercial.budgetBasis === 'media_and_production'
              ? t(
                  'Media + production + ARCON count against budget; agency fee and VAT are billed on top.',
                  'Média + production + ARCON dans le budget ; honoraires et TVA en sus.',
                )
              : t(
                  'Full client-payable grand total (media, production, fees, and VAT) counts against budget.',
                  'Le total TTC client compte intégralement dans le budget.',
                )}
        </p>
      </div>

      {mustHaveSiteNames.length > 0 && (
        <div className="space-y-1">
          <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
            <Lock size={11} aria-hidden="true" />
            {t('Must-Have Sites', 'Sites incontournables')} ({mustHaveSiteNames.length})
          </span>
          <div className="flex flex-wrap gap-1.5">
            {mustHaveSiteNames.map((site) => (
              <span
                key={site.id}
                className="inline-flex items-center gap-1 rounded-full border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-foreground"
              >
                <span className="max-w-[160px] truncate">{site.name}</span>
                <button
                  type="button"
                  onClick={() => onRemoveMustHave(site.id)}
                  aria-label={t(`Remove ${site.name}`, `Retirer ${site.name}`)}
                  className="text-muted hover:text-foreground"
                >
                  <X size={11} />
                </button>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
          <input
            type="checkbox"
            checked={Boolean(commercial.poiFocusEnabled)}
            data-testid="brief-poi-focus-toggle"
            onChange={(e) => update({ poiFocusEnabled: e.target.checked })}
            className="h-3.5 w-3.5 accent-primary"
          />
          <Target size={13} className="text-primary" aria-hidden="true" />
          <span>{t('Include POI / retail proximity lens', 'Inclure la proximité POI / retail')}</span>
        </label>

        <button
          type="button"
          onClick={() => setShowExclusions((v) => !v)}
          className="inline-flex items-center gap-1 text-[11px] font-medium text-muted hover:text-foreground"
        >
          <FilterX size={12} aria-hidden="true" />
          <span>
            {t('Exclusions', 'Exclusions')}
            {excludedAreas.length + excludedVendors.length > 0
              ? ` (${excludedAreas.length + excludedVendors.length})`
              : ''}
          </span>
        </button>
      </div>

      {showExclusions && (
        <div className="rounded-lg border border-border bg-surface p-2.5 space-y-2">
          <p className="text-[11px] text-muted">
            {t(
              'Exclude specific areas or media partners from recommendations (exclusions only — never hides boards by score).',
              'Exclure certaines zones ou partenaires des recommandations (uniquement par exclusion).',
            )}
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="flex gap-1">
              <input
                type="text"
                value={areaDraft}
                onChange={(e) => setAreaDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addExclusion('areas', areaDraft);
                  }
                }}
                placeholder={t('Exclude area (e.g. Apapa)', 'Exclure zone')}
                className="min-w-0 flex-1 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-foreground"
              />
              <button
                type="button"
                onClick={() => addExclusion('areas', areaDraft)}
                className="rounded-md border border-border bg-surface-2 px-2 py-1 text-xs font-medium text-foreground hover:border-primary"
                aria-label={t('Add area exclusion', 'Ajouter exclusion zone')}
              >
                <Plus size={12} />
              </button>
            </div>
            <div className="flex gap-1">
              <input
                type="text"
                value={vendorDraft}
                onChange={(e) => setVendorDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addExclusion('vendorNames', vendorDraft);
                  }
                }}
                placeholder={t('Exclude vendor', 'Exclure partenaire')}
                className="min-w-0 flex-1 rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-foreground"
              />
              <button
                type="button"
                onClick={() => addExclusion('vendorNames', vendorDraft)}
                className="rounded-md border border-border bg-surface-2 px-2 py-1 text-xs font-medium text-foreground hover:border-primary"
                aria-label={t('Add vendor exclusion', 'Ajouter exclusion partenaire')}
              >
                <Plus size={12} />
              </button>
            </div>
          </div>

          {(excludedAreas.length > 0 || excludedVendors.length > 0) && (
            <div className="flex flex-wrap gap-1">
              {excludedAreas.map((area) => (
                <span
                  key={`area:${area}`}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[11px] text-foreground"
                >
                  <span className="text-muted">{t('Area', 'Zone')}:</span> {area}
                  <button
                    type="button"
                    onClick={() => removeExclusion('areas', area)}
                    aria-label={`Remove ${area}`}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
              {excludedVendors.map((vendor) => (
                <span
                  key={`vendor:${vendor}`}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 px-2 py-0.5 text-[11px] text-foreground"
                >
                  <span className="text-muted">{t('Vendor', 'Partenaire')}:</span> {vendor}
                  <button
                    type="button"
                    onClick={() => removeExclusion('vendorNames', vendor)}
                    aria-label={`Remove ${vendor}`}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
