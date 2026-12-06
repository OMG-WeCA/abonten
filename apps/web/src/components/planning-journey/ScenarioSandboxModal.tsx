'use client';

import { Check, FileSpreadsheet, FileText, Layers, Map as MapIcon, Sliders, X } from 'lucide-react';
import type { PoiStrategyResponse, StrategyScenarioId } from '@abonten/contracts/poi-strategy';
import { formatMoney } from '../../lib/number-format';

export function ScenarioSandboxModal({
  locale,
  strategy,
  poiWeight,
  onPoiWeightChange,
  onPreviewScenario,
  onApplyScenario,
  onExport,
  exporting,
  canPlan,
  onClose,
}: {
  locale: 'en' | 'fr';
  strategy: PoiStrategyResponse;
  poiWeight: number;
  onPoiWeightChange: (nextWeight: number) => void;
  onPreviewScenario: (scenarioId: StrategyScenarioId) => void;
  onApplyScenario: (scenarioId: StrategyScenarioId) => void;
  onExport: (format: 'pdf' | 'csv') => void;
  exporting: 'pdf' | 'csv' | null;
  canPlan: boolean;
  onClose: () => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const weightPct = Math.round((poiWeight > 1 ? poiWeight : poiWeight * 100));

  return (
    <div
      className="buyer-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('Strategy Scenario Sandbox', 'Simulateur de scénarios stratégiques')}
      data-testid="scenario-sandbox-modal"
    >
      <div className="buyer-modal buyer-modal--wide strategy-sandbox-modal">
        <header className="buyer-modal-head">
          <div>
            <h3>{t('Strategy Scenario Sandbox', 'Simulateur de scénarios stratégiques')}</h3>
            <p className="strategy-modal-sub">
              {t(
                `Comparing 3 budget allocations across ${strategy.city || strategy.country} (${strategy.radiusMeters}m trade zone · ${formatMoney(strategy.budget, strategy.currency, locale)})`,
                `Comparaison de 3 répartitions budgétaires à ${strategy.city || strategy.country} (rayon ${strategy.radiusMeters} m · ${formatMoney(strategy.budget, strategy.currency, locale)})`,
              )}
            </p>
          </div>
          <div className="strategy-modal-head-actions">
            <button
              type="button"
              className="journey-button"
              disabled={exporting !== null}
              onClick={() => onExport('pdf')}
            >
              <FileText size={14} aria-hidden="true" />
              <span>{t('Export PDF', 'Exporter PDF')}</span>
            </button>
            <button
              type="button"
              className="journey-button"
              disabled={exporting !== null}
              onClick={() => onExport('csv')}
            >
              <FileSpreadsheet size={14} aria-hidden="true" />
              <span>{t('CSV', 'CSV')}</span>
            </button>
            <button
              type="button"
              className="journey-icon"
              aria-label={t('Close scenario sandbox', 'Fermer le simulateur')}
              onClick={onClose}
            >
              <X size={18} />
            </button>
          </div>
        </header>

        <div className="buyer-modal-body strategy-sandbox-body">
          <div className="strategy-weight-bar">
            <div className="strategy-weight-label">
              <Sliders size={14} aria-hidden="true" />
              <strong>
                {t(
                  `Blended Trade-Off Weight: ${weightPct}% Shop-Lift / ${100 - weightPct}% Broad City Reach`,
                  `Pondération mixte : ${weightPct}% Proximité / ${100 - weightPct}% Portée ville`,
                )}
              </strong>
            </div>
            <input
              type="range"
              min={15}
              max={85}
              step={5}
              value={weightPct}
              aria-label={t('Shop-Lift versus Broad City Reach weight', 'Pondération proximité vs portée')}
              onChange={(e) => onPoiWeightChange(Number(e.target.value) / 100)}
            />
          </div>

          <div className="strategy-scenario-grid">
            {strategy.scenarios.map((sc) => {
              const isActive = sc.id === strategy.activeScenarioId;
              const mediaPct =
                strategy.budget > 0 ? Math.min(100, Math.round((sc.mediaSpend / strategy.budget) * 100)) : 0;
              const reservePct =
                strategy.budget > 0
                  ? Math.min(100 - mediaPct, Math.round((sc.floorActivationReserve / strategy.budget) * 100))
                  : 0;

              return (
                <article
                  key={sc.id}
                  className={`strategy-scenario-card${isActive ? ' is-active' : ''}`}
                  data-testid={`scenario-card-${sc.id}`}
                >
                  <div className="strategy-scenario-card-head">
                    <span className="strategy-badge">{sc.badge}</span>
                    {isActive && (
                      <span className="strategy-active-pill">
                        <Check size={11} aria-hidden="true" />
                        {t('On Map', 'Sur carte')}
                      </span>
                    )}
                  </div>
                  <h4>{sc.name}</h4>
                  <p className="strategy-scenario-desc">{sc.description}</p>

                  <dl className="strategy-scenario-stats">
                    <div>
                      <dt>{t('Target POIs Covered', 'POI couverts')}</dt>
                      <dd>
                        <strong>
                          {sc.poisCovered} / {sc.totalPois}
                        </strong>{' '}
                        ({sc.poiCoveragePct}%)
                      </dd>
                    </div>
                    <div>
                      <dt>{t('Bookable OOH Faces', 'Faces réservables')}</dt>
                      <dd>
                        <strong>{sc.faceCount}</strong>
                      </dd>
                    </div>
                    <div>
                      <dt>{t('Bookable OOH Media', 'Média OOH')}</dt>
                      <dd>{formatMoney(sc.mediaSpend, sc.currency, locale)}</dd>
                    </div>
                    <div>
                      <dt>{t('Advisory Floor Reserve', 'Réserve magasin (indicatif)')}</dt>
                      <dd>
                        {formatMoney(sc.floorActivationReserve, sc.currency, locale)}{' '}
                        <small>({sc.uncoveredGapCount} {t('gaps', 'écarts')})</small>
                      </dd>
                    </div>
                    <div>
                      <dt>{t('Modeled Intercept Index', 'Indice d’interception')}</dt>
                      <dd>
                        <strong>{sc.modeledInterceptIndex}</strong> / 100
                      </dd>
                    </div>
                    <div>
                      <dt>{t('Corridor Reach Index', 'Indice de portée')}</dt>
                      <dd>
                        <strong>{sc.corridorReachIndex}</strong> / 100
                      </dd>
                    </div>
                  </dl>

                  <div className="strategy-split-bar" title={t('OOH Media vs Advisory Floor Reserve', 'Média OOH vs Réserve magasin')}>
                    <span className="is-media" style={{ width: `${mediaPct}%` }} />
                    <span className="is-reserve" style={{ width: `${reservePct}%` }} />
                  </div>
                  <div className="strategy-split-legend">
                    <span>{t(`OOH ${mediaPct}%`, `OOH ${mediaPct}%`)}</span>
                    <span>{t(`Reserve ${reservePct}%`, `Réserve ${reservePct}%`)}</span>
                    <span>
                      {t('Rem.', 'Reste')}: {formatMoney(sc.budgetRemaining, sc.currency, locale)}
                    </span>
                  </div>

                  {(sc.excludedUnavailableCount > 0 || sc.excludedUnpricedCount > 0) && (
                    <p className="strategy-excluded-note">
                      {t(
                        `Excluded: ${sc.excludedUnavailableCount} booked/blacked-out, ${sc.excludedUnpricedCount} unpriced`,
                        `Exclus : ${sc.excludedUnavailableCount} indisponibles, ${sc.excludedUnpricedCount} sans tarif`,
                      )}
                    </p>
                  )}

                  <div className="strategy-scenario-card-actions">
                    <button
                      type="button"
                      className="journey-button"
                      onClick={() => {
                        onPreviewScenario(sc.id);
                        onClose();
                      }}
                    >
                      <MapIcon size={13} aria-hidden="true" />
                      <span>{t('Preview', 'Aperçu')}</span>
                    </button>
                    <button
                      type="button"
                      className="journey-primary"
                      disabled={!canPlan || sc.selectedFaceIds.length === 0}
                      onClick={() => {
                        onApplyScenario(sc.id);
                        onClose();
                      }}
                    >
                      <Layers size={13} aria-hidden="true" />
                      <span>{t('Apply to Plan', 'Appliquer au plan')}</span>
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          <p className="strategy-honesty-footer">{strategy.provenance.honestyDisclosure}</p>
        </div>
      </div>
    </div>
  );
}
