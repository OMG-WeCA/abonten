import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import type { EntityManager } from 'typeorm';
import type {
  AgencyCampaignBookingDetail,
  AgencyCampaignsBookingListResponse,
  BookingAmendmentSummary,
  BookingLineItem,
  BookingQuoteSummary,
  BookingWorkflowStatus,
  BrandClientOption,
  CreativeSummary,
  FaceCalendarBlock,
  PartnerBookingsInboxResponse,
  PartnerFaceCalendarRow,
} from '@abonten/contracts/booking-workflow';
import { MembershipEntity } from '../auth/entities/membership.entity';
import { UserCapabilityOverrideEntity } from '../auth/entities/user-capability-override.entity';
import { UserEntity } from '../auth/entities/user.entity';
import { CapabilityResolverService } from '../capabilities/capability-resolver.service';
import { Capability } from '../capabilities/capability.enum';
import type { OrganizationRole } from '../capabilities/organization-roles';
import { DatabaseService } from '../common/database.service';
import { AuditLogEntity } from '../common/entities/audit-log.entity';
import { BillboardSiteEntity } from '../common/entities/billboard-site.entity';
import { BookingEntity } from '../common/entities/booking.entity';
import { BookingAmendmentEntity } from '../common/entities/booking-amendment.entity';
import { CampaignEntity } from '../common/entities/campaign.entity';
import { CampaignItemEntity } from '../common/entities/campaign-item.entity';
import { CreativeEntity } from '../common/entities/creative.entity';
import { OrganizationEntity } from '../common/entities/organization.entity';
import { QuoteEntity } from '../common/entities/quote.entity';
import { RateCardEntity } from '../common/entities/rate-card.entity';
import { SiteFaceEntity } from '../common/entities/site-face.entity';
import { StorageService } from '../common/storage.service';
import { ExchangeRatesService } from '../inventory/exchange-rates.service';
import { NotificationsService } from '../notifications/notifications.service';
import { buildExecutivePdf } from '../reporting/pdf-report.builder';
import {
  estimateFaceCost,
  PLANNING_CURRENCIES,
  planningDays,
  type PlanningRateCard,
} from '../planning/planning-math';
import type {
  AmendBookingDto,
  CancelBookingDto,
  ConfirmBookingDto,
  CreateCampaignFromPlanDto,
  CreateCreativeDto,
  GrantHoldDto,
  MarkQuotePaidDto,
  ReviewCreativeDto,
} from './dto/booking.dto';

export interface BookingActor {
  userId: string;
  organizationId: string;
  ip?: string;
}

interface AuthorizedActor {
  userId: string;
  organizationId: string;
  orgType: string;
  orgName: string;
  defaultCurrency: string;
  caps: Set<Capability>;
}

const VALID_ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function parseValidDate(value: string, field: string): Date {
  if (!VALID_ISO_DATE.test(value)) {
    throw new BadRequestException(`${field} must be a valid YYYY-MM-DD date.`);
  }
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new BadRequestException(`${field} is not a real calendar date.`);
  }
  return dt;
}

function assertValidWindow(startDate: string, endDate: string): number {
  parseValidDate(startDate, 'startDate');
  parseValidDate(endDate, 'endDate');
  const days = planningDays({ startDate, endDate });
  if (!days || days <= 0) {
    throw new BadRequestException('End date must be after start date.');
  }
  if (days > 730) {
    throw new BadRequestException('Booking window cannot exceed 730 days.');
  }
  return days;
}

function vatRateForCountry(country: string | null | undefined): number {
  const norm = (country ?? '').trim().toUpperCase();
  if (norm === 'NG' || norm === 'NIGERIA') return 0.075;
  if (norm === 'GH' || norm === 'GHANA') return 0.15;
  if (
    norm === 'CM' ||
    norm === 'CAMEROON' ||
    norm === 'CI' ||
    norm.includes('IVOIRE') ||
    norm === 'BJ' ||
    norm === 'BENIN'
  ) {
    return 0.18;
  }
  return 0;
}

function roundMoney(amount: number, currency: string): number {
  return ['XOF', 'XAF'].includes(currency)
    ? Math.round(amount)
    : Math.round(amount * 100) / 100;
}

function utcTodayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

interface JoinedBookingRow {
  id: string;
  campaignItemId: string;
  campaignId: string;
  campaignName: string;
  agencyOrgId: string;
  agencyOrgName: string;
  clientOrgId: string | null;
  clientName: string | null;
  faceId: string;
  faceLabel: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  city: string;
  country: string;
  format: string;
  width: number;
  height: number;
  units: string;
  partnerOrgId: string;
  partnerOrgName: string;
  startDate: string;
  endDate: string;
  status: string;
  holdExpiresAt: Date | string | null;
  rate: number | null;
  currency: string | null;
  fxRateRef: number | null;
  cancelledReason: string | null;
  conflictCount: number;
  blackoutCount: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

@Injectable()
export class BookingService {
  constructor(
    private readonly db: DatabaseService,
    private readonly capabilities: CapabilityResolverService,
    private readonly fx: ExchangeRatesService,
    @Optional() private readonly storage?: StorageService,
    @Optional() private readonly notifications?: NotificationsService,
  ) {}

  private async authorize(
    manager: EntityManager,
    actor: BookingActor,
    allowedOrgTypes: string[],
    requiredCaps: Capability[],
  ): Promise<AuthorizedActor> {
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
      throw new ForbiddenException(`This action requires a ${allowedOrgTypes.join(' or ')} organization.`);
    }
    const overrides = await manager.getRepository(UserCapabilityOverrideEntity).find({
      where: { userId: actor.userId, organizationId: actor.organizationId },
    });
    const caps = this.capabilities.resolveScoped(
      membership.role as OrganizationRole,
      overrides,
      org.type,
    );
    for (const cap of requiredCaps) {
      if (!caps.has(cap)) {
        throw new ForbiddenException(`Missing required capability: ${cap}.`);
      }
    }
    return {
      userId: actor.userId,
      organizationId: org.id,
      orgType: org.type,
      orgName: org.name,
      defaultCurrency: org.defaultCurrency,
      caps,
    };
  }

  private async writeAudit(
    manager: EntityManager,
    actor: BookingActor,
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

  /** Auto-expire any partner holds whose hold_expires_at has passed. */
  async expireStaleHolds(manager: EntityManager): Promise<string[]> {
    const expired = await manager.query<{ id: string; campaignItemId: string | null }[]>(
      `UPDATE bookings
       SET status = 'cancelled',
           cancelled_reason = COALESCE(cancelled_reason, 'Hold expired automatically'),
           updated_at = now()
       WHERE status = 'held'
         AND hold_expires_at IS NOT NULL
         AND hold_expires_at <= now()
       RETURNING id::text AS id, campaign_item_id AS "campaignItemId"`,
    );
    if (!expired.length) return [];
    const bookingIds = expired.map((row) => row.id);
    const itemIds = expired.map((row) => row.campaignItemId).filter((v): v is string => Boolean(v));
    if (itemIds.length) {
      await manager.query(
        `UPDATE campaign_items SET status = 'cancelled', updated_at = now() WHERE id::text = ANY($1::text[])`,
        [itemIds],
      );
    }
    await manager.query(
      `UPDATE quotes SET status = 'void', updated_at = now()
       WHERE booking_id = ANY($1::text[]) AND status = 'draft'`,
      [bookingIds],
    );
    return bookingIds;
  }

  /** Lock faces in deterministic UUID order to prevent concurrent double-booking deadlocks. */
  private async lockFaces(manager: EntityManager, faceIds: string[]): Promise<void> {
    const uniqueSorted = [...new Set(faceIds)].sort();
    if (!uniqueSorted.length) return;
    await manager.query(
      `SELECT id FROM site_faces WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [uniqueSorted],
    );
  }

  private async assertNoConflicts(
    manager: EntityManager,
    faceId: string,
    startDate: string,
    endDate: string,
    excludeBookingId?: string,
  ): Promise<void> {
    const overlaps = await manager.query<{ id: string; status: string; startDate: string; endDate: string }[]>(
      `SELECT id::text AS id, status, start_date::text AS "startDate", end_date::text AS "endDate"
       FROM bookings
       WHERE face_id = $1
         AND status IN ('held', 'confirmed', 'live')
         AND start_date < $3::date
         AND end_date > $2::date
         AND ($4::text IS NULL OR id::text <> $4)
       LIMIT 1`,
      [faceId, startDate, endDate, excludeBookingId ?? null],
    );
    if (overlaps.length > 0) {
      const hit = overlaps[0];
      throw new ConflictException(
        `Face is already ${hit.status} from ${hit.startDate} to ${hit.endDate}. Choose different dates or another face.`,
      );
    }
    const blackouts = await manager.query<{ id: string; reason: string; startDate: string; endDate: string }[]>(
      `SELECT id::text AS id, reason, start_date::text AS "startDate", end_date::text AS "endDate"
       FROM face_blackouts
       WHERE face_id = $1
         AND start_date < $3::date
         AND end_date > $2::date
       LIMIT 1`,
      [faceId, startDate, endDate],
    );
    if (blackouts.length > 0) {
      const b = blackouts[0];
      throw new ConflictException(
        `Face has a partner blackout (${b.reason}) from ${b.startDate} to ${b.endDate}.`,
      );
    }
  }

  private async recomputeCampaignStatus(manager: EntityManager, campaignId: string): Promise<string> {
    const rows = await manager.query<{ status: string }[]>(
      `SELECT b.status
       FROM bookings b
       JOIN campaign_items i ON i.id::text = b.campaign_item_id
       WHERE i.campaign_id = $1`,
      [campaignId],
    );
    if (!rows.length) return 'draft';
    const statuses = rows.map((r) => r.status);
    let next: string;
    if (statuses.every((s) => s === 'cancelled')) {
      next = 'cancelled';
    } else if (statuses.every((s) => s === 'completed' || s === 'cancelled')) {
      next = 'completed';
    } else if (statuses.some((s) => s === 'live')) {
      next = 'live';
    } else {
      next = 'booking';
    }
    await manager.query(
      `UPDATE campaigns SET status = $2, updated_at = now() WHERE id = $1::uuid`,
      [campaignId, next],
    );
    return next;
  }

  private mapJoinedBooking(row: JoinedBookingRow): BookingLineItem {
    const days = planningDays({ startDate: row.startDate, endDate: row.endDate }) ?? 0;
    return {
      id: row.id,
      campaignItemId: row.campaignItemId,
      campaignId: row.campaignId,
      campaignName: row.campaignName,
      agencyOrgId: row.agencyOrgId,
      agencyOrgName: row.agencyOrgName,
      clientOrgId: row.clientOrgId,
      clientName: row.clientName,
      faceId: row.faceId,
      faceLabel: row.faceLabel,
      siteId: row.siteId,
      siteCode: row.siteCode,
      siteName: row.siteName,
      city: row.city,
      country: row.country,
      format: row.format,
      dimensions: `${row.width}×${row.height}${row.units}`,
      partnerOrgId: row.partnerOrgId,
      partnerOrgName: row.partnerOrgName,
      startDate: row.startDate,
      endDate: row.endDate,
      days,
      status: row.status as BookingWorkflowStatus,
      holdExpiresAt: row.holdExpiresAt ? new Date(row.holdExpiresAt).toISOString() : null,
      rate: typeof row.rate === 'number' && Number.isFinite(row.rate) ? row.rate : null,
      currency: row.currency ?? 'NGN',
      fxRateRef:
        typeof row.fxRateRef === 'number' && Number.isFinite(row.fxRateRef) ? row.fxRateRef : null,
      cancelledReason: row.cancelledReason,
      conflictCount: Number(row.conflictCount ?? 0),
      blackoutCount: Number(row.blackoutCount ?? 0),
      createdAt: new Date(row.createdAt).toISOString(),
      updatedAt: new Date(row.updatedAt).toISOString(),
    };
  }

  private async queryBookings(
    manager: EntityManager,
    whereClause: string,
    params: unknown[],
  ): Promise<BookingLineItem[]> {
    const rows = await manager.query<JoinedBookingRow[]>(
      `SELECT
        b.id::text AS id,
        b.campaign_item_id AS "campaignItemId",
        c.id::text AS "campaignId",
        c.name AS "campaignName",
        c.organization_id AS "agencyOrgId",
        agency.name AS "agencyOrgName",
        c.client_org_id AS "clientOrgId",
        client.name AS "clientName",
        b.face_id AS "faceId",
        COALESCE(f.face_label, 'A') AS "faceLabel",
        s.id::text AS "siteId",
        s.code AS "siteCode",
        s.name AS "siteName",
        s.city AS city,
        s.country AS country,
        s.format AS format,
        COALESCE(f.width, s.width) AS width,
        COALESCE(f.height, s.height) AS height,
        COALESCE(f.units, s.units) AS units,
        s.organization_id AS "partnerOrgId",
        partner.name AS "partnerOrgName",
        b.start_date::text AS "startDate",
        b.end_date::text AS "endDate",
        b.status AS status,
        b.hold_expires_at AS "holdExpiresAt",
        b.rate AS rate,
        COALESCE(b.currency, c.currency, 'NGN') AS currency,
        b.fx_rate_ref AS "fxRateRef",
        b.cancelled_reason AS "cancelledReason",
        (
          SELECT COUNT(*)::int FROM bookings other
          WHERE other.face_id = b.face_id
            AND other.id <> b.id
            AND other.status IN ('held', 'confirmed', 'live')
            AND other.start_date < b.end_date
            AND other.end_date > b.start_date
        ) AS "conflictCount",
        (
          SELECT COUNT(*)::int FROM face_blackouts fb
          WHERE fb.face_id = b.face_id
            AND fb.start_date < b.end_date
            AND fb.end_date > b.start_date
        ) AS "blackoutCount",
        b.created_at AS "createdAt",
        b.updated_at AS "updatedAt"
      FROM bookings b
      JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
      JOIN campaigns c ON c.id::text = ci.campaign_id
      JOIN organizations agency ON agency.id::text = c.organization_id
      LEFT JOIN organizations client ON client.id::text = c.client_org_id AND client.type = 'brand'
      JOIN site_faces f ON f.id::text = b.face_id
      JOIN billboard_sites s ON s.id::text = f.site_id
      JOIN organizations partner ON partner.id::text = s.organization_id
      WHERE ${whereClause}
      ORDER BY
        CASE b.status
          WHEN 'requested' THEN 0
          WHEN 'held' THEN 1
          WHEN 'confirmed' THEN 2
          WHEN 'live' THEN 3
          WHEN 'completed' THEN 4
          ELSE 5
        END ASC,
        b.created_at DESC`,
      params,
    );
    return rows.map((row) => this.mapJoinedBooking(row));
  }

  /** List active brand client organizations for agency campaign setup. */
  async listBrandClients(actor: BookingActor): Promise<BrandClientOption[]> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['agency'], [Capability.CAMPAIGN_VIEW]);
      const orgs = await manager.getRepository(OrganizationEntity).find({
        where: { type: 'brand', status: 'active' },
        order: { name: 'ASC' },
      });
      return orgs.map((o) => ({
        id: o.id,
        name: o.name,
        country: o.country ?? null,
        defaultCurrency: o.defaultCurrency,
      }));
    });
  }

  /**
   * Convert a planner shortlist into a formal Campaign with per-face Booking requests,
   * row-locked conflict verification, server-side rate quoting + FX snapshot, and draft Quotes.
   */
  async createCampaignFromPlan(
    actor: BookingActor,
    dto: CreateCampaignFromPlanDto,
  ): Promise<AgencyCampaignBookingDetail> {
    if (!PLANNING_CURRENCIES.some((c) => c === dto.currency)) {
      throw new BadRequestException(`Unsupported currency: ${dto.currency}.`);
    }
    assertValidWindow(dto.flightStart, dto.flightEnd);

    const fxSnapshot = await this.fx.getSnapshotOrFallback();

    const detail = await this.db.transaction(async (manager) => {
      await this.authorize(
        manager,
        actor,
        ['agency'],
        [Capability.CAMPAIGN_CREATE, Capability.BOOKING_REQUEST],
      );
      await this.expireStaleHolds(manager);

      let clientOrgId: string | undefined;
      if (dto.clientOrgId) {
        const brand = await manager.getRepository(OrganizationEntity).findOne({
          where: { id: dto.clientOrgId, type: 'brand', status: 'active' },
        });
        if (!brand) {
          throw new BadRequestException('Selected brand client organization was not found.');
        }
        clientOrgId = brand.id;
      }

      // Deduplicate faces and validate per-item windows
      const seenFaces = new Set<string>();
      const normalizedItems = dto.items.map((item) => {
        if (seenFaces.has(item.faceId)) {
          throw new BadRequestException(`Duplicate faceId in booking request: ${item.faceId}.`);
        }
        seenFaces.add(item.faceId);
        const startDate = item.startDate ?? dto.flightStart;
        const endDate = item.endDate ?? dto.flightEnd;
        const days = assertValidWindow(startDate, endDate);
        return {
          faceId: item.faceId,
          startDate,
          endDate,
          days,
          spotsPerLoop: item.spotsPerLoop ?? 1,
        };
      });

      const faceIds = normalizedItems.map((i) => i.faceId);
      await this.lockFaces(manager, faceIds);

      // Load faces + parent sites + rate cards
      const faces = await manager
        .getRepository(SiteFaceEntity)
        .createQueryBuilder('f')
        .where('f.id IN (:...ids)', { ids: faceIds })
        .getMany();
      const faceMap = new Map(faces.map((f) => [f.id, f]));

      if (faceMap.size !== faceIds.length) {
        throw new NotFoundException('One or more selected faces could not be found.');
      }

      const siteIds = [...new Set(faces.map((f) => f.siteId))];
      const [sites, rateCards] = await Promise.all([
        manager
          .getRepository(BillboardSiteEntity)
          .createQueryBuilder('s')
          .where('s.id IN (:...ids)', { ids: siteIds })
          .getMany(),
        manager
          .getRepository(RateCardEntity)
          .createQueryBuilder('r')
          .where('r.site_id IN (:...ids)', { ids: siteIds })
          .getMany(),
      ]);
      const siteMap = new Map(sites.map((s) => [s.id, s]));
      const quoteTargetOrgIds = [
        actor.organizationId,
        ...(dto.clientOrgId ? [dto.clientOrgId] : []),
      ];
      const ratesBySite = new Map<string, PlanningRateCard[]>();
      for (const rc of rateCards) {
        if (!rc.siteId) continue;
        const isRack = (!rc.rateTier || rc.rateTier === 'rack') && !rc.agencyOrgId;
        if (!isRack) {
          // Only partner-accepted negotiated cards targeting this agency or campaign client brand apply
          if (rc.negotiationStatus !== 'accepted') continue;
          const targets = Array.isArray(rc.targetOrgIds) ? rc.targetOrgIds : [];
          const matches =
            (rc.agencyOrgId != null && quoteTargetOrgIds.includes(rc.agencyOrgId)) ||
            targets.some((id) => quoteTargetOrgIds.includes(id));
          if (!matches) continue;
        }
        const list = ratesBySite.get(rc.siteId) ?? [];
        list.push({
          id: rc.id,
          siteId: rc.siteId,
          faceId: rc.faceId ?? null,
          agencyOrgId: rc.agencyOrgId ?? null,
          targetOrgIds: Array.isArray(rc.targetOrgIds) ? rc.targetOrgIds : [],
          rateTier: rc.rateTier ?? (rc.agencyOrgId ? 'agency_negotiated' : 'rack'),
          negotiationStatus: rc.negotiationStatus ?? 'accepted',
          notes: rc.notes ?? null,
          currency: rc.currency,
          rates: rc.rates,
          minBookingDays: rc.minBookingDays ?? null,
          effectiveFrom: rc.effectiveFrom.toISOString(),
          effectiveTo: rc.effectiveTo ? rc.effectiveTo.toISOString() : null,
        });
        ratesBySite.set(rc.siteId, list);
      }

      // Validate eligibility, conflicts, and compute authoritative quotes (Rack default + Agency Negotiated savings)
      const pricedItems: Array<{
        face: SiteFaceEntity;
        site: BillboardSiteEntity;
        startDate: string;
        endDate: string;
        days: number;
        spotsPerLoop: number;
        amount: number;
        rackAmount: number;
        savingsAmount: number;
        discountPct: number;
        rateTier: 'rack' | 'agency_negotiated';
        currency: string;
        nativeAmount: number;
        nativeCurrency: string;
        fxRate: number;
      }> = [];

      for (const item of normalizedItems) {
        const face = faceMap.get(item.faceId)!;
        const site = siteMap.get(face.siteId);
        if (!site) {
          throw new NotFoundException(`Parent site for face ${face.id} not found.`);
        }
        if (site.status !== 'listed' || !face.bookable) {
          throw new BadRequestException(
            `${site.name} (Face ${face.faceLabel}) is not currently listed and bookable.`,
          );
        }
        if (site.demoAgencyId || site.researchAgencyId) {
          throw new BadRequestException(
            `${site.name} is a demo or research reference record and cannot be booked.`,
          );
        }

        await this.assertNoConflicts(manager, face.id, item.startDate, item.endDate);

        const siteRates = ratesBySite.get(site.id) ?? [];
        const faceObj = {
          id: face.id,
          siteId: site.id,
          faceLabel: face.faceLabel,
          bookable: face.bookable,
          pixelWidth: face.pixelWidth ?? null,
          pixelHeight: face.pixelHeight ?? null,
          spotLengthSeconds: face.spotLengthSeconds ?? null,
          loopLengthSeconds: face.loopLengthSeconds ?? null,
          spotsPerLoop: face.spotsPerLoop ?? null,
        };
        const siteObj = {
          id: site.id,
          format: site.format,
          status: site.status,
          rateCards: siteRates,
        };
        const window = { startDate: item.startDate, endDate: item.endDate };

        let nativeAmount: number | null = null;
        let nativeCurrency = dto.currency;
        let convertedAmount: number | null = null;
        let convertedRackAmount: number | null = null;
        let rateTier: 'rack' | 'agency_negotiated' = 'rack';
        let fxRate = 1;

        const direct = estimateFaceCost(
          siteObj,
          faceObj,
          window,
          dto.currency,
          { status: 'available' },
          quoteTargetOrgIds,
        );
        if (direct.status === 'ready') {
          nativeAmount = direct.amount * item.spotsPerLoop;
          nativeCurrency = direct.currency;
          convertedAmount = roundMoney(nativeAmount, dto.currency);
          convertedRackAmount = roundMoney(
            (direct.rackAmount ?? direct.amount) * item.spotsPerLoop,
            dto.currency,
          );
          rateTier = direct.rateTier ?? 'rack';
          const usdRate = fxSnapshot.rates[dto.currency];
          fxRate = typeof usdRate === 'number' && usdRate > 0 ? usdRate : 1;
        } else {
          // Try native currency rate cards + FX conversion
          const candidateCurrencies = [...new Set(siteRates.map((r) => r.currency))];
          for (const candidate of candidateCurrencies) {
            const est = estimateFaceCost(
              siteObj,
              faceObj,
              window,
              candidate,
              { status: 'available' },
              quoteTargetOrgIds,
            );
            if (est.status === 'ready') {
              const rawNative = est.amount * item.spotsPerLoop;
              const rawRack = (est.rackAmount ?? est.amount) * item.spotsPerLoop;
              const converted = this.fx.convert(
                rawNative,
                est.currency,
                dto.currency,
                fxSnapshot.rates,
              );
              const convertedRack = this.fx.convert(
                rawRack,
                est.currency,
                dto.currency,
                fxSnapshot.rates,
              );
              if (converted !== null) {
                nativeAmount = roundMoney(rawNative, est.currency);
                nativeCurrency = est.currency;
                convertedAmount = converted;
                convertedRackAmount = convertedRack ?? converted;
                rateTier = est.rateTier ?? 'rack';
                const fromR = fxSnapshot.rates[est.currency];
                const toR = fxSnapshot.rates[dto.currency];
                fxRate = fromR && toR ? Math.round((toR / fromR) * 10000) / 10000 : 1;
                break;
              }
            }
          }
        }

        if (convertedAmount === null || nativeAmount === null) {
          throw new BadRequestException(
            `No active rate card covers ${site.name} (Face ${face.faceLabel}) for ${item.startDate} to ${item.endDate}.`,
          );
        }

        const rackAmount = Math.max(convertedAmount, convertedRackAmount ?? convertedAmount);
        const savingsAmount = roundMoney(Math.max(0, rackAmount - convertedAmount), dto.currency);
        const discountPct =
          rackAmount > 0 && savingsAmount > 0
            ? Math.round((savingsAmount / rackAmount) * 1000) / 10
            : 0;

        pricedItems.push({
          face,
          site,
          startDate: item.startDate,
          endDate: item.endDate,
          days: item.days,
          spotsPerLoop: item.spotsPerLoop,
          amount: convertedAmount,
          rackAmount,
          savingsAmount,
          discountPct,
          rateTier,
          currency: dto.currency,
          nativeAmount,
          nativeCurrency,
          fxRate,
        });
      }

      const computedTotal = pricedItems.reduce((sum, p) => sum + p.amount, 0);
      const campaignRepo = manager.getRepository(CampaignEntity);
      const campaign = await campaignRepo.save(
        campaignRepo.create({
          organizationId: actor.organizationId,
          clientOrgId,
          name: dto.name.trim(),
          objective: dto.objective?.trim() || 'reach',
          currency: dto.currency,
          totalBudget:
            typeof dto.totalBudget === 'number' && dto.totalBudget > 0
              ? dto.totalBudget
              : roundMoney(computedTotal, dto.currency),
          flightStart: new Date(`${dto.flightStart}T00:00:00Z`),
          flightEnd: new Date(`${dto.flightEnd}T00:00:00Z`),
          targetAudience: dto.targetAudience?.trim() || undefined,
          status: 'booking',
        }),
      );

      const itemRepo = manager.getRepository(CampaignItemEntity);
      const bookingRepo = manager.getRepository(BookingEntity);
      const quoteRepo = manager.getRepository(QuoteEntity);
      const holdRequestedHours = dto.holdRequestedHours ?? 72;
      const requestedHoldExpiresAt = new Date(Date.now() + holdRequestedHours * 3_600_000);

      for (const p of pricedItems) {
        const campaignItem = await itemRepo.save(
          itemRepo.create({
            campaignId: campaign.id,
            faceId: p.face.id,
            startDate: p.startDate,
            endDate: p.endDate,
            rate: p.amount,
            currency: p.currency,
            status: 'requested',
          }),
        );

        const booking = await bookingRepo.save(
          bookingRepo.create({
            campaignItemId: campaignItem.id,
            faceId: p.face.id,
            startDate: p.startDate,
            endDate: p.endDate,
            status: 'requested',
            holdExpiresAt: requestedHoldExpiresAt,
            rate: p.amount,
            currency: p.currency,
            fxRateRef: p.fxRate,
          }),
        );

        const vatRate = vatRateForCountry(p.site.country);
        const taxes = roundMoney(p.amount * vatRate, p.currency);
        const total = roundMoney(p.amount + taxes, p.currency);
        const rackTaxes = roundMoney(p.rackAmount * vatRate, p.currency);
        const rackTotal = roundMoney(p.rackAmount + rackTaxes, p.currency);

        await quoteRepo.save(
          quoteRepo.create({
            campaignId: campaign.id,
            bookingId: booking.id,
            currency: p.currency,
            subtotal: p.amount,
            taxes,
            total,
            rackSubtotal: p.rackAmount,
            rackTaxes,
            rackTotal,
            negotiatedSavings: p.savingsAmount,
            discountPct: p.discountPct,
            rateTier: p.rateTier,
            fxRateRef: p.fxRate,
            status: 'draft',
            lineItems: {
              faceId: p.face.id,
              faceLabel: p.face.faceLabel,
              siteCode: p.site.code,
              siteName: p.site.name,
              startDate: p.startDate,
              endDate: p.endDate,
              days: p.days,
              spotsPerLoop: p.spotsPerLoop,
              nativeAmount: p.nativeAmount,
              nativeCurrency: p.nativeCurrency,
              amount: p.amount,
              currency: p.currency,
              vatRate,
              fxRate: p.fxRate,
              fxSource: fxSnapshot.source,
              fxAsOf: fxSnapshot.asOf,
              holdRequestedHours,
            },
          }),
        );

        await this.writeAudit(
          manager,
          actor,
          'booking.requested',
          'booking',
          booking.id,
          null,
          {
            campaignId: campaign.id,
            faceId: p.face.id,
            startDate: p.startDate,
            endDate: p.endDate,
            rate: p.amount,
            currency: p.currency,
            fxRateRef: p.fxRate,
            holdRequestedHours,
          },
        );
      }

      await this.writeAudit(manager, actor, 'campaign.created', 'campaign', campaign.id, null, {
        name: campaign.name,
        clientOrgId: campaign.clientOrgId ?? null,
        currency: campaign.currency,
        faceCount: pricedItems.length,
        estimatedSubtotal: roundMoney(computedTotal, dto.currency),
      });

      return this.loadAgencyCampaignDetail(manager, actor.organizationId, campaign.id);
    });

    if (this.notifications) {
      const partnerIds = Array.from(new Set(detail.bookings.map((b) => b.partnerOrgId)));
      for (const partnerOrgId of partnerIds) {
        const partnerBookings = detail.bookings.filter((b) => b.partnerOrgId === partnerOrgId);
        const agencyName = partnerBookings[0]?.agencyOrgName ?? 'An agency';
        const faceCount = partnerBookings.length;
        await this.notifications.dispatchToOrganization({
          organizationId: partnerOrgId,
          category: 'booking',
          eventType: 'booking.requested',
          severity: 'info',
          title: {
            en: `New booking request — ${detail.name} (${faceCount} face${faceCount > 1 ? 's' : ''})`,
            fr: `Nouvelle demande de réservation — ${detail.name} (${faceCount} face${faceCount > 1 ? 's' : ''})`,
          },
          body: {
            en: `${agencyName} requested ${faceCount} face${faceCount > 1 ? 's' : ''} (${detail.flightStart} to ${detail.flightEnd}). Review and grant a 48h hold or confirm in Bookings.`,
            fr: `${agencyName} a demandé ${faceCount} face${faceCount > 1 ? 's' : ''} (du ${detail.flightStart} au ${detail.flightEnd}). Accordez une option 48h ou confirmez dans Réservations.`,
          },
          deepLink: '/bookings',
          entityType: 'campaign',
          entityId: detail.id,
          emailActionLabel: { en: 'Open Bookings Inbox', fr: 'Ouvrir les réservations' },
        });
      }
    }

    return detail;
  }

  private async loadAgencyCampaignDetail(
    manager: EntityManager,
    organizationId: string,
    campaignId: string,
  ): Promise<AgencyCampaignBookingDetail> {
    const [campaign] = await manager.query<
      Array<{
        id: string;
        name: string;
        clientOrgId: string | null;
        clientName: string | null;
        objective: string | null;
        targetAudience: string | null;
        currency: string | null;
        totalBudget: number | null;
        flightStart: Date | string | null;
        flightEnd: Date | string | null;
        status: string;
        createdAt: Date | string;
        updatedAt: Date | string;
      }>
    >(
      `SELECT c.id::text AS id, c.name, c.client_org_id AS "clientOrgId", client.name AS "clientName",
              c.objective, c.target_audience AS "targetAudience", c.currency, c.total_budget AS "totalBudget",
              c.flight_start AS "flightStart", c.flight_end AS "flightEnd", c.status,
              c.created_at AS "createdAt", c.updated_at AS "updatedAt"
       FROM campaigns c
       LEFT JOIN organizations client ON client.id::text = c.client_org_id AND client.type = 'brand'
       WHERE c.id = $1::uuid AND c.organization_id = $2`,
      [campaignId, organizationId],
    );
    if (!campaign) {
      throw new NotFoundException('Campaign not found.');
    }

    const bookings = await this.queryBookings(
      manager,
      'c.id = $1::uuid AND c.organization_id = $2',
      [campaignId, organizationId],
    );

    const quotes = await manager.query<
      Array<{
        id: string;
        campaignId: string | null;
        bookingId: string | null;
        currency: string | null;
        subtotal: number | null;
        taxes: number | null;
        total: number | null;
        rackSubtotal: number | null;
        rackTaxes: number | null;
        rackTotal: number | null;
        negotiatedSavings: number | null;
        discountPct: number | null;
        rateTier: string | null;
        invoiceNumber: string | null;
        invoicedAt: Date | string | null;
        paidAt: Date | string | null;
        paymentReference: string | null;
        fxRateRef: number | null;
        status: string;
        lineItems: Record<string, unknown> | null;
        createdAt: Date | string;
        updatedAt: Date | string;
      }>
    >(
      `SELECT id::text AS id, campaign_id AS "campaignId", booking_id AS "bookingId",
              currency, subtotal, taxes, total,
              rack_subtotal AS "rackSubtotal", rack_taxes AS "rackTaxes", rack_total AS "rackTotal",
              negotiated_savings AS "negotiatedSavings", discount_pct AS "discountPct",
              rate_tier AS "rateTier", invoice_number AS "invoiceNumber",
              invoiced_at AS "invoicedAt", paid_at AS "paidAt",
              payment_reference AS "paymentReference", fx_rate_ref AS "fxRateRef",
              status, line_items AS "lineItems", created_at AS "createdAt", updated_at AS "updatedAt"
       FROM quotes
       WHERE campaign_id = $1
       ORDER BY created_at DESC`,
      [campaignId],
    );

    const creatives = await manager.query<
      Array<{
        id: string;
        campaignId: string;
        faceId: string | null;
        faceLabel: string | null;
        siteName: string | null;
        name: string;
        fileRef: string | null;
        storageRef: string | null;
        mimeType: string | null;
        fileSizeBytes: number | null;
        dimensions: string | null;
        status: string;
        reviewNotes: string | null;
        reviewedAt: Date | string | null;
        createdAt: Date | string;
        updatedAt: Date | string;
      }>
    >(
      `SELECT cr.id::text AS id, cr.campaign_id AS "campaignId", cr.face_id AS "faceId",
              f.face_label AS "faceLabel", s.name AS "siteName",
              cr.name, cr.file_ref AS "fileRef", cr.storage_ref AS "storageRef",
              cr.mime_type AS "mimeType", cr.file_size_bytes AS "fileSizeBytes",
              cr.dimensions, cr.status, cr.review_notes AS "reviewNotes",
              cr.reviewed_at AS "reviewedAt",
              cr.created_at AS "createdAt", cr.updated_at AS "updatedAt"
       FROM creatives cr
       LEFT JOIN site_faces f ON f.id::text = cr.face_id
       LEFT JOIN billboard_sites s ON s.id::text = f.site_id
       WHERE cr.campaign_id = $1
       ORDER BY cr.created_at DESC`,
      [campaignId],
    );

    const amendments = await manager.query<
      Array<{
        id: string;
        bookingId: string;
        campaignId: string | null;
        amendmentType: string;
        status: string;
        reason: string;
        previousFaceId: string;
        newFaceId: string;
        previousFaceLabel: string | null;
        newFaceLabel: string | null;
        previousStartDate: Date | string;
        newStartDate: Date | string;
        previousEndDate: Date | string;
        newEndDate: Date | string;
        previousTotal: string | null;
        newTotal: string | null;
        currency: string | null;
        createdAt: Date | string;
      }>
    >(
      `SELECT a.id::text AS id, a.booking_id AS "bookingId", a.campaign_id AS "campaignId",
              a.amendment_type AS "amendmentType", a.status, a.reason,
              a.previous_face_id AS "previousFaceId", a.new_face_id AS "newFaceId",
              CONCAT(ps.name, ' (', COALESCE(pf.face_label, 'A'), ')') AS "previousFaceLabel",
              CONCAT(ns.name, ' (', COALESCE(nf.face_label, 'A'), ')') AS "newFaceLabel",
              a.previous_start_date AS "previousStartDate", a.new_start_date AS "newStartDate",
              a.previous_end_date AS "previousEndDate", a.new_end_date AS "newEndDate",
              a.previous_total AS "previousTotal", a.new_total AS "newTotal",
              a.currency, a.created_at AS "createdAt"
       FROM booking_amendments a
       LEFT JOIN site_faces pf ON pf.id::text = a.previous_face_id
       LEFT JOIN billboard_sites ps ON ps.id::text = pf.site_id
       LEFT JOIN site_faces nf ON nf.id::text = a.new_face_id
       LEFT JOIN billboard_sites ns ON ns.id::text = nf.site_id
       WHERE a.campaign_id = $1
       ORDER BY a.created_at DESC`,
      [campaignId],
    );

    return {
      id: campaign.id,
      name: campaign.name,
      clientOrgId: campaign.clientOrgId,
      clientName: campaign.clientName,
      objective: campaign.objective,
      targetAudience: campaign.targetAudience,
      currency: campaign.currency ?? 'NGN',
      totalBudget: campaign.totalBudget,
      flightStart: campaign.flightStart ? new Date(campaign.flightStart).toISOString().slice(0, 10) : null,
      flightEnd: campaign.flightEnd ? new Date(campaign.flightEnd).toISOString().slice(0, 10) : null,
      status: campaign.status,
      createdAt: new Date(campaign.createdAt).toISOString(),
      updatedAt: new Date(campaign.updatedAt).toISOString(),
      bookings,
      quotes: quotes.map((q) => ({
        id: q.id,
        campaignId: q.campaignId,
        bookingId: q.bookingId,
        currency: q.currency ?? campaign.currency ?? 'NGN',
        subtotal: Number(q.subtotal ?? 0),
        taxes: Number(q.taxes ?? 0),
        total: Number(q.total ?? 0),
        rackSubtotal: q.rackSubtotal != null ? Number(q.rackSubtotal) : Number(q.subtotal ?? 0),
        rackTaxes: q.rackTaxes != null ? Number(q.rackTaxes) : Number(q.taxes ?? 0),
        rackTotal: q.rackTotal != null ? Number(q.rackTotal) : Number(q.total ?? 0),
        negotiatedSavings: q.negotiatedSavings != null ? Number(q.negotiatedSavings) : 0,
        discountPct: q.discountPct != null ? Number(q.discountPct) : 0,
        rateTier: (q.rateTier === 'agency_negotiated' ? 'agency_negotiated' : 'rack') as
          | 'rack'
          | 'agency_negotiated',
        invoiceNumber: q.invoiceNumber ?? null,
        invoicedAt: q.invoicedAt ? new Date(q.invoicedAt).toISOString() : null,
        paidAt: q.paidAt ? new Date(q.paidAt).toISOString() : null,
        paymentReference: q.paymentReference ?? null,
        fxRateRef: q.fxRateRef,
        status: q.status as BookingQuoteSummary['status'],
        lineItems: q.lineItems ?? null,
        createdAt: new Date(q.createdAt).toISOString(),
        updatedAt: new Date(q.updatedAt).toISOString(),
      })),
      creatives: creatives.map((cr) => ({
        id: cr.id,
        campaignId: cr.campaignId,
        faceId: cr.faceId,
        faceLabel: cr.faceLabel,
        siteName: cr.siteName,
        name: cr.name,
        fileRef: cr.fileRef,
        storageRef: cr.storageRef,
        mimeType: cr.mimeType,
        fileSizeBytes: cr.fileSizeBytes,
        dimensions: cr.dimensions,
        status: cr.status as CreativeSummary['status'],
        reviewNotes: cr.reviewNotes,
        reviewedAt: cr.reviewedAt ? new Date(cr.reviewedAt).toISOString() : null,
        createdAt: new Date(cr.createdAt).toISOString(),
        updatedAt: new Date(cr.updatedAt).toISOString(),
      })),
      amendments: amendments.map((am) => ({
        id: am.id,
        bookingId: am.bookingId,
        campaignId: am.campaignId,
        amendmentType: am.amendmentType as BookingAmendmentSummary['amendmentType'],
        status: am.status as BookingAmendmentSummary['status'],
        reason: am.reason,
        previousFaceId: am.previousFaceId,
        newFaceId: am.newFaceId,
        previousFaceLabel: am.previousFaceLabel,
        newFaceLabel: am.newFaceLabel,
        previousStartDate: new Date(am.previousStartDate).toISOString().slice(0, 10),
        newStartDate: new Date(am.newStartDate).toISOString().slice(0, 10),
        previousEndDate: new Date(am.previousEndDate).toISOString().slice(0, 10),
        newEndDate: new Date(am.newEndDate).toISOString().slice(0, 10),
        previousTotal: am.previousTotal !== null ? Number(am.previousTotal) : null,
        newTotal: am.newTotal !== null ? Number(am.newTotal) : null,
        currency: am.currency,
        createdAt: new Date(am.createdAt).toISOString(),
      })),
    };
  }

  /** Agency view: list all owned campaigns with their bookings, quotes, creatives & KPIs. */
  async listAgencyCampaigns(actor: BookingActor): Promise<AgencyCampaignsBookingListResponse> {
    return this.db.transaction(async (manager) => {
      await this.authorize(
        manager,
        actor,
        ['agency'],
        [Capability.CAMPAIGN_VIEW, Capability.BOOKING_VIEW],
      );
      await this.expireStaleHolds(manager);

      const ids = await manager.query<{ id: string }[]>(
        `SELECT id::text AS id FROM campaigns
         WHERE organization_id = $1 AND scenario_of IS NULL
         ORDER BY updated_at DESC, created_at DESC`,
        [actor.organizationId],
      );

      const items: AgencyCampaignBookingDetail[] = [];
      for (const row of ids) {
        items.push(await this.loadAgencyCampaignDetail(manager, actor.organizationId, row.id));
      }

      let pendingRequests = 0;
      let activeHolds = 0;
      let confirmedFaces = 0;
      const committedSpendByCurrency: Record<string, number> = {};
      let nextHoldExpiry: string | null = null;

      for (const c of items) {
        for (const b of c.bookings) {
          if (b.status === 'requested') pendingRequests++;
          if (b.status === 'held') {
            activeHolds++;
            if (b.holdExpiresAt && (!nextHoldExpiry || b.holdExpiresAt < nextHoldExpiry)) {
              nextHoldExpiry = b.holdExpiresAt;
            }
          }
          if (b.status === 'confirmed' || b.status === 'live') {
            confirmedFaces++;
          }
        }
        for (const q of c.quotes) {
          if (q.status === 'issued' || q.status === 'paid') {
            committedSpendByCurrency[q.currency] =
              (committedSpendByCurrency[q.currency] ?? 0) + q.subtotal;
          }
        }
      }

      return {
        items,
        summary: {
          activeCampaigns: items.filter((c) => c.status !== 'cancelled').length,
          pendingRequests,
          activeHolds,
          confirmedFaces,
          committedSpendByCurrency,
          nextHoldExpiry,
        },
        asOf: new Date().toISOString(),
      };
    });
  }

  async getAgencyCampaign(actor: BookingActor, campaignId: string): Promise<AgencyCampaignBookingDetail> {
    return this.db.transaction(async (manager) => {
      await this.authorize(
        manager,
        actor,
        ['agency'],
        [Capability.CAMPAIGN_VIEW, Capability.BOOKING_VIEW],
      );
      await this.expireStaleHolds(manager);
      return this.loadAgencyCampaignDetail(manager, actor.organizationId, campaignId);
    });
  }

  /** Media Partner view: incoming booking requests, holds, confirmed flights & face availability timeline. */
  async listPartnerRequests(
    actor: BookingActor,
    statusFilter?: string,
  ): Promise<PartnerBookingsInboxResponse> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, ['media_partner'], []);
      if (!auth.caps.has(Capability.BOOKING_VIEW) && !auth.caps.has(Capability.BOOKING_APPROVE)) {
        throw new ForbiddenException('Partner booking view or approval access required.');
      }
      await this.expireStaleHolds(manager);

      const allItems = await this.queryBookings(
        manager,
        's.organization_id = $1',
        [actor.organizationId],
      );

      const counts = {
        requested: 0,
        held: 0,
        confirmed: 0,
        live: 0,
        cancelled: 0,
        total: allItems.length,
      };
      const pipelineByCurrency: Record<string, number> = {};
      for (const b of allItems) {
        if (b.status === 'requested') counts.requested++;
        else if (b.status === 'held') counts.held++;
        else if (b.status === 'confirmed') counts.confirmed++;
        else if (b.status === 'live') counts.live++;
        else if (b.status === 'cancelled') counts.cancelled++;

        if (['requested', 'held', 'confirmed', 'live'].includes(b.status) && b.rate !== null) {
          pipelineByCurrency[b.currency] = (pipelineByCurrency[b.currency] ?? 0) + b.rate;
        }
      }

      // Build face availability calendar for faces that have bookings or blackouts
      const faceMap = new Map<string, PartnerFaceCalendarRow>();
      for (const b of allItems) {
        if (b.status === 'cancelled') continue;
        let row = faceMap.get(b.faceId);
        if (!row) {
          row = {
            faceId: b.faceId,
            faceLabel: b.faceLabel,
            siteId: b.siteId,
            siteCode: b.siteCode,
            siteName: b.siteName,
            city: b.city,
            blocks: [],
          };
          faceMap.set(b.faceId, row);
        }
        row.blocks.push({
          id: b.id,
          kind: 'booking',
          status: b.status,
          startDate: b.startDate,
          endDate: b.endDate,
          label: `${b.campaignName} (${b.agencyOrgName})`,
          campaignName: b.campaignName,
          agencyOrgName: b.agencyOrgName,
        });
      }

      const blackouts = await manager.query<
        Array<{
          id: string;
          faceId: string;
          faceLabel: string;
          siteId: string;
          siteCode: string;
          siteName: string;
          city: string;
          startDate: string;
          endDate: string;
          reason: string;
        }>
      >(
        `SELECT fb.id::text AS id, fb.face_id AS "faceId", COALESCE(f.face_label, 'A') AS "faceLabel",
                s.id::text AS "siteId", s.code AS "siteCode", s.name AS "siteName", s.city,
                fb.start_date::text AS "startDate", fb.end_date::text AS "endDate", fb.reason
         FROM face_blackouts fb
         JOIN site_faces f ON f.id::text = fb.face_id
         JOIN billboard_sites s ON s.id::text = f.site_id
         WHERE s.organization_id = $1
         ORDER BY fb.start_date ASC`,
        [actor.organizationId],
      );

      for (const bl of blackouts) {
        let row = faceMap.get(bl.faceId);
        if (!row) {
          row = {
            faceId: bl.faceId,
            faceLabel: bl.faceLabel,
            siteId: bl.siteId,
            siteCode: bl.siteCode,
            siteName: bl.siteName,
            city: bl.city,
            blocks: [],
          };
          faceMap.set(bl.faceId, row);
        }
        row.blocks.push({
          id: bl.id,
          kind: 'blackout',
          status: 'blackout',
          startDate: bl.startDate,
          endDate: bl.endDate,
          label: bl.reason,
        });
      }

      const partnerCreatives = await manager.query<
        Array<{
          id: string;
          campaignId: string;
          campaignName: string | null;
          faceId: string | null;
          faceLabel: string | null;
          siteName: string | null;
          name: string;
          fileRef: string | null;
          storageRef: string | null;
          mimeType: string | null;
          fileSizeBytes: number | null;
          dimensions: string | null;
          status: string;
          reviewNotes: string | null;
          reviewedAt: Date | string | null;
          createdAt: Date | string;
          updatedAt: Date | string;
        }>
      >(
        `SELECT DISTINCT cr.id::text AS id, cr.campaign_id AS "campaignId",
                c.name AS "campaignName", cr.face_id AS "faceId",
                f.face_label AS "faceLabel", s.name AS "siteName",
                cr.name, cr.file_ref AS "fileRef", cr.storage_ref AS "storageRef",
                cr.mime_type AS "mimeType", cr.file_size_bytes AS "fileSizeBytes",
                cr.dimensions, cr.status, cr.review_notes AS "reviewNotes",
                cr.reviewed_at AS "reviewedAt",
                cr.created_at AS "createdAt", cr.updated_at AS "updatedAt"
           FROM creatives cr
           JOIN campaigns c ON c.id::text = cr.campaign_id
           LEFT JOIN site_faces f ON f.id::text = cr.face_id
           LEFT JOIN billboard_sites s ON s.id::text = f.site_id
          WHERE s.organization_id = $1
             OR (cr.face_id IS NULL AND EXISTS (
               SELECT 1 FROM bookings b2
               JOIN campaign_items ci2 ON ci2.id::text = b2.campaign_item_id
               JOIN site_faces f2 ON f2.id::text = b2.face_id
               JOIN billboard_sites s2 ON s2.id::text = f2.site_id
               WHERE ci2.campaign_id = cr.campaign_id AND s2.organization_id = $1
             ))
          ORDER BY cr.created_at DESC
          LIMIT 60`,
        [actor.organizationId],
      );

      const items = statusFilter ? allItems.filter((b) => b.status === statusFilter) : allItems;
      return {
        items,
        counts,
        pipelineByCurrency,
        calendar: [...faceMap.values()].sort((a, b) => a.siteCode.localeCompare(b.siteCode)),
        creatives: partnerCreatives.map((cr) => ({
          id: cr.id,
          campaignId: cr.campaignId,
          campaignName: cr.campaignName,
          faceId: cr.faceId,
          faceLabel: cr.faceLabel,
          siteName: cr.siteName,
          name: cr.name,
          fileRef: cr.fileRef,
          storageRef: cr.storageRef,
          mimeType: cr.mimeType,
          fileSizeBytes: cr.fileSizeBytes,
          dimensions: cr.dimensions,
          status: cr.status as CreativeSummary['status'],
          reviewNotes: cr.reviewNotes,
          reviewedAt: cr.reviewedAt ? new Date(cr.reviewedAt).toISOString() : null,
          createdAt: new Date(cr.createdAt).toISOString(),
          updatedAt: new Date(cr.updatedAt).toISOString(),
        })),
        asOf: new Date().toISOString(),
      };
    });
  }

  /** Media Partner: grant or extend a time-boxed hold (and optional counter-rate). */
  async grantHold(
    actor: BookingActor,
    bookingId: string,
    dto: GrantHoldDto,
  ): Promise<BookingLineItem> {
    const updated = await this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['media_partner'], [Capability.BOOKING_APPROVE]);
      await this.expireStaleHolds(manager);

      const booking = await manager.getRepository(BookingEntity).findOne({ where: { id: bookingId } });
      if (!booking) throw new NotFoundException('Booking not found.');

      await this.lockFaces(manager, [booking.faceId]);

      const [ownership] = await manager.query<
        Array<{ partnerOrgId: string; campaignId: string; country: string }>
      >(
        `SELECT s.organization_id AS "partnerOrgId", ci.campaign_id AS "campaignId", s.country
         FROM site_faces f
         JOIN billboard_sites s ON s.id::text = f.site_id
         JOIN campaign_items ci ON ci.id::text = $2
         WHERE f.id = $1::uuid`,
        [booking.faceId, booking.campaignItemId],
      );
      if (!ownership || ownership.partnerOrgId !== actor.organizationId) {
        throw new ForbiddenException('You can only approve holds for your own billboard faces.');
      }
      if (!['requested', 'held'].includes(booking.status)) {
        throw new BadRequestException(
          `Cannot grant a hold when booking status is "${booking.status}".`,
        );
      }

      await this.assertNoConflicts(
        manager,
        booking.faceId,
        booking.startDate,
        booking.endDate,
        booking.id,
      );

      const holdHours = dto.holdHours ?? 48;
      const before = {
        status: booking.status,
        holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
        rate: booking.rate ?? null,
      };

      const nextRate =
        typeof dto.counterRate === 'number' && dto.counterRate > 0
          ? roundMoney(dto.counterRate, booking.currency ?? 'NGN')
          : booking.rate;
      const holdExpiresAt = new Date(Date.now() + holdHours * 60 * 60 * 1000);

      booking.status = 'held';
      booking.holdExpiresAt = holdExpiresAt;
      if (nextRate !== undefined) booking.rate = nextRate;
      await manager.getRepository(BookingEntity).save(booking);

      if (booking.campaignItemId) {
        await manager.query(
          `UPDATE campaign_items SET status = 'held', rate = COALESCE($2, rate), updated_at = now()
           WHERE id = $1::uuid`,
          [booking.campaignItemId, nextRate ?? null],
        );
      }

      // Sync draft quote if rate countered or notes supplied
      const quote = await manager.getRepository(QuoteEntity).findOne({
        where: { bookingId: booking.id },
      });
      if (quote && quote.status === 'draft') {
        const subtotal = nextRate ?? quote.subtotal ?? 0;
        const vatRate = vatRateForCountry(ownership.country);
        const taxes = roundMoney(subtotal * vatRate, quote.currency ?? booking.currency ?? 'NGN');
        quote.subtotal = subtotal;
        quote.taxes = taxes;
        quote.total = roundMoney(subtotal + taxes, quote.currency ?? booking.currency ?? 'NGN');
        quote.lineItems = {
          ...(quote.lineItems ?? {}),
          amount: subtotal,
          holdHoursGranted: holdHours,
          holdExpiresAt: holdExpiresAt.toISOString(),
          ...(dto.counterRate ? { partnerCounterRate: subtotal } : {}),
          ...(dto.notes ? { partnerNotes: dto.notes.trim() } : {}),
        };
        await manager.getRepository(QuoteEntity).save(quote);
      }

      await this.recomputeCampaignStatus(manager, ownership.campaignId);
      await this.writeAudit(manager, actor, 'booking.held', 'booking', booking.id, before, {
        status: 'held',
        holdExpiresAt: holdExpiresAt.toISOString(),
        holdHours,
        rate: nextRate ?? null,
        notes: dto.notes?.trim() ?? null,
      });

      const [updated] = await this.queryBookings(manager, 'b.id = $1::uuid', [booking.id]);
      return updated;
    });

    if (this.notifications && updated) {
      await this.notifications.dispatchToOrganization({
        organizationId: updated.agencyOrgId,
        category: 'booking',
        eventType: 'booking.held',
        severity: 'warning',
        title: {
          en: `Hold Granted (${dto.holdHours ?? 48}h) — ${updated.siteName} (${updated.faceLabel})`,
          fr: `Option accordée (${dto.holdHours ?? 48}h) — ${updated.siteName} (${updated.faceLabel})`,
        },
        body: {
          en: `${updated.partnerOrgName} granted a time-boxed hold on ${updated.siteName} for "${updated.campaignName}" (${updated.currency} ${Number(updated.rate ?? 0).toLocaleString('en-US')}). Confirm before ${updated.holdExpiresAt ?? 'expiry'}.`,
          fr: `${updated.partnerOrgName} a accordé une option sur ${updated.siteName} pour « ${updated.campaignName} » (${updated.currency} ${Number(updated.rate ?? 0).toLocaleString('fr-FR')}). Confirmez avant ${updated.holdExpiresAt ?? 'expiration'}.`,
        },
        deepLink: '/campaigns',
        entityType: 'booking',
        entityId: updated.id,
        emailActionLabel: { en: 'Review & Confirm Hold', fr: 'Vérifier et confirmer' },
      });
    }
    return updated;
  }

  /**
   * Confirm a booking atomically:
   * - Media Partner (BOOKING_APPROVE): can confirm `requested` or `held` bookings on their faces.
   * - Owning Agency (BOOKING_REQUEST): can confirm partner-granted `held` bookings before expiry.
   * Issues the linked Quote (`status: 'issued'`) so firm spend appears immediately.
   */
  async confirmBooking(
    actor: BookingActor,
    bookingId: string,
    dto: ConfirmBookingDto,
  ): Promise<BookingLineItem> {
    const updated = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, ['media_partner', 'agency'], []);
      await this.expireStaleHolds(manager);

      const booking = await manager.getRepository(BookingEntity).findOne({ where: { id: bookingId } });
      if (!booking) throw new NotFoundException('Booking not found.');

      await this.lockFaces(manager, [booking.faceId]);

      const [meta] = await manager.query<
        Array<{
          partnerOrgId: string;
          agencyOrgId: string;
          campaignId: string;
          country: string;
          siteCode: string;
          siteName: string;
          faceLabel: string;
        }>
      >(
        `SELECT s.organization_id AS "partnerOrgId", c.organization_id AS "agencyOrgId",
                c.id::text AS "campaignId", s.country, s.code AS "siteCode", s.name AS "siteName",
                COALESCE(f.face_label, 'A') AS "faceLabel"
         FROM site_faces f
         JOIN billboard_sites s ON s.id::text = f.site_id
         JOIN campaign_items ci ON ci.id::text = $2
         JOIN campaigns c ON c.id::text = ci.campaign_id
         WHERE f.id = $1::uuid`,
        [booking.faceId, booking.campaignItemId],
      );
      if (!meta) throw new NotFoundException('Booking context not found.');

      if (auth.orgType === 'media_partner') {
        if (!auth.caps.has(Capability.BOOKING_APPROVE) || meta.partnerOrgId !== actor.organizationId) {
          throw new ForbiddenException('Partner booking-approve access on this face is required.');
        }
        if (!['requested', 'held'].includes(booking.status)) {
          throw new BadRequestException(
            `Only requested or held bookings can be confirmed (current: ${booking.status}).`,
          );
        }
      } else {
        if (!auth.caps.has(Capability.BOOKING_REQUEST) || meta.agencyOrgId !== actor.organizationId) {
          throw new ForbiddenException('Agency booking-request access on this campaign is required.');
        }
        if (booking.status !== 'held') {
          throw new BadRequestException(
            'Agencies can confirm a booking once the media partner has granted an active hold.',
          );
        }
        if (booking.holdExpiresAt && booking.holdExpiresAt.getTime() <= Date.now()) {
          throw new ConflictException('This hold has expired. Request a fresh hold from the partner.');
        }
      }

      await this.assertNoConflicts(
        manager,
        booking.faceId,
        booking.startDate,
        booking.endDate,
        booking.id,
      );

      const before = {
        status: booking.status,
        holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
        rate: booking.rate ?? null,
      };

      const currency = booking.currency ?? 'NGN';
      const finalRate =
        auth.orgType === 'media_partner' && typeof dto.agreedRate === 'number' && dto.agreedRate > 0
          ? roundMoney(dto.agreedRate, currency)
          : (booking.rate ?? 0);

      const today = utcTodayIso();
      const nextStatus =
        booking.startDate <= today && today < booking.endDate ? 'live' : 'confirmed';

      booking.status = nextStatus;
      booking.holdExpiresAt = undefined;
      booking.rate = finalRate;
      await manager.getRepository(BookingEntity).save(booking);

      if (booking.campaignItemId) {
        await manager.query(
          `UPDATE campaign_items SET status = $2, rate = $3, updated_at = now() WHERE id = $1::uuid`,
          [booking.campaignItemId, nextStatus, finalRate],
        );
      }

      // Issue or upsert linked Quote so firm spend is locked and visible on /campaigns and /dashboard
      const quoteRepo = manager.getRepository(QuoteEntity);
      let quote = await quoteRepo.findOne({ where: { bookingId: booking.id } });
      const vatRate = vatRateForCountry(meta.country);
      const taxes = roundMoney(finalRate * vatRate, currency);
      const total = roundMoney(finalRate + taxes, currency);
      if (quote) {
        quote.status = 'issued';
        quote.subtotal = finalRate;
        quote.taxes = taxes;
        quote.total = total;
        quote.currency = currency;
        quote.lineItems = {
          ...(quote.lineItems ?? {}),
          amount: finalRate,
          confirmedByOrgType: auth.orgType,
          confirmedAt: new Date().toISOString(),
          ...(dto.notes ? { confirmationNotes: dto.notes.trim() } : {}),
        };
        await quoteRepo.save(quote);
      } else {
        quote = await quoteRepo.save(
          quoteRepo.create({
            campaignId: meta.campaignId,
            bookingId: booking.id,
            currency,
            subtotal: finalRate,
            taxes,
            total,
            fxRateRef: booking.fxRateRef ?? 1,
            status: 'issued',
            lineItems: {
              faceId: booking.faceId,
              faceLabel: meta.faceLabel,
              siteCode: meta.siteCode,
              siteName: meta.siteName,
              startDate: booking.startDate,
              endDate: booking.endDate,
              amount: finalRate,
              currency,
              vatRate,
              confirmedByOrgType: auth.orgType,
              confirmedAt: new Date().toISOString(),
            },
          }),
        );
      }

      await this.recomputeCampaignStatus(manager, meta.campaignId);
      await this.writeAudit(manager, actor, 'booking.confirmed', 'booking', booking.id, before, {
        status: nextStatus,
        rate: finalRate,
        currency,
        quoteId: quote.id,
        quoteStatus: 'issued',
        confirmedByOrgType: auth.orgType,
        notes: dto.notes?.trim() ?? null,
      });

      const [updated] = await this.queryBookings(manager, 'b.id = $1::uuid', [booking.id]);
      return updated;
    });

    if (this.notifications && updated) {
      const targetOrgId =
        actor.organizationId === updated.partnerOrgId
          ? updated.agencyOrgId
          : updated.partnerOrgId;
      const targetLink = actor.organizationId === updated.partnerOrgId ? '/campaigns' : '/bookings';
      await this.notifications.dispatchToOrganization({
        organizationId: targetOrgId,
        category: 'booking',
        eventType: 'booking.confirmed',
        severity: 'success',
        title: {
          en: `Booking Confirmed & Quote Issued — ${updated.siteName} (${updated.faceLabel})`,
          fr: `Réservation confirmée et devis émis — ${updated.siteName} (${updated.faceLabel})`,
        },
        body: {
          en: `"${updated.campaignName}" (${updated.startDate} to ${updated.endDate}) is confirmed at ${updated.currency} ${Number(updated.rate ?? 0).toLocaleString('en-US')} with an issued FX-locked quote.`,
          fr: `« ${updated.campaignName} » (du ${updated.startDate} au ${updated.endDate}) est confirmée à ${updated.currency} ${Number(updated.rate ?? 0).toLocaleString('fr-FR')} avec un devis à taux FX figé.`,
        },
        deepLink: targetLink,
        entityType: 'booking',
        entityId: updated.id,
        emailActionLabel: { en: 'View Confirmed Booking', fr: 'Voir la réservation' },
      });
    }
    return updated;
  }

  /** Pre-live cancellation / decline by either owning agency or owning partner with mandatory reason. */
  async cancelBooking(
    actor: BookingActor,
    bookingId: string,
    dto: CancelBookingDto,
  ): Promise<BookingLineItem> {
    const reason = dto.reason.trim();
    if (reason.length < 3) {
      throw new BadRequestException('A cancellation reason (at least 3 characters) is required.');
    }

    const updated = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, ['agency', 'media_partner'], []);
      await this.expireStaleHolds(manager);

      const booking = await manager.getRepository(BookingEntity).findOne({ where: { id: bookingId } });
      if (!booking) throw new NotFoundException('Booking not found.');

      await this.lockFaces(manager, [booking.faceId]);

      const [meta] = await manager.query<
        Array<{ partnerOrgId: string; agencyOrgId: string; campaignId: string }>
      >(
        `SELECT s.organization_id AS "partnerOrgId", c.organization_id AS "agencyOrgId", c.id::text AS "campaignId"
         FROM site_faces f
         JOIN billboard_sites s ON s.id::text = f.site_id
         JOIN campaign_items ci ON ci.id::text = $2
         JOIN campaigns c ON c.id::text = ci.campaign_id
         WHERE f.id = $1::uuid`,
        [booking.faceId, booking.campaignItemId],
      );
      if (!meta) throw new NotFoundException('Booking context not found.');

      const isOwner =
        (auth.orgType === 'agency' && meta.agencyOrgId === actor.organizationId) ||
        (auth.orgType === 'media_partner' && meta.partnerOrgId === actor.organizationId);
      if (!isOwner) {
        throw new ForbiddenException('You do not have permission to cancel this booking.');
      }

      if (!['requested', 'held', 'confirmed'].includes(booking.status)) {
        throw new BadRequestException(
          `Cannot cancel a booking in "${booking.status}" state (pre-live only).`,
        );
      }

      // Firm confirmed bookings require explicit BOOKING_CANCEL; pending requested/held items can
      // also be withdrawn by an agency requester or declined by a partner approver.
      const canCancelConfirmed = auth.caps.has(Capability.BOOKING_CANCEL);
      const canWithdrawPending =
        canCancelConfirmed ||
        (auth.orgType === 'agency' && auth.caps.has(Capability.BOOKING_REQUEST)) ||
        (auth.orgType === 'media_partner' && auth.caps.has(Capability.BOOKING_APPROVE));
      if (booking.status === 'confirmed' ? !canCancelConfirmed : !canWithdrawPending) {
        throw new ForbiddenException(
          booking.status === 'confirmed'
            ? 'Booking-cancel capability is required to cancel a confirmed booking.'
            : 'Missing capability to cancel or decline this booking.',
        );
      }

      const before = {
        status: booking.status,
        holdExpiresAt: booking.holdExpiresAt?.toISOString() ?? null,
      };

      booking.status = 'cancelled';
      booking.holdExpiresAt = undefined;
      booking.cancelledReason = reason;
      await manager.getRepository(BookingEntity).save(booking);

      if (booking.campaignItemId) {
        await manager.query(
          `UPDATE campaign_items SET status = 'cancelled', updated_at = now() WHERE id = $1::uuid`,
          [booking.campaignItemId],
        );
      }

      await manager.query(
        `UPDATE quotes SET status = 'void', updated_at = now()
         WHERE booking_id = $1 AND status IN ('draft', 'issued')`,
        [booking.id],
      );

      await this.recomputeCampaignStatus(manager, meta.campaignId);
      await this.writeAudit(manager, actor, 'booking.cancelled', 'booking', booking.id, before, {
        status: 'cancelled',
        cancelledReason: reason,
        cancelledByOrgType: auth.orgType,
      });

      const [updated] = await this.queryBookings(manager, 'b.id = $1::uuid', [booking.id]);
      return updated;
    });

    if (this.notifications && updated) {
      const targetOrgId =
        actor.organizationId === updated.partnerOrgId
          ? updated.agencyOrgId
          : updated.partnerOrgId;
      const targetLink = actor.organizationId === updated.partnerOrgId ? '/campaigns' : '/bookings';
      await this.notifications.dispatchToOrganization({
        organizationId: targetOrgId,
        category: 'booking',
        eventType: 'booking.cancelled',
        severity: 'warning',
        title: {
          en: `Booking Cancelled — ${updated.siteName} (${updated.faceLabel})`,
          fr: `Réservation annulée — ${updated.siteName} (${updated.faceLabel})`,
        },
        body: {
          en: `"${updated.campaignName}" booking was cancelled and its quote voided. Reason: ${reason}`,
          fr: `La réservation pour « ${updated.campaignName} » a été annulée et son devis invalidé. Motif : ${reason}`,
        },
        deepLink: targetLink,
        entityType: 'booking',
        entityId: updated.id,
      });
    }
    return updated;
  }

  /** Attach creative artwork to a campaign (and optionally a specific face in that campaign). */
  async addCreative(
    actor: BookingActor,
    campaignId: string,
    dto: CreateCreativeDto,
  ): Promise<CreativeSummary> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['agency'], [Capability.CAMPAIGN_EDIT]);

      const campaign = await manager.getRepository(CampaignEntity).findOne({
        where: { id: campaignId, organizationId: actor.organizationId },
      });
      if (!campaign) throw new NotFoundException('Campaign not found.');

      let faceLabel: string | null = null;
      let siteName: string | null = null;
      if (dto.faceId) {
        const [item] = await manager.query<
          Array<{ faceLabel: string; siteName: string }>
        >(
          `SELECT COALESCE(f.face_label, 'A') AS "faceLabel", s.name AS "siteName"
           FROM campaign_items ci
           JOIN site_faces f ON f.id::text = ci.face_id
           JOIN billboard_sites s ON s.id::text = f.site_id
           WHERE ci.campaign_id = $1 AND ci.face_id = $2
           LIMIT 1`,
          [campaignId, dto.faceId],
        );
        if (!item) {
          throw new BadRequestException('Selected face is not part of this campaign.');
        }
        faceLabel = item.faceLabel;
        siteName = item.siteName;
      }

      const repo = manager.getRepository(CreativeEntity);
      const created = await repo.save(
        repo.create({
          campaignId,
          faceId: dto.faceId ?? undefined,
          name: dto.name.trim(),
          fileRef: dto.fileRef?.trim() || undefined,
          dimensions: dto.dimensions?.trim() || undefined,
          status: dto.status ?? 'uploaded',
        }),
      );

      await this.writeAudit(manager, actor, 'creative.created', 'creative', created.id, null, {
        campaignId,
        faceId: created.faceId ?? null,
        name: created.name,
        status: created.status,
      });

      return {
        id: created.id,
        campaignId,
        faceId: created.faceId ?? null,
        faceLabel,
        siteName,
        name: created.name,
        fileRef: created.fileRef ?? null,
        dimensions: created.dimensions ?? null,
        status: created.status as CreativeSummary['status'],
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };
    });
  }

  /** Remove creative artwork from an agency-owned campaign. */
  async deleteCreative(actor: BookingActor, creativeId: string): Promise<{ deleted: true }> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['agency'], [Capability.CAMPAIGN_EDIT]);

      const [row] = await manager.query<
        Array<{ id: string; campaignId: string; name: string; agencyOrgId: string }>
      >(
        `SELECT cr.id::text AS id, cr.campaign_id AS "campaignId", cr.name, c.organization_id AS "agencyOrgId"
         FROM creatives cr
         JOIN campaigns c ON c.id::text = cr.campaign_id
         WHERE cr.id = $1::uuid`,
        [creativeId],
      );
      if (!row || row.agencyOrgId !== actor.organizationId) {
        throw new NotFoundException('Creative not found.');
      }

      await manager.getRepository(CreativeEntity).delete({ id: creativeId });
      await this.writeAudit(manager, actor, 'creative.deleted', 'creative', creativeId, {
        campaignId: row.campaignId,
        name: row.name,
      }, null);

      return { deleted: true };
    });
  }

  /**
   * Face availability calendar (tenant-safe):
   * - Owning partner sees campaign + agency names.
   * - Non-owning callers (agencies checking availability) only see date windows & status blocks.
   */
  async getFaceCalendar(actor: BookingActor, faceId: string): Promise<FaceCalendarBlock[]> {
    return this.db.transaction(async (manager) => {
      const auth = await this.authorize(
        manager,
        actor,
        ['agency', 'media_partner', 'platform'],
        [],
      );
      if (
        !auth.caps.has(Capability.BOOKING_VIEW) &&
        !auth.caps.has(Capability.MARKETPLACE_VIEW)
      ) {
        throw new ForbiddenException('Booking or marketplace view access required.');
      }
      await this.expireStaleHolds(manager);

      const [face] = await manager.query<Array<{ partnerOrgId: string }>>(
        `SELECT s.organization_id AS "partnerOrgId"
         FROM site_faces f
         JOIN billboard_sites s ON s.id::text = f.site_id
         WHERE f.id = $1::uuid`,
        [faceId],
      );
      if (!face) throw new NotFoundException('Face not found.');

      const isOwner = auth.orgType === 'media_partner' && face.partnerOrgId === actor.organizationId;

      const bookings = await manager.query<
        Array<{
          id: string;
          status: string;
          startDate: string;
          endDate: string;
          campaignName: string | null;
          agencyOrgName: string | null;
        }>
      >(
        `SELECT b.id::text AS id, b.status, b.start_date::text AS "startDate", b.end_date::text AS "endDate",
                c.name AS "campaignName", agency.name AS "agencyOrgName"
         FROM bookings b
         LEFT JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
         LEFT JOIN campaigns c ON c.id::text = ci.campaign_id
         LEFT JOIN organizations agency ON agency.id::text = c.organization_id
         WHERE b.face_id = $1
           AND b.status IN ('held', 'confirmed', 'live')
         ORDER BY b.start_date ASC`,
        [faceId],
      );

      const blackouts = await manager.query<
        Array<{ id: string; startDate: string; endDate: string; reason: string }>
      >(
        `SELECT id::text AS id, start_date::text AS "startDate", end_date::text AS "endDate", reason
         FROM face_blackouts
         WHERE face_id = $1
         ORDER BY start_date ASC`,
        [faceId],
      );

      const blocks: FaceCalendarBlock[] = [
        ...bookings.map((b) => ({
          id: b.id,
          kind: 'booking' as const,
          status: b.status,
          startDate: b.startDate,
          endDate: b.endDate,
          label: isOwner && b.campaignName ? `${b.campaignName} (${b.agencyOrgName})` : b.status,
          campaignName: isOwner ? b.campaignName : null,
          agencyOrgName: isOwner ? b.agencyOrgName : null,
        })),
        ...blackouts.map((bl) => ({
          id: bl.id,
          kind: 'blackout' as const,
          status: 'blackout',
          startDate: bl.startDate,
          endDate: bl.endDate,
          label: isOwner ? bl.reason : 'Unavailable (maintenance)',
        })),
      ];
      return blocks;
    });
  }

  /**
   * Amend a booking (date extension or site swap) with atomic row-locked conflict & blackout
   * verification, recalculated quote totals, immutable amendment history, and audit log (SPEC §5.6).
   */
  async amendBooking(
    actor: BookingActor,
    bookingId: string,
    dto: AmendBookingDto,
  ): Promise<{ booking: BookingLineItem; amendment: BookingAmendmentSummary }> {
    const reason = dto.reason?.trim();
    if (!reason || reason.length < 3) {
      throw new BadRequestException('An amendment reason (at least 3 characters) is required.');
    }

    const tx = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(manager, actor, ['agency', 'media_partner'], []);
      await this.expireStaleHolds(manager);

      const booking = await manager.getRepository(BookingEntity).findOne({ where: { id: bookingId } });
      if (!booking) throw new NotFoundException('Booking not found.');
      if (booking.status === 'cancelled' || booking.status === 'completed') {
        throw new BadRequestException(`Cannot amend a ${booking.status} booking.`);
      }

      const [meta] = await manager.query<
        Array<{
          campaignId: string;
          campaignName: string;
          agencyOrgId: string;
          partnerOrgId: string;
          country: string;
          siteName: string;
          faceLabel: string;
        }>
      >(
        `SELECT c.id::text AS "campaignId", c.name AS "campaignName",
                c.organization_id AS "agencyOrgId", s.organization_id AS "partnerOrgId",
                s.country, s.name AS "siteName", COALESCE(f.face_label, 'A') AS "faceLabel"
           FROM bookings b
           JOIN campaign_items ci ON ci.id::text = b.campaign_item_id
           JOIN campaigns c ON c.id::text = ci.campaign_id
           JOIN site_faces f ON f.id::text = b.face_id
           JOIN billboard_sites s ON s.id::text = f.site_id
          WHERE b.id = $1::uuid`,
        [bookingId],
      );
      if (!meta) throw new NotFoundException('Booking metadata not found.');

      const isAgencyOwner =
        auth.orgType === 'agency' &&
        meta.agencyOrgId === actor.organizationId &&
        (auth.caps.has(Capability.BOOKING_REQUEST) || auth.caps.has(Capability.CAMPAIGN_EDIT));
      const isPartnerOwner =
        auth.orgType === 'media_partner' &&
        meta.partnerOrgId === actor.organizationId &&
        auth.caps.has(Capability.BOOKING_APPROVE);
      if (!isAgencyOwner && !isPartnerOwner) {
        throw new ForbiddenException('You do not have permission to amend this booking.');
      }

      const previousFaceId = booking.faceId;
      const previousStartDate = String(booking.startDate).slice(0, 10);
      const previousEndDate = String(booking.endDate).slice(0, 10);
      const newFaceId = dto.amendmentType === 'site_swap' ? (dto.newFaceId ?? '') : previousFaceId;
      const newStartDate = dto.newStartDate ?? previousStartDate;
      const newEndDate = dto.newEndDate ?? previousEndDate;

      if (dto.amendmentType === 'site_swap' && (!newFaceId || newFaceId === previousFaceId)) {
        throw new BadRequestException('Provide a different replacement faceId for a site swap.');
      }
      const newDays = assertValidWindow(newStartDate, newEndDate);
      const oldDays = Math.max(1, planningDays({ startDate: previousStartDate, endDate: previousEndDate }) ?? 1);

      if (
        newFaceId === previousFaceId &&
        newStartDate === previousStartDate &&
        newEndDate === previousEndDate
      ) {
        throw new BadRequestException('No changes detected — update dates or choose a replacement face.');
      }

      // Lock both faces in deterministic order to avoid deadlocks
      await this.lockFaces(manager, [previousFaceId, newFaceId]);

      // Verify replacement face exists and is listed & bookable
      const [newFaceMeta] = await manager.query<
        Array<{ id: string; partnerOrgId: string; siteName: string; faceLabel: string; country: string }>
      >(
        `SELECT f.id::text AS id, s.organization_id AS "partnerOrgId",
                s.name AS "siteName", COALESCE(f.face_label, 'A') AS "faceLabel", s.country
           FROM site_faces f
           JOIN billboard_sites s ON s.id::text = f.site_id
          WHERE f.id = $1::uuid AND s.status = 'listed' AND f.bookable = true`,
        [newFaceId],
      );
      if (!newFaceMeta) {
        throw new BadRequestException('Target replacement face is not listed or bookable.');
      }
      if (isPartnerOwner && newFaceMeta.partnerOrgId !== actor.organizationId) {
        throw new ForbiddenException('Media partners can only swap to another face in their own inventory.');
      }

      // Atomic overlap + blackout check on new face/window (excluding current booking)
      await this.assertNoConflicts(manager, newFaceId, newStartDate, newEndDate, booking.id);

      // Recompute rate pro-rata from existing rate (or rate card if missing)
      const currency = booking.currency ?? 'NGN';
      const oldRate = Number(booking.rate ?? 0);
      const newRate =
        oldRate > 0 ? roundMoney((oldRate / oldDays) * newDays, currency) : oldRate;
      const vatRate = vatRateForCountry(newFaceMeta.country ?? meta.country);
      const oldTaxes = roundMoney(oldRate * vatRate, currency);
      const previousTotal = roundMoney(oldRate + oldTaxes, currency);
      const newTaxes = roundMoney(newRate * vatRate, currency);
      const newTotal = roundMoney(newRate + newTaxes, currency);

      // Record immutable amendment row
      const amendRepo = manager.getRepository(BookingAmendmentEntity);
      const savedAmend = await amendRepo.save(
        amendRepo.create({
          bookingId: booking.id,
          campaignId: meta.campaignId,
          organizationId: actor.organizationId,
          requestedByUserId: actor.userId,
          approvedByUserId: actor.userId,
          amendmentType: dto.amendmentType,
          status: 'applied',
          reason,
          previousFaceId,
          newFaceId,
          previousStartDate,
          newStartDate,
          previousEndDate,
          newEndDate,
          previousTotal: String(previousTotal),
          newTotal: String(newTotal),
          currency,
          fxRateRef: booking.fxRateRef != null ? String(booking.fxRateRef) : null,
        }),
      );

      const before = {
        faceId: previousFaceId,
        startDate: previousStartDate,
        endDate: previousEndDate,
        rate: oldRate,
      };
      booking.faceId = newFaceId;
      booking.startDate = newStartDate;
      booking.endDate = newEndDate;
      booking.rate = newRate;
      await manager.getRepository(BookingEntity).save(booking);

      if (booking.campaignItemId) {
        await manager.query(
          `UPDATE campaign_items
              SET face_id = $2, start_date = $3::date, end_date = $4::date, rate = $5, updated_at = now()
            WHERE id = $1::uuid`,
          [booking.campaignItemId, newFaceId, newStartDate, newEndDate, newRate],
        );
      }

      // Sync linked quote subtotal/taxes/total
      const quote = await manager.getRepository(QuoteEntity).findOne({
        where: { bookingId: booking.id },
      });
      if (quote && quote.status !== 'void') {
        quote.subtotal = newRate;
        quote.taxes = newTaxes;
        quote.total = newTotal;
        quote.lineItems = {
          ...(quote.lineItems ?? {}),
          faceId: newFaceId,
          siteName: newFaceMeta.siteName,
          faceLabel: newFaceMeta.faceLabel,
          startDate: newStartDate,
          endDate: newEndDate,
          days: newDays,
          amount: newRate,
          lastAmendmentId: savedAmend.id,
          lastAmendmentReason: reason,
        };
        await manager.getRepository(QuoteEntity).save(quote);
      }

      await this.writeAudit(manager, actor, 'booking.amended', 'booking', booking.id, before, {
        amendmentId: savedAmend.id,
        amendmentType: dto.amendmentType,
        faceId: newFaceId,
        startDate: newStartDate,
        endDate: newEndDate,
        rate: newRate,
        reason,
      });

      const [updatedBooking] = await this.queryBookings(manager, 'b.id = $1::uuid', [booking.id]);
      const amendment: BookingAmendmentSummary = {
        id: savedAmend.id,
        bookingId: savedAmend.bookingId,
        campaignId: savedAmend.campaignId ?? null,
        amendmentType: dto.amendmentType,
        status: 'applied',
        reason,
        previousFaceId,
        newFaceId,
        previousFaceLabel: `${meta.siteName} (${meta.faceLabel})`,
        newFaceLabel: `${newFaceMeta.siteName} (${newFaceMeta.faceLabel})`,
        previousStartDate,
        newStartDate,
        previousEndDate,
        newEndDate,
        previousTotal,
        newTotal,
        currency,
        createdAt: savedAmend.createdAt.toISOString(),
      };
      return { booking: updatedBooking, amendment, meta, newPartnerOrgId: newFaceMeta.partnerOrgId };
    });

    if (this.notifications && tx.booking) {
      const targetOrgId =
        actor.organizationId === tx.meta.agencyOrgId ? tx.newPartnerOrgId : tx.meta.agencyOrgId;
      const link = actor.organizationId === tx.meta.agencyOrgId ? '/bookings' : '/campaigns';
      const typeLabelEn = dto.amendmentType === 'site_swap' ? 'Site Swap' : 'Date Extension';
      const typeLabelFr =
        dto.amendmentType === 'site_swap' ? 'Changement de face' : 'Prolongation de dates';
      await this.notifications.dispatchToOrganization({
        organizationId: targetOrgId,
        category: 'booking',
        eventType: 'booking.amended',
        severity: 'info',
        title: {
          en: `Booking Amended (${typeLabelEn}) — ${tx.booking.siteName}`,
          fr: `Réservation modifiée (${typeLabelFr}) — ${tx.booking.siteName}`,
        },
        body: {
          en: `"${tx.booking.campaignName}" updated to ${tx.booking.startDate}–${tx.booking.endDate} (${tx.booking.siteName} ${tx.booking.faceLabel}). Reason: ${reason}`,
          fr: `« ${tx.booking.campaignName} » mise à jour au ${tx.booking.startDate}–${tx.booking.endDate} (${tx.booking.siteName} ${tx.booking.faceLabel}). Motif : ${reason}`,
        },
        deepLink: link,
        entityType: 'booking',
        entityId: tx.booking.id,
      });
    }

    return { booking: tx.booking, amendment: tx.amendment };
  }

  /** Generate a branded executive Quote / PO or Commercial Invoice PDF showcasing Rack vs Agency Negotiated savings (SPEC §5.6). */
  async generateCampaignQuotePdf(
    actor: BookingActor,
    campaignId: string,
    mode: 'quote' | 'invoice' = 'quote',
  ): Promise<{ filename: string; buffer: Buffer }> {
    const { detail, orgName } = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(
        manager,
        actor,
        ['agency', 'brand', 'platform'],
        [Capability.CAMPAIGN_VIEW],
      );
      await this.expireStaleHolds(manager);
      let ownerAgencyOrgId = actor.organizationId;
      if (auth.orgType === 'brand') {
        const [camp] = await manager.query<Array<{ agencyOrgId: string }>>(
          `SELECT organization_id AS "agencyOrgId" FROM campaigns WHERE id = $1::uuid AND client_org_id = $2`,
          [campaignId, actor.organizationId],
        );
        if (!camp) throw new NotFoundException('Campaign not found.');
        ownerAgencyOrgId = camp.agencyOrgId;
      }
      const campaignDetail = await this.loadAgencyCampaignDetail(
        manager,
        ownerAgencyOrgId,
        campaignId,
      );
      return { detail: campaignDetail, orgName: auth.orgName };
    });

    const currency = detail.currency || 'NGN';
    const activeQuotes = detail.quotes.filter((q) => q.status !== 'void');
    const subtotal = activeQuotes.reduce((sum, q) => sum + Number(q.subtotal ?? 0), 0);
    const rackSubtotal = activeQuotes.reduce(
      (sum, q) => sum + Number(q.rackSubtotal ?? q.subtotal ?? 0),
      0,
    );
    const totalSavings = Math.max(0, roundMoney(rackSubtotal - subtotal, currency));
    const savingsPct =
      rackSubtotal > 0 && totalSavings > 0
        ? Math.round((totalSavings / rackSubtotal) * 1000) / 10
        : 0;
    const taxes = activeQuotes.reduce((sum, q) => sum + Number(q.taxes ?? 0), 0);
    const grandTotal = activeQuotes.reduce((sum, q) => sum + Number(q.total ?? 0), 0);
    const fxRef = activeQuotes.find((q) => q.fxRateRef != null)?.fxRateRef;
    const invoiceNumber = activeQuotes.find((q) => q.invoiceNumber)?.invoiceNumber ?? null;
    const paidRef = activeQuotes.find((q) => q.paymentReference)?.paymentReference ?? null;
    const allPaid = activeQuotes.length > 0 && activeQuotes.every((q) => q.status === 'paid');

    const fmt = (n: number) => `${currency} ${Math.round(n).toLocaleString('en-US')}`;

    const rows = detail.bookings.map((b) => {
      const q = detail.quotes.find((qt) => qt.bookingId === b.id && qt.status !== 'void');
      const lineRack = q ? Number(q.rackSubtotal ?? q.subtotal ?? 0) : Number(b.rate ?? 0);
      const lineNet = q ? Number(q.subtotal ?? 0) : Number(b.rate ?? 0);
      const lineDisc = q?.discountPct && q.discountPct > 0 ? `-${q.discountPct}%` : 'Rack';
      return [
        `${b.siteCode} · ${b.siteName} (${b.faceLabel})`,
        `${b.startDate} to ${b.endDate}`,
        fmt(lineRack),
        lineDisc,
        fmt(lineNet),
      ];
    });

    const summaryLines = [
      `Campaign: ${detail.name} | Client: ${detail.clientName ?? 'Internal Agency Campaign'}`,
      `Flight Window: ${detail.flightStart ?? '-'} to ${detail.flightEnd ?? '-'} | Objective: ${detail.objective ?? 'OOH Campaign'}`,
      `Rack Rate Value: ${fmt(rackSubtotal)} | Agency Negotiated Value Saved: ${fmt(totalSavings)} (${savingsPct}%)`,
      `Net Agency Subtotal: ${fmt(subtotal)} | VAT / Taxes: ${fmt(taxes)} | Grand Total: ${fmt(grandTotal)}`,
      invoiceNumber
        ? `Invoice #: ${invoiceNumber} | Payment Status: ${allPaid ? 'PAID' : 'INVOICED'}${paidRef ? ` (Ref: ${paidRef})` : ''}`
        : fxRef != null
          ? `FX Reference Locked at Quote Time: ${Number(fxRef).toFixed(4)} vs USD`
          : 'FX Reference: Native campaign currency',
    ];

    const isInvoice = mode === 'invoice';
    const buffer = buildExecutivePdf({
      title: isInvoice
        ? `Commercial Invoice ${invoiceNumber ?? ''} — ${detail.name}`.trim()
        : `Media Buying Quote & Agency Value — ${detail.name}`,
      subtitle: `${detail.clientName ?? 'Agency Direct'} · ${detail.flightStart ?? ''} to ${detail.flightEnd ?? ''}`,
      organizationName: orgName,
      generatedAtIso: new Date().toISOString(),
      kpis: [
        { label: 'RACK RATE VALUE', value: fmt(rackSubtotal), sublabel: 'Standard public rate', accent: 'blue' },
        {
          label: 'AGENCY SAVINGS',
          value: totalSavings > 0 ? `-${fmt(totalSavings)}` : fmt(0),
          sublabel: totalSavings > 0 ? `${savingsPct}% negotiated discount` : 'Standard rack pricing',
          accent: 'green',
        },
        { label: 'NET SUBTOTAL', value: fmt(subtotal), sublabel: `VAT: ${fmt(taxes)}`, accent: 'amber' },
        {
          label: isInvoice ? (allPaid ? 'PAID TOTAL' : 'INVOICE DUE') : 'QUOTE TOTAL',
          value: fmt(grandTotal),
          sublabel: invoiceNumber ?? 'FX locked',
          accent: 'red',
        },
      ],
      sectionTitle: 'Rack Rate vs. Agency Negotiated Rate Breakdown',
      columns: [
        { header: 'Site & Face', width: 195, align: 'left' },
        { header: 'Flight Window', width: 105, align: 'left' },
        { header: 'Rack Rate', width: 80, align: 'right' },
        { header: 'Agency Tier', width: 55, align: 'right' },
        { header: 'Net Rate', width: 80, align: 'right' },
      ],
      rows,
      summaryLines,
      footerNote: isInvoice
        ? 'Abonten Commercial Platform · Official FX-Locked Commercial Invoice & Agency Value Statement'
        : 'Abonten Commercial Platform · Official FX-Locked Media Buying Quote & Agency Value Statement',
    });

    const safeSlug =
      detail.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 48) || 'campaign';
    return {
      filename: isInvoice
        ? `abonten-invoice-${invoiceNumber ?? safeSlug}.pdf`
        : `abonten-quote-${safeSlug}.pdf`,
      buffer,
    };
  }

  /** Issue a formal commercial invoice (`issued -> invoiced`) for confirmed quotes on a campaign (SPEC §5.6). */
  async issueCampaignInvoice(
    actor: BookingActor,
    campaignId: string,
  ): Promise<{ invoiceNumber: string; invoicedCount: number; total: number; currency: string }> {
    const tx = await this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['agency'], [Capability.CAMPAIGN_EDIT]);

      const camp = await manager.getRepository(CampaignEntity).findOne({
        where: { id: campaignId, organizationId: actor.organizationId },
      });
      if (!camp) throw new NotFoundException('Campaign not found.');

      const quotes = await manager.getRepository(QuoteEntity).find({
        where: { campaignId },
      });
      const eligible = quotes.filter((q) => q.status === 'issued');
      if (!eligible.length) {
        const existingInv = quotes.find((q) => q.status === 'invoiced' || q.status === 'paid');
        if (existingInv?.invoiceNumber) {
          throw new ConflictException(
            `Campaign already invoiced under ${existingInv.invoiceNumber}.`,
          );
        }
        throw new BadRequestException(
          'Confirm at least one booking to issue a quote before generating an invoice.',
        );
      }

      const year = new Date().getUTCFullYear();
      const suffix = randomUUID().slice(0, 6).toUpperCase();
      const invoiceNumber = `INV-${year}-${suffix}`;
      const now = new Date();
      let total = 0;

      for (const q of eligible) {
        q.status = 'invoiced';
        q.invoiceNumber = invoiceNumber;
        q.invoicedAt = now;
        total += Number(q.total ?? 0);
        await manager.getRepository(QuoteEntity).save(q);
      }

      await this.writeAudit(manager, actor, 'quote.invoiced', 'campaign', campaignId, null, {
        invoiceNumber,
        quoteIds: eligible.map((q) => q.id),
        total: roundMoney(total, camp.currency ?? 'NGN'),
        currency: camp.currency ?? 'NGN',
      });

      return {
        invoiceNumber,
        invoicedCount: eligible.length,
        total: roundMoney(total, camp.currency ?? 'NGN'),
        currency: camp.currency ?? 'NGN',
        campaignName: camp.name,
        clientOrgId: camp.clientOrgId ?? null,
      };
    });

    if (this.notifications && tx.clientOrgId) {
      await this.notifications.dispatchToOrganization({
        organizationId: tx.clientOrgId,
        category: 'booking',
        eventType: 'quote.invoiced',
        severity: 'info',
        title: {
          en: `Invoice Issued (${tx.invoiceNumber}) — ${tx.campaignName}`,
          fr: `Facture émise (${tx.invoiceNumber}) — ${tx.campaignName}`,
        },
        body: {
          en: `Invoice ${tx.invoiceNumber} (${tx.currency} ${tx.total.toLocaleString('en-US')}) with agency-negotiated pricing is ready for review.`,
          fr: `La facture ${tx.invoiceNumber} (${tx.currency} ${tx.total.toLocaleString('fr-FR')}) incluant vos tarifs négociés est disponible.`,
        },
        deepLink: '/monitoring',
        entityType: 'campaign',
        entityId: campaignId,
      });
    }

    return {
      invoiceNumber: tx.invoiceNumber,
      invoicedCount: tx.invoicedCount,
      total: tx.total,
      currency: tx.currency,
    };
  }

  /** Record payment settlement on an invoiced quote (`invoiced -> paid`) with audit trail. */
  async markQuotePaid(
    actor: BookingActor,
    quoteId: string,
    dto: MarkQuotePaidDto,
  ): Promise<BookingQuoteSummary> {
    return this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['agency'], [Capability.CAMPAIGN_EDIT]);

      const quoteRepo = manager.getRepository(QuoteEntity);
      const quote = await quoteRepo.findOne({ where: { id: quoteId } });
      if (!quote || !quote.campaignId) throw new NotFoundException('Quote not found.');

      const camp = await manager.getRepository(CampaignEntity).findOne({
        where: { id: quote.campaignId, organizationId: actor.organizationId },
      });
      if (!camp) throw new ForbiddenException('You do not have access to this quote.');

      if (!['issued', 'invoiced'].includes(quote.status)) {
        throw new BadRequestException(`Cannot mark a ${quote.status} quote as paid.`);
      }

      const before = { status: quote.status, paymentReference: quote.paymentReference ?? null };
      const now = new Date();
      if (!quote.invoiceNumber) {
        quote.invoiceNumber = `INV-${now.getUTCFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`;
        quote.invoicedAt = now;
      }
      quote.status = 'paid';
      quote.paidAt = now;
      quote.paymentReference = dto.paymentReference?.trim() || 'SETTLED';
      const saved = await quoteRepo.save(quote);

      await this.writeAudit(manager, actor, 'quote.paid', 'quote', saved.id, before, {
        status: 'paid',
        invoiceNumber: saved.invoiceNumber,
        paymentReference: saved.paymentReference,
        paidAt: now.toISOString(),
      });

      return {
        id: saved.id,
        campaignId: saved.campaignId ?? null,
        bookingId: saved.bookingId ?? null,
        currency: saved.currency ?? camp.currency ?? 'NGN',
        subtotal: Number(saved.subtotal ?? 0),
        taxes: Number(saved.taxes ?? 0),
        total: Number(saved.total ?? 0),
        rackSubtotal: saved.rackSubtotal != null ? Number(saved.rackSubtotal) : Number(saved.subtotal ?? 0),
        rackTaxes: saved.rackTaxes != null ? Number(saved.rackTaxes) : Number(saved.taxes ?? 0),
        rackTotal: saved.rackTotal != null ? Number(saved.rackTotal) : Number(saved.total ?? 0),
        negotiatedSavings: saved.negotiatedSavings != null ? Number(saved.negotiatedSavings) : 0,
        discountPct: saved.discountPct != null ? Number(saved.discountPct) : 0,
        rateTier: (saved.rateTier === 'agency_negotiated' ? 'agency_negotiated' : 'rack') as
          | 'rack'
          | 'agency_negotiated',
        invoiceNumber: saved.invoiceNumber ?? null,
        invoicedAt: saved.invoicedAt ? saved.invoicedAt.toISOString() : null,
        paidAt: saved.paidAt ? saved.paidAt.toISOString() : null,
        paymentReference: saved.paymentReference ?? null,
        fxRateRef: saved.fxRateRef ?? null,
        status: 'paid',
        lineItems: saved.lineItems ?? null,
        createdAt: saved.createdAt.toISOString(),
        updatedAt: saved.updatedAt.toISOString(),
      };
    });
  }

  /** Upload creative artwork binary to object storage (MinIO/S3) and notify partner(s) for review. */
  async uploadCreative(
    actor: BookingActor,
    campaignId: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
    meta: { name?: string; faceId?: string; dimensions?: string },
  ): Promise<CreativeSummary> {
    if (!this.storage) {
      throw new BadRequestException('Object storage service is unavailable.');
    }
    const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);
    if (!file || !file.buffer?.length) {
      throw new BadRequestException('Artwork file is required.');
    }
    if (!allowedMimes.has(file.mimetype)) {
      throw new BadRequestException('Allowed artwork formats: PNG, JPEG, WebP, or PDF.');
    }
    if (file.size > 15 * 1024 * 1024) {
      throw new BadRequestException('Artwork file cannot exceed 15 MB.');
    }

    const ext =
      file.mimetype === 'application/pdf'
        ? 'pdf'
        : file.mimetype === 'image/png'
          ? 'png'
          : file.mimetype === 'image/webp'
            ? 'webp'
            : 'jpg';
    const storageRef = `creatives/${campaignId}/${randomUUID()}.${ext}`;

    const tx = await this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['agency'], [Capability.CAMPAIGN_EDIT]);

      const camp = await manager.getRepository(CampaignEntity).findOne({
        where: { id: campaignId, organizationId: actor.organizationId },
      });
      if (!camp) throw new NotFoundException('Campaign not found.');

      let faceLabel: string | null = null;
      let siteName: string | null = null;
      let partnerOrgIds: string[];

      if (meta.faceId) {
        const [linked] = await manager.query<
          Array<{ faceLabel: string | null; siteName: string | null; partnerOrgId: string }>
        >(
          `SELECT f.face_label AS "faceLabel", s.name AS "siteName", s.organization_id AS "partnerOrgId"
             FROM campaign_items ci
             JOIN site_faces f ON f.id::text = ci.face_id
             JOIN billboard_sites s ON s.id::text = f.site_id
            WHERE ci.campaign_id = $1 AND ci.face_id = $2
            LIMIT 1`,
          [campaignId, meta.faceId],
        );
        if (!linked) {
          throw new BadRequestException('Selected face is not part of this campaign.');
        }
        faceLabel = linked.faceLabel;
        siteName = linked.siteName;
        partnerOrgIds = [linked.partnerOrgId];
      } else {
        const partnerRows = await manager.query<Array<{ partnerOrgId: string }>>(
          `SELECT DISTINCT s.organization_id AS "partnerOrgId"
             FROM campaign_items ci
             JOIN site_faces f ON f.id::text = ci.face_id
             JOIN billboard_sites s ON s.id::text = f.site_id
            WHERE ci.campaign_id = $1`,
          [campaignId],
        );
        partnerOrgIds = partnerRows.map((r) => r.partnerOrgId);
      }

      await this.storage!.store(storageRef, file.buffer, file.mimetype);

      const repo = manager.getRepository(CreativeEntity);
      const saved = await repo.save(
        repo.create({
          campaignId,
          faceId: meta.faceId || undefined,
          name: meta.name?.trim() || file.originalname.slice(0, 160),
          fileRef: `/api/booking/creatives/file`,
          storageRef,
          mimeType: file.mimetype,
          fileSizeBytes: file.size,
          dimensions: meta.dimensions?.trim() || undefined,
          status: 'uploaded',
        }),
      );
      saved.fileRef = `/api/booking/creatives/${saved.id}/file`;
      await repo.save(saved);

      await this.writeAudit(manager, actor, 'creative.uploaded', 'creative', saved.id, null, {
        campaignId,
        faceId: meta.faceId ?? null,
        name: saved.name,
        mimeType: file.mimetype,
        fileSizeBytes: file.size,
      });

      const summary: CreativeSummary = {
        id: saved.id,
        campaignId,
        campaignName: camp.name,
        faceId: saved.faceId ?? null,
        faceLabel,
        siteName,
        name: saved.name,
        fileRef: saved.fileRef ?? null,
        storageRef: saved.storageRef ?? null,
        mimeType: saved.mimeType ?? null,
        fileSizeBytes: saved.fileSizeBytes ?? null,
        dimensions: saved.dimensions ?? null,
        status: 'uploaded',
        reviewNotes: null,
        reviewedAt: null,
        createdAt: saved.createdAt.toISOString(),
        updatedAt: saved.updatedAt.toISOString(),
      };
      return { summary, campaignName: camp.name, partnerOrgIds };
    });

    if (this.notifications) {
      for (const partnerOrgId of tx.partnerOrgIds) {
        await this.notifications.dispatchToOrganization({
          organizationId: partnerOrgId,
          category: 'creative',
          eventType: 'creative.uploaded',
          severity: 'info',
          title: {
            en: `Creative Artwork Uploaded for Review — ${tx.campaignName}`,
            fr: `Création publicitaire à valider — ${tx.campaignName}`,
          },
          body: {
            en: `Artwork "${tx.summary.name}" was uploaded for ${tx.summary.siteName ?? tx.campaignName}. Review and approve in Bookings before installation.`,
            fr: `La création « ${tx.summary.name} » a été déposée pour ${tx.summary.siteName ?? tx.campaignName}. Vérifiez et validez dans Réservations avant pose.`,
          },
          deepLink: '/bookings',
          entityType: 'creative',
          entityId: tx.summary.id,
        });
      }
    }

    return tx.summary;
  }

  /** Stream an uploaded creative artwork binary with strict tenant verification. */
  async readCreativeFile(
    actor: BookingActor,
    creativeId: string,
  ): Promise<{ buffer: Buffer; mimeType: string; filename: string }> {
    if (!this.storage) {
      throw new NotFoundException('Creative file storage is unavailable.');
    }
    const meta = await this.db.transaction(async (manager) => {
      const auth = await this.authorize(
        manager,
        actor,
        ['agency', 'media_partner', 'brand', 'platform'],
        [],
      );
      const [row] = await manager.query<
        Array<{
          id: string;
          name: string;
          storageRef: string | null;
          mimeType: string | null;
          agencyOrgId: string;
          clientOrgId: string | null;
          partnerMatches: boolean;
        }>
      >(
        `SELECT cr.id::text AS id, cr.name, cr.storage_ref AS "storageRef", cr.mime_type AS "mimeType",
                c.organization_id AS "agencyOrgId", c.client_org_id AS "clientOrgId",
                EXISTS (
                  SELECT 1 FROM campaign_items ci
                  JOIN site_faces f ON f.id::text = ci.face_id
                  JOIN billboard_sites s ON s.id::text = f.site_id
                  WHERE ci.campaign_id = cr.campaign_id AND s.organization_id = $2
                ) AS "partnerMatches"
           FROM creatives cr
           JOIN campaigns c ON c.id::text = cr.campaign_id
          WHERE cr.id = $1::uuid`,
        [creativeId, actor.organizationId],
      );
      if (!row || !row.storageRef) {
        throw new NotFoundException('Uploaded creative file not found.');
      }
      const allowed =
        auth.orgType === 'platform' ||
        (auth.orgType === 'agency' && row.agencyOrgId === actor.organizationId) ||
        (auth.orgType === 'brand' && row.clientOrgId === actor.organizationId) ||
        (auth.orgType === 'media_partner' && row.partnerMatches);
      if (!allowed) {
        throw new ForbiddenException('You do not have access to this creative file.');
      }
      return row;
    });

    const buffer = await this.storage.read(meta.storageRef!);
    return {
      buffer,
      mimeType: meta.mimeType ?? 'application/octet-stream',
      filename: meta.name.replace(/[^a-zA-Z0-9._-]+/g, '_'),
    };
  }

  /** Media Partner approves or rejects uploaded creative artwork before flight installation. */
  async reviewCreative(
    actor: BookingActor,
    creativeId: string,
    dto: ReviewCreativeDto,
  ): Promise<CreativeSummary> {
    const tx = await this.db.transaction(async (manager) => {
      await this.authorize(manager, actor, ['media_partner'], [Capability.BOOKING_APPROVE]);

      const [row] = await manager.query<
        Array<{
          id: string;
          campaignId: string;
          campaignName: string;
          agencyOrgId: string;
          faceId: string | null;
          faceLabel: string | null;
          siteName: string | null;
          partnerMatches: boolean;
        }>
      >(
        `SELECT cr.id::text AS id, cr.campaign_id AS "campaignId", c.name AS "campaignName",
                c.organization_id AS "agencyOrgId", cr.face_id AS "faceId",
                f.face_label AS "faceLabel", s.name AS "siteName",
                (s.organization_id = $2 OR EXISTS (
                  SELECT 1 FROM campaign_items ci
                  JOIN site_faces f2 ON f2.id::text = ci.face_id
                  JOIN billboard_sites s2 ON s2.id::text = f2.site_id
                  WHERE ci.campaign_id = cr.campaign_id AND s2.organization_id = $2
                )) AS "partnerMatches"
           FROM creatives cr
           JOIN campaigns c ON c.id::text = cr.campaign_id
           LEFT JOIN site_faces f ON f.id::text = cr.face_id
           LEFT JOIN billboard_sites s ON s.id::text = f.site_id
          WHERE cr.id = $1::uuid`,
        [creativeId, actor.organizationId],
      );
      if (!row) throw new NotFoundException('Creative not found.');
      if (!row.partnerMatches) {
        throw new ForbiddenException('You can only review creatives linked to your inventory.');
      }

      const repo = manager.getRepository(CreativeEntity);
      const creative = await repo.findOne({ where: { id: creativeId } });
      if (!creative) throw new NotFoundException('Creative not found.');

      const before = { status: creative.status, reviewNotes: creative.reviewNotes ?? null };
      creative.status = dto.decision;
      creative.reviewNotes = dto.notes?.trim() ?? null;
      creative.reviewedByUserId = actor.userId;
      creative.reviewedAt = new Date();
      const saved = await repo.save(creative);

      await this.writeAudit(manager, actor, `creative.${dto.decision}`, 'creative', saved.id, before, {
        status: saved.status,
        reviewNotes: saved.reviewNotes,
      });

      const summary: CreativeSummary = {
        id: saved.id,
        campaignId: row.campaignId,
        campaignName: row.campaignName,
        faceId: row.faceId,
        faceLabel: row.faceLabel,
        siteName: row.siteName,
        name: saved.name,
        fileRef: saved.fileRef ?? null,
        storageRef: saved.storageRef ?? null,
        mimeType: saved.mimeType ?? null,
        fileSizeBytes: saved.fileSizeBytes ?? null,
        dimensions: saved.dimensions ?? null,
        status: saved.status as CreativeSummary['status'],
        reviewNotes: saved.reviewNotes ?? null,
        reviewedAt: saved.reviewedAt ? saved.reviewedAt.toISOString() : null,
        createdAt: saved.createdAt.toISOString(),
        updatedAt: saved.updatedAt.toISOString(),
      };
      return { summary, agencyOrgId: row.agencyOrgId, campaignName: row.campaignName };
    });

    if (this.notifications) {
      const approved = dto.decision === 'approved';
      await this.notifications.dispatchToOrganization({
        organizationId: tx.agencyOrgId,
        category: 'creative',
        eventType: approved ? 'creative.approved' : 'creative.rejected',
        severity: approved ? 'success' : 'warning',
        title: {
          en: `Creative ${approved ? 'Approved' : 'Changes Requested'} — ${tx.summary.name}`,
          fr: `Création ${approved ? 'approuvée' : 'refusée'} — ${tx.summary.name}`,
        },
        body: {
          en: dto.notes?.trim()
            ? `Partner marked "${tx.summary.name}" for "${tx.campaignName}" as ${dto.decision}: ${dto.notes.trim()}`
            : `Media partner marked "${tx.summary.name}" for "${tx.campaignName}" as ${dto.decision}.`,
          fr: dto.notes?.trim()
            ? `Le partenaire a marqué « ${tx.summary.name} » (${tx.campaignName}) comme ${approved ? 'approuvée' : 'refusée'} : ${dto.notes.trim()}`
            : `Le partenaire média a marqué « ${tx.summary.name} » (${tx.campaignName}) comme ${approved ? 'approuvée' : 'refusée'}.`,
        },
        deepLink: '/campaigns',
        entityType: 'creative',
        entityId: tx.summary.id,
      });
    }

    return tx.summary;
  }
}
