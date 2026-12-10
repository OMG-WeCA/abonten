import type { FaceAsTier, FaceDaypartEligibility } from '@abonten/contracts/planning-study';

export type TravelDirection = 'forward' | 'reverse';
export type MetricPoint = readonly [east: number, north: number];

export const AS_TIER_VERSION = 'as-tiers-v1';
export const AS_TIER_MIN_PEERS = 12;

export function classifyFaceAsTier(input: {
  directionalDemand: number | null;
  viewabilityFit: number | null;
  directionalAssessmentCoverage: number | null;
  daypartEligibility: FaceDaypartEligibility;
  matchedPeerCount: number;
}): FaceAsTier | null {
  if (input.daypartEligibility !== 'eligible') return null;
  if (input.directionalDemand === null || input.viewabilityFit === null) return null;
  // Require complete directional assessment (100%) and sufficient corridor peers before granting a tier.
  if (
    input.directionalAssessmentCoverage === null ||
    input.directionalAssessmentCoverage < 0.999999
  ) {
    return null;
  }
  if (input.matchedPeerCount < AS_TIER_MIN_PEERS) return null;
  if (input.directionalDemand >= 75 && input.viewabilityFit >= 75) return 'prime';
  if (input.directionalDemand >= 50 && input.viewabilityFit >= 55) return 'strong';
  if (input.directionalDemand >= 30 || input.viewabilityFit >= 40) return 'selective';
  return 'watch';
}

export const AS_TIER_RANK: Record<FaceAsTier, number> = {
  prime: 4,
  strong: 3,
  selective: 2,
  watch: 1,
};

export interface WeightedRoadPassage {
  direction: TravelDirection | null;
  weight: number;
  viewable: boolean | null;
  /** Optional fractional viewable share in [0, 1] so unsplit passage weights preserve exact demand parity. */
  viewableShare?: number | null;
}

interface ApproachSection {
  distanceMetres: number;
  inView: boolean;
  speedMps: number | null;
}

/** Find the longest continuous view using speeds for the visible road sections. */
export function estimateTimeInView(sections: readonly ApproachSection[]) {
  let seconds = 0;
  let distanceMetres = 0;
  let longest = { seconds: 0, distanceMetres: 0 };
  for (const section of sections) {
    if (!section.inView) {
      seconds = 0;
      distanceMetres = 0;
      continue;
    }
    const speed = section.speedMps;
    if (speed === null || !Number.isFinite(speed) || speed <= 0) return null;
    seconds += section.distanceMetres / speed;
    distanceMetres += section.distanceMetres;
    if (seconds > longest.seconds) longest = { seconds, distanceMetres };
  }
  return longest;
}

interface RoadApproach {
  direction: TravelDirection;
  segmentEndIndex: number;
  fraction: number;
}

/** Assess a local road cross-section. Points are in metres relative to its centre. */
export function matchRoadApproach(
  points: readonly MetricPoint[],
  bearingDegrees: number,
  halfWidthMetres: number,
): RoadApproach | 'ambiguous' | null {
  const radians = (bearingDegrees * Math.PI) / 180;
  const east = Math.sin(radians);
  const north = Math.cos(radians);
  let match: RoadApproach | null = null;
  for (let i = 1; i < points.length; i++) {
    const [ax, ay] = points[i - 1];
    const [bx, by] = points[i];
    const a = ax * east + ay * north;
    const b = bx * east + by * north;
    if (a === 0) continue;
    // An approach ending on the cut counts only if the route leaves on the other side.
    let exit = b;
    for (let next = i + 1; exit === 0 && next < points.length; next++) {
      const [x, y] = points[next];
      exit = x * east + y * north;
    }
    if (exit === 0 || a < 0 === exit < 0) continue;
    const along = b - a;
    const length = Math.hypot(bx - ax, by - ay);
    if (Math.abs(along) < length * Math.SQRT1_2) continue;
    const fraction = -a / along;
    const crossingX = ax + (bx - ax) * fraction;
    const crossingY = ay + (by - ay) * fraction;
    if (Math.abs(crossingX * north - crossingY * east) > halfWidthMetres) continue;
    if (match) return 'ambiguous';
    match = { direction: along > 0 ? 'forward' : 'reverse', segmentEndIndex: i, fraction };
  }
  return match;
}

/** Pass all matched board passages, assessed for this face. */
export function scoreAbontenFace(
  passages: readonly WeightedRoadPassage[],
  direction: TravelDirection,
  comparableApproachWeights: readonly number[],
) {
  let demandWeight = 0;
  let assessableWeight = 0;
  let unresolvedWeight = 0;
  let directionalAssessableWeight = 0;
  let directionalUnresolvedWeight = 0;
  let directionalViewableWeight = 0;
  for (const passage of passages) {
    const isTargetDirection = passage.direction === direction;
    if (isTargetDirection) demandWeight += passage.weight;
    const share =
      passage.viewableShare !== undefined
        ? passage.viewableShare
        : passage.viewable === null
          ? null
          : passage.viewable
            ? 1
            : 0;
    if (share === null) {
      unresolvedWeight += passage.weight;
      if (isTargetDirection) directionalUnresolvedWeight += passage.weight;
      continue;
    }
    assessableWeight += passage.weight;
    if (isTargetDirection) {
      directionalAssessableWeight += passage.weight;
      directionalViewableWeight += passage.weight * Math.max(0, Math.min(1, share));
    }
  }
  const boardWeight = assessableWeight + unresolvedWeight;
  const directionalBoardWeight = directionalAssessableWeight + directionalUnresolvedWeight;
  const matchedComparables = comparableApproachWeights.filter(
    (weight) => Number.isFinite(weight) && weight > 0,
  );
  const unknownDirection = passages.some(
    (passage) => passage.direction === null && passage.weight > 0,
  );
  const rank = matchedComparables.reduce(
    (sum, peer) => sum + (peer < demandWeight ? 1 : peer === demandWeight ? 0.5 : 0),
    0,
  );
  const directionalAssessmentCoverage =
    !unknownDirection && directionalBoardWeight > 0
      ? directionalAssessableWeight / directionalBoardWeight
      : null;
  // Directional Viewability Fit keeps unresolved directional weight in the denominator so
  // partial scores (>= 80% assessed) are strictly conservative and never inflated.
  const viewabilityFit =
    !unknownDirection &&
    directionalBoardWeight > 0 &&
    directionalAssessableWeight > 0 &&
    directionalAssessableWeight / directionalBoardWeight >= 0.8
      ? (100 * directionalViewableWeight) / directionalBoardWeight
      : null;
  return {
    demandWeight,
    directionalDemand:
      !unknownDirection && demandWeight > 0 && matchedComparables.length
        ? (100 * rank) / matchedComparables.length
        : null,
    viewabilityFit,
    assessableShare: boardWeight > 0 ? assessableWeight / boardWeight : null,
    directionalAssessmentCoverage,
  };
}
