import { Injectable } from '@nestjs/common';
import type {
  PlanningLocationNode,
  PlanningLocationSearchResponse,
} from '@abonten/contracts/planning-study';
import { DatabaseService } from '../common/database.service';
import { BillboardSiteEntity } from '../common/entities/billboard-site.entity';
import { SUPPORTED_MARKETS, findMarket } from '../common/supported-markets';
import { countryFor } from '../enrichment/registry';
import { demoVisibilitySql } from '../common/demo-inventory';

interface CachedAdminHierarchy {
  signature: string;
  admin1: {
    id: string;
    shapeId: string;
    countryCode: string;
    name: string;
    center: { latitude: number; longitude: number };
    bbox: [number, number, number, number];
  }[];
  admin2: {
    id: string;
    shapeId: string;
    countryCode: string;
    name: string;
    parentId?: string;
    parentName?: string;
    center: { latitude: number; longitude: number };
    bbox: [number, number, number, number];
  }[];
}

export interface ParsedLocationFilter {
  countries: string[];
  admin1ShapeIds: { countryCode: string; shapeId: string }[];
  admin2ShapeIds: { countryCode: string; shapeId: string }[];
  marketIds: string[];
}

export function parseLocationIds(rawIds: string[]): ParsedLocationFilter {
  const result: ParsedLocationFilter = {
    countries: [],
    admin1ShapeIds: [],
    admin2ShapeIds: [],
    marketIds: [],
  };
  for (const raw of rawIds) {
    const id = raw.trim();
    if (!id) continue;
    if (id.startsWith('country:')) {
      const code = id.slice('country:'.length).toUpperCase();
      const market = findMarket(code);
      if (market && !result.countries.includes(market.name)) result.countries.push(market.name);
    } else if (id.startsWith('adm1:')) {
      const parts = id.split(':');
      if (parts.length >= 3) {
        result.admin1ShapeIds.push({
          countryCode: parts[1].toUpperCase(),
          shapeId: parts.slice(2).join(':'),
        });
      }
    } else if (id.startsWith('adm2:')) {
      const parts = id.split(':');
      if (parts.length >= 3) {
        result.admin2ShapeIds.push({
          countryCode: parts[1].toUpperCase(),
          shapeId: parts.slice(2).join(':'),
        });
      }
    } else if (id.startsWith('market:')) {
      const uuid = id.slice('market:'.length);
      if (/^[0-9a-f-]{36}$/i.test(uuid) && !result.marketIds.includes(uuid)) {
        result.marketIds.push(uuid);
      }
    }
  }
  return result;
}

@Injectable()
export class MarketplaceLocationsService {
  private hierarchyCache?: CachedAdminHierarchy;

  constructor(private readonly db: DatabaseService) {}

  private async loadAdminHierarchy(): Promise<CachedAdminHierarchy> {
    const repo = await this.db.repo(BillboardSiteEntity);
    const activeImports: { id: string; country_code: string; layer: string }[] = await repo
      .query(
        `SELECT id, country_code, layer FROM enrichment_imports
         WHERE active = true AND data_class = 'production' AND layer IN ('admin1', 'admin2')
         ORDER BY country_code, layer, id`,
      )
      .catch(() => []);
    const sig = activeImports.map((r) => r.id).join(',');
    if (this.hierarchyCache && this.hierarchyCache.signature === sig) {
      return this.hierarchyCache;
    }
    if (!activeImports.length) {
      this.hierarchyCache = { signature: '', admin1: [], admin2: [] };
      return this.hierarchyCache;
    }

    const a1Rows: {
      country_code: string;
      external_id: string;
      name: string;
      lat: number;
      lng: number;
      xmin: number;
      ymin: number;
      xmax: number;
      ymax: number;
    }[] = await repo.query(
      `SELECT ei.country_code, ef.external_id, COALESCE(ef.properties->>'name', ef.external_id) AS name,
              ST_Y(ST_PointOnSurface(ef.geom))::float8 AS lat,
              ST_X(ST_PointOnSurface(ef.geom))::float8 AS lng,
              ST_XMin(ef.geom)::float8 AS xmin, ST_YMin(ef.geom)::float8 AS ymin,
              ST_XMax(ef.geom)::float8 AS xmax, ST_YMax(ef.geom)::float8 AS ymax
       FROM enrichment_features ef
       JOIN enrichment_imports ei ON ei.id = ef.import_id
       WHERE ei.active = true AND ei.data_class = 'production' AND ei.layer = 'admin1'
       ORDER BY ei.country_code, name`,
    );

    // Derive ADM2 -> ADM1 parenting by max geographic intersection area (handles producer border mismatches in GH/CM).
    const a2Rows: {
      country_code: string;
      external_id: string;
      name: string;
      parent_shape_id: string | null;
      parent_name: string | null;
      lat: number;
      lng: number;
      xmin: number;
      ymin: number;
      xmax: number;
      ymax: number;
    }[] = await repo.query(
      `SELECT ei2.country_code, ef2.external_id, COALESCE(ef2.properties->>'name', ef2.external_id) AS name,
              p.parent_shape_id, p.parent_name,
              ST_Y(ST_PointOnSurface(ef2.geom))::float8 AS lat,
              ST_X(ST_PointOnSurface(ef2.geom))::float8 AS lng,
              ST_XMin(ef2.geom)::float8 AS xmin, ST_YMin(ef2.geom)::float8 AS ymin,
              ST_XMax(ef2.geom)::float8 AS xmax, ST_YMax(ef2.geom)::float8 AS ymax
       FROM enrichment_features ef2
       JOIN enrichment_imports ei2 ON ei2.id = ef2.import_id
       LEFT JOIN LATERAL (
         SELECT ef1.external_id AS parent_shape_id,
                COALESCE(ef1.properties->>'name', ef1.external_id) AS parent_name
         FROM enrichment_features ef1
         JOIN enrichment_imports ei1 ON ei1.id = ef1.import_id
         WHERE ei1.active = true AND ei1.data_class = 'production'
           AND ei1.layer = 'admin1' AND ei1.country_code = ei2.country_code
           AND ST_Intersects(ef1.geom, ef2.geom)
         ORDER BY ST_Area(ST_Intersection(ef1.geom, ef2.geom)::geography) DESC
         LIMIT 1
       ) p ON true
       WHERE ei2.active = true AND ei2.data_class = 'production' AND ei2.layer = 'admin2'
       ORDER BY ei2.country_code, p.parent_name NULLS LAST, name`,
    );

    this.hierarchyCache = {
      signature: sig,
      admin1: a1Rows.map((r) => ({
        id: `adm1:${r.country_code}:${r.external_id}`,
        shapeId: r.external_id,
        countryCode: r.country_code,
        name: r.name,
        center: { latitude: r.lat, longitude: r.lng },
        bbox: [r.xmin, r.ymin, r.xmax, r.ymax],
      })),
      admin2: a2Rows.map((r) => ({
        id: `adm2:${r.country_code}:${r.external_id}`,
        shapeId: r.external_id,
        countryCode: r.country_code,
        name: r.name,
        ...(r.parent_shape_id
          ? {
              parentId: `adm1:${r.country_code}:${r.parent_shape_id}`,
              parentName: r.parent_name ?? undefined,
            }
          : {}),
        center: { latitude: r.lat, longitude: r.lng },
        bbox: [r.xmin, r.ymin, r.xmax, r.ymax],
      })),
    };
    return this.hierarchyCache;
  }

  async listLocations(
    query: { country?: string; search?: string; parentId?: string },
    orgId?: string,
  ): Promise<PlanningLocationSearchResponse> {
    const repo = await this.db.repo(BillboardSiteEntity);
    const hierarchy = await this.loadAdminHierarchy();
    const countryFilter = query.country ? findMarket(query.country)?.code : undefined;
    const searchLower = query.search?.trim().toLowerCase() ?? '';

    // Load live listed site counts mapped to country, market, admin1, and admin2 via PostGIS (with 200m coastal fallback).
    const siteStats: {
      country: string;
      market_id: string | null;
      is_partner: boolean;
      face_count: number;
      adm1_id: string | null;
      adm2_id: string | null;
      lat: number;
      lng: number;
    }[] = await repo.query(
      `SELECT s.country, s.market_id,
              (s.demo_agency_id IS NULL AND s.research_agency_id IS NULL) AS is_partner,
              (SELECT count(*)::int FROM site_faces f WHERE f.site_id = s.id::text AND f.bookable) AS face_count,
              s.latitude::float8 AS lat, s.longitude::float8 AS lng,
              (SELECT ei.country_code || ':' || ef.external_id
               FROM enrichment_features ef
               JOIN enrichment_imports ei ON ei.id = ef.import_id
               WHERE ei.active = true AND ei.data_class = 'production' AND ei.layer = 'admin1'
                 AND ST_DWithin(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002)
               ORDER BY ST_Covers(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)) DESC,
                        ST_Distance(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)) ASC
               LIMIT 1) AS adm1_id,
              (SELECT ei.country_code || ':' || ef.external_id
               FROM enrichment_features ef
               JOIN enrichment_imports ei ON ei.id = ef.import_id
               WHERE ei.active = true AND ei.data_class = 'production' AND ei.layer = 'admin2'
                 AND ST_DWithin(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002)
               ORDER BY ST_Covers(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)) DESC,
                        ST_Distance(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)) ASC
               LIMIT 1) AS adm2_id
       FROM billboard_sites s
       WHERE s.status = 'listed' AND ${demoVisibilitySql('s', '$1')}`,
      [orgId ?? null],
    );

    const countryCounts = new Map<string, { partnerSites: number; partnerFaces: number; totalSites: number }>();
    const marketCounts = new Map<
      string,
      { partnerSites: number; partnerFaces: number; totalSites: number; lats: number[]; lngs: number[] }
    >();
    const adm1Counts = new Map<string, { partnerSites: number; partnerFaces: number; totalSites: number }>();
    const adm2Counts = new Map<string, { partnerSites: number; partnerFaces: number; totalSites: number }>();

    const bump = (
      map: Map<string, { partnerSites: number; partnerFaces: number; totalSites: number }>,
      key: string,
      isPartner: boolean,
      faces: number,
    ) => {
      const cur = map.get(key) ?? { partnerSites: 0, partnerFaces: 0, totalSites: 0 };
      cur.totalSites += 1;
      if (isPartner) {
        cur.partnerSites += 1;
        cur.partnerFaces += faces;
      }
      map.set(key, cur);
    };

    for (const row of siteStats) {
      const m = findMarket(row.country);
      if (m) bump(countryCounts, m.code, row.is_partner, row.face_count);
      if (row.market_id) {
        const cur = marketCounts.get(row.market_id) ?? {
          partnerSites: 0,
          partnerFaces: 0,
          totalSites: 0,
          lats: [],
          lngs: [],
        };
        cur.totalSites += 1;
        if (row.is_partner) {
          cur.partnerSites += 1;
          cur.partnerFaces += row.face_count;
        }
        if (Number.isFinite(row.lat) && Number.isFinite(row.lng)) {
          cur.lats.push(row.lat);
          cur.lngs.push(row.lng);
        }
        marketCounts.set(row.market_id, cur);
      }
      if (row.adm1_id) bump(adm1Counts, `adm1:${row.adm1_id}`, row.is_partner, row.face_count);
      if (row.adm2_id) bump(adm2Counts, `adm2:${row.adm2_id}`, row.is_partner, row.face_count);
    }

    const dbMarkets: { id: string; name: string; country: string }[] = await repo
      .query(`SELECT id, name, country FROM markets ORDER BY country, name`)
      .catch(() => []);

    const MARKET_FALLBACK_CENTERS: Record<string, { latitude: number; longitude: number }> = {
      'Lagos Mainland': { latitude: 6.565, longitude: 3.356 },
      'Lagos Island': { latitude: 6.447, longitude: 3.455 },
      'Abuja FCT': { latitude: 9.0765, longitude: 7.3986 },
      'Port Harcourt': { latitude: 4.8156, longitude: 7.0498 },
      'Accra Metro': { latitude: 5.6037, longitude: -0.187 },
      'Kumasi Metro': { latitude: 6.6885, longitude: -1.6244 },
      'Douala Metro': { latitude: 4.0511, longitude: 9.7679 },
    };

    const matchesSearch = (name: string, parentName?: string) => {
      if (!searchLower) return true;
      return (
        name.toLowerCase().includes(searchLower) ||
        Boolean(parentName && parentName.toLowerCase().includes(searchLower))
      );
    };

    const countries: PlanningLocationNode[] = SUPPORTED_MARKETS.filter(
      (m) => (!countryFilter || m.code === countryFilter) && matchesSearch(m.name),
    ).map((m) => {
      const c = countryCounts.get(m.code) ?? { partnerSites: 0, partnerFaces: 0, totalSites: 0 };
      const reg = countryFor(m.code);
      return {
        id: `country:${m.code}`,
        kind: 'country' as const,
        countryCode: m.code,
        name: m.name,
        center: { latitude: m.center[1], longitude: m.center[0] },
        ...(reg ? { bbox: [reg.bbox[0], reg.bbox[1], reg.bbox[2], reg.bbox[3]] as [number, number, number, number] } : {}),
        listedPartnerSites: c.partnerSites,
        listedPartnerFaces: c.partnerFaces,
        totalListedSites: c.totalSites,
      };
    });

    const markets: PlanningLocationNode[] = dbMarkets
      .map((m) => {
        const mc = findMarket(m.country);
        if (!mc) return null;
        if (countryFilter && mc.code !== countryFilter) return null;
        if (!matchesSearch(m.name, mc.name)) return null;
        const stats = marketCounts.get(m.id);
        const center =
          stats && stats.lats.length
            ? {
                latitude: stats.lats.reduce((a, b) => a + b, 0) / stats.lats.length,
                longitude: stats.lngs.reduce((a, b) => a + b, 0) / stats.lngs.length,
              }
            : (MARKET_FALLBACK_CENTERS[m.name] ?? {
                latitude: mc.center[1],
                longitude: mc.center[0],
              });
        return {
          id: `market:${m.id}`,
          kind: 'market' as const,
          countryCode: mc.code,
          name: m.name,
          parentId: `country:${mc.code}`,
          parentName: mc.name,
          center,
          listedPartnerSites: stats?.partnerSites ?? 0,
          listedPartnerFaces: stats?.partnerFaces ?? 0,
          totalListedSites: stats?.totalSites ?? 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .sort((a, b) => b.listedPartnerSites - a.listedPartnerSites || a.name.localeCompare(b.name));

    const admin1: PlanningLocationNode[] = hierarchy.admin1
      .filter((a) => {
        if (countryFilter && a.countryCode !== countryFilter) return false;
        if (query.parentId && query.parentId !== `country:${a.countryCode}`) return false;
        const countryName = findMarket(a.countryCode)?.name;
        return matchesSearch(a.name, countryName);
      })
      .map((a) => {
        const c = adm1Counts.get(a.id) ?? { partnerSites: 0, partnerFaces: 0, totalSites: 0 };
        const countryName = findMarket(a.countryCode)?.name;
        return {
          id: a.id,
          kind: 'adm1' as const,
          countryCode: a.countryCode,
          name: a.name,
          parentId: `country:${a.countryCode}`,
          parentName: countryName,
          center: a.center,
          bbox: a.bbox,
          listedPartnerSites: c.partnerSites,
          listedPartnerFaces: c.partnerFaces,
          totalListedSites: c.totalSites,
        };
      })
      .sort((a, b) => b.listedPartnerSites - a.listedPartnerSites || a.name.localeCompare(b.name));

    const admin2: PlanningLocationNode[] = hierarchy.admin2
      .filter((a) => {
        if (countryFilter && a.countryCode !== countryFilter) return false;
        if (query.parentId && a.parentId !== query.parentId) return false;
        return matchesSearch(a.name, a.parentName);
      })
      .map((a) => {
        const c = adm2Counts.get(a.id) ?? { partnerSites: 0, partnerFaces: 0, totalSites: 0 };
        return {
          id: a.id,
          kind: 'adm2' as const,
          countryCode: a.countryCode,
          name: a.name,
          ...(a.parentId ? { parentId: a.parentId } : {}),
          ...(a.parentName ? { parentName: a.parentName } : {}),
          center: a.center,
          bbox: a.bbox,
          listedPartnerSites: c.partnerSites,
          listedPartnerFaces: c.partnerFaces,
          totalListedSites: c.totalSites,
        };
      })
      .sort((a, b) => b.listedPartnerSites - a.listedPartnerSites || a.name.localeCompare(b.name));

    return {
      countries,
      markets,
      admin1,
      admin2: searchLower || query.parentId ? admin2.slice(0, 120) : admin2.filter((a) => a.totalListedSites > 0).slice(0, 60),
    };
  }
}
