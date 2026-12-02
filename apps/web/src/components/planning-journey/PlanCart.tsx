'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  CheckCircle2,
  Download,
  MapPin,
  Minus,
  Plus,
  Save,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import type { PlanningModelControls } from '@abonten/contracts/planning-draft';
import type { PlanningStudyResult } from '@abonten/contracts/planning-study';
import type { AgencyDraft } from '../../lib/agency-draft';
import { planningDays, planningLastDay } from '../../lib/agency-planning';
import { displayNumber } from '../../lib/locale-format';
import { formatMoney, parseAmount } from '../../lib/number-format';
import { prettyFormat } from '../sites/sites-ui';
import type { JourneyFaceFacts, JourneyLocale, Translate } from './JourneyPanels';

function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function PlanCart({
  locale,
  t,
  draft,
  shortlist,
  budgetSummary,
  studyResult,
  inCorridorFaceIds,
  modelControls,
  threshold,
  canPlan,
  onSelectSite,
  onRemoveFace,
  onUpdateDigitalSpots,
  onCenterOnSite,
  onSave,
  onSaveAlternative,
  onCompare,
}: {
  locale: JourneyLocale;
  t: Translate;
  draft: AgencyDraft;
  shortlist: JourneyFaceFacts[];
  budgetSummary: {
    totals: Record<string, number>;
    fit: 'within' | 'over' | 'unknown';
    selectedCount: number;
    unpricedCount: number;
    uncheckedCount: number;
  };
  studyResult: PlanningStudyResult | null;
  inCorridorFaceIds: Set<string>;
  modelControls: PlanningModelControls;
  threshold: string;
  canPlan: boolean;
  onSelectSite: (siteId: string, faceId: string) => void;
  onRemoveFace: (faceId: string) => void;
  onUpdateDigitalSpots: (faceId: string, spots: number) => void;
  onCenterOnSite: (latitude: number, longitude: number) => void;
  onSave: () => void;
  onSaveAlternative: () => void;
  onCompare: () => void;
}) {
  const [handoffOpen, setHandoffOpen] = useState(false);
  const budgetAmount = parseAmount(draft.budget);
  const sameCurrencyTotal = budgetSummary.totals[draft.currency] ?? 0;
  const knownBudget = budgetAmount !== null && budgetAmount > 0;
  const fitKnown = budgetSummary.fit !== 'unknown' && knownBudget;
  const utilizationPct =
    fitKnown && budgetAmount ? Math.min(100, (sameCurrencyTotal / budgetAmount) * 100) : 0;
  const remaining = fitKnown && budgetAmount ? budgetAmount - sameCurrencyTotal : null;

  const baseAudience =
    studyResult?.audience.status !== 'unavailable'
      ? studyResult?.audience.scenarios.find((s) => s.id === 'base')
      : undefined;
  const num = (v: number, digits = 0) =>
    displayNumber(v, locale, { maximumFractionDigits: digits });

  const bookableItems = shortlist.filter(
    (item) =>
      item.site &&
      item.face &&
      !item.site.isDemo &&
      !item.site.isResearchReference &&
      item.availability.status === 'available' &&
      item.estimate?.status === 'ready',
  );
  const nonBookableItems = shortlist.filter((item) => !bookableItems.includes(item));

  function exportCsv() {
    const lastDay = planningLastDay(draft.window.endDate);
    const days = planningDays(draft.window);
    const headers = [
      'Site Code',
      'Board Name',
      'City',
      'Country',
      'Catalog Type',
      'Face',
      'Format',
      'Dimensions',
      'Digital Resolution',
      'Planned Plays / Loop',
      'Flight First Day',
      'Flight Last Day (Inclusive)',
      'Flight Days',
      'Estimated Flight Cost',
      'Currency',
      'Availability',
      'Modeled OTS Plan Status',
    ];
    const rows = shortlist.map((item) => {
      const spots =
        item.site?.format === 'digital_led'
          ? (modelControls.digitalAllocations?.find((a) => a.faceId === item.ref.faceId)
              ?.advertiserSpotsPerLoop ?? 1)
          : '';
      return [
        item.site?.code ?? '',
        item.site?.name ?? '',
        item.site?.city ?? '',
        item.site?.country ?? '',
        item.site?.isDemo ? 'Demo Sample' : item.site?.isResearchReference ? 'Research Reference' : 'Partner Listed',
        item.face?.faceLabel ?? '',
        item.site?.format ?? '',
        item.face ? `${item.face.width}x${item.face.height}${item.face.units}` : '',
        item.face?.pixelWidth && item.face?.pixelHeight
          ? `${item.face.pixelWidth}x${item.face.pixelHeight}`
          : '',
        spots,
        draft.window.startDate,
        lastDay,
        days ?? '',
        item.estimate?.status === 'ready' ? item.estimate.amount : '',
        item.estimate?.status === 'ready' ? item.estimate.currency : '',
        item.availability.status,
        baseAudience
          ? `Modeled OTS (uncalibrated forecast): ${Math.round(baseAudience.modeledOtsImpressions)}`
          : 'Unassessed',
      ];
    });
    const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `abonten-plan-${draft.window.startDate}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="plan-cart">
      <section className="plan-budget-card" aria-label={t('Budget summary', 'Résumé budgétaire')}>
        <div className="plan-budget-top">
          <div>
            <span className="plan-budget-label">{t('Estimated flight cost', 'Coût estimé')}</span>
            <strong className="plan-budget-total">
              {Object.keys(budgetSummary.totals).length
                ? Object.entries(budgetSummary.totals)
                    .map(([cur, val]) => formatMoney(val, cur, locale))
                    .join(' + ')
                : formatMoney(0, draft.currency, locale)}
            </strong>
          </div>
          {knownBudget && (
            <div className="plan-budget-cap">
              <span>{t('Media budget', 'Budget média')}</span>
              <strong>{formatMoney(budgetAmount!, draft.currency, locale)}</strong>
            </div>
          )}
        </div>

        <div
          className={`plan-budget-bar${!fitKnown ? ' is-indeterminate' : budgetSummary.fit === 'over' ? ' is-over' : ' is-within'}`}
          role="progressbar"
          aria-valuenow={fitKnown ? Math.round(utilizationPct) : undefined}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          {fitKnown && <div style={{ width: `${utilizationPct}%` }} />}
        </div>

        <p className="plan-budget-note">
          {shortlist.length === 0
            ? t('Add faces from Inventory or apply an ACS recommendation.', 'Ajoutez des faces depuis l’inventaire ou appliquez une recommandation ACS.')
            : fitKnown
              ? budgetSummary.fit === 'over'
                ? t(
                    `Over budget by ${formatMoney(Math.abs(remaining!), draft.currency, locale)}.`,
                    `Dépassement de ${formatMoney(Math.abs(remaining!), draft.currency, locale)}.`,
                  )
                : t(
                    `${formatMoney(remaining!, draft.currency, locale)} remaining within budget.`,
                    `${formatMoney(remaining!, draft.currency, locale)} restant sur le budget.`,
                  )
              : t(
                  'Estimate incomplete — demo, research, unpriced, or unchecked faces cannot confirm budget fit.',
                  'Estimation incomplète — certaines faces ne permettent pas de confirmer le budget.',
                )}
        </p>

        {baseAudience && shortlist.length > 0 && (
          <div className="plan-audience-wrap">
            {(shortlist.some((item) => !inCorridorFaceIds.has(item.ref.faceId)) ||
              studyResult?.audience.status === 'partial') && (
              <p className="plan-audience-scope">
                <AlertTriangle size={12} aria-hidden="true" />
                {t(
                  `Forecast covers ${shortlist.filter((item) => inCorridorFaceIds.has(item.ref.faceId)).length} of ${shortlist.length} selected faces (active corridor only).`,
                  `La prévision couvre ${shortlist.filter((item) => inCorridorFaceIds.has(item.ref.faceId)).length} des ${shortlist.length} faces (corridor actif uniquement).`,
                )}
              </p>
            )}
            <div className="plan-audience-strip">
              <div>
                <span>{t('1+ Reach', 'Portée 1+')}</span>
                <strong>{num(baseAudience.reach1Plus)}</strong>
              </div>
              <div>
                <span>{threshold}+ {t('Reach', 'Portée')}</span>
                <strong>{num(baseAudience.reachNPlus)}</strong>
              </div>
              <div>
                <span>{t('Avg Freq', 'Fréq. moy.')}</span>
                <strong>
                  {baseAudience.averageOtsFrequency != null
                    ? `${displayNumber(baseAudience.averageOtsFrequency, locale, { maximumFractionDigits: 1 })}×`
                    : '—'}
                </strong>
              </div>
            </div>
          </div>
        )}
      </section>

      {shortlist.length === 0 ? (
        <div className="plan-empty">
          <p>{t('Your media plan is empty.', 'Votre plan média est vide.')}</p>
          <small>
            {t(
              'Select faces on the map, add them from Inventory, or run Abonten Models to generate an ACS recommended mix.',
              'Sélectionnez des faces sur la carte ou lancez les modèles Abonten pour obtenir un mix recommandé.',
            )}
          </small>
        </div>
      ) : (
        <ul className="plan-face-list">
          {shortlist.map((item) => {
            const site = item.site;
            const face = item.face;
            const isDigital = site?.format === 'digital_led' && Boolean(face?.spotsPerLoop);
            const spots =
              modelControls.digitalAllocations?.find((a) => a.faceId === item.ref.faceId)
                ?.advertiserSpotsPerLoop ?? 1;
            const outsideCorridor = !inCorridorFaceIds.has(item.ref.faceId);
            const studyFace = studyResult?.faces.find((f) => f.faceId === item.ref.faceId);
            const hasProfile = Boolean(face?.planningProfile);

            return (
              <li key={item.ref.faceId} className="plan-face-item">
                <div className="plan-face-head">
                  <button
                    type="button"
                    className="plan-face-name"
                    onClick={() => onSelectSite(item.ref.siteId, item.ref.faceId)}
                  >
                    <strong>
                      {site?.name ?? t('Loading board…', 'Chargement…')} ·{' '}
                      {t('Face', 'Face')} {face?.faceLabel ?? '—'}
                    </strong>
                    <small>
                      {site ? prettyFormat(site.format, locale) : ''}
                      {face ? ` · ${face.width}×${face.height}${face.units}` : ''}
                      {site?.city ? ` · ${site.city}` : ''}
                    </small>
                  </button>
                  <button
                    type="button"
                    className="journey-icon"
                    aria-label={t('Remove face', 'Retirer la face')}
                    onClick={() => onRemoveFace(item.ref.faceId)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>

                <div className="plan-face-meta">
                  <strong className="plan-face-cost">
                    {item.estimate?.status === 'ready'
                      ? formatMoney(item.estimate.amount, item.estimate.currency, locale)
                      : t('Price unconfirmed', 'Prix non confirmé')}
                  </strong>
                  <span className={`availability-dot is-${item.availability.status}`}>
                    {item.availability.status === 'available'
                      ? t('Available', 'Disponible')
                      : item.availability.status === 'unavailable'
                        ? t('Unavailable', 'Indisponible')
                        : t('Unchecked', 'À vérifier')}
                  </span>
                  {site?.isDemo && <span className="buyer-badge is-muted">{t('Demo', 'Démo')}</span>}
                  {site?.isResearchReference && (
                    <span className="buyer-badge is-muted">{t('Research', 'Recherche')}</span>
                  )}
                  {!hasProfile && face && (
                    <span className="buyer-badge is-warn">
                      {t('No viewing profile', 'Visibilité manquante')}
                    </span>
                  )}
                </div>

                {isDigital && face?.spotsPerLoop && (
                  <div className="plan-digital-control">
                    <div>
                      <span>{t('Spots per loop', 'Passages par boucle')}</span>
                      <small>
                        {face.spotLengthSeconds}s {t('spots', 'spots')} · {face.loopLengthSeconds}s{' '}
                        {t('loop', 'boucle')} ({t('max', 'max')} {face.spotsPerLoop})
                        {spots > 1 ? ` · ${t('Quote required for extra spots', 'Devis requis')}` : ''}
                      </small>
                    </div>
                    <div className="stepper-group">
                      <button
                        type="button"
                        aria-label={t('Decrease spots per loop', 'Réduire les passages')}
                        disabled={spots <= 1}
                        onClick={() => onUpdateDigitalSpots(item.ref.faceId, Math.max(1, spots - 1))}
                      >
                        <Minus size={13} />
                      </button>
                      <span>{spots}</span>
                      <button
                        type="button"
                        aria-label={t('Increase spots per loop', 'Augmenter les passages')}
                        disabled={spots >= face.spotsPerLoop}
                        onClick={() =>
                          onUpdateDigitalSpots(
                            item.ref.faceId,
                            Math.min(face.spotsPerLoop!, spots + 1),
                          )
                        }
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>
                )}

                {outsideCorridor && site && (
                  <div className="plan-outside-corridor">
                    <span>
                      <MapPin size={12} aria-hidden="true" />
                      {t('Outside active study corridor', 'Hors corridor d’étude actif')}
                    </span>
                    <button
                      type="button"
                      className="journey-text-button text-primary"
                      onClick={() => onCenterOnSite(site.latitude, site.longitude)}
                    >
                      {t('Analyze corridor', 'Analyser ce corridor')}
                    </button>
                  </div>
                )}

                {studyFace && studyFace.periods[0]?.directionalDemand != null && (
                  <div className="plan-face-scores">
                    <span>
                      {t('Demand', 'Demande')} {Math.round(studyFace.periods[0].directionalDemand)}/100
                    </span>
                    <span>
                      {t('Fit', 'Visibilité')}{' '}
                      {studyFace.periods[0].viewabilityFit != null
                        ? `${Math.round(studyFace.periods[0].viewabilityFit)}%`
                        : '—'}
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <div className="plan-actions">
        <div className="plan-actions-row">
          <button
            type="button"
            className="journey-button"
            disabled={!canPlan}
            onClick={onSave}
          >
            <Save size={14} aria-hidden="true" />
            {t('Save plan', 'Enregistrer')}
          </button>
          <button
            type="button"
            className="journey-button"
            disabled={!canPlan}
            onClick={onSaveAlternative}
          >
            {t('Save variant', 'Variante')}
          </button>
        </div>
        <div className="plan-actions-row">
          <button type="button" className="journey-button" onClick={onCompare}>
            <ArrowLeftRight size={14} aria-hidden="true" />
            {t('Compare plans', 'Comparer')}
          </button>
          <button
            type="button"
            className="journey-button"
            disabled={shortlist.length === 0}
            onClick={exportCsv}
          >
            <Download size={14} aria-hidden="true" />
            {t('Export CSV', 'Exporter CSV')}
          </button>
        </div>
        <button
          type="button"
          className="journey-primary journey-wide"
          disabled={shortlist.length === 0}
          onClick={() => setHandoffOpen(true)}
        >
          <Send size={15} aria-hidden="true" />
          {t('Review & Export Schedule', 'Vérifier et exporter le calendrier')}
        </button>
      </div>

      {handoffOpen && (
        <div className="buyer-modal-backdrop" role="dialog" aria-modal="true" aria-label={t('Booking schedule review', 'Vérification du calendrier')}>
          <div className="buyer-modal">
            <header className="buyer-modal-head">
              <h3>{t('Booking schedule review', 'Vérification du calendrier de réservation')}</h3>
              <button
                type="button"
                className="journey-icon"
                aria-label={t('Close', 'Fermer')}
                onClick={() => setHandoffOpen(false)}
              >
                <X size={18} />
              </button>
            </header>
            <div className="buyer-modal-body space-y-4">
              <div className="handoff-summary-grid">
                <div>
                  <span>{t('Flight window', 'Période')}</span>
                  <strong>
                    {draft.window.startDate} → {planningLastDay(draft.window.endDate)} (
                    {planningDays(draft.window)}d)
                  </strong>
                </div>
                <div>
                  <span>{t('Bookable partner faces', 'Faces partenaires réservables')}</span>
                  <strong>
                    {bookableItems.length} / {shortlist.length}
                  </strong>
                </div>
              </div>

              {bookableItems.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-success flex items-center gap-1.5">
                    <CheckCircle2 size={14} />
                    {t('Ready for booking quote', 'Prêtes pour devis')}
                  </h4>
                  <ul className="handoff-list">
                    {bookableItems.map((item) => (
                      <li key={item.ref.faceId}>
                        <span>
                          {item.site?.name} · Face {item.face?.faceLabel}
                        </span>
                        <strong>
                          {item.estimate?.status === 'ready'
                            ? formatMoney(item.estimate.amount, item.estimate.currency, locale)
                            : '—'}
                        </strong>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {nonBookableItems.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wide text-warning flex items-center gap-1.5">
                    <AlertTriangle size={14} />
                    {t('Excluded from direct booking', 'Exclues de la réservation directe')}
                  </h4>
                  <ul className="handoff-list">
                    {nonBookableItems.map((item) => (
                      <li key={item.ref.faceId}>
                        <span>
                          {item.site?.name ?? item.ref.siteId} · Face {item.face?.faceLabel ?? '—'}
                        </span>
                        <small className="text-muted">
                          {item.site?.isDemo
                            ? t('Demo sample', 'Démo')
                            : item.site?.isResearchReference
                              ? t('Research ref', 'Réf. recherche')
                              : t('Rate or availability unconfirmed', 'Tarif ou disponibilité à confirmer')}
                        </small>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <p className="text-xs text-muted">
                {t(
                  'Indicative flight estimates and modeled forecasts do not reserve inventory. Save this plan and export the schedule to initiate partner booking confirmation.',
                  'Les estimations et prévisions ne réservent pas l’inventaire. Enregistrez ce plan et exportez le calendrier pour confirmer auprès des partenaires.',
                )}
              </p>
            </div>
            <footer className="buyer-modal-foot">
              <button type="button" className="journey-button" onClick={exportCsv}>
                <Download size={14} />
                {t('Export schedule CSV', 'Exporter CSV')}
              </button>
              <button
                type="button"
                className="journey-primary"
                onClick={() => {
                  setHandoffOpen(false);
                  onSave();
                }}
              >
                <Save size={14} />
                {t('Save Plan', 'Enregistrer le plan')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
