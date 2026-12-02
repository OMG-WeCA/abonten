export interface FlowPoint {
  latitude: number;
  longitude: number;
}

export interface FlowRouteInput {
  id: string;
  points: FlowPoint[];
  weightShare?: number;
}

export type FlowTier = 'low' | 'mid' | 'high';

export interface AggregatedFlowChain {
  points: FlowPoint[];
  weight: number;
  intensity: number;
  tier: FlowTier;
  hasOpposite: boolean;
}

interface DirectedSegment {
  key: string;
  fromKey: string;
  toKey: string;
  from: FlowPoint;
  to: FlowPoint;
  weight: number;
  bearingDeg: number;
  hasOpposite: boolean;
  tier: FlowTier;
}

const GRID_SCALE = 2500; // ~44m quantization so shared arterial carriageways aggregate cleanly.

function nodeKey(p: FlowPoint): string {
  return `${Math.round(p.latitude * GRID_SCALE)},${Math.round(p.longitude * GRID_SCALE)}`;
}

function segmentBearingDeg(a: FlowPoint, b: FlowPoint): number {
  const cosLat = Math.max(0.2, Math.cos((((a.latitude + b.latitude) / 2) * Math.PI) / 180));
  const dx = (b.longitude - a.longitude) * cosLat;
  const dy = b.latitude - a.latitude;
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

function angleDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

function tierFor(intensity: number): FlowTier {
  if (intensity >= 0.62) return 'high';
  if (intensity >= 0.28) return 'mid';
  return 'low';
}

/**
 * Aggregates overlapping directed ADTM routes on shared road segments before rendering,
 * tags opposing two-way carriageways, and chains contiguous segments into smooth ribbons.
 */
export function aggregateDirectionalFlows(
  routes: readonly FlowRouteInput[],
  validPoint: (p: FlowPoint) => boolean,
): AggregatedFlowChain[] {
  const segMap = new Map<
    string,
    {
      fromKey: string;
      toKey: string;
      fromLatSum: number;
      fromLngSum: number;
      toLatSum: number;
      toLngSum: number;
      count: number;
      weight: number;
      bearingDeg: number;
    }
  >();

  for (const route of routes) {
    const pts = route.points.filter(validPoint);
    const w = Math.max(0, route.weightShare ?? 0);
    if (pts.length < 2 || w <= 0) continue;

    // Deduplicate same directed cell edge within a single route so loops don't double-add.
    const seenInRoute = new Set<string>();
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i];
      const b = pts[i + 1];
      const ak = nodeKey(a);
      const bk = nodeKey(b);
      if (ak === bk) continue;
      const key = `${ak}>${bk}`;
      if (seenInRoute.has(key)) continue;
      seenInRoute.add(key);

      const existing = segMap.get(key);
      if (existing) {
        existing.fromLatSum += a.latitude;
        existing.fromLngSum += a.longitude;
        existing.toLatSum += b.latitude;
        existing.toLngSum += b.longitude;
        existing.count += 1;
        existing.weight += w;
      } else {
        segMap.set(key, {
          fromKey: ak,
          toKey: bk,
          fromLatSum: a.latitude,
          fromLngSum: a.longitude,
          toLatSum: b.latitude,
          toLngSum: b.longitude,
          count: 1,
          weight: w,
          bearingDeg: segmentBearingDeg(a, b),
        });
      }
    }
  }

  if (segMap.size === 0) return [];

  let maxWeight = 0;
  for (const seg of segMap.values()) {
    if (seg.weight > maxWeight) maxWeight = seg.weight;
  }
  if (maxWeight <= 0) return [];

  const segments: DirectedSegment[] = [];
  for (const [key, seg] of segMap.entries()) {
    const reverseKey = `${seg.toKey}>${seg.fromKey}`;
    const rawRatio = Math.min(1, seg.weight / maxWeight);
    // Drop ultra-faint tail noise (<1.2% of peak) while preserving secondary expressways like Lekki-Epe.
    if (rawRatio < 0.012) continue;
    // Perceptually compressed power curve (gamma = 0.45) so dense mainland bridges don't wash out secondary arterials.
    const intensity = Math.pow(rawRatio, 0.45);
    segments.push({
      key,
      fromKey: seg.fromKey,
      toKey: seg.toKey,
      from: { latitude: seg.fromLatSum / seg.count, longitude: seg.fromLngSum / seg.count },
      to: { latitude: seg.toLatSum / seg.count, longitude: seg.toLngSum / seg.count },
      weight: seg.weight,
      bearingDeg: seg.bearingDeg,
      hasOpposite: segMap.has(reverseKey),
      tier: tierFor(intensity),
    });
  }

  // Sort strongest segments first so major arterials form unbroken primary chains.
  segments.sort((a, b) => b.weight - a.weight);

  const outgoing = new Map<string, DirectedSegment[]>();
  for (const seg of segments) {
    const list = outgoing.get(seg.fromKey);
    if (list) list.push(seg);
    else outgoing.set(seg.fromKey, [seg]);
  }

  const used = new Set<string>();
  const chains: AggregatedFlowChain[] = [];

  for (const seed of segments) {
    if (used.has(seed.key)) continue;
    used.add(seed.key);

    const points: FlowPoint[] = [seed.from, seed.to];
    let weightSum = seed.weight;
    let count = 1;
    let cur = seed;

    while (true) {
      const nextList = outgoing.get(cur.toKey);
      if (!nextList) break;
      let best: DirectedSegment | null = null;
      let bestScore = Infinity;
      for (const cand of nextList) {
        if (used.has(cand.key)) continue;
        if (cand.tier !== seed.tier || cand.hasOpposite !== seed.hasOpposite) continue;
        const turn = angleDiffDeg(cur.bearingDeg, cand.bearingDeg);
        if (turn > 65) continue;
        const score = turn - (cand.weight / maxWeight) * 20;
        if (score < bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      if (!best) break;
      used.add(best.key);
      points.push(best.to);
      weightSum += best.weight;
      count += 1;
      cur = best;
    }

    const avgWeight = weightSum / count;
    const intensity = Math.pow(Math.min(1, avgWeight / maxWeight), 0.45);
    chains.push({
      points,
      weight: avgWeight,
      intensity,
      tier: seed.tier,
      hasOpposite: seed.hasOpposite,
    });
  }

  // Paint low-tier feeders first and primary arterials on top.
  const order: Record<FlowTier, number> = { low: 0, mid: 1, high: 2 };
  chains.sort((a, b) => order[a.tier] - order[b.tier] || a.intensity - b.intensity);
  return chains;
}
