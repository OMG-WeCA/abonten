'use client';

import { Calendar, DollarSign, MapPin, SlidersHorizontal, Target, Users } from 'lucide-react';
import type { AgencyDraft } from '../../lib/agency-draft';
import { planningDays, planningLastDay } from '../../lib/agency-planning';
import { marketLabel } from '../../lib/markets';
import { formatMoney, parseAmount } from '../../lib/number-format';
import { audienceLabels } from './audienceLabels';

function formatShortDate(iso: string, locale: 'en' | 'fr') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const date = new Date(`${iso}T00:00:00Z`);
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-FR' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(date);
}

export function CampaignBriefBar({
  locale,
  draft,
  threshold,
  open,
  onToggle,
  poiSummary,
  onOpenStrategy,
}: {
  locale: 'en' | 'fr';
  draft: AgencyDraft;
  threshold: string;
  open: boolean;
  onToggle: () => void;
  poiSummary?: string | null;
  onOpenStrategy?: () => void;
}) {
  const t = (en: string, fr: string) => (locale === 'fr' ? fr : en);
  const flightDays = planningDays(draft.window);
  const lastDay = planningLastDay(draft.window.endDate);
  const budgetNum = parseAmount(draft.budget);
  const objective = draft.audiencePlan?.objective ?? 'reach';
  const reachWeight = draft.audiencePlan?.reachWeight ?? 0.5;
  const locations = draft.targetLocations ?? [];
  const locationText =
    locations.length === 0
      ? draft.country
        ? marketLabel(draft.country, locale)
        : t('All markets', 'Tous les marchés')
      : locations.length <= 2
        ? locations.map((l) => l.name).join(' · ')
        : `${locations[0].name} +${locations.length - 1} ${t('locations', 'zones')}`;
  const objectiveText =
    objective === 'reach_and_frequency'
      ? t(
          `Reach & Freq (${threshold}+ · ${Math.round(reachWeight * 100)}/${Math.round((1 - reachWeight) * 100)})`,
          `Portée & Rép. (${threshold}+ · ${Math.round(reachWeight * 100)}/${Math.round((1 - reachWeight) * 100)})`,
        )
      : objective === 'frequency'
        ? t(`Frequency (${threshold}+)`, `Répétition (${threshold}+)`)
        : t('Maximize reach (1+)', 'Maximiser la portée (1+)');
  const primaryCriteria = draft.planning?.targetGroup.criteria ?? draft.modelControls?.target ?? {};
  const primaryTags = audienceLabels(primaryCriteria, locale).filter(
    (tag) => tag !== 'All modeled people' && tag !== 'Toute la population modélisée',
  );
  const hasSecondary = Boolean(draft.planning?.secondaryTargetGroup);
  const missingBudget = budgetNum === null || budgetNum <= 0;

  return (
    <div className="brief-strip" role="region" aria-label={t('Campaign brief', 'Brief de campagne')}>
      <div className="brief-strip-pills">
        <button type="button" className="brief-pill" onClick={onToggle}>
          <MapPin size={13} aria-hidden="true" />
          <span>{locationText}</span>
        </button>

        <button
          type="button"
          className={`brief-pill${flightDays === null ? ' is-alert' : ''}`}
          onClick={onToggle}
        >
          <Calendar size={13} aria-hidden="true" />
          <span>
            {flightDays !== null
              ? `${formatShortDate(draft.window.startDate, locale)} – ${formatShortDate(lastDay, locale)} · ${flightDays}d`
              : t('Set flight dates', 'Définir les dates')}
          </span>
        </button>

        <button
          type="button"
          className={`brief-pill${missingBudget ? ' is-alert' : ''}`}
          onClick={onToggle}
        >
          <DollarSign size={13} aria-hidden="true" />
          <span>
            {!missingBudget
              ? formatMoney(budgetNum!, draft.currency, locale)
              : t('Set budget', 'Définir le budget')}
          </span>
        </button>

        <button type="button" className="brief-pill" onClick={onToggle}>
          <Target size={13} aria-hidden="true" />
          <span>{objectiveText}</span>
        </button>

        <button type="button" className="brief-pill brief-pill--audience" onClick={onToggle}>
          <Users size={13} aria-hidden="true" />
          <span>
            {primaryTags.length
              ? primaryTags.slice(0, 3).join(' · ')
              : t('All audiences', 'Toutes audiences')}
            {primaryTags.length > 3 ? ` +${primaryTags.length - 3}` : ''}
            {hasSecondary ? ` · +1 ${t('secondary', 'secondaire')}` : ''}
          </span>
        </button>

        {onOpenStrategy && (
          <button
            type="button"
            className={`brief-pill brief-pill--poi${poiSummary ? ' is-poi-active' : ''}`}
            onClick={onOpenStrategy}
            data-testid="brief-poi-pill"
          >
            <Target size={13} aria-hidden="true" />
            <span>{poiSummary || t('Target POIs · 500m', 'POI cibles · 500m')}</span>
          </button>
        )}
      </div>

      <button
        type="button"
        className={`brief-strip-edit${open ? ' is-active' : ''}`}
        aria-expanded={open}
        onClick={onToggle}
      >
        <SlidersHorizontal size={14} aria-hidden="true" />
        <span>{open ? t('Done', 'Terminé') : t('Edit brief', 'Modifier le brief')}</span>
      </button>
    </div>
  );
}
