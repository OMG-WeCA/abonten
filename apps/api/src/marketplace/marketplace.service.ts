import {
  publicationProblems,
  listingEligibilitySql,
  UTC_TODAY_SQL,
} from '../inventory/inventory-integrity';
import { BadRequestException, HttpException, Injectable, NotFoundException } from '@nestjs/common';
import type { EntityTarget, ObjectLiteral, Repository } from 'typeorm';
import { DatabaseService } from '../common/database.service';
import { BillboardSiteEntity } from '../common/entities/billboard-site.entity';
import { SiteFaceEntity } from '../common/entities/site-face.entity';
import { SiteAssetEntity } from '../common/entities/site-asset.entity';
import { SiteMetadataEntity } from '../common/entities/site-metadata.entity';
import { RateCardEntity } from '../common/entities/rate-card.entity';
import { METADATA_COLUMNS, PRODUCTION_METADATA_WHERE } from '../common/metadata-filter';
import { findMarket } from '../common/supported-markets';
import { projectMediaAssetEvidence } from '../inventory/inventory-media-projection';
import type { MarketplaceQueryDto } from './dto/marketplace.dto';
import { demoVisibilitySql, demoDisclosure } from '../common/demo-inventory';
import { researchDisclosure } from '../common/research-inventory';
import { parseLocationIds } from './marketplace-locations.service';

const SITE_COLUMNS =
  'media_requirements_version AS "mediaRequirementsVersion", id, (demo_agency_id IS NOT NULL) AS "isDemo", (research_agency_id IS NOT NULL) AS "isResearchReference", research_provenance AS "researchProvenance", code, name, type, format, sub_format AS "subFormat", address, city, region, country, ' +
  'market_id AS "marketId", orientation_deg AS "orientationDeg", viewing_distance AS "viewingDistance", ' +
  'elevation, width, height, area, units, illumination_type AS "illuminationType", illumination_hours AS "illuminationHours", ' +
  'description, status, permit_ref AS "permitRef", permit_expires_at AS "permitExpiresAt", ' +
  'latitude, longitude, ' +
  'created_at AS "createdAt", updated_at AS "updatedAt"';

@Injectable()
export class MarketplaceService {
  constructor(private readonly db: DatabaseService) {}

  private postgisCache: boolean | undefined;
  /** True when the PostGIS extension is installed (enables ST_DWithin). */
  private async hasPostgis(signal?: AbortSignal): Promise<boolean> {
    checkDetailCancelled(signal);
    if (this.postgisCache !== undefined) return this.postgisCache;
    const repo = await this.db.repo(BillboardSiteEntity);
    checkDetailCancelled(signal);
    const rows = await repo
      .query("SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='postgis')::bool AS has")
      .catch(() => [{ has: false }]);
    checkDetailCancelled(signal);
    this.postgisCache = !!rows[0]?.has;
    return this.postgisCache;
  }

  /** Search listed sites available for booking, with filters + spatial radius. */
  async search(q: MarketplaceQueryDto, signal?: AbortSignal, orgId?: string) {
    checkDetailCancelled(signal);
    if (q.startDate && q.endDate && q.startDate >= q.endDate) {
      throw new BadRequestException('End date must be after start date.');
    }
    if (Boolean(q.startDate) !== Boolean(q.endDate)) {
      throw new BadRequestException('Choose both a start and end date.');
    }
    const page = Math.max(1, q.page ?? 1);
    const limit = Math.min(250, Math.max(1, q.limit ?? 20));
    const repo = await this.db.repo(BillboardSiteEntity);
    checkDetailCancelled(signal);

    const params: unknown[] = [];
    const hasWindow = Boolean(q.startDate && q.endDate);
    if (hasWindow) params.push(q.startDate, q.endDate);
    params.push(orgId ?? null);
    const orgParam = `$${params.length}`;
    const periodStart = hasWindow ? '$1::date' : UTC_TODAY_SQL;
    const periodEnd = hasWindow ? "($2::date - INTERVAL '1 day')" : UTC_TODAY_SQL;
    const bookableFace =
      "f.bookable AND (s.format <> 'digital_led' OR " +
      '(f.pixel_width > 0 AND f.pixel_height > 0 AND f.spot_length_seconds > 0 ' +
      'AND f.loop_length_seconds > 0 AND f.spots_per_loop > 0))';
    const faceAvailable = hasWindow
      ? "AND NOT EXISTS (SELECT 1 FROM bookings b WHERE b.face_id = f.id::text AND b.status IN ('held','confirmed','live') " +
        'AND b.start_date < $2::date AND b.end_date > $1::date) ' +
        'AND NOT EXISTS (SELECT 1 FROM face_blackouts x WHERE x.face_id = f.id::text ' +
        'AND x.start_date < $2::date AND x.end_date > $1::date)'
      : '';
    const validPrice = (alias: string) =>
      `((${alias}.rates->>'perDay')::numeric > 0 OR (${alias}.rates->>'perWeek')::numeric > 0 ` +
      `OR (${alias}.rates->>'perMonth')::numeric > 0)`;
    const rackRateOnly = (alias: string) =>
      `(${alias}.rate_tier = 'rack' AND ${alias}.agency_org_id IS NULL)`;
    const visibleRateForOrg = (alias: string) =>
      `(${rackRateOnly(alias)} OR (${alias}.negotiation_status = 'accepted' AND ${orgParam}::text IS NOT NULL ` +
      `AND (${alias}.agency_org_id = ${orgParam}::text OR ${alias}.target_org_ids ? ${orgParam}::text)))`;
    const rateScope = (start: string, end: string, scopeFilter: (alias: string) => string) =>
      `r.site_id = s.id::text AND ${scopeFilter('r')} AND (r.face_id = f.id::text OR (r.face_id IS NULL AND NOT EXISTS (` +
      `SELECT 1 FROM rate_cards specific WHERE specific.site_id = s.id::text AND specific.face_id = f.id::text ` +
      `AND ${scopeFilter('specific')} ` +
      `AND (specific.effective_from AT TIME ZONE 'UTC')::date <= ${end} ` +
      `AND (specific.effective_to IS NULL OR (specific.effective_to AT TIME ZONE 'UTC')::date >= ${start}) ` +
      `AND ${validPrice('specific')})))`;
    const currentRateForFace =
      `${rateScope(UTC_TODAY_SQL, UTC_TODAY_SQL, rackRateOnly)} AND (r.effective_from AT TIME ZONE 'UTC')::date <= ${UTC_TODAY_SQL} ` +
      `AND (r.effective_to IS NULL OR (r.effective_to AT TIME ZONE 'UTC')::date >= ${UTC_TODAY_SQL}) AND ${validPrice('r')}`;
    const rateForFace =
      `${rateScope(periodStart, periodEnd, visibleRateForOrg)} ` +
      `AND (r.effective_from AT TIME ZONE 'UTC')::date <= ${periodStart} ` +
      `AND (r.effective_to IS NULL OR (r.effective_to AT TIME ZONE 'UTC')::date >= ${periodEnd}) ` +
      (hasWindow
        ? 'AND (r.min_booking_days IS NULL OR r.min_booking_days <= ($2::date - $1::date)) '
        : '') +
      `AND ${validPrice('r')}`;
    // One eligibility rule drives both visibility and displayed/budget price.
    // A partial face override suppresses the default for the whole query window;
    // agency-side quoting will resolve windows that need multiple rate segments.
    const priceSql =
      "(SELECT min((r.rates->>'perDay')::numeric) FROM site_faces f JOIN rate_cards r " +
      'ON r.site_id = s.id::text ' +
      `WHERE f.site_id = s.id::text AND ${bookableFace} ${faceAvailable} AND ${rateForFace})`;
    const where: string[] = [
      "s.status = 'listed'",
      listingEligibilitySql('s'),
      `(s.permit_expires_at IS NULL OR ((s.permit_expires_at AT TIME ZONE 'UTC')::date >= ${UTC_TODAY_SQL} AND (s.permit_expires_at AT TIME ZONE 'UTC')::date >= ${periodEnd}))`,
      'NOT EXISTS (SELECT 1 FROM site_faces f WHERE f.site_id = s.id::text AND f.bookable ' +
        `AND ((${bookableFace}) IS NOT TRUE OR NOT EXISTS (SELECT 1 FROM rate_cards r WHERE ${currentRateForFace})))`,
      'EXISTS (SELECT 1 FROM site_faces f WHERE f.site_id = s.id::text AND ' +
        bookableFace +
        ' ' +
        faceAvailable +
        ' AND EXISTS (SELECT 1 FROM rate_cards r WHERE ' +
        rateForFace +
        '))',
    ];
    // References are discoverable planning interests despite missing commercial facts.
    where.splice(
      1,
      where.length - 1,
      `(s.research_agency_id IS NOT NULL OR (${where.slice(1).join(' AND ')}))`,
    );
    const push = (clause: string, ...values: unknown[]) => {
      const start = params.length + 1;
      for (const v of values) params.push(v);
      let n = start;
      where.push(clause.replace(/\?/g, () => `$${n++}`));
    };

    where.push(demoVisibilitySql('s', orgParam));

    if (q.catalog === 'partner') {
      where.push('s.demo_agency_id IS NULL AND s.research_agency_id IS NULL');
    } else if (q.catalog === 'demo') {
      where.push('s.demo_agency_id IS NOT NULL');
    } else if (q.catalog === 'research') {
      where.push('s.research_agency_id IS NOT NULL');
    }

    if (q.locations) {
      const parsed = parseLocationIds(q.locations.split(','));
      const locOrs: string[] = [];
      if (parsed.countries.length) {
        const placeholders = parsed.countries.map((c) => {
          params.push(c);
          return `$${params.length}`;
        });
        locOrs.push(`s.country IN (${placeholders.join(', ')})`);
      }
      if (parsed.marketIds.length) {
        const placeholders = parsed.marketIds.map((m) => {
          params.push(m);
          return `$${params.length}`;
        });
        locOrs.push(`s.market_id IN (${placeholders.join(', ')})`);
      }
      if (parsed.admin1ShapeIds.length && (await this.hasPostgis(signal))) {
        for (const a of parsed.admin1ShapeIds) {
          params.push(a.countryCode, a.shapeId);
          locOrs.push(
            `EXISTS (SELECT 1 FROM enrichment_features ef JOIN enrichment_imports ei ON ei.id = ef.import_id
                     WHERE ei.active = true AND ei.data_class = 'production' AND ei.layer = 'admin1'
                       AND ei.country_code = $${params.length - 1} AND ef.external_id = $${params.length}
                       AND ST_DWithin(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002))`,
          );
        }
      }
      if (parsed.admin2ShapeIds.length && (await this.hasPostgis(signal))) {
        for (const a of parsed.admin2ShapeIds) {
          params.push(a.countryCode, a.shapeId);
          locOrs.push(
            `EXISTS (SELECT 1 FROM enrichment_features ef JOIN enrichment_imports ei ON ei.id = ef.import_id
                     WHERE ei.active = true AND ei.data_class = 'production' AND ei.layer = 'admin2'
                       AND ei.country_code = $${params.length - 1} AND ef.external_id = $${params.length}
                       AND ST_DWithin(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002))`,
          );
        }
      }
      if (locOrs.length) where.push(`(${locOrs.join(' OR ')})`);
    } else if (q.country) {
      const countryNames = q.country
        .split(',')
        .map((c) => findMarket(c.trim())?.name ?? c.trim())
        .filter(Boolean);
      if (countryNames.length === 1) {
        push('s.country = ?', countryNames[0]);
      } else if (countryNames.length > 1) {
        const placeholders = countryNames.map((c) => {
          params.push(c);
          return `$${params.length}`;
        });
        where.push(`s.country IN (${placeholders.join(', ')})`);
      }
    }
    if (q.city) push('s.city ILIKE ?', `%${q.city}%`);
    if (q.market) push('s.market_id = ?', q.market);
    if (q.format) push('s.format = ?', q.format);
    if (q.illumination) push('s.illumination_type = ?', q.illumination);
    if (q.search) {
      const term = `%${q.search}%`;
      push(
        '(s.name ILIKE ? OR s.description ILIKE ? OR s.city ILIKE ? OR s.address ILIKE ? ' +
          'OR s.region ILIKE ? OR s.country ILIKE ? OR EXISTS (SELECT 1 FROM markets m WHERE m.id::text = s.market_id AND m.name ILIKE ?))',
        term,
        term,
        term,
        term,
        term,
        term,
        term,
      );
    }
    if (q.minSize !== undefined) push('COALESCE(s.area, s.width * s.height) >= ?', q.minSize);
    if (q.maxSize !== undefined) push('COALESCE(s.area, s.width * s.height) <= ?', q.maxSize);
    if (q.minPrice !== undefined) {
      push(`${priceSql} >= ?`, q.minPrice);
    }
    if (q.maxPrice !== undefined) {
      push(`${priceSql} <= ?`, q.maxPrice);
    }
    if (q.lat !== undefined && q.lng !== undefined && q.radius !== undefined) {
      if (await this.hasPostgis(signal)) {
        // PostGIS available: ST_DWithin on geometry built from the float columns (meters).
        push(
          '(s.research_agency_id IS NOT NULL OR ST_DWithin(ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)::geography, ST_SetSRID(ST_MakePoint(?, ?), 4326)::geography, ?))',
          q.lng,
          q.lat,
          q.radius * 1000,
        );
      } else {
        // No PostGIS: Haversine great-circle distance in km on the float columns.
        push(
          '(s.research_agency_id IS NOT NULL OR (6371 * acos(LEAST(1, sin(radians(?)) * sin(radians(s.latitude)) + cos(radians(?)) * cos(radians(s.latitude)) * cos(radians(s.longitude - ?))))) <= ?)',
          q.lat,
          q.lat,
          q.lng,
          q.radius,
        );
      }
    }
    const whereSql = where.join(' AND ');
    const offset = (page - 1) * limit;
    // Demo-class rows (seeded showcase fiction) never aggregate into the
    // planner's key-metadata map: the predicate lives inside the subselect so
    // the aggregate physically cannot include one.
    checkDetailCancelled(signal);
    const hasGeo = await this.hasPostgis(signal);
    const rows = await repo.query(
      `SELECT s.id, (s.demo_agency_id IS NOT NULL) AS "isDemo", (s.research_agency_id IS NOT NULL) AS "isResearchReference", s.research_provenance AS "researchProvenance", s.code, s.name, s.format, s.city, s.country, s.illumination_type AS "illuminationType",
        s.width, s.height, s.area, s.units, s.latitude, s.longitude,
        (SELECT m.name FROM markets m WHERE m.id::text = s.market_id LIMIT 1) AS "marketName",
        (SELECT count(*) FROM site_faces WHERE site_id = s.id::text) AS "faceCount",
        (SELECT COALESCE(json_agg(json_build_object(
          'id', f.id,
          'faceLabel', f.face_label,
          'bookable', f.bookable,
          'width', f.width,
          'height', f.height,
          'units', f.units,
          'pixelWidth', f.pixel_width,
          'pixelHeight', f.pixel_height,
          'spotLengthSeconds', f.spot_length_seconds,
          'loopLengthSeconds', f.loop_length_seconds,
          'spotsPerLoop', f.spots_per_loop,
          'hasPlanningProfile', (f.planning_profile IS NOT NULL)
        ) ORDER BY f.face_label ASC), '[]'::json) FROM site_faces f WHERE f.site_id = s.id::text) AS "faces",
        ${priceSql} AS "startingPrice",
        (SELECT json_build_object(
          'currency', r.currency,
          'perDay', (r.rates->>'perDay')::numeric,
          'perWeek', (r.rates->>'perWeek')::numeric,
          'perMonth', (r.rates->>'perMonth')::numeric
        ) FROM site_faces f JOIN rate_cards r ON r.site_id = s.id::text
          WHERE f.site_id = s.id::text AND ${bookableFace} ${faceAvailable} AND ${rateForFace}
          ORDER BY COALESCE((r.rates->>'perDay')::numeric, (r.rates->>'perWeek')::numeric / 7, (r.rates->>'perMonth')::numeric / 30) ASC NULLS LAST
          LIMIT 1) AS "startingRate",
        (SELECT id FROM site_assets WHERE site_id = s.id::text AND kind IN ('close_up', 'wide', 'front') ORDER BY CASE kind WHEN 'close_up' THEN 1 WHEN 'wide' THEN 2 ELSE 3 END, created_at DESC LIMIT 1) AS "frontAssetId",
        (SELECT storage_ref FROM site_assets WHERE site_id = s.id::text AND kind IN ('close_up', 'wide', 'front') ORDER BY CASE kind WHEN 'close_up' THEN 1 WHEN 'wide' THEN 2 ELSE 3 END, created_at DESC LIMIT 1) AS "frontAssetRef",
        (SELECT storage_ref FROM site_assets WHERE site_id = s.id::text AND kind IN ('close_up', 'wide', 'front') ORDER BY CASE kind WHEN 'close_up' THEN 1 WHEN 'wide' THEN 2 ELSE 3 END, created_at DESC LIMIT 1) AS "thumbnail",
        (SELECT jsonb_object_agg(dimension, payload) FROM site_metadata WHERE site_id = s.id::text AND ${PRODUCTION_METADATA_WHERE}) AS "keyMetadata"
       FROM billboard_sites s WHERE ${whereSql} ORDER BY (s.demo_agency_id IS NOT NULL OR s.research_agency_id IS NOT NULL) ASC, s.created_at DESC LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    checkDetailCancelled(signal);
    const adminBySite = new Map<string, { admin1Name?: string; admin2Name?: string }>();
    if (hasGeo && rows.length > 0) {
      const siteIds = rows.map((r: Record<string, unknown>) => String(r.id));
      const adminRows: Array<{ id: string; layer: string; name: string }> = await repo
        .query(
          `SELECT DISTINCT ON (s.id, ei.layer) s.id::text AS id, ei.layer, ef.properties->>'name' AS name
           FROM billboard_sites s
           JOIN enrichment_imports ei
             ON ei.active = true AND ei.data_class = 'production' AND ei.layer IN ('admin1', 'admin2')
           JOIN enrichment_features ef
             ON ef.import_id = ei.id
             AND ef.geom && ST_Expand(ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002)
             AND ST_DWithin(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326), 0.002)
           WHERE s.id = ANY($1::uuid[])
           ORDER BY s.id, ei.layer, ST_Covers(ef.geom, ST_SetSRID(ST_MakePoint(s.longitude, s.latitude), 4326)) DESC`,
          [siteIds],
        )
        .catch(() => []);
      for (const ar of adminRows) {
        const entry = adminBySite.get(ar.id) ?? {};
        if (ar.layer === 'admin1') entry.admin1Name = ar.name;
        else if (ar.layer === 'admin2') entry.admin2Name = ar.name;
        adminBySite.set(ar.id, entry);
      }
    }
    checkDetailCancelled(signal);
    const totalRows = await repo.query(
      `SELECT count(*)::int AS c FROM billboard_sites s WHERE ${whereSql}`,
      params,
    );
    checkDetailCancelled(signal);
    return {
      items: rows.map((row: Record<string, unknown>) => {
        const admin = adminBySite.get(String(row.id));
        return {
          ...row,
          ...(admin?.admin1Name ? { admin1Name: admin.admin1Name } : {}),
          ...(admin?.admin2Name ? { admin2Name: admin.admin2Name } : {}),
          ...demoDisclosure(row.isDemo === true),
          ...researchDisclosure(row.isResearchReference === true, row.researchProvenance),
        };
      }),
      total: totalRows[0]?.c ?? 0,
      page,
      limit,
    };
  }

  /** Authenticated buyer detail of a listed site (faces, assets, metadata, rate cards). */
  async getMarketplaceSite(siteId: string, signal?: AbortSignal, orgId?: string) {
    siteId = siteId.toLowerCase();
    checkDetailCancelled(signal);
    const repo = await this.db.repo(BillboardSiteEntity);
    checkDetailCancelled(signal);
    const rows = await repo.query(
      `SELECT ${SITE_COLUMNS} FROM billboard_sites WHERE id = $1 AND ${demoVisibilitySql('', '$2')}`,
      [siteId, orgId ?? null],
    );
    checkDetailCancelled(signal);
    const site = rows[0];
    if (!site) throw new NotFoundException('Site not found');
    if (site.status !== 'listed') {
      throw new NotFoundException('Site not listed');
    }
    const load = async <T extends ObjectLiteral, R>(
      target: EntityTarget<T>,
      read: (repository: Repository<T>) => Promise<R>,
    ) => {
      checkDetailCancelled(signal);
      const repository = await this.db.repo(target);
      checkDetailCancelled(signal);
      return read(repository);
    };
    const [faces, assets, metadata, allRateCards] = await Promise.all([
      load(SiteFaceEntity, (r) => r.find({ where: { siteId } })),
      load(SiteAssetEntity, (r) => r.find({ where: { siteId } })),
      // Demo-class rows never reach the buyer detail surface (§1.4.1).
      load(SiteMetadataEntity, (r) =>
        r.query(
          `SELECT ${METADATA_COLUMNS} FROM site_metadata WHERE site_id = $1 AND ${PRODUCTION_METADATA_WHERE} ORDER BY created_at ASC`,
          [siteId],
        ),
      ),
      load(RateCardEntity, (r) => r.find({ where: { siteId } })),
    ]);
    checkDetailCancelled(signal);
    const rackRateCards = allRateCards.filter(
      (card) => (!card.rateTier || card.rateTier === 'rack') && !card.agencyOrgId,
    );
    const rateCards = allRateCards.filter((card) => {
      const isRack = (!card.rateTier || card.rateTier === 'rack') && !card.agencyOrgId;
      if (isRack) return true;
      if (card.negotiationStatus !== 'accepted') return false;
      if (!orgId) return false;
      const targets = Array.isArray(card.targetOrgIds) ? card.targetOrgIds : [];
      return card.agencyOrgId === orgId || targets.includes(orgId);
    });
    const problems = publicationProblems(site, faces, rackRateCards, assets);
    if (problems.length) throw new NotFoundException('Site is not ready for the marketplace');
    return {
      ...site,
      ...demoDisclosure(site.isDemo === true),
      ...researchDisclosure(site.isResearchReference === true, site.researchProvenance),
      faces,
      assets: assets.map((asset) => projectMediaAssetEvidence(asset, site)),
      metadata,
      rateCards,
    };
  }
}

function checkDetailCancelled(signal?: AbortSignal) {
  if (signal?.aborted)
    throw new HttpException('The marketplace detail request was cancelled.', 499);
}
