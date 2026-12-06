import { BadRequestException, ForbiddenException, Injectable } from '@nestjs/common';
import type {
  CustomPoiPin,
  PoiCategoryId,
  PoiCategoryMeta,
  PoiStrategyRequest,
  PoiStrategyResponse,
  StrategyInterceptFace,
  StrategyPoiFeature,
  StrategyScenarioId,
  StrategyScenarioSummary,
} from '@abonten/contracts/poi-strategy';
import type { EntityManager } from 'typeorm';
import type { AuthenticatedUser } from '../auth/authenticated-user';
import { DatabaseService } from '../common/database.service';
import { ExchangeRatesService } from '../inventory/exchange-rates.service';
import { findMarket } from '../common/supported-markets';
import { buildCsvBuffer, buildExecutivePdf } from '../reporting/pdf-report.builder';

export interface StrategyActor {
  user: Pick<AuthenticatedUser, 'userId'> & Partial<AuthenticatedUser>;
  orgId: string;
}

interface PoiCategoryDef {
  id: PoiCategoryId;
  labelEn: string;
  labelFr: string;
  descriptionEn: string;
  descriptionFr: string;
  sqlPredicate: string;
}

const POI_CATEGORY_DEFS: PoiCategoryDef[] = [
  {
    id: 'supermarkets',
    labelEn: 'Mega Supermarkets',
    labelFr: 'Supermarchés & Hypermarchés',
    descriptionEn: 'Supermarkets, hypermarkets, and department stores (Shoprite, Spar, Justrite, Melcom).',
    descriptionFr: 'Supermarchés, hypermarchés et grands magasins.',
    sqlPredicate: `(f.properties->>'category' = 'shopping' AND (f.properties->>'subcategory' IN ('supermarket','department_store','wholesale','hypermarket') OR f.properties->>'name' ~* '(shoprite|spar|just ?rite|ebeano|hubmart|jendol|melcom|supermarket|hypermarket|blenco|prince ebeano|game stores|carrefour|auchan|casino|prosuma|mahima)'))`,
  },
  {
    id: 'malls',
    labelEn: 'Shopping Malls',
    labelFr: 'Centres commerciaux',
    descriptionEn: 'Major enclosed malls and retail plazas.',
    descriptionFr: 'Grands centres commerciaux et galeries marchandes.',
    sqlPredicate: `(f.properties->>'category' = 'shopping' AND (f.properties->>'subcategory' IN ('mall','shopping_centre') OR f.properties->>'name' ~* '(mall|plaza|galleria|palms|novare|circle mall|city mall|accra mall|west hills)'))`,
  },
  {
    id: 'open_markets',
    labelEn: 'Open Markets',
    labelFr: 'Marchés ouverts',
    descriptionEn: 'High-footfall traditional and wholesale markets.',
    descriptionFr: 'Marchés traditionnels et de gros à fort trafic.',
    sqlPredicate: `(f.properties->>'subcategory' = 'marketplace' OR (f.properties->>'category' = 'shopping' AND f.properties->>'name' ~* '\\mmarket\\M'))`,
  },
  {
    id: 'education',
    labelEn: 'Schools & Universities',
    labelFr: 'Écoles & Universités',
    descriptionEn: 'Universities, polytechnics, colleges, and schools.',
    descriptionFr: 'Universités, collèges et établissements scolaires.',
    sqlPredicate: `(f.properties->>'category' = 'education')`,
  },
  {
    id: 'banks',
    labelEn: 'Banks & Fintech Hubs',
    labelFr: 'Banques & Agences',
    descriptionEn: 'Commercial bank branches and financial districts.',
    descriptionFr: 'Agences bancaires et pôles financiers.',
    sqlPredicate: `(f.properties->>'category' IN ('bank','money_transfer'))`,
  },
  {
    id: 'healthcare',
    labelEn: 'Hospitals & Pharmacies',
    labelFr: 'Hôpitaux & Pharmacies',
    descriptionEn: 'Hospitals, clinics, and pharmacies.',
    descriptionFr: 'Hôpitaux, cliniques et pharmacies.',
    sqlPredicate: `(f.properties->>'category' = 'healthcare')`,
  },
  {
    id: 'food_and_drink',
    labelEn: 'QSR & Dining',
    labelFr: 'Restauration & QSR',
    descriptionEn: 'Fast food, cafes, restaurants, and nightlife hubs.',
    descriptionFr: 'Restauration rapide, cafés et restaurants.',
    sqlPredicate: `(f.properties->>'category' = 'food_and_drink')`,
  },
  {
    id: 'fuel_and_transit',
    labelEn: 'Fuel & Transit Hubs',
    labelFr: 'Stations & Transport',
    descriptionEn: 'Fuel stations, major bus terminals, BRT stops, and airports.',
    descriptionFr: 'Stations-service, gares routières, BRT et aéroports.',
    sqlPredicate: `(f.properties->>'category' = 'transport' AND f.properties->>'subcategory' IN ('fuel','bus_station','ferry_terminal','aerodrome','station','terminal'))`,
  },
  {
    id: 'religious',
    labelEn: 'Religious Centres',
    labelFr: 'Lieux de culte',
    descriptionEn: 'Major churches, mosques, and congregation centres.',
    descriptionFr: 'Églises, mosquées et centres de rassemblement.',
    sqlPredicate: `(f.properties->>'category' = 'religious')`,
  },
];

const CATEGORY_MAP = new Map(POI_CATEGORY_DEFS.map((d) => [d.id, d]));

const COUNTRY_NAME_TO_ISO: Record<string, string> = {
  nigeria: 'NG',
  ng: 'NG',
  ghana: 'GH',
  gh: 'GH',
  cameroon: 'CM',
  cameroun: 'CM',
  cm: 'CM',
  benin: 'BJ',
  bénin: 'BJ',
  bj: 'BJ',
  "côte d'ivoire": 'CI',
  "cote d'ivoire": 'CI',
  'ivory coast': 'CI',
  ci: 'CI',
};

const CITY_BBOX: Record<string, { minLat: number; maxLat: number; minLng: number; maxLng: number }> = {
  lagos: { minLat: 6.35, maxLat: 6.72, minLng: 3.12, maxLng: 3.70 },
  abuja: { minLat: 8.85, maxLat: 9.20, minLng: 7.25, maxLng: 7.65 },
  accra: { minLat: 5.48, maxLat: 5.76, minLng: -0.38, maxLng: 0.05 },
  douala: { minLat: 3.95, maxLat: 4.16, minLng: 9.62, maxLng: 9.84 },
  abidjan: { minLat: 5.22, maxLat: 5.48, minLng: -4.16, maxLng: -3.86 },
  cotonou: { minLat: 6.32, maxLat: 6.44, minLng: 2.32, maxLng: 2.50 },
};

function resolveCountryCode(country: string): { code: string; name: string } {
  const m = findMarket(country);
  if (m) return { code: m.code, name: m.name };
  const key = (country || 'Nigeria').trim().toLowerCase();
  const code = COUNTRY_NAME_TO_ISO[key] ?? 'NG';
  const name =
    code === 'GH'
      ? 'Ghana'
      : code === 'CM'
        ? 'Cameroon'
        : code === 'BJ'
          ? 'Benin'
          : code === 'CI'
            ? "Côte d'Ivoire"
            : 'Nigeria';
  return { code, name };
}

function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6_371_000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function sanitizePoiLabel(raw: string | null | undefined, fallback: string): string {
  const cleaned = (raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/^[=+\-@]+/, '')
    .trim();
  return cleaned ? cleaned.slice(0, 120) : fallback;
}

interface RawPoiRow {
  external_id: string;
  name: string | null;
  category: string | null;
  subcategory: string | null;
  matched_category?: string | null;
  lat: string | number;
  lng: string | number;
  import_version: string | null;
}

interface RawFaceRow {
  site_id: string;
  face_id: string;
  site_code: string;
  site_name: string;
  face_label: string;
  city: string | null;
  country: string;
  format: string;
  width: string | number | null;
  height: string | number | null;
  units: string | null;
  illumination_type: string | null;
  latitude: string | number;
  longitude: string | number;
  address: string | null;
  region: string | null;
  has_conflict: boolean;
}

interface RawRateRow {
  site_id: string;
  face_id: string | null;
  currency: string;
  rates: {
    perDay?: number | string | null;
    perWeek?: number | string | null;
    perMonth?: number | string | null;
  } | null;
}

@Injectable()
export class PoiStrategyService {
  constructor(
    private readonly db: DatabaseService,
    private readonly fx: ExchangeRatesService,
  ) {}

  private async assertAuthorizedOrg(manager: EntityManager, actor: StrategyActor): Promise<void> {
    if (!actor.orgId) {
      throw new ForbiddenException('Active organization context is required.');
    }
    const rows: { type: string; status: string }[] = await manager.query(
      `SELECT o.type, o.status
         FROM organizations o
         JOIN memberships m ON m.organization_id::text = o.id::text
        WHERE o.id::text = $1
          AND m.user_id::text = $2
          AND m.status = 'active'
          AND o.status = 'active'
        LIMIT 1`,
      [actor.orgId, actor.user.userId],
    );
    if (!rows[0] || !['agency', 'platform', 'brand'].includes(rows[0].type)) {
      throw new ForbiddenException('Active agency or platform membership is required for POI strategy planning.');
    }
  }

  async listCategories(
    actor: StrategyActor,
    countryInput = 'Nigeria',
    city?: string,
  ): Promise<{ country: string; countryCode: string; importVersion: string | null; categories: PoiCategoryMeta[] }> {
    const { code, name } = resolveCountryCode(countryInput);
    const bbox = city ? CITY_BBOX[city.trim().toLowerCase()] : undefined;

    return this.db.transaction(async (manager) => {
      await this.assertAuthorizedOrg(manager, actor);
      const impRows: { id: string; version: string }[] = await manager.query(
        `SELECT id, version
           FROM enrichment_imports
          WHERE country_code = $1
            AND layer = 'pois'
            AND data_class = 'production'
            AND active = true
          LIMIT 1`,
        [code],
      );
      if (!impRows[0]) {
        return {
          country: name,
          countryCode: code,
          importVersion: null,
          categories: POI_CATEGORY_DEFS.map((d) => ({
            id: d.id,
            labelEn: d.labelEn,
            labelFr: d.labelFr,
            descriptionEn: d.descriptionEn,
            descriptionFr: d.descriptionFr,
            count: 0,
          })),
        };
      }
      const importId = impRows[0].id;
      const bboxSql = bbox
        ? ` AND ST_Intersects(f.geom, ST_MakeEnvelope(${bbox.minLng}, ${bbox.minLat}, ${bbox.maxLng}, ${bbox.maxLat}, 4326))`
        : '';

      const countExprs = POI_CATEGORY_DEFS.map(
        (d) => `COUNT(*) FILTER (WHERE ${d.sqlPredicate})::int AS "${d.id}"`,
      ).join(', ');

      const countsRow: Record<string, number>[] = await manager.query(
        `SELECT ${countExprs}
           FROM enrichment_features f
          WHERE f.import_id = $1${bboxSql}`,
        [importId],
      );
      const row = countsRow[0] ?? {};

      return {
        country: name,
        countryCode: code,
        importVersion: impRows[0].version,
        categories: POI_CATEGORY_DEFS.map((d) => ({
          id: d.id,
          labelEn: d.labelEn,
          labelFr: d.labelFr,
          descriptionEn: d.descriptionEn,
          descriptionFr: d.descriptionFr,
          count: Number(row[d.id] ?? 0),
        })),
      };
    });
  }

  async evaluateStrategy(
    actor: StrategyActor,
    req: PoiStrategyRequest,
  ): Promise<PoiStrategyResponse> {
    const { code: countryCode, name: countryName } = resolveCountryCode(req.country || 'Nigeria');
    const radiusMeters: 250 | 500 | 1000 =
      req.radiusMeters === 250 || req.radiusMeters === 1000 ? req.radiusMeters : 500;
    const budget = Number(req.budget);
    if (!Number.isFinite(budget) || budget <= 0 || budget > 100_000_000_000) {
      throw new BadRequestException('Budget must be a positive number.');
    }
    const currency = (req.currency || 'NGN').trim().toUpperCase();
    const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
    const startDate = req.startDate
      ? String(req.startDate).trim()
      : new Date().toISOString().slice(0, 10);
    const endDate = req.endDate
      ? String(req.endDate).trim()
      : new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10);
    if (!ISO_DATE_RE.test(startDate) || !ISO_DATE_RE.test(endDate)) {
      throw new BadRequestException('Campaign startDate and endDate must be valid YYYY-MM-DD dates.');
    }
    const startMs = Date.parse(`${startDate}T00:00:00Z`);
    const endMs = Date.parse(`${endDate}T00:00:00Z`);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      throw new BadRequestException('Campaign endDate must be strictly after startDate.');
    }
    const flightDays = Math.min(365, Math.max(1, Math.round((endMs - startMs) / 86_400_000)));
    const activeScenarioId: StrategyScenarioId =
      req.activeScenario === 'city_reach' || req.activeScenario === 'blended'
        ? req.activeScenario
        : 'poi_proximity';
    const rawPoiWeight = req.poiWeight ?? 0.6;
    const normalizedPoiWeight = rawPoiWeight > 1 ? rawPoiWeight / 100 : rawPoiWeight;
    const poiWeight = Math.min(0.95, Math.max(0.05, normalizedPoiWeight));
    const includeFloorReserve = req.includeFloorReserve !== false;
    const floorReservePerGap =
      typeof req.floorReservePerGap === 'number' && Number.isFinite(req.floorReservePerGap) && req.floorReservePerGap >= 0
        ? req.floorReservePerGap
        : Math.round(Math.min(budget * 0.06, currency === 'NGN' ? 900_000 : currency === 'GHS' ? 12_000 : 1_500));
    const maxPois = Math.min(120, Math.max(10, req.maxPois ?? 60));
    const categories = (req.categories?.length ? req.categories : ['supermarkets']).filter(
      (c): c is PoiCategoryId => c === 'custom' || CATEGORY_MAP.has(c as PoiCategoryId),
    );
    const cityClean = req.city?.trim() || null;
    const bbox = cityClean ? CITY_BBOX[cityClean.toLowerCase()] : undefined;

    if ((req.customPins?.length ?? 0) > 200) {
      throw new BadRequestException('Upload at most 200 custom store pins per strategy evaluation.');
    }

    // Phase 1 (DB transaction): authorize org and read OSM POIs + eligible faces + active rate cards
    const dbData = await this.db.transaction(async (manager) => {
      await this.assertAuthorizedOrg(manager, actor);

      // 1. Load active production OSM POI import for target country
      const impRows: {
        id: string;
        version: string;
        reference_year: number;
        feature_count: number;
        warnings: string[];
      }[] = await manager.query(
        `SELECT id, version, reference_year, feature_count, warnings
           FROM enrichment_imports
          WHERE country_code = $1
            AND layer = 'pois'
            AND data_class = 'production'
            AND active = true
          LIMIT 1`,
        [countryCode],
      );
      const imp = impRows[0] ?? null;
      const warnings: string[] = [];

      // 2. Resolve map-sourced OSM POIs
      const rawPois: Array<{
        id: string;
        name: string;
        category: PoiCategoryId;
        rawCategory: string;
        subcategory: string | null;
        latitude: number;
        longitude: number;
        source: 'osm' | 'custom';
        sourceVersion: string | null;
      }> = [];

      const osmCategories = categories.filter((c) => c !== 'custom');
      const chainQuery = req.chainQuery?.trim() ?? '';

      if (imp && osmCategories.length > 0) {
        const catPredicates = osmCategories
          .map((cid) => CATEGORY_MAP.get(cid)?.sqlPredicate)
          .filter((p): p is string => Boolean(p));

        const params: unknown[] = [imp.id];
        let whereSql = `f.import_id = $1 AND (${catPredicates.join(' OR ')})`;

        if (bbox) {
          whereSql += ` AND ST_Intersects(f.geom, ST_MakeEnvelope(${bbox.minLng}, ${bbox.minLat}, ${bbox.maxLng}, ${bbox.maxLat}, 4326))`;
        }
        if (chainQuery) {
          const tokens = chainQuery
            .split(/[,;|]+/)
            .map((t) => t.trim())
            .filter((t) => t.length >= 2)
            .slice(0, 12);
          if (tokens.length > 0) {
            const chainParts = tokens.map((tok) => {
              params.push(`%${tok}%`);
              return `COALESCE(f.properties->>'name', '') ILIKE $${params.length}`;
            });
            whereSql += ` AND (${chainParts.join(' OR ')})`;
          }
        }

        // Prioritize named venues first so planners see real recognizable places,
        // and retain the actual matching POI category per feature
        const matchedCatCase = osmCategories
          .map((catId) => {
            const pred = CATEGORY_MAP.get(catId)?.sqlPredicate;
            return pred ? `WHEN ${pred} THEN '${catId}'` : null;
          })
          .filter(Boolean)
          .join(' ');
        const matchedCatExpr = matchedCatCase
          ? `CASE ${matchedCatCase} ELSE '${osmCategories[0] ?? 'supermarkets'}' END`
          : `'${osmCategories[0] ?? 'supermarkets'}'`;

        params.push(imp.version);
        const verIdx = params.length;
        const rows: RawPoiRow[] = await manager.query(
          `SELECT f.external_id,
                  f.properties->>'name' AS name,
                  f.properties->>'category' AS category,
                  f.properties->>'subcategory' AS subcategory,
                  ${matchedCatExpr} AS matched_category,
                  ST_Y(ST_Centroid(f.geom)) AS lat,
                  ST_X(ST_Centroid(f.geom)) AS lng,
                  $${verIdx}::text AS import_version
             FROM enrichment_features f
            WHERE ${whereSql}
            ORDER BY
              CASE WHEN COALESCE(trim(f.properties->>'name'), '') <> '' THEN 0 ELSE 1 END,
              CASE WHEN COALESCE(f.properties->>'name', '') ~* '(shoprite|spar|just ?rite|ebeano|hubmart|jendol|melcom|mall|plaza|city mall)' THEN 0 ELSE 1 END,
              f.external_id
            LIMIT ${maxPois * 3}`,
          params,
        );

        // Deduplicate multi-node OSM duplicates (same normalized name within 75m)
        const deduped: typeof rawPois = [];
        let truncatedOsm = false;
        for (const r of rows) {
          const lat = Number(r.lat);
          const lng = Number(r.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          const fallbackLabel =
            r.subcategory && r.subcategory !== 'yes'
              ? `${r.subcategory.replace(/_/g, ' ')} (OSM)`
              : `${(r.category ?? 'POI').replace(/_/g, ' ')} (OSM)`;
          const cleanName = sanitizePoiLabel(r.name, fallbackLabel);
          const normKey = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '');
          const isDup = deduped.some(
            (existing) =>
              existing.name.toLowerCase().replace(/[^a-z0-9]/g, '') === normKey &&
              haversineMeters(existing.latitude, existing.longitude, lat, lng) < 75,
          );
          if (isDup) continue;

          if (deduped.length >= maxPois) {
            truncatedOsm = true;
            break;
          }
          const matchedCat = (
            r.matched_category && CATEGORY_MAP.has(r.matched_category as PoiCategoryId)
              ? r.matched_category
              : (osmCategories[0] ?? 'supermarkets')
          ) as PoiCategoryId;
          deduped.push({
            id: `osm:${r.external_id}`,
            name: cleanName,
            category: matchedCat,
            rawCategory: r.category ?? 'shopping',
            subcategory: r.subcategory ?? null,
            latitude: Number(lat.toFixed(6)),
            longitude: Number(lng.toFixed(6)),
            source: 'osm',
            sourceVersion: r.import_version,
          });
        }
        if (truncatedOsm) {
          warnings.push(
            `Showing the top ${maxPois} deduplicated OSM POIs (named retail anchors prioritized). Narrow the city or chain filter to evaluate a specific subset.`,
          );
        }
        rawPois.push(...deduped);
      } else if (!imp && osmCategories.length > 0) {
        warnings.push(
          `No active production OSM POI import exists yet for ${countryName} (${countryCode}). Upload custom store pins or import OSM POIs to unlock map POI coverage.`,
        );
      }

      // 3. Merge validated tenant-scoped custom store pins (max 200) with collision-free IDs
      const validCustomPins: CustomPoiPin[] = req.customPins ?? [];
      let customCount = 0;
      for (let i = 0; i < validCustomPins.length; i++) {
        const pin = validCustomPins[i];
        const lat = Number(pin.latitude);
        const lng = Number(pin.longitude);
        if (
          pin.latitude === null ||
          pin.latitude === undefined ||
          pin.longitude === null ||
          pin.longitude === undefined ||
          !Number.isFinite(lat) ||
          !Number.isFinite(lng) ||
          Math.abs(lat) > 90 ||
          Math.abs(lng) > 180
        ) {
          continue;
        }
        customCount += 1;
        rawPois.push({
          id: `custom:${customCount}:${lat.toFixed(5)}:${lng.toFixed(5)}`,
          name: sanitizePoiLabel(pin.name, `Custom Store #${customCount}`),
          category: 'custom',
          rawCategory: pin.category?.trim() || 'custom_store',
          subcategory: pin.note?.trim() || null,
          latitude: Number(lat.toFixed(6)),
          longitude: Number(lng.toFixed(6)),
          source: 'custom',
          sourceVersion: 'client_uploaded',
        });
      }

      if (rawPois.length === 0) {
        warnings.push(
          'No POIs matched the selected category, chain filter, and geography. Try widening your chain filter, switching categories, or uploading a custom store CSV.',
        );
      } else {
        warnings.push(
          'OpenStreetMap POI completeness varies across WeCA corridors; an unmapped store does not guarantee absence of physical venues.',
        );
      }

      // 4. Load all authorized listed partner faces (strictly excluding demo & research overlays)
      const faceParams: unknown[] = [countryName, startDate, endDate];
      let cityFilterSql = '';
      if (cityClean) {
        faceParams.push(`%${cityClean}%`);
        cityFilterSql = ` AND COALESCE(s.city, '') ILIKE $${faceParams.length}`;
      }

      const faceRows: RawFaceRow[] = await manager.query(
        `SELECT s.id::text AS site_id,
                f.id::text AS face_id,
                s.code AS site_code,
                s.name AS site_name,
                f.face_label,
                s.city,
                s.country,
                s.format,
                COALESCE(f.width, s.width) AS width,
                COALESCE(f.height, s.height) AS height,
                COALESCE(f.units, s.units) AS units,
                s.illumination_type,
                s.latitude,
                s.longitude,
                s.address,
                s.region,
                (
                  EXISTS (
                    SELECT 1 FROM bookings b
                     WHERE b.face_id::text = f.id::text
                       AND b.status IN ('confirmed', 'live', 'held')
                       AND (b.status <> 'held' OR b.hold_expires_at IS NULL OR b.hold_expires_at > NOW())
                       AND b.start_date < $3::date
                       AND b.end_date > $2::date
                  )
                  OR EXISTS (
                    SELECT 1 FROM face_blackouts fb
                     WHERE fb.face_id::text = f.id::text
                       AND fb.start_date < $3::date
                       AND fb.end_date > $2::date
                  )
                ) AS has_conflict
           FROM site_faces f
           JOIN billboard_sites s ON s.id::text = f.site_id::text
          WHERE s.status = 'listed'
            AND f.bookable = true
            AND s.demo_agency_id IS NULL
            AND s.research_agency_id IS NULL
            AND (s.permit_expires_at IS NULL OR s.permit_expires_at >= $3::date)
            AND lower(s.country) = lower($1)${cityFilterSql}
          ORDER BY s.code ASC, f.face_label ASC`,
        faceParams,
      );

      // Load flight-valid active rate cards for these sites (full-flight coverage + min_booking_days)
      const siteIds = Array.from(new Set(faceRows.map((r) => r.site_id)));
      let rateRows: RawRateRow[] = [];
      if (siteIds.length > 0) {
        rateRows = await manager.query(
          `SELECT site_id::text AS site_id,
                  face_id::text AS face_id,
                  currency,
                  rates
             FROM rate_cards
            WHERE site_id::text = ANY($1::text[])
              AND effective_from <= $2::date
              AND (effective_to IS NULL OR effective_to >= $3::date)
              AND (min_booking_days IS NULL OR min_booking_days <= $4)
            ORDER BY effective_from DESC`,
          [siteIds, startDate, endDate, flightDays],
        );
      }

      return { imp, rawPois, customCount, warnings, faceRows, rateRows };
    });

    const { imp, rawPois, customCount, warnings, faceRows, rateRows } = dbData;
    const rateBySite = new Map<string, RawRateRow[]>();
    let needsFx = false;
    for (const r of rateRows) {
      const list = rateBySite.get(r.site_id) ?? [];
      list.push(r);
      rateBySite.set(r.site_id, list);
      if (r.currency.toUpperCase() !== currency) needsFx = true;
    }

    // Phase 2 (outside DB transaction): only fetch FX when cross-currency rate cards exist
    let fxAsOf: string | null = null;
    let fxRates: Record<string, number> = {};
    if (needsFx) {
      try {
        const fxSnapshot = await this.fx.getSnapshot();
        fxAsOf = fxSnapshot.asOf ?? null;
        fxRates = fxSnapshot.rates ?? {};
      } catch {
        warnings.push(
          `Live FX rates are temporarily unavailable; non-${currency} rate cards were marked quote-required while native ${currency} inventory remained active.`,
        );
      }
    }

    const convertAmount = (amount: number, fromCur: string, toCur: string): number | null => {
      if (fromCur === toCur) return amount;
      const fromRate = fxRates[fromCur];
      const toRate = fxRates[toCur];
      if (!fromRate || !toRate || fromRate <= 0 || toRate <= 0) return null;
      return (amount / fromRate) * toRate;
    };

      const computeFlightCost = (
        siteId: string,
        faceId: string,
      ): { cost: number | null; status: 'priced' | 'fx_converted' | 'quote_required' } => {
        const cards = rateBySite.get(siteId) ?? [];
        const faceCards = cards.filter((c) => c.face_id === faceId);
        const siteCards = cards.filter((c) => !c.face_id);
        const ordered = [...faceCards, ...siteCards];
        const nativeCard = ordered.find((c) => c.currency.toUpperCase() === currency);
        const chosen = nativeCard ?? ordered[0];
        if (!chosen || !chosen.rates) return { cost: null, status: 'quote_required' };

        const perMonth = Number(chosen.rates.perMonth ?? 0);
        const perWeek = Number(chosen.rates.perWeek ?? 0);
        const perDay = Number(chosen.rates.perDay ?? 0);
        // Match canonical planning-math.ts billing policy: never unsupportedly prorate monthly-only cards below 25 days
        let rawCost: number | null = null;
        if (flightDays >= 25 && perMonth > 0) {
          rawCost = (perMonth / 30) * flightDays;
        } else if (flightDays >= 7 && perWeek > 0) {
          rawCost = (perWeek / 7) * flightDays;
        } else if (perDay > 0) {
          rawCost = perDay * flightDays;
        } else if (flightDays >= 25 && perWeek > 0) {
          rawCost = (perWeek / 7) * flightDays;
        }
        if (rawCost === null || !Number.isFinite(rawCost) || rawCost <= 0) {
          return { cost: null, status: 'quote_required' };
        }
        const converted = convertAmount(rawCost, chosen.currency.toUpperCase(), currency);
        if (converted === null) return { cost: null, status: 'quote_required' };
        return {
          cost: Math.round(converted),
          status: chosen.currency.toUpperCase() === currency ? 'priced' : 'fx_converted',
        };
      };

      const focusCorridor = req.focusCorridor?.trim().toLowerCase() ?? '';
      const excludeCorridor = req.excludeCorridor?.trim().toLowerCase() ?? '';
      const daypartBoost =
        req.daypart === 'weekend_afternoon' ? 1.15 : req.daypart === 'weekday_evening' ? 1.08 : 1.0;

      // 5. Score every face against target POIs & corridor prominence
      const scoredFaces: StrategyInterceptFace[] = [];
      let excludedUnavailableCount = 0;
      let excludedUnpricedCount = 0;

      for (const fr of faceRows) {
        const lat = Number(fr.latitude);
        const lng = Number(fr.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

        const haystack = `${fr.site_name} ${fr.address ?? ''} ${fr.region ?? ''} ${fr.city ?? ''} ${fr.site_code}`.toLowerCase();
        if (excludeCorridor && haystack.includes(excludeCorridor)) {
          continue;
        }

        const { cost, status: pricingStatus } = computeFlightCost(fr.site_id, fr.face_id);
        const availabilityStatus: 'available' | 'unavailable' = fr.has_conflict ? 'unavailable' : 'available';
        if (availabilityStatus === 'unavailable') excludedUnavailableCount += 1;
        if (cost === null) excludedUnpricedCount += 1;

        const coveredPoiIds: string[] = [];
        let nearestPoiName: string | null = null;
        let nearestPoiDist: number | null = null;
        let rawProxSum = 0;

        for (const poi of rawPois) {
          const dist = haversineMeters(lat, lng, poi.latitude, poi.longitude);
          if (nearestPoiDist === null || dist < nearestPoiDist) {
            nearestPoiDist = Math.round(dist);
            nearestPoiName = poi.name;
          }
          if (dist <= radiusMeters) {
            coveredPoiIds.push(poi.id);
            rawProxSum += Math.exp(-dist / (radiusMeters * 0.65));
          }
        }

        const formatFactor =
          fr.format === 'digital_led' ? 1.25 : fr.format === '3d' ? 1.3 : 1.0;
        const area =
          fr.width && fr.height && Number(fr.width) > 0 && Number(fr.height) > 0
            ? Number(fr.width) * Number(fr.height)
            : 24;
        const sizeFactor = Math.min(1.4, Math.max(0.75, Math.sqrt(area / 32)));
        const corridorBonus = focusCorridor && haystack.includes(focusCorridor) ? 1.35 : 1.0;

        const interceptScore =
          coveredPoiIds.length > 0
            ? Math.min(99, Math.round((42 + Math.min(54, rawProxSum * 24 * formatFactor * daypartBoost)) * Math.min(1.15, corridorBonus)))
            : Math.max(5, Math.min(35, nearestPoiDist ? Math.round(35 * Math.exp(-nearestPoiDist / 2500)) : 10));

        const corridorReachScore = Math.min(
          99,
          Math.round(48 * formatFactor * sizeFactor * Math.min(1.2, corridorBonus)),
        );

        const dims =
          fr.width && fr.height ? `${Number(fr.width)}×${Number(fr.height)}${fr.units ?? 'm'}` : null;

        const rationale =
          coveredPoiIds.length > 0
            ? `${nearestPoiDist}m to ${nearestPoiName} · ${coveredPoiIds.length} POI${coveredPoiIds.length === 1 ? '' : 's'} in ${radiusMeters}m${fr.format === 'digital_led' ? ' · Digital LED' : ''}`
            : nearestPoiName && nearestPoiDist !== null
              ? `Corridor board · ${(nearestPoiDist / 1000).toFixed(1)}km to nearest target (${nearestPoiName})`
              : `Major corridor board (${dims ?? fr.format})`;

        scoredFaces.push({
          siteId: fr.site_id,
          faceId: fr.face_id,
          siteCode: fr.site_code,
          siteName: fr.site_name,
          faceLabel: fr.face_label,
          city: fr.city ?? countryName,
          country: fr.country,
          format: fr.format,
          dimensions: dims,
          latitude: lat,
          longitude: lng,
          flightCost: cost,
          currency,
          pricingStatus,
          availabilityStatus,
          poiCountInRadius: coveredPoiIds.length,
          nearestPoiName,
          nearestPoiDistanceMeters: nearestPoiDist,
          coveredPoiIds,
          interceptScore,
          corridorReachScore,
          rationale,
          selectedInActiveScenario: false,
        });
      }

      // Track ALL listed neighbor faces separately from optimizer-eligible (available + priced) faces!
      // A booked or quote-required listed face MUST NOT classify a POI as "no_listed_inventory".
      const eligibleFaces = scoredFaces.filter(
        (f) => f.availabilityStatus === 'available' && f.flightCost !== null && f.flightCost > 0,
      );
      const poiListedFaceMap = new Map<string, StrategyInterceptFace[]>();
      const poiEligibleFaceMap = new Map<string, StrategyInterceptFace[]>();
      for (const poi of rawPois) {
        poiListedFaceMap.set(poi.id, []);
        poiEligibleFaceMap.set(poi.id, []);
      }
      for (const face of scoredFaces) {
        for (const pid of face.coveredPoiIds) {
          poiListedFaceMap.get(pid)?.push(face);
        }
      }
      for (const face of eligibleFaces) {
        for (const pid of face.coveredPoiIds) {
          poiEligibleFaceMap.get(pid)?.push(face);
        }
      }
      const noInventoryPoiIds = new Set(
        rawPois.filter((p) => (poiListedFaceMap.get(p.id)?.length ?? 0) === 0).map((p) => p.id),
      );

      // 6. Build 3 Fair Comparable Scenarios against the EXACT same budget & currency
      const runGreedyScenario = (
        id: StrategyScenarioId,
        name: string,
        badge: string,
        description: string,
        mode: 'poi' | 'reach' | 'blended',
        useReserve: boolean,
      ): StrategyScenarioSummary => {
        const reserveBudget =
          useReserve && noInventoryPoiIds.size > 0
            ? Math.min(Math.round(budget * 0.35), noInventoryPoiIds.size * floorReservePerGap)
            : 0;
        const mediaCeiling = Math.max(0, budget - reserveBudget);

        const chosen: StrategyInterceptFace[] = [];
        const coveredSet = new Set<string>();
        const chosenSiteSet = new Set<string>();
        let spend = 0;

        // Candidate pool: POI-proximity only considers faces covering >=1 POI first,
        // City Reach considers ALL eligible faces across the city, Blended considers ALL.
        const pool =
          mode === 'poi'
            ? eligibleFaces.filter((f) => f.poiCountInRadius > 0)
            : [...eligibleFaces];

        const remaining = [...pool];
        while (remaining.length > 0 && chosen.length < 30) {
          let bestIdx = -1;
          let bestVal = -1;
          const totalPoisDenom = Math.max(1, rawPois.length);

          for (let i = 0; i < remaining.length; i++) {
            const cand = remaining[i];
            const cost = cand.flightCost!;
            if (spend + cost > mediaCeiling) continue;
            // Avoid stacking two faces on the exact same site unless needed
            const sameSitePenalty = chosenSiteSet.has(cand.siteId) ? 0.55 : 1.0;

            const newPois = cand.coveredPoiIds.filter((pid) => !coveredSet.has(pid)).length;
            const totalPoiGain = newPois * 1.0 + (cand.poiCountInRadius - newPois) * 0.2;

            // Spatial dispersion bonus for City Reach (rewards spreading across distinct corridors)
            let minDistToChosenKm = 8;
            for (const c of chosen) {
              const dk = haversineMeters(cand.latitude, cand.longitude, c.latitude, c.longitude) / 1000;
              if (dk < minDistToChosenKm) minDistToChosenKm = dk;
            }
            const dispersionBonus = Math.min(1.6, 0.7 + minDistToChosenKm * 0.25);

            // Currency-independent cost share + normalized [0..1] marginal utilities
            const costShare = Math.max(0.01, cost / Math.max(1, budget));
            const poiSignal = Math.min(1, (totalPoiGain / totalPoisDenom) * 3.0 + (cand.interceptScore / 100) * 0.35);
            const reachSignal = Math.min(1, ((cand.corridorReachScore / 100) * dispersionBonus) / 1.6);

            const poiUtility = poiSignal / costShare;
            const reachUtility = reachSignal / costShare;

            let score: number;
            if (mode === 'poi') {
              if (newPois === 0 && coveredSet.size > 0 && chosen.length >= 6) {
                score = ((cand.interceptScore / 100) * 0.15) / costShare;
              } else {
                score = poiUtility;
              }
            } else if (mode === 'reach') {
              score = reachUtility;
            } else {
              // Blended: weighted mix of normalized currency-independent utilities
              score = poiWeight * poiUtility + (1 - poiWeight) * reachUtility;
            }
            score *= sameSitePenalty;

            if (score > bestVal) {
              bestVal = score;
              bestIdx = i;
            }
          }

          if (bestIdx === -1 || bestVal <= 0) break;
          const picked = remaining.splice(bestIdx, 1)[0];
          chosen.push(picked);
          chosenSiteSet.add(picked.siteId);
          spend += picked.flightCost!;
          for (const pid of picked.coveredPoiIds) coveredSet.add(pid);
        }

        const totalPois = rawPois.length;
        const poisCovered = coveredSet.size;
        const poiCoveragePct = totalPois > 0 ? Math.round((poisCovered / totalPois) * 100) : 0;
        const unselectedNearbyCount = rawPois.filter(
          (p) => !coveredSet.has(p.id) && !noInventoryPoiIds.has(p.id),
        ).length;

        const avgIntercept =
          chosen.length > 0
            ? chosen.reduce((acc, f) => acc + f.interceptScore, 0) / chosen.length
            : 0;
        const modeledInterceptIndex =
          totalPois > 0
            ? Math.min(99, Math.round(poiCoveragePct * 0.65 + avgIntercept * 0.35))
            : Math.round(avgIntercept);

        const avgCorridor =
          chosen.length > 0
            ? chosen.reduce((acc, f) => acc + f.corridorReachScore, 0) / chosen.length
            : 0;
        // Include spatial dispersion across chosen boards so dispersed corridors score higher than co-located ones
        let pairDistSumKm = 0;
        let pairCount = 0;
        for (let i = 0; i < chosen.length; i++) {
          for (let j = i + 1; j < chosen.length; j++) {
            pairDistSumKm +=
              haversineMeters(
                chosen[i].latitude,
                chosen[i].longitude,
                chosen[j].latitude,
                chosen[j].longitude,
              ) / 1000;
            pairCount += 1;
          }
        }
        const avgDispersionKm = pairCount > 0 ? pairDistSumKm / pairCount : 0;
        const dispersionScore = Math.min(1, avgDispersionKm / 8) * 100;
        const corridorReachIndex = Math.min(
          99,
          Math.round(
            Math.min(1, chosen.length / 12) * 40 + avgCorridor * 0.4 + dispersionScore * 0.2,
          ),
        );

        const totalAllocated = spend + reserveBudget;
        return {
          id,
          name,
          badge,
          description,
          selectedFaceIds: chosen.map((f) => f.faceId),
          selectedSiteIds: Array.from(chosenSiteSet),
          faceCount: chosen.length,
          mediaSpend: spend,
          floorActivationReserve: reserveBudget,
          totalAllocated,
          budgetRemaining: Math.max(0, budget - totalAllocated),
          currency,
          poisCovered,
          totalPois,
          poiCoveragePct,
          costPerCoveredPoi: poisCovered > 0 ? Math.round(spend / poisCovered) : null,
          modeledInterceptIndex,
          corridorReachIndex,
          uncoveredGapCount: noInventoryPoiIds.size,
          unselectedNearbyCount,
          excludedUnavailableCount,
          excludedUnpricedCount,
        };
      };

      const scenarioA = runGreedyScenario(
        'poi_proximity',
        'A · Shop-Lift Proximity',
        'Retail Lift',
        'Maximizes target POI coverage within the trade-zone radius and sets aside an optional reserve for uncovered retail floors.',
        'poi',
        includeFloorReserve,
      );
      const scenarioB = runGreedyScenario(
        'city_reach',
        'B · Broad City Reach',
        'Awareness',
        'Makes 100% of budget available across the full eligible market pool for maximum multi-corridor reach without restricting to POI rings.',
        'reach',
        false,
      );
      const scenarioC = runGreedyScenario(
        'blended',
        `C · Blended ${Math.round(poiWeight * 100)} / ${Math.round((1 - poiWeight) * 100)}`,
        'Balanced',
        'Balances high-proximity retail intercept boards with major city corridors plus a partial reserve for uncovered store floors.',
        'blended',
        includeFloorReserve,
      );

      const scenarios = [scenarioA, scenarioB, scenarioC];
      const activeScenario = scenarios.find((s) => s.id === activeScenarioId) ?? scenarioA;
      const activeFaceSet = new Set(activeScenario.selectedFaceIds);
      const anyScenarioFaceSet = new Set(scenarios.flatMap((s) => s.selectedFaceIds));

      // Mark selected faces and sort best-first (guaranteeing all scenario picks stay above the 120 slice!)
      for (const f of scoredFaces) {
        f.selectedInActiveScenario = activeFaceSet.has(f.faceId);
      }
      scoredFaces.sort((a, b) => {
        if (a.selectedInActiveScenario !== b.selectedInActiveScenario) {
          return a.selectedInActiveScenario ? -1 : 1;
        }
        const aAny = anyScenarioFaceSet.has(a.faceId);
        const bAny = anyScenarioFaceSet.has(b.faceId);
        if (aAny !== bAny) return aAny ? -1 : 1;
        if (b.poiCountInRadius !== a.poiCountInRadius) return b.poiCountInRadius - a.poiCountInRadius;
        return b.interceptScore - a.interceptScore;
      });

      // 7. Classify every POI honestly into covered | no_listed_inventory | unselected_or_unavailable
      //    and reconcile per-POI floor reserves strictly to activeScenario.floorActivationReserve!
      const activeFacesList = scoredFaces.filter((f) => activeFaceSet.has(f.faceId));
      const perGapReconciledReserve =
        activeScenario.floorActivationReserve > 0 && noInventoryPoiIds.size > 0
          ? Math.floor(activeScenario.floorActivationReserve / noInventoryPoiIds.size)
          : 0;
      const pois: StrategyPoiFeature[] = rawPois.map((poi) => {
        const covering = activeFacesList.filter((f) => f.coveredPoiIds.includes(poi.id));
        const nearbyListed = poiListedFaceMap.get(poi.id) ?? [];
        const nearbyEligible = poiEligibleFaceMap.get(poi.id) ?? [];

        // For covered POIs, prefer the nearest covering face; otherwise nearest listed face overall
        const distPool = covering.length > 0 ? covering : scoredFaces;
        let nearestFace: StrategyInterceptFace | null = null;
        let nearestDist: number | null = null;
        for (const f of distPool) {
          const d = haversineMeters(poi.latitude, poi.longitude, f.latitude, f.longitude);
          if (nearestDist === null || d < nearestDist) {
            nearestDist = Math.round(d);
            nearestFace = f;
          }
        }

        const coverageStatus =
          covering.length > 0
            ? 'covered'
            : nearbyListed.length === 0
              ? 'no_listed_inventory'
              : 'unselected_or_unavailable';

        return {
          ...poi,
          coverageStatus,
          nearestFaceId: nearestFace?.faceId ?? null,
          nearestFaceCode: nearestFace?.siteCode ?? null,
          nearestFaceDistanceMeters: nearestDist,
          coveringFaceIds: covering.map((f) => f.faceId),
          nearbyEligibleFaceCount: nearbyEligible.length,
          recommendedFloorReserve:
            coverageStatus === 'no_listed_inventory' ? perGapReconciledReserve : 0,
        };
      });

      // Compute tight map bounds covering POIs + active faces
      const pts: Array<{ lat: number; lng: number }> = [
        ...pois.map((p) => ({ lat: p.latitude, lng: p.longitude })),
        ...activeFacesList.map((f) => ({ lat: f.latitude, lng: f.longitude })),
      ];
      let mapBounds: PoiStrategyResponse['mapBounds'] = null;
      if (pts.length > 0) {
        const lats = pts.map((p) => p.lat);
        const lngs = pts.map((p) => p.lng);
        const north = Math.max(...lats);
        const south = Math.min(...lats);
        const east = Math.max(...lngs);
        const west = Math.min(...lngs);
        mapBounds = {
          north,
          south,
          east,
          west,
          centerLat: Number(((north + south) / 2).toFixed(5)),
          centerLng: Number(((east + west) / 2).toFixed(5)),
        };
      }

      // Guarantee every face selected by ANY scenario is preserved in the returned list
      const returnedFaces = scoredFaces.slice(0, 120);
      const returnedIds = new Set(returnedFaces.map((f) => f.faceId));
      for (const f of scoredFaces) {
        if (anyScenarioFaceSet.has(f.faceId) && !returnedIds.has(f.faceId)) {
          returnedFaces.push(f);
          returnedIds.add(f.faceId);
        }
      }

      return {
        country: countryName,
        countryCode,
        city: cityClean,
        radiusMeters,
        budget,
        currency,
        flightDays,
        activeScenarioId: activeScenario.id,
        poiWeight,
        includeFloorReserve,
        floorReservePerGap,
        provenance: {
          osmImportVersion: imp?.version ?? null,
          osmReferenceYear: imp?.reference_year ?? null,
          osmFeatureCountInCountry: imp?.feature_count ?? 0,
          customPinCount: customCount,
          fxAsOf,
          honestyDisclosure:
            'Modeled POI proximity & retail-intercept propensity derived from OpenStreetMap POIs and listed partner rate cards. Not measured POS sales lift. Retail floor activation reserves are advisory budget allocations, not partner quotes.',
          warnings,
        },
        scenarios,
        pois,
        faces: returnedFaces,
        mapBounds,
      };
  }

  async exportStrategyPdf(actor: StrategyActor, req: PoiStrategyRequest): Promise<Buffer> {
    const res = await this.evaluateStrategy(actor, req);
    const active = res.scenarios.find((s) => s.id === res.activeScenarioId) ?? res.scenarios[0];
    const selectedFaces = res.faces.filter((f) => f.selectedInActiveScenario);
    const gaps = res.pois.filter((p) => p.coverageStatus === 'no_listed_inventory');

    const tableRows: string[][] = [
      ...selectedFaces.slice(0, 30).map((f) => [
        `${f.siteCode} (${f.faceLabel})`,
        f.siteName,
        `${f.poiCountInRadius} POIs (${f.nearestPoiDistanceMeters ?? '-'}m)`,
        `${f.currency} ${(f.flightCost ?? 0).toLocaleString('en-US')}`,
        f.rationale,
      ]),
      ...gaps.slice(0, 15).map((g) => [
        'FLOOR GAP',
        g.name,
        `0 OOH in ${res.radiusMeters}m`,
        `Res. ${res.currency} ${g.recommendedFloorReserve.toLocaleString('en-US')}`,
        'Advisory retail floor / POS activation reserve (not a partner quote)',
      ]),
    ];

    const summaryLines: string[] = [
      `Market: ${res.country}${res.city ? ` (${res.city})` : ''} | Trade-Zone Radius: ${res.radiusMeters}m | Flight: ${res.flightDays} days | Budget: ${res.currency} ${res.budget.toLocaleString('en-US')}`,
      ...res.scenarios.map(
        (sc) =>
          `${sc.name}: ${sc.poisCovered}/${sc.totalPois} POIs (${sc.poiCoveragePct}%) | Media ${sc.currency} ${sc.mediaSpend.toLocaleString('en-US')} | Floor Reserve ${sc.currency} ${sc.floorActivationReserve.toLocaleString('en-US')} | Intercept ${sc.modeledInterceptIndex}/100 | Reach Idx ${sc.corridorReachIndex}/100`,
      ),
      `Honesty & Provenance: ${res.provenance.honestyDisclosure}`,
    ];

    return buildExecutivePdf({
      title: `Abonten Outdoor Strategy Rationale`,
      subtitle: `${res.country}${res.city ? ` - ${res.city}` : ''} | ${active.name} | ${active.poisCovered}/${active.totalPois} Target POIs (${active.poiCoveragePct}%)`,
      organizationName: actor.user.email || 'Agency Planner',
      generatedAtIso: new Date().toISOString(),
      kpis: [
        {
          label: 'Target POIs Covered',
          value: `${active.poisCovered} / ${active.totalPois}`,
          sublabel: `${active.poiCoveragePct}% within ${res.radiusMeters}m`,
          accent: 'green',
        },
        {
          label: 'Modeled Intercept',
          value: `${active.modeledInterceptIndex} / 100`,
          sublabel: `Reach index ${active.corridorReachIndex}/100`,
          accent: 'red',
        },
        {
          label: 'Bookable OOH Media',
          value: `${active.currency} ${active.mediaSpend.toLocaleString('en-US')}`,
          sublabel: `${active.faceCount} bookable faces`,
          accent: 'blue',
        },
        {
          label: 'Floor Activation Gaps',
          value: `${gaps.length} POIs`,
          sublabel: `Advisory reserve ${active.currency} ${active.floorActivationReserve.toLocaleString('en-US')}`,
          accent: 'amber',
        },
      ],
      sectionTitle: `Selected Intercept Faces (${selectedFaces.length}) & Retail Floor Activation Gaps (${gaps.length})`,
      columns: [
        { header: 'Site / Type', width: 85, align: 'left' },
        { header: 'Location / Store', width: 130, align: 'left' },
        { header: 'Coverage', width: 80, align: 'left' },
        { header: 'Cost / Reserve', width: 85, align: 'right' },
        { header: 'Strategic Rationale', width: 135, align: 'left' },
      ],
      rows: tableRows.length > 0 ? tableRows : [['-', 'No eligible faces or POIs matched criteria', '-', '-', 'Adjust radius or filters']],
      summaryLines,
      footerNote: 'Modeled map-sourced POI proximity strategy (OpenStreetMap + Abonten listed inventory). Not measured POS sales lift.',
    });
  }

  async exportStrategyCsv(actor: StrategyActor, req: PoiStrategyRequest): Promise<Buffer> {
    const res = await this.evaluateStrategy(actor, req);
    const headers = [
      'Type',
      'Code / ID',
      'Name',
      'Status / Selection',
      'Format / Category',
      'Latitude',
      'Longitude',
      'POIs Covered / Nearest Distance (m)',
      'Media Cost / Advisory Reserve',
      'Currency',
      'Rationale / Notes',
    ];
    const rows: (string | number | null | undefined)[][] = [
      ...res.faces
        .filter((f) => f.selectedInActiveScenario)
        .map((f) => [
          'Bookable OOH Face',
          `${f.siteCode}-${f.faceLabel}`,
          f.siteName,
          'Selected in Active Scenario',
          f.format,
          f.latitude,
          f.longitude,
          `${f.poiCountInRadius} POIs (${f.nearestPoiDistanceMeters ?? '-'}m)`,
          f.flightCost ?? 0,
          f.currency,
          f.rationale,
        ]),
      ...res.pois
        .filter((p) => p.coverageStatus === 'no_listed_inventory')
        .map((p) => [
          'Uncovered POI (Floor Gap)',
          p.id,
          p.name,
          'No Listed OOH in Radius',
          p.subcategory ?? p.rawCategory,
          p.latitude,
          p.longitude,
          p.nearestFaceDistanceMeters ?? '-',
          p.recommendedFloorReserve,
          res.currency,
          'Advisory Retail Floor / POS Activation Reserve (not a partner quote)',
        ]),
    ];
    return buildCsvBuffer(headers, rows);
  }
}
