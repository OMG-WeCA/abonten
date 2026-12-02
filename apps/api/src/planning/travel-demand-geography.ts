import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { DatabaseService } from '../common/database.service';
import {
  readPopulationCells,
  PopulationCellLimitError,
  PopulationRasterCapacityError,
  isPopulationRasterReadError,
  type PopulationCells,
} from '../enrichment/import/raster';
import type { Bounds } from '../enrichment/registry';
import type { DemandInputSource, DemandZone } from './travel-demand-inputs';

// A fully known 200,000-cell window measured 5.8s for zones and 7.9s for demographic fragments.
export const NATIVE_POPULATION_QUERY_TIMEOUT = '12s';
const LAYERS = ['roads', 'pois', 'population'] as const;
export const DEMAND_CATEGORIES = [
  'business',
  'education',
  'shopping',
  'food_and_drink',
  'healthcare',
  'transport',
  'leisure',
  'tourism',
  'religious',
] as const;

export interface StudyZoneAxes {
  xs: readonly number[];
  ys: readonly number[];
}

/**
 * Wider concentric commuter feeder catchment radius for ADTM studies.
 * Keeps small micro-studies tight (5/3x) while extending urban corridors (2-10 km)
 * out to 2.5x (capped at 18 km so WorldPop native rasters stay within the 200k cell budget).
 */
export function studyOuterRadiusKm(radiusKm: number): number {
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) return 0;
  if (radiusKm < 2) return (radiusKm * 5) / 3;
  return Math.min(18, Math.round(radiusKm * 2.5 * 10) / 10);
}

function buildAxis(min: number, max: number, center: number, innerHalf: number): number[] {
  const span = max - min;
  if (span <= 0) return [min, min, min, min, min, min];
  const minMargin = span * 0.04;
  const innerMin = Math.max(min + minMargin, Math.min(max - minMargin * 4, center - innerHalf));
  const innerMax = Math.min(max - minMargin, Math.max(innerMin + minMargin * 3, center + innerHalf));
  const step = (innerMax - innerMin) / 3;
  return [min, innerMin, innerMin + step, innerMin + 2 * step, innerMax, max];
}

/**
 * Builds non-uniform 5x5 grid edges: inner 3x3 cells preserve exact 2*radiusKm/3 resolution
 * around the study center, while the outer ring extends to the wider feeder bounds.
 */
export function buildStudyZoneAxes(
  center: { longitude: number; latitude: number },
  radiusKm: number,
  bounds: Bounds,
): StudyZoneAxes {
  const innerLat = radiusKm / 111.195;
  const innerLng = innerLat / Math.max(0.2, Math.cos((center.latitude * Math.PI) / 180));
  return {
    xs: buildAxis(bounds[0], bounds[2], center.longitude, innerLng),
    ys: buildAxis(bounds[1], bounds[3], center.latitude, innerLat),
  };
}

/** Shared SQL CTE for non-uniform 5x5 study zones from xs ($xsParam) and ys ($ysParam) float8[] arrays. */
export function studyZonesCteSql(xsParam: string, ysParam: string): string {
  return `SELECT y * 5 + x + 1 AS id,
    ST_MakeEnvelope((${xsParam}::float8[])[x + 1], (${ysParam}::float8[])[y + 1], (${xsParam}::float8[])[x + 2], (${ysParam}::float8[])[y + 2], 4326) AS geom
    FROM generate_series(0, 4) x CROSS JOIN generate_series(0, 4) y`;
}

interface DemandImport extends DemandInputSource {
  layer: (typeof LAYERS)[number];
  id: string;
  rasterPath: string | null;
}

export async function readDemandGeography(
  db: DatabaseService,
  countryCode: string,
  bounds: Bounds,
  signal: AbortSignal,
  gridSize = 3,
  schoolFootprint?: { longitude: number; latitude: number; radiusKm: number },
  zoneAxes?: StudyZoneAxes,
): Promise<{
  sources: DemandInputSource[];
  zones: DemandZone[];
  warnings: string[];
  populationCells?: PopulationCells['cells'];
}> {
  const imports = await db.transaction(async (manager) => {
    await manager.query("SET LOCAL statement_timeout = '4s'");
    return manager.query<DemandImport[]>(
      `SELECT DISTINCT ON (layer) id, layer, source_key AS "sourceKey", version,
        reference_year AS "referenceYear", attribution, licence_url AS "licenceUrl",
        raster_path AS "rasterPath"
      FROM enrichment_imports
      WHERE country_code = $1 AND active AND data_class = 'production' AND layer = ANY($2::text[])
        AND ST_Covers(coverage, ST_MakeEnvelope($3,$4,$5,$6,4326))
      ORDER BY layer, reference_year DESC, fetched_at DESC, id`,
      [countryCode, LAYERS, ...bounds],
    );
  });
  const sources = imports.map(({ id: _id, rasterPath: _path, ...source }) => source);
  const missing = LAYERS.filter((layer) => !imports.some((source) => source.layer === layer));
  if (missing.length)
    return {
      sources,
      zones: [],
      warnings: [`No production import covers the study area for: ${missing.join(', ')}.`],
    };

  const population = imports.find((source) => source.layer === 'population')!;
  let raster: PopulationCells;
  try {
    raster = await readPopulationCells(population.rasterPath!, bounds, {
      maxCells: 200_000,
      timeoutMs: 10_000,
      signal,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof PopulationCellLimitError) throw new BadRequestException(error.message);
    if (error instanceof PopulationRasterCapacityError)
      throw new ServiceUnavailableException(error.message);
    if (isPopulationRasterReadError(error))
      throw new ServiceUnavailableException(
        'The imported WorldPop raster could not be read for this area. Ask the operator to repair or reimport the population reference, then retry.',
      );
    throw error;
  }
  signal.throwIfAborted();
  const zones = await db
    .transaction(async (manager) => {
      await manager.query(`SET LOCAL statement_timeout = '${NATIVE_POPULATION_QUERY_TIMEOUT}'`);
      const useAxes = Boolean(zoneAxes && gridSize === 5);
      const roadsId = imports.find((source) => source.layer === 'roads')!.id;
      const poisId = imports.find((source) => source.layer === 'pois')!.id;
      const rasterJson = JSON.stringify(raster.cells);
      const schoolLng = schoolFootprint?.longitude ?? (bounds[0] + bounds[2]) / 2;
      const schoolLat = schoolFootprint?.latitude ?? (bounds[1] + bounds[3]) / 2;
      const schoolRadius = schoolFootprint?.radiusKm ?? 0;

      const zonesCte = useAxes
        ? studyZonesCteSql('$1', '$2')
        : `SELECT y * $9::int + x + 1 AS id, ST_MakeEnvelope(
          $1::float8 + x * ($3::float8 - $1::float8) / $9::float8,
          $2::float8 + y * ($4::float8 - $2::float8) / $9::float8,
          $1::float8 + (x + 1) * ($3::float8 - $1::float8) / $9::float8,
          $2::float8 + (y + 1) * ($4::float8 - $2::float8) / $9::float8, 4326
        ) AS geom FROM generate_series(0,$9::int - 1) x CROSS JOIN generate_series(0,$9::int - 1) y`;
      const pRoads = useAxes ? '$3' : '$5';
      const pPois = useAxes ? '$4' : '$6';
      const pRaster = useAxes ? '$5' : '$7';
      const pCats = useAxes ? '$6' : '$8';
      const pSchoolLng = useAxes ? '$7' : '$10';
      const pSchoolLat = useAxes ? '$8' : '$11';
      const pSchoolRad = useAxes ? '$9' : '$12';
      const queryParams: unknown[] = useAxes && zoneAxes
        ? [
            [...zoneAxes.xs],
            [...zoneAxes.ys],
            roadsId,
            poisId,
            rasterJson,
            DEMAND_CATEGORIES,
            schoolLng,
            schoolLat,
            schoolRadius,
          ]
        : [
            ...bounds,
            roadsId,
            poisId,
            rasterJson,
            DEMAND_CATEGORIES,
            gridSize,
            schoolLng,
            schoolLat,
            schoolRadius,
          ];
      return manager.query<DemandZone[]>(
        `WITH zones AS (
        ${zonesCte}
      ), raw_cells AS MATERIALIZED (
        SELECT (value->>'value')::float8 AS residents,
          ST_SetSRID(ST_GeomFromGeoJSON((value->'geometry')::text),4326) AS geom
        FROM jsonb_array_elements(${pRaster}::jsonb) WHERE value->>'value' IS NOT NULL
      ), cells AS MATERIALIZED (
        SELECT *,ST_Area(geom::geography) AS cell_area, ST_Centroid(geom) AS cell_center FROM raw_cells
      ), cell_overlaps AS (
        SELECT z.id, c.residents, c.cell_area, c.cell_center,
          CASE WHEN ST_Covers(z.geom,c.geom) THEN c.cell_area
            ELSE ST_Area(ST_Intersection(z.geom,c.geom)::geography) END AS covered_area
        FROM zones z JOIN cells c ON z.geom && c.geom
      ), residents AS (
        SELECT id, sum(residents * covered_area / NULLIF(cell_area,0)) AS residents,
          sum(covered_area) AS known_area,
          CASE WHEN sum(GREATEST(0, residents) * covered_area / NULLIF(cell_area,0)) > 0 THEN
            ST_SetSRID(ST_MakePoint(
              sum(ST_X(cell_center) * GREATEST(0, residents) * covered_area / NULLIF(cell_area,0)) / sum(GREATEST(0, residents) * covered_area / NULLIF(cell_area,0)),
              sum(ST_Y(cell_center) * GREATEST(0, residents) * covered_area / NULLIF(cell_area,0)) / sum(GREATEST(0, residents) * covered_area / NULLIF(cell_area,0))
            ), 4326)
          END AS pop_anchor
        FROM cell_overlaps WHERE covered_area > 0 GROUP BY id
      ), assigned_places AS (
        SELECT DISTINCT ON (f.external_id) z.id, f.properties->>'category' AS category
        FROM zones z JOIN enrichment_features f
          ON f.import_id = ${pPois} AND f.geom && z.geom
        WHERE f.properties->>'category' = ANY(${pCats}::text[])
          AND ST_Covers(z.geom, ST_PointOnSurface(f.geom))
        ORDER BY f.external_id, z.id
      ), place_counts AS (
        SELECT id, category, count(*)::int AS count FROM assigned_places GROUP BY id, category
      ), places AS (
        SELECT id, jsonb_object_agg(category,count) AS categories FROM place_counts GROUP BY id
      )
      SELECT z.id, p.residents,
        jsonb_build_object('longitude',ST_X(COALESCE(p.pop_anchor, ST_Centroid(z.geom))),'latitude',ST_Y(COALESCE(p.pop_anchor, ST_Centroid(z.geom)))) AS center,
        (SELECT count(DISTINCT f.external_id)::int FROM enrichment_features f
          WHERE f.import_id=${pPois} AND f.properties->>'subcategory'='school' AND f.geom && z.geom
            AND ST_Covers(z.geom,ST_PointOnSurface(f.geom))) AS "schoolCount",
        (SELECT count(DISTINCT f.external_id)::int FROM enrichment_features f
          WHERE f.import_id=${pPois} AND f.properties->>'subcategory'='school' AND f.geom && z.geom
            AND ST_Covers(z.geom,ST_PointOnSurface(f.geom)) AND
            ST_DWithin(ST_PointOnSurface(f.geom)::geography,ST_SetSRID(ST_MakePoint(${pSchoolLng},${pSchoolLat}),4326)::geography,${pSchoolRad}::float8*1000)) AS "selectedSchoolCount",
        LEAST(1, COALESCE(p.known_area,0) / ST_Area(z.geom::geography)) AS "populationCoverage",
        CASE WHEN road.point IS NOT NULL THEN jsonb_build_object(
          'longitude', ST_X(road.point), 'latitude', ST_Y(road.point)
        ) END AS "roadPoint",
        COALESCE(a.categories,'{}'::jsonb) AS places
      FROM zones z LEFT JOIN residents p USING (id) LEFT JOIN places a USING (id)
      LEFT JOIN LATERAL (
        SELECT ST_ClosestPoint(ST_Intersection(r.geom,z.geom), COALESCE(p.pop_anchor, ST_Centroid(z.geom))) AS point
        FROM enrichment_features r
        WHERE r.import_id = ${pRoads} AND ST_Intersects(r.geom,z.geom)
          AND r.properties->>'roadClass' IN ('primary','secondary','tertiary','trunk','residential','unclassified')
          AND COALESCE(r.properties->>'access','yes') IN ('yes','permissive','designated')
          AND COALESCE(r.properties->>'motorVehicle','yes') IN ('yes','permissive','designated')
        ORDER BY ST_Distance(r.geom::geography, COALESCE(p.pop_anchor, ST_Centroid(z.geom))::geography), r.external_id
        LIMIT 1
      ) road ON true
      ORDER BY z.id`,
        queryParams,
      );
    })
    .catch((error: unknown) => {
      signal.throwIfAborted();
      if (error && typeof error === 'object' && 'code' in error && error.code === '57014')
        throw new ServiceUnavailableException(
          'Population aggregation timed out for this study area. Retry when the service is less busy or choose a smaller area.',
        );
      throw error;
    });
  signal.throwIfAborted();
  return { sources, zones, warnings: raster.warnings, populationCells: raster.cells };
}
