'use client';

import {
  ArrowLeft,
  Check,
  Compass,
  Eye,
  Gauge,
  MapPin,
  Monitor,
  Plus,
  ShieldCheck,
  Sparkles,
  Sun,
  Timer,
} from 'lucide-react';
import type { PlanningStudyResult } from '@abonten/contracts/planning-study';
import type { AgencyDraftFace } from '../../lib/agency-draft';
import {
  applicableFaceCurrencies,
  estimateFaceCost,
  type PlanningAvailability,
  type PlanningWindow,
} from '../../lib/agency-planning';
import { displayNumber } from '../../lib/locale-format';
import { formatMoney } from '../../lib/number-format';
import { siteThumbUrl, type SiteDetail, type SiteFace } from '../../lib/sites-api';
import { prettyFormat } from '../sites/sites-ui';
import type { JourneyDaypart } from './JourneyModel';
import type { JourneyLocale, Translate } from './JourneyPanels';

function ScoreBar({
  label,
  value,
  suffix,
  tone,
}: {
  label: string;
  value: number | null | undefined;
  suffix: string;
  tone: 'demand' | 'view';
}) {
  const pct = value == null ? 0 : Math.max(0, Math.min(100, value));
  return (
    <div className="inspector-score-bar">
      <div className="inspector-score-head">
        <span>{label}</span>
        <strong>{value == null ? '—' : `${Math.round(value)}${suffix}`}</strong>
      </div>
      <div className="inspector-score-track" aria-hidden="true">
        <div
          className={`inspector-score-fill is-${tone}`}
          style={{ width: `${value == null ? 0 : pct}%` }}
        />
      </div>
    </div>
  );
}

export function BoardInspector({
  site,
  status,
  locale,
  t,
  window,
  currency,
  shortlist,
  availabilityFor,
  studyResult,
  daypart,
  recommendedFaceIds,
  canPlan,
  inCorridor,
  onBack,
  onToggleFace,
  onCenterStudy,
  onRunModels,
  onRetry,
}: {
  site?: SiteDetail;
  status: 'loading' | 'ready' | 'error';
  locale: JourneyLocale;
  t: Translate;
  window: PlanningWindow;
  currency: string;
  shortlist: AgencyDraftFace[];
  availabilityFor: (siteId: string, faceId: string) => PlanningAvailability;
  studyResult: PlanningStudyResult | null;
  daypart: JourneyDaypart;
  recommendedFaceIds: Set<string>;
  canPlan: boolean;
  inCorridor: boolean;
  onBack: () => void;
  onToggleFace: (site: SiteDetail, face: SiteFace, pricingCurrency: string) => void;
  onCenterStudy: () => void;
  onRunModels: () => void;
  onRetry: () => void;
}) {
  const num = (v: number, digits = 1) =>
    displayNumber(v, locale, { maximumFractionDigits: digits });

  const primaryAsset =
    site?.assets.find((a) => a.kind === 'close_up') ??
    site?.assets.find((a) => a.kind === 'wide') ??
    site?.assets.find((a) => a.kind === 'front') ??
    site?.assets[0];
  const thumb =
    site && primaryAsset
      ? siteThumbUrl({
          id: site.id,
          frontAssetId: primaryAsset.id,
          frontAssetRef: primaryAsset.storageRef,
        })
      : null;
  const heroSrc = thumb?.plain ?? null;

  return (
    <div className="board-inspector">
      <div className="board-inspector-top">
        <button type="button" className="inspector-back-btn" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          <span>{t('All boards', 'Tous les panneaux')}</span>
        </button>
        {site?.code && <span className="inspector-code">{site.code}</span>}
      </div>

      {status === 'loading' && (
        <p role="status" className="journey-muted p-4">
          {t('Loading board details…', 'Chargement du panneau…')}
        </p>
      )}

      {status === 'error' && (
        <div role="alert" className="journey-empty p-4">
          <p>{t('Board details could not be loaded.', 'Impossible de charger ce panneau.')}</p>
          <button type="button" className="journey-button" onClick={onRetry}>
            {t('Retry', 'Réessayer')}
          </button>
        </div>
      )}

      {status === 'ready' && site && (
        <div className="board-inspector-body">
          {heroSrc ? (
            <div className="inspector-hero">
              <img src={heroSrc} alt={site.name} />
              <div className="inspector-hero-badges">
                {site.isDemo ? (
                  <span className="buyer-badge is-muted">{t('Demo sample', 'Exemple démo')}</span>
                ) : site.isResearchReference ? (
                  <span className="buyer-badge is-muted">{t('Research ref', 'Réf. recherche')}</span>
                ) : (
                  <span className="buyer-badge is-partner">
                    <ShieldCheck size={12} aria-hidden="true" />
                    {t('Listed partner board', 'Panneau partenaire')}
                  </span>
                )}
                <span className="buyer-badge is-dark">{prettyFormat(site.format, locale)}</span>
              </div>
            </div>
          ) : (
            <div className="inspector-hero-empty">
              <Monitor size={24} aria-hidden="true" />
              <div className="inspector-hero-badges">
                {site.isDemo ? (
                  <span className="buyer-badge is-muted">{t('Demo sample', 'Exemple démo')}</span>
                ) : site.isResearchReference ? (
                  <span className="buyer-badge is-muted">{t('Research ref', 'Réf. recherche')}</span>
                ) : (
                  <span className="buyer-badge is-partner">
                    <ShieldCheck size={12} aria-hidden="true" />
                    {t('Listed partner board', 'Panneau partenaire')}
                  </span>
                )}
                <span className="buyer-badge is-dark">{prettyFormat(site.format, locale)}</span>
              </div>
            </div>
          )}

          <div className="inspector-header">
            <h3>{site.name}</h3>
            <p className="inspector-location">
              <MapPin size={13} aria-hidden="true" />
              {[site.address, site.city, site.country].filter(Boolean).join(', ')}
            </p>
            <div className="inspector-spec-pills">
              {site.width && site.height && (
                <span>
                  {site.width} × {site.height} {site.units || 'm'}
                </span>
              )}
              {site.illuminationType && (
                <span>
                  <Sun size={11} aria-hidden="true" />
                  {site.illuminationType.replaceAll('_', ' ')}
                  {site.illuminationHours ? ` · ${site.illuminationHours}` : ''}
                </span>
              )}
              {site.permitRef && <span>{t('Permit', 'Permis')} · {site.permitRef}</span>}
            </div>
          </div>

          {!inCorridor && (
            <div className="inspector-corridor-banner">
              <p>
                {t(
                  'This board is outside the active study corridor.',
                  'Ce panneau est hors du corridor d’étude actif.',
                )}
              </p>
              <button type="button" className="journey-button" onClick={onCenterStudy}>
                {t('Center study here', 'Centrer l’étude ici')}
              </button>
            </div>
          )}

          <div className="inspector-faces-header">
            <h4>
              {t(
                `Compare faces (${site.faces.length})`,
                `Comparer les faces (${site.faces.length})`,
              )}
            </h4>
            {!studyResult && inCorridor && (
              <button type="button" className="journey-text-button text-primary" onClick={onRunModels}>
                {t('Run Abonten Score →', 'Calculer Abonten Score →')}
              </button>
            )}
          </div>

          <div className="inspector-face-list">
            {[...site.faces]
              .sort((a, b) => a.faceLabel.localeCompare(b.faceLabel))
              .map((face) => {
              const inPlan = shortlist.some((item) => item.faceId === face.id);
              const recommended = recommendedFaceIds.has(face.id);
              const availability = availabilityFor(site.id, face.id);
              const currencies = applicableFaceCurrencies(site, face, window);
              const activeCurrency =
                currencies.includes(currency) || currencies.length !== 1
                  ? currency
                  : currencies[0];
              const estimate = estimateFaceCost(site, face, window, activeCurrency, availability);
              const studyFace = studyResult?.faces.find((f) => f.faceId === face.id);
              const period = studyFace?.periods.find((p) => p.daypartId === daypart);
              const hasProfile = Boolean(face.planningProfile);

              return (
                <article
                  key={face.id}
                  className={`inspector-face-card${inPlan ? ' is-in-plan' : ''}${recommended ? ' is-recommended' : ''}`}
                >
                  <div className="inspector-face-head">
                    <div>
                      <div className="inspector-face-title">
                        <strong>
                          {t('Face', 'Face')} {face.faceLabel}
                        </strong>
                        {recommended && (
                          <span className="buyer-badge is-gold">
                            <Sparkles size={11} aria-hidden="true" />
                            {t('ACS Recommended', 'Recommandé ACS')}
                          </span>
                        )}
                      </div>
                      <small className="inspector-face-dims">
                        {face.width} × {face.height} {face.units}
                        {face.pixelWidth && face.pixelHeight
                          ? ` · ${face.pixelWidth}×${face.pixelHeight}px`
                          : ''}
                        {face.spotLengthSeconds && face.loopLengthSeconds && face.spotsPerLoop
                          ? ` · ${face.spotLengthSeconds}s / ${face.loopLengthSeconds}s (${face.spotsPerLoop} ${t('slots', 'slots')})`
                          : ''}
                      </small>
                    </div>
                    <div className="inspector-face-price">
                      {estimate.status === 'ready' &&
                        estimate.rateTier === 'agency_negotiated' &&
                        (estimate.savingsAmount ?? 0) > 0 &&
                        estimate.rackAmount && (
                          <div className="flex flex-wrap items-center justify-end gap-1.5 text-[11px]">
                            <span className="line-through text-muted">
                              {formatMoney(estimate.rackAmount, estimate.currency, locale)}
                            </span>
                            <span className="rounded-full border border-success/40 bg-success/15 px-1.5 py-0.5 text-[10px] font-bold text-success">
                              {t(
                                `Agency Rate · -${estimate.savingsPct ?? 0}%`,
                                `Tarif agence · -${estimate.savingsPct ?? 0}%`,
                              )}
                            </span>
                          </div>
                        )}
                      <strong>
                        {estimate.status === 'ready'
                          ? formatMoney(estimate.amount, estimate.currency, locale)
                          : t('Quote needed', 'Sur devis')}
                      </strong>
                      {estimate.status === 'ready' && (
                        <small className="inspector-rate-basis">
                          {formatMoney(estimate.unitRate, estimate.currency, locale)}/
                          {estimate.basis === 'perDay' ? t('d', 'j') : t('wk', 'sem.')} ×{' '}
                          {num(estimate.quantity, 0)}
                          {estimate.rateTier === 'agency_negotiated'
                            ? ` · ${t('Negotiated', 'Négocié')}`
                            : ` · ${t('Rack', 'Tarif public')}`}
                        </small>
                      )}
                      <small className={`availability-dot is-${availability.status}`}>
                        {availability.status === 'available'
                          ? t('Available', 'Disponible')
                          : availability.status === 'unavailable'
                            ? t('Unavailable', 'Indisponible')
                            : t('Check dates', 'À vérifier')}
                      </small>
                    </div>
                  </div>

                  {period ? (
                    <div className="inspector-scores">
                      <ScoreBar
                        label={t('Directional Demand', 'Demande directionnelle')}
                        value={period.directionalDemand}
                        suffix=" / 100"
                        tone="demand"
                      />
                      <ScoreBar
                        label={t('Viewability Fit', 'Visibilité')}
                        value={period.viewabilityFit}
                        suffix="%"
                        tone="view"
                      />
                      <div className="inspector-telemetry">
                        {period.timeInViewSeconds != null && (
                          <span>
                            <Timer size={12} aria-hidden="true" />
                            {num(period.timeInViewSeconds)} s
                          </span>
                        )}
                        {period.visibleDistanceMetres != null && (
                          <span>
                            <Eye size={12} aria-hidden="true" />
                            {num(period.visibleDistanceMetres, 0)} m
                          </span>
                        )}
                        {period.speedKph != null && (
                          <span>
                            <Gauge size={12} aria-hidden="true" />
                            {num(period.speedKph, 0)} km/h
                          </span>
                        )}
                        {face.planningProfile?.facingDeg !== undefined && (
                          <span>
                            <Compass size={12} aria-hidden="true" />
                            {face.planningProfile.facingDeg}°
                          </span>
                        )}
                      </div>
                      {period.viewabilityFit === null && !hasProfile && (
                        <p className="inspector-missing-note">
                          {t(
                            'Viewing details not yet saved by partner — Viewability Fit and reach unavailable for this face.',
                            'Conditions de visibilité non renseignées par le partenaire.',
                          )}
                        </p>
                      )}
                      {period.viewabilityFit === 0 && period.unavailableReasons.length > 0 && (
                        <p className="inspector-missing-note">{period.unavailableReasons[0]}</p>
                      )}
                    </div>
                  ) : (
                    <div className="inspector-pre-score">
                      {hasProfile ? (
                        <span className="buyer-badge is-ready">
                          <Check size={11} aria-hidden="true" />
                          {t('Ready for Abonten Score', 'Prêt pour Abonten Score')}
                        </span>
                      ) : (
                        <span className="buyer-badge is-warn">
                          {t('Viewing details needed for score', 'Visibilité requise pour le score')}
                        </span>
                      )}
                    </div>
                  )}

                  <button
                    type="button"
                    className={inPlan ? 'journey-button journey-wide' : 'journey-primary journey-wide'}
                    disabled={
                      !canPlan ||
                      (!inPlan &&
                        (!face.bookable || availability.status === 'unavailable'))
                    }
                    onClick={() => onToggleFace(site, face, activeCurrency)}
                  >
                    {inPlan ? (
                      <>
                        <Check size={15} aria-hidden="true" />
                        {t('In your plan (Remove)', 'Dans le plan (Retirer)')}
                      </>
                    ) : (
                      <>
                        <Plus size={15} aria-hidden="true" />
                        {t(`Add Face ${face.faceLabel} to plan`, `Ajouter Face ${face.faceLabel}`)}
                      </>
                    )}
                  </button>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
