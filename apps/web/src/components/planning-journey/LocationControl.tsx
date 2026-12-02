'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Lock,
  MapPin,
  Plus,
  Search,
  Sparkles,
  Unlock,
  X,
} from 'lucide-react';
import type {
  BudgetSplitRecommendationRequest,
  BudgetSplitRecommendationResult,
  PlanningLocationAllocation,
  PlanningLocationNode,
  PlanningLocationRef,
  PlanningLocationSearchResponse,
  PlanningObjective,
} from '@abonten/contracts/planning-study';
import { listMarketplaceLocations, recommendBudgetSplit } from '../../lib/agency-api';
import { SUPPORTED_MARKETS } from '../../lib/markets';
import { formatMoney, parseAmount } from '../../lib/number-format';

type GrainTab = 'markets' | 'admin1' | 'admin2' | 'countries';

export function LocationControl({
  orgId,
  locale,
  locations,
  budget,
  currency,
  flight,
  objective,
  reachWeight,
  minimumOpportunities,
  budgetSplits,
  clusterFrontiers,
  onChangeLocations,
  onChangeSplits,
}: {
  orgId: string;
  locale: 'en' | 'fr';
  locations: PlanningLocationRef[];
  budget: string;
  currency: string;
  flight: { startDate: string; endDate: string };
  objective: PlanningObjective;
  reachWeight?: number;
  minimumOpportunities: number;
  budgetSplits: PlanningLocationAllocation[];
  clusterFrontiers?: BudgetSplitRecommendationRequest['clusterFrontiers'];
  onChangeLocations: (next: PlanningLocationRef[]) => void;
  onChangeSplits: (next: PlanningLocationAllocation[]) => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const [catalog, setCatalog] = useState<PlanningLocationSearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(locations.length === 0);
  const [countryFilter, setCountryFilter] = useState<string>('');
  const [grain, setGrain] = useState<GrainTab>('admin1');
  const [search, setSearch] = useState('');
  const [splitLoading, setSplitLoading] = useState(false);
  const [splitError, setSplitError] = useState('');
  const [recommendation, setRecommendation] = useState<BudgetSplitRecommendationResult | null>(
    null,
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      void listMarketplaceLocations(
        orgId,
        {
          ...(countryFilter ? { country: countryFilter } : {}),
          ...(search.trim() ? { search: search.trim() } : {}),
        },
        controller.signal,
      )
        .then(
          (res) => {
            if (!controller.signal.aborted) setCatalog(res);
          },
          () => undefined,
        )
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, search.trim() ? 220 : 0);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [orgId, countryFilter, search]);

  const selectedIds = useMemo(() => new Set(locations.map((l) => l.id)), [locations]);
  const budgetAmount = parseAmount(budget);
  const hasValidBudget = budgetAmount !== null && budgetAmount > 0;

  const visibleNodes: PlanningLocationNode[] = useMemo(() => {
    if (!catalog) return [];
    if (search.trim()) {
      // Unified ranked results across all grains when typing a search query
      return [...catalog.markets, ...catalog.admin1, ...catalog.admin2, ...catalog.countries].slice(
        0,
        40,
      );
    }
    return catalog[grain] ?? [];
  }, [catalog, grain, search]);

  function toggleLocation(node: PlanningLocationNode) {
    setRecommendation(null);
    if (selectedIds.has(node.id)) {
      const next = locations.filter((l) => l.id !== node.id);
      onChangeLocations(next);
      onChangeSplits(budgetSplits.filter((s) => s.locationId !== node.id));
      return;
    }
    if (locations.length >= 16) return;
    const ref: PlanningLocationRef = {
      id: node.id,
      kind: node.kind,
      countryCode: node.countryCode,
      name: node.name,
      ...(node.parentName ? { parentName: node.parentName } : {}),
      center: node.center,
      ...(node.bbox ? { bbox: node.bbox } : {}),
    };
    onChangeLocations([...locations, ref]);
  }

  function removeLocation(id: string) {
    setRecommendation(null);
    onChangeLocations(locations.filter((l) => l.id !== id));
    onChangeSplits(budgetSplits.filter((s) => s.locationId !== id));
  }

  function splitFor(locationId: string): PlanningLocationAllocation {
    return (
      budgetSplits.find((s) => s.locationId === locationId) ?? {
        locationId,
        mode: 'auto',
      }
    );
  }

  function updateSplit(locationId: string, patch: Partial<PlanningLocationAllocation>) {
    const existing = splitFor(locationId);
    const updated: PlanningLocationAllocation = { ...existing, ...patch, locationId };
    const others = budgetSplits.filter((s) => s.locationId !== locationId);
    onChangeSplits([...others, updated]);
  }

  function clearSplits() {
    setRecommendation(null);
    onChangeSplits([]);
  }

  async function runRecommendSplit() {
    if (!hasValidBudget || locations.length < 2) return;
    setSplitLoading(true);
    setSplitError('');
    try {
      const lockedAllocations = budgetSplits
        .filter((s) => s.locked && s.mode !== 'auto' && typeof s.value === 'number')
        .map((s) => ({
          locationId: s.locationId,
          mode: s.mode as 'percent' | 'amount',
          value: s.value!,
        }));
      const res = await recommendBudgetSplit(orgId, {
        locations,
        flight,
        budget: { amount: budgetAmount!, currency },
        objective,
        ...(objective === 'reach_and_frequency' ? { reachWeight: reachWeight ?? 0.5 } : {}),
        minimumOpportunities,
        ...(lockedAllocations.length ? { lockedAllocations } : {}),
        ...(clusterFrontiers?.length ? { clusterFrontiers } : {}),
      });
      setRecommendation(res);
      setPickerOpen(false);
      onChangeSplits(
        res.locations.map((r) => ({
          locationId: r.locationId,
          mode: 'percent' as const,
          value: r.recommendedPercent,
          locked: r.locked,
        })),
      );
    } catch (err) {
      setSplitError(
        err instanceof Error
          ? err.message
          : t('Could not calculate split recommendation.', 'Impossible de calculer la répartition.'),
      );
    } finally {
      setSplitLoading(false);
    }
  }

  const totalAllocatedPct = useMemo(() => {
    if (!budgetSplits.length || !hasValidBudget) return null;
    let pct = 0;
    let hasExplicit = false;
    for (const loc of locations) {
      const s = splitFor(loc.id);
      if (s.mode === 'percent' && typeof s.value === 'number') {
        pct += s.value;
        hasExplicit = true;
      } else if (s.mode === 'amount' && typeof s.value === 'number' && budgetAmount! > 0) {
        pct += (s.value / budgetAmount!) * 100;
        hasExplicit = true;
      }
    }
    return hasExplicit ? Math.round(pct * 10) / 10 : null;
  }, [budgetSplits, locations, hasValidBudget, budgetAmount]);

  const kindLabel = (kind: PlanningLocationRef['kind']) =>
    kind === 'adm1'
      ? t('State/Region', 'État/Région')
      : kind === 'adm2'
        ? t('LGA/District', 'District')
        : kind === 'market'
          ? t('Metro', 'Métro')
          : t('Country', 'Pays');

  return (
    <div className="location-control journey-full">
      <div className="location-control-head">
        <div>
          <span className="journey-field-label">
            {t('Target locations (States, Cities, Metro Zones or Countries)', 'Zones ciblées (États, Villes, Métros ou Pays)')}
          </span>
          <small className="location-control-sub">
            {t(
              'Select one or multiple locations across WeCA. Locations with 0 listed boards stay ready as inventory onboards.',
              'Sélectionnez une ou plusieurs zones. Les zones sans panneau actif s’activeront automatiquement.',
            )}
          </small>
        </div>
        <button
          type="button"
          className="journey-button"
          onClick={() => setPickerOpen((o) => !o)}
        >
          {pickerOpen ? <X size={13} /> : <Plus size={13} />}
          {pickerOpen ? t('Hide picker', 'Masquer') : t('Add locations', 'Ajouter des zones')}
        </button>
      </div>

      {/* Selected Location Pills */}
      <div className="location-selected-pills">
        {locations.length === 0 ? (
          <span className="location-empty-hint">
            <MapPin size={13} aria-hidden="true" />
            {t(
              'No specific city/state pinned yet — using default country market.',
              'Aucune ville/région épinglée — marché pays par défaut.',
            )}
          </span>
        ) : (
          locations.map((loc) => (
            <span key={loc.id} className="location-chip">
              <MapPin size={12} aria-hidden="true" />
              <strong>{loc.name}</strong>
              {loc.parentName && <small>{loc.parentName}</small>}
              <button
                type="button"
                aria-label={t(`Remove ${loc.name}`, `Retirer ${loc.name}`)}
                onClick={() => removeLocation(loc.id)}
              >
                <X size={12} />
              </button>
            </span>
          ))
        )}
      </div>

      {/* Hierarchical Multi-Location Picker */}
      {pickerOpen && (
        <div className="location-picker-box">
          <div className="location-picker-bar">
            <label className="location-search-input">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={search}
                placeholder={t(
                  'Search Lagos, Ikeja, Abuja, Accra, Douala, Abidjan…',
                  'Rechercher Lagos, Abuja, Accra, Douala, Abidjan…',
                )}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <div className="location-country-pills" role="group" aria-label={t('Filter by country', 'Filtrer par pays')}>
              <button
                type="button"
                aria-pressed={countryFilter === ''}
                onClick={() => setCountryFilter('')}
              >
                {t('All', 'Tous')}
              </button>
              {SUPPORTED_MARKETS.map((m) => (
                <button
                  key={m.code}
                  type="button"
                  aria-pressed={countryFilter === m.code}
                  onClick={() => setCountryFilter(m.code)}
                >
                  {m.code}
                </button>
              ))}
            </div>
          </div>

          {!search.trim() && (
            <div className="location-grain-tabs" role="tablist">
              {(
                [
                  ['admin1', t('States / Regions', 'États / Régions')],
                  ['markets', t('Metro Zones', 'Zones Métro')],
                  ['admin2', t('LGAs / Districts', 'Districts / Communes')],
                  ['countries', t('Countries', 'Pays')],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={grain === key}
                  onClick={() => setGrain(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          <div className="location-list-scroll">
            {loading && !catalog ? (
              <p className="location-list-empty">{t('Loading locations…', 'Chargement…')}</p>
            ) : visibleNodes.length === 0 ? (
              <p className="location-list-empty">
                {t('No matching locations.', 'Aucune zone correspondante.')}
              </p>
            ) : (
              <ul className="location-option-grid">
                {visibleNodes.map((node) => {
                  const selected = selectedIds.has(node.id);
                  return (
                    <li key={node.id}>
                      <button
                        type="button"
                        className={`location-option-btn${selected ? ' is-selected' : ''}`}
                        aria-pressed={selected}
                        onClick={() => toggleLocation(node)}
                      >
                        <span className="location-option-check">
                          {selected ? <Check size={12} /> : <Plus size={12} />}
                        </span>
                        <span className="location-option-meta">
                          <strong>{node.name}</strong>
                          <small>
                            {node.parentName ? `${node.parentName} · ` : ''}
                            {kindLabel(node.kind)}
                          </small>
                        </span>
                        <span
                          className={`buyer-badge ${node.listedPartnerSites > 0 ? 'is-ready' : 'is-muted'}`}
                        >
                          {node.listedPartnerSites}{' '}
                          {node.listedPartnerSites === 1 ? t('board', 'panneau') : t('boards', 'panneaux')}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Multi-Location Budget Split & "Recommend split for me" */}
      {locations.length >= 2 && (
        <div className="budget-split-panel">
          <div className="budget-split-head">
            <div>
              <strong>{t('Budget allocation across locations', 'Répartition budgétaire par zone')}</strong>
              <small>
                {budgetSplits.length === 0
                  ? t(
                      'Shared campaign budget — ACS allocates freely, or set optional % / amount splits below.',
                      'Budget partagé — ou définissez une répartition optionnelle par zone.',
                    )
                  : totalAllocatedPct !== null
                    ? t(
                        `Allocated: ${totalAllocatedPct}% of ${hasValidBudget ? formatMoney(budgetAmount!, currency, locale) : 'budget'}`,
                        `Alloué : ${totalAllocatedPct}%`,
                      )
                    : t('Custom split active', 'Répartition personnalisée active')}
              </small>
            </div>
            <div className="budget-split-actions">
              {budgetSplits.length > 0 && (
                <button type="button" className="journey-text-button" onClick={clearSplits}>
                  {t('Use shared auto', 'Budget partagé')}
                </button>
              )}
              <button
                type="button"
                className="journey-primary budget-recommend-btn"
                disabled={!hasValidBudget || splitLoading}
                onClick={() => void runRecommendSplit()}
              >
                <Sparkles size={13} aria-hidden="true" />
                {splitLoading
                  ? t('Calculating…', 'Calcul…')
                  : t('Recommend split for me', 'Recommander la répartition')}
              </button>
            </div>
          </div>

          {!hasValidBudget && (
            <p className="budget-split-warn">
              <AlertTriangle size={13} aria-hidden="true" />
              {t(
                'Enter a total media budget above to set or recommend per-location splits.',
                'Saisissez un budget média total ci-dessus pour répartir par zone.',
              )}
            </p>
          )}

          {splitError && (
            <p className="text-error text-xs" role="alert">
              {splitError}
            </p>
          )}

          {hasValidBudget && (
            <ul className="budget-split-list">
              {locations.map((loc) => {
                const split = splitFor(loc.id);
                const rec = recommendation?.locations.find((r) => r.locationId === loc.id);
                const mode = split.mode === 'auto' ? 'percent' : split.mode;
                const displayAmt =
                  split.mode === 'amount' && typeof split.value === 'number'
                    ? split.value
                    : split.mode === 'percent' && typeof split.value === 'number'
                      ? Math.round((budgetAmount! * split.value) / 100)
                      : null;
                const displayPct =
                  split.mode === 'percent' && typeof split.value === 'number'
                    ? split.value
                    : split.mode === 'amount' && typeof split.value === 'number' && budgetAmount! > 0
                      ? Math.round((split.value / budgetAmount!) * 1000) / 10
                      : null;

                return (
                  <li key={loc.id} className="budget-split-row">
                    <div className="budget-split-loc">
                      <div className="budget-split-loc-title">
                        <strong>{loc.name}</strong>
                        <span className="buyer-badge is-muted">{loc.countryCode}</span>
                        {rec && rec.eligibleFaces === 0 && (
                          <span className="buyer-badge is-warn">
                            {t('0 eligible boards', '0 panneau éligible')}
                          </span>
                        )}
                      </div>
                      {rec ? (
                        <small className="budget-split-reason">{rec.reason}</small>
                      ) : (
                        <small className="budget-split-reason">
                          {split.mode === 'auto'
                            ? t('Shared pool (auto)', 'Budget partagé (auto)')
                            : displayAmt !== null
                              ? `${formatMoney(displayAmt, currency, locale)}${displayPct !== null ? ` (${displayPct}%)` : ''}`
                              : t('Set share or click Recommend', 'Définissez une part')}
                        </small>
                      )}
                    </div>

                    <div className="budget-split-inputs">
                      <div className="split-mode-toggle" role="group" aria-label={t('Split unit', 'Unité')}>
                        <button
                          type="button"
                          aria-pressed={mode === 'percent'}
                          onClick={() =>
                            updateSplit(loc.id, {
                              mode: 'percent',
                              value: displayPct ?? 0,
                            })
                          }
                        >
                          %
                        </button>
                        <button
                          type="button"
                          aria-pressed={mode === 'amount'}
                          onClick={() =>
                            updateSplit(loc.id, {
                              mode: 'amount',
                              value: displayAmt ?? 0,
                            })
                          }
                        >
                          {currency}
                        </button>
                      </div>

                      <input
                        type="number"
                        min={0}
                        max={mode === 'percent' ? 100 : budgetAmount!}
                        step={mode === 'percent' ? 1 : 10000}
                        aria-label={`${loc.name} ${mode === 'percent' ? '%' : currency}`}
                        placeholder={t('Auto', 'Auto')}
                        value={split.mode === 'auto' ? '' : (split.value ?? '')}
                        onChange={(e) => {
                          const raw = e.target.value;
                          if (raw === '') {
                            updateSplit(loc.id, { mode: 'auto', value: undefined, locked: false });
                          } else {
                            const num = Number(raw);
                            if (Number.isFinite(num) && num >= 0) {
                              updateSplit(loc.id, { mode, value: num });
                            }
                          }
                        }}
                      />

                      <button
                        type="button"
                        className={`split-lock-btn${split.locked ? ' is-locked' : ''}`}
                        aria-pressed={Boolean(split.locked)}
                        aria-label={
                          split.locked
                            ? t(`Unlock ${loc.name} budget`, `Déverrouiller ${loc.name}`)
                            : t(`Lock ${loc.name} budget`, `Verrouiller ${loc.name}`)
                        }
                        title={
                          split.locked
                            ? t('Locked during Recommend split', 'Verrouillé')
                            : t('Lock this share when recommending split', 'Verrouiller cette part')
                        }
                        disabled={split.mode === 'auto'}
                        onClick={() => updateSplit(loc.id, { locked: !split.locked })}
                      >
                        {split.locked ? <Lock size={13} /> : <Unlock size={13} />}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {recommendation && (
            <div className="budget-split-summary">
              <div className="budget-split-summary-row">
                <span>
                  {recommendation.stage === 'post_study'
                    ? t('ACS post-study recommendation', 'Recommandation ACS post-étude')
                    : t('Capacity-based starting split', 'Répartition initiale par capacité')}
                </span>
                <strong>
                  {formatMoney(recommendation.allocatedTotal, recommendation.currency, locale)}
                  {recommendation.unallocatedReserve > 0 &&
                    ` · ${formatMoney(recommendation.unallocatedReserve, recommendation.currency, locale)} ${t('unallocated', 'non alloué')}`}
                </strong>
              </div>
              {recommendation.notes.map((note) => (
                <p key={note}>{note}</p>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
