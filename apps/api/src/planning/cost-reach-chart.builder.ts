import type {
  CostReachFrontierPoint,
  PlanMixComparisonSnapshot,
  PlanVersionAudienceSnapshot,
} from '@abonten/contracts/plan-versions';
import {
  projectClientCommercialSummary,
  type ClientPlanCommercialSummary,
  type PlanCommercialSummary,
} from './plan-commercial';
import { formatMarketTimestamp } from './media-schedule-xlsx.builder';
import { xmlEscape } from './ooxml-zip';

export interface ResolvedCostReachPoint {
  cost: number;
  faceCount: number;
  reach1Plus: number;
  reachNPlus: number | null;
}

export interface ResolvedClientCostReachSeries {
  currency: string;
  curve: ResolvedCostReachPoint[];
  selectedPlan: {
    cost: number;
    faceCount: number;
    reach1Plus: number;
    reachNPlus: number | null;
    costPer1kReach1Plus: number | null;
  };
  efficientMix: {
    cost: number;
    faceCount: number;
    reach1Plus: number;
    reachNPlus: number | null;
    spendSavedPct: number;
    reachCapturePct: number;
    costPer1kReach1Plus: number | null;
  } | null;
  maxReachMix: {
    cost: number;
    faceCount: number;
    reach1Plus: number;
    reachNPlus: number | null;
    costPer1kReach1Plus: number | null;
  } | null;
  isFrontierDerived: boolean;
  headline: string;
  rationaleBullets: string[];
}

function roundMoney(v: number): number {
  return Math.round(Math.max(0, v));
}

function fmtCompactMoney(amount: number, currency: string): string {
  const abs = Math.abs(amount);
  if (abs >= 1_000_000) return `${currency} ${(amount / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${currency} ${Math.round(amount / 1_000)}K`;
  return `${currency} ${Math.round(amount).toLocaleString('en-US')}`;
}

function fmtCompactPeople(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (abs >= 1_000) return `${Math.round(n / 1_000)}K`;
  return Math.round(n).toLocaleString('en-US');
}

function fmtFullMoney(amount: number, currency: string): string {
  return `${currency} ${Math.round(amount).toLocaleString('en-US')}`;
}

function computeCpt(cost: number, reach1Plus: number): number | null {
  if (reach1Plus <= 0 || cost <= 0) return null;
  return Math.round((cost * 1000) / reach1Plus);
}

export function formatAsTierLabel(tier: string | null | undefined): string {
  switch ((tier ?? '').toLowerCase()) {
    case 'prime':
      return 'Prime';
    case 'strong':
      return 'Strong';
    case 'selective':
      return 'Selective';
    case 'watch':
      return 'Watch';
    default:
      return 'Unscored';
  }
}

export function formatPlanningObjectiveLabel(objective: string | null | undefined): string {
  switch ((objective ?? '').toLowerCase()) {
    case 'reach':
      return 'Maximize Reach';
    case 'frequency':
      return 'Maximize Frequency';
    case 'reach_and_frequency':
      return 'Reach & Frequency';
    default:
      return objective || '—';
  }
}

/**
 * Project PlanVersionAudienceSnapshot strictly for client endpoints so under
 * Principal Margin no raw agency buying costs leak through mixComparison (#1037, #1086).
 */
export function projectClientAudienceSnapshot(
  agencyCommercial: PlanCommercialSummary,
  audience: PlanVersionAudienceSnapshot | null,
): PlanVersionAudienceSnapshot | null {
  if (!audience) return null;
  if (!audience.mixComparison && !audience.abontenModels?.acs) return audience;

  const clientCommercial = projectClientCommercialSummary(agencyCommercial);
  const scale = computeClientInvestmentScale(agencyCommercial, clientCommercial);
  if (Math.abs(scale - 1) < 1e-6) return audience;

  const mc = audience.mixComparison;
  const scaledMix: PlanMixComparisonSnapshot | null | undefined = mc
    ? {
        frontier: (mc.frontier ?? []).map((pt) => ({
          cost: roundMoney(pt.cost * scale),
          faceCount: pt.faceCount,
          reach1Plus: pt.reach1Plus,
          reachNPlus: pt.reachNPlus ?? null,
        })),
        efficientMix: mc.efficientMix
          ? {
              ...mc.efficientMix,
              cost: roundMoney(mc.efficientMix.cost * scale),
            }
          : null,
        maxReachMix: mc.maxReachMix
          ? {
              ...mc.maxReachMix,
              cost: roundMoney(mc.maxReachMix.cost * scale),
            }
          : null,
      }
    : mc;

  const am = audience.abontenModels;
  const scaledModels = am
    ? {
        ...am,
        ...(am.acs
          ? {
              acs: {
                ...am.acs,
                costPerThousandTarget:
                  am.acs.costPerThousandTarget != null
                    ? roundMoney(am.acs.costPerThousandTarget * scale)
                    : null,
                frontierKnee: am.acs.frontierKnee
                  ? {
                      ...am.acs.frontierKnee,
                      cost: roundMoney(am.acs.frontierKnee.cost * scale),
                    }
                  : am.acs.frontierKnee,
              },
            }
          : {}),
      }
    : am;

  return {
    ...audience,
    ...(mc !== undefined ? { mixComparison: scaledMix } : {}),
    ...(am !== undefined ? { abontenModels: scaledModels } : {}),
  };
}

function computeClientInvestmentScale(
  agencyCommercial: PlanCommercialSummary,
  clientCommercial: ClientPlanCommercialSummary,
): number {
  if (agencyCommercial.commercialModel !== 'principal_margin') return 1;
  if (agencyCommercial.agencyBuySubtotal <= 0 || clientCommercial.mediaSubtotal <= 0) return 1;
  return clientCommercial.mediaSubtotal / agencyCommercial.agencyBuySubtotal;
}

/**
 * Resolve strictly client-projected Cost-vs-Reach curve & Efficient-vs-Max-Reach
 * comparison series for both .pptx Slide 4 and standalone .svg chart export (#1086).
 */
export function resolveClientCostReachSeries(
  agencyCommercial: PlanCommercialSummary,
  audience: PlanVersionAudienceSnapshot | null,
): ResolvedClientCostReachSeries {
  const c = projectClientCommercialSummary(agencyCommercial);
  const scale = computeClientInvestmentScale(agencyCommercial, c);
  const mc = audience?.mixComparison ?? null;

  const selectedCost = roundMoney(c.mediaSubtotal);
  const selectedFaces = c.lines.length;
  const selectedReach = Math.max(0, Math.round(audience?.reach1Plus ?? 0));
  const selectedReachN =
    typeof audience?.reachNPlus === 'number' && Number.isFinite(audience.reachNPlus)
      ? Math.round(audience.reachNPlus)
      : null;

  const rawFrontier: CostReachFrontierPoint[] = (mc?.frontier ?? []).filter(
    (pt) => Number.isFinite(pt.cost) && pt.cost >= 0 && Number.isFinite(pt.reach1Plus) && pt.reach1Plus >= 0,
  );

  let curve: ResolvedCostReachPoint[] = [];
  let isFrontierDerived = false;

  if (rawFrontier.length >= 2) {
    isFrontierDerived = true;
    curve = rawFrontier
      .map((pt) => ({
        cost: roundMoney(pt.cost * scale),
        faceCount: pt.faceCount,
        reach1Plus: Math.round(pt.reach1Plus),
        reachNPlus: pt.reachNPlus != null ? Math.round(pt.reachNPlus) : null,
      }))
      .sort((a, b) => a.cost - b.cost || a.reach1Plus - b.reach1Plus);
  } else {
    // Graceful diminishing-returns build-up curve across selected client lines when ACS frontier wasn't captured
    const sortedLines = [...c.lines].sort((a, b) => b.clientMediaTotal - a.clientMediaTotal);
    const totalMedia = Math.max(1, c.mediaSubtotal);
    const baseReach = selectedReach > 0 ? selectedReach : Math.max(100_000, sortedLines.length * 150_000);
    let cumCost = 0;
    curve = sortedLines.map((line, idx) => {
      cumCost += line.clientMediaTotal;
      const frac = Math.min(1, cumCost / totalMedia);
      // Concave OOH deduplication profile (alpha = 0.65)
      const reachAtStep = Math.round(baseReach * Math.pow(frac, 0.65));
      return {
        cost: roundMoney(cumCost),
        faceCount: idx + 1,
        reach1Plus: reachAtStep,
        reachNPlus: selectedReachN != null ? Math.round(selectedReachN * Math.pow(frac, 0.8)) : null,
      };
    });
    if (curve.length === 0) {
      curve = [
        {
          cost: selectedCost,
          faceCount: selectedFaces,
          reach1Plus: selectedReach,
          reachNPlus: selectedReachN,
        },
      ];
    }
  }

  const efficientMix = mc?.efficientMix
    ? {
        cost: roundMoney(mc.efficientMix.cost * scale),
        faceCount: mc.efficientMix.faceCount,
        reach1Plus: Math.round(mc.efficientMix.reach1Plus),
        reachNPlus: mc.efficientMix.reachNPlus != null ? Math.round(mc.efficientMix.reachNPlus) : null,
        spendSavedPct: Math.round(mc.efficientMix.spendSavedPct),
        reachCapturePct: Math.round(mc.efficientMix.reachCapturePct),
        costPer1kReach1Plus: computeCpt(
          roundMoney(mc.efficientMix.cost * scale),
          Math.round(mc.efficientMix.reach1Plus),
        ),
      }
    : null;

  const maxReachMix = mc?.maxReachMix
    ? {
        cost: roundMoney(mc.maxReachMix.cost * scale),
        faceCount: mc.maxReachMix.faceCount,
        reach1Plus: Math.round(mc.maxReachMix.reach1Plus),
        reachNPlus: mc.maxReachMix.reachNPlus != null ? Math.round(mc.maxReachMix.reachNPlus) : null,
        costPer1kReach1Plus: computeCpt(
          roundMoney(mc.maxReachMix.cost * scale),
          Math.round(mc.maxReachMix.reach1Plus),
        ),
      }
    : null;

  const selectedPlan = {
    cost: selectedCost,
    faceCount: selectedFaces,
    reach1Plus: selectedReach,
    reachNPlus: selectedReachN,
    costPer1kReach1Plus: computeCpt(selectedCost, selectedReach),
  };

  let headline: string;
  const rationaleBullets: string[] = [];

  if (efficientMix && maxReachMix) {
    const savedAmount = Math.max(0, maxReachMix.cost - efficientMix.cost);
    headline = `Recommended Efficient Mix captures ${efficientMix.reachCapturePct}% of max-reach impact at ${efficientMix.spendSavedPct}% lower media spend`;
    rationaleBullets.push(
      `Recommended Mix (${efficientMix.faceCount} faces · ${fmtFullMoney(efficientMix.cost, c.currency)}): ${efficientMix.reach1Plus.toLocaleString('en-US')} 1+ reach${efficientMix.costPer1kReach1Plus != null ? ` (${fmtFullMoney(efficientMix.costPer1kReach1Plus, c.currency)} per 1,000 people reached)` : ''}.`,
    );
    rationaleBullets.push(
      `Max-Reach Option (${maxReachMix.faceCount} faces · ${fmtFullMoney(maxReachMix.cost, c.currency)}): ${maxReachMix.reach1Plus.toLocaleString('en-US')} 1+ reach${maxReachMix.costPer1kReach1Plus != null ? ` (${fmtFullMoney(maxReachMix.costPer1kReach1Plus, c.currency)} per 1,000 people reached)` : ''}.`,
    );
    rationaleBullets.push(
      `Incremental spend beyond the recommended mix (${fmtFullMoney(savedAmount, c.currency)}) enters diminishing returns as corridors overlap.`,
    );
  } else if (selectedReach > 0) {
    headline = `Selected ${selectedFaces}-face mix delivers ${selectedReach.toLocaleString('en-US')} 1+ reach at ${fmtFullMoney(selectedCost, c.currency)} media spend`;
    rationaleBullets.push(
      `Client Media Investment: ${fmtFullMoney(selectedCost, c.currency)} across ${selectedFaces} ${selectedFaces === 1 ? 'face' : 'faces'}.`,
    );
    if (selectedPlan.costPer1kReach1Plus != null) {
      rationaleBullets.push(
        `Reach Efficiency: ${fmtFullMoney(selectedPlan.costPer1kReach1Plus, c.currency)} per 1,000 target 1+ people.`,
      );
    }
    rationaleBullets.push(
      'Higher-ranked faces deliver rapid initial corridor reach before overlap naturally flattens incremental gains.',
    );
  } else {
    headline = `Media allocation curve across ${selectedFaces} selected ${selectedFaces === 1 ? 'face' : 'faces'} (${fmtFullMoney(selectedCost, c.currency)})`;
    rationaleBullets.push(
      'Run Abonten Corridor Forecast in Stage 2 (Mix) to populate modeled 1+ reach and Efficient-vs-Max-Reach Pareto points.',
    );
  }

  return {
    currency: c.currency,
    curve,
    selectedPlan,
    efficientMix,
    maxReachMix,
    isFrontierDerived,
    headline,
    rationaleBullets,
  };
}

export interface CostReachChartSvgInput {
  versionNumber: number;
  versionStatus: string;
  campaignName: string;
  agencyName: string;
  clientName: string;
  earliestHoldExpiresAt: string | null;
  agencyCommercial: PlanCommercialSummary;
  audience: PlanVersionAudienceSnapshot | null;
}

/**
 * Build a crisp, print-ready standalone SVG chart (1200x675) showing the
 * Cost-vs-Reach efficiency frontier, Recommended Efficient Mix vs Max-Reach
 * rationale, and Selected Plan marker (#1086).
 *
 * STRICT CONFIDENTIALITY INVARIANT (#1037): all costs are client-projected via
 * resolveClientCostReachSeries — zero agency buy rate, discount, margin, or internalNote.
 */
export function buildCostReachChartSvg(input: CostReachChartSvgInput): string {
  const c = projectClientCommercialSummary(input.agencyCommercial);
  const series = resolveClientCostReachSeries(input.agencyCommercial, input.audience);
  const deadline = formatMarketTimestamp(
    input.earliestHoldExpiresAt ?? c.holds.earliestHoldExpiresAt,
    c.countryCode,
  );

  const W = 1200;
  const H = 675;
  const plotX = 95;
  const plotY = 165;
  const plotW = 700;
  const plotH = 385;

  const allCosts = [
    ...series.curve.map((p) => p.cost),
    series.selectedPlan.cost,
    ...(series.efficientMix ? [series.efficientMix.cost] : []),
    ...(series.maxReachMix ? [series.maxReachMix.cost] : []),
  ];
  const allReaches = [
    ...series.curve.map((p) => p.reach1Plus),
    series.selectedPlan.reach1Plus,
    ...(series.efficientMix ? [series.efficientMix.reach1Plus] : []),
    ...(series.maxReachMix ? [series.maxReachMix.reach1Plus] : []),
  ];

  const maxCost = Math.max(1, ...allCosts) * 1.1;
  const maxReach = Math.max(1, ...allReaches) * 1.12;

  const mapX = (cost: number) => plotX + (Math.max(0, cost) / maxCost) * plotW;
  const mapY = (reach: number) => plotY + plotH - (Math.max(0, reach) / maxReach) * plotH;

  const curvePts = [{ cost: 0, reach1Plus: 0 }, ...series.curve];
  const polyPoints = curvePts
    .map((p) => `${mapX(p.cost).toFixed(1)},${mapY(p.reach1Plus).toFixed(1)}`)
    .join(' ');
  const areaPoints = `${plotX},${plotY + plotH} ${polyPoints} ${mapX(curvePts[curvePts.length - 1].cost).toFixed(1)},${plotY + plotH}`;

  const yTicks = [0.25, 0.5, 0.75, 1.0].map((frac) => {
    const val = maxReach * frac;
    const y = mapY(val);
    return `<line x1="${plotX}" y1="${y.toFixed(1)}" x2="${plotX + plotW}" y2="${y.toFixed(1)}" stroke="#E2E8F0" stroke-width="1" stroke-dasharray="4 4"/>
    <text x="${plotX - 10}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#64748B">${xmlEscape(fmtCompactPeople(val))}</text>`;
  });

  const xTicks = [0.25, 0.5, 0.75, 1.0].map((frac) => {
    const val = maxCost * frac;
    const x = mapX(val);
    return `<line x1="${x.toFixed(1)}" y1="${plotY}" x2="${x.toFixed(1)}" y2="${plotY + plotH}" stroke="#F1F5F9" stroke-width="1"/>
    <text x="${x.toFixed(1)}" y="${plotY + plotH + 20}" text-anchor="middle" font-size="11" fill="#64748B">${xmlEscape(fmtCompactMoney(val, series.currency))}</text>`;
  });

  const markers: string[] = [];

  if (series.maxReachMix) {
    const mx = mapX(series.maxReachMix.cost);
    const my = mapY(series.maxReachMix.reach1Plus);
    markers.push(`
      <line x1="${mx.toFixed(1)}" y1="${my.toFixed(1)}" x2="${mx.toFixed(1)}" y2="${plotY + plotH}" stroke="#64748B" stroke-width="1.2" stroke-dasharray="3 3"/>
      <circle cx="${mx.toFixed(1)}" cy="${my.toFixed(1)}" r="7" fill="#0A0E27" stroke="#FFFFFF" stroke-width="2"/>
      <rect x="${Math.min(mx - 65, plotX + plotW - 145).toFixed(1)}" y="${Math.max(plotY + 4, my - 42).toFixed(1)}" width="142" height="28" rx="6" fill="#0A0E27"/>
      <text x="${(Math.min(mx - 65, plotX + plotW - 145) + 71).toFixed(1)}" y="${(Math.max(plotY + 4, my - 42) + 18).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="#FFFFFF">Max-Reach (${series.maxReachMix.faceCount}f)</text>
    `);
  }

  if (series.efficientMix) {
    const ex = mapX(series.efficientMix.cost);
    const ey = mapY(series.efficientMix.reach1Plus);
    markers.push(`
      <line x1="${ex.toFixed(1)}" y1="${ey.toFixed(1)}" x2="${ex.toFixed(1)}" y2="${plotY + plotH}" stroke="#059669" stroke-width="1.5" stroke-dasharray="4 3"/>
      <circle cx="${ex.toFixed(1)}" cy="${ey.toFixed(1)}" r="9" fill="#059669" stroke="#FFFFFF" stroke-width="2.5"/>
      <rect x="${Math.max(plotX + 6, ex - 103).toFixed(1)}" y="${Math.max(plotY + 4, ey - 46).toFixed(1)}" width="206" height="30" rx="6" fill="#059669"/>
      <text x="${(Math.max(plotX + 6, ex - 103) + 103).toFixed(1)}" y="${(Math.max(plotY + 4, ey - 46) + 19).toFixed(1)}" text-anchor="middle" font-size="11" font-weight="700" fill="#FFFFFF">Recommended Mix (${series.efficientMix.faceCount}f · -${series.efficientMix.spendSavedPct}%)</text>
    `);
  }

  if (series.selectedPlan.cost > 0 && series.selectedPlan.reach1Plus > 0) {
    const sx = mapX(series.selectedPlan.cost);
    const sy = mapY(series.selectedPlan.reach1Plus);
    markers.push(`
      <circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="7" fill="#E4002B" stroke="#FFFFFF" stroke-width="2"/>
    `);
  }

  const cardRows: string[] = [];
  let rowY = 232;
  const addCardRow = (title: string, badge: string, accent: string, detail1: string, detail2: string) => {
    cardRows.push(`
      <rect x="832" y="${rowY}" width="322" height="92" rx="10" fill="#FFFFFF" stroke="${accent}" stroke-width="1.5"/>
      <text x="848" y="${rowY + 24}" font-size="11" font-weight="700" fill="${accent}">${xmlEscape(title)}</text>
      <text x="1138" y="${rowY + 24}" text-anchor="end" font-size="11" font-weight="700" fill="#0A0E27">${xmlEscape(badge)}</text>
      <text x="848" y="${rowY + 48}" font-size="13" font-weight="700" fill="#0A0E27">${xmlEscape(detail1)}</text>
      <text x="848" y="${rowY + 70}" font-size="10" fill="#475569">${xmlEscape(detail2)}</text>
    `);
    rowY += 104;
  };

  if (series.efficientMix) {
    addCardRow(
      'RECOMMENDED EFFICIENT MIX',
      `Saves ${series.efficientMix.spendSavedPct}%`,
      '#059669',
      `${fmtFullMoney(series.efficientMix.cost, series.currency)} · ${series.efficientMix.faceCount} faces`,
      `${series.efficientMix.reach1Plus.toLocaleString('en-US')} 1+ reach (${series.efficientMix.reachCapturePct}% of max)${series.efficientMix.costPer1kReach1Plus != null ? ` · ${fmtFullMoney(series.efficientMix.costPer1kReach1Plus, series.currency)} / 1k people` : ''}`,
    );
  }
  if (series.maxReachMix) {
    addCardRow(
      'MAX-REACH BENCHMARK',
      `${series.maxReachMix.faceCount} faces`,
      '#0A0E27',
      `${fmtFullMoney(series.maxReachMix.cost, series.currency)}`,
      `${series.maxReachMix.reach1Plus.toLocaleString('en-US')} 1+ reach${series.maxReachMix.costPer1kReach1Plus != null ? ` · ${fmtFullMoney(series.maxReachMix.costPer1kReach1Plus, series.currency)} / 1k people` : ''}`,
    );
  }
  const isDraft =
    input.versionStatus.toLowerCase() === 'indicative_draft' || input.versionNumber <= 0;
  const planBadge = isDraft ? 'INDICATIVE DRAFT' : `PLAN v${input.versionNumber}`;
  const planBadgeTitle = isDraft
    ? 'Buying Intention (Indicative Draft)'
    : `Plan v${input.versionNumber} (${input.versionStatus.toUpperCase()})`;
  addCardRow(
    `THIS PROPOSAL (${planBadge})`,
    `${series.selectedPlan.faceCount} faces`,
    '#E4002B',
    `${fmtFullMoney(series.selectedPlan.cost, series.currency)} Media`,
    `${series.selectedPlan.reach1Plus > 0 ? `${series.selectedPlan.reach1Plus.toLocaleString('en-US')} 1+ reach` : 'Forecast pending'}${series.selectedPlan.costPer1kReach1Plus != null ? ` · ${fmtFullMoney(series.selectedPlan.costPer1kReach1Plus, series.currency)} / 1k people` : ''}`,
  );

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif">
  <rect width="${W}" height="${H}" fill="#FFFFFF"/>
  <rect x="0" y="0" width="${W}" height="8" fill="#E4002B"/>

  <text x="48" y="42" font-size="12" font-weight="700" fill="#E4002B" letter-spacing="0.8">${xmlEscape(input.agencyName.toUpperCase())}  |  COST VS. REACH RATIONALE · ${xmlEscape(planBadge)}</text>
  <text x="48" y="74" font-size="24" font-weight="800" fill="#0A0E27">${xmlEscape(input.campaignName)} — Why This Mix</text>
  <text x="48" y="100" font-size="13" fill="#475569">${xmlEscape(series.headline)}</text>

  <!-- Chart frame -->
  <rect x="48" y="128" width="760" height="474" rx="12" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="1"/>
  <text x="72" y="152" font-size="11" font-weight="700" fill="#334155">CLIENT MEDIA INVESTMENT (${xmlEscape(series.currency)}) VS. MODELED 1+ REACH</text>

  ${yTicks.join('\n  ')}
  ${xTicks.join('\n  ')}

  <!-- Axes -->
  <line x1="${plotX}" y1="${plotY}" x2="${plotX}" y2="${plotY + plotH}" stroke="#94A3B8" stroke-width="1.5"/>
  <line x1="${plotX}" y1="${plotY + plotH}" x2="${plotX + plotW}" y2="${plotY + plotH}" stroke="#94A3B8" stroke-width="1.5"/>

  <!-- Curve area + line -->
  <polygon points="${areaPoints}" fill="#2563EB" fill-opacity="0.09"/>
  <polyline points="${polyPoints}" fill="none" stroke="#2563EB" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>

  ${series.curve
    .map(
      (pt) =>
        `<circle cx="${mapX(pt.cost).toFixed(1)}" cy="${mapY(pt.reach1Plus).toFixed(1)}" r="3.5" fill="#2563EB" stroke="#FFFFFF" stroke-width="1.2"/>`,
    )
    .join('\n  ')}

  ${markers.join('\n  ')}

  <text x="${plotX + plotW / 2}" y="${plotY + plotH + 44}" text-anchor="middle" font-size="11" font-weight="600" fill="#475569">Client Media Investment (${xmlEscape(series.currency)})</text>
  <text x="26" y="${plotY + plotH / 2}" text-anchor="middle" font-size="11" font-weight="600" fill="#475569" transform="rotate(-90 26 ${plotY + plotH / 2})">Modeled 1+ Reach (People)</text>

  <!-- Right rationale comparison panel -->
  <rect x="820" y="128" width="346" height="474" rx="12" fill="#F8FAFC" stroke="#CBD5E1" stroke-width="1"/>
  <text x="836" y="156" font-size="12" font-weight="700" fill="#0A0E27">MIX COMPARISON</text>
  <text x="836" y="176" font-size="11" fill="#475569">Prepared for ${xmlEscape(input.clientName)}</text>
  <text x="836" y="196" font-size="11" fill="#64748B">Target: ${xmlEscape(input.audience?.targetDescription || 'All modeled adults')}</text>
  <text x="836" y="214" font-size="10" fill="#92400E">Hold deadline: ${xmlEscape(deadline)}</text>

  ${cardRows.join('\n  ')}

  <text x="48" y="646" font-size="11" fill="#64748B">${xmlEscape(input.agencyName)} · ${xmlEscape(input.campaignName)} · ${xmlEscape(planBadgeTitle)}</text>
  <text x="1152" y="646" text-anchor="end" font-size="11" fill="#94A3B8">Powered by abonten · Uncalibrated planning forecast</text>
</svg>`;
}
