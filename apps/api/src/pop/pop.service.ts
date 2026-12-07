import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import type {
  PartnerPopAssignment,
  PartnerPopWorkspaceResponse,
  PopConditionStatus,
  PopGeofenceStatus,
  PopPhotoKind,
  PopPhotoSummary,
  PopRecordSummary,
} from '@abonten/contracts/pop-monitoring';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { Capability } from '../capabilities/capability.enum';
import type { OrganizationRole } from '../capabilities/organization-roles';
import { DatabaseService } from '../common/database.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { IssueEntity } from '../common/entities/issue.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { PopPhotoEntity } from '../common/entities/pop-photo.entity';
import { ProofOfPerformanceEntity } from '../common/entities/proof-of-performance.entity';
import { StorageService } from '../common/storage.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { CreatePopCheckDto } from './dto/pop.dto';

export interface PopActor {
  userId: string;
  organizationId: string;
  ip?: string;
}

interface AuthorizedPopActor {
  userId: string;
  userName: string;
  organizationId: string;
  orgType: string;
  caps: Set<Capability>;
}

/** Haversine distance in metres between two WGS-84 coordinates. */
export function haversineMetres(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)));
}

export function evaluateGeofence(
  siteLat: number | null,
  siteLon: number | null,
  captureLat: number | null | undefined,
  captureLon: number | null | undefined,
): { distanceMetres: number | null; geofenceStatus: PopGeofenceStatus } {
  if (
    typeof siteLat !== 'number' ||
    typeof siteLon !== 'number' ||
    typeof captureLat !== 'number' ||
    typeof captureLon !== 'number' ||
    !Number.isFinite(siteLat) ||
    !Number.isFinite(siteLon) ||
    !Number.isFinite(captureLat) ||
    !Number.isFinite(captureLon)
  ) {
    return { distanceMetres: null, geofenceStatus: 'missing' };
  }
  const distanceMetres = haversineMetres(siteLat, siteLon, captureLat, captureLon);
  const geofenceStatus: PopGeofenceStatus =
    distanceMetres <= 250 ? 'verified' : distanceMetres <= 1000 ? 'warning' : 'out_of_range';
  return { distanceMetres, geofenceStatus };
}

function severityForPopStatus(status: PopConditionStatus): 'high' | 'medium' {
  if (status === 'site_down' || status === 'creative_missing' || status === 'wrong_creative') {
    return 'high';
  }
  return 'medium';
}

function utcTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

interface JoinedPopRow {
  id: string;
  bookingId: string;
  campaignId: string;
  campaignName: string;
  faceId: string;
  faceLabel: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  country: string;
  siteLatitude: number | null;
  siteLongitude: number | null;
  checkDate: string;
  status: string;
  conditionNotes: string | null;
  latitude: number | null;
  longitude: number | null;
  capturedAt: Date | string | null;
  deviceId: string | null;
  syncState: string;
  integrityFlags: Record<string, unknown> | null;
  linkedIssueId: string | null;
  createdAt: Date | string;
}

@Injectable()
export class PopService {
  constructor(
    private readonly db: DatabaseService,
    private readonly capabilities: CapabilityResolverService,
    private readonly storage: StorageService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async authorize(
    manager: EntityManager,
    actor: PopActor,
    allowedOrgTypes: string[],
    anyRequiredCaps: Capability[],
  ): Promise<AuthorizedPopActor> {
    if (!isUUID(actor.userId) || !isUUID(actor.organizationId)) {
      throw new ForbiddenException('Active organization membership required.');
    }
    const [org, membership, user] = await Promise.all([
      manager
        .getRepository(OrganizationEntity)
        .findOne({ where: { id: actor.organizationId, status: 'active' } }),
      manager.getRepository(MembershipEntity).findOne({
        where: { userId: actor.userId, organizationId: actor.organizationId, status: 'active' },
      }),
      manager.getRepository(UserEntity).findOne({ where: { id: actor.userId, status: 'active' } }),
    ]);
    if (!org || !membership || !user) {
      throw new ForbiddenException('Active organization membership required.');
    }
    if (!allowedOrgTypes.includes(org.type)) {
      throw new ForbiddenException(`Requires ${allowedOrgTypes.join(' or ')} workspace.`);
    }
    const overrides = await manager.getRepository(UserCapabilityOverrideEntity).find({
      where: { userId: actor.userId, organizationId: actor.organizationId },
    });
    const caps = this.capabilities.resolveScoped(
      membership.role as OrganizationRole,
      overrides,
      org.type,
    );
    if (anyRequiredCaps.length > 0 && !anyRequiredCaps.some((cap) => caps.has(cap))) {
      throw new ForbiddenException(`Missing required capability (${anyRequiredCaps.join(' or ')}).`);
    }
    return {
      userId: user.id,
      userName: user.name,
      organizationId: org.id,
      orgType: org.type,
      caps,
    };
  }

  private async writeAudit(
    manager: EntityManager,
    actor: PopActor,
    action: string,
    entityType: string,
    entityId: string,
    before: Record<string, unknown> | null,
    after: Record<string, unknown> | null,
  ): Promise<void> {
    const repo = manager.getRepository(AuditLogEntity);
    await repo.save(
      repo.create({
        actorUserId: actor.userId,
        actorOrgId: actor.organizationId,
        action,
        entityType,
        entityId,
        before,
        after,
        ip: actor.ip,
      }),
    );
  }

  async loadPopRecords(
    manager: EntityManager,
    whereClause: string,
    params: unknown[],
  ): Promise<PopRecordSummary[]> {
    const rows = await manager.query<JoinedPopRow[]>(
      `SELECT
        p.id::text AS id,
        p.booking_id AS "bookingId",
        c.id::text AS "campaignId",
        c.name AS "campaignName",
        COALESCE(p.face_id, b.face_id) AS "faceId",
        COALESCE(f.face_label, 'A') AS "faceLabel",
        s.id::text AS "siteId",
        s.code AS "siteCode",
        s.name AS "siteName",
        s.city AS city,
        s.country AS country,
        s.latitude AS "siteLatitude",
        s.longitude AS "siteLongitude",
        p.check_date::text AS "checkDate",
        p.status AS status,
        p.condition_notes AS "conditionNotes",
        p.latitude AS latitude,
        p.longitude AS longitude,
        COALESCE(p.captured_at, p.created_at) AS "capturedAt",
        p.device_id AS "deviceId",
        p.sync_state AS "syncState",
        p.integrity_flags AS "integrityFlags",
        (
          SELECT i.id::text FROM issues i
          WHERE i.pop_id = p.id::text
          ORDER BY i.created_at DESC
          LIMIT 1
        ) AS "linkedIssueId",
        p.created_at AS "createdAt"
      FROM proofs_of_performance p
      JOIN bookings b ON b.id::text = p.booking_id
      JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
      JOIN campaigns c ON c.id::text = ci.campaign_id
      JOIN site_faces f ON f.id::text = COALESCE(p.face_id, b.face_id)
      JOIN billboard_sites s ON s.id::text = f.site_id
      WHERE ${whereClause}
      ORDER BY p.check_date DESC, COALESCE(p.captured_at, p.created_at) DESC, p.created_at DESC`,
      params,
    );
    if (!rows.length) return [];

    const popIds = rows.map((r) => r.id);
    const photos = await manager.query<
      Array<{
        id: string;
        popId: string;
        kind: string | null;
        exif: Record<string, unknown> | null;
        createdAt: Date | string;
      }>
    >(
      `SELECT id::text AS id, pop_id AS "popId", kind, exif, created_at AS "createdAt"
       FROM pop_photos
       WHERE pop_id = ANY($1::text[]) AND NULLIF(storage_ref, '') IS NOT NULL
       ORDER BY created_at ASC`,
      [popIds],
    );

    const photosByPop = new Map<string, PopPhotoSummary[]>();
    for (const ph of photos) {
      const list = photosByPop.get(ph.popId) ?? [];
      list.push({
        id: ph.id,
        popId: ph.popId,
        kind: (ph.kind ?? 'creative_visible') as PopPhotoKind,
        fileUrl: `/api/pop/photos/${ph.id}/file`,
        exif: ph.exif ?? null,
        createdAt: new Date(ph.createdAt).toISOString(),
      });
      photosByPop.set(ph.popId, list);
    }

    return rows.map((row) => {
      const flags = (row.integrityFlags ?? {}) as Record<string, unknown>;
      const computed = evaluateGeofence(
        row.siteLatitude,
        row.siteLongitude,
        row.latitude,
        row.longitude,
      );
      const distanceMetres =
        typeof flags.distanceMetres === 'number'
          ? flags.distanceMetres
          : computed.distanceMetres;
      const geofenceStatus =
        typeof flags.geofenceStatus === 'string'
          ? (flags.geofenceStatus as PopGeofenceStatus)
          : computed.geofenceStatus;

      return {
        id: row.id,
        bookingId: row.bookingId,
        campaignId: row.campaignId,
        campaignName: row.campaignName,
        faceId: row.faceId,
        faceLabel: row.faceLabel,
        siteId: row.siteId,
        siteCode: row.siteCode,
        siteName: row.siteName,
        city: row.city,
        country: row.country,
        siteLatitude: row.siteLatitude,
        siteLongitude: row.siteLongitude,
        checkDate: row.checkDate,
        status: row.status as PopConditionStatus,
        conditionNotes: row.conditionNotes,
        latitude: row.latitude,
        longitude: row.longitude,
        capturedAt: new Date(row.capturedAt ?? row.createdAt).toISOString(),
        deviceId: row.deviceId,
        syncState: row.syncState as PopRecordSummary['syncState'],
        integrity: {
          distanceMetres,
          geofenceStatus,
          clientRecordId:
            typeof flags.clientRecordId === 'string' ? flags.clientRecordId : null,
          supersedesPopId:
            typeof flags.supersedesPopId === 'string' ? flags.supersedesPopId : null,
          correctionReason:
            typeof flags.correctionReason === 'string' ? flags.correctionReason : null,
          capturedByUserId:
            typeof flags.capturedByUserId === 'string' ? flags.capturedByUserId : null,
          capturedByName:
            typeof flags.capturedByName === 'string' ? flags.capturedByName : null,
        },
        photos: photosByPop.get(row.id) ?? [],
        linkedIssueId: row.linkedIssueId,
        createdAt: new Date(row.createdAt).toISOString(),
      };
    });
  }

  /** Media partner / field operator daily POP workspace. */
  async getPartnerWorkspace(
    actor: PopActor,
    requestedDate?: string,
  ): Promise<PartnerPopWorkspaceResponse> {
    const checkDate = requestedDate ?? utcTodayIso();
    return this.db.transaction(async (manager) => {
      await this.authorize(
        manager,
        actor,
        ['media_partner'],
        [Capability.POP_CAPTURE, Capability.POP_VIEW, Capability.POP_MANAGE],
      );

      const bookingRows = await manager.query<
        Array<{
          bookingId: string;
          campaignId: string;
          campaignName: string;
          agencyOrgName: string;
          clientName: string | null;
          faceId: string;
          faceLabel: string;
          siteId: string;
          siteCode: string;
          siteName: string;
          city: string;
          format: string;
          width: number;
          height: number;
          units: string;
          siteLatitude: number | null;
          siteLongitude: number | null;
          startDate: string;
          endDate: string;
          bookingStatus: string;
          openIssueCount: number;
        }>
      >(
        `SELECT
          b.id::text AS "bookingId",
          c.id::text AS "campaignId",
          c.name AS "campaignName",
          agency.name AS "agencyOrgName",
          client.name AS "clientName",
          b.face_id AS "faceId",
          COALESCE(f.face_label, 'A') AS "faceLabel",
          s.id::text AS "siteId",
          s.code AS "siteCode",
          s.name AS "siteName",
          s.city AS city,
          s.format AS format,
          COALESCE(f.width, s.width) AS width,
          COALESCE(f.height, s.height) AS height,
          COALESCE(f.units, s.units) AS units,
          s.latitude AS "siteLatitude",
          s.longitude AS "siteLongitude",
          b.start_date::text AS "startDate",
          b.end_date::text AS "endDate",
          b.status AS "bookingStatus",
          (
            SELECT COUNT(*)::int FROM issues i
            WHERE i.booking_id = b.id::text AND i.status NOT IN ('resolved', 'closed')
          ) AS "openIssueCount"
        FROM bookings b
        JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
        JOIN campaigns c ON c.id::text = ci.campaign_id
        JOIN organizations agency ON agency.id::text = c.organization_id
        LEFT JOIN organizations client ON client.id::text = c.client_org_id AND client.type = 'brand'
        JOIN site_faces f ON f.id::text = b.face_id
        JOIN billboard_sites s ON s.id::text = f.site_id
        WHERE s.organization_id = $1
          AND b.status IN ('confirmed', 'live', 'held')
        ORDER BY
          CASE b.status WHEN 'live' THEN 0 WHEN 'confirmed' THEN 1 ELSE 2 END ASC,
          b.start_date ASC`,
        [actor.organizationId],
      );

      const recentChecks = await this.loadPopRecords(
        manager,
        's.organization_id = $1',
        [actor.organizationId],
      );

      const latestByBooking = new Map<string, PopRecordSummary>();
      const checkedTodaySet = new Set<string>();
      for (const pop of recentChecks) {
        if (!latestByBooking.has(pop.bookingId)) {
          latestByBooking.set(pop.bookingId, pop);
        }
        if (pop.checkDate === checkDate) {
          checkedTodaySet.add(pop.bookingId);
        }
      }

      const assignments: PartnerPopAssignment[] = bookingRows.map((row) => ({
        bookingId: row.bookingId,
        campaignId: row.campaignId,
        campaignName: row.campaignName,
        agencyOrgName: row.agencyOrgName,
        clientName: row.clientName,
        faceId: row.faceId,
        faceLabel: row.faceLabel,
        siteId: row.siteId,
        siteCode: row.siteCode,
        siteName: row.siteName,
        city: row.city,
        format: row.format,
        dimensions: `${row.width}×${row.height}${row.units}`,
        siteLatitude: row.siteLatitude,
        siteLongitude: row.siteLongitude,
        startDate: row.startDate,
        endDate: row.endDate,
        bookingStatus: row.bookingStatus,
        checkedToday: checkedTodaySet.has(row.bookingId),
        latestPop: latestByBooking.get(row.bookingId) ?? null,
        openIssueCount: Number(row.openIssueCount ?? 0),
      }));

      const checkedToday = assignments.filter((a) => a.checkedToday).length;
      const flaggedCount = assignments.filter(
        (a) => a.openIssueCount > 0 || (a.latestPop && a.latestPop.status !== 'intact'),
      ).length;

      return {
        checkDate,
        assignments,
        recentChecks,
        summary: {
          activeFlights: assignments.length,
          checkedToday,
          pendingToday: Math.max(0, assignments.length - checkedToday),
          flaggedCount,
        },
        asOf: new Date().toISOString(),
      };
    });
  }

  /**
   * Create an immutable POP check (or append-only correction via supersedesPopId).
   * Non-intact statuses automatically open a linked Issue with an SLA deadline.
   */
  async createPopCheck(actor: PopActor, dto: CreatePopCheckDto): Promise<PopRecordSummary> {
    const txResult = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(
        manager,
        actor,
        ['media_partner'],
        [Capability.POP_CAPTURE, Capability.POP_MANAGE],
      );

      const [bookingMeta] = await manager.query<
        Array<{
          bookingId: string;
          bookingStatus: string;
          faceId: string;
          campaignId: string;
          campaignName: string;
          agencyOrgId: string;
          clientOrgId: string | null;
          partnerOrgId: string;
          siteCode: string;
          siteName: string;
          faceLabel: string;
          siteLatitude: number | null;
          siteLongitude: number | null;
        }>
      >(
        `SELECT
          b.id::text AS "bookingId",
          b.status AS "bookingStatus",
          b.face_id AS "faceId",
          c.id::text AS "campaignId",
          c.name AS "campaignName",
          c.organization_id AS "agencyOrgId",
          c.client_org_id AS "clientOrgId",
          s.organization_id AS "partnerOrgId",
          s.code AS "siteCode",
          s.name AS "siteName",
          COALESCE(f.face_label, 'A') AS "faceLabel",
          s.latitude AS "siteLatitude",
          s.longitude AS "siteLongitude"
        FROM bookings b
        JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
        JOIN campaigns c ON c.id::text = ci.campaign_id
        JOIN site_faces f ON f.id::text = b.face_id
        JOIN billboard_sites s ON s.id::text = f.site_id
        WHERE b.id = $1::uuid`,
        [dto.bookingId],
      );

      if (!bookingMeta) throw new NotFoundException('Booking not found.');
      if (bookingMeta.partnerOrgId !== actor.organizationId) {
        throw new ForbiddenException('You can only submit POP checks for your own billboard sites.');
      }
      if (!['confirmed', 'live', 'held'].includes(bookingMeta.bookingStatus)) {
        throw new BadRequestException(
          `POP checks require an active booking (current status: ${bookingMeta.bookingStatus}).`,
        );
      }

      // Offline-first idempotency: deduplicate retries by (bookingId, clientRecordId)
      if (dto.clientRecordId?.trim()) {
        const [existing] = await manager.query<{ id: string }[]>(
          `SELECT id::text AS id FROM proofs_of_performance
           WHERE booking_id = $1 AND integrity_flags->>'clientRecordId' = $2
           LIMIT 1`,
          [dto.bookingId, dto.clientRecordId.trim()],
        );
        if (existing) {
          const [record] = await this.loadPopRecords(manager, 'p.id = $1::uuid', [existing.id]);
          if (record) return { loaded: record, alertMeta: null };
        }
      }

      // Append-only correction validation (never mutating the original synced POP)
      if (dto.supersedesPopId) {
        const [orig] = await manager.query<{ id: string; bookingId: string }[]>(
          `SELECT id::text AS id, booking_id AS "bookingId" FROM proofs_of_performance WHERE id = $1::uuid`,
          [dto.supersedesPopId],
        );
        if (!orig || orig.bookingId !== dto.bookingId) {
          throw new BadRequestException(
            'supersedesPopId must reference an existing POP check on the same booking.',
          );
        }
      }

      const geo = evaluateGeofence(
        bookingMeta.siteLatitude,
        bookingMeta.siteLongitude,
        dto.latitude,
        dto.longitude,
      );

      const checkDate = dto.checkDate ?? utcTodayIso();
      const capturedAt = dto.capturedAt ? new Date(dto.capturedAt) : new Date();

      const popRepo = manager.getRepository(ProofOfPerformanceEntity);
      const created = await popRepo.save(
        popRepo.create({
          bookingId: bookingMeta.bookingId,
          faceId: bookingMeta.faceId,
          checkDate,
          status: dto.status,
          conditionNotes: dto.conditionNotes?.trim() || undefined,
          latitude: dto.latitude ?? undefined,
          longitude: dto.longitude ?? undefined,
          capturedAt,
          deviceId: dto.deviceId?.trim() || 'web-field-capture',
          syncState: 'synced',
          integrityFlags: {
            distanceMetres: geo.distanceMetres,
            geofenceStatus: geo.geofenceStatus,
            ...(dto.clientRecordId?.trim() ? { clientRecordId: dto.clientRecordId.trim() } : {}),
            ...(dto.supersedesPopId ? { supersedesPopId: dto.supersedesPopId } : {}),
            ...(dto.correctionReason?.trim()
              ? { correctionReason: dto.correctionReason.trim() }
              : {}),
            capturedByUserId: auth.userId,
            capturedByName: auth.userName,
          },
        }),
      );

      await this.writeAudit(manager, actor, 'pop.created', 'proof_of_performance', created.id, null, {
        bookingId: bookingMeta.bookingId,
        faceId: bookingMeta.faceId,
        checkDate,
        status: dto.status,
        geofenceStatus: geo.geofenceStatus,
        distanceMetres: geo.distanceMetres,
        supersedesPopId: dto.supersedesPopId ?? null,
      });

      // SPEC §5.4 & §7.3: any non-intact POP status automatically opens an Issue with an SLA clock
      if (dto.status !== 'intact') {
        const severity = severityForPopStatus(dto.status);
        const slaHours = severity === 'high' ? 24 : 48;
        const dueAt = new Date(Date.now() + slaHours * 60 * 60 * 1000);
        const summary = dto.conditionNotes?.trim()
          ? `${bookingMeta.siteCode} (Face ${bookingMeta.faceLabel}): ${dto.conditionNotes.trim()}`
          : `${bookingMeta.siteCode} · ${bookingMeta.siteName} (Face ${bookingMeta.faceLabel}) reported ${dto.status.replaceAll('_', ' ')}`;

        const issueRepo = manager.getRepository(IssueEntity);
        const issue = await issueRepo.save(
          issueRepo.create({
            campaignId: bookingMeta.campaignId,
            bookingId: bookingMeta.bookingId,
            popId: created.id,
            type: dto.status,
            severity,
            status: 'open',
            ownerOrgId: bookingMeta.partnerOrgId,
            summary,
            dueAt,
          }),
        );

        await this.writeAudit(manager, actor, 'issue.auto_created', 'issue', issue.id, null, {
          campaignId: bookingMeta.campaignId,
          bookingId: bookingMeta.bookingId,
          popId: created.id,
          type: dto.status,
          severity,
          dueAt: dueAt.toISOString(),
        });
      }

      const [loaded] = await this.loadPopRecords(manager, 'p.id = $1::uuid', [created.id]);
      return { loaded, alertMeta: dto.status !== 'intact' ? bookingMeta : null };
    });

    if (txResult.alertMeta && this.notifications) {
      const m = txResult.alertMeta;
      const statusLabel = dto.status.replaceAll('_', ' ');
      const targetOrgs = Array.from(
        new Set([m.agencyOrgId, m.clientOrgId].filter((v): v is string => Boolean(v))),
      );
      for (const orgId of targetOrgs) {
        await this.notifications.dispatchToOrganization({
          organizationId: orgId,
          category: 'pop',
          eventType: 'pop.non_intact',
          severity: 'critical',
          title: {
            en: `POP Exception (${statusLabel}) — ${m.siteName} Face ${m.faceLabel}`,
            fr: `Anomalie POP (${statusLabel}) — ${m.siteName} Face ${m.faceLabel}`,
          },
          body: {
            en: `Field verification for "${m.campaignName}" reported "${statusLabel}". An SLA issue has been opened automatically.`,
            fr: `La vérification terrain pour « ${m.campaignName} » a signalé « ${statusLabel} ». Un incident SLA a été ouvert automatiquement.`,
          },
          deepLink: '/monitoring',
          entityType: 'proof_of_performance',
          entityId: txResult.loaded.id,
        });
      }
    }
    return txResult.loaded;
  }

  /** Attach an immutable photograph to a POP check (stored in object storage, never in DB). */
  async uploadPopPhoto(
    actor: PopActor,
    popId: string,
    file: { buffer: Buffer; mimetype: string; originalname?: string } | undefined,
    kind: PopPhotoKind = 'creative_visible',
  ): Promise<PopPhotoSummary> {
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('A JPEG, PNG, or WebP photograph is required.');
    }
    if (file.buffer.length > 10 * 1024 * 1024) {
      throw new BadRequestException('Photo exceeds 10 MB size limit.');
    }

    let meta: sharp.Metadata;
    try {
      const pipeline = sharp(file.buffer, { failOn: 'warning', limitInputPixels: 40_000_000 })
        .timeout({ seconds: 8 });
      meta = await pipeline.metadata();
      // Decode full pixel stream so truncated/corrupt uploads fail cleanly at upload time.
      await pipeline.clone().resize({ width: 16, height: 16, fit: 'inside' }).raw().toBuffer();
    } catch {
      throw new BadRequestException('Uploaded file is not a valid image.');
    }
    const format = meta.format;
    if (!format || !['jpeg', 'png', 'webp'].includes(format)) {
      throw new BadRequestException('Only JPEG, PNG, and WebP photos are supported.');
    }

    const ext = format === 'jpeg' ? 'jpg' : format;
    const mimeType =
      format === 'jpeg' ? 'image/jpeg' : format === 'png' ? 'image/png' : 'image/webp';
    const photoId = randomUUID();
    const storageRef = `pop/${popId}/${photoId}.${ext}`;

    return this.db.transaction(async (manager) => {
      await this.authorize(
        manager,
        actor,
        ['media_partner'],
        [Capability.POP_CAPTURE, Capability.POP_MANAGE],
      );

      const [popOwner] = await manager.query<{ partnerOrgId: string }[]>(
        `SELECT s.organization_id AS "partnerOrgId"
         FROM proofs_of_performance p
         JOIN bookings b ON b.id::text = p.booking_id
         JOIN site_faces f ON f.id::text = COALESCE(p.face_id, b.face_id)
         JOIN billboard_sites s ON s.id::text = f.site_id
         WHERE p.id = $1::uuid`,
        [popId],
      );
      if (!popOwner) throw new NotFoundException('POP check not found.');
      if (popOwner.partnerOrgId !== actor.organizationId) {
        throw new ForbiddenException('You can only upload photos to your own POP checks.');
      }

      await this.storage.store(storageRef, file.buffer, mimeType);

      const photoRepo = manager.getRepository(PopPhotoEntity);
      const saved = await photoRepo.save(
        photoRepo.create({
          id: photoId,
          popId,
          storageRef,
          kind,
          exif: {
            format,
            width: meta.width ?? null,
            height: meta.height ?? null,
            bytes: file.buffer.length,
            hasExif: Boolean(meta.exif),
            originalName: file.originalname?.slice(0, 120) ?? null,
          },
        }),
      );

      await this.writeAudit(manager, actor, 'pop.photo_uploaded', 'pop_photo', saved.id, null, {
        popId,
        kind,
        storageRef,
        bytes: file.buffer.length,
      });

      return {
        id: saved.id,
        popId,
        kind,
        fileUrl: `/api/pop/photos/${saved.id}/file`,
        exif: saved.exif ?? null,
        createdAt: saved.createdAt.toISOString(),
      };
    });
  }

  /** Serve a safe stripped JPEG preview of a POP photo with strict 3-party tenant isolation. */
  async readPopPhotoPreview(actor: PopActor, photoId: string): Promise<Buffer> {
    const storageRef = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(
        manager,
        actor,
        ['media_partner', 'agency', 'brand', 'platform'],
        [],
      );

      const [row] = await manager.query<
        Array<{
          storageRef: string | null;
          partnerOrgId: string;
          agencyOrgId: string;
          clientOrgId: string | null;
        }>
      >(
        `SELECT
          ph.storage_ref AS "storageRef",
          s.organization_id AS "partnerOrgId",
          c.organization_id AS "agencyOrgId",
          c.client_org_id AS "clientOrgId"
        FROM pop_photos ph
        JOIN proofs_of_performance p ON p.id::text = ph.pop_id
        JOIN bookings b ON b.id::text = p.booking_id
        JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
        JOIN campaigns c ON c.id::text = ci.campaign_id
        JOIN site_faces f ON f.id::text = COALESCE(p.face_id, b.face_id)
        JOIN billboard_sites s ON s.id::text = f.site_id
        WHERE ph.id = $1::uuid`,
        [photoId],
      );
      if (!row || !row.storageRef) throw new NotFoundException('POP photo not found.');

      const allowed =
        (auth.orgType === 'media_partner' &&
          row.partnerOrgId === actor.organizationId &&
          (auth.caps.has(Capability.POP_VIEW) || auth.caps.has(Capability.POP_CAPTURE))) ||
        (auth.orgType === 'agency' &&
          row.agencyOrgId === actor.organizationId &&
          (auth.caps.has(Capability.MONITORING_VIEW) || auth.caps.has(Capability.CAMPAIGN_VIEW))) ||
        (auth.orgType === 'brand' &&
          row.clientOrgId === actor.organizationId &&
          (auth.caps.has(Capability.MONITORING_VIEW) ||
            auth.caps.has(Capability.POP_VIEW) ||
            auth.caps.has(Capability.CAMPAIGN_VIEW))) ||
        (auth.orgType === 'platform' && auth.caps.has(Capability.PLATFORM_ADMIN));

      if (!allowed) {
        throw new ForbiddenException('You do not have access to this POP photograph.');
      }
      return row.storageRef;
    });

    let buffer: Buffer;
    try {
      buffer = await this.storage.read(storageRef, 10 * 1024 * 1024);
    } catch {
      throw new NotFoundException('POP photo file not found in storage.');
    }

    try {
      return await sharp(buffer, { failOn: 'warning', limitInputPixels: 40_000_000 })
        .timeout({ seconds: 8 })
        .rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 85 })
        .toBuffer();
    } catch {
      throw new NotFoundException('POP photo could not be rendered.');
    }
  }
}
