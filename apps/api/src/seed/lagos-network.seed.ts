import { DataSource } from 'typeorm';
import type { FacePlanningProfile } from '@abonten/contracts/planning-profile';
import { RateCardEntity } from '../common/entities/rate-card.entity';
import { SiteAssetEntity } from '../common/entities/site-asset.entity';
import { SiteFaceEntity } from '../common/entities/site-face.entity';
import { LAGOS_NETWORK_BOARDS, type LagosNetworkBoardSeed } from './lagos-network.data';
import { IDS } from './seed-ids';

const EFFECTIVE_FROM = new Date('2025-01-01T00:00:00Z');
const CAPTURED_AT = new Date('2025-06-15T09:00:00Z');

function pad12(n: number): string {
  return String(n).padStart(12, '0');
}

function siteUuid(seq: number): string {
  return `33333333-2000-4000-8000-${pad12(seq)}`;
}

function faceUuid(seq: number, faceIndex: number): string {
  return `66666666-2000-4000-8000-${pad12(seq * 10 + faceIndex)}`;
}

function rateCardUuid(seq: number): string {
  return `88888888-2000-4000-8000-${pad12(seq)}`;
}

function assetUuid(seq: number): string {
  return `99999999-2000-4000-8000-${pad12(seq)}`;
}

function projectPoint(
  lat: number,
  lng: number,
  bearingDeg: number,
  distanceMetres: number,
): { latitude: number; longitude: number } {
  const rad = (bearingDeg * Math.PI) / 180;
  const dLat = (distanceMetres / 111320) * Math.cos(rad);
  const cosLat = Math.max(0.1, Math.cos((lat * Math.PI) / 180));
  const dLng = (distanceMetres / (111320 * cosLat)) * Math.sin(rad);
  return {
    latitude: Number((lat + dLat).toFixed(6)),
    longitude: Number((lng + dLng).toFixed(6)),
  };
}

function buildPlanningProfile(
  board: LagosNetworkBoardSeed,
  facingDeg: number,
): FacePlanningProfile {
  const viewingDistanceMetres =
    board.width >= 12 ? 180 : board.width >= 10 ? 150 : 120;
  const sightline = projectPoint(board.lat, board.lng, facingDeg, 120);
  const displaySchedule =
    board.illuminationType === 'none'
      ? { startHour: 6, endHour: 19 }
      : { startHour: 0, endHour: 24 };

  return {
    facingDeg,
    sightline,
    viewingDistanceMetres,
    viewingAngleDeg: 120,
    minimumViewSeconds: 2,
    obstruction: 'clear',
    displaySchedule,
    source: 'Abonten Lagos OSM-aligned seed (synthetic partner declaration)',
    method: 'Derived from Lagos OpenStreetMap arterial alignment for scale testing',
    collectedAt: '2026-11-20T09:00:00Z',
  };
}

/**
 * Seeds 197 OSM-arterial-aligned Lagos billboard sites across all 16 metro LGAs
 * (bringing total listed Lagos partner inventory to exactly 200 sites).
 * Idempotent by deterministic UUIDs; safe to re-run.
 */
export async function seedLagosNetwork(ds: DataSource): Promise<void> {
  let totalFaces = 0;

  await ds.transaction(async (em) => {
    const faceRepo = em.getRepository(SiteFaceEntity);
    const rateRepo = em.getRepository(RateCardEntity);
    const assetRepo = em.getRepository(SiteAssetEntity);

    const facesToSave: SiteFaceEntity[] = [];
    const ratesToSave: RateCardEntity[] = [];
    const assetsToSave: SiteAssetEntity[] = [];

    for (const b of LAGOS_NETWORK_BOARDS) {
      const id = siteUuid(b.seq);
      const area = Number((b.width * b.height).toFixed(2));
      const siteType = b.format === '3d' ? 'spectacular' : 'billboard';
      const marketId = IDS.market[b.marketKey];
      const address = `${b.road}, ${b.lga}`;
      const description =
        `OSM-aligned Lagos arterial seed fixture on ${b.road} (${b.lga}). ` +
        'Synthetic partner inventory and placeholder imagery for scale testing; not field-verified capture evidence.';

      await em.query(
        `INSERT INTO billboard_sites
          (id, organization_id, code, name, type, format, sub_format, latitude, longitude, address, city, region, country, market_id, orientation_deg, viewing_distance, width, height, area, units, illumination_type, illumination_hours, description, status, media_requirements_version, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,1,now(),now())
         ON CONFLICT (id) DO UPDATE SET
           name=EXCLUDED.name, type=EXCLUDED.type, format=EXCLUDED.format, sub_format=EXCLUDED.sub_format,
           latitude=EXCLUDED.latitude, longitude=EXCLUDED.longitude, address=EXCLUDED.address, city=EXCLUDED.city,
           region=EXCLUDED.region, country=EXCLUDED.country, market_id=EXCLUDED.market_id,
           orientation_deg=EXCLUDED.orientation_deg, viewing_distance=EXCLUDED.viewing_distance,
           width=EXCLUDED.width, height=EXCLUDED.height, area=EXCLUDED.area, units=EXCLUDED.units,
           illumination_type=EXCLUDED.illumination_type, illumination_hours=EXCLUDED.illumination_hours,
           description=EXCLUDED.description, status=EXCLUDED.status, updated_at=now()`,
        [
          id,
          IDS.org.accraOutdoor,
          b.code,
          b.name,
          siteType,
          b.format,
          b.subFormat,
          b.lat,
          b.lng,
          address,
          'Lagos',
          'Lagos State',
          'Nigeria',
          marketId,
          (b.bearingDeg + 180) % 360,
          b.width >= 12 ? 180 : b.width >= 10 ? 150 : 120,
          b.width,
          b.height,
          area,
          'm',
          b.illuminationType,
          b.illuminationHours,
          description,
          'listed',
        ],
      );

      const isDigital = b.format === 'digital_led' || b.format === '3d';
      const effectiveFaceCount =
        b.faceCount > 1 ? b.faceCount : b.format === 'static' && b.seq % 3 === 0 ? 2 : 1;

      for (let i = 0; i < effectiveFaceCount; i++) {
        const faceLabel = i === 0 ? 'A' : 'B';
        const facingDeg =
          i === 0 ? (b.bearingDeg + 180) % 360 : b.bearingDeg % 360;
        const omitProfile = b.partialUnprofiled && i === 1;

        facesToSave.push(
          faceRepo.create({
            id: faceUuid(b.seq, i + 1),
            siteId: id,
            faceLabel,
            width: b.width,
            height: b.height,
            area,
            units: 'm',
            bookable: true,
            pixelWidth: isDigital ? b.pixelWidth ?? undefined : undefined,
            pixelHeight: isDigital ? b.pixelHeight ?? undefined : undefined,
            spotLengthSeconds: isDigital ? b.spotLengthSeconds ?? undefined : undefined,
            loopLengthSeconds: isDigital ? b.loopLengthSeconds ?? undefined : undefined,
            spotsPerLoop: isDigital ? b.spotsPerLoop ?? undefined : undefined,
            proofOfPlay: isDigital ? true : undefined,
            planningProfile: omitProfile ? null : buildPlanningProfile(b, facingDeg),
          }),
        );
      }

      ratesToSave.push(
        rateRepo.create({
          id: rateCardUuid(b.seq),
          organizationId: IDS.org.accraOutdoor,
          siteId: id,
          currency: 'NGN',
          rates: {
            perDay: b.perDay,
            perWeek: b.perDay * 6,
            perMonth: b.perDay * 20,
          },
          minBookingDays: null,
          seasonalRules: null,
          effectiveFrom: EFFECTIVE_FROM,
        }),
      );

      assetsToSave.push(
        assetRepo.create({
          id: assetUuid(b.seq),
          siteId: id,
          kind: 'front',
          storageRef: `https://picsum.photos/seed/lagos-board-${b.seq}/800/600`,
          capturedAt: CAPTURED_AT,
        }),
      );
    }

    await faceRepo.save(facesToSave, { chunk: 100 });
    await rateRepo.save(ratesToSave, { chunk: 100 });
    await assetRepo.save(assetsToSave, { chunk: 100 });
    totalFaces = facesToSave.length;
  });

  console.log(
    `  lagos network: ${LAGOS_NETWORK_BOARDS.length} sites, ${totalFaces} faces, ${LAGOS_NETWORK_BOARDS.length} rate cards & placeholder assets`,
  );
}
