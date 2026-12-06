'use client';

import { useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  MapPin,
  Mic,
  Plus,
  RefreshCw,
  Scale,
  Upload,
  X,
} from 'lucide-react';
import type {
  CustomPoiPin,
  PoiCategoryId,
  PoiCategoryMeta,
  PoiStrategyResponse,
  StrategyScenarioId,
} from '@abonten/contracts/poi-strategy';
import { parseCustomPoiCsv } from '../../lib/poi-strategy-api';
import { formatMoney } from '../../lib/number-format';

export interface StrategyConfigState {
  categories: PoiCategoryId[];
  chainQuery: string;
  radiusMeters: 250 | 500 | 1000;
  includeFloorReserve: boolean;
  activeScenario: StrategyScenarioId;
  poiWeight: number;
  customPins: CustomPoiPin[];
  focusCorridor: string;
}

export function StrategyPanel({
  locale,
  country,
  city,
  categories,
  categoriesLoading,
  config,
  onConfigChange,
  strategy,
  loading,
  error,
  onEvaluate,
  onOpenSandbox,
  onApplyScenario,
  onExport,
  exporting,
  onInspectSite,
  onFlyToPoi,
  onToggleFace,
  selectedFaceIds,
  canPlan,
  realtimeAvailable,
  onStartVoice,
}: {
  locale: 'en' | 'fr';
  country: string;
  city?: string;
  categories: PoiCategoryMeta[];
  categoriesLoading: boolean;
  config: StrategyConfigState;
  onConfigChange: (next: Partial<StrategyConfigState>) => void;
  strategy: PoiStrategyResponse | null;
  loading: boolean;
  error: string;
  onEvaluate: () => void;
  onOpenSandbox: () => void;
  onApplyScenario: (scenarioId: StrategyScenarioId) => void;
  onExport: (format: 'pdf' | 'csv') => void;
  exporting: 'pdf' | 'csv' | null;
  onInspectSite: (siteId: string) => void;
  onFlyToPoi: (lat: number, lng: number, label: string) => void;
  onToggleFace: (siteId: string, faceId: string) => void;
  selectedFaceIds: Set<string>;
  canPlan: boolean;
  realtimeAvailable: boolean;
  onStartVoice: () => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [csvFeedback, setCsvFeedback] = useState('');

  const activeScenario =
    strategy?.scenarios.find((s) => s.id === (strategy.activeScenarioId ?? config.activeScenario)) ??
    strategy?.scenarios[0] ??
    null;

  const rankedFaces = strategy
    ? [...strategy.faces]
        .filter((f) => f.poiCountInRadius > 0 || f.selectedInActiveScenario)
        .sort((a, b) => {
          if (a.selectedInActiveScenario !== b.selectedInActiveScenario) {
            return a.selectedInActiveScenario ? -1 : 1;
          }
          return b.interceptScore - a.interceptScore;
        })
        .slice(0, 14)
    : [];

  const floorGaps = strategy
    ? strategy.pois.filter((p) => p.coverageStatus === 'no_listed_inventory')
    : [];

  const toggleCategory = (id: PoiCategoryId) => {
    const exists = config.categories.includes(id);
    const next = exists
      ? config.categories.filter((c) => c !== id)
      : [...config.categories, id];
    onConfigChange({ categories: next.length > 0 ? next : [id] });
  };

  const handleCsvUpload = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseCustomPoiCsv(text);
      if (parsed.pins.length === 0) {
        setCsvFeedback(
          t(
            'No valid coordinates found. Use columns: name,latitude,longitude.',
            'Aucune coordonnée valide trouvée. Utilisez : name,latitude,longitude.',
          ),
        );
        return;
      }
      onConfigChange({ customPins: parsed.pins });
      setCsvFeedback(
        t(
          `Loaded ${parsed.pins.length} custom store pins${parsed.truncated ? ' (capped at 200)' : ''}${parsed.skipped > 0 ? ` · ${parsed.skipped} skipped` : ''}.`,
          `${parsed.pins.length} points personnalisés chargés${parsed.truncated ? ' (max 200)' : ''}.`,
        ),
      );
    } catch {
      setCsvFeedback(t('Could not read CSV file.', 'Impossible de lire le fichier CSV.'));
    }
  };

  return (
    <div className="strategy-pane" data-testid="strategy-panel">
      <div className="strategy-section strategy-hero-bar">
        <div>
          <strong className="strategy-title">
            {t('Map-Sourced POI Strategy', 'Stratégie POI sur carte')}
          </strong>
          <p className="strategy-subtitle">
            {t(
              `Intercept retail & venue traffic across ${city || country || 'WeCA'} using live OSM POIs + partner boards.`,
              `Interceptez le trafic autour des points d’intérêt à ${city || country || 'WeCA'} via OSM + panneaux partenaires.`,
            )}
          </p>
        </div>
        {realtimeAvailable && (
          <button
            type="button"
            className="strategy-voice-cta"
            onClick={onStartVoice}
            data-testid="strategy-start-voice"
          >
            <Mic size={13} aria-hidden="true" />
            <span>{t('Co-Plan Live', 'Co-Plan Live')}</span>
          </button>
        )}
      </div>

      <div className="strategy-section">
        <div className="strategy-label-row">
          <span className="strategy-label">{t('Target POI Categories', 'Catégories POI cibles')}</span>
          <span className="strategy-hint">
            {categoriesLoading
              ? t('Loading OSM…', 'Chargement OSM…')
              : t('OpenStreetMap live', 'OpenStreetMap live')}
          </span>
        </div>
        <div className="strategy-chip-grid" role="group" aria-label={t('POI categories', 'Catégories POI')}>
          {(categories.length > 0
            ? categories
            : [
                { id: 'supermarkets' as PoiCategoryId, labelEn: 'Mega Supermarkets', labelFr: 'Supermarchés', descriptionEn: '', descriptionFr: '', count: 0 },
                { id: 'malls' as PoiCategoryId, labelEn: 'Shopping Malls', labelFr: 'Centres commerciaux', descriptionEn: '', descriptionFr: '', count: 0 },
                { id: 'open_markets' as PoiCategoryId, labelEn: 'Open Markets', labelFr: 'Marchés ouverts', descriptionEn: '', descriptionFr: '', count: 0 },
                { id: 'education' as PoiCategoryId, labelEn: 'Schools & Unis', labelFr: 'Écoles & Univ.', descriptionEn: '', descriptionFr: '', count: 0 },
                { id: 'banks' as PoiCategoryId, labelEn: 'Banks', labelFr: 'Banques', descriptionEn: '', descriptionFr: '', count: 0 },
                { id: 'healthcare' as PoiCategoryId, labelEn: 'Healthcare', labelFr: 'Santé', descriptionEn: '', descriptionFr: '', count: 0 },
              ]
          ).map((cat) => {
            const active = config.categories.includes(cat.id);
            return (
              <button
                key={cat.id}
                type="button"
                className={`strategy-cat-chip${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => toggleCategory(cat.id)}
              >
                <span>{locale === 'fr' ? cat.labelFr : cat.labelEn}</span>
                {cat.count > 0 && <small>{cat.count}</small>}
              </button>
            );
          })}
        </div>
      </div>

      <div className="strategy-section strategy-controls-grid">
        <label className="strategy-field">
          <span className="strategy-label">{t('Named Chains (optional)', 'Enseignes (optionnel)')}</span>
          <input
            type="text"
            value={config.chainQuery}
            placeholder={t('e.g. Shoprite, Spar, Justrite', 'ex. Shoprite, Spar, Melcom')}
            onChange={(e) => onConfigChange({ chainQuery: e.target.value })}
          />
        </label>

        <div className="strategy-inline-row">
          <div className="strategy-field">
            <span className="strategy-label">{t('Trade-Zone Radius', 'Rayon de zone')}</span>
            <div className="strategy-segmented" role="group" aria-label={t('Trade-zone radius', 'Rayon')}>
              {([250, 500, 1000] as const).map((r) => (
                <button
                  key={r}
                  type="button"
                  aria-pressed={config.radiusMeters === r}
                  className={config.radiusMeters === r ? 'is-active' : ''}
                  onClick={() => onConfigChange({ radiusMeters: r })}
                >
                  {r >= 1000 ? '1 km' : `${r} m`}
                </button>
              ))}
            </div>
          </div>

          <div className="strategy-field">
            <span className="strategy-label">{t('Custom Store CSV', 'CSV Magasins')}</span>
            <div className="strategy-csv-row">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                onChange={(e) => {
                  void handleCsvUpload(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                className="strategy-secondary-btn"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload size={13} aria-hidden="true" />
                <span>
                  {config.customPins.length > 0
                    ? t(`${config.customPins.length} pins`, `${config.customPins.length} pts`)
                    : t('Upload CSV', 'Importer CSV')}
                </span>
              </button>
              {config.customPins.length > 0 && (
                <button
                  type="button"
                  className="strategy-icon-btn"
                  aria-label={t('Clear custom store pins', 'Effacer les points CSV')}
                  onClick={() => {
                    onConfigChange({ customPins: [] });
                    setCsvFeedback('');
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          </div>
        </div>

        {csvFeedback && <p className="strategy-note">{csvFeedback}</p>}

        <label className="strategy-checkbox">
          <input
            type="checkbox"
            checked={config.includeFloorReserve}
            onChange={(e) => onConfigChange({ includeFloorReserve: e.target.checked })}
          />
          <span>
            {t(
              'Reserve advisory budget for uncovered Retail Floor Activation Gaps',
              'Réserver un budget indicatif pour les écarts d’activation en magasin',
            )}
          </span>
        </label>

        <button
          type="button"
          className="strategy-primary-btn"
          disabled={loading}
          onClick={onEvaluate}
          data-testid="strategy-evaluate-btn"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
          <span>
            {loading
              ? t('Analyzing POIs & Inventory…', 'Analyse des POI et panneaux…')
              : t('Run POI Strategy', 'Calculer la stratégie POI')}
          </span>
        </button>
      </div>

      {error && (
        <div className="strategy-alert is-error" role="alert">
          <AlertTriangle size={14} aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {strategy && activeScenario && (
        <>
          <div className="strategy-section strategy-meter-card" data-testid="strategy-coverage-card">
            <div className="strategy-meter-head">
              <div>
                <span className="strategy-kicker">{activeScenario.name}</span>
                <strong className="strategy-big-metric">
                  {activeScenario.poisCovered} / {activeScenario.totalPois}{' '}
                  <small>{t('POIs covered', 'POI couverts')}</small>
                </strong>
              </div>
              <span className="strategy-pct-pill">{activeScenario.poiCoveragePct}%</span>
            </div>

            <div className="strategy-progress-track" aria-hidden="true">
              <div
                className="strategy-progress-fill"
                style={{ width: `${Math.min(100, Math.max(0, activeScenario.poiCoveragePct))}%` }}
              />
            </div>

            <div className="strategy-kpi-row">
              <div>
                <small>{t('OOH Media', 'Média OOH')}</small>
                <strong>{formatMoney(activeScenario.mediaSpend, activeScenario.currency, locale)}</strong>
              </div>
              <div>
                <small>{t('Floor Reserve', 'Réserve mag.')}</small>
                <strong>
                  {formatMoney(activeScenario.floorActivationReserve, activeScenario.currency, locale)}
                </strong>
              </div>
              <div>
                <small>{t('Intercept', 'Intercept')}</small>
                <strong>{activeScenario.modeledInterceptIndex}/100</strong>
              </div>
            </div>

            <div className="strategy-scenario-pills" role="group" aria-label={t('Scenario', 'Scénario')}>
              {strategy.scenarios.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  aria-pressed={activeScenario.id === sc.id}
                  className={activeScenario.id === sc.id ? 'is-active' : ''}
                  onClick={() => onConfigChange({ activeScenario: sc.id })}
                >
                  {sc.id === 'poi_proximity'
                    ? t('Shop-Lift', 'Proximité')
                    : sc.id === 'city_reach'
                      ? t('City Reach', 'Portée ville')
                      : t('Blended', 'Mixte')}
                </button>
              ))}
            </div>

            <div className="strategy-actions-row">
              <button
                type="button"
                className="strategy-secondary-btn"
                onClick={onOpenSandbox}
                data-testid="strategy-compare-btn"
              >
                <Scale size={13} aria-hidden="true" />
                <span>{t('Compare 3 Scenarios', 'Comparer 3 scénarios')}</span>
              </button>
              <button
                type="button"
                className="strategy-apply-btn"
                disabled={!canPlan || activeScenario.selectedFaceIds.length === 0}
                onClick={() => onApplyScenario(activeScenario.id)}
                data-testid="strategy-apply-btn"
              >
                <Layers size={13} aria-hidden="true" />
                <span>
                  {t(
                    `Apply ${activeScenario.faceCount} Faces`,
                    `Appliquer ${activeScenario.faceCount} faces`,
                  )}
                </span>
              </button>
            </div>

            <div className="strategy-export-row">
              <button
                type="button"
                className="strategy-link-btn"
                disabled={exporting !== null}
                onClick={() => onExport('pdf')}
                data-testid="strategy-export-pdf"
              >
                <FileText size={12} aria-hidden="true" />
                <span>{exporting === 'pdf' ? t('Exporting…', 'Export…') : t('Strategy PDF', 'PDF Stratégie')}</span>
              </button>
              <button
                type="button"
                className="strategy-link-btn"
                disabled={exporting !== null}
                onClick={() => onExport('csv')}
                data-testid="strategy-export-csv"
              >
                <FileSpreadsheet size={12} aria-hidden="true" />
                <span>{exporting === 'csv' ? t('Exporting…', 'Export…') : t('Export CSV', 'Exporter CSV')}</span>
              </button>
              <span className="strategy-provenance-tag">
                <Download size={11} aria-hidden="true" />
                {t('Modeled proximity · Not POS lift', 'Proximité modélisée · Hors ventes POS')}
              </span>
            </div>
          </div>

          <div className="strategy-section">
            <div className="strategy-label-row">
              <span className="strategy-label">
                {t(`Top Intercept Boards (${rankedFaces.length})`, `Panneaux d’interception (${rankedFaces.length})`)}
              </span>
            </div>
            {rankedFaces.length === 0 ? (
              <p className="strategy-note">
                {t(
                  `No listed partner faces sit within ${strategy.radiusMeters}m of these POIs yet. Try 1 km radius or review Floor Gaps below.`,
                  `Aucun panneau partenaire listé à ${strategy.radiusMeters} m. Essayez 1 km ou consultez les écarts ci-dessous.`,
                )}
              </p>
            ) : (
              <ul className="strategy-list">
                {rankedFaces.map((face, idx) => {
                  const inPlan = selectedFaceIds.has(face.faceId);
                  return (
                    <li
                      key={face.faceId}
                      className={`strategy-board-row${face.selectedInActiveScenario ? ' is-picked' : ''}`}
                    >
                      <button
                        type="button"
                        className="strategy-board-main"
                        onClick={() => {
                          onInspectSite(face.siteId);
                          onFlyToPoi(face.latitude, face.longitude, face.siteName);
                        }}
                      >
                        <div className="strategy-board-top">
                          <strong>
                            #{idx + 1} · {face.siteName}
                          </strong>
                          <span className="strategy-score-badge">{face.interceptScore}</span>
                        </div>
                        <small className="strategy-board-meta">
                          {face.siteCode} ({face.faceLabel}) ·{' '}
                          {face.flightCost !== null
                            ? formatMoney(face.flightCost, face.currency, locale)
                            : t('Quote required', 'Sur devis')}
                        </small>
                        <p className="strategy-board-rationale">{face.rationale}</p>
                      </button>
                      <button
                        type="button"
                        disabled={!canPlan}
                        className={`strategy-add-chip${inPlan ? ' is-in-plan' : ''}`}
                        onClick={() => onToggleFace(face.siteId, face.faceId)}
                      >
                        {inPlan ? <Check size={12} /> : <Plus size={12} />}
                        <span>{inPlan ? t('In plan', 'Ajouté') : t('Add', 'Ajouter')}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {floorGaps.length > 0 && (
            <div className="strategy-section">
              <div className="strategy-label-row">
                <span className="strategy-label is-warning">
                  {t(
                    `Retail Floor Activation Gaps (${floorGaps.length})`,
                    `Écarts d’activation magasin (${floorGaps.length})`,
                  )}
                </span>
                <span className="strategy-hint">{t('0 OOH in radius', '0 OOH dans le rayon')}</span>
              </div>
              <ul className="strategy-gap-list">
                {floorGaps.slice(0, 10).map((gap) => (
                  <li key={gap.id} className="strategy-gap-card">
                    <button
                      type="button"
                      className="strategy-gap-btn"
                      onClick={() => onFlyToPoi(gap.latitude, gap.longitude, gap.name)}
                    >
                      <MapPin size={13} aria-hidden="true" />
                      <div className="strategy-gap-info">
                        <strong>{gap.name}</strong>
                        <small>
                          {t(
                            `Advisory floor reserve: ${formatMoney(gap.recommendedFloorReserve, strategy.currency, locale)}`,
                            `Réserve indicative : ${formatMoney(gap.recommendedFloorReserve, strategy.currency, locale)}`,
                          )}
                        </small>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}
